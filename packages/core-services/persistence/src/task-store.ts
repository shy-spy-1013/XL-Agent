import type { EngineStore } from './engine-store.ts'
import { COMPOSITION_SNAPSHOTS_TABLE, COMPOSITION_SNAPSHOT_POINTERS_TABLE, TOOL_DISCLOSURE_SNAPSHOTS_TABLE } from './constants.ts'


// ───────────────────────── 行类型 ─────────────────────────

export interface TaskRecord {
  id: string
  title: string
  objective: string | null
  /** 原样状态（领域层负责大写归一与枚举校验）。 */
  status: string
  createdAt: number
  updatedAt: number
  durationMs: number
  tokenInput: number
  tokenOutput: number
  costMicroUsd: number
  artifact: unknown | null
  taskVersion: number
  contractVersion: number
  planVersion: number
  activeQuestionIds: string[]
  originWorkspace: string | null
  originTaskId: string | null
  /** 仅线性 UI 展示；调度与 ready set **禁止**读它。 */
  currentStepIndex: number | null
  scheduleKind: string | null
  scheduledAt: number | null
  lastTriggerAt: number | null
  missedSchedulePolicy: string | null
  pollIntervalMs: number | null
  cancellingSince: number | null
  ruleSnapshotId: string | null
  compositionSnapshotId: string | null
  policySnapshotId: string | null
  guardrailConfigVersion: number | null
  interactionMode: string
  approvedPlanVersion: number | null
  approvedContractVersion: number | null
  approvedAt: number | null
  createdSessionId?: string | null
  scheduleSessionId?: string | null
  cronExpression?: string | null
  scheduleTimeZone?: string | null
  scheduleEnabled?: boolean
  taskType?: string
}

export interface StepRecord {
  id: string
  taskId: string
  title: string
  /** 原样状态（领域层负责大写归一与枚举校验）。 */
  status: string
  ordinal: number
  createdAt: number
  updatedAt: number
  artifact: unknown | null
  dependsOn: string[]
  verifier: unknown | null
  sideEffectClass: string
  activeRunId: string | null
  idempotencyKey: string | null
  artifactPath: string | null
  summary: string | null
  humanPrompt: string | null
  scheduleResumeAt: number | null
  optional: boolean
  /** 隐式单步骤（plan_version=0 的轻量计划）；首次结构修订后置 0。 */
  implicit: boolean
  compensatingAction: unknown | null
  ruleSnapshotId?: string | null
}

export interface RunRecord {
  id: string
  taskId: string
  stepId: string
  attempt: number
  status: string
  startedAt: number
  endedAt: number | null
  leaseOwner: string | null
  leaseExpiresAt: number | null
  heartbeatAt: number | null
  ruleSnapshotId: string | null
  compositionSnapshotId: string | null
  policySnapshotId: string | null
  guardrailConfigVersion: number | null
  error: string | null
  createdAt: number
  updatedAt: number
  occurrenceKey?: string | null
  claimId?: string | null
  toolsSnapshotId?: string | null
}

export interface TurnRecord {
  id: string
  taskId: string | null
  inputRef: string
  finishReason: string | null
  createdAt: number
  updatedAt: number
  occurrenceKey?: string | null
  claimId?: string | null
}

export interface ToolCallRecord {
  id: string
  /** 任务链调用有 Run；外部工具（MCP）为 NULL。 */
  runId: string | null
  /** 任务归属；外部工具为 NULL（用 sessionId 归属）。 */
  taskId: string | null
  /** 外部工具（MCP）的会话归属；任务链调用为 NULL。 */
  sessionId: string | null
  name: string
  argsDigest: string
  idempotencyKey: string | null
  resultRef: string | null
  exitCode: number | null
  usage: unknown | null
  status: string
  createdAt: number
  updatedAt: number
}

export interface ContractRecord {
  id: string
  taskId: string
  contractVersion: number
  content: unknown
  reason: string | null
  createdAt: number
}

export interface PlanRevisionRecord {
  id: string
  taskId: string
  basePlanVersion: number
  resultPlanVersion: number
  structural: boolean
  reason: string
  operations: unknown
  /** 首次处理结果快照（幂等重放原样返回它）。 */
  result: unknown
  idempotencyKey: string
  createdAt: number
}

export interface DomainEventRecord {
  id: number
  taskId: string
  type: string
  payload: unknown
  createdAt: number
}

export interface SideEffectIntentRecord {
  id: string
  taskId: string
  stepId: string
  runId: string | null
  idempotencyKey: string
  operation: string
  argsDigest: string
  status: string
  externalRequestId: string | null
  externalResultRef: string | null
  evidence: unknown | null
  createdAt: number
  updatedAt: number
}

export interface CheckpointRecord {
  id: string
  taskId: string
  runId: string
  stepId: string | null
  cursor: unknown
  artifactManifest: unknown
  verifierEvidence: unknown | null
  planVersion: number
  note: string | null
  createdAt: number
}

export interface VerifierResultRecord {
  id: string
  taskId: string
  stepId: string
  runId: string | null
  verifierType: string
  verifierVersion: string
  inputHash: string
  status: string
  evidence: unknown
  humanDecision: unknown | null
  createdAt: number
  updatedAt: number
}

export interface FailureRecord {
  id: string
  taskId: string
  stepId: string | null
  runId: string | null
  attempt: number | null
  category: string
  changeNote: string
  expectedNewInfo: string | null
  note: string | null
  createdAt: number
}

export interface CompletionProposalRecord {
  id: string
  taskId: string
  contractVersion: number
  items: unknown
  residualRisks: string[]
  complete: boolean
  unmet: string[]
  note: string | null
  createdAt: number
}

// ───────────────────────── 编解码小工具 ─────────────────────────

function asNumber(value: unknown): number {
  return Number(value)
}

function asNumberOrNull(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value)
}

function asTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function asFlag(value: unknown): boolean {
  return Number(value) === 1
}

function encodeJson(value: unknown): string {
  return JSON.stringify(value)
}

/** JSON 列解码：库内文本不可信，坏了就抛（不静默降级成空值）。 */
function decodeJson(value: unknown, what: string): unknown {
  if (value === null || value === undefined) return null
  try {
    return JSON.parse(String(value)) as unknown
  } catch (error) {
    throw new Error(`库内 JSON 列 ${what} 无法解析：${error instanceof Error ? error.message : String(error)}`)
  }
}

function decodeStringArray(value: unknown, what: string): string[] {
  const decoded = decodeJson(value, what)
  if (decoded === null) return []
  if (!Array.isArray(decoded)) throw new Error(`库内 JSON 列 ${what} 应该是数组`)
  return decoded.map((item) => String(item))
}

/** 非空 JSON 字符串数组列（审计 argv / unsupported_limits）：缺失 = null，形状错 fail loud。 */
function asTextArray(value: unknown, what: string): string[] {
  const decoded = decodeJson(value, what)
  if (decoded === null) return []
  if (!Array.isArray(decoded)) throw new Error(`库内 JSON 列 ${what} 应该是数组`)
  return decoded.map((item) => String(item))
}

// ───────────────────────── tasks ─────────────────────────

const TASK_COLUMNS = [
  'id',
  'title',
  'objective',
  'status',
  'created_at',
  'updated_at',
  'duration_ms',
  'token_input',
  'token_output',
  'cost_micro_usd',
  'artifact',
  'task_version',
  'contract_version',
  'plan_version',
  'active_question_ids',
  'origin_workspace',
  'origin_task_id',
  'current_step_index',
  'schedule_kind',
  'scheduled_at',
  'last_trigger_at',
  'missed_schedule_policy',
  'poll_interval_ms',
  'cancelling_since',
  'rule_snapshot_id',
  'composition_snapshot_id',
  'policy_snapshot_id',
  'guardrail_config_version',
  'interaction_mode',
  'approved_plan_version',
  'approved_contract_version',
  'approved_at',
  'created_session_id',
  'schedule_session_id',
  'cron_expression',
  'schedule_time_zone',
  'schedule_enabled',
  'task_type',
] as const

function taskValues(record: TaskRecord): Array<string | number | null> {
  return [
    record.id,
    record.title,
    record.objective,
    record.status,
    record.createdAt,
    record.updatedAt,
    record.durationMs,
    record.tokenInput,
    record.tokenOutput,
    record.costMicroUsd,
    record.artifact === null ? null : encodeJson(record.artifact),
    record.taskVersion,
    record.contractVersion,
    record.planVersion,
    encodeJson(record.activeQuestionIds),
    record.originWorkspace,
    record.originTaskId,
    record.currentStepIndex,
    record.scheduleKind,
    record.scheduledAt,
    record.lastTriggerAt,
    record.missedSchedulePolicy,
    record.pollIntervalMs,
    record.cancellingSince,
    record.ruleSnapshotId,
    record.compositionSnapshotId,
    record.policySnapshotId,
    record.guardrailConfigVersion,
    record.interactionMode,
    record.approvedPlanVersion,
    record.approvedContractVersion,
    record.approvedAt,
    record.createdSessionId ?? null,
    record.scheduleSessionId ?? null,
    record.cronExpression ?? null,
    record.scheduleTimeZone ?? null,
    record.scheduleEnabled === false ? 0 : 1,
    record.taskType ?? 'GENERAL',
  ]
}

function taskFromRow(row: Record<string, unknown>): TaskRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    objective: asTextOrNull(row.objective),
    status: String(row.status),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
    durationMs: asNumber(row.duration_ms),
    tokenInput: asNumber(row.token_input),
    tokenOutput: asNumber(row.token_output),
    costMicroUsd: asNumber(row.cost_micro_usd),
    artifact: decodeJson(row.artifact, 'tasks.artifact'),
    taskVersion: asNumber(row.task_version),
    contractVersion: asNumber(row.contract_version),
    planVersion: asNumber(row.plan_version),
    activeQuestionIds: decodeStringArray(row.active_question_ids, 'tasks.active_question_ids'),
    originWorkspace: asTextOrNull(row.origin_workspace),
    originTaskId: asTextOrNull(row.origin_task_id),
    currentStepIndex: asNumberOrNull(row.current_step_index),
    scheduleKind: asTextOrNull(row.schedule_kind),
    scheduledAt: asNumberOrNull(row.scheduled_at),
    lastTriggerAt: asNumberOrNull(row.last_trigger_at),
    missedSchedulePolicy: asTextOrNull(row.missed_schedule_policy),
    pollIntervalMs: asNumberOrNull(row.poll_interval_ms),
    cancellingSince: asNumberOrNull(row.cancelling_since),
    ruleSnapshotId: asTextOrNull(row.rule_snapshot_id),
    compositionSnapshotId: asTextOrNull(row.composition_snapshot_id),
    policySnapshotId: asTextOrNull(row.policy_snapshot_id),
    guardrailConfigVersion: asNumberOrNull(row.guardrail_config_version),
    interactionMode: String(row.interaction_mode),
    approvedPlanVersion: asNumberOrNull(row.approved_plan_version),
    approvedContractVersion: asNumberOrNull(row.approved_contract_version),
    approvedAt: asNumberOrNull(row.approved_at),
    createdSessionId: asTextOrNull(row.created_session_id),
    scheduleSessionId: asTextOrNull(row.schedule_session_id),
    cronExpression: asTextOrNull(row.cron_expression),
    scheduleTimeZone: asTextOrNull(row.schedule_time_zone),
    // 库默认 1；v20 前的纯投影夹具没有该列时按「启用」读（不静默暂停）。
    scheduleEnabled: row.schedule_enabled === null || row.schedule_enabled === undefined ? true : asFlag(row.schedule_enabled),
    taskType: row.task_type === null || row.task_type === undefined ? 'GENERAL' : String(row.task_type),
  }
}

export function getTaskRecord(store: EngineStore, taskId: string): TaskRecord | undefined {
  const row = store.db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : taskFromRow(row)
}

export function listTaskRecords(store: EngineStore, limit = 100): TaskRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM tasks ORDER BY created_at DESC, id LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>
  return rows.map(taskFromRow)
}

export function listScheduleTaskRecords(
  store: EngineStore,
  options: {
    includeTerminal?: boolean
    after?: { updatedAt: number; taskId: string }
    limit?: number
  } = {},
): TaskRecord[] {
  const limit = Math.max(1, Math.trunc(options.limit ?? 50))
  const where: string[] = [
    `(
      id LIKE 'sched-%'
      OR schedule_kind IS NOT NULL
      OR last_trigger_at IS NOT NULL
      OR EXISTS (SELECT 1 FROM schedule_occurrences occurrence WHERE occurrence.task_id = tasks.id)
    )`,
  ]
  const values: Array<string | number> = []
  if (options.includeTerminal !== true) {
    where.push(`status NOT IN ('COMPLETED', 'CANCELLED')`)
  }
  if (options.after !== undefined) {
    where.push(`(updated_at < ? OR (updated_at = ? AND id > ?))`)
    values.push(options.after.updatedAt, options.after.updatedAt, options.after.taskId)
  }
  const rows = store.db
    .prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, id ASC LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(taskFromRow)
}

export function insertTaskRecord(store: EngineStore, record: TaskRecord): void {
  const placeholders = TASK_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO tasks (${TASK_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...taskValues(record))
}

/** 整行覆盖写（只按主键定位；审计事件与版本递增由领域层负责）。 */
export function saveTaskRecord(store: EngineStore, record: TaskRecord): void {
  const assignments = TASK_COLUMNS.filter((column) => column !== 'id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = taskValues(record).slice(1)
  store.db.prepare(`UPDATE tasks SET ${assignments} WHERE id = ?`).run(...values, record.id)
}

// ───────────────────────── task_steps ─────────────────────────

const STEP_COLUMNS = [
  'id',
  'task_id',
  'title',
  'status',
  'ordinal',
  'created_at',
  'updated_at',
  'artifact',
  'depends_on',
  'verifier',
  'side_effect_class',
  'active_run_id',
  'idempotency_key',
  'artifact_path',
  'summary',
  'human_prompt',
  'schedule_resume_at',
  'optional',
  'implicit',
  'compensating_action',
  'rule_snapshot_id',
] as const

function stepValues(record: StepRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.title,
    record.status,
    record.ordinal,
    record.createdAt,
    record.updatedAt,
    record.artifact === null ? null : encodeJson(record.artifact),
    encodeJson(record.dependsOn),
    record.verifier === null ? null : encodeJson(record.verifier),
    record.sideEffectClass,
    record.activeRunId,
    record.idempotencyKey,
    record.artifactPath,
    record.summary,
    record.humanPrompt,
    record.scheduleResumeAt,
    record.optional ? 1 : 0,
    record.implicit ? 1 : 0,
    record.compensatingAction === null ? null : encodeJson(record.compensatingAction),
    record.ruleSnapshotId ?? null,
  ]
}

function stepFromRow(row: Record<string, unknown>): StepRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    title: String(row.title),
    status: String(row.status),
    ordinal: asNumber(row.ordinal),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
    artifact: decodeJson(row.artifact, 'task_steps.artifact'),
    dependsOn: decodeStringArray(row.depends_on, 'task_steps.depends_on'),
    verifier: decodeJson(row.verifier, 'task_steps.verifier'),
    sideEffectClass: String(row.side_effect_class),
    activeRunId: asTextOrNull(row.active_run_id),
    idempotencyKey: asTextOrNull(row.idempotency_key),
    artifactPath: asTextOrNull(row.artifact_path),
    summary: asTextOrNull(row.summary),
    humanPrompt: asTextOrNull(row.human_prompt),
    scheduleResumeAt: asNumberOrNull(row.schedule_resume_at),
    optional: asFlag(row.optional),
    implicit: asFlag(row.implicit),
    compensatingAction: decodeJson(row.compensating_action, 'task_steps.compensating_action'),
    ruleSnapshotId: asTextOrNull(row.rule_snapshot_id),
  }
}

export function getStepRecord(store: EngineStore, stepId: string): StepRecord | undefined {
  const row = store.db.prepare('SELECT * FROM task_steps WHERE id = ?').get(stepId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : stepFromRow(row)
}

/** 某任务的全部步骤，按 (ordinal, id) 稳定排序（只影响展示，不影响 ready set）。 */
export function listStepRecords(store: EngineStore, taskId: string): StepRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM task_steps WHERE task_id = ? ORDER BY ordinal, id')
    .all(taskId) as Array<Record<string, unknown>>
  return rows.map(stepFromRow)
}

export function insertStepRecord(store: EngineStore, record: StepRecord): void {
  const placeholders = STEP_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO task_steps (${STEP_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...stepValues(record))
}

export function saveStepRecord(store: EngineStore, record: StepRecord): void {
  const assignments = STEP_COLUMNS.filter((column) => column !== 'id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = stepValues(record).slice(1)
  store.db.prepare(`UPDATE task_steps SET ${assignments} WHERE id = ?`).run(...values, record.id)
}

export function deleteStepRecord(store: EngineStore, stepId: string): void {
  // 只用于 SPLIT_STEP 这类「结构替换」：调用方必须先保证无 Run / 依赖（领域层校验）。
  store.db.prepare('DELETE FROM task_steps WHERE id = ?').run(stepId)
}

// ───────────────────────── runs ─────────────────────────

const RUN_COLUMNS = [
  'id',
  'task_id',
  'step_id',
  'attempt',
  'status',
  'started_at',
  'ended_at',
  'lease_owner',
  'lease_expires_at',
  'heartbeat_at',
  'rule_snapshot_id',
  'composition_snapshot_id',
  'policy_snapshot_id',
  'guardrail_config_version',
  'error',
  'created_at',
  'updated_at',
  'occurrence_key',
  'claim_id',
  'tools_snapshot_id',
] as const

function runValues(record: RunRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.stepId,
    record.attempt,
    record.status,
    record.startedAt,
    record.endedAt,
    record.leaseOwner,
    record.leaseExpiresAt,
    record.heartbeatAt,
    record.ruleSnapshotId,
    record.compositionSnapshotId,
    record.policySnapshotId,
    record.guardrailConfigVersion,
    record.error,
    record.createdAt,
    record.updatedAt,
    record.occurrenceKey ?? null,
    record.claimId ?? null,
    record.toolsSnapshotId ?? null,
  ]
}

function runFromRow(row: Record<string, unknown>): RunRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    stepId: String(row.step_id),
    attempt: asNumber(row.attempt),
    status: String(row.status),
    startedAt: asNumber(row.started_at),
    endedAt: asNumberOrNull(row.ended_at),
    leaseOwner: asTextOrNull(row.lease_owner),
    leaseExpiresAt: asNumberOrNull(row.lease_expires_at),
    heartbeatAt: asNumberOrNull(row.heartbeat_at),
    ruleSnapshotId: asTextOrNull(row.rule_snapshot_id),
    compositionSnapshotId: asTextOrNull(row.composition_snapshot_id),
    policySnapshotId: asTextOrNull(row.policy_snapshot_id),
    guardrailConfigVersion: asNumberOrNull(row.guardrail_config_version),
    error: asTextOrNull(row.error),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
    occurrenceKey: asTextOrNull(row.occurrence_key),
    claimId: asTextOrNull(row.claim_id),
    toolsSnapshotId: asTextOrNull(row.tools_snapshot_id),
  }
}

export function getRunRecord(store: EngineStore, runId: string): RunRecord | undefined {
  const row = store.db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : runFromRow(row)
}

export function listRunRecords(
  store: EngineStore,
  filter: { taskId?: string; stepId?: string; limit?: number } = {},
): RunRecord[] {
  const limit = filter.limit ?? 100
  if (filter.stepId !== undefined) {
    const rows = store.db
      .prepare('SELECT * FROM runs WHERE step_id = ? ORDER BY attempt, id LIMIT ?')
      .all(filter.stepId, limit) as Array<Record<string, unknown>>
    return rows.map(runFromRow)
  }
  if (filter.taskId !== undefined) {
    const rows = store.db
      .prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY started_at, id LIMIT ?')
      .all(filter.taskId, limit) as Array<Record<string, unknown>>
    return rows.map(runFromRow)
  }
  const rows = store.db.prepare('SELECT * FROM runs ORDER BY started_at, id LIMIT ?').all(limit) as Array<
    Record<string, unknown>
  >
  return rows.map(runFromRow)
}

/** 某步骤已用过的最大 attempt（0 = 还没有 Run）。 */
export function maxRunAttempt(store: EngineStore, stepId: string): number {
  const row = store.db.prepare('SELECT MAX(attempt) AS attempt FROM runs WHERE step_id = ?').get(stepId) as
    | { attempt: number | null }
    | undefined
  const value = row?.attempt
  return value === null || value === undefined ? 0 : Number(value)
}

export function insertRunRecord(store: EngineStore, record: RunRecord): void {
  const placeholders = RUN_COLUMNS.map(() => '?').join(', ')
  store.db.prepare(`INSERT INTO runs (${RUN_COLUMNS.join(', ')}) VALUES (${placeholders})`).run(...runValues(record))
}

export function saveRunRecord(store: EngineStore, record: RunRecord): void {
  const assignments = RUN_COLUMNS.filter((column) => column !== 'id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = runValues(record).slice(1)
  store.db.prepare(`UPDATE runs SET ${assignments} WHERE id = ?`).run(...values, record.id)
}


/**
 * Run 启动时固化的工具披露集快照（**审计级事实**，append-only）。
 *
 * `toolsJson` 是排序后的工具名数组（确定性），`toolsHash` 是同一数组 JSON 的 sha256；
 * `runs.tools_snapshot_id` 指向它。历史 Run 没有该快照时列保持 NULL——不伪造。
 */
export interface ToolDisclosureSnapshotRecord {
  id: string
  sessionId: string
  toolsHash: string
  tools: string[]
  createdAt: number
}

export function insertToolDisclosureSnapshot(store: EngineStore, record: ToolDisclosureSnapshotRecord): void {
  store.db
    .prepare(
      // 字面表名：field-authority 静态扫描只认字面 INSERT INTO（不解析模板常量）。
      `INSERT INTO tool_disclosure_snapshots (id, session_id, tools_hash, tools_json, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(record.id, record.sessionId, record.toolsHash, JSON.stringify(record.tools), record.createdAt)
}

function toolDisclosureSnapshotFromRow(row: Record<string, unknown>): ToolDisclosureSnapshotRecord {
  return {
    id: String(row.id),
    sessionId: String(row.session_id),
    toolsHash: String(row.tools_hash),
    tools: decodeStringArray(row.tools_json, 'tool_disclosure_snapshots.tools_json'),
    createdAt: asNumber(row.created_at),
  }
}

export function getToolDisclosureSnapshot(
  store: EngineStore,
  snapshotId: string,
): ToolDisclosureSnapshotRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM ${TOOL_DISCLOSURE_SNAPSHOTS_TABLE} WHERE id = ?`)
    .get(snapshotId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : toolDisclosureSnapshotFromRow(row)
}

export function listToolDisclosureSnapshots(
  store: EngineStore,
  filter: { sessionId?: string; limit?: number } = {},
): ToolDisclosureSnapshotRecord[] {
  const limit = filter.limit ?? 50
  const rows = filter.sessionId === undefined
    ? store.db
      .prepare(`SELECT * FROM ${TOOL_DISCLOSURE_SNAPSHOTS_TABLE} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(limit)
    : store.db
      .prepare(`SELECT * FROM ${TOOL_DISCLOSURE_SNAPSHOTS_TABLE} WHERE session_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(filter.sessionId, limit)
  return (rows as Array<Record<string, unknown>>).map(toolDisclosureSnapshotFromRow)
}


export interface CompositionSnapshotRecord {
  id: string
  profile: string
  bundles: Array<{ name: string; version: string }>
  lockHash: string
  patchHash: string
  requiredServices: string[]
  configSchemaVersion: string
  policyId: string
  createdAt: number
}

/**
 * 快照的**生命周期标记**（候选 → 提交 / 失败）。
 *
 * 只表达「这条快照是不是一个还没确认的候选」；`CURRENT` / `PREVIOUS_GOOD` / `SUPERSEDED`
 * **不落库**，由 {@link getCompositionSnapshotPointer} 推导——指针表是「当前 / 上一良好」的
 * 唯一事实源，避免两套「当前」事实。
 */
export const COMPOSITION_SNAPSHOT_LIFECYCLES = ['CANDIDATE', 'COMMITTED', 'FAILED'] as const
export type CompositionSnapshotLifecycle = (typeof COMPOSITION_SNAPSHOT_LIFECYCLES)[number]

/** 存储行 = 九项事实 + 生命周期 / 动作来源（读面投影的原料）。 */
export interface CompositionSnapshotStoredRecord extends CompositionSnapshotRecord {
  lifecycle: CompositionSnapshotLifecycle
  /** 产生这次快照的动作：install / remove / restore / run.start / manual。 */
  source: string
}

/** 每个 Profile 的当前 / 上一良好指针（可受控 UPDATE）。 */
export interface CompositionSnapshotPointerRecord {
  profile: string
  currentId: string
  previousGoodId: string | null
  updatedAt: number
}

export interface CompositionSnapshotInput {
  /** 快照 id；缺省由调用方生成（持久化层不猜业务 id）。 */
  id: string
  profile: string
  bundles: Array<{ name: string; version: string }>
  lockHash: string
  patchHash: string
  requiredServices: string[]
  configSchemaVersion: string
  policyId: string
  createdAt: number
  /** 动作来源（审计口径；缺省 `manual`）。 */
  source?: string
  /** 生命周期（缺省 `COMMITTED`：Run 启动固化的快照当场就是当前组合）。 */
  status?: CompositionSnapshotLifecycle
}

function compositionSnapshotFromRow(row: Record<string, unknown>): CompositionSnapshotRecord {
  return {
    id: String(row.id),
    profile: String(row.profile),
    bundles: decodeBundles(row.bundles, 'composition_snapshots.bundles'),
    lockHash: String(row.lock_hash),
    patchHash: String(row.patch_hash),
    requiredServices: decodeStringArray(row.required_services, 'composition_snapshots.required_services'),
    configSchemaVersion: String(row.config_schema_version),
    policyId: String(row.policy_id),
    createdAt: asNumber(row.created_at),
  }
}

/** 生命周期列解析：越界即 fail loud（库内枚举不可信）。 */
function compositionSnapshotLifecycleOf(value: unknown): CompositionSnapshotLifecycle {
  const lifecycle = String(value)
  if (!(COMPOSITION_SNAPSHOT_LIFECYCLES as readonly string[]).includes(lifecycle)) {
    throw new Error(`composition_snapshots.status 非法：${lifecycle}（库内枚举越界）`)
  }
  return lifecycle as CompositionSnapshotLifecycle
}

function compositionSnapshotStoredFromRow(row: Record<string, unknown>): CompositionSnapshotStoredRecord {
  return {
    ...compositionSnapshotFromRow(row),
    lifecycle: compositionSnapshotLifecycleOf(row.status),
    source: String(row.source),
  }
}

/** 有序 bundle 列表的 JSON 解析：形状不对 fail loud（快照是审计事实，不猜）。 */
function decodeBundles(value: unknown, what: string): Array<{ name: string; version: string }> {
  let parsed: unknown
  try {
    parsed = typeof value === 'string' ? JSON.parse(value) : value
  } catch (error) {
    throw new Error(`${what} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!Array.isArray(parsed)) throw new Error(`${what} 必须是数组`)
  return parsed.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error(`${what}[${String(index)}] 必须是 {name, version}`)
    }
    const record = entry as Record<string, unknown>
    if (typeof record.name !== 'string' || record.name.length === 0) {
      throw new Error(`${what}[${String(index)}].name 必须是非空字符串`)
    }
    if (typeof record.version !== 'string' || record.version.length === 0) {
      throw new Error(`${what}[${String(index)}].version 必须是非空字符串`)
    }
    return { name: record.name, version: record.version }
  })
}

export function insertCompositionSnapshot(store: EngineStore, record: CompositionSnapshotInput): void {
  store.db
    .prepare(
      // 字面表名：field-authority 静态扫描只认字面 INSERT INTO（不解析模板常量）。
      `INSERT INTO composition_snapshots
         (id, profile, bundles, lock_hash, patch_hash, required_services, config_schema_version, policy_id, status, source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.profile,
      JSON.stringify(record.bundles),
      record.lockHash,
      record.patchHash,
      JSON.stringify(record.requiredServices),
      record.configSchemaVersion,
      record.policyId,
      record.status ?? 'COMMITTED',
      record.source ?? 'manual',
      record.createdAt,
    )
}

/**
 * 落一条组合快照并把该 Profile 的「当前」指针前移（上一个当前 = 新的上一良好）。
 * 快照行与指针在同一事务提交：不允许出现「指针指向不存在的快照」。
 *
 * 用于 Run 启动固化（`run.start`）；安装事务的提交走 {@link commitCompositionSnapshot}
 * （多一步「候选快照提升为上一良好」）。
 */
export function recordCompositionSnapshot(store: EngineStore, record: CompositionSnapshotInput): CompositionSnapshotRecord {
  return store.transaction(() => {
    insertCompositionSnapshot(store, record)
    const existing = getCompositionSnapshotPointer(store, record.profile)
    store.db
      .prepare(
        `INSERT INTO composition_snapshot_pointers (profile, current_id, previous_good_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(profile) DO UPDATE SET
           current_id = excluded.current_id,
           previous_good_id = excluded.previous_good_id,
           updated_at = excluded.updated_at`,
      )
      .run(record.profile, record.id, existing?.currentId ?? null, record.createdAt)
    return compositionSnapshotFromRow({
      id: record.id,
      profile: record.profile,
      bundles: JSON.stringify(record.bundles),
      lock_hash: record.lockHash,
      patch_hash: record.patchHash,
      required_services: JSON.stringify(record.requiredServices),
      config_schema_version: record.configSchemaVersion,
      policy_id: record.policyId,
      created_at: record.createdAt,
    })
  })
}

/**
 * 安装事务提交：把新快照设为当前，**优先**把「激活前自动拍的候选快照」提升为上一良好。
 *
 * 为什么优先候选而不是旧当前：安装前的候选快照记录的就是「上一良好组合」（回滚目标），
 * 旧当前则是更早的一次激活；把候选提升为上一良好 = 回滚到安装前，符合契约 §5 / §10.8。
 * 没有候选（移除 / 恢复 / 手动）时退化为「旧当前 → 上一良好」。
 * 被提升的候选状态 COMMITTED（它已进入指针，不再是被挑选的候选）。
 */
export function commitCompositionSnapshot(store: EngineStore, record: CompositionSnapshotInput): CompositionSnapshotRecord {
  return store.transaction(() => {
    const existing = getCompositionSnapshotPointer(store, record.profile)
    const candidate = store.db
      .prepare(
        `SELECT id FROM composition_snapshots
         WHERE profile = ? AND status = 'CANDIDATE' ORDER BY created_at DESC, id DESC LIMIT 1`,
      )
      .get(record.profile) as Record<string, unknown> | undefined
    const candidateId = candidate === undefined ? undefined : String(candidate.id)
    insertCompositionSnapshot(store, { ...record, status: 'COMMITTED' })
    if (candidateId !== undefined) {
      store.db
        .prepare(`UPDATE composition_snapshots SET status = 'COMMITTED' WHERE id = ? AND profile = ?`)
        .run(candidateId, record.profile)
    }
    store.db
      .prepare(
        `INSERT INTO composition_snapshot_pointers (profile, current_id, previous_good_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(profile) DO UPDATE SET
           current_id = excluded.current_id,
           previous_good_id = excluded.previous_good_id,
           updated_at = excluded.updated_at`,
      )
      .run(record.profile, record.id, candidateId ?? existing?.currentId ?? null, record.createdAt)
    return compositionSnapshotFromRow({
      id: record.id,
      profile: record.profile,
      bundles: JSON.stringify(record.bundles),
      lock_hash: record.lockHash,
      patch_hash: record.patchHash,
      required_services: JSON.stringify(record.requiredServices),
      config_schema_version: record.configSchemaVersion,
      policy_id: record.policyId,
      created_at: record.createdAt,
    })
  })
}

/**
 * 把候选快照标记为 FAILED（激活失败 / 回滚）：只动 `CANDIDATE` 行，指针不动。
 * 传 `snapshotId` 只标这一条；不传则标该 Profile 的全部候选。
 * 返回是否真的标到了行（false = 没有候选，调用方据此如实报告）。
 */
export function failCompositionSnapshotCandidate(
  store: EngineStore,
  input: { profile: string; snapshotId?: string },
): boolean {
  const result = input.snapshotId === undefined
    ? store.db
      .prepare(`UPDATE composition_snapshots SET status = 'FAILED' WHERE profile = ? AND status = 'CANDIDATE'`)
      .run(input.profile)
    : store.db
      .prepare(`UPDATE composition_snapshots SET status = 'FAILED' WHERE id = ? AND profile = ? AND status = 'CANDIDATE'`)
      .run(input.snapshotId, input.profile)
  return Number(result.changes) > 0
}

export function pruneCompositionSnapshots(
  store: EngineStore,
  profile: string,
  keep = 5,
  options: { warn?: (line: string) => void } = {},
): number {
  const limit = Math.max(1, Math.trunc(keep))
  return store.transaction(() => {
    const pointer = getCompositionSnapshotPointer(store, profile)
    let protectedIds: Set<string>
    try {
      protectedIds = protectedRunCompositionSnapshotIds(store)
    } catch (error) {
      // fail closed：保护集算不出来时一条也不删（绝不能退化成「保护集为空 → 全删」）。
      options.warn?.(
        `persistence: 组合快照保护集查询失败，本次跳过裁剪（fail closed，profile=${profile}）：`
        + `${error instanceof Error ? error.message : String(error)}`,
      )
      return 0
    }
    const rows = store.db
      .prepare(`SELECT id FROM composition_snapshots WHERE profile = ? ORDER BY created_at DESC, id DESC`)
      .all(profile) as Array<Record<string, unknown>>
    const statement = store.db.prepare(`DELETE FROM composition_snapshots WHERE id = ?`)
    let deleted = 0
    for (const [index, row] of rows.entries()) {
      if (index < limit) continue
      const id = String(row.id)
      if (id === pointer?.currentId || id === pointer?.previousGoodId || protectedIds.has(id)) continue
      statement.run(id)
      deleted += 1
    }
    return deleted
  })
}

/**
 * Run 引用保护集：活跃（RUNNING）+ 可恢复（checkpoint 引用且任务非终态）的
 * `runs.composition_snapshot_id`。任务终态口径 = `TASK_TERMINAL_STATUSES`（COMPLETED / CANCELLED）。
 *
 * 为什么在 prune 内做子查询而不是调用方传保护集：裁剪是 persistence 的唯一保留写面，
 * 保护集必须与 DELETE 同事务、同快照；调用方（plugin-manager）无需知道 Run 表，
 * 避免「谁忘了传」再次出现死引用。查询失败由调用方 fail closed。
 */
function protectedRunCompositionSnapshotIds(store: EngineStore): Set<string> {
  const ids = new Set<string>()
  const active = store.db
    .prepare(
      `SELECT DISTINCT composition_snapshot_id AS snapshot_id FROM runs
        WHERE status = 'RUNNING' AND composition_snapshot_id IS NOT NULL`,
    )
    .all() as Array<Record<string, unknown>>
  for (const row of active) ids.add(String(row.snapshot_id))
  const recoverable = store.db
    .prepare(
      `SELECT DISTINCT runs.composition_snapshot_id AS snapshot_id
         FROM runs
         JOIN checkpoints ON checkpoints.run_id = runs.id
         JOIN tasks ON tasks.id = runs.task_id
        WHERE runs.composition_snapshot_id IS NOT NULL
          AND tasks.status NOT IN ('COMPLETED', 'CANCELLED')`,
    )
    .all() as Array<Record<string, unknown>>
  for (const row of recoverable) ids.add(String(row.snapshot_id))
  return ids
}

export function getCompositionSnapshot(store: EngineStore, snapshotId: string): CompositionSnapshotRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM ${COMPOSITION_SNAPSHOTS_TABLE} WHERE id = ?`)
    .get(snapshotId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : compositionSnapshotFromRow(row)
}

/** 读存储行（九项事实 + 生命周期 / 来源）；不存在 → undefined。 */
export function getCompositionSnapshotStored(
  store: EngineStore,
  snapshotId: string,
): CompositionSnapshotStoredRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM ${COMPOSITION_SNAPSHOTS_TABLE} WHERE id = ?`)
    .get(snapshotId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : compositionSnapshotStoredFromRow(row)
}

export function listCompositionSnapshots(
  store: EngineStore,
  filter: { profile?: string; limit?: number } = {},
): CompositionSnapshotRecord[] {
  const limit = filter.limit ?? 20
  const rows = filter.profile === undefined
    ? store.db
      .prepare(`SELECT * FROM ${COMPOSITION_SNAPSHOTS_TABLE} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(limit)
    : store.db
      .prepare(
        `SELECT * FROM ${COMPOSITION_SNAPSHOTS_TABLE} WHERE profile = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(filter.profile, limit)
  return (rows as Array<Record<string, unknown>>).map(compositionSnapshotFromRow)
}

/** 读存储行列表（供组合快照读面投影生命周期状态）。 */
export function listCompositionSnapshotsStored(
  store: EngineStore,
  filter: { profile?: string; limit?: number } = {},
): CompositionSnapshotStoredRecord[] {
  const limit = filter.limit ?? 20
  const rows = filter.profile === undefined
    ? store.db
      .prepare(`SELECT * FROM ${COMPOSITION_SNAPSHOTS_TABLE} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(limit)
    : store.db
      .prepare(
        `SELECT * FROM ${COMPOSITION_SNAPSHOTS_TABLE} WHERE profile = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(filter.profile, limit)
  return (rows as Array<Record<string, unknown>>).map(compositionSnapshotStoredFromRow)
}

export function getCompositionSnapshotPointer(
  store: EngineStore,
  profile: string,
): CompositionSnapshotPointerRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM ${COMPOSITION_SNAPSHOT_POINTERS_TABLE} WHERE profile = ?`)
    .get(profile) as Record<string, unknown> | undefined
  if (row === undefined) return undefined
  return {
    profile: String(row.profile),
    currentId: String(row.current_id),
    previousGoodId: asTextOrNull(row.previous_good_id),
    updatedAt: asNumber(row.updated_at),
  }
}

// ───────────────────────── turns ─────────────────────────

const TURN_COLUMNS = ['id', 'task_id', 'input_ref', 'finish_reason', 'created_at', 'updated_at', 'occurrence_key', 'claim_id'] as const

function turnValues(record: TurnRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.inputRef,
    record.finishReason,
    record.createdAt,
    record.updatedAt,
    record.occurrenceKey ?? null,
    record.claimId ?? null,
  ]
}

function turnFromRow(row: Record<string, unknown>): TurnRecord {
  return {
    id: String(row.id),
    taskId: asTextOrNull(row.task_id),
    inputRef: String(row.input_ref),
    finishReason: asTextOrNull(row.finish_reason),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
    occurrenceKey: asTextOrNull(row.occurrence_key),
    claimId: asTextOrNull(row.claim_id),
  }
}

export function getTurnRecord(store: EngineStore, turnId: string): TurnRecord | undefined {
  const row = store.db.prepare('SELECT * FROM turns WHERE id = ?').get(turnId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : turnFromRow(row)
}

export function listTurnRecords(store: EngineStore, filter: { taskId?: string; limit?: number } = {}): TurnRecord[] {
  const limit = filter.limit ?? 100
  const rows = (filter.taskId === undefined
    ? store.db.prepare('SELECT * FROM turns ORDER BY created_at, id LIMIT ?').all(limit)
    : store.db.prepare('SELECT * FROM turns WHERE task_id = ? ORDER BY created_at, id LIMIT ?').all(filter.taskId, limit)) as Array<
    Record<string, unknown>
  >
  return rows.map(turnFromRow)
}

export function insertTurnRecord(store: EngineStore, record: TurnRecord): void {
  const placeholders = TURN_COLUMNS.map(() => '?').join(', ')
  store.db.prepare(`INSERT INTO turns (${TURN_COLUMNS.join(', ')}) VALUES (${placeholders})`).run(...turnValues(record))
}

export function saveTurnRecord(store: EngineStore, record: TurnRecord): void {
  const assignments = TURN_COLUMNS.filter((column) => column !== 'id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = turnValues(record).slice(1)
  store.db.prepare(`UPDATE turns SET ${assignments} WHERE id = ?`).run(...values, record.id)
}

// ───────────────────────── tool_calls ─────────────────────────

const TOOL_CALL_COLUMNS = [
  'id',
  'run_id',
  'task_id',
  'session_id',
  'name',
  'args_digest',
  'idempotency_key',
  'result_ref',
  'exit_code',
  'usage',
  'status',
  'created_at',
  'updated_at',
] as const

function toolCallValues(record: ToolCallRecord): Array<string | number | null> {
  return [
    record.id,
    record.runId,
    record.taskId,
    record.sessionId,
    record.name,
    record.argsDigest,
    record.idempotencyKey,
    record.resultRef,
    record.exitCode,
    record.usage === null ? null : encodeJson(record.usage),
    record.status,
    record.createdAt,
    record.updatedAt,
  ]
}

function toolCallFromRow(row: Record<string, unknown>): ToolCallRecord {
  return {
    id: String(row.id),
    runId: asTextOrNull(row.run_id),
    taskId: asTextOrNull(row.task_id),
    sessionId: asTextOrNull(row.session_id),
    name: String(row.name),
    argsDigest: String(row.args_digest),
    idempotencyKey: asTextOrNull(row.idempotency_key),
    resultRef: asTextOrNull(row.result_ref),
    exitCode: asNumberOrNull(row.exit_code),
    usage: decodeJson(row.usage, 'tool_calls.usage'),
    status: String(row.status),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getToolCallRecord(store: EngineStore, callId: string): ToolCallRecord | undefined {
  const row = store.db.prepare('SELECT * FROM tool_calls WHERE id = ?').get(callId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : toolCallFromRow(row)
}

export function findToolCallByIdempotencyKey(store: EngineStore, key: string): ToolCallRecord | undefined {
  const row = store.db.prepare('SELECT * FROM tool_calls WHERE idempotency_key = ?').get(key) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : toolCallFromRow(row)
}

export function listToolCallRecords(store: EngineStore, filter: { runId?: string; limit?: number } = {}): ToolCallRecord[] {
  const limit = filter.limit ?? 100
  const rows = (filter.runId === undefined
    ? store.db.prepare('SELECT * FROM tool_calls ORDER BY created_at, id LIMIT ?').all(limit)
    : store.db.prepare('SELECT * FROM tool_calls WHERE run_id = ? ORDER BY created_at, id LIMIT ?').all(filter.runId, limit)) as Array<
    Record<string, unknown>
  >
  return rows.map(toolCallFromRow)
}

export function insertToolCallRecord(store: EngineStore, record: ToolCallRecord): void {
  const placeholders = TOOL_CALL_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO tool_calls (${TOOL_CALL_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...toolCallValues(record))
}

export function saveToolCallRecord(store: EngineStore, record: ToolCallRecord): void {
  const assignments = TOOL_CALL_COLUMNS.filter((column) => column !== 'id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = toolCallValues(record).slice(1)
  store.db.prepare(`UPDATE tool_calls SET ${assignments} WHERE id = ?`).run(...values, record.id)
}

// ───────────────────────── task_contracts（只追加） ─────────────────────────

const CONTRACT_COLUMNS = ['id', 'task_id', 'contract_version', 'content', 'reason', 'created_at'] as const

function contractFromRow(row: Record<string, unknown>): ContractRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    contractVersion: asNumber(row.contract_version),
    content: decodeJson(row.content, 'task_contracts.content'),
    reason: asTextOrNull(row.reason),
    createdAt: asNumber(row.created_at),
  }
}

export function insertContractRecord(store: EngineStore, record: ContractRecord): void {
  const placeholders = CONTRACT_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO task_contracts (${CONTRACT_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(
      record.id,
      record.taskId,
      record.contractVersion,
      encodeJson(record.content),
      record.reason,
      record.createdAt,
    )
}

export function getContractRecord(
  store: EngineStore,
  taskId: string,
  contractVersion: number,
): ContractRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM task_contracts WHERE task_id = ? AND contract_version = ?')
    .get(taskId, contractVersion) as Record<string, unknown> | undefined
  return row === undefined ? undefined : contractFromRow(row)
}

export function latestContractRecord(store: EngineStore, taskId: string): ContractRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM task_contracts WHERE task_id = ? ORDER BY contract_version DESC LIMIT 1')
    .get(taskId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : contractFromRow(row)
}

export function listContractRecords(store: EngineStore, taskId: string): ContractRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM task_contracts WHERE task_id = ? ORDER BY contract_version')
    .all(taskId) as Array<Record<string, unknown>>
  return rows.map(contractFromRow)
}

// ───────────────────────── plan_revisions（只追加） ─────────────────────────

const PLAN_REVISION_COLUMNS = [
  'id',
  'task_id',
  'base_plan_version',
  'result_plan_version',
  'structural',
  'reason',
  'operations',
  'result',
  'idempotency_key',
  'created_at',
] as const

function planRevisionFromRow(row: Record<string, unknown>): PlanRevisionRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    basePlanVersion: asNumber(row.base_plan_version),
    resultPlanVersion: asNumber(row.result_plan_version),
    structural: asFlag(row.structural),
    reason: String(row.reason),
    operations: decodeJson(row.operations, 'plan_revisions.operations'),
    result: decodeJson(row.result, 'plan_revisions.result'),
    idempotencyKey: String(row.idempotency_key),
    createdAt: asNumber(row.created_at),
  }
}

export function insertPlanRevisionRecord(store: EngineStore, record: PlanRevisionRecord): void {
  const placeholders = PLAN_REVISION_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO plan_revisions (${PLAN_REVISION_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(
      record.id,
      record.taskId,
      record.basePlanVersion,
      record.resultPlanVersion,
      record.structural ? 1 : 0,
      record.reason,
      encodeJson(record.operations),
      encodeJson(record.result),
      record.idempotencyKey,
      record.createdAt,
    )
}

export function findPlanRevisionByIdempotencyKey(
  store: EngineStore,
  idempotencyKey: string,
): PlanRevisionRecord | undefined {
  const row = store.db.prepare('SELECT * FROM plan_revisions WHERE idempotency_key = ?').get(idempotencyKey) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : planRevisionFromRow(row)
}

export function listPlanRevisionRecords(store: EngineStore, taskId: string): PlanRevisionRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM plan_revisions WHERE task_id = ? ORDER BY created_at, id')
    .all(taskId) as Array<Record<string, unknown>>
  return rows.map(planRevisionFromRow)
}

// ───────────────────────── task_domain_events（append-only） ─────────────────────────

function domainEventFromRow(row: Record<string, unknown>): DomainEventRecord {
  return {
    id: asNumber(row.id),
    taskId: String(row.task_id),
    type: String(row.type),
    payload: decodeJson(row.payload, 'task_domain_events.payload'),
    createdAt: asNumber(row.created_at),
  }
}

export function findDomainEventByPayloadKey(
  store: EngineStore,
  taskId: string,
  type: string,
  idempotencyKey: string,
): DomainEventRecord | undefined {
  return findDomainEventByPayloadField(store, taskId, type, 'idempotency_key', idempotencyKey)
}

export function findDomainEventByPayloadField(
  store: EngineStore,
  taskId: string,
  type: string,
  field: string,
  value: string,
): DomainEventRecord | undefined {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(field)) {
    throw new Error(`领域事件 payload 字段名非法：${field}`)
  }
  const row = store.db
    .prepare(
      'SELECT * FROM task_domain_events WHERE task_id = ? AND type = ? '
      + 'AND json_extract(payload, ?) = ? ORDER BY id DESC LIMIT 1',
    )
    .get(taskId, type, `$.${field}`, value) as Record<string, unknown> | undefined
  return row === undefined ? undefined : domainEventFromRow(row)
}

/** 追加一条审计事件。**本文件不提供任何 update / delete**：审计流只增不改（D10）。 */
export function appendDomainEventRecord(
  store: EngineStore,
  input: { taskId: string; type: string; payload: unknown; createdAt?: number },
): number {
  store.db
    .prepare('INSERT INTO task_domain_events (task_id, type, payload, created_at) VALUES (?, ?, ?, ?)')
    .run(input.taskId, input.type, encodeJson(input.payload), input.createdAt ?? Date.now())
  const row = store.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return Number(row.id)
}

/** 按 task 回放事件（id 升序 = 提交顺序）。 */
export function listDomainEventRecords(store: EngineStore, taskId: string, limit = 1000): DomainEventRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM task_domain_events WHERE task_id = ? ORDER BY id LIMIT ?')
    .all(taskId, limit) as Array<Record<string, unknown>>
  return rows.map(domainEventFromRow)
}

/**
 * 按 task 回放**最近**一段事件（窗口取尾部，返回仍按 id 升序）+ 该任务事件总数。
 *
 * 为什么需要「尾部窗口」：升序 LIMIT 在长任务上会把最新事实切掉，读模型的水位也跟着卡在
 * 旧值（页面永远看不到刚发生的事）。这里一次倒序窗口 + 一次计数，游标与显示都以最新端为准。
 *
 * `total` 让调用方能诚实回答「是否真的完整」（`shown < total` = 有更早的没返回），
 * 不用长度反推——活动流还混了会话侧事件，长度不等于领域事件数。
 */
export function listDomainEventTailRecords(
  store: EngineStore,
  taskId: string,
  limit: number,
): { events: DomainEventRecord[]; total: number } {
  const rows = store.db
    .prepare('SELECT * FROM task_domain_events WHERE task_id = ? ORDER BY id DESC LIMIT ?')
    .all(taskId, limit) as Array<Record<string, unknown>>
  const countRow = store.db
    .prepare('SELECT COUNT(*) AS total FROM task_domain_events WHERE task_id = ?')
    .get(taskId) as { total: number }
  const events = rows.map(domainEventFromRow)
  events.reverse()
  return { events, total: Number(countRow.total) }
}

export function latestDomainEventRecord(
  store: EngineStore,
  taskId: string,
  type: string,
): DomainEventRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM task_domain_events WHERE task_id = ? AND type = ? ORDER BY id DESC LIMIT 1')
    .get(taskId, type) as Record<string, unknown> | undefined
  return row === undefined ? undefined : domainEventFromRow(row)
}


const SIDE_EFFECT_INTENT_COLUMNS = [
  'id',
  'task_id',
  'step_id',
  'run_id',
  'idempotency_key',
  'operation',
  'args_digest',
  'status',
  'external_request_id',
  'external_result_ref',
  'evidence',
  'created_at',
  'updated_at',
] as const

function sideEffectIntentValues(record: SideEffectIntentRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.stepId,
    record.runId,
    record.idempotencyKey,
    record.operation,
    record.argsDigest,
    record.status,
    record.externalRequestId,
    record.externalResultRef,
    record.evidence === null ? null : encodeJson(record.evidence),
    record.createdAt,
    record.updatedAt,
  ]
}

function sideEffectIntentFromRow(row: Record<string, unknown>): SideEffectIntentRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    stepId: String(row.step_id),
    runId: asTextOrNull(row.run_id),
    idempotencyKey: String(row.idempotency_key),
    operation: String(row.operation),
    argsDigest: String(row.args_digest),
    status: String(row.status),
    externalRequestId: asTextOrNull(row.external_request_id),
    externalResultRef: asTextOrNull(row.external_result_ref),
    evidence: decodeJson(row.evidence, 'side_effect_intents.evidence'),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getSideEffectIntentRecord(store: EngineStore, intentId: string): SideEffectIntentRecord | undefined {
  const row = store.db.prepare('SELECT * FROM side_effect_intents WHERE id = ?').get(intentId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : sideEffectIntentFromRow(row)
}

/** 幂等键唯一 → 至多一条；返回它就是「这个逻辑操作已经立过意图」。 */
export function findSideEffectIntentByIdempotencyKey(
  store: EngineStore,
  idempotencyKey: string,
): SideEffectIntentRecord | undefined {
  const row = store.db.prepare('SELECT * FROM side_effect_intents WHERE idempotency_key = ?').get(idempotencyKey) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : sideEffectIntentFromRow(row)
}

/**
 * U1：按「操作 + 参数摘要」查最近一条意图（**只读**，不新增写面）。
 *
 * 用途：带前置条件的写入 pin 是「一次性授权」——同一个 pin 只要立过意图（不论成功 /
 * 冲突 / 失败），就不再是可用 pin。消费事实完全由既有 side_effect_intents 推导，
 * 不新增表、不新增列，进程重启后照样可重算（Run 快照恢复语义不变）。
 */
export function findSideEffectIntentByDigest(
  store: EngineStore,
  input: { operation: string; argsDigest: string },
): SideEffectIntentRecord | undefined {
  const row = store.db
    .prepare(
      `SELECT * FROM side_effect_intents WHERE operation = ? AND args_digest = ?
        ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(input.operation, input.argsDigest) as Record<string, unknown> | undefined
  return row === undefined ? undefined : sideEffectIntentFromRow(row)
}

export function listSideEffectIntentRecords(
  store: EngineStore,
  filter: { taskId?: string; stepId?: string; runId?: string; limit?: number } = {},
): SideEffectIntentRecord[] {
  const limit = filter.limit ?? 100
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.stepId !== undefined) {
    where.push('step_id = ?')
    values.push(filter.stepId)
  }
  if (filter.runId !== undefined) {
    where.push('run_id = ?')
    values.push(filter.runId)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM side_effect_intents ${clause} ORDER BY created_at, id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(sideEffectIntentFromRow)
}

export function insertSideEffectIntentRecord(store: EngineStore, record: SideEffectIntentRecord): void {
  const placeholders = SIDE_EFFECT_INTENT_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO side_effect_intents (${SIDE_EFFECT_INTENT_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...sideEffectIntentValues(record))
}

export function saveSideEffectIntentRecord(store: EngineStore, record: SideEffectIntentRecord): void {
  const assignments = SIDE_EFFECT_INTENT_COLUMNS.filter((column) => column !== 'id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = sideEffectIntentValues(record).slice(1)
  store.db.prepare(`UPDATE side_effect_intents SET ${assignments} WHERE id = ?`).run(...values, record.id)
}


const CHECKPOINT_COLUMNS = [
  'id',
  'task_id',
  'run_id',
  'step_id',
  'cursor',
  'artifact_manifest',
  'verifier_evidence',
  'plan_version',
  'note',
  'created_at',
] as const

function checkpointFromRow(row: Record<string, unknown>): CheckpointRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    runId: String(row.run_id),
    stepId: asTextOrNull(row.step_id),
    cursor: decodeJson(row.cursor, 'checkpoints.cursor'),
    artifactManifest: decodeJson(row.artifact_manifest, 'checkpoints.artifact_manifest'),
    verifierEvidence: decodeJson(row.verifier_evidence, 'checkpoints.verifier_evidence'),
    planVersion: asNumber(row.plan_version),
    note: asTextOrNull(row.note),
    createdAt: asNumber(row.created_at),
  }
}

export function getCheckpointRecord(store: EngineStore, checkpointId: string): CheckpointRecord | undefined {
  const row = store.db.prepare('SELECT * FROM checkpoints WHERE id = ?').get(checkpointId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : checkpointFromRow(row)
}

export function listCheckpointRecords(
  store: EngineStore,
  filter: { taskId?: string; runId?: string; limit?: number } = {},
): CheckpointRecord[] {
  const limit = filter.limit ?? 100
  const rows = (filter.runId !== undefined
    ? store.db.prepare('SELECT * FROM checkpoints WHERE run_id = ? ORDER BY created_at, id LIMIT ?').all(filter.runId, limit)
    : filter.taskId !== undefined
      ? store.db.prepare('SELECT * FROM checkpoints WHERE task_id = ? ORDER BY created_at, id LIMIT ?').all(filter.taskId, limit)
      : store.db.prepare('SELECT * FROM checkpoints ORDER BY created_at, id LIMIT ?').all(limit)) as Array<
    Record<string, unknown>
  >
  return rows.map(checkpointFromRow)
}

export function insertCheckpointRecord(store: EngineStore, record: CheckpointRecord): void {
  const placeholders = CHECKPOINT_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO checkpoints (${CHECKPOINT_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(
      record.id,
      record.taskId,
      record.runId,
      record.stepId,
      encodeJson(record.cursor),
      encodeJson(record.artifactManifest),
      record.verifierEvidence === null ? null : encodeJson(record.verifierEvidence),
      record.planVersion,
      record.note,
      record.createdAt,
    )
}


const VERIFIER_RESULT_COLUMNS = [
  'id',
  'task_id',
  'step_id',
  'run_id',
  'verifier_type',
  'verifier_version',
  'input_hash',
  'status',
  'evidence',
  'human_decision',
  'created_at',
  'updated_at',
] as const

function verifierResultValues(record: VerifierResultRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.stepId,
    record.runId,
    record.verifierType,
    record.verifierVersion,
    record.inputHash,
    record.status,
    encodeJson(record.evidence),
    record.humanDecision === null ? null : encodeJson(record.humanDecision),
    record.createdAt,
    record.updatedAt,
  ]
}

function verifierResultFromRow(row: Record<string, unknown>): VerifierResultRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    stepId: String(row.step_id),
    runId: asTextOrNull(row.run_id),
    verifierType: String(row.verifier_type),
    verifierVersion: String(row.verifier_version),
    inputHash: String(row.input_hash),
    status: String(row.status),
    evidence: decodeJson(row.evidence, 'verifier_results.evidence'),
    humanDecision: decodeJson(row.human_decision, 'verifier_results.human_decision'),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getVerifierResultRecord(store: EngineStore, resultId: string): VerifierResultRecord | undefined {
  const row = store.db.prepare('SELECT * FROM verifier_results WHERE id = ?').get(resultId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : verifierResultFromRow(row)
}

/**
 * 按 (task_id, step_id) 读结论，**按写入顺序**返回（created_at, rowid）。
 * 用 rowid 兜底同一毫秒的两次写：CHECKED 门要看「最新那条」，顺序必须稳定。
 */
export function listVerifierResultRecords(
  store: EngineStore,
  filter: { taskId?: string; stepId?: string; limit?: number } = {},
): VerifierResultRecord[] {
  const limit = filter.limit ?? 1000
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.stepId !== undefined) {
    where.push('step_id = ?')
    values.push(filter.stepId)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM verifier_results ${clause} ORDER BY created_at, rowid LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(verifierResultFromRow)
}

/** 某步骤**最新**一条结论（CHECKED 门的判据）；没有则 undefined。 */
export function latestVerifierResultRecord(
  store: EngineStore,
  stepId: string,
): VerifierResultRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM verifier_results WHERE step_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
    .get(stepId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : verifierResultFromRow(row)
}

export function insertVerifierResultRecord(store: EngineStore, record: VerifierResultRecord): void {
  const placeholders = VERIFIER_RESULT_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO verifier_results (${VERIFIER_RESULT_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...verifierResultValues(record))
}

/** 只给 HUMAN 待决记录的原位闭合用（领域层负责「只能闭合一次」的判定）。 */
export function saveVerifierResultRecord(store: EngineStore, record: VerifierResultRecord): void {
  store.db
    .prepare(
      'UPDATE verifier_results SET status = ?, evidence = ?, human_decision = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      record.status,
      encodeJson(record.evidence),
      record.humanDecision === null ? null : encodeJson(record.humanDecision),
      record.updatedAt,
      record.id,
    )
}


const FAILURE_RECORD_COLUMNS = [
  'id',
  'task_id',
  'step_id',
  'run_id',
  'attempt',
  'category',
  'change_note',
  'expected_new_info',
  'note',
  'created_at',
] as const

function failureRecordValues(record: FailureRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.stepId,
    record.runId,
    record.attempt,
    record.category,
    record.changeNote,
    record.expectedNewInfo,
    record.note,
    record.createdAt,
  ]
}

function failureRecordFromRow(row: Record<string, unknown>): FailureRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    stepId: asTextOrNull(row.step_id),
    runId: asTextOrNull(row.run_id),
    attempt: asNumberOrNull(row.attempt),
    category: String(row.category),
    changeNote: String(row.change_note),
    expectedNewInfo: asTextOrNull(row.expected_new_info),
    note: asTextOrNull(row.note),
    createdAt: asNumber(row.created_at),
  }
}

export function getFailureRecord(store: EngineStore, failureId: string): FailureRecord | undefined {
  const row = store.db.prepare('SELECT * FROM failure_records WHERE id = ?').get(failureId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : failureRecordFromRow(row)
}

export function listFailureRecords(
  store: EngineStore,
  filter: { taskId?: string; stepId?: string; limit?: number } = {},
): FailureRecord[] {
  const limit = filter.limit ?? 1000
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.stepId !== undefined) {
    where.push('step_id = ?')
    values.push(filter.stepId)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM failure_records ${clause} ORDER BY created_at, rowid LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(failureRecordFromRow)
}

export function insertFailureRecord(store: EngineStore, record: FailureRecord): void {
  const placeholders = FAILURE_RECORD_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO failure_records (${FAILURE_RECORD_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...failureRecordValues(record))
}


const COMPLETION_PROPOSAL_COLUMNS = [
  'id',
  'task_id',
  'contract_version',
  'items',
  'residual_risks',
  'complete',
  'unmet',
  'note',
  'created_at',
] as const

function completionProposalValues(record: CompletionProposalRecord): Array<string | number | null> {
  return [
    record.id,
    record.taskId,
    record.contractVersion,
    encodeJson(record.items),
    encodeJson(record.residualRisks),
    record.complete ? 1 : 0,
    encodeJson(record.unmet),
    record.note,
    record.createdAt,
  ]
}

function completionProposalFromRow(row: Record<string, unknown>): CompletionProposalRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    contractVersion: asNumber(row.contract_version),
    items: decodeJson(row.items, 'completion_proposals.items'),
    residualRisks: decodeStringArray(row.residual_risks, 'completion_proposals.residual_risks'),
    complete: asFlag(row.complete),
    unmet: decodeStringArray(row.unmet, 'completion_proposals.unmet'),
    note: asTextOrNull(row.note),
    createdAt: asNumber(row.created_at),
  }
}

export function getCompletionProposalRecord(
  store: EngineStore,
  proposalId: string,
): CompletionProposalRecord | undefined {
  const row = store.db.prepare('SELECT * FROM completion_proposals WHERE id = ?').get(proposalId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : completionProposalFromRow(row)
}

export function listCompletionProposalRecords(
  store: EngineStore,
  filter: { taskId?: string; contractVersion?: number; limit?: number } = {},
): CompletionProposalRecord[] {
  const limit = filter.limit ?? 1000
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.contractVersion !== undefined) {
    where.push('contract_version = ?')
    values.push(filter.contractVersion)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM completion_proposals ${clause} ORDER BY created_at, rowid LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(completionProposalFromRow)
}

/** 某任务某契约版本的**最新**提议（COMPLETED 门的判据）；没有则 undefined。 */
export function latestCompletionProposalRecord(
  store: EngineStore,
  taskId: string,
  contractVersion: number,
): CompletionProposalRecord | undefined {
  const row = store.db
    .prepare(
      `SELECT * FROM completion_proposals WHERE task_id = ? AND contract_version = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(taskId, contractVersion) as Record<string, unknown> | undefined
  return row === undefined ? undefined : completionProposalFromRow(row)
}

export function insertCompletionProposalRecord(store: EngineStore, record: CompletionProposalRecord): void {
  const placeholders = COMPLETION_PROPOSAL_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO completion_proposals (${COMPLETION_PROPOSAL_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...completionProposalValues(record))
}


export interface UsageLedgerRecord {
  id: number
  /** 纯聊天 usage 为 NULL（task_id 可空，session_id 承载归属）。 */
  taskId: string | null
  sessionId: string | null
  runId: string | null
  turnId: string | null
  toolCallId: string | null
  watchdogCallId?: string | null
  memoryCheckId?: string | null
  providerId: string
  modelId: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  extras: unknown | null
  mark: string
  createdAt: number
}

const USAGE_LEDGER_COLUMNS = [
  'task_id',
  'session_id',
  'run_id',
  'turn_id',
  'tool_call_id',
  'provider_id',
  'model_id',
  'input_tokens',
  'output_tokens',
  'cached_tokens',
  'reasoning_tokens',
  'extras',
  'mark',
  'created_at',
  'watchdog_call_id',
  'memory_check_id',
] as const

function usageLedgerFromRow(row: Record<string, unknown>): UsageLedgerRecord {
  return {
    id: asNumber(row.id),
    taskId: asTextOrNull(row.task_id),
    sessionId: asTextOrNull(row.session_id),
    runId: asTextOrNull(row.run_id),
    turnId: asTextOrNull(row.turn_id),
    toolCallId: asTextOrNull(row.tool_call_id),
    providerId: String(row.provider_id),
    modelId: String(row.model_id),
    inputTokens: asNumber(row.input_tokens),
    outputTokens: asNumber(row.output_tokens),
    cachedTokens: asNumber(row.cached_tokens),
    reasoningTokens: asNumber(row.reasoning_tokens),
    extras: decodeJson(row.extras, 'usage_ledger.extras'),
    mark: String(row.mark),
    createdAt: asNumber(row.created_at),
    watchdogCallId: asTextOrNull(row.watchdog_call_id),
    memoryCheckId: asTextOrNull(row.memory_check_id),
  }
}

/** 追加一条用量；返回自增 id（账本没有更新 / 删除路径）。 */
export function insertUsageLedgerRecord(
  store: EngineStore,
  record: Omit<UsageLedgerRecord, 'id'>,
): number {
  const placeholders = USAGE_LEDGER_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO usage_ledger (${USAGE_LEDGER_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(
      record.taskId,
      record.sessionId,
      record.runId,
      record.turnId,
      record.toolCallId,
      record.providerId,
      record.modelId,
      record.inputTokens,
      record.outputTokens,
      record.cachedTokens,
      record.reasoningTokens,
      record.extras === null ? null : encodeJson(record.extras),
      record.mark,
      record.createdAt,
      record.watchdogCallId ?? null,
      record.memoryCheckId ?? null,
    )
  const row = store.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return Number(row.id)
}

export function listUsageLedgerRecords(
  store: EngineStore,
  filter: { taskId?: string; limit?: number } = {},
): UsageLedgerRecord[] {
  const limit = filter.limit ?? 10_000
  const rows = (filter.taskId === undefined
    ? store.db.prepare('SELECT * FROM usage_ledger ORDER BY id LIMIT ?').all(limit)
    : store.db.prepare('SELECT * FROM usage_ledger WHERE task_id = ? ORDER BY id LIMIT ?').all(filter.taskId, limit)) as Array<
    Record<string, unknown>
  >
  return rows.map(usageLedgerFromRow)
}

export function listUsageLedgerBySessionRecords(
  store: EngineStore,
  sessionId: string,
  limit: number = 10_000,
): UsageLedgerRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM usage_ledger WHERE session_id = ? ORDER BY id LIMIT ?')
    .all(sessionId, limit) as Array<Record<string, unknown>>
  return rows.map(usageLedgerFromRow)
}

/** 用量汇总（任务级 / 全局按 provider+model 分组共用这一种形状）。 */
export interface UsageTotalsRecord {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  totalTokens: number
  entryCount: number
  unavailableEntries: number
  estimatedEntries: number
}

export interface UsageModelTotalsRecord extends UsageTotalsRecord {
  providerId: string
  modelId: string
}

interface UsageTotalsRow {
  input_tokens: number | null
  output_tokens: number | null
  cached_tokens: number | null
  reasoning_tokens: number | null
  entry_count: number
  unavailable_entries: number | null
  estimated_entries: number | null
}

function usageTotalsFromRow(row: UsageTotalsRow): UsageTotalsRecord {
  const inputTokens = Number(row.input_tokens ?? 0)
  const outputTokens = Number(row.output_tokens ?? 0)
  const cachedTokens = Number(row.cached_tokens ?? 0)
  const reasoningTokens = Number(row.reasoning_tokens ?? 0)
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    reasoningTokens,
    totalTokens: inputTokens + outputTokens + cachedTokens + reasoningTokens,
    entryCount: Number(row.entry_count ?? 0),
    unavailableEntries: Number(row.unavailable_entries ?? 0),
    estimatedEntries: Number(row.estimated_entries ?? 0),
  }
}

const USAGE_SUM_SQL = `
  COALESCE(SUM(input_tokens), 0) AS input_tokens,
  COALESCE(SUM(output_tokens), 0) AS output_tokens,
  COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
  COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
  COUNT(*) AS entry_count,
  COALESCE(SUM(CASE WHEN lower(mark) = 'unavailable' THEN 1 ELSE 0 END), 0) AS unavailable_entries,
  COALESCE(SUM(CASE WHEN lower(mark) = 'estimated' THEN 1 ELSE 0 END), 0) AS estimated_entries
`

/** 某任务的用量四桶合计（单任务熔断阈值的判据）。 */
export function sumUsageByTaskRecord(store: EngineStore, taskId: string): UsageTotalsRecord {
  const row = store.db
    .prepare(`SELECT ${USAGE_SUM_SQL} FROM usage_ledger WHERE task_id = ?`)
    .get(taskId) as unknown as UsageTotalsRow
  return usageTotalsFromRow(row)
}

export function sumUsageBySessionRecord(store: EngineStore, sessionId: string): UsageTotalsRecord {
  const row = store.db
    .prepare(`SELECT ${USAGE_SUM_SQL} FROM usage_ledger WHERE session_id = ?`)
    .get(sessionId) as unknown as UsageTotalsRow
  return usageTotalsFromRow(row)
}

/** 全局账本按 (provider_id, model_id) 分组求和（全局预算 / 费用估算的输入）。 */
export function sumUsageByModelRecords(store: EngineStore): UsageModelTotalsRecord[] {
  const rows = store.db
    .prepare(
      `SELECT provider_id, model_id, ${USAGE_SUM_SQL}
       FROM usage_ledger GROUP BY provider_id, model_id ORDER BY provider_id, model_id`,
    )
    .all() as Array<Record<string, unknown> & UsageTotalsRow>
  return rows.map((row) => ({
    providerId: String(row.provider_id),
    modelId: String(row.model_id),
    ...usageTotalsFromRow(row),
  }))
}

export function sumUsageByTaskModelRecords(store: EngineStore, taskId: string): UsageModelTotalsRecord[] {
  const rows = store.db
    .prepare(
      `SELECT provider_id, model_id, ${USAGE_SUM_SQL}
       FROM usage_ledger WHERE task_id = ? GROUP BY provider_id, model_id ORDER BY provider_id, model_id`,
    )
    .all(taskId) as Array<Record<string, unknown> & UsageTotalsRow>
  return rows.map((row) => ({
    providerId: String(row.provider_id),
    modelId: String(row.model_id),
    ...usageTotalsFromRow(row),
  }))
}


/** 北京时间固定 UTC+8（毫秒）；中国自 1991 年起无夏令时，固定偏移严格等于 Asia/Shanghai。 */
const BEIJING_UTC_OFFSET_MS = 8 * 60 * 60 * 1_000

const USAGE_PURPOSE_SQL = `
  CASE
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) = 'compaction' THEN 'compaction'
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) IN ('vision_proxy', 'vision-proxy') THEN 'vision_proxy'
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) IN ('session_title', 'session-title') THEN 'session_title'
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) IN ('memory_extract', 'memory_consolidate') THEN lower(trim(json_extract(extras, '$.purpose')))
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) = 'image_gen' THEN 'image_gen'
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) = 'assistant_chat' THEN 'assistant_chat'
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) = 'workbench_task' THEN 'workbench_task'
    WHEN extras IS NOT NULL AND json_valid(extras) AND lower(trim(COALESCE(json_extract(extras, '$.purpose'), ''))) = 'workbench_chat' THEN 'workbench_chat'
    WHEN watchdog_call_id IS NOT NULL AND length(watchdog_call_id) > 0 THEN 'watchdog'
    WHEN memory_check_id IS NOT NULL AND length(memory_check_id) > 0 THEN 'memory_extract'
    WHEN extras IS NOT NULL AND json_valid(extras) AND upper(COALESCE(json_extract(extras, '$.source'), '')) = 'BTW' THEN 'btw'
    WHEN provider_id = 'delegate' THEN 'delegate'
    WHEN extras IS NOT NULL AND json_valid(extras) AND (
      json_extract(extras, '$.kind') = 'image'
      OR (typeof(json_extract(extras, '$.per_image_usd')) IN ('integer', 'real') AND json_extract(extras, '$.per_image_usd') > 0)
      OR (typeof(json_extract(extras, '$.cost_estimated')) IN ('integer', 'real') AND json_extract(extras, '$.cost_estimated') > 0)
      OR (typeof(json_extract(extras, '$.cost_usd')) IN ('integer', 'real') AND json_extract(extras, '$.cost_usd') > 0 AND typeof(json_extract(extras, '$.image_count')) = 'integer')
    ) THEN 'image_gen'
    WHEN extras IS NOT NULL AND json_valid(extras) AND json_extract(extras, '$.background') = 1 THEN 'other_bg'
    WHEN task_id IS NOT NULL THEN 'workbench_task'
    ELSE 'assistant_chat'
  END
`

const USAGE_PER_IMAGE_USD_SQL = `
  CASE
    WHEN extras IS NOT NULL AND json_valid(extras) AND typeof(json_extract(extras, '$.cost_usd')) IN ('integer', 'real') AND json_extract(extras, '$.cost_usd') > 0
      THEN CAST(json_extract(extras, '$.cost_usd') AS REAL)
    WHEN extras IS NOT NULL AND json_valid(extras) AND typeof(json_extract(extras, '$.estimated_cost_usd')) IN ('integer', 'real') AND json_extract(extras, '$.estimated_cost_usd') > 0
      THEN CAST(json_extract(extras, '$.estimated_cost_usd') AS REAL)
    WHEN extras IS NOT NULL AND json_valid(extras)
      AND (json_extract(extras, '$.kind') = 'image' OR typeof(json_extract(extras, '$.count')) = 'integer')
      AND typeof(json_extract(extras, '$.cost_estimated')) IN ('integer', 'real') AND json_extract(extras, '$.cost_estimated') > 0
      THEN CAST(json_extract(extras, '$.cost_estimated') AS REAL)
    WHEN extras IS NOT NULL AND json_valid(extras) AND typeof(json_extract(extras, '$.per_image_usd')) IN ('integer', 'real') AND json_extract(extras, '$.per_image_usd') > 0
      THEN CAST(json_extract(extras, '$.per_image_usd') AS REAL) * MAX(1, COALESCE(CAST(json_extract(extras, '$.image_count') AS INTEGER), CAST(json_extract(extras, '$.count') AS INTEGER), CAST(json_extract(extras, '$.images') AS INTEGER), 1))
    WHEN extras IS NOT NULL AND json_valid(extras) AND typeof(json_extract(extras, '$.unit_price_usd')) IN ('integer', 'real') AND json_extract(extras, '$.unit_price_usd') > 0
      THEN CAST(json_extract(extras, '$.unit_price_usd') AS REAL) * MAX(1, COALESCE(CAST(json_extract(extras, '$.image_count') AS INTEGER), CAST(json_extract(extras, '$.count') AS INTEGER), CAST(json_extract(extras, '$.images') AS INTEGER), 1))
    ELSE 0.0
  END
`

export interface UsageGroupedDayPurposeModelRecord {
  readonly beijingDay: string
  readonly beijingHour: number
  readonly purposeKey: string
  readonly providerId: string
  readonly modelId: string
  readonly markBucket: 'billable' | 'unavailable'
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly entryCount: number
  readonly perImageUsdSum: number
  readonly perImageEntryCount: number
}

export interface UsageGroupedSessionModelRecord {
  readonly sessionId: string
  readonly beijingDay: string
  readonly beijingHour: number
  readonly providerId: string
  readonly modelId: string
  readonly markBucket: 'billable' | 'unavailable'
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly entryCount: number
  readonly perImageUsdSum: number
  readonly perImageEntryCount: number
  readonly lastAt: number
}

export interface DistinctUsageModelRecord {
  readonly providerId: string
  readonly modelId: string
  readonly entryCount: number
}

export function aggregateUsageByDayPurposeModelRecords(
  store: EngineStore,
  range: { startMs: number; endMs: number },
): UsageGroupedDayPurposeModelRecord[] {
  const rows = store.db
    .prepare(
      `SELECT
         strftime('%Y-%m-%d', (created_at + ${BEIJING_UTC_OFFSET_MS}) / 1000, 'unixepoch') AS beijing_day,
         CAST(strftime('%H', (created_at + ${BEIJING_UTC_OFFSET_MS}) / 1000, 'unixepoch') AS INTEGER) AS beijing_hour,
         ${USAGE_PURPOSE_SQL} AS purpose_key,
         provider_id,
         model_id,
         CASE WHEN lower(mark) = 'unavailable' THEN 'unavailable' ELSE 'billable' END AS mark_bucket,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE input_tokens END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE output_tokens END), 0) AS output_tokens,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE cached_tokens END), 0) AS cached_tokens,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE reasoning_tokens END), 0) AS reasoning_tokens,
         COUNT(*) AS entry_count,
         COALESCE(SUM(${USAGE_PER_IMAGE_USD_SQL}), 0.0) AS per_image_usd_sum,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 1 ELSE 0 END), 0) AS per_image_entry_count
       FROM usage_ledger
       WHERE created_at >= ? AND created_at < ?
       GROUP BY beijing_day, beijing_hour, purpose_key, provider_id, model_id, mark_bucket
       ORDER BY beijing_day ASC, beijing_hour ASC, provider_id ASC, model_id ASC`,
    )
    .all(range.startMs, range.endMs) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    beijingDay: String(row.beijing_day),
    beijingHour: Number(row.beijing_hour ?? 0),
    purposeKey: String(row.purpose_key),
    providerId: String(row.provider_id),
    modelId: String(row.model_id),
    markBucket: row.mark_bucket === 'unavailable' ? 'unavailable' : 'billable',
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    reasoningTokens: Number(row.reasoning_tokens ?? 0),
    entryCount: Number(row.entry_count ?? 0),
    perImageUsdSum: Number(row.per_image_usd_sum ?? 0),
    perImageEntryCount: Number(row.per_image_entry_count ?? 0),
  }))
}

export function aggregateUsageBySessionModelRecords(
  store: EngineStore,
  range: { startMs: number; endMs: number },
): UsageGroupedSessionModelRecord[] {
  const rows = store.db
    .prepare(
      `SELECT
         session_id,
         strftime('%Y-%m-%d', (created_at + ${BEIJING_UTC_OFFSET_MS}) / 1000, 'unixepoch') AS beijing_day,
         CAST(strftime('%H', (created_at + ${BEIJING_UTC_OFFSET_MS}) / 1000, 'unixepoch') AS INTEGER) AS beijing_hour,
         provider_id,
         model_id,
         CASE WHEN lower(mark) = 'unavailable' THEN 'unavailable' ELSE 'billable' END AS mark_bucket,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE input_tokens END), 0) AS input_tokens,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE output_tokens END), 0) AS output_tokens,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE cached_tokens END), 0) AS cached_tokens,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 0 ELSE reasoning_tokens END), 0) AS reasoning_tokens,
         COUNT(*) AS entry_count,
         COALESCE(SUM(${USAGE_PER_IMAGE_USD_SQL}), 0.0) AS per_image_usd_sum,
         COALESCE(SUM(CASE WHEN (${USAGE_PER_IMAGE_USD_SQL}) > 0 THEN 1 ELSE 0 END), 0) AS per_image_entry_count,
         MAX(created_at) AS last_at
       FROM usage_ledger
       WHERE created_at >= ? AND created_at < ?
         AND session_id IS NOT NULL AND session_id != ''
         AND session_id NOT IN ('__memory__', '__engine__')
         AND EXISTS (SELECT 1 FROM sessions s WHERE s.id = usage_ledger.session_id)
       GROUP BY session_id, beijing_day, beijing_hour, provider_id, model_id, mark_bucket`,
    )
    .all(range.startMs, range.endMs) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    sessionId: String(row.session_id),
    beijingDay: String(row.beijing_day),
    beijingHour: Number(row.beijing_hour ?? 0),
    providerId: String(row.provider_id),
    modelId: String(row.model_id),
    markBucket: row.mark_bucket === 'unavailable' ? 'unavailable' : 'billable',
    inputTokens: Number(row.input_tokens ?? 0),
    outputTokens: Number(row.output_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    reasoningTokens: Number(row.reasoning_tokens ?? 0),
    entryCount: Number(row.entry_count ?? 0),
    perImageUsdSum: Number(row.per_image_usd_sum ?? 0),
    perImageEntryCount: Number(row.per_image_entry_count ?? 0),
    lastAt: Number(row.last_at ?? 0),
  }))
}

export function listDistinctUsageModelRecords(store: EngineStore): DistinctUsageModelRecord[] {
  const rows = store.db
    .prepare(
      `SELECT provider_id, model_id, COUNT(*) AS entry_count
       FROM usage_ledger
       GROUP BY provider_id, model_id
       ORDER BY provider_id ASC, model_id ASC`,
    )
    .all() as Array<Record<string, unknown>>
  return rows.map((row) => ({
    providerId: String(row.provider_id),
    modelId: String(row.model_id),
    entryCount: Number(row.entry_count ?? 0),
  }))
}


/** 一版护栏配置（`content` 是完整 GuardrailConfig JSON；version 单调递增，latest = max）。 */
export interface GuardrailConfigRecord {
  version: number
  content: unknown
  note: string | null
  createdAt: number
}

function guardrailConfigFromRow(row: Record<string, unknown>): GuardrailConfigRecord {
  return {
    version: asNumber(row.version),
    content: decodeJson(row.content, 'guardrail_configs.content'),
    note: asTextOrNull(row.note),
    createdAt: asNumber(row.created_at),
  }
}

export function getGuardrailConfigRecord(store: EngineStore, version: number): GuardrailConfigRecord | undefined {
  const row = store.db.prepare('SELECT * FROM guardrail_configs WHERE version = ?').get(version) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : guardrailConfigFromRow(row)
}

/** 最新一版配置（`latest` 是读时解析的——保存即生效，不需要重启）。 */
export function latestGuardrailConfigRecord(store: EngineStore): GuardrailConfigRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM guardrail_configs ORDER BY version DESC LIMIT 1')
    .get() as Record<string, unknown> | undefined
  return row === undefined ? undefined : guardrailConfigFromRow(row)
}

export function listGuardrailConfigRecords(store: EngineStore): GuardrailConfigRecord[] {
  const rows = store.db.prepare('SELECT * FROM guardrail_configs ORDER BY version').all() as Array<Record<string, unknown>>
  return rows.map(guardrailConfigFromRow)
}

/** 追加一版配置（版本号由领域层取 max+1；本层不生成版本）。 */
export function insertGuardrailConfigRecord(store: EngineStore, record: GuardrailConfigRecord): void {
  store.db
    .prepare('INSERT INTO guardrail_configs (version, content, note, created_at) VALUES (?, ?, ?, ?)')
    .run(record.version, encodeJson(record.content), record.note, record.createdAt)
}


/** 一次断路（自动 token 熔断 / 全局预算 / 运行时上报的速率窗与工具连败）。 */
export interface CircuitEventRecord {
  id: number
  taskId: string
  runId: string | null
  kind: string
  configVersion: number | null
  evidence: unknown
  createdAt: number
}

/** 追加一条断路审计；返回自增 id。 */
export function insertCircuitEventRecord(
  store: EngineStore,
  record: Omit<CircuitEventRecord, 'id'>,
): number {
  store.db
    .prepare(
      'INSERT INTO circuit_events (task_id, run_id, kind, config_version, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(record.taskId, record.runId, record.kind, record.configVersion, encodeJson(record.evidence), record.createdAt)
  const row = store.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return Number(row.id)
}

export function listCircuitEventRecords(
  store: EngineStore,
  filter: { taskId?: string; limit?: number } = {},
): CircuitEventRecord[] {
  const limit = filter.limit ?? 1000
  const rows = (filter.taskId === undefined
    ? store.db.prepare('SELECT * FROM circuit_events ORDER BY id LIMIT ?').all(limit)
    : store.db.prepare('SELECT * FROM circuit_events WHERE task_id = ? ORDER BY id LIMIT ?').all(filter.taskId, limit)) as Array<
    Record<string, unknown>
  >
  return rows.map((row) => ({
    id: asNumber(row.id),
    taskId: String(row.task_id),
    runId: asTextOrNull(row.run_id),
    kind: String(row.kind),
    configVersion: asNumberOrNull(row.config_version),
    evidence: decodeJson(row.evidence, 'circuit_events.evidence'),
    createdAt: asNumber(row.created_at),
  }))
}


export interface DegradationLogRecord {
  id: number
  taskId: string
  runId: string | null
  fromProvider: string
  fromModel: string
  toProvider: string
  toModel: string
  reasonCode: string
  note: string | null
  createdAt: number
}

export function insertDegradationLogRecord(
  store: EngineStore,
  record: Omit<DegradationLogRecord, 'id'>,
): number {
  store.db
    .prepare(
      `INSERT INTO degradation_log
         (task_id, run_id, from_provider, from_model, to_provider, to_model, reason_code, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.taskId,
      record.runId,
      record.fromProvider,
      record.fromModel,
      record.toProvider,
      record.toModel,
      record.reasonCode,
      record.note,
      record.createdAt,
    )
  const row = store.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return Number(row.id)
}

export function listDegradationLogRecords(
  store: EngineStore,
  filter: { taskId?: string; limit?: number } = {},
): DegradationLogRecord[] {
  const limit = filter.limit ?? 1000
  const rows = (filter.taskId === undefined
    ? store.db.prepare('SELECT * FROM degradation_log ORDER BY id LIMIT ?').all(limit)
    : store.db.prepare('SELECT * FROM degradation_log WHERE task_id = ? ORDER BY id LIMIT ?').all(filter.taskId, limit)) as Array<
    Record<string, unknown>
  >
  return rows.map((row) => ({
    id: asNumber(row.id),
    taskId: String(row.task_id),
    runId: asTextOrNull(row.run_id),
    fromProvider: String(row.from_provider),
    fromModel: String(row.from_model),
    toProvider: String(row.to_provider),
    toModel: String(row.to_model),
    reasonCode: String(row.reason_code),
    note: asTextOrNull(row.note),
    createdAt: asNumber(row.created_at),
  }))
}


/** 一次 Provider 能力声明（provider 级快照，最新一条生效，A6 / D10）。 */
export interface ProviderCapabilityRecord {
  id: number
  providerId: string
  capability: unknown
  adapterContractVersion: string | null
  createdAt: number
}

export function insertProviderCapabilityRecord(
  store: EngineStore,
  record: Omit<ProviderCapabilityRecord, 'id'>,
): number {
  store.db
    .prepare('INSERT INTO provider_capabilities (provider_id, capability, adapter_contract_version, created_at) VALUES (?, ?, ?, ?)')
    .run(record.providerId, encodeJson(record.capability), record.adapterContractVersion, record.createdAt)
  const row = store.db.prepare('SELECT last_insert_rowid() AS id').get() as { id: number }
  return Number(row.id)
}

function providerCapabilityFromRow(row: Record<string, unknown>): ProviderCapabilityRecord {
  return {
    id: asNumber(row.id),
    providerId: String(row.provider_id),
    capability: decodeJson(row.capability, 'provider_capabilities.capability'),
    adapterContractVersion: asTextOrNull(row.adapter_contract_version),
    createdAt: asNumber(row.created_at),
  }
}

export function listProviderCapabilityRecords(
  store: EngineStore,
  filter: { providerId?: string; limit?: number } = {},
): ProviderCapabilityRecord[] {
  const limit = filter.limit ?? 1000
  const rows = (filter.providerId === undefined
    ? store.db.prepare('SELECT * FROM provider_capabilities ORDER BY id LIMIT ?').all(limit)
    : store.db.prepare('SELECT * FROM provider_capabilities WHERE provider_id = ? ORDER BY id LIMIT ?').all(filter.providerId, limit)) as Array<
    Record<string, unknown>
  >
  return rows.map(providerCapabilityFromRow)
}

/** 某 Provider 最新一条能力快照（「最新生效」的唯一判据）。 */
export function latestProviderCapabilityRecord(
  store: EngineStore,
  providerId: string,
): ProviderCapabilityRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM provider_capabilities WHERE provider_id = ? ORDER BY created_at DESC, id DESC LIMIT 1')
    .get(providerId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : providerCapabilityFromRow(row)
}


/**
 * 一条授权记录（schema v6；v19 追加 stepId / usesCount）。
 *
 * 字段名与 `@personal/sandbox` 的 `AuthorizationRecord` 单元类型一一对应（domain 层直接搬运，
 * 不做第二次改名）。`stepId` / `usesCount` 在**写入侧可省略**（缺省 `null` / `0`），
 * 读取侧总是填充——这样 v18 及以前的调用点（没有 step 绑定）不需要凭空编造归属。
 */
export interface AuthorizationRecordRow {
  id: string
  taskId: string | null
  runId: string | null
  tool: string
  action: string
  resource: string
  paramDigest: string
  scope: string
  grantedAt: number
  expiresAt: number
  usedAt: number | null
  revokedAt: number | null
  note: string | null
  /** v19：STEP 范围的步骤归属（RUN 用 runId；SINGLE_ACTION 两列皆可空）。 */
  stepId?: string | null
  /** v19：STEP / RUN 范围的消费计数（只做事实留痕；SINGLE_ACTION 恒为 0）。 */
  usesCount?: number
}

function authorizationFromRow(row: Record<string, unknown>): AuthorizationRecordRow {
  return {
    id: String(row.id),
    taskId: asTextOrNull(row.task_id),
    runId: asTextOrNull(row.run_id),
    tool: String(row.tool),
    action: String(row.action),
    resource: String(row.resource),
    paramDigest: String(row.param_digest),
    scope: String(row.scope),
    grantedAt: asNumber(row.granted_at),
    expiresAt: asNumber(row.expires_at),
    usedAt: asNumberOrNull(row.used_at),
    revokedAt: asNumberOrNull(row.revoked_at),
    note: asTextOrNull(row.note),
    stepId: asTextOrNull(row.step_id),
    usesCount: asNumber(row.uses_count ?? 0),
  }
}

export function insertAuthorizationRecord(store: EngineStore, record: AuthorizationRecordRow): void {
  store.db
    .prepare(
      `INSERT INTO authorization_records
       (id, task_id, run_id, tool, action, resource, param_digest, scope, granted_at, expires_at, used_at, revoked_at, note,
        step_id, uses_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.taskId,
      record.runId,
      record.tool,
      record.action,
      record.resource,
      record.paramDigest,
      record.scope,
      record.grantedAt,
      record.expiresAt,
      record.usedAt,
      record.revokedAt,
      record.note,
      record.stepId ?? null,
      record.usesCount ?? 0,
    )
}

export function getAuthorizationRecord(store: EngineStore, id: string): AuthorizationRecordRow | undefined {
  const row = store.db.prepare('SELECT * FROM authorization_records WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : authorizationFromRow(row)
}

export function listAuthorizationRecords(
  store: EngineStore,
  filter: { taskId?: string; limit?: number } = {},
): AuthorizationRecordRow[] {
  const limit = filter.limit ?? 1000
  const rows = (filter.taskId === undefined
    ? store.db.prepare('SELECT * FROM authorization_records ORDER BY granted_at, id LIMIT ?').all(limit)
    : store.db
        .prepare('SELECT * FROM authorization_records WHERE task_id = ? ORDER BY granted_at, id LIMIT ?')
        .all(filter.taskId, limit)) as Array<Record<string, unknown>>
  return rows.map(authorizationFromRow)
}

/**
 * 标记「已用一次」（一次性语义的消费落点；调用方负责先匹配再标记）。
 *
 * 条件更新（二轮修正 M5-1）：`WHERE used_at IS NULL` 防并发 / 重入**双花**——
 * 两条调用同时到达时只有一条能改到行。返回变更行数：
 * - `1` = 本次消费成功；
 * - `0` = 已经被消费过（调用方按「授权已用」处理：拒绝本次动作，不要重放）。
 * 记录根本不存在仍按错误上抛（那是调用方传错 id，不是可恢复状态）。
 */
export function markAuthorizationUsed(store: EngineStore, id: string, usedAt: number): number {
  const result = store.db
    .prepare('UPDATE authorization_records SET used_at = ? WHERE id = ? AND used_at IS NULL')
    .run(usedAt, id)
  const changes = Number(result.changes)
  if (changes > 0) return changes
  const exists = store.db.prepare('SELECT 1 AS hit FROM authorization_records WHERE id = ?').get(id)
  if (exists === undefined) throw new Error(`授权记录不存在：${id}`)
  return 0
}

/**
 * STEP / RUN 范围的消费计数（v19）：只看 COUNT，不做次数上限。
 *
 * 为什么不用 `used_at`：STEP / RUN 的语义是「同一 step / Run 内可多次消费」，
 * `used_at` 的单次门会把第二次消费挡死；归属判定在匹配器（`matchesAuthorization`）里
 * 按 `step_id` / `run_id` 做，本函数只把「用了几次」如实记下来。
 * 记录不存在仍按错误上抛（调用方传错 id 不是可恢复状态）。
 */
export function incrementAuthorizationUses(store: EngineStore, id: string): number {
  const result = store.db
    .prepare('UPDATE authorization_records SET uses_count = uses_count + 1 WHERE id = ?')
    .run(id)
  const changes = Number(result.changes)
  if (changes === 0) throw new Error(`授权记录不存在：${id}`)
  return changes
}

/** 一次授权消费的结果（按范围分流后的统一回执）。 */
export interface AuthorizationConsumption {
  /** 记录的授权范围（库里读回，不信任调用方声明）。 */
  scope: string
  /**
   * SINGLE_ACTION：`false` = 已被消费过（调用方按「授权已用」拒绝本次动作，不要重放）；
   * STEP / RUN：恒为 `true`（消费计数已 +1，次数不设上限）。
   */
  consumed: boolean
}

/**
 * 按**记录自身的 scope** 消费一次授权（v19）：
 * - `SINGLE_ACTION` → `used_at` 原子条件更新（并发只有一条能改到行，双花被挡住），
 *   成功后 `uses_count + 1`（只做事实留痕，门禁仍只认 `used_at`）；
 * - `STEP` / `RUN` → `uses_count + 1`（归属隔离在匹配器里，计数器不承担门禁）。
 *
 * 为什么放在持久化层而不是运行时：消费点分布在沙箱执行、MCP 放行、回收等多处，
 * 分流规则只能有一份；否则「某一处忘了 STEP/RUN 不走 used_at」就会把多步授权变成一次性。
 * 记录不存在抛错（与 {@link markAuthorizationUsed} 同口径）。
 */
export function consumeAuthorization(store: EngineStore, id: string, usedAt: number): AuthorizationConsumption {
  const record = getAuthorizationRecord(store, id)
  if (record === undefined) throw new Error(`授权记录不存在：${id}`)
  if (record.scope === 'SINGLE_ACTION') {
    /**
     * 6A：`used_at` 与 `uses_count` 合并成**一条原子 SQL**。
     *
     * 旧实现先 `used_at` 条件更新、再单独 `uses_count + 1`：两步之间被崩溃 / 并发打断时，
     * 记录会出现「已消费但没有计数」的脏状态。条件更新保证只有赢家能同时写两列。
     */
    const result = store.db
      .prepare('UPDATE authorization_records SET used_at = ?, uses_count = uses_count + 1 WHERE id = ? AND used_at IS NULL')
      .run(usedAt, id)
    if (Number(result.changes) > 0) return { scope: record.scope, consumed: true }
    // 没改到行：要么记录不存在（含极端并发删除），要么已被消费——如实区分，不猜。
    const exists = store.db.prepare('SELECT 1 AS hit FROM authorization_records WHERE id = ?').get(id)
    if (exists === undefined) throw new Error(`授权记录不存在：${id}`)
    return { scope: record.scope, consumed: false }
  }
  incrementAuthorizationUses(store, id)
  return { scope: record.scope, consumed: true }
}

/** 标记「已撤销」（已过期 / 已用仍可撤销式记账）。 */
export function markAuthorizationRevoked(store: EngineStore, id: string, revokedAt: number): void {
  const result = store.db.prepare('UPDATE authorization_records SET revoked_at = ? WHERE id = ?').run(revokedAt, id)
  if (Number(result.changes) === 0) throw new Error(`授权记录不存在：${id}`)
}

// ───────────────────────── 沙箱审计（schema v7；v10 追加输出三列） ─────────────────────────

/**
 * 一条执行审计（schema v7；v10 追加 stdout / stderr / truncated）。字段与 `@personal/sandbox` 的 `AuditRecord`
 * 一一对应，只补三列关联键（任务 / Run / ToolCall）与落库时刻。
 *
 * 本层只做整行读写：判决语义（verdict / decisionPath）在沙箱执行器，
 * 关联与去重由编排层负责。
 */
export interface AuditRecordRow {
  id: string
  taskId: string | null
  runId: string | null
  toolCallId: string | null
  argv: string[]
  cwd: string | null
  verdict: string
  rule: string | null
  action: string | null
  authorizationId: string | null
  startedAt: number
  durationMs: number | null
  exitCode: number | null
  decisionPath: string
  unsupportedLimits: string[] | null
  /** v10：执行输出（拒绝路径为 null；没有输出与空串可区分）。 */
  stdout: string | null
  stderr: string | null
  /** 执行器 64KB 捕获上限是否截断过输出；拒绝路径为 null。 */
  truncated: boolean | null
  rawLogPath: string | null
  createdAt: number
}

function auditFromRow(row: Record<string, unknown>): AuditRecordRow {
  return {
    id: String(row.id),
    taskId: asTextOrNull(row.task_id),
    runId: asTextOrNull(row.run_id),
    toolCallId: asTextOrNull(row.tool_call_id),
    argv: asTextArray(row.argv, 'audit_records.argv'),
    cwd: asTextOrNull(row.cwd),
    verdict: String(row.verdict),
    rule: asTextOrNull(row.rule),
    action: asTextOrNull(row.action),
    authorizationId: asTextOrNull(row.authorization_id),
    startedAt: asNumber(row.started_at),
    durationMs: asNumberOrNull(row.duration_ms),
    exitCode: asNumberOrNull(row.exit_code),
    decisionPath: String(row.decision_path),
    unsupportedLimits:
      row.unsupported_limits === null || row.unsupported_limits === undefined
        ? null
        : asTextArray(row.unsupported_limits, 'audit_records.unsupported_limits'),
    stdout: asTextOrNull(row.stdout),
    stderr: asTextOrNull(row.stderr),
    truncated: row.truncated === null || row.truncated === undefined ? null : asNumber(row.truncated) !== 0,
    rawLogPath: asTextOrNull(row.raw_log_path),
    createdAt: asNumber(row.created_at),
  }
}

export function insertAuditRecord(store: EngineStore, record: AuditRecordRow): void {
  store.db
    .prepare(
      `INSERT INTO audit_records
       (id, task_id, run_id, tool_call_id, argv, cwd, verdict, rule, action, authorization_id,
        started_at, duration_ms, exit_code, decision_path, unsupported_limits, stdout, stderr, truncated, created_at,
        raw_log_path)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.taskId,
      record.runId,
      record.toolCallId,
      JSON.stringify(record.argv),
      record.cwd,
      record.verdict,
      record.rule,
      record.action,
      record.authorizationId,
      record.startedAt,
      record.durationMs,
      record.exitCode,
      record.decisionPath,
      record.unsupportedLimits === null ? null : JSON.stringify(record.unsupportedLimits),
      record.stdout,
      record.stderr,
      record.truncated === null ? null : record.truncated ? 1 : 0,
      record.createdAt,
      record.rawLogPath,
    )
}

export function getAuditRecord(store: EngineStore, id: string): AuditRecordRow | undefined {
  const row = store.db.prepare('SELECT * FROM audit_records WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : auditFromRow(row)
}

export function listAuditRecords(
  store: EngineStore,
  filter: { taskId?: string; runId?: string; toolCallId?: string; limit?: number; order?: 'asc' | 'desc' } = {},
): AuditRecordRow[] {
  const limit = filter.limit ?? 1000
  // 方向只接受白名单两值（SQL 片段不参数化，必须在这里闭合取值域）。
  const direction = filter.order === 'desc' ? 'DESC' : 'ASC'
  const clauses: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.runId !== undefined) {
    clauses.push('run_id = ?')
    values.push(filter.runId)
  }
  if (filter.toolCallId !== undefined) {
    clauses.push('tool_call_id = ?')
    values.push(filter.toolCallId)
  }
  const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM audit_records${where} ORDER BY started_at ${direction}, id ${direction} LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(auditFromRow)
}


/**
 * 一条 `bus/command` 的回执（schema v11）。
 *
 * `commandId` 是客户端给的幂等键（主键）；`status` 目前只有 `'OK'`（已投递）；
 * `result` 是 JSON 文本——**处理结果的唯一真源**，重复命令原样返回。
 *
 * 本层只做整行读写：去重语义（内存挡并发 / 库挡重启）在 event-bus 服务层，
 * 本层不判断「是否重复」，也不改写已有行（`INSERT` 撞主键即抛，fail loud）。
 */
export interface ClientCommandRecordRow {
  commandId: string
  type: string
  status: string
  result: string
  payloadHash: string | null
  createdAt: number
}

function clientCommandFromRow(row: Record<string, unknown>): ClientCommandRecordRow {
  return {
    commandId: String(row.command_id),
    type: String(row.type),
    status: String(row.status),
    result: String(row.result),
    payloadHash: asTextOrNull(row.payload_hash),
    createdAt: asNumber(row.created_at),
  }
}

export function insertClientCommandRecord(store: EngineStore, record: ClientCommandRecordRow): void {
  store.db
    .prepare(
      `INSERT INTO client_commands (command_id, type, status, result, payload_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(record.commandId, record.type, record.status, record.result, record.payloadHash, record.createdAt)
}

export function getClientCommandRecord(store: EngineStore, commandId: string): ClientCommandRecordRow | undefined {
  const row = store.db.prepare('SELECT * FROM client_commands WHERE command_id = ?').get(commandId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : clientCommandFromRow(row)
}

/** 最近命令（按 created_at 倒序；同一时刻按 command_id 倒序保证确定性）。 */
export function listClientCommandRecords(store: EngineStore, limit = 100): ClientCommandRecordRow[] {
  const rows = store.db
    .prepare('SELECT * FROM client_commands ORDER BY created_at DESC, command_id DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>
  return rows.map(clientCommandFromRow)
}


export interface QuestionOptionRow {
  option_id: string
  label: string
  description?: string
}

export interface QuestionRecordRow {
  questionId: string
  taskId: string
  runId: string | null
  prompt: string
  context: string
  whyNow: string
  decisionImpact: string
  verificationAttempted: string[] | null
  fallbackIfUnanswered: string | null
  kind: string
  options: QuestionOptionRow[]
  recommendedOptionIds: string[] | null
  recommendationReason: string | null
  allowCustom: boolean
  blocking: boolean
  risk: string
  status: string
  resolutionSource: string | null
  resolvedOptionIds: string[] | null
  customAnswer: string | null
  answerRef: string | null
  expiresAt: number | null
  timeoutAction: string
  createdAt: number
  resolvedAt: number | null
  resolvedBy: string | null
}

/** `options` 列：缺失/坏形状 fail loud（库内 JSON 不可信），元素逐字段读成契约形状。 */
function questionOptionsFromColumn(value: unknown): QuestionOptionRow[] {
  const decoded = decodeJson(value, 'user_questions.options')
  if (decoded === null) return []
  if (!Array.isArray(decoded)) throw new Error('库内 JSON 列 user_questions.options 应该是数组')
  return decoded.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error('库内 JSON 列 user_questions.options 的元素应该是对象')
    }
    const option = item as Record<string, unknown>
    return {
      option_id: String(option.option_id),
      label: String(option.label),
      ...(option.description === undefined || option.description === null
        ? {}
        : { description: String(option.description) }),
    }
  })
}

function asTextArrayOrNull(value: unknown, what: string): string[] | null {
  if (value === null || value === undefined) return null
  return asTextArray(value, what)
}

function questionFromRow(row: Record<string, unknown>): QuestionRecordRow {
  return {
    questionId: String(row.question_id),
    taskId: String(row.task_id),
    runId: asTextOrNull(row.run_id),
    prompt: String(row.prompt),
    context: String(row.context),
    whyNow: String(row.why_now),
    decisionImpact: String(row.decision_impact),
    verificationAttempted: asTextArrayOrNull(row.verification_attempted, 'user_questions.verification_attempted'),
    fallbackIfUnanswered: asTextOrNull(row.fallback_if_unanswered),
    kind: String(row.kind),
    options: questionOptionsFromColumn(row.options),
    recommendedOptionIds: asTextArrayOrNull(row.recommended_option_ids, 'user_questions.recommended_option_ids'),
    recommendationReason: asTextOrNull(row.recommendation_reason),
    allowCustom: asFlag(row.allow_custom),
    blocking: asFlag(row.blocking),
    risk: String(row.risk),
    status: String(row.status),
    resolutionSource: asTextOrNull(row.resolution_source),
    resolvedOptionIds: asTextArrayOrNull(row.resolved_option_ids, 'user_questions.resolved_option_ids'),
    customAnswer: asTextOrNull(row.custom_answer),
    answerRef: asTextOrNull(row.answer_ref),
    expiresAt: asNumberOrNull(row.expires_at),
    timeoutAction: String(row.timeout_action),
    createdAt: asNumber(row.created_at),
    resolvedAt: asNumberOrNull(row.resolved_at),
    resolvedBy: asTextOrNull(row.resolved_by),
  }
}

export function insertQuestionRecord(store: EngineStore, record: QuestionRecordRow): void {
  store.db
    .prepare(
      `INSERT INTO user_questions
       (question_id, task_id, run_id, prompt, context, why_now, decision_impact, verification_attempted,
        fallback_if_unanswered, kind, options, recommended_option_ids, recommendation_reason, allow_custom,
        blocking, risk, status, resolution_source, resolved_option_ids, custom_answer, answer_ref, expires_at,
        timeout_action, created_at, resolved_at, resolved_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.questionId,
      record.taskId,
      record.runId,
      record.prompt,
      record.context,
      record.whyNow,
      record.decisionImpact,
      record.verificationAttempted === null ? null : encodeJson(record.verificationAttempted),
      record.fallbackIfUnanswered,
      record.kind,
      encodeJson(record.options),
      record.recommendedOptionIds === null ? null : encodeJson(record.recommendedOptionIds),
      record.recommendationReason,
      record.allowCustom ? 1 : 0,
      record.blocking ? 1 : 0,
      record.risk,
      record.status,
      record.resolutionSource,
      record.resolvedOptionIds === null ? null : encodeJson(record.resolvedOptionIds),
      record.customAnswer,
      record.answerRef,
      record.expiresAt,
      record.timeoutAction,
      record.createdAt,
      record.resolvedAt,
      record.resolvedBy,
    )
}

export function getQuestionRecord(store: EngineStore, questionId: string): QuestionRecordRow | undefined {
  const row = store.db.prepare('SELECT * FROM user_questions WHERE question_id = ?').get(questionId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : questionFromRow(row)
}

export function listQuestionRecords(
  store: EngineStore,
  filter: { taskId?: string; status?: string; limit?: number } = {},
): QuestionRecordRow[] {
  const limit = filter.limit ?? 1000
  const clauses: string[] = []
  const values: string[] = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.status !== undefined) {
    clauses.push('status = ?')
    values.push(filter.status)
  }
  const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM user_questions${where} ORDER BY created_at, question_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(questionFromRow)
}

/** 一次解决要落库的字段（`status` 之外的解决事实；未给的保持原样不动）。 */
export interface QuestionResolutionPatch {
  status: string
  resolutionSource: string | null
  resolvedOptionIds: string[] | null
  customAnswer: string | null
  answerRef: string | null
  resolvedAt: number
  resolvedBy: string | null
}

/**
 * 标记「已解决」——**单次解决的条件更新**（照 `markAuthorizationUsed` 的防双花先例）。
 *
 * `WHERE question_id = ? AND status = 'OPEN'`：两条调用同时到达时只有一条能改到行，
 * 「双终端回答同一问题」「超时解决与迟到回答竞态」都靠这一句天然成立，不靠调用方自觉。
 * 返回变更行数：
 * - `1` = 本次解决成功；
 * - `0` = 已经被解决过（调用方读回原记录，按幂等路径返回）；
 * - 记录根本不存在仍按错误上抛（那是调用方传错 id，不是可恢复状态）。
 */
export function resolveQuestionRecord(
  store: EngineStore,
  questionId: string,
  patch: QuestionResolutionPatch,
): number {
  const result = store.db
    .prepare(
      `UPDATE user_questions
       SET status = ?, resolution_source = ?, resolved_option_ids = ?, custom_answer = ?, answer_ref = ?,
           resolved_at = ?, resolved_by = ?
       WHERE question_id = ? AND status = 'OPEN'`,
    )
    .run(
      patch.status,
      patch.resolutionSource,
      patch.resolvedOptionIds === null ? null : encodeJson(patch.resolvedOptionIds),
      patch.customAnswer,
      patch.answerRef,
      patch.resolvedAt,
      patch.resolvedBy,
      questionId,
    )
  const changes = Number(result.changes)
  if (changes > 0) return changes
  const exists = store.db.prepare('SELECT 1 AS hit FROM user_questions WHERE question_id = ?').get(questionId)
  if (exists === undefined) throw new Error(`问题记录不存在：${questionId}`)
  return 0
}


/**
 * 一版场景模板（`config` 是完整 `ScenarioConfig` 补丁 JSON；`version` 单调递增）。
 *
 * 存储层不解释配置语义（命名空间 / 枚举归 `@personal/task-domain` 的 scenario.ts）：
 * 这里只保证「写进去什么、读出来什么」，JSON 坏了 fail loud。
 */
export interface ScenarioPresetRecord {
  scenarioId: string
  version: number
  name: string
  state: string
  builtin: boolean
  config: unknown
  createdBy: string
  createdAt: number
  updatedAt: number
}

function scenarioPresetFromRow(row: Record<string, unknown>): ScenarioPresetRecord {
  return {
    scenarioId: String(row.scenario_id),
    version: asNumber(row.version),
    name: String(row.name),
    state: String(row.state),
    builtin: asFlag(row.builtin),
    config: decodeJson(row.config, 'scenario_presets.config'),
    createdBy: String(row.created_by),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getScenarioPresetRecord(store: EngineStore, scenarioId: string): ScenarioPresetRecord | undefined {
  const row = store.db.prepare('SELECT * FROM scenario_presets WHERE scenario_id = ?').get(scenarioId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : scenarioPresetFromRow(row)
}

/** 场景列表：内置在前、其余按 updated_at 升序（「最近改的」排后面，读起来稳定可预期）。 */
export function listScenarioPresetRecords(store: EngineStore): ScenarioPresetRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM scenario_presets ORDER BY builtin DESC, updated_at, scenario_id')
    .all() as Array<Record<string, unknown>>
  return rows.map(scenarioPresetFromRow)
}

export function insertScenarioPresetRecord(store: EngineStore, record: ScenarioPresetRecord): void {
  store.db
    .prepare(
      `INSERT INTO scenario_presets
        (scenario_id, version, name, state, builtin, config, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.scenarioId,
      record.version,
      record.name,
      record.state,
      record.builtin ? 1 : 0,
      encodeJson(record.config),
      record.createdBy,
      record.createdAt,
      record.updatedAt,
    )
}

/** 整行覆盖写（版本递增与事件由领域层负责；本层不生成版本）。 */
export function saveScenarioPresetRecord(store: EngineStore, record: ScenarioPresetRecord): void {
  store.db
    .prepare(
      `UPDATE scenario_presets
       SET version = ?, name = ?, state = ?, builtin = ?, config = ?, created_by = ?, created_at = ?, updated_at = ?
       WHERE scenario_id = ?`,
    )
    .run(
      record.version,
      record.name,
      record.state,
      record.builtin ? 1 : 0,
      encodeJson(record.config),
      record.createdBy,
      record.createdAt,
      record.updatedAt,
      record.scenarioId,
    )
}


/**
 * 一个工作区实例（`overrides` 是 `ScenarioConfig` 补丁 JSON；`workspaceVersion` 版本化）。
 * `memoryScopeId` 库层 UNIQUE：两个工作区共用一个记忆作用域 = 隔离失效，必须在库层挡住。
 * `workdir` 只存字符串（目录惰性创建；沙箱边界归执行层）。
 */
export interface WorkspaceRecord {
  workspaceId: string
  scenarioId: string
  workspaceVersion: number
  state: string
  overrides: unknown
  memoryScopeId: string
  workdir: string
  createdAt: number
}

function workspaceFromRow(row: Record<string, unknown>): WorkspaceRecord {
  return {
    workspaceId: String(row.workspace_id),
    scenarioId: String(row.scenario_id),
    workspaceVersion: asNumber(row.workspace_version),
    state: String(row.state),
    overrides: decodeJson(row.overrides, 'workspaces.overrides'),
    memoryScopeId: String(row.memory_scope_id),
    workdir: String(row.workdir),
    createdAt: asNumber(row.created_at),
  }
}

export function getWorkspaceRecord(store: EngineStore, workspaceId: string): WorkspaceRecord | undefined {
  const row = store.db.prepare('SELECT * FROM workspaces WHERE workspace_id = ?').get(workspaceId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : workspaceFromRow(row)
}

/** 某场景下的全部工作区（一个场景可以有多条工作区：`scenario.create` 只建 1:1 的首条）。 */
export function listWorkspaceRecords(
  store: EngineStore,
  filter: { scenarioId?: string } = {},
): WorkspaceRecord[] {
  const rows = (filter.scenarioId === undefined
    ? store.db.prepare('SELECT * FROM workspaces ORDER BY created_at, workspace_id').all()
    : store.db
        .prepare('SELECT * FROM workspaces WHERE scenario_id = ? ORDER BY created_at, workspace_id')
        .all(filter.scenarioId)) as Array<Record<string, unknown>>
  return rows.map(workspaceFromRow)
}

export function insertWorkspaceRecord(store: EngineStore, record: WorkspaceRecord): void {
  store.db
    .prepare(
      `INSERT INTO workspaces
        (workspace_id, scenario_id, workspace_version, state, overrides, memory_scope_id, workdir, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.workspaceId,
      record.scenarioId,
      record.workspaceVersion,
      record.state,
      encodeJson(record.overrides),
      record.memoryScopeId,
      record.workdir,
      record.createdAt,
    )
}

/** 整行覆盖写（版本递增与事件由领域层负责）。 */
export function saveWorkspaceRecord(store: EngineStore, record: WorkspaceRecord): void {
  store.db
    .prepare(
      `UPDATE workspaces
       SET scenario_id = ?, workspace_version = ?, state = ?, overrides = ?, memory_scope_id = ?, workdir = ?, created_at = ?
       WHERE workspace_id = ?`,
    )
    .run(
      record.scenarioId,
      record.workspaceVersion,
      record.state,
      encodeJson(record.overrides),
      record.memoryScopeId,
      record.workdir,
      record.createdAt,
      record.workspaceId,
    )
}

/**
 * 删除一条工作区登记（**仅用于刚创建失败的补偿回滚**，不是对外删除入口）。
 *
 * 云端托管工作区在 `bindSessionWorkspace` 失败时调用，避免留下「目录已建、会话没绑」的
 * 半截记录。调用方必须保证该工作区是本次刚创建、且尚无任务 / 脚本引用。
 */
export function deleteWorkspaceRecord(store: EngineStore, workspaceId: string): void {
  store.db.prepare('DELETE FROM workspaces WHERE workspace_id = ?').run(workspaceId)
}


export interface PolicySnapshotRecord {
  policySnapshotId: string
  taskId: string
  workspaceId: string
  scenarioId: string
  scenarioVersion: number
  workspaceVersion: number
  taskContractVersion: number
  resolvedConfig: unknown
  configHash: string
  createdAt: number
}

function policySnapshotFromRow(row: Record<string, unknown>): PolicySnapshotRecord {
  return {
    policySnapshotId: String(row.policy_snapshot_id),
    taskId: String(row.task_id),
    workspaceId: String(row.workspace_id),
    scenarioId: String(row.scenario_id),
    scenarioVersion: asNumber(row.scenario_version),
    workspaceVersion: asNumber(row.workspace_version),
    taskContractVersion: asNumber(row.task_contract_version),
    resolvedConfig: decodeJson(row.resolved_config, 'policy_snapshots.resolved_config'),
    configHash: String(row.config_hash),
    createdAt: asNumber(row.created_at),
  }
}

export function getPolicySnapshotRecord(store: EngineStore, policySnapshotId: string): PolicySnapshotRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM policy_snapshots WHERE policy_snapshot_id = ?')
    .get(policySnapshotId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : policySnapshotFromRow(row)
}

/** 某任务的快照历史（按 created_at 升序；`limit` 给复盘用，默认 100）。 */
export function listPolicySnapshotRecords(
  store: EngineStore,
  filter: { taskId?: string; workspaceId?: string; limit?: number } = {},
): PolicySnapshotRecord[] {
  const limit = filter.limit ?? 100
  const clauses: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.workspaceId !== undefined) {
    clauses.push('workspace_id = ?')
    values.push(filter.workspaceId)
  }
  const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM policy_snapshots ${where} ORDER BY created_at, policy_snapshot_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(policySnapshotFromRow)
}

export function insertPolicySnapshotRecord(store: EngineStore, record: PolicySnapshotRecord): void {
  store.db
    .prepare(
      `INSERT INTO policy_snapshots
        (policy_snapshot_id, task_id, workspace_id, scenario_id, scenario_version, workspace_version,
         task_contract_version, resolved_config, config_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.policySnapshotId,
      record.taskId,
      record.workspaceId,
      record.scenarioId,
      record.scenarioVersion,
      record.workspaceVersion,
      record.taskContractVersion,
      encodeJson(record.resolvedConfig),
      record.configHash,
      record.createdAt,
    )
}


export interface MemoryAssetRecord {
  assetId: string
  assetKind: string
  version: number
  state: string
  scope: string
  content: unknown
  sourceRefs: string[]
  supersedes: string | null
  memoryScopeId: string | null
  enforcementIds: string[]
  idempotencyKey: string
  approvedBy: string | null
  approvedAt: number | null
  createdBy: string
  createdAt: number
  updatedAt: number
}

/** JSON 字符串数组列：库内数据不可信，形状不对就抛（不静默降级成空数组）。 */
function asStringArray(value: unknown, what: string): string[] {
  const decoded = decodeJson(value, what)
  if (!Array.isArray(decoded) || decoded.some((item) => typeof item !== 'string')) {
    throw new Error(`${what} 不是字符串数组（库内 JSON 不可信）`)
  }
  return decoded as string[]
}

function memoryAssetFromRow(row: Record<string, unknown>): MemoryAssetRecord {
  return {
    assetId: String(row.asset_id),
    assetKind: String(row.asset_kind),
    version: asNumber(row.version),
    state: String(row.state),
    scope: String(row.scope),
    content: decodeJson(row.content, 'memory_assets.content'),
    sourceRefs: asStringArray(row.source_refs, 'memory_assets.source_refs'),
    supersedes: asTextOrNull(row.supersedes),
    memoryScopeId: asTextOrNull(row.memory_scope_id),
    enforcementIds: asStringArray(row.enforcement_ids, 'memory_assets.enforcement_ids'),
    idempotencyKey: String(row.idempotency_key),
    approvedBy: asTextOrNull(row.approved_by),
    approvedAt: asNumberOrNull(row.approved_at),
    createdBy: String(row.created_by),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getMemoryAssetRecord(store: EngineStore, assetId: string): MemoryAssetRecord | undefined {
  const row = store.db.prepare('SELECT * FROM memory_assets WHERE asset_id = ?').get(assetId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : memoryAssetFromRow(row)
}

/** 幂等键查找（`memory.propose` 重复提议早返回的唯一入口）。 */
export function getMemoryAssetRecordByIdempotencyKey(
  store: EngineStore,
  idempotencyKey: string,
): MemoryAssetRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM memory_assets WHERE idempotency_key = ?')
    .get(idempotencyKey) as Record<string, unknown> | undefined
  return row === undefined ? undefined : memoryAssetFromRow(row)
}

/** 资产清单（按创建时间升序）；`state` / `scope` / `assetKind` 都是可选的等值过滤。 */
export function listMemoryAssetRecords(
  store: EngineStore,
  filter: { state?: string; scope?: string; assetKind?: string; limit?: number } = {},
): MemoryAssetRecord[] {
  const limit = filter.limit ?? 1_000
  const clauses: string[] = []
  const values: string[] = []
  if (filter.state !== undefined) {
    clauses.push('state = ?')
    values.push(filter.state)
  }
  if (filter.scope !== undefined) {
    clauses.push('scope = ?')
    values.push(filter.scope)
  }
  if (filter.assetKind !== undefined) {
    clauses.push('asset_kind = ?')
    values.push(filter.assetKind)
  }
  const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM memory_assets ${where} ORDER BY created_at, asset_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(memoryAssetFromRow)
}

export function insertMemoryAssetRecord(store: EngineStore, record: MemoryAssetRecord): void {
  store.db
    .prepare(
      `INSERT INTO memory_assets
        (asset_id, asset_kind, version, state, scope, content, source_refs, supersedes, memory_scope_id,
         enforcement_ids, idempotency_key, approved_by, approved_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.assetId,
      record.assetKind,
      record.version,
      record.state,
      record.scope,
      encodeJson(record.content),
      encodeJson(record.sourceRefs),
      record.supersedes,
      record.memoryScopeId,
      encodeJson(record.enforcementIds),
      record.idempotencyKey,
      record.approvedBy,
      record.approvedAt,
      record.createdBy,
      record.createdAt,
      record.updatedAt,
    )
}

/** 整行覆盖写（状态迁移 / 版本递增 / 批准字段由领域层负责）。 */
export function saveMemoryAssetRecord(store: EngineStore, record: MemoryAssetRecord): void {
  store.db
    .prepare(
      `UPDATE memory_assets
       SET asset_kind = ?, version = ?, state = ?, scope = ?, content = ?, source_refs = ?, supersedes = ?,
           memory_scope_id = ?, enforcement_ids = ?, idempotency_key = ?, approved_by = ?, approved_at = ?,
           created_by = ?, created_at = ?, updated_at = ?
       WHERE asset_id = ?`,
    )
    .run(
      record.assetKind,
      record.version,
      record.state,
      record.scope,
      encodeJson(record.content),
      encodeJson(record.sourceRefs),
      record.supersedes,
      record.memoryScopeId,
      encodeJson(record.enforcementIds),
      record.idempotencyKey,
      record.approvedBy,
      record.approvedAt,
      record.createdBy,
      record.createdAt,
      record.updatedAt,
      record.assetId,
    )
}


/**
 * 一条不可变版本历史（资产在当前版本「当时是什么」）。
 *
 * 与 `memory_assets` 的分工：资产行是**当前指针**（可受控更新），版本行只 INSERT。
 * `enforcement_json` 保存当时完整的执行绑定（含每条绑定的生效版本），
 * `suspect_evidence_refs` / `recovery_review_refs` 分别记录反例证据与恢复前的再验证证据。
 */
export interface MemoryAssetVersionRecord {
  versionId: string
  assetId: string
  version: number
  state: string
  scope: string
  content: unknown
  sourceRefs: string[]
  enforcement: unknown[]
  suspectEvidenceRefs: string[]
  recoveryReviewRefs: string[]
  reason: string | null
  approvedBy: string | null
  approvedAt: number | null
  createdAt: number
}

function memoryAssetVersionFromRow(row: Record<string, unknown>): MemoryAssetVersionRecord {
  const enforcement = decodeJson(row.enforcement_json, 'memory_asset_versions.enforcement_json')
  if (!Array.isArray(enforcement)) {
    throw new Error('memory_asset_versions.enforcement_json 不是数组（库内 JSON 不可信）')
  }
  return {
    versionId: String(row.version_id),
    assetId: String(row.asset_id),
    version: asNumber(row.version),
    state: String(row.state),
    scope: String(row.scope),
    content: decodeJson(row.content, 'memory_asset_versions.content'),
    sourceRefs: asStringArray(row.source_refs, 'memory_asset_versions.source_refs'),
    enforcement,
    suspectEvidenceRefs: asStringArray(row.suspect_evidence_refs, 'memory_asset_versions.suspect_evidence_refs'),
    recoveryReviewRefs: asStringArray(row.recovery_review_refs, 'memory_asset_versions.recovery_review_refs'),
    reason: asTextOrNull(row.reason),
    approvedBy: asTextOrNull(row.approved_by),
    approvedAt: asNumberOrNull(row.approved_at),
    createdAt: asNumber(row.created_at),
  }
}

export function getMemoryAssetVersionRecord(
  store: EngineStore,
  assetId: string,
  version: number,
): MemoryAssetVersionRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM memory_asset_versions WHERE asset_id = ? AND version = ?')
    .get(assetId, version) as Record<string, unknown> | undefined
  return row === undefined ? undefined : memoryAssetVersionFromRow(row)
}

/** 资产版本历史（按 version 升序；回滚与详情读面共用）。 */
export function listMemoryAssetVersionRecords(
  store: EngineStore,
  assetId: string,
  limit = 1_000,
): MemoryAssetVersionRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM memory_asset_versions WHERE asset_id = ? ORDER BY version LIMIT ?')
    .all(assetId, limit) as Array<Record<string, unknown>>
  return rows.map(memoryAssetVersionFromRow)
}

export function insertMemoryAssetVersionRecord(store: EngineStore, record: MemoryAssetVersionRecord): void {
  store.db
    .prepare(
      `INSERT INTO memory_asset_versions
        (version_id, asset_id, version, state, scope, content, source_refs, enforcement_json,
         suspect_evidence_refs, recovery_review_refs, reason, approved_by, approved_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.versionId,
      record.assetId,
      record.version,
      record.state,
      record.scope,
      encodeJson(record.content),
      encodeJson(record.sourceRefs),
      encodeJson(record.enforcement),
      encodeJson(record.suspectEvidenceRefs),
      encodeJson(record.recoveryReviewRefs),
      record.reason,
      record.approvedBy,
      record.approvedAt,
      record.createdAt,
    )
}


/** 一次日 / 周 / 月整理运行；同一周期重跑追加 version，不覆盖原报告。 */
export interface MemoryMaintenanceRunRecord {
  runId: string
  kind: string
  scheduledFor: number
  report: unknown
  gcActions: unknown[]
  status: string
  version: number
  triggerId: string | null
  createdAt: number
}

function memoryMaintenanceRunFromRow(row: Record<string, unknown>): MemoryMaintenanceRunRecord {
  const gcActions = decodeJson(row.gc_actions_json, 'memory_maintenance_runs.gc_actions_json')
  if (!Array.isArray(gcActions)) {
    throw new Error('memory_maintenance_runs.gc_actions_json 不是数组（库内 JSON 不可信）')
  }
  return {
    runId: String(row.run_id),
    kind: String(row.kind),
    scheduledFor: asNumber(row.scheduled_for),
    report: decodeJson(row.report_json, 'memory_maintenance_runs.report_json'),
    gcActions,
    status: String(row.status),
    version: asNumber(row.version),
    triggerId: asTextOrNull(row.trigger_id),
    createdAt: asNumber(row.created_at),
  }
}

export function getMemoryMaintenanceRunRecord(
  store: EngineStore,
  runId: string,
): MemoryMaintenanceRunRecord | undefined {
  const row = store.db.prepare('SELECT * FROM memory_maintenance_runs WHERE run_id = ?').get(runId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : memoryMaintenanceRunFromRow(row)
}

/** 整理运行历史（可按 kind 过滤；按周期与版本升序）。 */
export function listMemoryMaintenanceRunRecords(
  store: EngineStore,
  filter: { kind?: string; limit?: number } = {},
): MemoryMaintenanceRunRecord[] {
  const limit = filter.limit ?? 200
  const rows = (filter.kind === undefined
    ? store.db.prepare('SELECT * FROM memory_maintenance_runs ORDER BY scheduled_for, version LIMIT ?').all(limit)
    : store.db
        .prepare('SELECT * FROM memory_maintenance_runs WHERE kind = ? ORDER BY scheduled_for, version LIMIT ?')
        .all(filter.kind, limit)) as Array<Record<string, unknown>>
  return rows.map(memoryMaintenanceRunFromRow)
}

export function insertMemoryMaintenanceRunRecord(store: EngineStore, record: MemoryMaintenanceRunRecord): void {
  store.db
    .prepare(
      `INSERT INTO memory_maintenance_runs
        (run_id, kind, scheduled_for, report_json, gc_actions_json, status, version, trigger_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.runId,
      record.kind,
      record.scheduledFor,
      encodeJson(record.report),
      encodeJson(record.gcActions),
      record.status,
      record.version,
      record.triggerId,
      record.createdAt,
    )
}


/** 一次 enforcement 评估结果；FAIL / REPAIR / PASS 各是一条历史行。 */
export interface RuleEnforcementResultRecord {
  resultId: string
  enforcementId: string
  assetId: string
  ruleSnapshotId: string
  taskId: string
  runId: string | null
  stepId: string | null
  evaluationSeq: number
  outcome: string
  failureAction: string | null
  evidence: unknown
  createdAt: number
}

function ruleEnforcementResultFromRow(row: Record<string, unknown>): RuleEnforcementResultRecord {
  return {
    resultId: String(row.result_id),
    enforcementId: String(row.enforcement_id),
    assetId: String(row.asset_id),
    ruleSnapshotId: String(row.rule_snapshot_id),
    taskId: String(row.task_id),
    runId: asTextOrNull(row.run_id),
    stepId: asTextOrNull(row.step_id),
    evaluationSeq: asNumber(row.evaluation_seq),
    outcome: String(row.outcome),
    failureAction: asTextOrNull(row.failure_action),
    evidence: decodeJson(row.evidence_json, 'rule_enforcement_results.evidence_json'),
    createdAt: asNumber(row.created_at),
  }
}

/** 某任务 / 某快照 / 某条 enforcement 的评估历史（按创建顺序；最新判定取最后一条）。 */
export function listRuleEnforcementResultRecords(
  store: EngineStore,
  filter: { taskId?: string; enforcementId?: string; ruleSnapshotId?: string; stepId?: string; limit?: number } = {},
): RuleEnforcementResultRecord[] {
  const clauses: string[] = []
  const values: Array<string> = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.enforcementId !== undefined) {
    clauses.push('enforcement_id = ?')
    values.push(filter.enforcementId)
  }
  if (filter.ruleSnapshotId !== undefined) {
    clauses.push('rule_snapshot_id = ?')
    values.push(filter.ruleSnapshotId)
  }
  if (filter.stepId !== undefined) {
    clauses.push('step_id = ?')
    values.push(filter.stepId)
  }
  const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM rule_enforcement_results ${where} ORDER BY created_at, rowid LIMIT ?`)
    .all(...values, filter.limit ?? 10_000) as Array<Record<string, unknown>>
  return rows.map(ruleEnforcementResultFromRow)
}

export function insertRuleEnforcementResultRecord(
  store: EngineStore,
  record: RuleEnforcementResultRecord,
): void {
  store.db
    .prepare(
      `INSERT INTO rule_enforcement_results
        (result_id, enforcement_id, asset_id, rule_snapshot_id, task_id, run_id, step_id,
         evaluation_seq, outcome, failure_action, evidence_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.resultId,
      record.enforcementId,
      record.assetId,
      record.ruleSnapshotId,
      record.taskId,
      record.runId,
      record.stepId,
      record.evaluationSeq,
      record.outcome,
      record.failureAction,
      encodeJson(record.evidence),
      record.createdAt,
    )
}


export interface RuleEnforcementRecord {
  enforcementId: string
  assetId: string
  version: number
  kind: string
  validatorRef: string | null
  workflowStepId: string | null
  onFailure: string
  createdAt: number
}

function ruleEnforcementFromRow(row: Record<string, unknown>): RuleEnforcementRecord {
  return {
    enforcementId: String(row.enforcement_id),
    assetId: String(row.asset_id),
    version: asNumber(row.version),
    kind: String(row.kind),
    validatorRef: asTextOrNull(row.validator_ref),
    workflowStepId: asTextOrNull(row.workflow_step_id),
    onFailure: String(row.on_failure),
    createdAt: asNumber(row.created_at),
  }
}

export function getRuleEnforcementRecord(
  store: EngineStore,
  enforcementId: string,
): RuleEnforcementRecord | undefined {
  const row = store.db.prepare('SELECT * FROM rule_enforcements WHERE enforcement_id = ?').get(enforcementId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : ruleEnforcementFromRow(row)
}

/** 某资产的执行绑定（`version` 给定时只取该版本；按创建顺序）。 */
export function listRuleEnforcementRecords(
  store: EngineStore,
  filter: { assetId: string; version?: number },
): RuleEnforcementRecord[] {
  const rows = (filter.version === undefined
    ? store.db
        .prepare('SELECT * FROM rule_enforcements WHERE asset_id = ? ORDER BY created_at, rowid')
        .all(filter.assetId)
    : store.db
        .prepare('SELECT * FROM rule_enforcements WHERE asset_id = ? AND version = ? ORDER BY created_at, rowid')
        .all(filter.assetId, filter.version)) as Array<Record<string, unknown>>
  return rows.map(ruleEnforcementFromRow)
}

export function insertRuleEnforcementRecord(store: EngineStore, record: RuleEnforcementRecord): void {
  store.db
    .prepare(
      `INSERT INTO rule_enforcements
        (enforcement_id, asset_id, version, kind, validator_ref, workflow_step_id, on_failure, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.enforcementId,
      record.assetId,
      record.version,
      record.kind,
      record.validatorRef,
      record.workflowStepId,
      record.onFailure,
      record.createdAt,
    )
}


export interface CorrectionCaseRecord {
  correctionId: string
  taskId: string | null
  runId: string | null
  stepId: string | null
  turnId: string | null
  toolCallIds: string[]
  context: unknown
  beforeRef: string | null
  userInstructionRef: string
  afterRef: string | null
  diffRef: string | null
  verificationRefs: string[]
  createdAt: number
}

function correctionCaseFromRow(row: Record<string, unknown>): CorrectionCaseRecord {
  return {
    correctionId: String(row.correction_id),
    taskId: asTextOrNull(row.task_id),
    runId: asTextOrNull(row.run_id),
    stepId: asTextOrNull(row.step_id),
    turnId: asTextOrNull(row.turn_id),
    toolCallIds: asStringArray(row.tool_call_ids, 'correction_cases.tool_call_ids'),
    context: decodeJson(row.context, 'correction_cases.context'),
    beforeRef: asTextOrNull(row.before_ref),
    userInstructionRef: String(row.user_instruction_ref),
    afterRef: asTextOrNull(row.after_ref),
    diffRef: asTextOrNull(row.diff_ref),
    verificationRefs: asStringArray(row.verification_refs, 'correction_cases.verification_refs'),
    createdAt: asNumber(row.created_at),
  }
}

export function getCorrectionCaseRecord(
  store: EngineStore,
  correctionId: string,
): CorrectionCaseRecord | undefined {
  const row = store.db.prepare('SELECT * FROM correction_cases WHERE correction_id = ?').get(correctionId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : correctionCaseFromRow(row)
}

export function listCorrectionCaseRecords(
  store: EngineStore,
  filter: { taskId?: string; limit?: number } = {},
): CorrectionCaseRecord[] {
  const limit = filter.limit ?? 200
  const rows = (filter.taskId === undefined
    ? store.db.prepare('SELECT * FROM correction_cases ORDER BY created_at, correction_id LIMIT ?').all(limit)
    : store.db
        .prepare('SELECT * FROM correction_cases WHERE task_id = ? ORDER BY created_at, correction_id LIMIT ?')
        .all(filter.taskId, limit)) as Array<Record<string, unknown>>
  return rows.map(correctionCaseFromRow)
}

export function insertCorrectionCaseRecord(store: EngineStore, record: CorrectionCaseRecord): void {
  store.db
    .prepare(
      `INSERT INTO correction_cases
        (correction_id, task_id, run_id, step_id, turn_id, tool_call_ids, context, before_ref,
         user_instruction_ref, after_ref, diff_ref, verification_refs, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.correctionId,
      record.taskId,
      record.runId,
      record.stepId,
      record.turnId,
      encodeJson(record.toolCallIds),
      encodeJson(record.context),
      record.beforeRef,
      record.userInstructionRef,
      record.afterRef,
      record.diffRef,
      encodeJson(record.verificationRefs),
      record.createdAt,
    )
}


export interface ApplicableRuleSetItemRecord {
  assetId: string
  version: number
  enforcementIds: string[]
  injectionPoint: string
  reason: string
  assetKind?: string
  state?: string
  scope?: string
  trigger?: string | null
  exceptions?: string[]
  evidenceRefs?: string[]
  enforcement?: unknown[]
}

export interface ApplicableRuleSetRecord {
  applicableRuleSetId: string
  taskId: string
  runId: string | null
  stepId: string | null
  ruleSnapshotId: string
  items: ApplicableRuleSetItemRecord[]
  caseRefs: Array<{ correctionId: string; reason: string }> | null
  createdAt: number
}

function applicableRuleItemFromRow(value: unknown, what: string): ApplicableRuleSetItemRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} 不是对象（库内 JSON 不可信）`)
  }
  const record = value as Record<string, unknown>
  const optionalArray = (raw: unknown): string[] | undefined =>
    Array.isArray(raw) ? raw.map((item) => String(item)) : undefined
  return {
    assetId: String(record.asset_id ?? record.assetId),
    version: asNumber(record.version),
    enforcementIds: Array.isArray(record.enforcement_ids ?? record.enforcementIds)
      ? ((record.enforcement_ids ?? record.enforcementIds) as unknown[]).map((item) => String(item))
      : [],
    injectionPoint: String(record.injection_point ?? record.injectionPoint),
    reason: String(record.reason),
    ...(typeof (record.asset_kind ?? record.assetKind) === 'string'
      ? { assetKind: String(record.asset_kind ?? record.assetKind) }
      : {}),
    ...(typeof record.state === 'string' ? { state: record.state } : {}),
    ...(typeof record.scope === 'string' ? { scope: record.scope } : {}),
    ...(record.trigger === null || typeof record.trigger === 'string' ? { trigger: record.trigger as string | null } : {}),
    ...(optionalArray(record.exceptions) === undefined ? {} : { exceptions: optionalArray(record.exceptions) }),
    ...(optionalArray(record.evidence_refs ?? record.evidenceRefs) === undefined
      ? {}
      : { evidenceRefs: optionalArray(record.evidence_refs ?? record.evidenceRefs) }),
    ...(Array.isArray(record.enforcement) ? { enforcement: record.enforcement } : {}),
  }
}

function applicableRuleSetFromRow(row: Record<string, unknown>): ApplicableRuleSetRecord {
  const items = decodeJson(row.items, 'applicable_rule_sets.items')
  if (!Array.isArray(items)) throw new Error('applicable_rule_sets.items 不是数组（库内 JSON 不可信）')
  const caseRefs = decodeJson(row.case_refs, 'applicable_rule_sets.case_refs')
  return {
    applicableRuleSetId: String(row.applicable_rule_set_id),
    taskId: String(row.task_id),
    runId: asTextOrNull(row.run_id),
    stepId: asTextOrNull(row.step_id),
    ruleSnapshotId: String(row.rule_snapshot_id),
    items: items.map((item) => applicableRuleItemFromRow(item, 'applicable_rule_sets.items[]')),
    caseRefs: Array.isArray(caseRefs)
      ? caseRefs.map((item) => ({
          correctionId: String((item as Record<string, unknown>).correction_id ?? (item as Record<string, unknown>).correctionId),
          reason: String((item as Record<string, unknown>).reason),
        }))
      : null,
    createdAt: asNumber(row.created_at),
  }
}

export function getApplicableRuleSetRecord(
  store: EngineStore,
  applicableRuleSetId: string,
): ApplicableRuleSetRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM applicable_rule_sets WHERE applicable_rule_set_id = ?')
    .get(applicableRuleSetId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : applicableRuleSetFromRow(row)
}

export function listApplicableRuleSetRecords(
  store: EngineStore,
  filter: { taskId?: string; limit?: number } = {},
): ApplicableRuleSetRecord[] {
  const limit = filter.limit ?? 200
  const rows = (filter.taskId === undefined
    ? store.db
        .prepare('SELECT * FROM applicable_rule_sets ORDER BY created_at, applicable_rule_set_id LIMIT ?')
        .all(limit)
    : store.db
        .prepare('SELECT * FROM applicable_rule_sets WHERE task_id = ? ORDER BY created_at, applicable_rule_set_id LIMIT ?')
        .all(filter.taskId, limit)) as Array<Record<string, unknown>>
  return rows.map(applicableRuleSetFromRow)
}

export function insertApplicableRuleSetRecord(store: EngineStore, record: ApplicableRuleSetRecord): void {
  store.db
    .prepare(
      `INSERT INTO applicable_rule_sets
        (applicable_rule_set_id, task_id, run_id, step_id, rule_snapshot_id, items, case_refs, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.applicableRuleSetId,
      record.taskId,
      record.runId,
      record.stepId,
      record.ruleSnapshotId,
      encodeJson(
        record.items.map((item) => ({
          asset_id: item.assetId,
          version: item.version,
          enforcement_ids: item.enforcementIds,
          injection_point: item.injectionPoint,
          reason: item.reason,
          ...(item.assetKind === undefined ? {} : { asset_kind: item.assetKind }),
          ...(item.state === undefined ? {} : { state: item.state }),
          ...(item.scope === undefined ? {} : { scope: item.scope }),
          ...(item.trigger === undefined ? {} : { trigger: item.trigger }),
          ...(item.exceptions === undefined ? {} : { exceptions: item.exceptions }),
          ...(item.evidenceRefs === undefined ? {} : { evidence_refs: item.evidenceRefs }),
          ...(item.enforcement === undefined ? {} : { enforcement: item.enforcement }),
        })),
      ),
      record.caseRefs === null
        ? null
        : encodeJson(record.caseRefs.map((ref) => ({ correction_id: ref.correctionId, reason: ref.reason }))),
      record.createdAt,
    )
}


export interface AgentDecisionRecordRow {
  decisionId: string
  kind: string
  payload: Record<string, unknown>
  planVersion: number | null
  stepId: string | null
  turnId: string | null
  taskId: string | null
  sessionId: string | null
  createdAt: number
  outcome: string
  outcomeRef: string | null
}

function agentDecisionFromRow(row: Record<string, unknown>): AgentDecisionRecordRow {
  const payload = decodeJson(row.payload, 'agent_decisions.payload')
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('库内 JSON 列 agent_decisions.payload 应该是对象')
  }
  return {
    decisionId: String(row.decision_id),
    kind: String(row.kind),
    payload: payload as Record<string, unknown>,
    planVersion: asNumberOrNull(row.plan_version),
    stepId: asTextOrNull(row.step_id),
    turnId: asTextOrNull(row.turn_id),
    taskId: asTextOrNull(row.task_id),
    sessionId: asTextOrNull(row.session_id),
    createdAt: asNumber(row.created_at),
    outcome: String(row.outcome),
    outcomeRef: asTextOrNull(row.outcome_ref),
  }
}

export function insertAgentDecisionRecord(store: EngineStore, record: AgentDecisionRecordRow): void {
  store.db
    .prepare(
      `INSERT INTO agent_decisions
        (decision_id, kind, payload, plan_version, step_id, turn_id, task_id, session_id, created_at, outcome, outcome_ref)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.decisionId,
      record.kind,
      encodeJson(record.payload),
      record.planVersion,
      record.stepId,
      record.turnId,
      record.taskId,
      record.sessionId,
      record.createdAt,
      record.outcome,
      record.outcomeRef,
    )
}

/** 回填结局；返回是否真的改到一行（0 行 = 决策不存在 / 已同值，调用方决定是否留痕）。 */
export function updateAgentDecisionOutcome(
  store: EngineStore,
  decisionId: string,
  outcome: string,
  outcomeRef: string | null,
): boolean {
  const result = store.db
    .prepare('UPDATE agent_decisions SET outcome = ?, outcome_ref = ? WHERE decision_id = ?')
    .run(outcome, outcomeRef, decisionId)
  return Number(result.changes) > 0
}

export function getAgentDecisionRecord(store: EngineStore, decisionId: string): AgentDecisionRecordRow | undefined {
  const row = store.db.prepare('SELECT * FROM agent_decisions WHERE decision_id = ?').get(decisionId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : agentDecisionFromRow(row)
}

export function listTaskEventSessionCandidates(
  store: EngineStore,
  taskId: string,
  recordType: string,
): string[] {
  const rows = store.db
    .prepare(
      `SELECT session_id, MIN(time) AS first_time
         FROM session_events
        WHERE type = ?
          AND json_extract(CASE WHEN json_valid(record) THEN record ELSE '{}' END, '$.data.payload.task_id') = ?
        GROUP BY session_id
        ORDER BY first_time ASC, session_id ASC`,
    )
    .all(recordType, taskId) as Array<{ session_id: string; first_time: number }>
  return rows.map((row) => String(row.session_id))
}

export function listAgentDecisionRecords(
  store: EngineStore,
  filter: {
    taskId?: string
    sessionId?: string
    kind?: string
    outcome?: string
    limit?: number
    order?: 'asc' | 'desc'
  } = {},
): AgentDecisionRecordRow[] {
  const limit = filter.limit ?? 1000
  const clauses: string[] = []
  const values: string[] = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.sessionId !== undefined) {
    clauses.push('session_id = ?')
    values.push(filter.sessionId)
  }
  if (filter.kind !== undefined) {
    clauses.push('kind = ?')
    values.push(filter.kind)
  }
  if (filter.outcome !== undefined) {
    clauses.push('outcome = ?')
    values.push(filter.outcome)
  }
  const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
  const direction = filter.order === 'desc' ? 'DESC' : 'ASC'
  // Decision IDs are random. For equal timestamps use insertion order in this
  // table, before LIMIT, in both directions. Never use rowid as a public ID.
  const rows = store.db
    .prepare(`SELECT * FROM agent_decisions${where} ORDER BY created_at ${direction}, rowid ${direction} LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(agentDecisionFromRow)
}

/**
 * `working_state_snapshots` 的整行投影。
 *
 * 快照只用于「恢复效率 + 建议失效留痕」；来源记录仍是事实依据，快照不得被当第二事实源。
 */
export interface WorkingStateSnapshotRecordRow {
  snapshotId: string
  taskId: string | null
  runId: string | null
  turnId: string | null
  stateVersion: number
  factual: Record<string, unknown>
  beliefs: Record<string, unknown>
  suggestions: unknown[]
  staleSuggestionIds: string[]
  createdAt: number
}

function workingStateSnapshotFromRow(row: Record<string, unknown>): WorkingStateSnapshotRecordRow {
  const factual = decodeJson(row.factual, 'working_state_snapshots.factual')
  const beliefs = decodeJson(row.beliefs, 'working_state_snapshots.beliefs')
  const suggestions = decodeJson(row.suggestions, 'working_state_snapshots.suggestions')
  if (factual === null || typeof factual !== 'object' || Array.isArray(factual)) {
    throw new Error('库内 JSON 列 working_state_snapshots.factual 应该是对象')
  }
  if (beliefs === null || typeof beliefs !== 'object' || Array.isArray(beliefs)) {
    throw new Error('库内 JSON 列 working_state_snapshots.beliefs 应该是对象')
  }
  return {
    snapshotId: String(row.snapshot_id),
    taskId: asTextOrNull(row.task_id),
    runId: asTextOrNull(row.run_id),
    turnId: asTextOrNull(row.turn_id),
    stateVersion: asNumber(row.state_version),
    factual: factual as Record<string, unknown>,
    beliefs: beliefs as Record<string, unknown>,
    suggestions: Array.isArray(suggestions) ? suggestions : [],
    staleSuggestionIds: asTextArray(row.stale_suggestion_ids, 'working_state_snapshots.stale_suggestion_ids'),
    createdAt: asNumber(row.created_at),
  }
}

export function insertWorkingStateSnapshotRecord(store: EngineStore, record: WorkingStateSnapshotRecordRow): void {
  store.db
    .prepare(
      `INSERT INTO working_state_snapshots
        (snapshot_id, task_id, run_id, turn_id, state_version, factual, beliefs, suggestions, stale_suggestion_ids, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.snapshotId,
      record.taskId,
      record.runId,
      record.turnId,
      record.stateVersion,
      encodeJson(record.factual),
      encodeJson(record.beliefs),
      encodeJson(record.suggestions),
      encodeJson(record.staleSuggestionIds),
      record.createdAt,
    )
}

export function listWorkingStateSnapshotRecords(
  store: EngineStore,
  filter: { taskId?: string; turnId?: string; limit?: number } = {},
): WorkingStateSnapshotRecordRow[] {
  const limit = filter.limit ?? 200
  const clauses: string[] = []
  const values: string[] = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.turnId !== undefined) {
    clauses.push('turn_id = ?')
    values.push(filter.turnId)
  }
  const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM working_state_snapshots${where} ORDER BY created_at, snapshot_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(workingStateSnapshotFromRow)
}

/**
 * 会话级设置（`session_settings`）：本包只写 `autonomy_policy`。
 * 值是 JSON 文本（读侧解析），读不到返回 undefined（调用方取默认）。
 */
export function setSessionSettingRecord(
  store: EngineStore,
  input: { sessionId: string; key: string; value: unknown; now?: number },
): void {
  const now = input.now ?? Date.now()
  store.db
    .prepare(
      `INSERT INTO session_settings (session_id, key, value, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (session_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(input.sessionId, input.key, encodeJson(input.value), now)
}

export function getSessionSettingRecord(
  store: EngineStore,
  sessionId: string,
  key: string,
): { value: unknown; updatedAt: number } | undefined {
  const row = store.db
    .prepare('SELECT value, updated_at FROM session_settings WHERE session_id = ? AND key = ?')
    .get(sessionId, key) as { value: string; updated_at: number } | undefined
  if (row === undefined) return undefined
  return { value: decodeJson(row.value, `session_settings.${key}`), updatedAt: asNumber(row.updated_at) }
}

/** 删除单条会话设置记录（用于创建失败/ID 不一致时的权威回滚清理）。 */
export function deleteSessionSettingRecord(
  store: EngineStore,
  sessionId: string,
  key: string,
): void {
  store.db
    .prepare('DELETE FROM session_settings WHERE session_id = ? AND key = ?')
    .run(sessionId, key)
}


/**
 * 一次定时触发的执行历史（冻结契约 §2.2 / §3）。
 *
 * **它不是第二去重台账**：`schedule.woken` 仍是「到期已受理」唯一裁决；occurrence 记录
 * 「这次触发被受理后发生了什么」——状态、实际占用 Session、专用 Step、尝试次数与自身版本。
 * 同一 occurrence 的恢复 / 授权后续跑 / 降级复用同一行（`version` 乐观锁），
 * 新周期一定换新 key 与新 Step。
 */
export interface ScheduleOccurrenceRecord {
  /** 正式触发 = `scheduleWakeKeyOf`；试运行 = 独立 MANUAL_TEST 键。 */
  occurrenceKey: string
  taskId: string
  /** 本次执行专用隐式 Step；SKIP / ASK 可为空。 */
  occurrenceStepId: string | null
  /** `SCHEDULED` / `MANUAL_TEST`。 */
  triggerKind: string
  /** 受理时的规则快照：ONCE / POLL / CRON。 */
  scheduleKind: string | null
  /** 正式到期的 UTC epoch ms（试运行可为空）。 */
  scheduledFor: number | null
  /** cron 本地日历时间（DST 审计用）。 */
  scheduledLocal: string | null
  scheduleTimeZone: string | null
  /** 有界、无秘密的规则快照（解析后的 JSON）。 */
  rule: unknown | null
  /** 受理时的默认路由（历史事实，不是永久认领）。 */
  routeSessionId: string | null
  /** 实际占用执行时的 Session；未执行 / SKIP / ASK / 无路由失败均为空。 */
  executedSessionId: string | null
  status: string
  attemptCount: number
  version: number
  lastError: string | null
  requestedAt: number
  createdAt: number
  updatedAt: number
  finishedAt: number | null
  claimId?: string | null
}

const SCHEDULE_OCCURRENCE_COLUMNS = [
  'occurrence_key',
  'task_id',
  'occurrence_step_id',
  'trigger_kind',
  'schedule_kind',
  'scheduled_for',
  'scheduled_local',
  'schedule_time_zone',
  'rule_json',
  'route_session_id',
  'executed_session_id',
  'status',
  'attempt_count',
  'version',
  'last_error',
  'requested_at',
  'created_at',
  'updated_at',
  'finished_at',
  'claim_id',
] as const

function scheduleOccurrenceValues(record: ScheduleOccurrenceRecord): Array<string | number | null> {
  return [
    record.occurrenceKey,
    record.taskId,
    record.occurrenceStepId,
    record.triggerKind,
    record.scheduleKind,
    record.scheduledFor,
    record.scheduledLocal,
    record.scheduleTimeZone,
    record.rule === null ? null : encodeJson(record.rule),
    record.routeSessionId,
    record.executedSessionId,
    record.status,
    record.attemptCount,
    record.version,
    record.lastError,
    record.requestedAt,
    record.createdAt,
    record.updatedAt,
    record.finishedAt,
    record.claimId ?? null,
  ]
}

function scheduleOccurrenceFromRow(row: Record<string, unknown>): ScheduleOccurrenceRecord {
  return {
    occurrenceKey: String(row.occurrence_key),
    taskId: String(row.task_id),
    occurrenceStepId: asTextOrNull(row.occurrence_step_id),
    triggerKind: String(row.trigger_kind),
    scheduleKind: asTextOrNull(row.schedule_kind),
    scheduledFor: asNumberOrNull(row.scheduled_for),
    scheduledLocal: asTextOrNull(row.scheduled_local),
    scheduleTimeZone: asTextOrNull(row.schedule_time_zone),
    rule: decodeJson(row.rule_json, 'schedule_occurrences.rule_json'),
    routeSessionId: asTextOrNull(row.route_session_id),
    executedSessionId: asTextOrNull(row.executed_session_id),
    status: String(row.status),
    attemptCount: asNumber(row.attempt_count),
    version: asNumber(row.version),
    lastError: asTextOrNull(row.last_error),
    requestedAt: asNumber(row.requested_at),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
    finishedAt: asNumberOrNull(row.finished_at),
    claimId: asTextOrNull(row.claim_id),
  }
}

export function getScheduleOccurrenceRecord(
  store: EngineStore,
  occurrenceKey: string,
): ScheduleOccurrenceRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM schedule_occurrences WHERE occurrence_key = ?')
    .get(occurrenceKey) as Record<string, unknown> | undefined
  return row === undefined ? undefined : scheduleOccurrenceFromRow(row)
}

/** 历史页按游标将空日期排在前面。执行扫描沿用先处理有到期日记录的次序。 */
export function listScheduleOccurrenceRecords(
  store: EngineStore,
  filter: { taskId?: string; status?: string; limit?: number } = {},
  order: 'execution' | 'history' = 'execution',
): ScheduleOccurrenceRecord[] {
  const limit = filter.limit ?? 200
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.status !== undefined) {
    where.push('status = ?')
    values.push(filter.status)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  // 先按选定的次序取数再限量，否则位于窗口边界的试运行会在分页前被裁掉。
  const sort = order === 'history'
    ? 'scheduled_for ASC NULLS FIRST, occurrence_key'
    : 'scheduled_for IS NULL, scheduled_for, occurrence_key'
  const rows = store.db
    .prepare(`SELECT * FROM schedule_occurrences ${clause} ORDER BY ${sort} LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(scheduleOccurrenceFromRow)
}

export function insertScheduleOccurrenceRecord(store: EngineStore, record: ScheduleOccurrenceRecord): void {
  const placeholders = SCHEDULE_OCCURRENCE_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(
      `INSERT INTO schedule_occurrences (${SCHEDULE_OCCURRENCE_COLUMNS.join(', ')}) VALUES (${placeholders})`,
    )
    .run(...scheduleOccurrenceValues(record))
}

/**
 * 整行覆盖写。领域层必须先做状态白名单与 `version` 乐观锁校验（本层只写形状）；
 * 终态不被后续普通 Run 回写也由领域层负责。
 */
export function saveScheduleOccurrenceRecord(store: EngineStore, record: ScheduleOccurrenceRecord): void {
  const assignments = SCHEDULE_OCCURRENCE_COLUMNS.filter((column) => column !== 'occurrence_key')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = scheduleOccurrenceValues(record).slice(1)
  store.db
    .prepare(`UPDATE schedule_occurrences SET ${assignments} WHERE occurrence_key = ?`)
    .run(...values, record.occurrenceKey)
}


/**
 * 一条通知的持久事实（冻结契约 §2.4 / §6）。
 *
 * 读模型五态（GENERATED / DELIVERED / PENDING / READ / FAILED）不是单一状态列：
 * - `deliveryState` 只记生成与投递（GENERATED → DELIVERED / FAILED）；
 * - `readAt` 非空 = READ；
 * - PENDING 由**来源记录是否仍未解决**在服务层派生（已读 HIGH 仍可能是 PENDING）。
 *
 * `notificationId` 由 {@link notificationIdOf} 从来源元组派生，不含 recipient；
 * 同一来源事实重复处理返回同一行，库层主键即幂等门。
 */
export interface NotificationRecord {
  notificationId: string
  notificationKind: string
  sourceKind: string
  sourceId: string
  recipientSessionId: string | null
  taskId: string | null
  occurrenceKey: string | null
  /** NORMAL / HIGH（由代码从来源风险与授权事实派生，不由前端传）。 */
  severity: string
  /** GENERATED / DELIVERED / FAILED。 */
  deliveryState: string
  /** 本包仅 IN_APP。 */
  channel: string
  targetKind: string
  targetId: string
  summary: string
  attemptCount: number
  lastError: string | null
  version: number
  createdAt: number
  deliveredAt: number | null
  readAt: number | null
  updatedAt: number
}

const NOTIFICATION_COLUMNS = [
  'notification_id',
  'notification_kind',
  'source_kind',
  'source_id',
  'recipient_session_id',
  'task_id',
  'occurrence_key',
  'severity',
  'delivery_state',
  'channel',
  'target_kind',
  'target_id',
  'summary',
  'attempt_count',
  'last_error',
  'version',
  'created_at',
  'delivered_at',
  'read_at',
  'updated_at',
] as const

function notificationValues(record: NotificationRecord): Array<string | number | null> {
  return [
    record.notificationId,
    record.notificationKind,
    record.sourceKind,
    record.sourceId,
    record.recipientSessionId,
    record.taskId,
    record.occurrenceKey,
    record.severity,
    record.deliveryState,
    record.channel,
    record.targetKind,
    record.targetId,
    record.summary,
    record.attemptCount,
    record.lastError,
    record.version,
    record.createdAt,
    record.deliveredAt,
    record.readAt,
    record.updatedAt,
  ]
}

function notificationFromRow(row: Record<string, unknown>): NotificationRecord {
  return {
    notificationId: String(row.notification_id),
    notificationKind: String(row.notification_kind),
    sourceKind: String(row.source_kind),
    sourceId: String(row.source_id),
    recipientSessionId: asTextOrNull(row.recipient_session_id),
    taskId: asTextOrNull(row.task_id),
    occurrenceKey: asTextOrNull(row.occurrence_key),
    severity: String(row.severity),
    deliveryState: String(row.delivery_state),
    channel: String(row.channel),
    targetKind: String(row.target_kind),
    targetId: String(row.target_id),
    summary: String(row.summary),
    attemptCount: asNumber(row.attempt_count),
    lastError: asTextOrNull(row.last_error),
    version: asNumber(row.version),
    createdAt: asNumber(row.created_at),
    deliveredAt: asNumberOrNull(row.delivered_at),
    readAt: asNumberOrNull(row.read_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getNotificationRecord(store: EngineStore, notificationId: string): NotificationRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM notifications WHERE notification_id = ?')
    .get(notificationId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : notificationFromRow(row)
}

/**
 * 通知列表（读面）：可按 recipient 上下文过滤（NULL = 全局），按生成时间倒序。
 * `unreadOnly` 只算 `read_at IS NULL AND delivery_state='DELIVERED'`（契约 §2.4 未读口径）。
 */
export function listNotificationRecords(
  store: EngineStore,
  filter: {
    recipientSessionId?: string | null
    deliveryState?: string
    unreadOnly?: boolean
    limit?: number
  } = {},
): NotificationRecord[] {
  const limit = filter.limit ?? 200
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.recipientSessionId !== undefined) {
    if (filter.recipientSessionId === null) {
      where.push('recipient_session_id IS NULL')
    } else {
      where.push('recipient_session_id = ?')
      values.push(filter.recipientSessionId)
    }
  }
  if (filter.deliveryState !== undefined) {
    where.push('delivery_state = ?')
    values.push(filter.deliveryState)
  }
  if (filter.unreadOnly === true) {
    where.push("read_at IS NULL AND delivery_state = 'DELIVERED'")
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM notifications ${clause} ORDER BY created_at DESC, notification_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(notificationFromRow)
}

export function insertNotificationRecord(store: EngineStore, record: NotificationRecord): void {
  const placeholders = NOTIFICATION_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO notifications (${NOTIFICATION_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...notificationValues(record))
}

/**
 * outbox 幂等插入：主键已存在时**静默保留先写者**，返回是否真的插入。
 *
 * 通知 ID 由来源元组派生（不含 recipient / 时间 / 摘要），所以「同一来源事实重复处理」
 * 在库层就是一次主键冲突——不抛错、不覆盖先写入的 recipient 上下文。
 */
export function insertNotificationRecordIfAbsent(store: EngineStore, record: NotificationRecord): boolean {
  const placeholders = NOTIFICATION_COLUMNS.map(() => '?').join(', ')
  const result = store.db
    .prepare(
      `INSERT INTO notifications (${NOTIFICATION_COLUMNS.join(', ')}) VALUES (${placeholders})
       ON CONFLICT (notification_id) DO NOTHING`,
    )
    .run(...notificationValues(record))
  return Number(result.changes) > 0
}

/**
 * 通知读面的 SQL 过滤（领域语义的分页 / 展示态过滤仍在事件总线服务层）。
 * `after` 是**倒序**游标：下一页是更旧的一行。
 */
export interface NotificationQueryFilter {
  recipientSessionId?: string | null
  includeGlobal?: boolean
  notificationKind?: string
  sourceKind?: string
  sourceId?: string
  taskId?: string
  occurrenceKey?: string
  severity?: string
  deliveryState?: string
  /** 管理过滤关闭时排除 GENERATED（可读面默认不可见）。 */
  excludeGenerated?: boolean
  after?: { createdAt: number; notificationId: string }
  limit?: number
}

function notificationWhere(filter: NotificationQueryFilter): { clause: string; values: Array<string | number> } {
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.recipientSessionId !== undefined) {
    if (filter.recipientSessionId === null) {
      where.push('recipient_session_id IS NULL')
    } else if (filter.includeGlobal === true) {
      where.push('(recipient_session_id = ? OR recipient_session_id IS NULL)')
      values.push(filter.recipientSessionId)
    } else {
      where.push('recipient_session_id = ?')
      values.push(filter.recipientSessionId)
    }
  }
  if (filter.notificationKind !== undefined) {
    where.push('notification_kind = ?')
    values.push(filter.notificationKind)
  }
  if (filter.sourceKind !== undefined) {
    where.push('source_kind = ?')
    values.push(filter.sourceKind)
  }
  if (filter.sourceId !== undefined) {
    where.push('source_id = ?')
    values.push(filter.sourceId)
  }
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.occurrenceKey !== undefined) {
    where.push('occurrence_key = ?')
    values.push(filter.occurrenceKey)
  }
  if (filter.severity !== undefined) {
    where.push('severity = ?')
    values.push(filter.severity)
  }
  if (filter.deliveryState !== undefined) {
    where.push('delivery_state = ?')
    values.push(filter.deliveryState)
  } else if (filter.excludeGenerated === true) {
    where.push("delivery_state <> 'GENERATED'")
  }
  if (filter.after !== undefined) {
    where.push('(created_at < ? OR (created_at = ? AND notification_id < ?))')
    values.push(filter.after.createdAt, filter.after.createdAt, filter.after.notificationId)
  }
  return { clause: where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`, values }
}

/** 通知列表的稳定倒序读（`created_at DESC, notification_id DESC`）。 */
export function queryNotificationRecords(
  store: EngineStore,
  filter: NotificationQueryFilter = {},
): NotificationRecord[] {
  const limit = Math.max(1, Math.trunc(filter.limit ?? 200))
  const { clause, values } = notificationWhere(filter)
  const rows = store.db
    .prepare(
      `SELECT * FROM notifications ${clause}
       ORDER BY created_at DESC, notification_id DESC LIMIT ?`,
    )
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(notificationFromRow)
}

/** 同过滤范围的计数（不含分页游标；用于读面徽标）。 */
export function countNotificationRecords(
  store: EngineStore,
  filter: Omit<NotificationQueryFilter, 'after' | 'limit'> = {},
): number {
  const { clause, values } = notificationWhere(filter)
  const row = store.db.prepare(`SELECT COUNT(*) AS n FROM notifications ${clause}`).get(...values) as { n: number }
  return Number(row.n)
}

/**
 * 投影器扫描（按 lane 分层）：只返回**本轮可投递**的 GENERATED 行。
 *
 * P1 修复（T03 返工）：超出小时预算的普通通知会**永久**留在 GENERATED（契约 §6.5），
 * 若扫描只按 `(created_at, notification_id)` 全量返回，累计超过单次 drain 上限后会把
 * 后续新 HIGH / 新 NORMAL 永久挡在队列后面。这里用**已存在的 digest 事实**做确定性排除：
 * 某 NORMAL 行只有在「同 recipient 上下文、同小时的 digest 已存在」且其 rowid 插入序
 * rank ≥ 预算时，才是被合并行；它们仍保留 GENERATED 可查询，但不再进入投影候选集。
 *
 * 排除判定与 `rankNotificationInHour` 同源（rowid 插入序）；返回行仍按
 * `(created_at, notification_id)` 稳定升序，`after` 是续扫位置。
 * 注意：这避免的是「处理 / 返回 / 计数」层面的全量重扫；SQL 仍需按 delivery_state
 * 索引评估 GENERATED 行来做 digest 排除判断（未新增索引 / schema，P2 残余）。
 */
export type NotificationProjectionLane = 'HIGH' | 'DIGEST' | 'NORMAL'

export interface NotificationProjectionScanInput {
  lane: NotificationProjectionLane
  /** 普通通知小时预算；只影响 NORMAL lane 的排除判定。 */
  budgetPerHour: number
  after?: { createdAt: number; notificationId: string }
  limit?: number
}

export function listProjectableNotificationRecords(
  store: EngineStore,
  filter: NotificationProjectionScanInput,
): NotificationRecord[] {
  const limit = Math.max(1, Math.trunc(filter.limit ?? 200))
  const where = ["n.delivery_state = 'GENERATED'"]
  const values: Array<string | number> = []
  let withClause = ''
  if (filter.lane === 'HIGH') {
    // HIGH 不参与预算，独立成 lane，永远排在 digest / NORMAL 之前。
    where.push("n.severity = 'HIGH'")
  } else if (filter.lane === 'DIGEST') {
    // 小时摘要本身是普通行，但必须尽快可见；独立成 lane 避免与 HIGH 混排。
    where.push("n.notification_kind = 'NOTIFICATION_DIGEST'")
  } else {
    where.push("n.severity = 'NORMAL' AND n.notification_kind <> 'NOTIFICATION_DIGEST'")
    // 被合并行 = 同上下文同小时已有 digest，且该行之前已有至少 budget 条普通通知。
    // digest 集合先物化一次，避免每个候选行都全表找 digest；rank 用「第 budget 条
    // 是否早于本行」的 EXISTS 代替 COUNT，单行成本从 O(小时条数) 降到 O(budget)。
    withClause = `WITH digest_hours AS MATERIALIZED (
      SELECT recipient_session_id, source_id FROM notifications
      WHERE notification_kind = 'NOTIFICATION_DIGEST'
    )`
    where.push(`NOT (
      EXISTS (
        SELECT 1 FROM digest_hours d
        WHERE d.recipient_session_id IS n.recipient_session_id
          AND d.source_id = 'digest:' || COALESCE(n.recipient_session_id, 'GLOBAL') || ':' ||
            CAST((CAST(n.created_at / 3600000 AS INTEGER) * 3600000) AS TEXT)
      )
      AND EXISTS (
        SELECT 1 FROM notifications p
        WHERE p.recipient_session_id IS n.recipient_session_id
          AND p.severity = 'NORMAL'
          AND p.notification_kind <> 'NOTIFICATION_DIGEST'
          AND p.created_at >= (CAST(n.created_at / 3600000 AS INTEGER) * 3600000)
          AND p.created_at < ((CAST(n.created_at / 3600000 AS INTEGER) + 1) * 3600000)
          AND p.rowid < n.rowid
        ORDER BY p.rowid
        LIMIT 1 OFFSET ?
      )
    )`)
    values.push(Math.max(0, Math.trunc(filter.budgetPerHour) - 1))
  }
  if (filter.after !== undefined) {
    where.push('(n.created_at > ? OR (n.created_at = ? AND n.notification_id > ?))')
    values.push(filter.after.createdAt, filter.after.createdAt, filter.after.notificationId)
  }
  const rows = store.db
    .prepare(
      `${withClause}
       SELECT n.* FROM notifications n WHERE ${where.join(' AND ')}
       ORDER BY n.created_at ASC, n.notification_id ASC LIMIT ?`,
    )
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(notificationFromRow)
}

/**
 * 某 recipient 上下文在小时窗口内、**插入顺序**位于给定通知之前的同风险通知条数（0 基 rank）。
 *
 * 为什么按 `rowid` 而不是 `(created_at, notification_id)`：同一毫秒内生成的通知时间戳相同，
 * 而 notification_id 是来源元组的 sha256（随机序），按 id 排序会把「第 21 条」变成
 * 随机命中。即时提示预算是「先到先得」，SQLite 隐含 `rowid` 是本表可用的插入序号；
 * 本表没有删除路径，rowid 不会因复用而乱序。前提：不对本库做会重排无 INTEGER
 * PRIMARY KEY 表 rowid 的 `VACUUM`；备份走 `VACUUM INTO` 不重排原库。若未来引入
 * 在线 VACUUM，应改为持久插入序号列（需要 schema 变更，另行批准）。
 *
 * `excludeNotificationKind` 用于把小时摘要自身排除在预算之外（摘要不是「普通通知」）。
 * 只有 NORMAL 参与预算，HIGH 永不计数（`severity` 由调用方传）。
 */
export function rankNotificationInHour(
  store: EngineStore,
  input: {
    notificationId: string
    recipientSessionId: string | null
    severity: string
    hourStart: number
    hourEnd: number
    excludeNotificationKind?: string
  },
): number {
  const where = [
    'recipient_session_id IS ?',
    'severity = ?',
    'created_at >= ?',
    'created_at < ?',
    'rowid < (SELECT rowid FROM notifications WHERE notification_id = ?)',
  ]
  const values: Array<string | number | null> = [
    input.recipientSessionId,
    input.severity,
    input.hourStart,
    input.hourEnd,
    input.notificationId,
  ]
  if (input.excludeNotificationKind !== undefined) {
    where.push('notification_kind <> ?')
    values.push(input.excludeNotificationKind)
  }
  const row = store.db
    .prepare(`SELECT COUNT(*) AS n FROM notifications WHERE ${where.join(' AND ')}`)
    .get(...values) as { n: number }
  return Number(row.n)
}

/** 受控更新（投递 / 已读 / 重试计数）；乐观锁与「READ 不解决来源」由服务层负责。 */
export function saveNotificationRecord(store: EngineStore, record: NotificationRecord): void {
  const assignments = NOTIFICATION_COLUMNS.filter((column) => column !== 'notification_id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = notificationValues(record).slice(1)
  store.db.prepare(`UPDATE notifications SET ${assignments} WHERE notification_id = ?`).run(...values, record.notificationId)
}


/**
 * 一次执行占用的权威事实（冻结契约 §2.1）。
 *
 * **不要**把它读成 Task 生命周期：`tasks.status` 仍是任务状态；claim 只回答「这次由谁执行」。
 * `version` 是 claim 自身乐观锁；`owner_instance_id` 是引擎进程实例（孤儿恢复依据），
 * `current_run_id` 可空（历史 Run 从 `runs.claim_id` 查询）。时间列全部是 epoch ms。
 */
export interface TaskClaimRecord {
  claimId: string
  taskId: string
  sessionId: string
  /** `SESSION`（普通轮隐式）/ `MANUAL`（跨 Session 显式）/ `SCHEDULED`（定时自动）。 */
  claimKind: string
  /** `ACTIVE / RECONCILE_REQUIRED / RELEASED / EXPIRED`。 */
  status: string
  ownerInstanceId: string
  currentRunId: string | null
  acquiredAt: number
  heartbeatAt: number
  /** TTL 只用于判疑点，不自动安全释放；可空（不设 TTL 的 claim）。 */
  expiresAt: number | null
  releasedAt: number | null
  releaseReason: string | null
  reconciledAt: number | null
  reconcileEvidence: unknown | null
  version: number
  createdAt: number
  updatedAt: number
}

const TASK_CLAIM_COLUMNS = [
  'claim_id',
  'task_id',
  'session_id',
  'claim_kind',
  'status',
  'owner_instance_id',
  'current_run_id',
  'acquired_at',
  'heartbeat_at',
  'expires_at',
  'released_at',
  'release_reason',
  'reconciled_at',
  'reconcile_evidence_json',
  'version',
  'created_at',
  'updated_at',
] as const

function taskClaimValues(record: TaskClaimRecord): Array<string | number | null> {
  return [
    record.claimId,
    record.taskId,
    record.sessionId,
    record.claimKind,
    record.status,
    record.ownerInstanceId,
    record.currentRunId,
    record.acquiredAt,
    record.heartbeatAt,
    record.expiresAt,
    record.releasedAt,
    record.releaseReason,
    record.reconciledAt,
    record.reconcileEvidence === null ? null : encodeJson(record.reconcileEvidence),
    record.version,
    record.createdAt,
    record.updatedAt,
  ]
}

function taskClaimFromRow(row: Record<string, unknown>): TaskClaimRecord {
  return {
    claimId: String(row.claim_id),
    taskId: String(row.task_id),
    sessionId: String(row.session_id),
    claimKind: String(row.claim_kind),
    status: String(row.status),
    ownerInstanceId: String(row.owner_instance_id),
    currentRunId: asTextOrNull(row.current_run_id),
    acquiredAt: asNumber(row.acquired_at),
    heartbeatAt: asNumber(row.heartbeat_at),
    expiresAt: asNumberOrNull(row.expires_at),
    releasedAt: asNumberOrNull(row.released_at),
    releaseReason: asTextOrNull(row.release_reason),
    reconciledAt: asNumberOrNull(row.reconciled_at),
    reconcileEvidence: decodeJson(row.reconcile_evidence_json, 'task_claims.reconcile_evidence_json'),
    version: asNumber(row.version),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

export function getTaskClaimRecord(store: EngineStore, claimId: string): TaskClaimRecord | undefined {
  const row = store.db.prepare('SELECT * FROM task_claims WHERE claim_id = ?').get(claimId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : taskClaimFromRow(row)
}

/** 占用槽（ACTIVE / RECONCILE_REQUIRED）；同一任务至多一条，靠部分唯一索引兜底。 */
export function findOccupyingTaskClaimRecord(store: EngineStore, taskId: string): TaskClaimRecord | undefined {
  const row = store.db
    .prepare("SELECT * FROM task_claims WHERE task_id = ? AND status IN ('ACTIVE', 'RECONCILE_REQUIRED')")
    .get(taskId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : taskClaimFromRow(row)
}

/** Session 的 ACTIVE 单槽（RECONCILE_REQUIRED 不阻塞该 Session 执行其它任务）。 */
export function findActiveSessionClaimRecord(store: EngineStore, sessionId: string): TaskClaimRecord | undefined {
  const row = store.db
    .prepare("SELECT * FROM task_claims WHERE session_id = ? AND status = 'ACTIVE'")
    .get(sessionId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : taskClaimFromRow(row)
}

/** claim 历史 / occupancy 读面；`status` 可单值或数组（全局只读）。 */
export function listTaskClaimRecords(
  store: EngineStore,
  filter: { taskId?: string; sessionId?: string; status?: string | readonly string[]; limit?: number } = {},
): TaskClaimRecord[] {
  const limit = filter.limit ?? 200
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.sessionId !== undefined) {
    where.push('session_id = ?')
    values.push(filter.sessionId)
  }
  if (filter.status !== undefined) {
    const statuses = Array.isArray(filter.status) ? filter.status : [filter.status]
    where.push(`status IN (${statuses.map(() => '?').join(', ')})`)
    values.push(...statuses)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM task_claims ${clause} ORDER BY updated_at DESC, claim_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(taskClaimFromRow)
}

export function insertTaskClaimRecord(store: EngineStore, record: TaskClaimRecord): void {
  const placeholders = TASK_CLAIM_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO task_claims (${TASK_CLAIM_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...taskClaimValues(record))
}

/** 整行覆盖写；状态机 / 版本门由 `@personal/task-domain` 负责（本层只写形状）。 */
export function saveTaskClaimRecord(store: EngineStore, record: TaskClaimRecord): void {
  const assignments = TASK_CLAIM_COLUMNS.filter((column) => column !== 'claim_id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = taskClaimValues(record).slice(1)
  store.db.prepare(`UPDATE task_claims SET ${assignments} WHERE claim_id = ?`).run(...values, record.claimId)
}

/** 某任务出现过的 claim Session（任务全页跨 Session 聚合 / 事件路由的候选来源）。 */
export function listTaskClaimSessionIds(store: EngineStore, taskId: string): string[] {
  const rows = store.db
    .prepare('SELECT DISTINCT session_id FROM task_claims WHERE task_id = ? ORDER BY session_id')
    .all(taskId) as Array<{ session_id: string }>
  return rows.map((row) => String(row.session_id))
}

// ───────────────────────── watchdog_triggers（T02 使用，T01 只建存储面） ─────────────────────────

export interface WatchdogTriggerRecord {
  triggerId: string
  kind: string
  scheduledAt: number
  sourceEventId: string | null
  taskId: string | null
  status: string
  reportId: string | null
  attemptCount: number
  version: number
  lastError: string | null
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
}

const WATCHDOG_TRIGGER_COLUMNS = [
  'trigger_id',
  'kind',
  'scheduled_at',
  'source_event_id',
  'task_id',
  'status',
  'report_id',
  'attempt_count',
  'version',
  'last_error',
  'created_at',
  'started_at',
  'finished_at',
] as const

function watchdogTriggerValues(record: WatchdogTriggerRecord): Array<string | number | null> {
  return [
    record.triggerId,
    record.kind,
    record.scheduledAt,
    record.sourceEventId,
    record.taskId,
    record.status,
    record.reportId,
    record.attemptCount,
    record.version,
    record.lastError,
    record.createdAt,
    record.startedAt,
    record.finishedAt,
  ]
}

function watchdogTriggerFromRow(row: Record<string, unknown>): WatchdogTriggerRecord {
  return {
    triggerId: String(row.trigger_id),
    kind: String(row.kind),
    scheduledAt: asNumber(row.scheduled_at),
    sourceEventId: asTextOrNull(row.source_event_id),
    taskId: asTextOrNull(row.task_id),
    status: String(row.status),
    reportId: asTextOrNull(row.report_id),
    attemptCount: asNumber(row.attempt_count),
    version: asNumber(row.version),
    lastError: asTextOrNull(row.last_error),
    createdAt: asNumber(row.created_at),
    startedAt: asNumberOrNull(row.started_at),
    finishedAt: asNumberOrNull(row.finished_at),
  }
}

export function getWatchdogTriggerRecord(store: EngineStore, triggerId: string): WatchdogTriggerRecord | undefined {
  const row = store.db.prepare('SELECT * FROM watchdog_triggers WHERE trigger_id = ?').get(triggerId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : watchdogTriggerFromRow(row)
}

export function listWatchdogTriggerRecords(
  store: EngineStore,
  filter: {
    status?: string | readonly string[]
    kind?: string
    taskId?: string
    /** 只取 `scheduled_at <= scheduledBefore` 的触发（到期扫描 / 完成触发立即处理）。 */
    scheduledBefore?: number
    limit?: number
  } = {},
): WatchdogTriggerRecord[] {
  const limit = filter.limit ?? 200
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.status !== undefined) {
    const statuses = Array.isArray(filter.status) ? filter.status : [filter.status]
    where.push(`status IN (${statuses.map(() => '?').join(', ')})`)
    values.push(...statuses)
  }
  if (filter.kind !== undefined) {
    where.push('kind = ?')
    values.push(filter.kind)
  }
  if (filter.taskId !== undefined) {
    where.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.scheduledBefore !== undefined) {
    where.push('scheduled_at <= ?')
    values.push(filter.scheduledBefore)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM watchdog_triggers ${clause} ORDER BY scheduled_at, trigger_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(watchdogTriggerFromRow)
}

export function insertWatchdogTriggerRecord(store: EngineStore, record: WatchdogTriggerRecord): void {
  const placeholders = WATCHDOG_TRIGGER_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO watchdog_triggers (${WATCHDOG_TRIGGER_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...watchdogTriggerValues(record))
}

export function insertWatchdogTriggerRecordIfAbsent(
  store: EngineStore,
  record: WatchdogTriggerRecord,
): boolean {
  const placeholders = WATCHDOG_TRIGGER_COLUMNS.map(() => '?').join(', ')
  const result = store.db
    .prepare(
      `INSERT INTO watchdog_triggers (${WATCHDOG_TRIGGER_COLUMNS.join(', ')})
       VALUES (${placeholders})
       ON CONFLICT(trigger_id) DO NOTHING`,
    )
    .run(...watchdogTriggerValues(record))
  return Number(result.changes) > 0
}

/**
 * 是否存在真实执行活动（T02 的 ACTIVE_INTERVAL 唯一判据）。
 *
 * 只读 DB 事实，不看进程内计数器：重启后仍要知道「这个引擎现在有没有在跑」。
 * Run 的 RUNNING 与 occurrence 的 EXECUTING 都算；待授权的 WAITING_HUMAN 不算。
 */
export function hasActiveExecution(store: EngineStore): boolean {
  const run = store.db.prepare("SELECT 1 AS hit FROM runs WHERE status = 'RUNNING' LIMIT 1").get() as
    | { hit?: number }
    | undefined
  if (run !== undefined) return true
  const occurrence = store.db
    .prepare("SELECT 1 AS hit FROM schedule_occurrences WHERE status = 'EXECUTING' LIMIT 1")
    .get() as { hit?: number } | undefined
  return occurrence !== undefined
}

export function saveWatchdogTriggerRecord(store: EngineStore, record: WatchdogTriggerRecord): void {
  const assignments = WATCHDOG_TRIGGER_COLUMNS.filter((column) => column !== 'trigger_id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = watchdogTriggerValues(record).slice(1)
  store.db.prepare(`UPDATE watchdog_triggers SET ${assignments} WHERE trigger_id = ?`).run(...values, record.triggerId)
}

// ───────────────────────── watchdog_reports（T02 使用，T01 只建存储面） ─────────────────────────

export interface WatchdogReportRecord {
  reportId: string
  incidentKey: string
  triggerId: string
  severity: string
  status: string
  requiresAction: boolean
  title: string
  summary: string
  findings: unknown
  modelCalls: unknown
  repairs: unknown
  version: number
  createdAt: number
  resolvedAt: number | null
  resolvedBy: string | null
}

const WATCHDOG_REPORT_COLUMNS = [
  'report_id',
  'incident_key',
  'trigger_id',
  'severity',
  'status',
  'requires_action',
  'title',
  'summary',
  'findings_json',
  'model_calls_json',
  'repairs_json',
  'version',
  'created_at',
  'resolved_at',
  'resolved_by',
] as const

function watchdogReportValues(record: WatchdogReportRecord): Array<string | number | null> {
  return [
    record.reportId,
    record.incidentKey,
    record.triggerId,
    record.severity,
    record.status,
    record.requiresAction ? 1 : 0,
    record.title,
    record.summary,
    encodeJson(record.findings),
    encodeJson(record.modelCalls),
    encodeJson(record.repairs),
    record.version,
    record.createdAt,
    record.resolvedAt,
    record.resolvedBy,
  ]
}

function watchdogReportFromRow(row: Record<string, unknown>): WatchdogReportRecord {
  return {
    reportId: String(row.report_id),
    incidentKey: String(row.incident_key),
    triggerId: String(row.trigger_id),
    severity: String(row.severity),
    status: String(row.status),
    requiresAction: Number(row.requires_action) !== 0,
    title: String(row.title),
    summary: String(row.summary),
    findings: decodeJson(row.findings_json, 'watchdog_reports.findings_json'),
    modelCalls: decodeJson(row.model_calls_json, 'watchdog_reports.model_calls_json'),
    repairs: decodeJson(row.repairs_json, 'watchdog_reports.repairs_json'),
    version: asNumber(row.version),
    createdAt: asNumber(row.created_at),
    resolvedAt: asNumberOrNull(row.resolved_at),
    resolvedBy: asTextOrNull(row.resolved_by),
  }
}

export function getWatchdogReportRecord(store: EngineStore, reportId: string): WatchdogReportRecord | undefined {
  const row = store.db.prepare('SELECT * FROM watchdog_reports WHERE report_id = ?').get(reportId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : watchdogReportFromRow(row)
}

export function findOpenWatchdogReportByIncident(
  store: EngineStore,
  incidentKey: string,
): WatchdogReportRecord | undefined {
  const row = store.db
    .prepare("SELECT * FROM watchdog_reports WHERE incident_key = ? AND status = 'OPEN'")
    .get(incidentKey) as Record<string, unknown> | undefined
  return row === undefined ? undefined : watchdogReportFromRow(row)
}

export function listWatchdogReportRecords(
  store: EngineStore,
  filter: {
    status?: string | readonly string[]
    severity?: string
    incidentKey?: string
    triggerId?: string
    limit?: number
  } = {},
): WatchdogReportRecord[] {
  const limit = filter.limit ?? 200
  const where: string[] = []
  const values: Array<string | number> = []
  if (filter.status !== undefined) {
    const statuses = Array.isArray(filter.status) ? filter.status : [filter.status]
    where.push(`status IN (${statuses.map(() => '?').join(', ')})`)
    values.push(...statuses)
  }
  if (filter.severity !== undefined) {
    where.push('severity = ?')
    values.push(filter.severity)
  }
  if (filter.incidentKey !== undefined) {
    where.push('incident_key = ?')
    values.push(filter.incidentKey)
  }
  if (filter.triggerId !== undefined) {
    where.push('trigger_id = ?')
    values.push(filter.triggerId)
  }
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM watchdog_reports ${clause} ORDER BY created_at DESC, report_id LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(watchdogReportFromRow)
}

export function insertWatchdogReportRecord(store: EngineStore, record: WatchdogReportRecord): void {
  const placeholders = WATCHDOG_REPORT_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO watchdog_reports (${WATCHDOG_REPORT_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(...watchdogReportValues(record))
}

export function saveWatchdogReportRecord(store: EngineStore, record: WatchdogReportRecord): void {
  const assignments = WATCHDOG_REPORT_COLUMNS.filter((column) => column !== 'report_id')
    .map((column) => `${column} = ?`)
    .join(', ')
  const values = watchdogReportValues(record).slice(1)
  store.db.prepare(`UPDATE watchdog_reports SET ${assignments} WHERE report_id = ?`).run(...values, record.reportId)
}
