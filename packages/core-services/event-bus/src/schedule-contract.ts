import type { ScheduleKind } from '@personal/task-domain'
import type { TaskRecord } from '@personal/persistence'

export const SCHEDULE_KIND_VALUES = ['ONCE', 'POLL', 'CRON'] as const
export const MISSED_SCHEDULE_POLICY_VALUES = ['RESCHEDULE', 'SKIP', 'ASK'] as const
export const OCCURRENCE_STATUS_VALUES = [
  'ACCEPTED',
  'EXECUTING',
  'SUCCEEDED',
  'FAILED',
  'WAITING_HUMAN',
  'UNKNOWN',
  'SKIPPED',
] as const

/** wire 参数形状之外的语义错误（服务层映射成 `bus/schedule-invalid`）。 */
export class ScheduleContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScheduleContractError'
  }
}

export interface ScheduleRulePatch {
  scheduleKind?: ScheduleKind | string
  /**
   * ONCE 的绝对到期 UTC epoch ms（也用于显式重排）。
   *
   * **POLL 创建约定（UI）**：调用方传 `scheduledAt = now + pollIntervalMs`；服务端不替 UI
   * 推导入参，也不放宽 POLL 对 `scheduledAt` 的领域校验（缺了就是 `bus/schedule-invalid`）。
   */
  scheduledAt?: number
  pollIntervalMs?: number
  cronExpression?: string
  scheduleTimeZone?: string
  missedSchedulePolicy?: 'RESCHEDULE' | 'SKIP' | 'ASK' | string
  scheduleEnabled?: boolean
  /** `null` = 显式清空默认路由（不是省略）。 */
  scheduleSessionId?: string | null
}

export interface ScheduleTaskCreateRequest extends ScheduleRulePatch {
  title: string
  objective?: string
  contract: Record<string, unknown>
  workspaceId?: string
  /** 创建来源 Session（provenance）；省略 = 当前主题的会话。 */
  createdSessionId?: string | null
  /** 不传 = 与 createdSessionId 相同；显式 null = 暂无默认路由。 */
  commandId: string
  interactionMode?: string
}

export interface ScheduleTaskUpdateRequest extends ScheduleRulePatch {
  taskId: string
  expectedTaskVersion: number
  commandId: string
  actorSessionId?: string
  /** WS 主题（与 actorSessionId 一致性校验；一次性 RPC 不传）。 */
  topic?: string
}

export interface ScheduleTaskSetEnabledRequest {
  taskId: string
  enabled: boolean
  expectedTaskVersion: number
  commandId: string
  actorSessionId?: string
  topic?: string
}

/** G2：删除定时规则（任务行与 occurrence 历史保留；在途执行不中断）。 */
export interface ScheduleTaskDeleteRequest {
  taskId: string
  expectedTaskVersion: number
  commandId: string
  actorSessionId?: string
  topic?: string
}

export interface ScheduleTaskDeleteResponse {
  taskId: string
  taskVersion: number
  status: string
  deleted: true
  ruleKind: string
  historyRetained: true
  inFlight: boolean
  activeOccurrenceKey: string | null
  skippedOccurrences: number
  deduplicated: boolean
}

export interface ScheduleTaskTestRequest {
  taskId: string
  /** 缺省 = 读当前任务版本（测试便利）；UI 应显式带版本。 */
  expectedTaskVersion?: number
  commandId: string
  routeSessionId?: string | null
  actorSessionId?: string
  topic?: string
  rebindHolder?: boolean
}

export interface ScheduleOccurrenceListRequest {
  taskId: string
  cursor?: string | null
  limit?: number
}

export interface ScheduleOccurrenceResumeRequest {
  taskId: string
  occurrenceKey: string
  expectedOccurrenceVersion: number
  expectedTaskVersion?: number
  commandId?: string
  actorSessionId?: string
  topic?: string
  rebindHolder?: boolean
}

export interface ScheduleOccurrenceReconcileRequest {
  taskId: string
  occurrenceKey: string
  expectedOccurrenceVersion: number
  decision: 'RESUME' | 'ABANDON' | string
  evidence: Record<string, unknown>
  expectedTaskVersion?: number
  commandId?: string
  actorSessionId?: string
  topic?: string
}

export interface ScheduleTaskMutationData {
  taskId: string
  taskVersion: number
  scheduleKind: string | null
  scheduledAt: number | null
  pollIntervalMs: number | null
  missedSchedulePolicy: string | null
  cronExpression: string | null
  scheduleTimeZone: string | null
  scheduleSessionId: string | null
  scheduleEnabled: boolean
  policySnapshotId: string | null
}

/** 自动化列表 / 单任务读面的稳定形状（T04 直接消费）。 */
export interface ScheduleTaskSummary {
  taskId: string
  title: string
  objective: string | null
  status: string
  taskVersion: number
  scheduleKind: string | null
  scheduledAt: number | null
  scheduleEnabled: boolean
  cronExpression: string | null
  scheduleTimeZone: string | null
  scheduleSessionId: string | null
  pollIntervalMs: number | null
  missedSchedulePolicy: string | null
  createdAt: number
  updatedAt: number
}

export interface ScheduleTaskListRequest {
  cursor?: string | null
  limit?: number
  /** 默认 false：隐藏 COMPLETED / CANCELLED；true 时纳入终态任务历史。 */
  includeTerminal?: boolean
  /**
   * G2：默认 false = 隐藏已删除规则的定时任务（规则不可恢复，但 occurrence 历史仍可经
   * `scheduleTaskGet` / occurrence 读面查询）；true 时纳入「已删除规则」历史行。
   */
  includeDeletedRules?: boolean
}

export interface ScheduleTaskListResponse {
  items: ScheduleTaskSummary[]
  nextCursor: string | null
  hasMore: boolean
}

export interface ScheduleTaskGetRequest {
  taskId: string
}

/** TaskCard / TaskDetailTask 共用的 additive 调度字段（同名；旧客户端忽略即可）。 */
export interface ScheduleTaskCardFields {
  scheduledAt: number | null
  scheduleEnabled: boolean
  cronExpression: string | null
  scheduleTimeZone: string | null
  scheduleSessionId: string | null
  pollIntervalMs: number | null
  missedSchedulePolicy: string | null
}

/**
 * 任务是否属于「调度相关」读面（与 `listScheduleTaskRecords` 的 SQL 口径一致）。
 * 纯判定，供看板卡片决定是否附加调度字段。
 */
export function isScheduleRelatedTask(task: TaskRecord): boolean {
  return task.id.startsWith('sched-')
    || task.scheduleKind !== null
    || task.lastTriggerAt !== null
    || task.scheduleSessionId !== null
    || task.cronExpression !== null
}

/** TaskCard / TaskDetailTask 的 additive 字段（同名，不改变旧字段语义）。 */
export function scheduleTaskCardFieldsOf(task: TaskRecord): ScheduleTaskCardFields {
  return {
    scheduledAt: task.scheduledAt,
    scheduleEnabled: task.scheduleEnabled !== false,
    cronExpression: task.cronExpression ?? null,
    scheduleTimeZone: task.scheduleTimeZone ?? null,
    scheduleSessionId: task.scheduleSessionId ?? null,
    pollIntervalMs: task.pollIntervalMs,
    missedSchedulePolicy: task.missedSchedulePolicy,
  }
}

export function scheduleTaskSummaryOf(task: TaskRecord): ScheduleTaskSummary {
  return {
    taskId: task.id,
    title: task.title,
    objective: task.objective,
    status: String(task.status).toUpperCase(),
    taskVersion: task.taskVersion,
    scheduleKind: task.scheduleKind === null ? null : String(task.scheduleKind).toUpperCase(),
    scheduledAt: task.scheduledAt,
    scheduleEnabled: task.scheduleEnabled !== false,
    cronExpression: task.cronExpression ?? null,
    scheduleTimeZone: task.scheduleTimeZone ?? null,
    scheduleSessionId: task.scheduleSessionId ?? null,
    pollIntervalMs: task.pollIntervalMs,
    missedSchedulePolicy: task.missedSchedulePolicy,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  }
}

export interface ScheduleTaskCreateResponse extends ScheduleTaskMutationData {
  deduplicated: boolean
}

export interface ScheduleTaskUpdateResponse extends ScheduleTaskMutationData {
  deduplicated: boolean
}

export interface ScheduleTaskSetEnabledResponse extends ScheduleTaskMutationData {
  deduplicated: boolean
}

export interface ScheduleTaskTestResponse {
  taskId: string
  occurrenceKey: string
  status: string
  version: number
  deduplicated: boolean
}

export interface ScheduleOccurrenceResumeResponse {
  taskId: string
  occurrenceKey: string
  status: string
  version: number
  taskVersion: number
  deduplicated: boolean
}

export interface ScheduleOccurrenceReconcileResponse extends ScheduleOccurrenceResumeResponse {
  taskStatus: string
}

export interface ScheduleOccurrenceStepView {
  stepId: string
  title: string
  status: string
  ordinal: number
  implicit: boolean
  summary: string | null
}

export interface ScheduleOccurrenceRunView {
  runId: string
  stepId: string
  attempt: number
  status: string
  startedAt: number
  endedAt: number | null
  error: string | null
}

export interface ScheduleOccurrenceTurnView {
  turnId: string
  inputRef: string
  finishReason: string | null
  createdAt: number
  updatedAt: number
}

export interface ScheduleOccurrenceUsageView {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  totalTokens: number
  entryCount: number
}

export interface ScheduleOccurrenceView {
  occurrenceKey: string
  taskId: string
  occurrenceStepId: string | null
  triggerKind: string
  scheduleKind: string | null
  scheduledFor: number | null
  scheduledLocal: string | null
  scheduleTimeZone: string | null
  routeSessionId: string | null
  executedSessionId: string | null
  status: string
  attemptCount: number
  version: number
  lastError: string | null
  requestedAt: number
  createdAt: number
  updatedAt: number
  finishedAt: number | null
  step: ScheduleOccurrenceStepView | null
  runs: ScheduleOccurrenceRunView[]
  turns: ScheduleOccurrenceTurnView[]
  usage: ScheduleOccurrenceUsageView
}

export interface ScheduleOccurrenceListResponse {
  taskId: string
  items: ScheduleOccurrenceView[]
  nextCursor: string | null
  hasMore: boolean
  /** 读面扫描到上限时为 true（分页仍按游标稳定推进）。 */
  truncated: boolean
}

// ───────────────────────── 游标 ─────────────────────────

export interface ScheduleOccurrenceCursor {
  /** `null` 表示试运行 / 未被正式排期（SQL 里 NULL 排最前）。 */
  scheduledFor: number | null
  occurrenceKey: string
}

interface CursorEnvelope {
  v: 1
  s: number | null
  k: string
}

export function encodeScheduleOccurrenceCursor(cursor: ScheduleOccurrenceCursor): string {
  const envelope: CursorEnvelope = { v: 1, s: cursor.scheduledFor, k: cursor.occurrenceKey }
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')
}

export function decodeScheduleOccurrenceCursor(cursor: string): ScheduleOccurrenceCursor | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 512) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const envelope = parsed as Record<string, unknown>
  if (envelope.v !== 1) return null
  if (envelope.s !== null && (typeof envelope.s !== 'number' || !Number.isSafeInteger(envelope.s) || envelope.s < 0)) {
    return null
  }
  if (typeof envelope.k !== 'string' || envelope.k.length === 0) return null
  return { scheduledFor: envelope.s as number | null, occurrenceKey: envelope.k }
}

/** 与持久层 `listScheduleOccurrenceRecords` 的 SQL 排序一致：NULL 在前，再按到期、key。 */
export function compareScheduleOccurrenceCursor(
  a: ScheduleOccurrenceCursor,
  b: ScheduleOccurrenceCursor,
): number {
  if (a.scheduledFor === null && b.scheduledFor !== null) return -1
  if (a.scheduledFor !== null && b.scheduledFor === null) return 1
  if (a.scheduledFor !== null && b.scheduledFor !== null && a.scheduledFor !== b.scheduledFor) {
    return a.scheduledFor - b.scheduledFor
  }
  return a.occurrenceKey < b.occurrenceKey ? -1 : a.occurrenceKey > b.occurrenceKey ? 1 : 0
}

// ───────────────────────── 调度任务列表游标 ─────────────────────────

export interface ScheduleTaskListCursor {
  updatedAt: number
  taskId: string
}

interface TaskListCursorEnvelope {
  v: 1
  t: number
  id: string
}

/** 稳定游标 = `(updated_at DESC, task_id ASC)` 的最后一行；不作为权限凭据。 */
export function encodeScheduleTaskListCursor(cursor: ScheduleTaskListCursor): string {
  const envelope: TaskListCursorEnvelope = { v: 1, t: cursor.updatedAt, id: cursor.taskId }
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')
}

export function decodeScheduleTaskListCursor(cursor: string): ScheduleTaskListCursor | null {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 512) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const envelope = parsed as Record<string, unknown>
  if (envelope.v !== 1) return null
  if (typeof envelope.t !== 'number' || !Number.isSafeInteger(envelope.t) || envelope.t < 0) return null
  if (typeof envelope.id !== 'string' || envelope.id.length === 0) return null
  return { updatedAt: envelope.t, taskId: envelope.id }
}

// ───────────────────────── 参数校验 ─────────────────────────

function recordOf(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ScheduleContractError(`${label} 必须是对象`)
  }
  return value as Record<string, unknown>
}

function requiredText(value: unknown, label: string, maxChars = 512): string {
  if (typeof value !== 'string') throw new ScheduleContractError(`${label} 必须是字符串`)
  const text = value.trim()
  if (text.length === 0) throw new ScheduleContractError(`${label} 不能为空`)
  if (text.length > maxChars) throw new ScheduleContractError(`${label} 超过 ${maxChars} 字符上限`)
  return text
}

function optionalText(value: unknown, label: string, maxChars = 512): string | undefined {
  if (value === undefined) return undefined
  if (value === null) return undefined
  return requiredText(value, label, maxChars)
}

function optionalNullableText(value: unknown, label: string, maxChars = 256): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  return requiredText(value, label, maxChars)
}

function requiredInteger(value: unknown, label: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new ScheduleContractError(`${label} 必须是 >= ${min} 的安全整数`)
  }
  return value
}

function optionalInteger(value: unknown, label: string, min = 0): number | undefined {
  if (value === undefined || value === null) return undefined
  return requiredInteger(value, label, min)
}

function optionalBoolean(value: unknown, label: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new ScheduleContractError(`${label} 必须是布尔值`)
  return value
}

function scheduleKindOf(value: unknown, required: boolean): string | undefined {
  if (value === undefined || value === null) {
    if (required) throw new ScheduleContractError('scheduleKind 必须显式给出（ONCE / POLL / CRON）')
    return undefined
  }
  const kind = requiredText(value, 'scheduleKind', 16).toUpperCase()
  if (!(SCHEDULE_KIND_VALUES as readonly string[]).includes(kind)) {
    throw new ScheduleContractError(`scheduleKind 必须是 ${SCHEDULE_KIND_VALUES.join(' / ')}`)
  }
  return kind
}

function missedPolicyOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const policy = requiredText(value, 'missedSchedulePolicy', 24).toUpperCase()
  if (!(MISSED_SCHEDULE_POLICY_VALUES as readonly string[]).includes(policy)) {
    throw new ScheduleContractError(`missedSchedulePolicy 必须是 ${MISSED_SCHEDULE_POLICY_VALUES.join(' / ')}`)
  }
  return policy
}

function rulePatchOf(raw: Record<string, unknown>): ScheduleRulePatch {
  const patch: ScheduleRulePatch = {}
  const kind = scheduleKindOf(raw.scheduleKind, false)
  if (kind !== undefined) patch.scheduleKind = kind
  const scheduledAt = optionalInteger(raw.scheduledAt, 'scheduledAt', 0)
  if (scheduledAt !== undefined) patch.scheduledAt = scheduledAt
  const pollIntervalMs = optionalInteger(raw.pollIntervalMs, 'pollIntervalMs', 1)
  if (pollIntervalMs !== undefined) patch.pollIntervalMs = pollIntervalMs
  const cronExpression = optionalText(raw.cronExpression, 'cronExpression', 256)
  if (cronExpression !== undefined) patch.cronExpression = cronExpression
  const timeZone = optionalText(raw.scheduleTimeZone, 'scheduleTimeZone', 128)
  if (timeZone !== undefined) patch.scheduleTimeZone = timeZone
  const policy = missedPolicyOf(raw.missedSchedulePolicy)
  if (policy !== undefined) patch.missedSchedulePolicy = policy
  const enabled = optionalBoolean(raw.scheduleEnabled, 'scheduleEnabled')
  if (enabled !== undefined) patch.scheduleEnabled = enabled
  const route = optionalNullableText(raw.scheduleSessionId, 'scheduleSessionId', 256)
  if (route !== undefined) patch.scheduleSessionId = route
  return patch
}

export function parseScheduleTaskCreateRequest(value: unknown): ScheduleTaskCreateRequest {
  const raw = recordOf(value, 'scheduleTaskCreate 入参')
  const title = requiredText(raw.title, 'title', 200)
  const objective = optionalText(raw.objective, 'objective', 2000)
  const contract = recordOf(raw.contract, 'contract')
  const workspaceId = optionalText(raw.workspaceId, 'workspaceId', 256)
  const createdSessionId = optionalNullableText(raw.createdSessionId, 'createdSessionId', 256)
  const commandId = requiredText(raw.commandId, 'commandId', 256)
  const interactionMode = optionalText(raw.interactionMode, 'interactionMode', 16)
  const scheduleKind = scheduleKindOf(raw.scheduleKind, true)
  if (scheduleKind === 'ONCE' && raw.scheduledAt === undefined) {
    throw new ScheduleContractError('ONCE 必须给 scheduledAt（绝对到期 epoch ms）')
  }
  if (scheduleKind === 'POLL' && raw.pollIntervalMs === undefined) {
    throw new ScheduleContractError('POLL 必须给 pollIntervalMs')
  }
  if (scheduleKind === 'CRON' && (raw.cronExpression === undefined || raw.scheduleTimeZone === undefined)) {
    throw new ScheduleContractError('CRON 必须给 cronExpression 与 scheduleTimeZone')
  }
  return {
    title,
    ...(objective === undefined ? {} : { objective }),
    contract,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(createdSessionId === undefined ? {} : { createdSessionId }),
    commandId,
    ...(interactionMode === undefined ? {} : { interactionMode }),
    ...rulePatchOf(raw),
    scheduleKind: scheduleKind!,
  }
}

export function parseScheduleTaskUpdateRequest(value: unknown): ScheduleTaskUpdateRequest {
  const raw = recordOf(value, 'scheduleTaskUpdate 入参')
  const actorSessionId = optionalText(raw.actorSessionId, 'actorSessionId', 256)
  const topic = optionalText(raw.topic, 'topic', 512)
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    expectedTaskVersion: requiredInteger(raw.expectedTaskVersion, 'expectedTaskVersion', 0),
    commandId: requiredText(raw.commandId, 'commandId', 256),
    ...(actorSessionId === undefined ? {} : { actorSessionId }),
    ...(topic === undefined ? {} : { topic }),
    ...rulePatchOf(raw),
  }
}

export function parseScheduleTaskSetEnabledRequest(value: unknown): ScheduleTaskSetEnabledRequest {
  const raw = recordOf(value, 'scheduleTaskSetEnabled 入参')
  if (typeof raw.enabled !== 'boolean') throw new ScheduleContractError('enabled 必须是布尔值')
  const actorSessionId = optionalText(raw.actorSessionId, 'actorSessionId', 256)
  const topic = optionalText(raw.topic, 'topic', 512)
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    enabled: raw.enabled,
    expectedTaskVersion: requiredInteger(raw.expectedTaskVersion, 'expectedTaskVersion', 0),
    commandId: requiredText(raw.commandId, 'commandId', 256),
    ...(actorSessionId === undefined ? {} : { actorSessionId }),
    ...(topic === undefined ? {} : { topic }),
  }
}

export function parseScheduleTaskDeleteRequest(value: unknown): ScheduleTaskDeleteRequest {
  const raw = recordOf(value, 'scheduleTaskDelete 入参')
  const actorSessionId = optionalText(raw.actorSessionId, 'actorSessionId', 256)
  const topic = optionalText(raw.topic, 'topic', 512)
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    expectedTaskVersion: requiredInteger(raw.expectedTaskVersion, 'expectedTaskVersion', 0),
    commandId: requiredText(raw.commandId, 'commandId', 256),
    ...(actorSessionId === undefined ? {} : { actorSessionId }),
    ...(topic === undefined ? {} : { topic }),
  }
}

export function parseScheduleTaskTestRequest(value: unknown): ScheduleTaskTestRequest {
  const raw = recordOf(value, 'scheduleTaskTest 入参')
  const expected = optionalInteger(raw.expectedTaskVersion, 'expectedTaskVersion', 0)
  const route = optionalNullableText(raw.routeSessionId, 'routeSessionId', 256)
  const actorSessionId = optionalText(raw.actorSessionId, 'actorSessionId', 256)
  const topic = optionalText(raw.topic, 'topic', 512)
  const rebind = optionalBoolean(raw.rebindHolder, 'rebindHolder')
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    commandId: requiredText(raw.commandId, 'commandId', 256),
    ...(expected === undefined ? {} : { expectedTaskVersion: expected }),
    ...(route === undefined ? {} : { routeSessionId: route }),
    ...(actorSessionId === undefined ? {} : { actorSessionId }),
    ...(topic === undefined ? {} : { topic }),
    ...(rebind === undefined ? {} : { rebindHolder: rebind }),
  }
}

export function parseScheduleOccurrenceListRequest(value: unknown): ScheduleOccurrenceListRequest {
  const raw = recordOf(value, 'scheduleOccurrenceList 入参')
  const cursor = raw.cursor === undefined || raw.cursor === null
    ? undefined
    : requiredText(raw.cursor, 'cursor', 512)
  const limit = optionalInteger(raw.limit, 'limit', 1)
  if (limit !== undefined && limit > 200) throw new ScheduleContractError('limit 最大 200')
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit }),
  }
}

export function parseScheduleOccurrenceResumeRequest(value: unknown): ScheduleOccurrenceResumeRequest {
  const raw = recordOf(value, 'scheduleOccurrenceResume 入参')
  const expectedTaskVersion = optionalInteger(raw.expectedTaskVersion, 'expectedTaskVersion', 0)
  const commandId = optionalText(raw.commandId, 'commandId', 256)
  const actorSessionId = optionalText(raw.actorSessionId, 'actorSessionId', 256)
  const topic = optionalText(raw.topic, 'topic', 512)
  const rebindHolder = optionalBoolean(raw.rebindHolder, 'rebindHolder')
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    occurrenceKey: requiredText(raw.occurrenceKey, 'occurrenceKey', 512),
    expectedOccurrenceVersion: requiredInteger(raw.expectedOccurrenceVersion, 'expectedOccurrenceVersion', 0),
    ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
    ...(commandId === undefined ? {} : { commandId }),
    ...(actorSessionId === undefined ? {} : { actorSessionId }),
    ...(topic === undefined ? {} : { topic }),
    ...(rebindHolder === undefined ? {} : { rebindHolder }),
  }
}

export function parseScheduleOccurrenceReconcileRequest(value: unknown): ScheduleOccurrenceReconcileRequest {
  const raw = recordOf(value, 'scheduleOccurrenceReconcile 入参')
  const expectedTaskVersion = optionalInteger(raw.expectedTaskVersion, 'expectedTaskVersion', 0)
  const commandId = optionalText(raw.commandId, 'commandId', 256)
  const actorSessionId = optionalText(raw.actorSessionId, 'actorSessionId', 256)
  const topic = optionalText(raw.topic, 'topic', 512)
  const decision = requiredText(raw.decision, 'decision', 32).toUpperCase()
  if (decision !== 'RESUME' && decision !== 'ABANDON') {
    throw new ScheduleContractError('decision 必须是 RESUME / ABANDON')
  }
  return {
    taskId: requiredText(raw.taskId, 'taskId', 256),
    occurrenceKey: requiredText(raw.occurrenceKey, 'occurrenceKey', 512),
    expectedOccurrenceVersion: requiredInteger(raw.expectedOccurrenceVersion, 'expectedOccurrenceVersion', 0),
    decision,
    evidence: recordOf(raw.evidence, 'evidence'),
    ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
    ...(commandId === undefined ? {} : { commandId }),
    ...(actorSessionId === undefined ? {} : { actorSessionId }),
    ...(topic === undefined ? {} : { topic }),
  }
}

export function parseScheduleTaskListRequest(value: unknown): ScheduleTaskListRequest {
  const raw = value === undefined || value === null ? {} : recordOf(value, 'scheduleTaskList 入参')
  const cursor = raw.cursor === undefined || raw.cursor === null
    ? undefined
    : requiredText(raw.cursor, 'cursor', 512)
  const limit = optionalInteger(raw.limit, 'limit', 1)
  if (limit !== undefined && limit > 200) throw new ScheduleContractError('limit 最大 200')
  if (raw.includeTerminal !== undefined && raw.includeTerminal !== null && typeof raw.includeTerminal !== 'boolean') {
    throw new ScheduleContractError('includeTerminal 必须是布尔值')
  }
  if (raw.includeDeletedRules !== undefined && raw.includeDeletedRules !== null && typeof raw.includeDeletedRules !== 'boolean') {
    throw new ScheduleContractError('includeDeletedRules 必须是布尔值')
  }
  return {
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit }),
    ...(raw.includeTerminal === undefined || raw.includeTerminal === null
      ? {}
      : { includeTerminal: raw.includeTerminal }),
    ...(raw.includeDeletedRules === undefined || raw.includeDeletedRules === null
      ? {}
      : { includeDeletedRules: raw.includeDeletedRules }),
  }
}

export function parseScheduleTaskGetRequest(value: unknown): ScheduleTaskGetRequest {
  const raw = recordOf(value, 'scheduleTaskGet 入参')
  return { taskId: requiredText(raw.taskId, 'taskId', 256) }
}
