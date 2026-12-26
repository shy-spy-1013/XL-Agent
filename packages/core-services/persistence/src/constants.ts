import { homedir } from 'node:os'
import { join } from 'node:path'


/** 引擎数据目录：与 credentials.yaml 同域，用户数据不进仓库（任务卡默认假设 1）。 */
export const ENGINE_HOME = join(homedir(), '.agent_engine')

/** 唯一持久真源：一个 SQLite 文件同时装会话事件、领域表与 FTS 读模型（D1）。 */
export const DEFAULT_DB_PATH = join(ENGINE_HOME, 'engine.db')

/** 压缩原文导出目录：独立于库，库重建后原文仍在（D5）。 */
export const DEFAULT_ARTIFACTS_DIR = join(ENGINE_HOME, 'compaction-artifacts')

export const TERMINAL_LOGS_DIR = join(ENGINE_HOME, 'terminal-logs')

export const SCHEMA_VERSION = 33

/**
 * 库文件身份（PRAGMA application_id）。
 * 取 ASCII "PAGI"（Personal AGent Index）作为本工程私有标识；
 * 该值是任意 32 位整数，选本项目专属值是为了「别的 SQLite 库不会被误开，
 * 本引擎的库也不会被别的工具当自己的库」。
 */
export const APPLICATION_ID = 0x50414749

/** 压缩器版本：直装包名 + 精确版本（与 docs/plugins/registry.yml 的登记口径一致）。 */
export const COMPRESSOR_PACKAGE = 'dsh-compaction-basic@0.2.1-rc.3'

/** 插件行名（组合层 `{ name: '@personal/persistence' }`）。 */
export const PLUGIN_NAME = 'persistence'

/** FTS 表名与水位表名（重建索引时按名字 DROP）。 */
export const FTS_TABLE = 'event_fts'
export const FTS_STATE_TABLE = 'fts_state'
export const COMPACTION_SCAN_TABLE = 'compaction_scan'

export const TASK_LOG_FTS_TABLE = 'task_log_fts'
export const TASK_LOG_FTS_STATE_TABLE = 'task_log_fts_state'

export const ARTIFACT_FTS_TABLE = 'artifact_fts'
export const ARTIFACT_FILES_TABLE = 'artifact_files'
export const ARTIFACT_SCAN_TABLE = 'artifact_scan'

/** 产物文本入索引的硬上限（契约 §8 默认决定 1；超过只登记 path+hash）。 */
export const ARTIFACT_INDEX_MAX_BYTES = 512 * 1024

export const DELETION_RECORDS_TABLE = 'deletion_records'
export const BACKUP_DRILLS_TABLE = 'backup_drills'

export const DEFAULT_SPILL_ROOT = join(ENGINE_HOME, 'spill')
export const DEFAULT_ATTACHMENT_HOME = join(ENGINE_HOME, 'attachments')

/** 删除两步确认的 token 有效期（契约 §8 默认决定 2）。 */
export const PURGE_TOKEN_TTL_MS = 15 * 60 * 1000

export const RUNS_TABLE = 'runs'
export const TURNS_TABLE = 'turns'
export const TOOL_CALLS_TABLE = 'tool_calls'
export const TASK_CONTRACTS_TABLE = 'task_contracts'
export const PLAN_REVISIONS_TABLE = 'plan_revisions'
export const TASK_DOMAIN_EVENTS_TABLE = 'task_domain_events'

export const SIDE_EFFECT_INTENTS_TABLE = 'side_effect_intents'
export const CHECKPOINTS_TABLE = 'checkpoints'

export const VERIFIER_RESULTS_TABLE = 'verifier_results'
export const FAILURE_RECORDS_TABLE = 'failure_records'
export const COMPLETION_PROPOSALS_TABLE = 'completion_proposals'

export const USAGE_LEDGER_TABLE = 'usage_ledger'
export const GUARDRAIL_CONFIGS_TABLE = 'guardrail_configs'
export const CIRCUIT_EVENTS_TABLE = 'circuit_events'
export const DEGRADATION_LOG_TABLE = 'degradation_log'
export const PROVIDER_CAPABILITIES_TABLE = 'provider_capabilities'

export const AUTHORIZATION_RECORDS_TABLE = 'authorization_records'

export const AUDIT_RECORDS_TABLE = 'audit_records'

export const QUESTION_RECORDS_TABLE = 'user_questions'

export const CLIENT_COMMANDS_TABLE = 'client_commands'

export const SCENARIO_PRESETS_TABLE = 'scenario_presets'
export const WORKSPACES_TABLE = 'workspaces'
export const POLICY_SNAPSHOTS_TABLE = 'policy_snapshots'

/**
 * 引擎默认工作区根目录（沙箱边界根，也是「工作区工作目录」的父目录约定）：
 * `workspace/<safeSegment(workspace_id)>`。任务卡默认假设 7：惰性创建，多根接线登记后续。
 */
export const DEFAULT_WORKSPACE_ROOT = join(ENGINE_HOME, 'workspace')

export const MEMORY_ASSETS_TABLE = 'memory_assets'
export const CORRECTION_CASES_TABLE = 'correction_cases'
export const RULE_ENFORCEMENTS_TABLE = 'rule_enforcements'
export const APPLICABLE_RULE_SETS_TABLE = 'applicable_rule_sets'

export const MEMORY_ASSET_VERSIONS_TABLE = 'memory_asset_versions'
export const MEMORY_MAINTENANCE_RUNS_TABLE = 'memory_maintenance_runs'
export const RULE_ENFORCEMENT_RESULTS_TABLE = 'rule_enforcement_results'

/**
 * 后台记忆整理的专用 Session 身份（usage_ledger.session_id）。
 * `task_id = NULL` + 该 Session 表示「不属于任何任务的记忆检查」：跳过任务级断路，
 * 但仍计入全局预算（见 `TaskDomain.recordMemoryCheckUsage`）。
 */
export const MEMORY_BACKGROUND_SESSION_ID = '__memory__'

export const AGENT_DECISIONS_TABLE = 'agent_decisions'
export const WORKING_STATE_SNAPSHOTS_TABLE = 'working_state_snapshots'
export const SESSION_SETTINGS_TABLE = 'session_settings'

/**
 * Session 持久输入队列（方案 15 T01 / schema v27）。
 *
 * - `session_inputs`：接纳即落库的权威队列行（ADMITTED → DELIVERED / CANCELLED / FAILED）；
 *   `input_id` 是幂等键（同 id 同载荷返回既有行，异载荷拒绝）。
 * - `session_input_events`：append-only 审计行（接纳 / 合并 / 改档 / 送达 / 取消 / 失败），
 *   不承载队列状态，只回答「谁在什么时候发生了什么」。
 *
 * 两表都**不设外键**：队列与审计是会话级事实，会话清理后仍要能对账（与 session_settings 同口径）。
 * 唯一写面是 `session-input-store.ts`。
 */
export const SESSION_INPUTS_TABLE = 'session_inputs'
export const SESSION_INPUT_EVENTS_TABLE = 'session_input_events'

/**
 * K1（schema v28）：Obsidian 知识库绑定 + 派生读模型四张表的名字。
 *
 * - `vault_bindings`：**AUTHORITATIVE**（绑定元数据是配置域真源；vault_id 主键，
 *   笔记内容永远在磁盘上，表里不存正文）；
 * - `vault_files` / `vault_chunks`：**DERIVED**（可整库重建的文件状态与切片）；
 * - `vault_fts`：**DERIVED** FTS5 trigram 倒排（`vault_id` / `rel_path` / `chunk_id`
 *   是 UNINDEXED 附属列，查询直接带回、不必回表）。
 *
 * 四表全部带 `vault_id`：多库共存时相对路径不是全局身份。
 * 删除链口径：vault 表**不挂任务归属**（不进 `TASK_ATTACHED_TABLES`），删任务不波及库；
 * unbind 才清该 vault 的三张派生表（磁盘零接触）。
 */
export const VAULT_BINDINGS_TABLE = 'vault_bindings'
export const VAULT_FILES_TABLE = 'vault_files'
export const VAULT_CHUNKS_TABLE = 'vault_chunks'
export const VAULT_FTS_TABLE = 'vault_fts'

/**
 * K2（schema v29）：笔记写操作的持久事实 + 写前恢复副本两表的名字。
 *
 * - `vault_operations`：**AUTHORITATIVE**（幂等 / 状态机 / 对账锚点；允许受控 UPDATE
 *   推进状态与 `index_state`，`SUCCEEDED` 之后只能由对账显式出口再收口）；
 * - `vault_backups`：**AUTHORITATIVE + APPEND_ONLY**（写前旧内容全文，只 INSERT；
 *   按 vault 的保留裁剪是对账循环里的删除链动作——同 `artifact_versions` 的
 *   动态表名清理口径，静态扫描不视为普通写点）。
 *
 * 两表都不设外键：写操作与恢复副本是文件级既成事实，任务 / 会话清理后仍要能对账；
 * 任务清除时保留（`TASK_PURGE_PRESERVED_TABLES` 显式声明）。
 */
export const VAULT_OPERATIONS_TABLE = 'vault_operations'
export const VAULT_BACKUPS_TABLE = 'vault_backups'

/**
 * U9（schema v30）：大文件覆盖的**写前快照**表名。
 *
 * - `task_write_snapshots`：**AUTHORITATIVE + APPEND_ONLY**（一次已确认覆盖写入的旧文全文；
 *   `task_id` 归属 + `input_id` = 用户确认的写入 pin（一次 pin 只执行一次）；
 *   `prior_sha256` = 被覆盖那一版真实文件的哈希（与写入点版本校验同一份字节）。
 *
 * 生命周期纪律（用户 2026-11-20 批准的口径）：**随任务数据同生命周期**——任务删除链
 * （`data-scope.ts` 的 `TASK_ATTACHED_TABLES`）按 `task_id` 一并清理，不新增独立清理入口；
 * 引擎整库备份 / 导出天然包含本表（不进备份水位专项）。
 *
 * 内容纪律：**不进工具结果、不进模型上下文**——工具面只出现指针（`before_snapshot`），
 * 全文只由只读通道 `bus/basicWorkSnapshotRead` 按需取回（前端渲染行级 diff 用）。
 * 采集上限与写入层旧文读取同一口径（`PINNED_WRITE_BEFORE_MAX_BYTES`，64KB）。
 */
export const TASK_WRITE_SNAPSHOTS_TABLE = 'task_write_snapshots'
export const ASSISTANT_SCHEDULES_TABLE = 'assistant_schedules'
export const ASSISTANT_SCHEDULE_FIRES_TABLE = 'assistant_schedule_fires'
export const SESSION_FILES_TABLE = 'session_files'

export const CODE_TASKS_TABLE = 'code_tasks'
export const CODE_DIFFS_TABLE = 'code_diffs'
export const CODE_FEEDBACK_TABLE = 'code_feedback'
export const CODE_RECLAIMS_TABLE = 'code_reclaims'

export const SCHEDULE_OCCURRENCES_TABLE = 'schedule_occurrences'
export const NOTIFICATIONS_TABLE = 'notifications'

export const TASK_CLAIMS_TABLE = 'task_claims'
export const WATCHDOG_TRIGGERS_TABLE = 'watchdog_triggers'
export const WATCHDOG_REPORTS_TABLE = 'watchdog_reports'

export const TOOL_DISCLOSURE_SNAPSHOTS_TABLE = 'tool_disclosure_snapshots'

export const SKILLS_TABLE = 'skills'
export const WORKFLOW_RUNS_TABLE = 'workflow_runs'
export const WORKFLOW_RUN_STEPS_TABLE = 'workflow_run_steps'

export const COMPOSITION_SNAPSHOTS_TABLE = 'composition_snapshots'
export const COMPOSITION_SNAPSHOT_POINTERS_TABLE = 'composition_snapshot_pointers'

export const ARTIFACT_VERSIONS_TABLE = 'artifact_versions'

export const ENGINE_SESSION_ID = '__engine__'


/**
 * FTS 对账防抖（毫秒）：写主库同步、索引允许落后（D6）。
 *
 * 交卷审查 P2：100ms 会在流式写批次期间反复触发全量对账（写放大）。拉到「会话空闲级」
 * 的 2s——检索本来就不是强实时（CLI 提示也写着可能慢半秒可查）。
 */
export const MAINTENANCE_DEBOUNCE_MS = 2_000
