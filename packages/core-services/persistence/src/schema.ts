import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { maybePreMigrationSnapshot, type BackupAlert } from '@personal/backup'
import { notificationIdOf } from './notification-id.ts'
import {
  APPLICATION_ID,
  AGENT_DECISIONS_TABLE,
  ARTIFACT_FILES_TABLE,
  ARTIFACT_FTS_TABLE,
  ARTIFACT_SCAN_TABLE,
  ARTIFACT_VERSIONS_TABLE,
  AUDIT_RECORDS_TABLE,
  BACKUP_DRILLS_TABLE,
  CHECKPOINTS_TABLE,
  AUTHORIZATION_RECORDS_TABLE,
  CIRCUIT_EVENTS_TABLE,
  CODE_DIFFS_TABLE,
  CODE_FEEDBACK_TABLE,
  CODE_RECLAIMS_TABLE,
  CODE_TASKS_TABLE,
  COMPACTION_SCAN_TABLE,
  COMPLETION_PROPOSALS_TABLE,
  COMPOSITION_SNAPSHOTS_TABLE,
  COMPOSITION_SNAPSHOT_POINTERS_TABLE,
  DEGRADATION_LOG_TABLE,
  DELETION_RECORDS_TABLE,
  FAILURE_RECORDS_TABLE,
  FTS_STATE_TABLE,
  FTS_TABLE,
  GUARDRAIL_CONFIGS_TABLE,
  PLAN_REVISIONS_TABLE,
  PROVIDER_CAPABILITIES_TABLE,
  POLICY_SNAPSHOTS_TABLE,
  QUESTION_RECORDS_TABLE,
  CLIENT_COMMANDS_TABLE,
  MEMORY_ASSETS_TABLE,
  MEMORY_ASSET_VERSIONS_TABLE,
  MEMORY_MAINTENANCE_RUNS_TABLE,
  CORRECTION_CASES_TABLE,
  RULE_ENFORCEMENTS_TABLE,
  RULE_ENFORCEMENT_RESULTS_TABLE,
  APPLICABLE_RULE_SETS_TABLE,
  NOTIFICATIONS_TABLE,
  RUNS_TABLE,
  SCENARIO_PRESETS_TABLE,
  SCHEMA_VERSION,
  SCHEDULE_OCCURRENCES_TABLE,
  SESSION_INPUT_EVENTS_TABLE,
  SESSION_INPUTS_TABLE,
  SESSION_SETTINGS_TABLE,
  SIDE_EFFECT_INTENTS_TABLE,
  SKILLS_TABLE,
  TASK_CLAIMS_TABLE,
  TASK_CONTRACTS_TABLE,
  TASK_DOMAIN_EVENTS_TABLE,
  TASK_LOG_FTS_STATE_TABLE,
  TASK_LOG_FTS_TABLE,
  TASK_WRITE_SNAPSHOTS_TABLE,
  ASSISTANT_SCHEDULES_TABLE,
  ASSISTANT_SCHEDULE_FIRES_TABLE,
  SESSION_FILES_TABLE,
  TOOL_CALLS_TABLE,
  TOOL_DISCLOSURE_SNAPSHOTS_TABLE,
  TURNS_TABLE,
  USAGE_LEDGER_TABLE,
  VERIFIER_RESULTS_TABLE,
  VAULT_BINDINGS_TABLE,
  VAULT_BACKUPS_TABLE,
  VAULT_CHUNKS_TABLE,
  VAULT_FILES_TABLE,
  VAULT_FTS_TABLE,
  VAULT_OPERATIONS_TABLE,
  WATCHDOG_REPORTS_TABLE,
  WATCHDOG_TRIGGERS_TABLE,
  WORKFLOW_RUNS_TABLE,
  WORKFLOW_RUN_STEPS_TABLE,
  WORKING_STATE_SNAPSHOTS_TABLE,
  WORKSPACES_TABLE,
} from './constants.ts'

/**
 * 开库、版本门与 schema。
 *
 * 三条硬规则（任务卡 §13.5）：
 * 1. **版本门 fail loud**：`user_version` / `application_id` 不匹配就拒开，
 *    绝不静默迁移、绝不重建（重建会静默丢用户数据）。
 * 2. **WAL + 外键**：WAL 保证崩溃回到最后一个完整事务；外键保证领域表子记录不悬空。
 * 3. **STRICT 列式表**：类型在库层就挡住；大型对象只存 `ArtifactRef` 指针，不存正文。
 */

/**
 * 库文件不是本引擎的库，或版本不符。
 * 携带实际数值，便于用户直接看出「库是几版、引擎要几版」。
 */
export class EngineDatabaseMismatchError extends Error {
  readonly dbPath: string
  readonly actualApplicationId: number
  readonly actualUserVersion: number

  constructor(dbPath: string, actualApplicationId: number, actualUserVersion: number) {
    super(
      `拒绝打开数据库 ${dbPath}：application_id=${actualApplicationId} / user_version=${actualUserVersion}，`
      + `本引擎要求 application_id=${APPLICATION_ID} (0x${APPLICATION_ID.toString(16)}) / user_version=${SCHEMA_VERSION}。`
      + '这不是本引擎的库、或由不兼容的版本写入；请换库文件或升级引擎（不自动迁移、不静默重建）。',
    )
    this.name = 'EngineDatabaseMismatchError'
    this.dbPath = dbPath
    this.actualApplicationId = actualApplicationId
    this.actualUserVersion = actualUserVersion
  }
}

/**
 * v12 → v13 迁移被**运行时非空保护**拒绝（P1-8）。
 *
 * 为什么单独一种错误：它不是「库不是本引擎的」（身份对得上、版本在迁移链上），
 * 而是「这一跳会 DROP 旧 v1 骨架表，但表里有数据」——处理方式是人工确认这些行确实没有
 * 生产价值（备份 / 清空 / 迁移），而不是换个库文件或升级引擎。
 */
export class EngineDatabaseMigrationBlockedError extends Error {
  readonly dbPath: string
  readonly userVersion: number
  readonly tableCounts: Readonly<Record<string, number>>

  constructor(dbPath: string, userVersion: number, tableCounts: Record<string, number>) {
    const detail = Object.entries(tableCounts)
      .map(([table, count]) => `${table}=${String(count)}`)
      .join('、')
    super(
      `拒绝迁移数据库 ${dbPath}：v12 的 v1 骨架表含数据（${detail}），v12→v13 重建会丢弃这些行。`
      + '请确认这些表没有生产数据后手动处理（备份并清空或迁移）再打开；本次没有改动数据库。',
    )
    this.name = 'EngineDatabaseMigrationBlockedError'
    this.dbPath = dbPath
    this.userVersion = userVersion
    this.tableCounts = tableCounts
  }
}

export interface ArtifactRef {
  /** 绝对路径（文件在库外，库重建后仍可取回）。 */
  path: string
  /** 文件内容 sha256（十六进制小写）。 */
  sha256: string
  /** 文件字节数。 */
  bytes: number
}

/**
 * 会话事件日志：append-only，`(session_id, seq)` 主键即「同一会话内 seq 唯一且稠密」。
 * 事件整条以 JSON 存 `record`（含 surfaceOp / sourceEventSeqs），读出来原样交给
 * dsh 的 `validateStoredEvents` —— 本层不解释事件语义（那是内核的事）。
 */
const SESSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  header TEXT NOT NULL,
  inherited_event_count INTEGER NOT NULL DEFAULT 0,
  next_seq INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS session_events (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  time INTEGER NOT NULL,
  record TEXT NOT NULL,
  PRIMARY KEY (session_id, seq)
) STRICT, WITHOUT ROWID;

-- 写所有权：跨进程互斥用库内行表达（单实例铁律）；owner 带实例 token，pid 用于回收崩溃残留。
CREATE TABLE IF NOT EXISTS session_ownership (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  pid INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL
) STRICT;
`

/**
 * FTS5 读模型：**可丢弃、可重建、不是事实源**。
 * 分词器用 trigram：中文 ≥3 字子串可命中（unicode61 对中文无效，本机实测）。
 * session_id/seq/type/surface/time 是 UNINDEXED 的附属列，查询时直接带回，不必回表。
 */
const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS ${FTS_TABLE} USING fts5(
  text,
  session_id UNINDEXED,
  seq UNINDEXED,
  type UNINDEXED,
  surface UNINDEXED,
  time UNINDEXED,
  tokenize='trigram'
);

-- 每条会话已索引到哪个 seq（水位；重建时清零）。
CREATE TABLE IF NOT EXISTS ${FTS_STATE_TABLE} (
  session_id TEXT PRIMARY KEY,
  indexed_seq INTEGER NOT NULL
) STRICT;
`

const TASK_LOG_FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS ${TASK_LOG_FTS_TABLE} USING fts5(
  text,
  task_id UNINDEXED,
  kind UNINDEXED,
  ref UNINDEXED,
  time UNINDEXED,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS ${TASK_LOG_FTS_STATE_TABLE} (
  name TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL
) STRICT;
`

/**
 * 压缩回溯记录（D5）：模型总结不是证据，**原文指针（路径 + sha256）才是**。
 * `shadowed_seq_start/end` 是 surface 位置跨度（可能 start > end，见 dsh 的 shadowedRange 语义），
 * `shadowed_seqs` 的权威清单以 artifact 内的 events 数组为准。
 */
const COMPACTION_SCHEMA = `
CREATE TABLE IF NOT EXISTS compaction_records (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  trigger_source TEXT NOT NULL,
  compressor_version TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  artifact_path TEXT,
  artifact_sha256 TEXT,
  input_hash TEXT NOT NULL,
  shadowed_seq_start INTEGER NOT NULL,
  shadowed_seq_end INTEGER NOT NULL,
  shadowed_event_count INTEGER NOT NULL,
  summary_seq INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS compaction_records_session_idx
  ON compaction_records (session_id, occurred_at);

-- 压缩扫描水位：每个会话已处理到哪个 seq（避免重复导出同一 summary）。
CREATE TABLE IF NOT EXISTS ${COMPACTION_SCAN_TABLE} (
  session_id TEXT PRIMARY KEY,
  scanned_seq INTEGER NOT NULL
) STRICT;
`

const DOMAIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  objective TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  token_input INTEGER NOT NULL DEFAULT 0,
  token_output INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER NOT NULL DEFAULT 0,
  artifact TEXT,
  task_version INTEGER NOT NULL DEFAULT 1,
  contract_version INTEGER NOT NULL DEFAULT 1,
  plan_version INTEGER NOT NULL DEFAULT 0,
  active_question_ids TEXT NOT NULL DEFAULT '[]',
  origin_workspace TEXT,
  origin_task_id TEXT,
  current_step_index INTEGER,
  schedule_kind TEXT,
  scheduled_at INTEGER,
  last_trigger_at INTEGER,
  rule_snapshot_id TEXT,
  composition_snapshot_id TEXT,
  policy_snapshot_id TEXT,
  missed_schedule_policy TEXT,
  poll_interval_ms INTEGER,
  cancelling_since INTEGER
) STRICT;

CREATE TABLE IF NOT EXISTS task_steps (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  ordinal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  artifact TEXT,
  depends_on TEXT NOT NULL DEFAULT '[]',
  verifier TEXT,
  side_effect_class TEXT NOT NULL DEFAULT 'NONE',
  active_run_id TEXT,
  idempotency_key TEXT,
  artifact_path TEXT,
  summary TEXT,
  human_prompt TEXT,
  schedule_resume_at INTEGER,
  optional INTEGER NOT NULL DEFAULT 0,
  implicit INTEGER NOT NULL DEFAULT 0,
  compensating_action TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS task_steps_task_idx ON task_steps (task_id, ordinal);

CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'fact',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (entity, key)
) STRICT;
`

const RUNS_SCHEMA_V2 = `
CREATE TABLE IF NOT EXISTS ${RUNS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL REFERENCES task_steps(id) ON DELETE CASCADE,
  attempt INTEGER NOT NULL,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  lease_owner TEXT,
  lease_expires_at INTEGER,
  heartbeat_at INTEGER,
  rule_snapshot_id TEXT,
  composition_snapshot_id TEXT,
  policy_snapshot_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (step_id, attempt)
) STRICT;

CREATE INDEX IF NOT EXISTS runs_task_idx ON ${RUNS_TABLE} (task_id, started_at);
CREATE INDEX IF NOT EXISTS runs_step_idx ON ${RUNS_TABLE} (step_id, attempt);
`

const TASK_DOMAIN_V2_SCHEMA = `
${RUNS_SCHEMA_V2}
-- Turn：一次用户输入到 TURN_DONE 的交互。task_id 可空（闲聊轮次不挂任务），无状态机。
CREATE TABLE IF NOT EXISTS ${TURNS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  input_ref TEXT NOT NULL,
  finish_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS turns_task_idx ON ${TURNS_TABLE} (task_id, created_at);

CREATE TABLE IF NOT EXISTS ${TOOL_CALLS_TABLE} (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
  -- v14：外部工具（MCP）执行事实没有任务链；task_id / run_id 可 NULL，session_id 承载归属。
  task_id TEXT,
  session_id TEXT,
  name TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  idempotency_key TEXT,
  result_ref TEXT,
  exit_code INTEGER,
  usage TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

-- 外部幂等键：同一副作用只允许一次（NULL 不参与唯一性）。
CREATE UNIQUE INDEX IF NOT EXISTS tool_calls_idempotency_idx
  ON ${TOOL_CALLS_TABLE} (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS tool_calls_run_idx ON ${TOOL_CALLS_TABLE} (run_id, created_at);
CREATE INDEX IF NOT EXISTS tool_calls_task_idx ON ${TOOL_CALLS_TABLE} (task_id, created_at);
CREATE INDEX IF NOT EXISTS tool_calls_session_idx ON ${TOOL_CALLS_TABLE} (session_id, created_at);

-- TaskContract：每个版本一条不可变记录（修订 = 新行，不改旧行）。
CREATE TABLE IF NOT EXISTS ${TASK_CONTRACTS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  contract_version INTEGER NOT NULL,
  content TEXT NOT NULL,
  reason TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (task_id, contract_version)
) STRICT;

-- PlanRevision：一次计划修订提交的完整留痕；idempotency_key 全局唯一（重放返回首次结果）。
CREATE TABLE IF NOT EXISTS ${PLAN_REVISIONS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  base_plan_version INTEGER NOT NULL,
  result_plan_version INTEGER NOT NULL,
  structural INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  operations TEXT NOT NULL,
  result TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (idempotency_key)
) STRICT;

CREATE INDEX IF NOT EXISTS plan_revisions_task_idx ON ${PLAN_REVISIONS_TABLE} (task_id, created_at);

-- 领域事件审计流：append-only（只 INSERT，无 UPDATE/DELETE 路径）；task_id 不设外键，
-- 这样「未知实体的被拒命令」也能留痕。
CREATE TABLE IF NOT EXISTS ${TASK_DOMAIN_EVENTS_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS task_domain_events_task_idx ON ${TASK_DOMAIN_EVENTS_TABLE} (task_id, id);
`

const TASK_DOMAIN_V3_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${SIDE_EFFECT_INTENTS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL REFERENCES task_steps(id) ON DELETE CASCADE,
  run_id TEXT,
  idempotency_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  status TEXT NOT NULL,
  external_request_id TEXT,
  external_result_ref TEXT,
  evidence TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (idempotency_key)
) STRICT;

CREATE INDEX IF NOT EXISTS side_effect_intents_step_idx ON ${SIDE_EFFECT_INTENTS_TABLE} (task_id, step_id);
CREATE INDEX IF NOT EXISTS side_effect_intents_run_idx ON ${SIDE_EFFECT_INTENTS_TABLE} (run_id);

CREATE TABLE IF NOT EXISTS ${CHECKPOINTS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  step_id TEXT,
  cursor TEXT NOT NULL,
  artifact_manifest TEXT NOT NULL,
  verifier_evidence TEXT,
  plan_version INTEGER NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS checkpoints_task_idx ON ${CHECKPOINTS_TABLE} (task_id, created_at);
CREATE INDEX IF NOT EXISTS checkpoints_run_idx ON ${CHECKPOINTS_TABLE} (run_id);
`

const TASK_DOMAIN_V4_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${VERIFIER_RESULTS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id TEXT NOT NULL REFERENCES task_steps(id) ON DELETE CASCADE,
  run_id TEXT,
  verifier_type TEXT NOT NULL,
  verifier_version TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  evidence TEXT NOT NULL,
  human_decision TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS verifier_results_step_idx ON ${VERIFIER_RESULTS_TABLE} (task_id, step_id, created_at);

CREATE TABLE IF NOT EXISTS ${FAILURE_RECORDS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id TEXT REFERENCES task_steps(id) ON DELETE CASCADE,
  run_id TEXT,
  attempt INTEGER,
  category TEXT NOT NULL,
  change_note TEXT NOT NULL,
  expected_new_info TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS failure_records_step_idx ON ${FAILURE_RECORDS_TABLE} (task_id, step_id, created_at);

CREATE TABLE IF NOT EXISTS ${COMPLETION_PROPOSALS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  contract_version INTEGER NOT NULL,
  items TEXT NOT NULL,
  residual_risks TEXT NOT NULL DEFAULT '[]',
  complete INTEGER NOT NULL,
  unmet TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS completion_proposals_task_idx ON ${COMPLETION_PROPOSALS_TABLE} (task_id, contract_version, created_at);
`

const TASK_DOMAIN_V5_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${USAGE_LEDGER_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- v14：task_id 可 NULL（纯聊天 usage）；session_id 承载会话维度归属。
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  session_id TEXT,
  run_id TEXT,
  turn_id TEXT,
  tool_call_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  extras TEXT,
  mark TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS usage_ledger_task_idx ON ${USAGE_LEDGER_TABLE} (task_id, created_at);
CREATE INDEX IF NOT EXISTS usage_ledger_model_idx ON ${USAGE_LEDGER_TABLE} (provider_id, model_id);
CREATE INDEX IF NOT EXISTS usage_ledger_session_idx ON ${USAGE_LEDGER_TABLE} (session_id, created_at);
CREATE INDEX IF NOT EXISTS usage_ledger_created_at_idx ON ${USAGE_LEDGER_TABLE} (created_at);

CREATE TABLE IF NOT EXISTS ${GUARDRAIL_CONFIGS_TABLE} (
  version INTEGER PRIMARY KEY,
  content TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS ${CIRCUIT_EVENTS_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT,
  kind TEXT NOT NULL,
  config_version INTEGER,
  evidence TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS circuit_events_task_idx ON ${CIRCUIT_EVENTS_TABLE} (task_id, created_at);

CREATE TABLE IF NOT EXISTS ${DEGRADATION_LOG_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id TEXT,
  from_provider TEXT NOT NULL,
  from_model TEXT NOT NULL,
  to_provider TEXT NOT NULL,
  to_model TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  note TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS degradation_log_task_idx ON ${DEGRADATION_LOG_TABLE} (task_id, created_at);

CREATE TABLE IF NOT EXISTS ${PROVIDER_CAPABILITIES_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  adapter_contract_version TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS provider_capabilities_provider_idx ON ${PROVIDER_CAPABILITIES_TABLE} (provider_id, created_at);

-- 默认护栏配置种子（D11：不落种子 = 内存一套库一套的漂移源；version=1 让 v1 就有可 apply 的真版本）。
-- 幂等：同版本重复打开不会覆盖用户后续 revise 出来的新版本（只忽略 version=1 的重复插入）。
INSERT OR IGNORE INTO ${GUARDRAIL_CONFIGS_TABLE} (version, content, note, created_at)
VALUES (
  1,
  '{"thresholds":{"task_token_max":500000,"global_token_max":null,"global_cost_max_usd":null,"rate_per_minute":60,"tool_failure_streak":5,"single_request_output_max_tokens":32768,"unavailable_usage_assumed_tokens":1000,"global_suspend_strategy":"offender","max_concurrent_requests":3},"prices":{}}',
  '默认护栏配置（v5 种子；与 @personal/guardrails 的 DEFAULT_GUARDRAIL_CONFIG 由测试互证）',
  CAST(strftime('%s','now') AS INTEGER) * 1000
);
`

const TASK_DOMAIN_V6_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${AUTHORIZATION_RECORDS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  run_id TEXT,
  tool TEXT NOT NULL,
  action TEXT NOT NULL,
  resource TEXT NOT NULL,
  param_digest TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'SINGLE_ACTION',
  granted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER,
  note TEXT
) STRICT;
`

const TASK_DOMAIN_V7_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${AUDIT_RECORDS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT,
  run_id TEXT,
  tool_call_id TEXT,
  argv TEXT NOT NULL,
  cwd TEXT,
  verdict TEXT NOT NULL,
  rule TEXT,
  action TEXT,
  authorization_id TEXT,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER,
  exit_code INTEGER,
  decision_path TEXT NOT NULL,
  unsupported_limits TEXT,
  created_at INTEGER NOT NULL
) STRICT;
`

const TASK_DOMAIN_V9_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${QUESTION_RECORDS_TABLE} (
  question_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  run_id TEXT,
  prompt TEXT NOT NULL,
  context TEXT NOT NULL,
  why_now TEXT NOT NULL,
  decision_impact TEXT NOT NULL,
  verification_attempted TEXT,
  fallback_if_unanswered TEXT,
  kind TEXT NOT NULL,
  options TEXT NOT NULL,
  recommended_option_ids TEXT,
  recommendation_reason TEXT,
  allow_custom INTEGER NOT NULL,
  blocking INTEGER NOT NULL,
  status TEXT NOT NULL,
  resolution_source TEXT,
  resolved_option_ids TEXT,
  custom_answer TEXT,
  answer_ref TEXT,
  expires_at INTEGER,
  timeout_action TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
) STRICT;
`

const TASK_DOMAIN_V11_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${CLIENT_COMMANDS_TABLE} (
  command_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
`

const TASK_DOMAIN_V12_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${SCENARIO_PRESETS_TABLE} (
  scenario_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  state TEXT NOT NULL,
  builtin INTEGER NOT NULL,
  config TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS ${WORKSPACES_TABLE} (
  workspace_id TEXT PRIMARY KEY,
  scenario_id TEXT NOT NULL,
  workspace_version INTEGER NOT NULL,
  state TEXT NOT NULL,
  overrides TEXT NOT NULL,
  memory_scope_id TEXT NOT NULL UNIQUE,
  workdir TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS workspaces_scenario_idx ON ${WORKSPACES_TABLE} (scenario_id, workspace_id);

CREATE TABLE IF NOT EXISTS ${POLICY_SNAPSHOTS_TABLE} (
  policy_snapshot_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  scenario_id TEXT NOT NULL,
  scenario_version INTEGER NOT NULL,
  workspace_version INTEGER NOT NULL,
  task_contract_version INTEGER NOT NULL,
  resolved_config TEXT NOT NULL,
  config_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS policy_snapshots_task_idx ON ${POLICY_SNAPSHOTS_TABLE} (task_id, created_at);
CREATE INDEX IF NOT EXISTS policy_snapshots_workspace_idx ON ${POLICY_SNAPSHOTS_TABLE} (workspace_id, created_at);
`

const TASK_DOMAIN_V13_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${MEMORY_ASSETS_TABLE} (
  asset_id TEXT PRIMARY KEY,
  asset_kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL,
  scope TEXT NOT NULL,
  content TEXT NOT NULL,
  source_refs TEXT NOT NULL DEFAULT '[]',
  supersedes TEXT,
  memory_scope_id TEXT,
  enforcement_ids TEXT NOT NULL DEFAULT '[]',
  idempotency_key TEXT NOT NULL,
  approved_by TEXT,
  approved_at INTEGER,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (idempotency_key)
) STRICT;

CREATE INDEX IF NOT EXISTS memory_assets_state_idx ON ${MEMORY_ASSETS_TABLE} (state, asset_kind);
CREATE INDEX IF NOT EXISTS memory_assets_scope_idx ON ${MEMORY_ASSETS_TABLE} (scope, state);

CREATE TABLE IF NOT EXISTS ${CORRECTION_CASES_TABLE} (
  correction_id TEXT PRIMARY KEY,
  task_id TEXT,
  run_id TEXT,
  step_id TEXT,
  turn_id TEXT,
  tool_call_ids TEXT NOT NULL DEFAULT '[]',
  context TEXT NOT NULL DEFAULT '{}',
  before_ref TEXT,
  user_instruction_ref TEXT NOT NULL,
  after_ref TEXT,
  diff_ref TEXT,
  verification_refs TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS correction_cases_task_idx ON ${CORRECTION_CASES_TABLE} (task_id, created_at);

CREATE TABLE IF NOT EXISTS ${RULE_ENFORCEMENTS_TABLE} (
  enforcement_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  validator_ref TEXT,
  workflow_step_id TEXT,
  on_failure TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS rule_enforcements_asset_idx ON ${RULE_ENFORCEMENTS_TABLE} (asset_id, version);

CREATE TABLE IF NOT EXISTS ${APPLICABLE_RULE_SETS_TABLE} (
  applicable_rule_set_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  run_id TEXT,
  step_id TEXT,
  rule_snapshot_id TEXT NOT NULL,
  items TEXT NOT NULL,
  case_refs TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS applicable_rule_sets_task_idx ON ${APPLICABLE_RULE_SETS_TABLE} (task_id, created_at);
`

const TASK_DOMAIN_V15_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${AGENT_DECISIONS_TABLE} (
  decision_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('ACT','VERIFY','REVISE_PLAN','ASK_USER','ESCALATE','COMPLETE','PROPOSE_MEMORY_ASSET','BLOCK')),
  payload TEXT NOT NULL,
  plan_version INTEGER,
  step_id TEXT,
  turn_id TEXT,
  task_id TEXT,
  session_id TEXT,
  created_at INTEGER NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('proposed','accepted','rejected','superseded')),
  outcome_ref TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS agent_decisions_task_idx ON ${AGENT_DECISIONS_TABLE} (task_id, created_at);
CREATE INDEX IF NOT EXISTS agent_decisions_session_idx ON ${AGENT_DECISIONS_TABLE} (session_id, created_at);
CREATE INDEX IF NOT EXISTS agent_decisions_kind_idx ON ${AGENT_DECISIONS_TABLE} (kind, outcome);

CREATE TABLE IF NOT EXISTS ${WORKING_STATE_SNAPSHOTS_TABLE} (
  snapshot_id TEXT PRIMARY KEY,
  task_id TEXT,
  run_id TEXT,
  turn_id TEXT,
  state_version INTEGER NOT NULL,
  factual TEXT NOT NULL,
  beliefs TEXT NOT NULL,
  suggestions TEXT NOT NULL,
  stale_suggestion_ids TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS working_state_snapshots_task_idx ON ${WORKING_STATE_SNAPSHOTS_TABLE} (task_id, created_at);
CREATE INDEX IF NOT EXISTS working_state_snapshots_turn_idx ON ${WORKING_STATE_SNAPSHOTS_TABLE} (turn_id, created_at);

CREATE TABLE IF NOT EXISTS ${SESSION_SETTINGS_TABLE} (
  session_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (session_id, key)
) STRICT;
`

/**
 * schema v14：`client_commands` 重建（payload_hash 插在 created_at 之前）。
 *
 * 为什么不是 ALTER ADD：v11 的 DDL 是**冻结资产**（v10→v11 迁移原样复用），
 * ALTER 只能把新列加在列尾，会让「全新库」与「迁移库」的 `PRAGMA table_info` 列序漂移。
 * v14 用同一段重建 SQL 覆盖两条路径：全新库在 FRESH_SCHEMA_SQL 末尾执行一次，
 * 迁移库由 v13→v14 的 JS 迁移执行（表不存在时跳过）。
 */
export const CLIENT_COMMANDS_V14_REBUILD_SQL = `
CREATE TABLE client_commands_v14 (
  command_id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  result TEXT NOT NULL,
  payload_hash TEXT,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO client_commands_v14 (command_id, type, status, result, payload_hash, created_at)
SELECT command_id, type, status, result, NULL, created_at FROM client_commands;
DROP TABLE client_commands;
ALTER TABLE client_commands_v14 RENAME TO client_commands;
`

const TASK_DOMAIN_V18_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${CODE_TASKS_TABLE} (
  task_id TEXT PRIMARY KEY,
  base_commit TEXT NOT NULL,
  branch TEXT,
  worktree_path TEXT,
  isolation TEXT NOT NULL,
  write_scope TEXT NOT NULL,
  diff_version INTEGER NOT NULL,
  status TEXT NOT NULL,
  origin_workspace TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS ${CODE_DIFFS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  diff_version INTEGER NOT NULL,
  patch TEXT NOT NULL,
  files TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS code_diffs_task_version_idx ON ${CODE_DIFFS_TABLE} (task_id, diff_version);

CREATE TABLE IF NOT EXISTS ${CODE_FEEDBACK_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  file TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  diff_version INTEGER NOT NULL,
  comment TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS code_feedback_task_idx ON ${CODE_FEEDBACK_TABLE} (task_id, diff_version);

CREATE TABLE IF NOT EXISTS ${CODE_RECLAIMS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  diff_version INTEGER NOT NULL,
  applied_by TEXT NOT NULL,
  result TEXT NOT NULL,
  conflict_details TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS code_reclaims_task_idx ON ${CODE_RECLAIMS_TABLE} (task_id, created_at);
`

const TASK_DOMAIN_V20_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${SCHEDULE_OCCURRENCES_TABLE} (
  occurrence_key TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  occurrence_step_id TEXT,
  trigger_kind TEXT NOT NULL,
  schedule_kind TEXT,
  scheduled_for INTEGER,
  scheduled_local TEXT,
  schedule_time_zone TEXT,
  rule_json TEXT,
  route_session_id TEXT,
  executed_session_id TEXT,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL,
  last_error TEXT,
  requested_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  finished_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS schedule_occurrences_task_idx ON ${SCHEDULE_OCCURRENCES_TABLE} (task_id, scheduled_for);

CREATE TABLE IF NOT EXISTS ${NOTIFICATIONS_TABLE} (
  notification_id TEXT PRIMARY KEY,
  notification_kind TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  recipient_session_id TEXT,
  task_id TEXT,
  occurrence_key TEXT,
  severity TEXT NOT NULL,
  delivery_state TEXT NOT NULL,
  channel TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  read_at INTEGER,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON ${NOTIFICATIONS_TABLE} (recipient_session_id, created_at);
CREATE INDEX IF NOT EXISTS notifications_delivery_idx ON ${NOTIFICATIONS_TABLE} (delivery_state, read_at);
`

const TASK_DOMAIN_V21_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${TASK_CLAIMS_TABLE} (
  claim_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  claim_kind TEXT NOT NULL,
  status TEXT NOT NULL,
  owner_instance_id TEXT NOT NULL,
  current_run_id TEXT,
  acquired_at INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  expires_at INTEGER,
  released_at INTEGER,
  release_reason TEXT,
  reconciled_at INTEGER,
  reconcile_evidence_json TEXT,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS task_claims_task_occupancy_idx
  ON ${TASK_CLAIMS_TABLE} (task_id)
  WHERE status IN ('ACTIVE', 'RECONCILE_REQUIRED');

CREATE UNIQUE INDEX IF NOT EXISTS task_claims_session_active_idx
  ON ${TASK_CLAIMS_TABLE} (session_id)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS task_claims_session_history_idx ON ${TASK_CLAIMS_TABLE} (session_id, updated_at);
CREATE INDEX IF NOT EXISTS task_claims_status_idx ON ${TASK_CLAIMS_TABLE} (status, updated_at);

CREATE TABLE IF NOT EXISTS ${WATCHDOG_TRIGGERS_TABLE} (
  trigger_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  scheduled_at INTEGER NOT NULL,
  source_event_id TEXT,
  task_id TEXT,
  status TEXT NOT NULL,
  report_id TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS watchdog_triggers_due_idx ON ${WATCHDOG_TRIGGERS_TABLE} (status, scheduled_at);
CREATE INDEX IF NOT EXISTS watchdog_triggers_task_idx ON ${WATCHDOG_TRIGGERS_TABLE} (task_id, scheduled_at);

CREATE TABLE IF NOT EXISTS ${WATCHDOG_REPORTS_TABLE} (
  report_id TEXT PRIMARY KEY,
  incident_key TEXT NOT NULL,
  trigger_id TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL,
  requires_action INTEGER NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  findings_json TEXT NOT NULL,
  model_calls_json TEXT NOT NULL,
  repairs_json TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS watchdog_reports_open_incident_idx
  ON ${WATCHDOG_REPORTS_TABLE} (incident_key)
  WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS watchdog_reports_status_idx ON ${WATCHDOG_REPORTS_TABLE} (status, created_at);
`

const TASK_DOMAIN_V22_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${MEMORY_ASSET_VERSIONS_TABLE} (
  version_id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  state TEXT NOT NULL,
  scope TEXT NOT NULL,
  content TEXT NOT NULL,
  source_refs TEXT NOT NULL,
  enforcement_json TEXT NOT NULL,
  suspect_evidence_refs TEXT NOT NULL DEFAULT '[]',
  recovery_review_refs TEXT NOT NULL DEFAULT '[]',
  reason TEXT,
  approved_by TEXT,
  approved_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (asset_id, version)
) STRICT;

CREATE INDEX IF NOT EXISTS memory_asset_versions_asset_idx ON ${MEMORY_ASSET_VERSIONS_TABLE} (asset_id, version);
CREATE INDEX IF NOT EXISTS memory_asset_versions_state_idx ON ${MEMORY_ASSET_VERSIONS_TABLE} (state, created_at);

CREATE TABLE IF NOT EXISTS ${MEMORY_MAINTENANCE_RUNS_TABLE} (
  run_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  scheduled_for INTEGER NOT NULL,
  report_json TEXT NOT NULL,
  gc_actions_json TEXT NOT NULL,
  status TEXT NOT NULL,
  version INTEGER NOT NULL,
  trigger_id TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (kind, scheduled_for, version)
) STRICT;

CREATE INDEX IF NOT EXISTS memory_maintenance_runs_period_idx ON ${MEMORY_MAINTENANCE_RUNS_TABLE} (kind, scheduled_for);

CREATE TABLE IF NOT EXISTS ${RULE_ENFORCEMENT_RESULTS_TABLE} (
  result_id TEXT PRIMARY KEY,
  enforcement_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  rule_snapshot_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  run_id TEXT,
  step_id TEXT,
  evaluation_seq INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  failure_action TEXT,
  evidence_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS rule_enforcement_results_task_idx
  ON ${RULE_ENFORCEMENT_RESULTS_TABLE} (task_id, enforcement_id, step_id, created_at);
CREATE INDEX IF NOT EXISTS rule_enforcement_results_snapshot_idx
  ON ${RULE_ENFORCEMENT_RESULTS_TABLE} (rule_snapshot_id, created_at);
`

const TASK_DOMAIN_V23_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${DELETION_RECORDS_TABLE} (
  purge_id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  scope TEXT NOT NULL,
  task_ids TEXT NOT NULL,
  time_from INTEGER,
  time_to INTEGER,
  kinds TEXT NOT NULL,
  deleted_rows TEXT NOT NULL,
  deleted_row_count INTEGER NOT NULL,
  deleted_files INTEGER NOT NULL,
  file_paths TEXT NOT NULL,
  snapshot_expiry TEXT NOT NULL,
  requested_at INTEGER NOT NULL,
  confirmed_at INTEGER NOT NULL,
  command_id TEXT,
  note TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS deletion_records_confirmed_idx
  ON ${DELETION_RECORDS_TABLE} (confirmed_at DESC);

CREATE TABLE IF NOT EXISTS ${BACKUP_DRILLS_TABLE} (
  drill_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  snapshot_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  problems TEXT NOT NULL DEFAULT '[]',
  restored_dir TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS backup_drills_kind_idx ON ${BACKUP_DRILLS_TABLE} (kind, started_at DESC);
CREATE INDEX IF NOT EXISTS backup_drills_snapshot_idx ON ${BACKUP_DRILLS_TABLE} (snapshot_id, started_at DESC);
`

const TOOL_DISCLOSURE_V24_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${TOOL_DISCLOSURE_SNAPSHOTS_TABLE} (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  tools_hash TEXT NOT NULL,
  tools_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS tool_disclosure_snapshots_session_idx
  ON ${TOOL_DISCLOSURE_SNAPSHOTS_TABLE} (session_id, created_at DESC);
`

const RUNS_TOOLS_SNAPSHOT_COLUMN_SQL = `
ALTER TABLE ${RUNS_TABLE} ADD COLUMN tools_snapshot_id TEXT;
`

const TASK_DOMAIN_V24_SKILL_WORKFLOW_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${SKILLS_TABLE} (
  skill_id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  state TEXT NOT NULL,
  scope TEXT NOT NULL,
  description TEXT NOT NULL,
  entry_digest TEXT NOT NULL,
  permissions TEXT NOT NULL,
  aux_files TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS skills_state_idx ON ${SKILLS_TABLE} (state, updated_at DESC);
CREATE INDEX IF NOT EXISTS skills_scope_idx ON ${SKILLS_TABLE} (scope);

CREATE TABLE IF NOT EXISTS ${WORKFLOW_RUNS_TABLE} (
  id TEXT PRIMARY KEY,
  spec_asset_id TEXT NOT NULL,
  spec_version INTEGER NOT NULL,
  state TEXT NOT NULL,
  inputs TEXT NOT NULL,
  current_step TEXT,
  task_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS workflow_runs_task_idx ON ${WORKFLOW_RUNS_TABLE} (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_state_idx ON ${WORKFLOW_RUNS_TABLE} (state, updated_at DESC);
CREATE INDEX IF NOT EXISTS workflow_runs_spec_idx ON ${WORKFLOW_RUNS_TABLE} (spec_asset_id, spec_version);

CREATE TABLE IF NOT EXISTS ${WORKFLOW_RUN_STEPS_TABLE} (
  workflow_run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  state TEXT NOT NULL,
  branch_id TEXT,
  task_step_id TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  PRIMARY KEY (workflow_run_id, step_id)
) STRICT;

CREATE INDEX IF NOT EXISTS workflow_run_steps_order_idx
  ON ${WORKFLOW_RUN_STEPS_TABLE} (workflow_run_id, ordinal);
`

/**
 * Skill 白名单（schema v26）：`skills` 表追加四列——`whitelisted`（0/1）、
 * `whitelist_digest`（进白名单时的**目录 digest**：SKILL.md + references/scripts/assets 内容）、
 * `whitelisted_at` / `whitelisted_by`（谁在什么时候确认的）。
 *
 * 纪律照既有加列先例（v19 / v20 / v22）：v24 的 `skills` DDL 是冻结资产（迁移链原样复用），
 * 新列只能 ALTER 到**列尾**，全新库与迁移库的 `PRAGMA table_info` 才逐列一致。
 *
 * 默认值语义：
 * - `whitelisted` 默认 0——**存量 / 新装 / 新投影一律不在白名单**（人工确认才进）；
 * - 其余三列可空（「从未确认过」必须与「确认过但 digest 为空」可区分）。
 *
 * digest ≠ whitelist_digest 时不把 `whitelisted` 清零（保留「待重新确认」事实）；
 * 生效判定由运行时按「ACTIVE + whitelisted=1 + 当前 digest 一致」三条件计算。
 */
const SKILL_WHITELIST_COLUMNS_SQL = `
ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelisted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelist_digest TEXT;
ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelisted_at INTEGER;
ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelisted_by TEXT;
`

const COMPOSITION_SNAPSHOT_V25_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${COMPOSITION_SNAPSHOTS_TABLE} (
  id TEXT PRIMARY KEY,
  profile TEXT NOT NULL,
  bundles TEXT NOT NULL,
  lock_hash TEXT NOT NULL,
  patch_hash TEXT NOT NULL,
  required_services TEXT NOT NULL,
  config_schema_version TEXT NOT NULL,
  policy_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'COMMITTED',
  source TEXT NOT NULL DEFAULT 'manual',
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS composition_snapshots_profile_idx
  ON ${COMPOSITION_SNAPSHOTS_TABLE} (profile, created_at DESC);

CREATE TABLE IF NOT EXISTS ${COMPOSITION_SNAPSHOT_POINTERS_TABLE} (
  profile TEXT PRIMARY KEY,
  current_id TEXT NOT NULL REFERENCES ${COMPOSITION_SNAPSHOTS_TABLE}(id) ON DELETE CASCADE,
  previous_good_id TEXT REFERENCES ${COMPOSITION_SNAPSHOTS_TABLE}(id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL
) STRICT;
`

const ARTIFACT_VERSIONS_V26_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${ARTIFACT_VERSIONS_TABLE} (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  run_id TEXT,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  version INTEGER NOT NULL,
  supersedes TEXT REFERENCES ${ARTIFACT_VERSIONS_TABLE}(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('source', 'preview', 'export')),
  renderer_version TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (task_id, path, version)
) STRICT;

CREATE INDEX IF NOT EXISTS artifact_versions_task_path_idx
  ON ${ARTIFACT_VERSIONS_TABLE} (task_id, path, version DESC);

CREATE INDEX IF NOT EXISTS artifact_versions_run_idx
  ON ${ARTIFACT_VERSIONS_TABLE} (task_id, run_id);
`

export const EVIDENCE_CONFLICTS_V26_SCHEMA = `
CREATE TABLE IF NOT EXISTS evidence_conflicts (
  conflict_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  run_id TEXT,
  claim TEXT NOT NULL,
  source_refs TEXT NOT NULL,
  differences TEXT NOT NULL,
  verification_attempted TEXT NOT NULL,
  decision_impact TEXT NOT NULL,
  recommended_action TEXT,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'RESOLVED', 'UNRESOLVED')),
  resolution_ref TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
) STRICT;

CREATE INDEX IF NOT EXISTS evidence_conflicts_task_status_idx
  ON evidence_conflicts (task_id, status, created_at);
`

const ARTIFACT_FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS ${ARTIFACT_FTS_TABLE} USING fts5(
  text,
  task_id UNINDEXED,
  path UNINDEXED,
  time UNINDEXED,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS ${ARTIFACT_FILES_TABLE} (
  task_id TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  indexed INTEGER NOT NULL,
  reason TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (task_id, path)
) STRICT;

CREATE INDEX IF NOT EXISTS artifact_files_task_idx ON ${ARTIFACT_FILES_TABLE} (task_id);

CREATE TABLE IF NOT EXISTS ${ARTIFACT_SCAN_TABLE} (
  task_id TEXT PRIMARY KEY,
  task_updated_at INTEGER NOT NULL,
  scanned_at INTEGER NOT NULL
) STRICT;
`

/** 产物索引整体重建脚本（与 `FTS_REBUILD_SQL` 同一纪律：派生设施允许丢弃）。 */
export const ARTIFACT_REBUILD_SQL = `
DROP TABLE IF EXISTS ${ARTIFACT_FTS_TABLE};
DROP TABLE IF EXISTS ${ARTIFACT_FILES_TABLE};
DROP TABLE IF EXISTS ${ARTIFACT_SCAN_TABLE};
${ARTIFACT_FTS_SCHEMA}
`

const MEMORY_LIFECYCLE_COLUMNS_SQL = `
ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'GENERAL';
ALTER TABLE task_steps ADD COLUMN rule_snapshot_id TEXT;
ALTER TABLE usage_ledger ADD COLUMN memory_check_id TEXT;
`

const CLAIM_LINK_COLUMNS_SQL = `
ALTER TABLE ${RUNS_TABLE} ADD COLUMN claim_id TEXT;
ALTER TABLE ${TURNS_TABLE} ADD COLUMN claim_id TEXT;
ALTER TABLE ${SCHEDULE_OCCURRENCES_TABLE} ADD COLUMN claim_id TEXT;
ALTER TABLE ${USAGE_LEDGER_TABLE} ADD COLUMN watchdog_call_id TEXT;
`

/**
 * 任务域全部 DDL = v2 六表 + v3 两表 + v4 三表 + v5 五表 + v6 一表 + v7 一表 + v9 一表 + v11 一表
 * + v12 三表 + v13 四表 + v18 编码四表 + v20 调度 occurrence / 通知两表（全新库一次建齐）。
 *
 * **v19 的授权两列不在这里**：它们是 `authorization_records` 的 ALTER 追加列
 * （见 {@link AUTHORIZATION_STEP_ID_COLUMN_SQL} / {@link AUTHORIZATION_USES_COUNT_COLUMN_SQL}），
 * 由 {@link FRESH_SCHEMA_SQL} 统一拼到列尾，保持 fresh / migrated 列序一致。
 */
const TASK_DOMAIN_SCHEMA = `${TASK_DOMAIN_V2_SCHEMA}\n${TASK_DOMAIN_V3_SCHEMA}\n${TASK_DOMAIN_V4_SCHEMA}\n${TASK_DOMAIN_V5_SCHEMA}\n${TASK_DOMAIN_V6_SCHEMA}\n${TASK_DOMAIN_V7_SCHEMA}\n${TASK_DOMAIN_V9_SCHEMA}\n${TASK_DOMAIN_V11_SCHEMA}\n${TASK_DOMAIN_V12_SCHEMA}\n${TASK_DOMAIN_V13_SCHEMA}\n${TASK_DOMAIN_V15_SCHEMA}\n${TASK_DOMAIN_V18_SCHEMA}\n${TASK_DOMAIN_V20_SCHEMA}\n${TASK_DOMAIN_V21_SCHEMA}\n${TASK_DOMAIN_V22_SCHEMA}\n${TASK_DOMAIN_V23_SCHEMA}\n${ARTIFACT_FTS_SCHEMA}\n${TOOL_DISCLOSURE_V24_SCHEMA}\n${TASK_DOMAIN_V24_SKILL_WORKFLOW_SCHEMA}\n${COMPOSITION_SNAPSHOT_V25_SCHEMA}\n${ARTIFACT_VERSIONS_V26_SCHEMA}\n${EVIDENCE_CONFLICTS_V26_SCHEMA}`

const GUARDRAIL_VERSION_COLUMNS_SQL = `
${RUNS_SCHEMA_V2}
ALTER TABLE ${RUNS_TABLE} ADD COLUMN guardrail_config_version INTEGER;
ALTER TABLE tasks ADD COLUMN guardrail_config_version INTEGER;
`

/**
 * 方案 15 T01（schema v27）：Session 持久输入队列 + append-only 审计。
 *
 * 纪律：
 * - `session_inputs.status` 四态 CHECK；`kind = CONTROL` 时 `control_kind` 必填且
 *   `delivery` 恒为 `QUEUE`（控制命令不伪装成普通插话）；
 * - 同 id 幂等由 store 用「会话 + kind + control_kind + payload 文本」比对实现，
 *   表层只负责主键与形状；
 * - `session_input_events` 只 INSERT（append-only 静态检查强制）；它不承载队列状态，
 *   队列状态仍以 `session_inputs` 当前行为准。
 */
export const SESSION_INPUTS_V27_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${SESSION_INPUTS_TABLE} (
  input_id TEXT PRIMARY KEY,
  command_id TEXT,
  session_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('USER_MESSAGE', 'CONTROL')),
  control_kind TEXT CHECK (
    (kind = 'USER_MESSAGE' AND control_kind IS NULL)
    OR (kind = 'CONTROL' AND control_kind IN ('CLEAR', 'COMPACT'))
  ),
  delivery TEXT NOT NULL CHECK (delivery IN ('STEER', 'QUEUE')),
  status TEXT NOT NULL CHECK (status IN ('ADMITTED', 'DELIVERED', 'CANCELLED', 'FAILED')),
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  delivered_at INTEGER,
  error TEXT,
  CHECK (kind = 'USER_MESSAGE' OR delivery = 'QUEUE')
) STRICT;

CREATE INDEX IF NOT EXISTS session_inputs_pending_idx
  ON ${SESSION_INPUTS_TABLE} (session_id, status, created_at);

CREATE INDEX IF NOT EXISTS session_inputs_recent_idx
  ON ${SESSION_INPUTS_TABLE} (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ${SESSION_INPUT_EVENTS_TABLE} (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  input_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'ADMITTED', 'MERGED', 'RECLASSIFIED', 'DELIVERED', 'CANCELLED', 'FAILED'
  )),
  detail TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS session_input_events_input_idx
  ON ${SESSION_INPUT_EVENTS_TABLE} (input_id, event_id);

CREATE INDEX IF NOT EXISTS session_input_events_session_idx
  ON ${SESSION_INPUT_EVENTS_TABLE} (session_id, event_id);
`

/**
 * K1（schema v28）· Obsidian 知识库只读接入的持久面。
 *
 * 权威 vs 派生（字段权威矩阵登记在 `tools/field-authority.ts`）：
 * - `vault_bindings` = **AUTHORITATIVE**（绑定元数据是配置域真源；唯一写面
 *   `packages/core-services/obsidian-vault/src/store.ts`）；
 * - `vault_files` / `vault_chunks` / `vault_fts` = **DERIVED**（可从绑定 + 磁盘整库重建，
 *   笔记文件是唯一内容真源，索引零回写磁盘）。
 *
 * 纪律：
 * - 全部行带 `vault_id`：多库共存时相对路径不是全局身份（`vault_id` = sha256(realpath(root)) 前 16 hex）；
 * - `vault_fts` 照 `event_fts` 的建法（trigram 分词 + UNINDEXED 附属列），
 *   **非 contentless**：按 `vault_id + rel_path` DELETE 才能真正删掉行；
 * - `vault_chunks.tags_json` / `links_json` 是派生冗余（便于 tag 过滤与双链留痕），不改变 wire 契约；
 * - 本段只建表，不写任何业务行：绑定只能由用户显式 `vaultBind` 产生。
 */
export const VAULT_V28_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${VAULT_BINDINGS_TABLE} (
  vault_id TEXT PRIMARY KEY,
  root_path TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_sync_at INTEGER,
  last_error_json TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS ${VAULT_FILES_TABLE} (
  vault_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  mtime_ms INTEGER NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  scan_state TEXT NOT NULL CHECK (scan_state IN ('indexed', 'missing', 'error')),
  indexed_at INTEGER NOT NULL,
  PRIMARY KEY (vault_id, rel_path)
) STRICT;

CREATE TABLE IF NOT EXISTS ${VAULT_CHUNKS_TABLE} (
  vault_id TEXT NOT NULL,
  chunk_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL,
  heading_path_json TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  snippet TEXT NOT NULL,
  tags_json TEXT NOT NULL,
  links_json TEXT NOT NULL,
  PRIMARY KEY (vault_id, chunk_id)
) STRICT;

CREATE INDEX IF NOT EXISTS vault_chunks_file_idx
  ON ${VAULT_CHUNKS_TABLE} (vault_id, rel_path, ordinal);

CREATE VIRTUAL TABLE IF NOT EXISTS ${VAULT_FTS_TABLE} USING fts5(
  text,
  vault_id UNINDEXED,
  rel_path UNINDEXED,
  chunk_id UNINDEXED,
  tokenize='trigram'
);
`

/**
 * 派生索引重建脚本：**只丢三张派生表**，`vault_bindings` 与磁盘笔记零接触。
 *
 * 重建 = DROP 后重放 {@link VAULT_V28_SCHEMA}（幂等，绑定表 `IF NOT EXISTS` 不会丢数据）。
 * FTS5 虚拟表 DROP 会连带清掉影子表。
 */
export const VAULT_DERIVED_RESET_SQL = `
DROP TABLE IF EXISTS ${VAULT_FTS_TABLE};
DROP TABLE IF EXISTS ${VAULT_CHUNKS_TABLE};
DROP TABLE IF EXISTS ${VAULT_FILES_TABLE};
`

/**
 * K2（schema v29）· Obsidian 安全写入的持久面：operation 事实 + 写前恢复副本。
 *
 * 权威 vs 派生：
 * - `vault_operations` = **AUTHORITATIVE**（每次笔记写操作的持久事实：幂等键 / 状态机 /
 *   对账锚点 / 索引态；允许受控 UPDATE 推进状态，`SUCCEEDED` 后只能由对账显式出口收口）；
 * - `vault_backups` = **AUTHORITATIVE + APPEND_ONLY**（写前旧内容全文，只 INSERT；
 *   按 vault 保留最近 ≤200 行的裁剪是对账循环里的删除链动作，同 `artifact_versions` 口径）。
 *
 * 纪律：
 * - 两表都带 `vault_id`；相对路径不是全局身份；
 * - `vault_operations.operation_id` = 运行时生成的 ToolCall callId（不采信模型自带值）；
 * - `args_digest` = sha256(vaultId+relPath+kind+contentHash+expectedSha)，用于「同内容摘要返回首次结果」；
 * - 本段只建表，不写任何业务行：operation 只能由真实写工具产生。
 */
export const VAULT_V29_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${VAULT_OPERATIONS_TABLE} (
  operation_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('create', 'append', 'edit', 'delete')),
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'CONFLICT')),
  expected_sha256 TEXT,
  new_sha256 TEXT,
  patch TEXT,
  backup_ref TEXT,
  audit_ref TEXT,
  index_state TEXT NOT NULL CHECK (index_state IN ('SYNCED', 'PENDING', 'FAILED')),
  task_id TEXT,
  run_id TEXT,
  args_digest TEXT NOT NULL,
  error_json TEXT,
  reconciled_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS vault_operations_file_idx
  ON ${VAULT_OPERATIONS_TABLE} (vault_id, rel_path, created_at);

CREATE INDEX IF NOT EXISTS vault_operations_status_idx
  ON ${VAULT_OPERATIONS_TABLE} (vault_id, status);

CREATE INDEX IF NOT EXISTS vault_operations_digest_idx
  ON ${VAULT_OPERATIONS_TABLE} (vault_id, args_digest);

CREATE TABLE IF NOT EXISTS ${VAULT_BACKUPS_TABLE} (
  operation_id TEXT PRIMARY KEY,
  vault_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  prior_content TEXT NOT NULL,
  prior_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS vault_backups_vault_idx
  ON ${VAULT_BACKUPS_TABLE} (vault_id, created_at DESC);
`

/**
 * K2（schema v29）给 `vault_bindings` 追加的写开关列，**全新库与迁移库共用同一份语句**。
 *
 * 默认值纪律：`writable = 0`（默认只读）——绑定知识库或升级 K2 都**不会**自动获得写入能力；
 * 写开关只能由用户显式 `vaultSetWritable` 切换。列追加到列尾，fresh / migrated 列序一致。
 */
const VAULT_WRITABLE_COLUMN_SQL = `
ALTER TABLE ${VAULT_BINDINGS_TABLE} ADD COLUMN writable INTEGER NOT NULL DEFAULT 0;
`

/**
 * U9（schema v30）· 大文件覆盖的**写前快照**（任务侧证据，append-only）。
 *
 * 为什么是表而不是「文件 + 指针」（结论见任务卡 §3.1 的二选一）：
 * - 快照内容**有界**（采集口径 = 写入层旧文读取上限 `PINNED_WRITE_BEFORE_MAX_BYTES` 64KB，
 *   与 terminal-logs 那种无界日志不是一类），把 64KB 放进的代价远小于新目录 + 指针文件
 *   带来的第二清理入口与孤儿文件风险；
 * - 生命周期必须**随任务数据同生命周期**：表能进 `TASK_ATTACHED_TABLES` 删除链（一条 SQL
 *   谓词按 `task_id` 清），文件形态则要在 SQL 之外再挂一次文件清理（违反「不新增独立清理入口」）；
 * - 仓内既有同形先例 = `vault_backups`（K2 写前旧内容全文，append-only + 受控保留裁剪）。
 *
 * 纪律：
 * - `input_id` = 用户确认的写入 pin（`write-<requestId>`；一次 pin 只执行一次），
 *   `(task_id, input_id)` 唯一——同一 pin 不会产生第二条快照；
 * - `prior_sha256` / `prior_bytes` 是**被覆盖那一版真实文件**的事实（sha 与写入点版本校验
 *   同一份字节；`prior_bytes` 是整文件字节数，`prior_text` 可能是其前段并标 `truncated`）；
 * - 只 INSERT；清理只走 `data-scope.ts` 的任务删除链（动态表名，静态扫描不视为普通写点）；
 * - 不设外键（与 artifact_versions / vault_* 同口径）：删除链显式按 `task_id` 清理，
 *   `tasks` 级联只是兜底。
 */
export const TASK_WRITE_SNAPSHOTS_V30_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${TASK_WRITE_SNAPSHOTS_TABLE} (
  snapshot_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  input_id TEXT NOT NULL,
  path TEXT NOT NULL,
  prior_text TEXT NOT NULL,
  prior_sha256 TEXT NOT NULL,
  prior_bytes INTEGER NOT NULL,
  truncated INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS task_write_snapshots_pin_uidx
  ON ${TASK_WRITE_SNAPSHOTS_TABLE} (task_id, input_id);

CREATE INDEX IF NOT EXISTS task_write_snapshots_path_idx
  ON ${TASK_WRITE_SNAPSHOTS_TABLE} (task_id, path, created_at DESC);
`

/**
 * v29 → v30 迁移：只建一张新表（CREATE，不回填）。
 *
 * 快照只能由真实 `write_task_file` 覆盖分支产生；存量库不会凭空多出「历史写入的旧文」，
 * 因此没有数据搬运，也不伪造过去证据。
 */
export function migrateV29ToV30WriteSnapshots(db: DatabaseSync): void {
  db.exec(TASK_WRITE_SNAPSHOTS_V30_SCHEMA)
}

/** v30 同版本缺表修复：删表（人为）后幂等补齐结构，不动任何既有快照行。 */
function ensureV30WriteSnapshots(db: DatabaseSync): void {
  if (tableExists(db, TASK_WRITE_SNAPSHOTS_TABLE)) return
  migrateV29ToV30WriteSnapshots(db)
}

const USAGE_LEDGER_CREATED_AT_V31_SQL = `
CREATE INDEX IF NOT EXISTS usage_ledger_created_at_idx ON ${USAGE_LEDGER_TABLE} (created_at);
`

export function migrateV30ToV31UsageCreatedAtIndex(db: DatabaseSync): void {
  if (!tableExists(db, USAGE_LEDGER_TABLE)) return
  db.exec(USAGE_LEDGER_CREATED_AT_V31_SQL)
}

function ensureV31UsageCreatedAtIndex(db: DatabaseSync): void {
  migrateV30ToV31UsageCreatedAtIndex(db)
}

export const ASSISTANT_SCHEDULES_V32_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${ASSISTANT_SCHEDULES_TABLE} (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  source_session_id TEXT,
  result_session_id TEXT,
  push INTEGER NOT NULL DEFAULT 0,
  missed_policy TEXT NOT NULL,
  next_at INTEGER,
  last_fire_at INTEGER,
  last_result TEXT,
  last_error TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS assistant_schedules_due_idx
  ON ${ASSISTANT_SCHEDULES_TABLE} (status, next_at);

CREATE TABLE IF NOT EXISTS ${ASSISTANT_SCHEDULE_FIRES_TABLE} (
  id TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL,
  occurrence_at INTEGER NOT NULL,
  due_at INTEGER NOT NULL,
  fired_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  snooze_count INTEGER NOT NULL DEFAULT 0,
  read_at INTEGER
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS assistant_schedule_fires_once_uidx
  ON ${ASSISTANT_SCHEDULE_FIRES_TABLE} (schedule_id, occurrence_at);

CREATE INDEX IF NOT EXISTS assistant_schedule_fires_inbox_idx
  ON ${ASSISTANT_SCHEDULE_FIRES_TABLE} (read_at, due_at);
`

export function migrateV31ToV32AssistantSchedules(db: DatabaseSync): void {
  db.exec(ASSISTANT_SCHEDULES_V32_SCHEMA)
}

function ensureV32AssistantSchedules(db: DatabaseSync): void {
  if (tableExists(db, ASSISTANT_SCHEDULES_TABLE) && tableExists(db, ASSISTANT_SCHEDULE_FIRES_TABLE)) return
  migrateV31ToV32AssistantSchedules(db)
}

export const SESSION_FILES_V33_SCHEMA = `
CREATE TABLE IF NOT EXISTS ${SESSION_FILES_TABLE} (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL,
  format TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  preview_json TEXT,
  source TEXT NOT NULL,
  tool_call_id TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS session_files_group_version_uidx
  ON ${SESSION_FILES_TABLE} (group_id, version);

CREATE INDEX IF NOT EXISTS session_files_session_idx
  ON ${SESSION_FILES_TABLE} (session_id, created_at);
`

export function migrateV32ToV33SessionFiles(db: DatabaseSync): void {
  db.exec(SESSION_FILES_V33_SCHEMA)
}

function ensureV33SessionFiles(db: DatabaseSync): void {
  if (tableExists(db, SESSION_FILES_TABLE)) return
  migrateV32ToV33SessionFiles(db)
}

/** 全量 DDL。顺序：会话 → FTS → 压缩 → 领域 → 任务域 → 输入队列 → 知识库（v28 绑定 + 派生，v29 写操作 + 恢复副本）→ 任务侧写前快照（v30）。 */
export const SCHEMA_SQL = [SESSION_SCHEMA, FTS_SCHEMA, TASK_LOG_FTS_SCHEMA, COMPACTION_SCHEMA, DOMAIN_SCHEMA, TASK_DOMAIN_SCHEMA, SESSION_INPUTS_V27_SCHEMA, VAULT_V28_SCHEMA, VAULT_V29_SCHEMA, TASK_WRITE_SNAPSHOTS_V30_SCHEMA, ASSISTANT_SCHEDULES_V32_SCHEMA, SESSION_FILES_V33_SCHEMA].join('\n')

const INTERACTION_MODE_COLUMNS_SQL = `
ALTER TABLE tasks ADD COLUMN interaction_mode TEXT NOT NULL DEFAULT 'EXECUTE';
ALTER TABLE tasks ADD COLUMN approved_plan_version INTEGER;
ALTER TABLE tasks ADD COLUMN approved_contract_version INTEGER;
ALTER TABLE tasks ADD COLUMN approved_at INTEGER;
`

const AUDIT_OUTPUT_COLUMNS_SQL = `
ALTER TABLE ${AUDIT_RECORDS_TABLE} ADD COLUMN stdout TEXT;
ALTER TABLE ${AUDIT_RECORDS_TABLE} ADD COLUMN stderr TEXT;
ALTER TABLE ${AUDIT_RECORDS_TABLE} ADD COLUMN truncated INTEGER;
`

const AUDIT_LOG_PATH_COLUMN_SQL = `
ALTER TABLE ${AUDIT_RECORDS_TABLE} ADD COLUMN raw_log_path TEXT;
`

export const QUESTION_RISK_COLUMN_SQL = `ALTER TABLE ${QUESTION_RECORDS_TABLE} ADD COLUMN risk TEXT NOT NULL DEFAULT 'NORMAL';`

export const AUTHORIZATION_STEP_ID_COLUMN_SQL = `ALTER TABLE ${AUTHORIZATION_RECORDS_TABLE} ADD COLUMN step_id TEXT;`
export const AUTHORIZATION_USES_COUNT_COLUMN_SQL = `ALTER TABLE ${AUTHORIZATION_RECORDS_TABLE} ADD COLUMN uses_count INTEGER NOT NULL DEFAULT 0;`

const TASK_SCHEDULE_COLUMNS_SQL = `
ALTER TABLE tasks ADD COLUMN created_session_id TEXT;
ALTER TABLE tasks ADD COLUMN schedule_session_id TEXT;
ALTER TABLE tasks ADD COLUMN cron_expression TEXT;
ALTER TABLE tasks ADD COLUMN schedule_time_zone TEXT;
ALTER TABLE tasks ADD COLUMN schedule_enabled INTEGER NOT NULL DEFAULT 1;
`

const OCCURRENCE_KEY_COLUMNS_SQL = `
ALTER TABLE ${RUNS_TABLE} ADD COLUMN occurrence_key TEXT;
ALTER TABLE ${TURNS_TABLE} ADD COLUMN occurrence_key TEXT;
`

/** 全量 DDL + 追加列。只用于**空文件建库**（`openEngineDatabase` 的 fresh 分支，单事务）。 */
export const FRESH_SCHEMA_SQL = `${SCHEMA_SQL}\n${GUARDRAIL_VERSION_COLUMNS_SQL}\n${INTERACTION_MODE_COLUMNS_SQL}\n${AUDIT_OUTPUT_COLUMNS_SQL}\n${AUDIT_LOG_PATH_COLUMN_SQL}\n${CLIENT_COMMANDS_V14_REBUILD_SQL}\n${QUESTION_RISK_COLUMN_SQL}\n${AUTHORIZATION_STEP_ID_COLUMN_SQL}\n${AUTHORIZATION_USES_COUNT_COLUMN_SQL}\n${TASK_SCHEDULE_COLUMNS_SQL}\n${OCCURRENCE_KEY_COLUMNS_SQL}\n${CLAIM_LINK_COLUMNS_SQL}\n${MEMORY_LIFECYCLE_COLUMNS_SQL}\n${RUNS_TOOLS_SNAPSHOT_COLUMN_SQL}\n${SKILL_WHITELIST_COLUMNS_SQL}\n${VAULT_WRITABLE_COLUMN_SQL}`

export const MIGRATION_V1_TO_V2_SQL = `
ALTER TABLE tasks ADD COLUMN task_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tasks ADD COLUMN contract_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE tasks ADD COLUMN plan_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN active_question_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN origin_workspace TEXT;
ALTER TABLE tasks ADD COLUMN origin_task_id TEXT;
ALTER TABLE tasks ADD COLUMN current_step_index INTEGER;
ALTER TABLE tasks ADD COLUMN schedule_kind TEXT;
ALTER TABLE tasks ADD COLUMN scheduled_at INTEGER;
ALTER TABLE tasks ADD COLUMN last_trigger_at INTEGER;
ALTER TABLE tasks ADD COLUMN rule_snapshot_id TEXT;
ALTER TABLE tasks ADD COLUMN composition_snapshot_id TEXT;
ALTER TABLE tasks ADD COLUMN policy_snapshot_id TEXT;

ALTER TABLE task_steps ADD COLUMN depends_on TEXT NOT NULL DEFAULT '[]';
ALTER TABLE task_steps ADD COLUMN verifier TEXT;
ALTER TABLE task_steps ADD COLUMN side_effect_class TEXT NOT NULL DEFAULT 'NONE';
ALTER TABLE task_steps ADD COLUMN active_run_id TEXT;
ALTER TABLE task_steps ADD COLUMN idempotency_key TEXT;
ALTER TABLE task_steps ADD COLUMN artifact_path TEXT;
ALTER TABLE task_steps ADD COLUMN summary TEXT;
ALTER TABLE task_steps ADD COLUMN human_prompt TEXT;
ALTER TABLE task_steps ADD COLUMN schedule_resume_at INTEGER;
ALTER TABLE task_steps ADD COLUMN optional INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_steps ADD COLUMN implicit INTEGER NOT NULL DEFAULT 0;

UPDATE tasks SET status = upper(status);
UPDATE task_steps SET status = upper(status);

${TASK_DOMAIN_V2_SCHEMA}
`

/**
 * v2 → v3 就地迁移（D10 链式逐级）：四个新列 + 两张恢复证据表。
 *
 * 纪律与 v1→v2 相同：
 * 1. **加列顺序与 DOMAIN_SCHEMA 的新列顺序一致**（迁移库与全新库的 `table_info` 完全相同）；
 * 2. 新列全部可空（`missed_schedule_policy` / `poll_interval_ms` / `cancelling_since` /
 *    `compensating_action`），旧行语义不变（无调度 = 无策略、未取消 = 无 since、无补偿声明）；
 * 3. 本版**没有存量归一需求**（新列都从 NULL 起）。
 *
 * 由 {@link openEngineDatabase} 包在**单个事务**里执行：任何一句失败整体回滚、版本号不动。
 */
export const MIGRATION_V2_TO_V3_SQL = `
ALTER TABLE tasks ADD COLUMN missed_schedule_policy TEXT;
ALTER TABLE tasks ADD COLUMN poll_interval_ms INTEGER;
ALTER TABLE tasks ADD COLUMN cancelling_since INTEGER;

ALTER TABLE task_steps ADD COLUMN compensating_action TEXT;

${TASK_DOMAIN_V3_SCHEMA}
`

export const MIGRATION_V3_TO_V4_SQL = TASK_DOMAIN_V4_SCHEMA

export const MIGRATION_V4_TO_V5_SQL = `
${GUARDRAIL_VERSION_COLUMNS_SQL}

${TASK_DOMAIN_V5_SCHEMA}
`

export const MIGRATION_V5_TO_V6_SQL = TASK_DOMAIN_V6_SCHEMA

export const MIGRATION_V6_TO_V7_SQL = TASK_DOMAIN_V7_SCHEMA

export const MIGRATION_V7_TO_V8_SQL = INTERACTION_MODE_COLUMNS_SQL

export const MIGRATION_V8_TO_V9_SQL = TASK_DOMAIN_V9_SCHEMA

export const MIGRATION_V9_TO_V10_SQL = AUDIT_OUTPUT_COLUMNS_SQL

export const MIGRATION_V10_TO_V11_SQL = `${TASK_DOMAIN_V11_SCHEMA}\n${AUDIT_LOG_PATH_COLUMN_SQL}`

export const MIGRATION_V11_TO_V12_SQL = TASK_DOMAIN_V12_SCHEMA

export const MIGRATION_V12_TO_V13_SQL = `
DROP TABLE IF EXISTS ${MEMORY_ASSETS_TABLE};
DROP TABLE IF EXISTS ${CORRECTION_CASES_TABLE};
DROP TABLE IF EXISTS ${APPLICABLE_RULE_SETS_TABLE};

${TASK_DOMAIN_V13_SCHEMA}
`

export function migrateV13ToV14(db: DatabaseSync): void {
  const tableExists = (table: string): boolean =>
    db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined
  const columns = (table: string): string[] =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name)

  if (tableExists(CLIENT_COMMANDS_TABLE) && !columns(CLIENT_COMMANDS_TABLE).includes('payload_hash')) {
    // 重建而不是 ALTER ADD：列序与全新库一致（payload_hash 在 created_at 之前）。
    db.exec(CLIENT_COMMANDS_V14_REBUILD_SQL)
  }

  if (tableExists(TOOL_CALLS_TABLE)) {
    db.exec(`
CREATE TABLE tool_calls_v14 (
  id TEXT PRIMARY KEY,
  run_id TEXT REFERENCES runs(id) ON DELETE CASCADE,
  task_id TEXT,
  session_id TEXT,
  name TEXT NOT NULL,
  args_digest TEXT NOT NULL,
  idempotency_key TEXT,
  result_ref TEXT,
  exit_code INTEGER,
  usage TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
INSERT INTO tool_calls_v14 (id, run_id, task_id, session_id, name, args_digest, idempotency_key, result_ref, exit_code, usage, status, created_at, updated_at)
SELECT t.id, t.run_id, r.task_id, NULL, t.name, t.args_digest, t.idempotency_key, t.result_ref, t.exit_code, t.usage, t.status, t.created_at, t.updated_at
FROM tool_calls t LEFT JOIN runs r ON r.id = t.run_id;
DROP TABLE tool_calls;
ALTER TABLE tool_calls_v14 RENAME TO tool_calls;
CREATE UNIQUE INDEX IF NOT EXISTS tool_calls_idempotency_idx
  ON tool_calls (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS tool_calls_run_idx ON tool_calls (run_id, created_at);
CREATE INDEX IF NOT EXISTS tool_calls_task_idx ON tool_calls (task_id, created_at);
CREATE INDEX IF NOT EXISTS tool_calls_session_idx ON tool_calls (session_id, created_at);
`)
  }

  if (tableExists(USAGE_LEDGER_TABLE)) {
    db.exec(`
CREATE TABLE usage_ledger_v14 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  session_id TEXT,
  run_id TEXT,
  turn_id TEXT,
  tool_call_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  extras TEXT,
  mark TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
INSERT INTO usage_ledger_v14 (id, task_id, session_id, run_id, turn_id, tool_call_id, provider_id, model_id, input_tokens, output_tokens, cached_tokens, reasoning_tokens, extras, mark, created_at)
SELECT id, task_id, NULL, run_id, turn_id, tool_call_id, provider_id, model_id, input_tokens, output_tokens, cached_tokens, reasoning_tokens, extras, mark, created_at
FROM usage_ledger;
DROP TABLE usage_ledger;
ALTER TABLE usage_ledger_v14 RENAME TO usage_ledger;
CREATE INDEX IF NOT EXISTS usage_ledger_task_idx ON usage_ledger (task_id, created_at);
CREATE INDEX IF NOT EXISTS usage_ledger_model_idx ON usage_ledger (provider_id, model_id);
CREATE INDEX IF NOT EXISTS usage_ledger_session_idx ON usage_ledger (session_id, created_at);
`)
  }
}

export const MIGRATION_V14_TO_V15_SQL = TASK_DOMAIN_V15_SCHEMA

export const MIGRATION_V15_TO_V16_SQL = TASK_LOG_FTS_SCHEMA

export function migrateV16ToV17(db: DatabaseSync): void {
  if (!tableExists(db, QUESTION_RECORDS_TABLE)) db.exec(TASK_DOMAIN_V9_SCHEMA)
  if (!tableColumns(db, QUESTION_RECORDS_TABLE).includes('risk')) db.exec(QUESTION_RISK_COLUMN_SQL)
}

export const MIGRATION_V17_TO_V18_SQL = TASK_DOMAIN_V18_SCHEMA

export function migrateV18ToV19(db: DatabaseSync): void {
  if (!tableExists(db, AUTHORIZATION_RECORDS_TABLE)) return
  const columns = tableColumns(db, AUTHORIZATION_RECORDS_TABLE)
  if (!columns.includes('step_id')) db.exec(AUTHORIZATION_STEP_ID_COLUMN_SQL)
  if (!columns.includes('uses_count')) db.exec(AUTHORIZATION_USES_COUNT_COLUMN_SQL)
}

export function migrateV19ToV20(db: DatabaseSync): void {
  ensureV20ScheduleColumns(db)
  db.exec(TASK_DOMAIN_V20_SCHEMA)
  pauseLegacySchedulesWithoutRoute(db)
}

function pauseLegacySchedulesWithoutRoute(db: DatabaseSync): void {
  if (!tableExists(db, 'tasks')) return
  if (!tableColumns(db, 'tasks').includes('schedule_enabled')) return
  const rows = db
    .prepare(
      `SELECT id, title FROM tasks
       WHERE schedule_session_id IS NULL
         AND upper(status) IN ('SCHEDULED_POLL', 'SCHEDULED_ONCE')
       ORDER BY id`,
    )
    .all() as Array<{ id: string; title: string | null }>
  if (rows.length === 0) return

  const now = Date.now()
  const pause = db.prepare('UPDATE tasks SET schedule_enabled = 0 WHERE id = ?')
  const notify = db.prepare(
    `INSERT OR IGNORE INTO ${NOTIFICATIONS_TABLE} (
       notification_id, notification_kind, source_kind, source_id, recipient_session_id,
       task_id, occurrence_key, severity, delivery_state, channel, target_kind, target_id,
       summary, attempt_count, last_error, version, created_at, delivered_at, read_at, updated_at
     ) VALUES (?, ?, ?, ?, NULL, ?, NULL, 'HIGH', 'GENERATED', 'IN_APP', 'TASK', ?, ?, 0, NULL, 1, ?, NULL, NULL, ?)`,
  )
  for (const row of rows) {
    const taskId = String(row.id)
    const sourceId = `route-required:${taskId}`
    const title = row.title === null ? '' : String(row.title).slice(0, 80)
    const summary = title.length === 0
      ? `旧定时任务 ${taskId} 没有可用的执行 Session 路由，已在升级时暂停；请选择路由后恢复。`
      : `旧定时任务「${title}」（${taskId}）没有可用的执行 Session 路由，已在升级时暂停；请选择路由后恢复。`
    pause.run(taskId)
    notify.run(
      notificationIdOf({
        channel: 'IN_APP',
        notificationKind: 'SCHEDULE_ROUTE_REQUIRED',
        sourceKind: 'SYSTEM',
        sourceId,
      }),
      'SCHEDULE_ROUTE_REQUIRED',
      'SYSTEM',
      sourceId,
      taskId,
      taskId,
      summary,
      now,
      now,
    )
  }
}

export function migrateV22ToV23(db: DatabaseSync): void {
  db.exec(TASK_DOMAIN_V23_SCHEMA)
  db.exec(ARTIFACT_FTS_SCHEMA)
}

export function migrateV23ToV24Gateway(db: DatabaseSync): void {
  if (!tableExists(db, TOOL_DISCLOSURE_SNAPSHOTS_TABLE)) db.exec(TOOL_DISCLOSURE_V24_SCHEMA)
  if (tableExists(db, RUNS_TABLE) && !tableColumns(db, RUNS_TABLE).includes('tools_snapshot_id')) {
    db.exec(RUNS_TOOLS_SNAPSHOT_COLUMN_SQL)
  }
}

export function migrateV23ToV24SkillWorkflow(db: DatabaseSync): void {
  db.exec(TASK_DOMAIN_V24_SKILL_WORKFLOW_SCHEMA)
}

/** v23 → v24 的合成入口：两段按序执行（T01 → T02），供迁移链与测试共用。 */
export function migrateV23ToV24(db: DatabaseSync): void {
  migrateV23ToV24Gateway(db)
  migrateV23ToV24SkillWorkflow(db)
}

/**
 * 迁移链（D10）：**每级一条记录、每级一个事务**，一次 open 内顺序跑完。
 *
 * 为什么要逐级而不是「v1 直达 v3」：每级迁移都被自己的测试锁定，链式复用既有资产；
 * 跳级 SQL 等于第二套等价实现，迟早与链式漂移。
 * `to` 是**字面量目标版本**，不用 `SCHEMA_VERSION` 常量——否则未来再升版本时，
 * 只跑完 v1→v2 的库会被谎报成最新版。
 */
const MIGRATIONS: ReadonlyArray<MigrationStep> = [
  { from: 1, to: 2, sql: MIGRATION_V1_TO_V2_SQL },
  { from: 2, to: 3, sql: MIGRATION_V2_TO_V3_SQL },
  { from: 3, to: 4, sql: MIGRATION_V3_TO_V4_SQL },
  { from: 4, to: 5, sql: MIGRATION_V4_TO_V5_SQL },
  { from: 5, to: 6, sql: MIGRATION_V5_TO_V6_SQL },
  { from: 6, to: 7, sql: MIGRATION_V6_TO_V7_SQL },
  { from: 7, to: 8, sql: MIGRATION_V7_TO_V8_SQL },
  { from: 8, to: 9, sql: MIGRATION_V8_TO_V9_SQL },
  { from: 9, to: 10, sql: MIGRATION_V9_TO_V10_SQL },
  { from: 10, to: 11, sql: MIGRATION_V10_TO_V11_SQL },
  { from: 11, to: 12, sql: MIGRATION_V11_TO_V12_SQL },
  { from: 12, to: 13, sql: MIGRATION_V12_TO_V13_SQL },
  { from: 13, to: 14, run: migrateV13ToV14 },
  { from: 14, to: 15, sql: MIGRATION_V14_TO_V15_SQL },
  { from: 15, to: 16, sql: MIGRATION_V15_TO_V16_SQL },
  { from: 16, to: 17, run: migrateV16ToV17 },
  { from: 17, to: 18, sql: MIGRATION_V17_TO_V18_SQL },
  { from: 18, to: 19, run: migrateV18ToV19 },
  { from: 19, to: 20, run: migrateV19ToV20 },
  { from: 20, to: 21, run: migrateV20ToV21 },
  { from: 21, to: 22, run: migrateV21ToV22 },
  { from: 22, to: 23, run: migrateV22ToV23 },
  { from: 23, to: 24, run: migrateV23ToV24 },
  { from: 24, to: 25, run: migrateV24ToV25Profile },
  { from: 25, to: 26, run: migrateV25ToV26 },
  { from: 26, to: 27, run: migrateV26ToV27SessionInputs },
  { from: 27, to: 28, run: migrateV27ToV28Vault },
  { from: 28, to: 29, run: migrateV28ToV29Vault },
  { from: 29, to: 30, run: migrateV29ToV30WriteSnapshots },
  { from: 30, to: 31, run: migrateV30ToV31UsageCreatedAtIndex },
  { from: 31, to: 32, run: migrateV31ToV32AssistantSchedules },
  { from: 32, to: 33, run: migrateV32ToV33SessionFiles },
]

/** FTS 读模型的重建脚本：派生设施允许整体丢弃。 */
export const FTS_REBUILD_SQL = `
DROP TABLE IF EXISTS ${FTS_TABLE};
DROP TABLE IF EXISTS ${FTS_STATE_TABLE};
DROP TABLE IF EXISTS ${TASK_LOG_FTS_TABLE};
DROP TABLE IF EXISTS ${TASK_LOG_FTS_STATE_TABLE};
${FTS_SCHEMA}
${TASK_LOG_FTS_SCHEMA}
`

/**
 * 迁移链的一跳（`to` 是字面量目标版本）。导出仅为测试注入假迁移。
 *
 * `sql` 与 `run` 二选一：`run` 用于「必须按表存在性分支」的迁移
 * （SQLite 的 ALTER / 重建没有 IF EXISTS 形式）。
 */
export interface MigrationStep {
  from: number
  to: number
  sql?: string
  run?: (db: DatabaseSync) => void
}

export interface PreMigrationOptions {
  /** 备份根目录；缺省 = 库文件同目录下的 `backups/`（生产即 `~/.agent_engine/backups`）。 */
  backupDir?: string
  /** 工作区产物目录（备份集的一部分）。 */
  workspaceDir?: string | null
  /** 距上次快照未超过该间隔则复用（默认 30 分钟）。 */
  minIntervalMs?: number
  now?: () => number
  onAlert?: (alert: BackupAlert) => void
  /**
   * 快照失败时的处置：`abort`（默认）中止迁移——没有回滚点就不动库；
   * `continue` 只报警继续（用户明确接受「升级但无回滚点」时才该用）。
   */
  onFailure?: 'abort' | 'continue'
}

/** 迁移前快照失败且策略为 abort 时抛出（库未被改动）。 */
export class EnginePreMigrationSnapshotError extends Error {
  readonly dbPath: string
  readonly backupError: string

  constructor(dbPath: string, backupError: string) {
    super(
      `拒绝迁移数据库 ${dbPath}：迁移前一致性快照失败（${backupError}）。`
      + '没有回滚点就不动库——请先处理备份目录（磁盘空间 / 权限）后重试。',
    )
    this.name = 'EnginePreMigrationSnapshotError'
    this.dbPath = dbPath
    this.backupError = backupError
  }
}

export interface OpenEngineDatabaseOptions {
  /** 库文件路径；测试一律传临时目录，绝不指向 ~/.agent_engine。 */
  dbPath: string
  /** 只读打开（检索 CLI 用）：不跑 WAL 设置、不建表、不改库。 */
  readOnly?: boolean
  /** 迁移前一致性快照；缺省不开（见 {@link PreMigrationOptions}）。 */
  preMigration?: PreMigrationOptions
  /** 注入缝：迁移链（测试假迁移用）；缺省 = 真实链。 */
  migrations?: readonly MigrationStep[]
  /** 注入缝：迁移目标版本；缺省 = `SCHEMA_VERSION`。 */
  targetSchemaVersion?: number
  onMigrated?: (info: OpenEngineMigrationInfo) => void
}

export interface OpenEngineMigrationInfo {
  dbPath: string
  from: number
  to: number
}

function pragmaNumber(db: DatabaseSync, name: string): number {
  const row = db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined
  const value = row?.[name]
  return typeof value === 'number' ? value : Number(value ?? 0)
}

/**
 * v12→v13 的**运行时非空保护**（P1-8）：重建会 DROP 三张 v1 骨架表，所以先查行数。
 * 只对「打开时 user_version === 12」这一跳生效（通用迁移机制不做过度设计）；
 * 表不存在按 0 行处理（marker-only 测试夹具 / 半迁移库）。
 */
function assertV13RebuildHasNoSkeletonData(dbPath: string, db: DatabaseSync): void {
  const countRows = (table: string): number => {
    const exists = db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    if (exists === undefined) return 0
    return Number((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n)
  }
  const tableCounts: Record<string, number> = {
    [MEMORY_ASSETS_TABLE]: countRows(MEMORY_ASSETS_TABLE),
    [CORRECTION_CASES_TABLE]: countRows(CORRECTION_CASES_TABLE),
    [APPLICABLE_RULE_SETS_TABLE]: countRows(APPLICABLE_RULE_SETS_TABLE),
  }
  if (Object.values(tableCounts).some((count) => count > 0)) {
    throw new EngineDatabaseMigrationBlockedError(dbPath, 12, tableCounts)
  }
}

/**
 * `BEGIN IMMEDIATE` 事务（写者立即拿写锁，避免升级锁时死锁）。
 * 引擎库与迁移共用这一份实现：schema 迁移和领域命令必须是同一种事务语义。
 */
export function withImmediateTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = run()
    db.exec('COMMIT')
    return value
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 回滚失败通常意味着事务已被 SQLite 自行中止；把原始错误抛出去更重要。
    }
    throw error
  }
}

function runPreMigrationSnapshot(dbPath: string, options: PreMigrationOptions): void {
  const result = maybePreMigrationSnapshot({
    dbPath,
    ...(options.backupDir === undefined ? {} : { backupDir: options.backupDir }),
    workspaceDir: options.workspaceDir ?? null,
    ...(options.minIntervalMs === undefined ? {} : { minIntervalMs: options.minIntervalMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.onAlert === undefined ? {} : { onAlert: options.onAlert }),
  })
  if (result.reason !== 'failed') return
  const message = result.error ?? '未知错误'
  if ((options.onFailure ?? 'abort') === 'abort') {
    throw new EnginePreMigrationSnapshotError(dbPath, message)
  }
  process.stderr.write(`persistence: warning: 迁移前快照失败，按 onFailure=continue 继续迁移：${message}\n`)
}

/**
 * 表是否存在（迁移侧的防御判定共用；不做「缺表按空表处理」的语义猜测）。
 */
function tableExists(db: DatabaseSync, table: string): boolean {
  return db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined
}

/** 表的列名清单（迁移 / 同版本修复共用）。表不存在时返回空数组，由调用方先判存在性。 */
function tableColumns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => String(row.name))
}

/**
 * v14 同版本缺表修复（P3-1 修单）：`SCHEMA_SQL` 里的 v11 DDL 是冻结的（不含 payload_hash）。
 * 如果 v14 库被人为 DROP 掉 client_commands，同版本补齐会重建出 v11 形状——这里再执行一次
 * v14 重建，把 payload_hash 加回来。已有正确列时不动数据。
 */
function ensureV14ClientCommandsTable(db: DatabaseSync): void {
  if (!tableExists(db, CLIENT_COMMANDS_TABLE)) return
  if (tableColumns(db, CLIENT_COMMANDS_TABLE).includes('payload_hash')) return
  db.exec(CLIENT_COMMANDS_V14_REBUILD_SQL)
}

/**
 * v17 同版本缺列修复（照 {@link ensureV14ClientCommandsTable} 的先例）：
 * 同版本打开会幂等执行 `SCHEMA_SQL`，而其中的 v9 DDL 是冻结资产（不含 `risk`）。
 * 如果有人删掉 `user_questions`，补齐出来的表会缺 `risk`，之后任何提问读写都会失败——
 * 这里把列补回去（表不存在时 no-op，让 `SCHEMA_SQL` 的建表结果保持原样）。
 * 已有 `risk` 列时不动任何数据。
 */
function ensureV17QuestionRiskColumn(db: DatabaseSync): void {
  if (!tableExists(db, QUESTION_RECORDS_TABLE)) return
  if (tableColumns(db, QUESTION_RECORDS_TABLE).includes('risk')) return
  db.exec(QUESTION_RISK_COLUMN_SQL)
}

/**
 * v19 同版本缺列修复（照 {@link ensureV17QuestionRiskColumn} 的先例）：
 * 同版本打开会幂等执行 `SCHEMA_SQL`，而其中的 v6 授权表 DDL 是冻结资产（不含 v19 两列）。
 * 如果有人删掉 `authorization_records`，补齐出来的表会缺 `step_id` / `uses_count`，
 * 之后授权读写（含 STEP / RUN 归属）都会失败——这里把列补回去；表不存在时 no-op。
 * 已有列时不动任何数据。
 */
function ensureV19AuthorizationColumns(db: DatabaseSync): void {
  if (!tableExists(db, AUTHORIZATION_RECORDS_TABLE)) return
  const columns = tableColumns(db, AUTHORIZATION_RECORDS_TABLE)
  if (!columns.includes('step_id')) db.exec(AUTHORIZATION_STEP_ID_COLUMN_SQL)
  if (!columns.includes('uses_count')) db.exec(AUTHORIZATION_USES_COUNT_COLUMN_SQL)
}

/**
 * v20 同版本缺列修复（照 {@link ensureV19AuthorizationColumns} 的先例）：
 * 同版本打开会幂等执行 `SCHEMA_SQL`，而其中的 `tasks` / `runs` / `turns` DDL 是冻结资产
 * （不含 v20 新列）。如果有人删表，补齐出来的表会缺调度列 / occurrence_key；
 * 这里只补列（表不存在时 no-op），已有列时不动任何数据。
 *
 * 迁移跳复用同一份语句：全新库与迁移库的列序 / 类型 / 默认值天然一致。
 */
function ensureV20ScheduleColumns(db: DatabaseSync): void {
  if (tableExists(db, 'tasks')) {
    const columns = tableColumns(db, 'tasks')
    const additions: Array<[string, string]> = [
      ['created_session_id', 'ALTER TABLE tasks ADD COLUMN created_session_id TEXT;'],
      ['schedule_session_id', 'ALTER TABLE tasks ADD COLUMN schedule_session_id TEXT;'],
      ['cron_expression', 'ALTER TABLE tasks ADD COLUMN cron_expression TEXT;'],
      ['schedule_time_zone', 'ALTER TABLE tasks ADD COLUMN schedule_time_zone TEXT;'],
      ['schedule_enabled', 'ALTER TABLE tasks ADD COLUMN schedule_enabled INTEGER NOT NULL DEFAULT 1;'],
    ]
    for (const [name, sql] of additions) {
      if (!columns.includes(name)) db.exec(sql)
    }
  }
  if (tableExists(db, RUNS_TABLE) && !tableColumns(db, RUNS_TABLE).includes('occurrence_key')) {
    db.exec(`ALTER TABLE ${RUNS_TABLE} ADD COLUMN occurrence_key TEXT;`)
  }
  if (tableExists(db, TURNS_TABLE) && !tableColumns(db, TURNS_TABLE).includes('occurrence_key')) {
    db.exec(`ALTER TABLE ${TURNS_TABLE} ADD COLUMN occurrence_key TEXT;`)
  }
}

export function migrateV20ToV21(db: DatabaseSync): void {
  ensureV21ClaimColumns(db)
  db.exec(TASK_DOMAIN_V21_SCHEMA)
}

function ensureV21ClaimColumns(db: DatabaseSync): void {
  const additions: Array<[string, string, string]> = [
    [RUNS_TABLE, 'claim_id', `ALTER TABLE ${RUNS_TABLE} ADD COLUMN claim_id TEXT;`],
    [TURNS_TABLE, 'claim_id', `ALTER TABLE ${TURNS_TABLE} ADD COLUMN claim_id TEXT;`],
    [SCHEDULE_OCCURRENCES_TABLE, 'claim_id', `ALTER TABLE ${SCHEDULE_OCCURRENCES_TABLE} ADD COLUMN claim_id TEXT;`],
    [USAGE_LEDGER_TABLE, 'watchdog_call_id', `ALTER TABLE ${USAGE_LEDGER_TABLE} ADD COLUMN watchdog_call_id TEXT;`],
  ]
  for (const [table, column, sql] of additions) {
    if (tableExists(db, table) && !tableColumns(db, table).includes(column)) db.exec(sql)
  }
}

export function migrateV21ToV22(db: DatabaseSync): void {
  ensureV22MemoryLifecycle(db)
}

function ensureV22MemoryLifecycle(db: DatabaseSync): void {
  const additions: Array<[string, string, string]> = [
    ['tasks', 'task_type', `ALTER TABLE tasks ADD COLUMN task_type TEXT NOT NULL DEFAULT 'GENERAL';`],
    ['task_steps', 'rule_snapshot_id', `ALTER TABLE task_steps ADD COLUMN rule_snapshot_id TEXT;`],
    [USAGE_LEDGER_TABLE, 'memory_check_id', `ALTER TABLE ${USAGE_LEDGER_TABLE} ADD COLUMN memory_check_id TEXT;`],
  ]
  for (const [table, column, sql] of additions) {
    if (tableExists(db, table) && !tableColumns(db, table).includes(column)) db.exec(sql)
  }
  db.exec(TASK_DOMAIN_V22_SCHEMA)
  seedMemoryAssetVersionBaseline(db)
}

/**
 * 为现有资产补 baseline 版本行（迁移 / 同版本修复共用）。
 *
 * 只补「该 (asset_id, version) 还没有版本行」的资产：领域层从 v22 起的每次变化都会同事务
 * 追加版本行；这条兜底只处理迁移存量与手工插入的无版本资产，不覆盖已有历史。
 */
function seedMemoryAssetVersionBaseline(db: DatabaseSync): void {
  if (!tableExists(db, MEMORY_ASSETS_TABLE) || !tableExists(db, MEMORY_ASSET_VERSIONS_TABLE)) return
  const assets = db.prepare(
    `SELECT asset_id, version, state, scope, content, source_refs, approved_by, approved_at,
            created_at, updated_at
       FROM ${MEMORY_ASSETS_TABLE}
      ORDER BY asset_id`,
  ).all() as Array<Record<string, unknown>>
  const exists = db.prepare(
    `SELECT 1 AS hit FROM ${MEMORY_ASSET_VERSIONS_TABLE} WHERE asset_id = ? AND version = ?`,
  )
  const enforcements = db.prepare(
    `SELECT enforcement_id, asset_id, version, kind, validator_ref, workflow_step_id, on_failure, created_at
       FROM ${RULE_ENFORCEMENTS_TABLE}
      WHERE asset_id = ?
      ORDER BY created_at, rowid`,
  )
  const insert = db.prepare(
    `INSERT OR IGNORE INTO ${MEMORY_ASSET_VERSIONS_TABLE}
      (version_id, asset_id, version, state, scope, content, source_refs, enforcement_json,
       suspect_evidence_refs, recovery_review_refs, reason, approved_by, approved_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', '[]', ?, ?, ?, ?)`,
  )
  for (const asset of assets) {
    const assetId = String(asset.asset_id)
    const version = Number(asset.version)
    if (exists.get(assetId, version) !== undefined) continue
    const enforcementRows = enforcements.all(assetId).map((row) => ({
      enforcement_id: String(row.enforcement_id),
      asset_id: String(row.asset_id),
      version: Number(row.version),
      kind: String(row.kind),
      validator_ref: row.validator_ref === null || row.validator_ref === undefined ? null : String(row.validator_ref),
      workflow_step_id:
        row.workflow_step_id === null || row.workflow_step_id === undefined ? null : String(row.workflow_step_id),
      on_failure: String(row.on_failure),
      created_at: Number(row.created_at),
    }))
    insert.run(
      `mav_${assetId}_v${String(version)}`,
      assetId,
      version,
      String(asset.state),
      String(asset.scope),
      String(asset.content),
      String(asset.source_refs),
      JSON.stringify(enforcementRows),
      'baseline: schema v22 migration',
      asset.approved_by === null || asset.approved_by === undefined ? null : String(asset.approved_by),
      asset.approved_at === null || asset.approved_at === undefined ? null : Number(asset.approved_at),
      Number(asset.updated_at ?? asset.created_at),
    )
  }
}

/**
 * v23 同版本缺表修复（照 {@link ensureV22MemoryLifecycle} 的先例）。
 *
 * 正常路径由 `SCHEMA_SQL` 的 `CREATE TABLE IF NOT EXISTS` 补齐；这里额外兜住
 * 「人为删掉 v23 新表」的同版本库（`artifact_fts` 是虚表，`sqlite_master` 判存在）。
 */
function ensureV23DataGovernance(db: DatabaseSync): void {
  const missing = (table: string): boolean =>
    db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE name = ?").get(table) === undefined
  if (!missing(DELETION_RECORDS_TABLE) && !missing(ARTIFACT_FTS_TABLE)) return
  db.exec(TASK_DOMAIN_V23_SCHEMA)
  db.exec(ARTIFACT_FTS_SCHEMA)
}

/**
 * v24 同版本缺表 / 缺列修复（照 v23 先例）。
 *
 * 正常路径由 `SCHEMA_SQL` / `FRESH_SCHEMA_SQL` 幂等补齐；这里兜住「手工删掉披露快照表」
 * 或「runs 缺 tools_snapshot_id」的同版本库。表不存在时只建表；列缺失才补列，不动数据。
 */
function ensureV24ToolDisclosure(db: DatabaseSync): void {
  if (!tableExists(db, TOOL_DISCLOSURE_SNAPSHOTS_TABLE)) db.exec(TOOL_DISCLOSURE_V24_SCHEMA)
  if (tableExists(db, RUNS_TABLE) && !tableColumns(db, RUNS_TABLE).includes('tools_snapshot_id')) {
    db.exec(RUNS_TOOLS_SNAPSHOT_COLUMN_SQL)
  }
}

/** v24 同版本修复（T02 段）：三张新表缺任一张就整段幂等重建。 */
function ensureV24SkillWorkflow(db: DatabaseSync): void {
  if (tableExists(db, SKILLS_TABLE) && tableExists(db, WORKFLOW_RUNS_TABLE) && tableExists(db, WORKFLOW_RUN_STEPS_TABLE)) {
    return
  }
  db.exec(TASK_DOMAIN_V24_SKILL_WORKFLOW_SCHEMA)
}

export function migrateV24ToV25Profile(db: DatabaseSync): void {
  db.exec(COMPOSITION_SNAPSHOT_V25_SCHEMA)
}

/** v25 同版本缺表修复：两张组合快照表缺任一张就整段幂等重建（不重建数据）。 */
function ensureV25CompositionSnapshots(db: DatabaseSync): void {
  if (tableExists(db, COMPOSITION_SNAPSHOTS_TABLE) && tableExists(db, COMPOSITION_SNAPSHOT_POINTERS_TABLE)) return
  migrateV24ToV25Profile(db)
}

export function migrateV25ToV26SkillWhitelist(db: DatabaseSync): void {
  if (!tableExists(db, SKILLS_TABLE)) return
  const columns = tableColumns(db, SKILLS_TABLE)
  const additions: Array<[string, string]> = [
    ['whitelisted', `ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelisted INTEGER NOT NULL DEFAULT 0;`],
    ['whitelist_digest', `ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelist_digest TEXT;`],
    ['whitelisted_at', `ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelisted_at INTEGER;`],
    ['whitelisted_by', `ALTER TABLE ${SKILLS_TABLE} ADD COLUMN whitelisted_by TEXT;`],
  ]
  for (const [name, sql] of additions) {
    if (!columns.includes(name)) db.exec(sql)
  }
}

/** v26 同版本缺列修复（照 {@link migrateV25ToV26SkillWhitelist} 的幂等实现）。 */
function ensureV26SkillWhitelist(db: DatabaseSync): void {
  migrateV25ToV26SkillWhitelist(db)
}

export function migrateV25ToV26Generation(db: DatabaseSync): void {
  db.exec(ARTIFACT_VERSIONS_V26_SCHEMA)
}

export function migrateV25ToV26Research(db: DatabaseSync): void {
  db.exec(EVIDENCE_CONFLICTS_V26_SCHEMA)
}

/**
 * v25 → v26 的合成入口：白名单段 → 生成段 → 研究段。
 *
 * 三段各建 / 各补自己的资产（白名单只 ALTER `skills`，生成段只建 `artifact_versions`，
 * 研究段只建 `evidence_conflicts`），顺序无关、互不改表；`user_version` 由迁移步
 * 一次到位 26。供迁移链与迁移测试共用。
 */
export function migrateV25ToV26(db: DatabaseSync): void {
  migrateV25ToV26SkillWhitelist(db)
  migrateV25ToV26Generation(db)
  migrateV25ToV26Research(db)
}

/** v26 同版本缺表修复：版本链表 / 冲突表缺了就幂等重建（不重建数据）。 */
function ensureV26Generation(db: DatabaseSync): void {
  if (tableExists(db, ARTIFACT_VERSIONS_TABLE)) return
  migrateV25ToV26Generation(db)
}

function ensureV26Research(db: DatabaseSync): void {
  migrateV25ToV26Research(db)
}

/**
 * 方案 15（v26 → v27）：只建会话输入队列两表，`user_version` 一次到位 27。
 *
 * 不写任何业务行、不回填——队列行只能由真实提交产生。函数幂等
 * （`CREATE TABLE IF NOT EXISTS`），同版本缺表修复也复用它。
 */
export function migrateV26ToV27SessionInputs(db: DatabaseSync): void {
  db.exec(SESSION_INPUTS_V27_SCHEMA)
}

/** v27 同版本缺表修复：两表缺任一张就整段幂等重建（不重建数据）。 */
function ensureV27SessionInputs(db: DatabaseSync): void {
  if (tableExists(db, SESSION_INPUTS_TABLE) && tableExists(db, SESSION_INPUT_EVENTS_TABLE)) return
  migrateV26ToV27SessionInputs(db)
}

/**
 * K1（v27 → v28）：只建知识库绑定表 + 三张派生读模型，`user_version` 一次到位 28。
 *
 * **只写自己段**：不碰任务域、不碰输入队列、不写任何业务行——绑定只能由用户显式
 * `vaultBind` 产生，索引只能由真实扫描产生。函数幂等（`CREATE {TABLE|VIRTUAL TABLE}
 * IF NOT EXISTS`），同版本缺表修复也复用它。
 */
export function migrateV27ToV28Vault(db: DatabaseSync): void {
  db.exec(VAULT_V28_SCHEMA)
}

/** v28 同版本缺表修复：四张表缺任一张就整段幂等重建（不重建数据）。 */
function ensureV28Vault(db: DatabaseSync): void {
  if (
    tableExists(db, VAULT_BINDINGS_TABLE)
    && tableExists(db, VAULT_FILES_TABLE)
    && tableExists(db, VAULT_CHUNKS_TABLE)
    && tableExists(db, VAULT_FTS_TABLE)
  ) return
  migrateV27ToV28Vault(db)
}

/**
 * K2（v28 → v29）：`vault_bindings` 追加写开关列 + 两张写操作表，`user_version` 一次到位 29。
 *
 * **只写自己段**：不碰任务域 / 派生索引 / 任何绑定行——`writable` 只补列，**存量绑定一律只读**
 * （默认 0；写开关必须由用户显式 `vaultSetWritable` 打开）。`ALTER` 没有 IF NOT EXISTS 形式，
 * 这里先查列（幂等），建表段本身 `CREATE ... IF NOT EXISTS` 幂等。
 */
export function migrateV28ToV29Vault(db: DatabaseSync): void {
  if (tableExists(db, VAULT_BINDINGS_TABLE) && !tableColumns(db, VAULT_BINDINGS_TABLE).includes('writable')) {
    db.exec(VAULT_WRITABLE_COLUMN_SQL)
  }
  db.exec(VAULT_V29_SCHEMA)
}

/** v29 同版本缺表 / 缺列修复：写操作两表或 writable 列缺任一项就整段幂等补齐。 */
function ensureV29Vault(db: DatabaseSync): void {
  if (
    tableExists(db, VAULT_OPERATIONS_TABLE)
    && tableExists(db, VAULT_BACKUPS_TABLE)
    && tableExists(db, VAULT_BINDINGS_TABLE)
    && tableColumns(db, VAULT_BINDINGS_TABLE).includes('writable')
  ) return
  migrateV28ToV29Vault(db)
}

export function openEngineDatabase(options: OpenEngineDatabaseOptions): DatabaseSync {
  const { dbPath } = options
  const readOnly = options.readOnly ?? false
  if (!readOnly) mkdirSync(dirname(dbPath), { recursive: true })

  const db = new DatabaseSync(dbPath, { readOnly, enableForeignKeyConstraints: true })
  try {
    if (!readOnly) {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA busy_timeout = 5000')
    }

    const applicationId = pragmaNumber(db, 'application_id')
    const userVersion = pragmaNumber(db, 'user_version')
    const objectCount = Number((db.prepare('SELECT count(*) AS count FROM sqlite_master').get() as { count: number }).count)

    const fresh = objectCount === 0 && applicationId === 0 && userVersion === 0
    if (fresh) {
      if (readOnly) throw new EngineDatabaseMismatchError(dbPath, applicationId, userVersion)
      // 单事务建库：v5 的两条 ALTER 必须在「表已建」与「版本号落盘」之间原子完成，
      // 否则崩溃可能留下「版本是 5、列却没加上」的假新库（之后的 open 不会再补列）。
      withImmediateTransaction(db, () => {
        db.exec(`PRAGMA application_id = ${APPLICATION_ID}`)
        db.exec(FRESH_SCHEMA_SQL)
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      })
      return db
    }

    // 身份必须匹配：别人的库一律不碰（哪怕版本号看起来「可迁移」）。
    if (applicationId !== APPLICATION_ID) {
      throw new EngineDatabaseMismatchError(dbPath, applicationId, userVersion)
    }

    // 版本迁移：**链式逐级**（v1 → v2 → v3 …），每级单独一个事务。
    // 只读连接遇到非当前版本必须 fail loud（不能假装读懂了，也不能偷偷迁移）。
    const migrations = options.migrations ?? MIGRATIONS
    const targetSchemaVersion = options.targetSchemaVersion ?? SCHEMA_VERSION
    if (userVersion !== targetSchemaVersion) {
      if (readOnly) throw new EngineDatabaseMismatchError(dbPath, applicationId, userVersion)
      // 一旦开迁，旧结构就没有第二次机会被完整拍下来。
      if (options.preMigration !== undefined) {
        runPreMigrationSnapshot(dbPath, options.preMigration)
      }
      let version = userVersion
      while (version !== targetSchemaVersion) {
        const step = migrations.find((candidate) => candidate.from === version)
        if (step === undefined) {
          // 未来版本（例如 v99）或链上缺口：fail loud，不猜、不重建。
          throw new EngineDatabaseMismatchError(dbPath, applicationId, userVersion)
        }
        // P1-8：v12→v13 是唯一 DROP 重建的一跳——执行前在 JS 层做非空保护。
        // 按「迁移步」而不是「打开版本」判断，链式迁移（v11→v12→v13）同样受保护。
        if (step.from === 12 && step.to === 13) {
          assertV13RebuildHasNoSkeletonData(dbPath, db)
        }
        withImmediateTransaction(db, () => {
          if (step.run !== undefined) step.run(db)
          else if (step.sql !== undefined) db.exec(step.sql)
          db.exec(`PRAGMA user_version = ${step.to}`)
        })
        version = step.to
      }
      // 迁移后幂等补齐：旧库里可能缺会话 / FTS / 压缩表（例如只建了领域表的旧库）。
      db.exec(SCHEMA_SQL)
      ensureV14ClientCommandsTable(db)
      ensureV17QuestionRiskColumn(db)
      ensureV19AuthorizationColumns(db)
      ensureV20ScheduleColumns(db)
      ensureV21ClaimColumns(db)
      ensureV22MemoryLifecycle(db)
      ensureV23DataGovernance(db)
      ensureV24ToolDisclosure(db)
      ensureV24SkillWorkflow(db)
      ensureV25CompositionSnapshots(db)
      ensureV26SkillWhitelist(db)
      ensureV26Generation(db)
      ensureV26Research(db)
      ensureV27SessionInputs(db)
      ensureV28Vault(db)
      ensureV29Vault(db)
      ensureV30WriteSnapshots(db)
      ensureV31UsageCreatedAtIndex(db)
      ensureV32AssistantSchedules(db)
      ensureV33SessionFiles(db)
      if (options.onMigrated !== undefined) {
        try {
          options.onMigrated({ dbPath, from: userVersion, to: targetSchemaVersion })
        } catch (error) {
          process.stderr.write(
            `persistence: warning: 迁移完成钩子失败（库已迁移到 v${String(targetSchemaVersion)}）：`
            + `${error instanceof Error ? error.message : String(error)}\n`,
          )
        }
      }
      return db
    }

    // 同版本：DDL 幂等补齐（缺表只可能是人为删表，不重建数据）。
    if (!readOnly) {
      db.exec(SCHEMA_SQL)
      ensureV14ClientCommandsTable(db)
      ensureV17QuestionRiskColumn(db)
      ensureV19AuthorizationColumns(db)
      ensureV20ScheduleColumns(db)
      ensureV21ClaimColumns(db)
      ensureV22MemoryLifecycle(db)
      ensureV23DataGovernance(db)
      ensureV24ToolDisclosure(db)
      ensureV24SkillWorkflow(db)
      ensureV25CompositionSnapshots(db)
      ensureV26SkillWhitelist(db)
      ensureV26Generation(db)
      ensureV26Research(db)
      ensureV27SessionInputs(db)
      ensureV28Vault(db)
      ensureV29Vault(db)
      ensureV30WriteSnapshots(db)
      ensureV31UsageCreatedAtIndex(db)
      ensureV32AssistantSchedules(db)
      ensureV33SessionFiles(db)
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}
