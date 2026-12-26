import { notificationIdOf, type NotificationRecord } from '@personal/persistence'

/** 本包只实现引擎内通知；邮件 / OS 推送 / 第三方渠道不在本包。 */
export const NOTIFICATION_CHANNEL_IN_APP = 'IN_APP'

/** 通知小时预算的合并摘要类型（`source_kind=SYSTEM`）。 */
export const NOTIFICATION_DIGEST_KIND = 'NOTIFICATION_DIGEST'

/** 系统 / 未来 Watchdog 等非任务来源的命名空间；服务不硬拒。 */
export const NOTIFICATION_SYSTEM_SOURCE_KIND = 'SYSTEM'

/** 全局（无 recipient 上下文）的摘要上下文键。 */
export const NOTIFICATION_GLOBAL_CONTEXT = 'GLOBAL'

/** 每 recipient 上下文每小时的普通即时提示预算。 */
export const NOTIFICATION_NORMAL_PROMPT_BUDGET_PER_HOUR = 20

/** 一小时的毫秒数；小时窗口按 UTC epoch 对齐（`floor(now / hour)`）。 */
export const NOTIFICATION_HOUR_MS = 3_600_000

/** `session_settings` 里 per-session 安静模式键（不新增 schema）。 */
export const NOTIFICATION_PREFERENCES_KEY = 'notification_preferences'

/** 列表默认 / 最大条数（游标分页仍以 SQL 稳定排序为底）。 */
export const NOTIFICATION_LIST_DEFAULT_LIMIT = 50
export const NOTIFICATION_LIST_MAX_LIMIT = 200

/** 单次读面 / 计数扫描上限（超过只影响计数完整度，不影响分页正确性）。 */
export const NOTIFICATION_LIST_SCAN_LIMIT = 2_000

/** 摘要与失败原因的有界长度（字符，不是字节）。 */
export const NOTIFICATION_SUMMARY_MAX_CHARS = 280
export const NOTIFICATION_ERROR_MAX_CHARS = 240

/** 本包已知的通知事件类型（**词表用于文档与默认风险档，不用于硬拒**）。
 * 未来 SYSTEM / Watchdog 命名空间允许传入新的 kind。
 */
export const NOTIFICATION_KINDS = [
  'TASK_FAILED',
  'TASK_RETRIED',
  'TASK_COMPLETED',
  'AUTH_REQUIRED',
  'QUESTION_ASKED',
  'PLAN_APPROVAL_REQUIRED',
  'BUDGET_CIRCUIT',
  'OCCURRENCE_RESULT',
  'OCCURRENCE_WAIT',
  'SCHEDULE_ROUTE_REQUIRED',
  'NOTIFICATION_DIGEST',
  'WATCHDOG_REPORT',
] as const

/**
 * 前端 notificationList 的 refetch 触发词表（接缝，具体订阅归 T04 / 集成者）。
 *
 * 为什么不能只监听 `NOTIFICATION_CHANGED`：PENDING 由来源记录实时派生，
 * 来源 Task / Decision 状态变化时 notification 行的 delivery_state 与 version 都可能不变，
 * 因此必须同时在这些既有事件上刷新通知列表（或按游标增量重同步）。
 */
export const NOTIFICATION_REFETCH_EVENT_TYPES = [
  'NOTIFICATION_CHANGED',
  'TASK_STATE_CHANGED',
  'TASK_CHECKLIST_UPDATE',
  'HUMAN_INPUT_REQUIRED',
  'USER_QUESTION',
  'USER_QUESTION_RESOLVED',
  'PLAN_APPROVED',
  'POLICY_ESCALATED',
  'POLICY_SNAPSHOT_CHANGED',
  'CIRCUIT_BREAK',
  'WATCHDOG_TRIGGERED',
  'WATCHDOG_REPORT_CHANGED',
] as const

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number]

export const NOTIFICATION_SEVERITIES = ['NORMAL', 'HIGH'] as const
export type NotificationSeverity = (typeof NOTIFICATION_SEVERITIES)[number]

export const NOTIFICATION_DELIVERY_STATES = ['GENERATED', 'DELIVERED', 'FAILED'] as const
export type NotificationDeliveryState = (typeof NOTIFICATION_DELIVERY_STATES)[number]

/**
 * 五态读模型（**不落库**）：GENERATED / DELIVERED / PENDING / READ / FAILED。
 * `HIGH_PENDING` 只是 display_state 的高风险变体，不属于五态本体。
 */
export const NOTIFICATION_STATES = ['GENERATED', 'DELIVERED', 'PENDING', 'READ', 'FAILED'] as const
export type NotificationState = (typeof NOTIFICATION_STATES)[number]

/**
 * 五态读模型的展示态（六值：`HIGH_PENDING` 是 PENDING 的高风险变体）。
 * `DELIVERED` 表示已投递且未读（优先级文案里的 UNREAD）。
 */
export const NOTIFICATION_DISPLAY_STATES = [
  'GENERATED',
  'DELIVERED',
  'PENDING',
  'HIGH_PENDING',
  'READ',
  'FAILED',
] as const
export type NotificationDisplayState = (typeof NOTIFICATION_DISPLAY_STATES)[number]

/** 缺省风险档：需要人处理 / 预算熔断 / 调度路由缺失 → HIGH；其余 NORMAL。 */
const HIGH_BY_DEFAULT_KINDS = new Set<string>([
  'AUTH_REQUIRED',
  'PLAN_APPROVAL_REQUIRED',
  'BUDGET_CIRCUIT',
  'SCHEDULE_ROUTE_REQUIRED',
])

export function defaultSeverityForKind(notificationKind: string): NotificationSeverity {
  return HIGH_BY_DEFAULT_KINDS.has(notificationKind.trim().toUpperCase()) ? 'HIGH' : 'NORMAL'
}

/** 小时窗口起点（UTC epoch ms）。 */
export function notificationHourStart(epochMs: number): number {
  return Math.floor(epochMs / NOTIFICATION_HOUR_MS) * NOTIFICATION_HOUR_MS
}

/** 摘要的 recipient 上下文键：NULL → GLOBAL（不参与权限判断，只标识预算 / quiet 作用域）。 */
export function notificationDigestContextOf(recipientSessionId: string | null): string {
  return recipientSessionId === null ? NOTIFICATION_GLOBAL_CONTEXT : recipientSessionId
}

/** `source_id = digest:<recipient_context>:<hour>`（hour = 小时窗口起点 epoch ms）。 */
export function notificationDigestSourceIdOf(recipientSessionId: string | null, hourStart: number): string {
  return `digest:${notificationDigestContextOf(recipientSessionId)}:${hourStart}`
}

/** 摘要通知的稳定 ID（同一上下文同一小时跨重启 / 重放只一条）。 */
export function notificationDigestIdOf(recipientSessionId: string | null, hourStart: number): string {
  return notificationIdOf({
    channel: NOTIFICATION_CHANNEL_IN_APP,
    notificationKind: NOTIFICATION_DIGEST_KIND,
    sourceKind: NOTIFICATION_SYSTEM_SOURCE_KIND,
    sourceId: notificationDigestSourceIdOf(recipientSessionId, hourStart),
  })
}

// ───────────────────────── 有界脱敏摘要 ─────────────────────────

/**
 * 常见秘密形态的兜底脱敏（**不是**秘密检测器）：调用方仍不得把 prompt / argv /
 * 完整错误正文塞进 summary。这里只保证「误传了常见形态」时有界且不原样落库。
 */
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bsk-[A-Za-z0-9_-]{4,}\b/gu, '[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/giu, 'Bearer [redacted]'],
  [/\b(api[_-]?key|password|passwd|secret|token)\s*[:=]\s*[^\s,;]+/giu, '$1=[redacted]'],
]

function boundedSingleLine(text: string, maxChars: number): string {
  let normalized = text.replace(/\s+/gu, ' ').trim()
  for (const [pattern, replacement] of SECRET_PATTERNS) normalized = normalized.replace(pattern, replacement)
  normalized = normalized.trim()
  const chars = Array.from(normalized)
  if (chars.length <= maxChars) return normalized
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}

/** 后端生成的摘要：单行、脱敏、有界（默认 280 字符）。 */
export function sanitizeNotificationSummary(text: string, maxChars = NOTIFICATION_SUMMARY_MAX_CHARS): string {
  return boundedSingleLine(text, Math.max(1, Math.trunc(maxChars)))
}

/** 投递失败原因：同样的单行 / 脱敏 / 有界（默认 240 字符）。 */
export function sanitizeNotificationError(text: string, maxChars = NOTIFICATION_ERROR_MAX_CHARS): string {
  return boundedSingleLine(text, Math.max(1, Math.trunc(maxChars)))
}

// ───────────────────────── 瞬态事件 payload ─────────────────────────

/** 通知变化的瞬态事件类型（不占 seq；重连以 notificationList 为准）。 */
export const NOTIFICATION_CHANGED = 'NOTIFICATION_CHANGED' as const

/**
 * `NOTIFICATION_CHANGED`（瞬态，不占 seq）：只携带最小重同步线索。
 *
 * 通知正文不复制进 session 日志；前端收到后按 `notificationList` 游标 / 全量重同步。
 * 事件类型加入 `envelope.ts` 的 `SERVER_EVENT_TYPES` 归唯一集成者。
 */
export interface NotificationChangedPayload {
  notification_id: string
  version: number
  delivery_state: NotificationDeliveryState
}

export function notificationChangedPayload(input: {
  notificationId: string
  version: number
  deliveryState: NotificationDeliveryState
}): NotificationChangedPayload {
  return {
    notification_id: input.notificationId,
    version: input.version,
    delivery_state: input.deliveryState,
  }
}

// ───────────────────────── 来源 pending 解析 ─────────────────────────

/**
 * 来源事实的实时解析结果（**不持久化**）。
 *
 * `pending` 只回答「来源记录是否仍未解决」；它既不改 notification 行，也不改来源记录。
 * `state` 是来源记录当时的枚举快照，仅供 UI 解释；`degraded` 表示解析器无法证明
 * （未知命名空间 / 来源已清理），此时按「不阻塞」处理，不制造假 PENDING。
 */
export interface NotificationSourceResolution {
  pending: boolean
  state: string | null
  degraded?: boolean
  reason?: string
}

/**
 * 注入式来源解析器：PENDING 从 Task / Decision 等**原记录**实时派生。
 *
 * 服务只依赖这个窄接口，测试可注入假解析器；默认实现读持久库，见
 * `notification-projection.ts` 的 `StoreNotificationSourceResolver`。
 */
export interface NotificationSourceResolver {
  resolve(record: NotificationRecord): NotificationSourceResolution
}

// ───────────────────────── enqueue ─────────────────────────

export interface NotificationEnqueueInput {
  /** 具体事件类型（TASK_FAILED / TASK_RETRIED / TASK_COMPLETED / QUESTION_ASKED …）。 */
  notificationKind: string
  /** 具体来源记录类型：FAILURE / COMPLETION_PROPOSAL / QUESTION / AUTHORIZATION / OCCURRENCE / SYSTEM …。 */
  sourceKind: string
  /** 具体来源记录 ID（failure_id / proposal_id / question_id / occurrence_key …），不得只用 taskId。 */
  sourceId: string
  /** 投递上下文 / 过滤器，不是访问控制；NULL = 全局报告。 */
  recipientSessionId?: string | null
  taskId?: string | null
  occurrenceKey?: string | null
  /** 由代码从来源风险 / 授权事实派生；缺省按 kind 的默认风险档。 */
  severity?: NotificationSeverity
  targetKind: string
  targetId: string
  /** 有界脱敏摘要（服务会再兜底一次）。 */
  summary: string
}

/**
 * 即时提示判定：只影响「是否立刻打扰用户」，不影响持久通知与全局列表。
 * - HIGH：始终提示（不受预算 / quiet）；
 * - BUDGET_DIGEST：普通通知超过每小时预算，已并入 digest；
 * - QUIET：该 recipient 上下文开启了安静模式；
 * - NORMAL：正常即时提示。
 */
export interface NotificationPromptDecision {
  prompt: boolean
  reason: 'HIGH' | 'BUDGET_DIGEST' | 'QUIET' | 'NORMAL'
  digestNotificationId: string | null
}

export interface NotificationEnqueueResult {
  created: boolean
  record: NotificationRecord
  prompt: NotificationPromptDecision
}

// ───────────────────────── 读面 ─────────────────────────

export interface NotificationView {
  notificationId: string
  notificationKind: string
  sourceKind: string
  sourceId: string
  recipientSessionId: string | null
  taskId: string | null
  occurrenceKey: string | null
  severity: NotificationSeverity
  deliveryState: NotificationDeliveryState
  channel: string
  targetKind: string
  targetId: string
  summary: string
  /** 五态本体（GENERATED / DELIVERED / PENDING / READ / FAILED；PENDING 含 HIGH 变体）。 */
  state: NotificationState
  /** 五态展示态（见文件头优先级）。 */
  displayState: NotificationDisplayState
  /** 未读 = `read_at IS NULL AND delivery_state='DELIVERED'`（FAILED / GENERATED 不算未读）。 */
  unread: boolean
  /** 来源仍未解决（与已读无关；已读 HIGH 仍可为 true）。 */
  pending: boolean
  pendingState: string | null
  /** 来源解析器无法证明时的降级标记（不制造假 PENDING）。 */
  pendingDegraded: boolean
  failed: boolean
  attemptCount: number
  lastError: string | null
  version: number
  createdAt: number
  deliveredAt: number | null
  readAt: number | null
  updatedAt: number
}

export interface NotificationListRequest {
  /**
   * 投递上下文过滤：
   * - 省略 = 全部（全局列表）；
   * - `null` = 只看全局报告（recipient_session_id IS NULL）；
   * - 字符串 = 该 Session 上下文。
   */
  recipientSessionId?: string | null
  /** 指定 Session 时是否同时带上全局报告（默认 false）。 */
  includeGlobal?: boolean
  notificationKind?: string
  sourceKind?: string
  sourceId?: string
  taskId?: string
  occurrenceKey?: string
  severity?: NotificationSeverity
  deliveryState?: NotificationDeliveryState
  /**
   * 五态过滤（GENERATED/DELIVERED/PENDING/READ/FAILED；`PENDING` 同时匹配 HIGH_PENDING）。
   * 未读请用 `unreadOnly`：展示态优先级会让「待处理且未读」显示为 PENDING，
   * 不能靠 `states:['DELIVERED']` 取全部未读。
   */
  states?: readonly NotificationDisplayState[]
  unreadOnly?: boolean
  pendingOnly?: boolean
  failedOnly?: boolean
  /** 管理过滤：是否包含尚未进入可读面的 GENERATED（默认 false）。 */
  includeGenerated?: boolean
  cursor?: string | null
  limit?: number
}

export interface NotificationCounts {
  /** 只算 `read_at IS NULL AND delivery_state='DELIVERED'`。 */
  unread: number
  /** 来源未解决（含已读 HIGH）。 */
  pending: number
  failed: number
  /** 当前过滤范围的全部通知（不含分页，但包含 GENERATED 仅在 includeGenerated 时）。 */
  total: number
  /** 计数扫描达到上限时为 true（分页仍正确，只是计数可能偏小）。 */
  truncated: boolean
}

export interface NotificationListResponse {
  generatedAt: number
  items: NotificationView[]
  counts: NotificationCounts
  /** 下一页游标；NULL = 没有更多。 */
  nextCursor: string | null
}

// ───────────────────────── markRead / preferences ─────────────────────────

export interface NotificationMarkReadInput {
  notificationId: string
  /** 通知自身乐观锁（缺省不做版本校验，但仍只写一次 read_at）。 */
  expectedVersion?: number
  /** 客户端稳定幂等键；同 id 同载荷返回首次结果。 */
  commandId?: string
}

export interface NotificationMarkReadResponse {
  notification: NotificationView
  deduplicated: boolean
  /** 首次调用为 false；同一条通知已读后换新 command_id 再调为 true。 */
  alreadyRead: boolean
}

export interface NotificationPreferencesView {
  sessionId: string
  quiet: boolean
  updatedAt: number | null
}

export interface NotificationPreferencesSetInput {
  sessionId: string
  quiet: boolean
  commandId?: string
}

export interface NotificationPreferencesSetResponse extends NotificationPreferencesView {
  deduplicated: boolean
}

// ───────────────────────── 游标 ─────────────────────────

export interface NotificationCursor {
  createdAt: number
  notificationId: string
}

interface NotificationCursorEnvelope {
  v: 1
  t: number
  id: string
}

/** 稳定游标 = `(created_at, notification_id)` 的 base64url；不作为权限凭据。 */
export function encodeNotificationCursor(cursor: NotificationCursor): string {
  const envelope: NotificationCursorEnvelope = { v: 1, t: cursor.createdAt, id: cursor.notificationId }
  return Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url')
}

/** 解码并校验游标；非法返回 null（服务层转成结构化错误，不静默从头开始）。 */
export function decodeNotificationCursor(cursor: string): NotificationCursor | null {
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
  if (typeof envelope.id !== 'string' || !/^[0-9a-f]{64}$/u.test(envelope.id)) return null
  return { createdAt: envelope.t, notificationId: envelope.id }
}

/** 五态本体派生（PENDING 优先于 READ/未读；HIGH 不改变本体，只改变 display_state）。 */
export function notificationStateOf(input: {
  deliveryState: string
  readAt: number | null
  pending: boolean
}): NotificationState {
  const deliveryState = input.deliveryState.trim().toUpperCase()
  if (deliveryState === 'FAILED') return 'FAILED'
  if (deliveryState === 'GENERATED') return 'GENERATED'
  if (deliveryState !== 'DELIVERED') {
    throw new Error(`通知 delivery_state ${JSON.stringify(input.deliveryState)} 不在 GENERATED/DELIVERED/FAILED 内`)
  }
  if (input.pending) return 'PENDING'
  return input.readAt === null ? 'DELIVERED' : 'READ'
}

/** 五态展示态派生（纯函数；来源 pending 由调用方先解析）。 */
export function notificationDisplayStateOf(input: {
  deliveryState: string
  severity: string
  readAt: number | null
  pending: boolean
}): NotificationDisplayState {
  const state = notificationStateOf(input)
  if (state === 'PENDING' && input.severity.trim().toUpperCase() === 'HIGH') return 'HIGH_PENDING'
  return state
}
