
import { isReplyRole, truncateGraphemes, type HumanInputReplyTo } from './reply-quote.ts'
export type { HumanInputReplyTo } from './reply-quote.ts'
import { VAULT_LIMITS, type KnowledgeRef } from './vault-contract.ts'

/** 信封的 schema 版本；`bus/protocol` 也返回同一个常量。 */
export const SCHEMA_VERSION = '1'


/** 本期实现的事件词表（范围外的事件类型刻意不定义）。 */
export const SERVER_EVENT_TYPES = [
  'SESSION_UPDATED',
  'CONTENT_DELTA',
  'REASONING_DELTA',
  'TURN_DONE',
  'ERROR',
  'TERMINAL_STDOUT',
  'TERMINAL_GAP',
  'TASK_STATE_CHANGED',
  'COST_UPDATE',
  'MODEL_FALLBACK',
  'CIRCUIT_BREAK',
  'TOOL_CALL',
  'TOOL_RESULT',
  'PLAN_REVISED',
  'USER_QUESTION',
  'TASK_CHECKLIST_UPDATE',
  'HUMAN_INPUT_REQUIRED',
  'USER_QUESTION_RESOLVED',
  'INTERACTION_MODE_CHANGED',
  'PLAN_APPROVED',
  'MEMORY_ASSET_STATE_CHANGED',
  'SCENARIO_CONFIG_CHANGED',
  'POLICY_ESCALATED',
  'POLICY_SNAPSHOT_CHANGED',
  // 只带 key/version/status（不占 seq），重连一律以表 / 读面为准。
  'SCHEDULE_OCCURRENCE_CHANGED',
  'NOTIFICATION_CHANGED',
  'TASK_CLAIM_CHANGED',
  'WATCHDOG_TRIGGERED',
  'WATCHDOG_REPORT_CHANGED',
  'SEARCH_REBUILD_STARTED',
  'SEARCH_REBUILD_PROGRESS',
  'SEARCH_REBUILD_COMPLETED',
  'EVIDENCE_CONFLICT',
  // K1（第三阶段）：知识库绑定 / 同步状态变化——**瞬态**信号，表（vaultStatus）是重同步真源。
  // 事件名由冻结契约 `vault-contract.ts` 定死为 `vault.state.changed`（前端按同一常量匹配）。
  'vault.state.changed',
] as const

export type ServerEventType = (typeof SERVER_EVENT_TYPES)[number]

export const PERSISTENT_EVENT_TYPES: readonly ServerEventType[] = [
  'SESSION_UPDATED',
  'COST_UPDATE',
  'MODEL_FALLBACK',
  'CIRCUIT_BREAK',
  'TOOL_CALL',
  'TOOL_RESULT',
  'PLAN_REVISED',
  'USER_QUESTION',
  'TASK_CHECKLIST_UPDATE',
  'HUMAN_INPUT_REQUIRED',
  'USER_QUESTION_RESOLVED',
  'INTERACTION_MODE_CHANGED',
  'PLAN_APPROVED',
  'MEMORY_ASSET_STATE_CHANGED',
  'SCENARIO_CONFIG_CHANGED',
  'POLICY_ESCALATED',
  'POLICY_SNAPSHOT_CHANGED',
  'SEARCH_REBUILD_STARTED',
  'SEARCH_REBUILD_PROGRESS',
  'SEARCH_REBUILD_COMPLETED',
  'EVIDENCE_CONFLICT',
]

export const BUSINESS_EVENT_TYPES = PERSISTENT_EVENT_TYPES.filter(
  (type): type is Exclude<ServerEventType, 'SESSION_UPDATED'> => type !== 'SESSION_UPDATED',
)

/** 瞬态事件 = 不占主题 seq 的帧（delta 通道；重连以快照 / 表为准）。 */
export const TRANSIENT_EVENT_TYPES: readonly ServerEventType[] = SERVER_EVENT_TYPES.filter(
  (type) => !PERSISTENT_EVENT_TYPES.includes(type),
)

/** 会话日志里的业务事件记录类型（`plugin:` 命名空间，写读两侧共用）。 */
export const BUS_EVENT_RECORD_TYPE = 'plugin:personal/bus-event'

/** 主题命名：一期只有 session 主题。 */
export const TOPIC_PREFIX = 'session:'

/** 统一信封。字段顺序即文档顺序，测试逐字段断言。 */
export interface ServerEvent {
  /** `evt_<随机>`。 */
  event_id: string
  /**
   * 主题内序号。
   * - 持久事件（`SESSION_UPDATED`）：直接复用 session 日志 seq（会话全局唯一且连续）；
   * - 瞬态事件（`CONTENT_DELTA` / `REASONING_DELTA` / `TURN_DONE` / `ERROR`）：本轮因果根（`user/message`）的 seq，
   *   只用来「指回是哪一轮引起的」，不消费新号，也不承诺等于 `assistant/message` 的 seq。
   */
  event_seq: number
  schema_version: string
  type: ServerEventType
  /** 本期为 null（多工作区在后续工作包）。 */
  workspace_id: string | null
  /** 本期为 null（任务编排在后续工作包）。 */
  task_id: string | null
  /** 本期为 null（一次 run 的概念在后续工作包）。 */
  run_id: string | null
  /** ISO 8601。 */
  timestamp: string
  /** 关联的 command_id；无因果来源时为 null。 */
  causation_id: string | null
  payload: Record<string, unknown>
}

export interface HumanInputAttachmentRef {
  attachmentId: string
}

/**
 * 单条消息最多携带的附件数。
 *
 * 为什么要有上限：命令载荷是客户端给的，不设界等于允许一条命令引用任意多块；
 * 上限与前端待发队列（`ComposerAttachments.ts` 复用本常量）同源，不做第二套口径。
 */
export const MAX_HUMAN_INPUT_ATTACHMENTS = 8

/**
 * K1：单条消息最多携带的结构化知识库引用数（与 `VAULT_LIMITS.knowledgeRefsPerMessage` 同源）。
 *
 * 为什么在 envelope 层校验：命令载荷是客户端给的；引用里带路径 / 行号 / 版本指纹，
 * 不校验形状就等于允许任意 JSON 进入会话元数据与渲染面。
 */
export const MAX_HUMAN_INPUT_KNOWLEDGE_REFS = VAULT_LIMITS.knowledgeRefsPerMessage

/** 客户端命令：HUMAN_INPUT（投递一条用户消息）与 USER_INTERRUPT（打断当前一轮）。 */
export interface HumanInputCommand {
  /** `cmd_<随机>`；幂等键。 */
  command_id: string
  type: 'HUMAN_INPUT'
  payload: {
    text: string
    attachments?: HumanInputAttachmentRef[]
    replyTo?: HumanInputReplyTo
    /**
     * K1：`@` 笔记引用（结构化，不是 `@相对路径` 文本）。缺省 = 没有引用（兼容旧客户端）。
     * 正文已由客户端注入为「资料」块；这里只带**身份与版本**，服务端做形状校验与留痕。
     */
    knowledgeRefs?: KnowledgeRef[]
    sessionId?: string
    /** 步骤 3：发起消息的设备身份与渠道（可选；仅用于后台任务完成后的来源端路由）。 */
    originDeviceId?: string
    originChannel?: 'web' | 'pwa' | 'feishu' | 'wecom' | 'weixin'
  }
}

export interface UserInterruptCommand {
  command_id: string
  type: 'USER_INTERRUPT'
  payload: { sessionId?: string }
}

export type ClientCommand = HumanInputCommand | UserInterruptCommand

/** `bus/protocol` 公告的命令词表（顺序稳定，测试逐项断言）。 */
export const PROTOCOL_COMMANDS = ['HUMAN_INPUT', 'USER_INTERRUPT'] as const

/**
 * follow 流的三帧，也是 `bus/snapshot` 的一元返回形状（后者只返回 snapshot 帧）。
 * - snapshot：订阅的第一帧，全量对齐 + 游标；
 * - event：持久事件（占 seq）；
 * - delta：瞬态事件（不占 seq）。
 */
export interface SnapshotFrame {
  kind: 'snapshot'
  topic: string
  schemaVersion: string
  /** 本快照覆盖到的最新 seq；空主题为 0。 */
  cursor: number
  events: ServerEvent[]
  /** 仅在收到 follow 时有进行中的轮才出现。 */
  inFlight?: { turn: number; text: string }
}

export interface EventFrame {
  kind: 'event'
  envelope: ServerEvent
}

export interface DeltaFrame {
  kind: 'delta'
  envelope: ServerEvent
}

export type FollowFrame = SnapshotFrame | EventFrame | DeltaFrame

export interface PageResponse {
  events: ServerEvent[]
  cursor: number
  hasMore: boolean
}

/** TERMINAL_STDOUT 的 payload（瞬态；不占 seq）。 */
export interface TerminalStdoutPayload {
  callId: string
  taskId?: string | null
  stream: 'stdout' | 'stderr'
  /** per callId、per stream，从 1 开始递增。 */
  chunkSeq: number
  text: string
  truncated: boolean
}

/** TERMINAL_GAP 的 payload：被丢弃的 chunk 区间 + 磁盘原文指针。 */
export interface TerminalGapPayload {
  callId: string
  fromSeq: number
  toSeq: number
  rawLogPath: string | null
}

export interface TaskStateChangedPayload {
  task_id: string
  from: string
  to: string
  reason: string
  task_version: number
}


export interface CostUpdatePayload {
  task_id: string | null
  total_tokens: number | null
  est_cost: number | null
  cost_confidence: 'exact' | 'estimated' | 'unavailable'
  /** 四个 token 桶 + 条目计数（对象形状随账本演进，前端只做展示）。 */
  usage_snapshot: Record<string, unknown>
}

export interface ModelFallbackPayload {
  task_id: string | null
  from: string
  to: string
  reason: string
}

export interface CircuitBreakPayload {
  task_id: string | null
  reason: string
  usage_snapshot: Record<string, unknown>
}

export interface ToolCallPayload {
  call_id: string
  tool: string
  /** 参数的 sha256（原文不入事件，避免把大参数复制到每条日志）。 */
  args_digest: string
  task_id?: string | null
  replayed?: boolean
}

export interface ProjectionCardWire {
  projection_id: string
  schema_version: string
  created_at: number
  run_id: string
  step_id: string
  tool_call_id: string
  trust_level: string
  task_id: string
  step_executed: string
  exit_code: number | null
  execution_time_ms: number
  summary: string
  key_findings: string[]
  disk_artifacts: Record<string, unknown>
  next_suggested_action?: string
  verifier_result: { status: string; evidence_paths: string[]; artifact_hashes: Record<string, string> }
  /**
   * 卡的作用域（P3）：任务链工具（run_command/delegate）省略；MCP 等**无任务归属**的调用
   * 显式写 `'session'`——不让读卡的人把 task_id 占位符误当成真实任务。
   */
  scope?: 'session'
}

export interface ToolResultPayload {
  call_id: string
  card: ProjectionCardWire
  task_id?: string | null
  replayed?: boolean
}

export interface PlanRevisedPayload {
  task_id: string
  revision_id: string
  base_plan_version: number
  plan_version: number
  reason: string
  operations: unknown[]
}

export interface UserQuestionPayload {
  question_id: string
  task_id: string
  run_id: string | null
  prompt: string
  context: string
  why_now: string
  decision_impact: string
  verification_attempted: string[] | null
  fallback_if_unanswered: string | null
  kind: string
  options: Array<Record<string, unknown>>
  recommended_option_ids: string[]
  recommendation_reason: string | null
  allow_custom: boolean
  blocking: boolean
  status: string
  expires_at: number | null
  timeout_action: string
  created_at: number
}

export interface TaskChecklistUpdatePayload {
  task_id: string
  title: string
  schema_version?: string
  overall_status: string
  current_step_index?: number | null
  task_version: number
  contract_version: number
  plan_version: number
  steps: unknown[]
  [key: string]: unknown
}

export interface HumanInputRequiredPayload {
  task_id: string
  prompt: string
  kind?: 'HUMAN_VERIFICATION' | 'AUTHORIZATION' | 'TASK_PAUSED' | 'USER_QUESTION'
  resolved?: boolean
  authorization?: {
    tool: string
    action: string
    resource: string
    param_digest: string
    audit_id?: string | null
    /** P2-4：卡片展示的具体命令 / 调用摘要（知情同意）。 */
    argv?: string[]
  }
}

export const TURN_FINISH_REASONS = ['stop', 'interrupt', 'circuit_break', 'failed_halt'] as const
export type TurnFinishReason = (typeof TURN_FINISH_REASONS)[number]

export interface TurnDonePayload {
  turn: number
  finish_reason: TurnFinishReason
  settlement: 'turn/end'
  /** dsh 原始结束原因（completed / aborted / error / max-tokens…），排障用，不参与枚举校验。 */
  reason: string
}

export interface UserQuestionResolvedPayload {
  question_id: string
  task_id: string
  status: 'ANSWERED' | 'CANCELLED' | 'EXPIRED'
  resolution_source: 'USER' | 'TIMEOUT_RECOMMENDED' | 'SYSTEM'
  selected_option_ids: string[]
  custom_answer: string | null
  answer_ref: string | null
  resolved_at: number | null
  resolved_by: string | null
  used_recommendation: boolean
  recommendation_reason: string | null
  expires_at: number | null
}

export interface InteractionModeChangedPayload {
  /** 会话级切换（还没有任务）时为 null。 */
  task_id: string | null
  from_mode: 'MINIMAL' | 'PLAN' | 'EXECUTE'
  to_mode: 'MINIMAL' | 'PLAN' | 'EXECUTE'
  reason: string
}

export interface PlanApprovedPayload {
  task_id: string
  approved_plan_version: number
  approved_contract_version: number
  approved_by: string
  approved_at: number
}

export interface MemoryAssetStateChangedPayload {
  asset_kind: 'PREFERENCE' | 'CORRECTION' | 'WORKFLOW'
  asset_id: string
  version: number
  from_state: string | null
  to_state: string
  actor: 'USER' | 'SYSTEM'
  reason: string
}

export interface ScenarioConfigChangedPayload {
  scenario_id: string
  scenario_version: number
  workspace_id?: string | null
  workspace_version?: number | null
  actor: 'USER' | 'SYSTEM'
  reason: string
}

export interface PolicyEscalatedPayload {
  task_id: string
  run_id: string
  from_mode: string
  to_mode: string
  reason: string
}

export interface PolicySnapshotChangedPayload {
  task_id: string
  from_policy_snapshot_id?: string | null
  to_policy_snapshot_id: string
  successor_run_id?: string | null
  reason: string
}

export interface BusinessEventPayloadMap {
  COST_UPDATE: CostUpdatePayload
  MODEL_FALLBACK: ModelFallbackPayload
  CIRCUIT_BREAK: CircuitBreakPayload
  TOOL_CALL: ToolCallPayload
  TOOL_RESULT: ToolResultPayload
  PLAN_REVISED: PlanRevisedPayload
  USER_QUESTION: UserQuestionPayload
  TASK_CHECKLIST_UPDATE: TaskChecklistUpdatePayload
  HUMAN_INPUT_REQUIRED: HumanInputRequiredPayload
  USER_QUESTION_RESOLVED: UserQuestionResolvedPayload
  INTERACTION_MODE_CHANGED: InteractionModeChangedPayload
  PLAN_APPROVED: PlanApprovedPayload
  MEMORY_ASSET_STATE_CHANGED: MemoryAssetStateChangedPayload
  SCENARIO_CONFIG_CHANGED: ScenarioConfigChangedPayload
  POLICY_ESCALATED: PolicyEscalatedPayload
  POLICY_SNAPSHOT_CHANGED: PolicySnapshotChangedPayload
  EVIDENCE_CONFLICT: EvidenceConflictPayload
  TURN_DONE: TurnDonePayload
  TASK_STATE_CHANGED: TaskStateChangedPayload
}

export interface EvidenceConflictPayload {
  conflict_id: string
  task_id: string
  run_id?: string | null
  claim: string
  source_refs: string[]
  differences: string[]
  verification_attempted: string[]
  decision_impact: string
  recommended_action?: string | null
  status: 'OPEN' | 'RESOLVED' | 'UNRESOLVED'
  resolution_ref?: string | null
  created_at: number
  resolved_at?: number | null
}

export interface PayloadValidation {
  ok: boolean
  errors: string[]
}

/**
 * 业务事件 payload 的**运行时**校验（TS 类型不拦 wire 上的任何东西）。
 *
 * 纪律：一次返回全部错误（排错友好）；只校验形状与闭集枚举，不校验业务真假
 * （「这条熔断原因是否属实」归域层事实）。广播前调用：非法 payload 丢弃 + 计数，
 * 不阻断执行主链（事件是旁路，见任务卡 §3）。
 */
export function validateEventPayload(type: string, payload: unknown): PayloadValidation {
  const errors: string[] = []
  if (!isPlainObject(payload)) return { ok: false, errors: [`${type} 的 payload 必须是对象`] }
  const text = (field: string, options: { nullable?: boolean; nonEmpty?: boolean } = {}): void => {
    const value = payload[field]
    if (value === null && options.nullable === true) return
    if (typeof value !== 'string') {
      errors.push(`${type}.${field} 必须是字符串${options.nullable === true ? '或 null' : ''}`)
      return
    }
    if (options.nonEmpty !== false && value.length === 0) errors.push(`${type}.${field} 必须是非空字符串`)
  }
  const integer = (field: string, options: { nullable?: boolean } = {}): void => {
    const value = payload[field]
    if (value === null && options.nullable === true) return
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      errors.push(`${type}.${field} 必须是整数${options.nullable === true ? '或 null' : ''}`)
    }
  }
  const record = (field: string): void => {
    if (!isPlainObject(payload[field])) errors.push(`${type}.${field} 必须是对象`)
  }
  const boolean = (field: string): void => {
    if (typeof payload[field] !== 'boolean') errors.push(`${type}.${field} 必须是布尔值`)
  }
  const array = (field: string): void => {
    if (!Array.isArray(payload[field])) errors.push(`${type}.${field} 必须是数组`)
  }

  switch (type) {
    case 'COST_UPDATE':
      text('task_id', { nullable: true })
      integer('total_tokens', { nullable: true })
      if (payload.est_cost !== null && typeof payload.est_cost !== 'number') {
        errors.push('COST_UPDATE.est_cost 必须是数字或 null')
      }
      if (!['exact', 'estimated', 'unavailable'].includes(String(payload.cost_confidence))) {
        errors.push('COST_UPDATE.cost_confidence 必须是 exact / estimated / unavailable')
      }
      record('usage_snapshot')
      break
    case 'MODEL_FALLBACK':
      text('task_id', { nullable: true })
      text('from')
      text('to')
      text('reason')
      break
    case 'CIRCUIT_BREAK':
      text('task_id', { nullable: true })
      text('reason')
      record('usage_snapshot')
      break
    case 'TOOL_CALL':
      text('call_id')
      text('tool')
      text('args_digest')
      if (payload.task_id !== undefined && payload.task_id !== null && typeof payload.task_id !== 'string') {
        errors.push('TOOL_CALL.task_id 必须是字符串 / null（可省略）')
      }
      if (payload.replayed !== undefined && typeof payload.replayed !== 'boolean') {
        errors.push('TOOL_CALL.replayed 必须是布尔值（可省略）')
      }
      break
    case 'TOOL_RESULT': {
      text('call_id')
      const card = payload.card
      if (!isPlainObject(card)) {
        errors.push('TOOL_RESULT.card 必须是对象')
        break
      }
      for (const field of ['projection_id', 'schema_version', 'run_id', 'step_id', 'tool_call_id', 'trust_level', 'task_id', 'step_executed']) {
        if (typeof card[field] !== 'string' || (card[field] as string).length === 0) {
          errors.push(`TOOL_RESULT.card.${field} 必须是非空字符串`)
        }
      }
      if (typeof card.summary !== 'string') errors.push('TOOL_RESULT.card.summary 必须是字符串')
      if (card.exit_code !== null && !Number.isInteger(card.exit_code)) {
        errors.push('TOOL_RESULT.card.exit_code 必须是整数或 null')
      }
      if (!Number.isInteger(card.execution_time_ms)) errors.push('TOOL_RESULT.card.execution_time_ms 必须是整数')
      if (!Array.isArray(card.key_findings)) errors.push('TOOL_RESULT.card.key_findings 必须是数组')
      if (card.scope !== undefined && card.scope !== 'session') {
        errors.push("TOOL_RESULT.card.scope 只允许 'session'（任务链工具应省略）")
      }
      if (payload.replayed !== undefined && typeof payload.replayed !== 'boolean') {
        errors.push('TOOL_RESULT.replayed 必须是布尔值（可省略）')
      }
      record('card')
      break
    }
    case 'PLAN_REVISED':
      text('task_id')
      text('revision_id')
      text('reason')
      integer('base_plan_version')
      integer('plan_version')
      array('operations')
      break
    case 'USER_QUESTION':
      for (const field of ['question_id', 'task_id', 'prompt', 'kind', 'status', 'timeout_action']) text(field)
      text('run_id', { nullable: true })
      text('fallback_if_unanswered', { nullable: true })
      text('recommendation_reason', { nullable: true })
      if (payload.verification_attempted !== null && !Array.isArray(payload.verification_attempted)) {
        errors.push('USER_QUESTION.verification_attempted 必须是数组或 null')
      }
      boolean('allow_custom')
      boolean('blocking')
      array('options')
      array('recommended_option_ids')
      integer('created_at')
      break
    case 'TASK_CHECKLIST_UPDATE':
      text('task_id')
      text('title')
      text('overall_status')
      integer('task_version')
      integer('contract_version')
      integer('plan_version')
      array('steps')
      break
    case 'HUMAN_INPUT_REQUIRED': {
      text('task_id')
      text('prompt')
      if (payload.kind !== undefined
        && !['HUMAN_VERIFICATION', 'AUTHORIZATION', 'TASK_PAUSED', 'USER_QUESTION'].includes(String(payload.kind))) {
        errors.push('HUMAN_INPUT_REQUIRED.kind 必须是 HUMAN_VERIFICATION / AUTHORIZATION / TASK_PAUSED / USER_QUESTION')
      }
      if (payload.resolved !== undefined && typeof payload.resolved !== 'boolean') {
        errors.push('HUMAN_INPUT_REQUIRED.resolved 必须是布尔值')
      }
      if (payload.authorization !== undefined) {
        const authorization = payload.authorization as Record<string, unknown> | null
        if (typeof authorization !== 'object' || authorization === null || Array.isArray(authorization)) {
          errors.push('HUMAN_INPUT_REQUIRED.authorization 必须是对象')
        } else {
          for (const field of ['tool', 'action', 'resource', 'param_digest']) {
            if (typeof authorization[field] !== 'string' || (authorization[field] as string).length === 0) {
              errors.push(`HUMAN_INPUT_REQUIRED.authorization.${field} 必须是非空字符串`)
            }
          }
          if (authorization.audit_id !== undefined
            && authorization.audit_id !== null
            && typeof authorization.audit_id !== 'string') {
            errors.push('HUMAN_INPUT_REQUIRED.authorization.audit_id 必须是字符串或 null')
          }
          if (authorization.argv !== undefined
            && (!Array.isArray(authorization.argv) || authorization.argv.some((item) => typeof item !== 'string'))) {
            errors.push('HUMAN_INPUT_REQUIRED.authorization.argv 必须是字符串数组')
          }
        }
      }
      break
    }
    case 'USER_QUESTION_RESOLVED': {
      text('question_id')
      text('task_id')
      text('custom_answer', { nullable: true })
      text('answer_ref', { nullable: true })
      text('resolved_by', { nullable: true })
      text('recommendation_reason', { nullable: true })
      if (!['ANSWERED', 'CANCELLED', 'EXPIRED'].includes(String(payload.status))) {
        errors.push('USER_QUESTION_RESOLVED.status 必须是 ANSWERED / CANCELLED / EXPIRED')
      }
      if (!['USER', 'TIMEOUT_RECOMMENDED', 'SYSTEM'].includes(String(payload.resolution_source))) {
        errors.push('USER_QUESTION_RESOLVED.resolution_source 必须是 USER / TIMEOUT_RECOMMENDED / SYSTEM')
      }
      boolean('used_recommendation')
      array('selected_option_ids')
      if (payload.resolved_at !== null && !Number.isInteger(payload.resolved_at)) {
        errors.push('USER_QUESTION_RESOLVED.resolved_at 必须是整数或 null')
      }
      if (payload.expires_at !== null && !Number.isInteger(payload.expires_at)) {
        errors.push('USER_QUESTION_RESOLVED.expires_at 必须是整数或 null')
      }
      break
    }
    case 'INTERACTION_MODE_CHANGED':
      if (payload.task_id !== null && typeof payload.task_id !== 'string') {
        errors.push('INTERACTION_MODE_CHANGED.task_id 必须是字符串或 null')
      }
      text('reason')
      for (const field of ['from_mode', 'to_mode']) {
        if (!['MINIMAL', 'PLAN', 'EXECUTE'].includes(String(payload[field]))) {
          errors.push(`INTERACTION_MODE_CHANGED.${field} 必须是 MINIMAL / PLAN / EXECUTE`)
        }
      }
      break
    case 'PLAN_APPROVED':
      text('task_id')
      text('approved_by')
      integer('approved_plan_version')
      integer('approved_contract_version')
      integer('approved_at')
      break
    case 'SEARCH_REBUILD_STARTED':
      text('actor')
      integer('started_at')
      break
    case 'vault.state.changed': {
      text('actor')
      if (!['bind', 'unbind', 'sync', 'sync-failed', 'index-error'].includes(String(payload.reason))) {
        errors.push('vault.state.changed.reason 必须是 bind / unbind / sync / sync-failed / index-error')
      }
      if (payload.vault_id !== undefined) text('vault_id')
      break
    }
    case 'SEARCH_REBUILD_PROGRESS':
      text('actor')
      text('phase')
      for (const field of ['indexed_events', 'indexed_task_log_rows', 'indexed_artifact_files', 'registered_artifact_files']) {
        if (payload[field] !== undefined) integer(field)
      }
      break
    case 'SEARCH_REBUILD_COMPLETED':
      text('actor')
      integer('indexed_events')
      integer('indexed_task_log_rows')
      integer('indexed_artifact_files')
      integer('registered_artifact_files')
      integer('dropped')
      integer('duration_ms')
      break
    case 'MEMORY_ASSET_STATE_CHANGED':
      text('asset_id')
      text('to_state')
      text('reason')
      integer('version')
      if (payload.from_state !== null && typeof payload.from_state !== 'string') {
        errors.push('MEMORY_ASSET_STATE_CHANGED.from_state 必须是字符串或 null')
      }
      if (!['PREFERENCE', 'CORRECTION', 'WORKFLOW'].includes(String(payload.asset_kind))) {
        errors.push('MEMORY_ASSET_STATE_CHANGED.asset_kind 必须是 PREFERENCE / CORRECTION / WORKFLOW')
      }
      if (!['USER', 'SYSTEM'].includes(String(payload.actor))) {
        errors.push('MEMORY_ASSET_STATE_CHANGED.actor 必须是 USER / SYSTEM')
      }
      break
    case 'SCENARIO_CONFIG_CHANGED':
      text('scenario_id')
      text('reason')
      integer('scenario_version')
      if (payload.workspace_version !== undefined && payload.workspace_version !== null && !Number.isInteger(payload.workspace_version)) {
        errors.push('SCENARIO_CONFIG_CHANGED.workspace_version 必须是整数或 null（可省略）')
      }
      if (payload.workspace_id !== undefined && payload.workspace_id !== null && typeof payload.workspace_id !== 'string') {
        errors.push('SCENARIO_CONFIG_CHANGED.workspace_id 必须是字符串或 null（可省略）')
      }
      if (!['USER', 'SYSTEM'].includes(String(payload.actor))) {
        errors.push('SCENARIO_CONFIG_CHANGED.actor 必须是 USER / SYSTEM')
      }
      break
    case 'POLICY_ESCALATED':
      for (const field of ['task_id', 'run_id', 'from_mode', 'to_mode', 'reason']) text(field)
      break
    case 'POLICY_SNAPSHOT_CHANGED':
      text('task_id')
      text('to_policy_snapshot_id')
      text('reason')
      if (payload.from_policy_snapshot_id !== undefined
        && payload.from_policy_snapshot_id !== null
        && (typeof payload.from_policy_snapshot_id !== 'string' || payload.from_policy_snapshot_id.length === 0)) {
        errors.push('POLICY_SNAPSHOT_CHANGED.from_policy_snapshot_id 必须是非空字符串或 null（可省略）')
      }
      if (payload.successor_run_id !== undefined
        && payload.successor_run_id !== null
        && (typeof payload.successor_run_id !== 'string' || payload.successor_run_id.length === 0)) {
        errors.push('POLICY_SNAPSHOT_CHANGED.successor_run_id 必须是非空字符串或 null（可省略）')
      }
      break
    case 'TURN_DONE':
      integer('turn')
      if (!(TURN_FINISH_REASONS as readonly string[]).includes(String(payload.finish_reason))) {
        errors.push(`TURN_DONE.finish_reason 必须是 ${TURN_FINISH_REASONS.join(' / ')}`)
      }
      break
    case 'TASK_STATE_CHANGED':
      text('task_id')
      text('from')
      text('to')
      text('reason')
      integer('task_version')
      break
    case 'SCHEDULE_OCCURRENCE_CHANGED':
      // 冻结契约 §3：只带 key/version/status，不复制执行正文。
      text('occurrence_key')
      text('status')
      integer('version')
      break
    case 'NOTIFICATION_CHANGED':
      // 冻结契约 §6.3：只带 id/version/delivery_state，通知正文不进 session 日志。
      text('notification_id')
      integer('version')
      if (!['GENERATED', 'DELIVERED', 'FAILED'].includes(String(payload.delivery_state))) {
        errors.push('NOTIFICATION_CHANGED.delivery_state 必须是 GENERATED / DELIVERED / FAILED')
      }
      break
    case 'TASK_CLAIM_CHANGED':
      // 冻结契约 §8：只带 claim/task/session/status/version，不复制执行正文。
      text('claim_id')
      text('task_id')
      text('session_id')
      text('status')
      integer('version')
      break
    case 'WATCHDOG_TRIGGERED':
      // 冻结契约 §8：trigger_id / kind / status / report_id / version；不复制报告正文。
      text('trigger_id')
      text('kind')
      text('status')
      integer('version')
      if (payload.report_id !== undefined && payload.report_id !== null && typeof payload.report_id !== 'string') {
        errors.push('WATCHDOG_TRIGGERED.report_id 必须是字符串或 null（可省略）')
      }
      break
    case 'WATCHDOG_REPORT_CHANGED':
      text('report_id')
      text('status')
      integer('version')
      if (typeof payload.requires_action !== 'boolean' && !Number.isInteger(payload.requires_action)) {
        errors.push('WATCHDOG_REPORT_CHANGED.requires_action 必须是布尔值或整数')
      }
      break
    case 'EVIDENCE_CONFLICT': {
      text('conflict_id')
      text('task_id')
      text('claim')
      text('decision_impact')
      integer('created_at')
      for (const field of ['source_refs', 'differences', 'verification_attempted']) {
        const value = payload[field]
        if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
          errors.push(`EVIDENCE_CONFLICT.${field} 必须是字符串数组`)
        }
      }
      if (!['OPEN', 'RESOLVED', 'UNRESOLVED'].includes(String(payload.status))) {
        errors.push('EVIDENCE_CONFLICT.status 必须是 OPEN / RESOLVED / UNRESOLVED')
      }
      if (payload.run_id !== undefined && payload.run_id !== null && typeof payload.run_id !== 'string') {
        errors.push('EVIDENCE_CONFLICT.run_id 必须是字符串或 null（可省略）')
      }
      if (payload.recommended_action !== undefined
        && payload.recommended_action !== null
        && typeof payload.recommended_action !== 'string') {
        errors.push('EVIDENCE_CONFLICT.recommended_action 必须是字符串或 null（可省略）')
      }
      if (payload.resolution_ref !== undefined
        && payload.resolution_ref !== null
        && typeof payload.resolution_ref !== 'string') {
        errors.push('EVIDENCE_CONFLICT.resolution_ref 必须是字符串或 null（可省略）')
      }
      if (payload.resolved_at !== undefined && payload.resolved_at !== null && !Number.isInteger(payload.resolved_at)) {
        errors.push('EVIDENCE_CONFLICT.resolved_at 必须是整数或 null（可省略）')
      }
      if (payload.status !== 'OPEN' && (typeof payload.resolution_ref !== 'string' || payload.resolution_ref.length === 0)) {
        errors.push('EVIDENCE_CONFLICT 解决事件必须带非空 resolution_ref')
      }
      break
    }
    default:
      // 非业务事件（SESSION_UPDATED / 瞬态帧）不在本校验器范围内。
      break
  }
  return errors.length === 0 ? { ok: true, errors: [] } : { ok: false, errors }
}

/** `bus/protocol` 的返回：客户端开订阅前先问口径。 */
export interface ProtocolInfo {
  schemaVersion: string
  /** 未显式给 topic 时使用的默认主题。 */
  defaultTopic: string
  topics: string[]
  retention: 'none'
  commands: string[]
}

/** `bus/command` 的受理回执：语义结果走事件流，回执只说明「收没收到」。 */
export type CommandReceipt =
  | { accepted: true; deduplicated: boolean; result: Record<string, unknown> }
  | { accepted: false; error: { code: string; message: string } }

export interface Failure {
  code: string
  message: string
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: Failure }

/** `session:<id>`。 */
export function topicOf(sessionId: string): string {
  return `${TOPIC_PREFIX}${sessionId}`
}

/** `session:<id>` → `<id>`；不合规返回 undefined（调用方转成结构化错误）。 */
export function sessionIdOf(topic: string): string | undefined {
  if (!topic.startsWith(TOPIC_PREFIX)) return undefined
  const id = topic.slice(TOPIC_PREFIX.length)
  return id.length === 0 ? undefined : id
}

/** 主题校验：只接受本期唯一的 `session:` 形态。 */
export function parseTopic(value: unknown): Result<string> {
  if (typeof value !== 'string') {
    return { ok: false, error: { code: 'bus/topic-invalid', message: 'topic must be a string' } }
  }
  if (sessionIdOf(value) === undefined) {
    return { ok: false, error: { code: 'bus/topic-unknown', message: `topic ${JSON.stringify(value)} is not a session topic` } }
  }
  return { ok: true, value }
}

/** 命令校验：未知类型、缺 command_id、缺文本一律结构化拒绝，不抛。 */
export function parseClientCommand(value: unknown): Result<ClientCommand> {
  if (!isPlainObject(value)) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'command must be an object' } }
  }
  const commandId = value.command_id
  if (typeof commandId !== 'string' || commandId.length === 0) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'command_id must be a non-empty string' } }
  }
  if (value.type === 'USER_INTERRUPT') {
    // payload 可省略；只允许 `sessionId`（定向打断）。run_id 之类的参数一律拒绝——
    // 打断只作用于「该会话活跃的那一轮」，不接受指定历史轮 / 别的会话。
    let sessionId: string | undefined
    if (value.payload !== undefined) {
      if (!isPlainObject(value.payload)) {
        return { ok: false, error: { code: 'bus/command-invalid', message: 'USER_INTERRUPT payload 必须是对象（可省略）' } }
      }
      const extra = Object.keys(value.payload).filter((key) => key !== 'sessionId')
      if (extra.length > 0) {
        return {
          ok: false,
          error: {
            code: 'bus/command-invalid',
            message: `USER_INTERRUPT payload 只允许 sessionId：不接受 ${extra.join(' / ')} 等参数（打断只作用于该会话活跃轮）`,
          },
        }
      }
      const candidate = value.payload.sessionId
      if (candidate !== undefined) {
        if (typeof candidate !== 'string' || candidate.length === 0) {
          return {
            ok: false,
            error: { code: 'bus/command-invalid', message: 'USER_INTERRUPT payload.sessionId must be a non-empty string when present' },
          }
        }
        sessionId = candidate
      }
    }
    return {
      ok: true,
      value: {
        command_id: commandId,
        type: 'USER_INTERRUPT',
        payload: sessionId === undefined ? {} : { sessionId },
      },
    }
  }
  if (value.type !== 'HUMAN_INPUT') {
    return { ok: false, error: { code: 'bus/command-unsupported', message: `unsupported command type ${JSON.stringify(value.type ?? null)}` } }
  }
  if (!isPlainObject(value.payload)) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT requires a payload object' } }
  }
  const text = value.payload.text
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.text must be a non-empty string' } }
  }
  let replyTo: HumanInputReplyTo | undefined
  const raw = value.payload.replyTo
  if (raw !== undefined) {
    if (!isPlainObject(raw) || typeof raw.seq !== 'number' || !Number.isSafeInteger(raw.seq) || raw.seq < 0
      || !isReplyRole(raw.role)
      || (raw.snippet !== undefined && (typeof raw.snippet !== 'string' || truncateGraphemes(raw.snippet.trim(), 300) !== raw.snippet.trim()))
      || (raw.taskId !== undefined && (typeof raw.taskId !== 'string' || raw.taskId.trim().length > 128))) {
      return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.replyTo 无效' } }
    }
    replyTo = { seq: Math.max(0, raw.seq), role: raw.role }
    if (raw.snippet?.trim()) replyTo.snippet = raw.snippet.trim()
    if (raw.taskId?.trim()) replyTo.taskId = raw.taskId.trim()
  }
  const attachments = parseHumanInputAttachments(value.payload.attachments)
  if (!attachments.ok) return attachments
  const knowledgeRefs = parseKnowledgeRefs(value.payload.knowledgeRefs)
  if (!knowledgeRefs.ok) return knowledgeRefs
  const sessionId = value.payload.sessionId
  if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length === 0)) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.sessionId must be a non-empty string when present' } }
  }
  const rawOriginDeviceId = value.payload.originDeviceId
  if (rawOriginDeviceId !== undefined && (typeof rawOriginDeviceId !== 'string' || rawOriginDeviceId.trim().length === 0 || rawOriginDeviceId.trim().length > 128)) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.originDeviceId must be a non-empty string (<=128 chars) when present' } }
  }
  const originDeviceId = rawOriginDeviceId === undefined ? undefined : rawOriginDeviceId.trim()
  const rawOriginChannel = value.payload.originChannel
  if (rawOriginChannel !== undefined && rawOriginChannel !== 'web' && rawOriginChannel !== 'pwa' && rawOriginChannel !== 'feishu' && rawOriginChannel !== 'wecom' && rawOriginChannel !== 'weixin') {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.originChannel must be web | pwa | feishu | wecom | weixin' } }
  }
  const originChannel = rawOriginChannel
  return {
    ok: true,
    value: {
      command_id: commandId,
      type: 'HUMAN_INPUT',
      payload: {
        text,
        ...(replyTo === undefined ? {} : { replyTo }),
        // 归一化：空数组不落进 payload（同一语义只有一种形状，payload_hash 才稳定）。
        ...(attachments.value.length === 0 ? {} : { attachments: attachments.value }),
        ...(knowledgeRefs.value.length === 0 ? {} : { knowledgeRefs: knowledgeRefs.value }),
        ...(sessionId === undefined ? {} : { sessionId }),
        ...(originDeviceId === undefined ? {} : { originDeviceId }),
        ...(originChannel === undefined ? {} : { originChannel }),
      },
    },
  }
}

function parseHumanInputAttachments(value: unknown): Result<HumanInputAttachmentRef[]> {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value)) {
    return {
      ok: false,
      error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.attachments must be an array of { attachmentId }' },
    }
  }
  if (value.length > MAX_HUMAN_INPUT_ATTACHMENTS) {
    return {
      ok: false,
      error: {
        code: 'bus/command-invalid',
        message: `HUMAN_INPUT payload.attachments 最多 ${MAX_HUMAN_INPUT_ATTACHMENTS} 项（收到 ${value.length}）`,
      },
    }
  }
  const refs: HumanInputAttachmentRef[] = []
  for (const [index, entry] of value.entries()) {
    if (!isPlainObject(entry)) {
      return {
        ok: false,
        error: { code: 'bus/command-invalid', message: `HUMAN_INPUT payload.attachments[${index}] 必须是对象` },
      }
    }
    const attachmentId = entry.attachmentId
    if (typeof attachmentId !== 'string' || attachmentId.length === 0) {
      return {
        ok: false,
        error: {
          code: 'bus/command-invalid',
          message: `HUMAN_INPUT payload.attachments[${index}].attachmentId 必须是非空字符串`,
        },
      }
    }
    // 只保留 id：其余字段一律不进载荷（不让客户端塞原图或路径）。
    refs.push({ attachmentId })
  }
  return { ok: true, value: refs }
}

/**
 * K1：`knowledgeRefs` 形状校验（≤8；sourceRef 的 11 个字段逐个校验）。
 *
 * 只校验**形状与上限**：绑定是否存在 / 版本是否变化由 `vaultRead` 在发送 / 预览时判定
 * （那是绑定与磁盘事实，不在命令解析层猜）。
 */
export function parseKnowledgeRefs(value: unknown): Result<KnowledgeRef[]> {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value)) {
    return { ok: false, error: { code: 'bus/command-invalid', message: 'HUMAN_INPUT payload.knowledgeRefs 必须是数组' } }
  }
  if (value.length > MAX_HUMAN_INPUT_KNOWLEDGE_REFS) {
    return {
      ok: false,
      error: {
        code: 'bus/command-invalid',
        message: `HUMAN_INPUT payload.knowledgeRefs 最多 ${MAX_HUMAN_INPUT_KNOWLEDGE_REFS} 项（收到 ${value.length}）`,
      },
    }
  }
  const refs: KnowledgeRef[] = []
  for (const [index, entry] of value.entries()) {
    const failure = (message: string): { ok: false; error: { code: string; message: string } } => ({
      ok: false,
      error: { code: 'bus/command-invalid', message: `HUMAN_INPUT payload.knowledgeRefs[${index}] ${message}` },
    })
    if (!isPlainObject(entry)) return failure('必须是对象')
    if (typeof entry.displayTitle !== 'string' || entry.displayTitle.length === 0) return failure('displayTitle 必须是非空字符串')
    if (!isPlainObject(entry.sourceRef)) return failure('sourceRef 必须是对象')
    const ref = entry.sourceRef
    if (ref.sourceRefVersion !== 1) return failure('sourceRef.sourceRefVersion 必须是 1')
    for (const field of ['vaultId', 'relPath', 'sha256'] as const) {
      if (typeof ref[field] !== 'string' || String(ref[field]).length === 0) return failure(`sourceRef.${field} 必须是非空字符串`)
    }
    if (typeof ref.title !== 'string') return failure('sourceRef.title 必须是字符串')
    if (ref.chunkId !== null && typeof ref.chunkId !== 'string') return failure('sourceRef.chunkId 必须是字符串或 null')
    if (!Array.isArray(ref.headingPath) || ref.headingPath.some((item) => typeof item !== 'string')) {
      return failure('sourceRef.headingPath 必须是字符串数组')
    }
    if (typeof ref.snippet !== 'string') return failure('sourceRef.snippet 必须是字符串')
    for (const field of ['lineStart', 'lineEnd'] as const) {
      const number = ref[field]
      if (!Number.isInteger(number) || Number(number) < 1) return failure(`sourceRef.${field} 必须是正整数`)
    }
    if (Number(ref.lineEnd) < Number(ref.lineStart)) return failure('sourceRef.lineEnd 必须不小于 lineStart')
    if (!Number.isInteger(ref.mtimeMs) || Number(ref.mtimeMs) < 0) return failure('sourceRef.mtimeMs 必须是非负整数')
    if (entry.selectedRange !== undefined && entry.selectedRange !== null) {
      if (!isPlainObject(entry.selectedRange)) return failure('selectedRange 必须是对象')
      const range = entry.selectedRange
      for (const field of ['lineStart', 'lineEnd'] as const) {
        if (!Number.isInteger(range[field]) || Number(range[field]) < 1) return failure(`selectedRange.${field} 必须是正整数`)
      }
      if (Number(range.lineEnd) < Number(range.lineStart)) return failure('selectedRange.lineEnd 必须不小于 lineStart')
    }
    refs.push({
      sourceRef: {
        sourceRefVersion: 1,
        vaultId: String(ref.vaultId),
        relPath: String(ref.relPath),
        chunkId: ref.chunkId === null ? null : String(ref.chunkId),
        title: String(ref.title),
        headingPath: (ref.headingPath as unknown[]).map((item) => String(item)),
        lineStart: Number(ref.lineStart),
        lineEnd: Number(ref.lineEnd),
        mtimeMs: Number(ref.mtimeMs),
        sha256: String(ref.sha256),
        snippet: String(ref.snippet),
      },
      displayTitle: entry.displayTitle,
      ...(isPlainObject(entry.selectedRange)
        ? { selectedRange: { lineStart: Number(entry.selectedRange.lineStart), lineEnd: Number(entry.selectedRange.lineEnd) } }
        : {}),
    })
  }
  return { ok: true, value: refs }
}

/**
 * 只保留无损 JSON 数据：信封要过 gateway 的 `JSON.stringify` 与
 * `isRemoteJsonValue` 两道边界，session 事件里若出现 undefined / 类实例，
 * 在这里就地归一，而不是让整条流在 send 时炸掉。
 */
export function toWireJson<T>(value: T): unknown {
  const text = JSON.stringify(value)
  return text === undefined ? null : JSON.parse(text)
}

export interface EnvelopeInput {
  type: ServerEventType
  event_seq: number
  causation_id?: string | null
  payload: Record<string, unknown>
  /** 事件发生时间（毫秒）；默认取现在。 */
  timestamp?: number
  /** 测试可注入稳定 id。 */
  event_id?: string
}

/** 生成一条信封。字段顺序固定，缺省值显式写死（不靠 undefined 省略）。 */
export function buildEnvelope(input: EnvelopeInput): ServerEvent {
  return {
    event_id: input.event_id ?? newEventId(),
    event_seq: input.event_seq,
    schema_version: SCHEMA_VERSION,
    type: input.type,
    workspace_id: null,
    task_id: null,
    run_id: null,
    timestamp: new Date(input.timestamp ?? Date.now()).toISOString(),
    causation_id: input.causation_id ?? null,
    payload: input.payload,
  }
}

/** `evt_<随机>`。用 uuid 去连字符截断，够长且无碰撞风险可忽略。 */
export function newEventId(): string {
  return `evt_${randomHex()}`
}

/** `cmd_<随机>`（客户端与服务端探针共用同一生成规则）。 */
export function newCommandId(): string {
  return `cmd_${randomHex()}`
}

function randomHex(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value) as unknown
  return prototype === Object.prototype || prototype === null
}
