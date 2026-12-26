
export type InboxInputKind = 'USER_MESSAGE' | 'CONTROL'
export type InboxControlKind = 'CLEAR' | 'COMPACT'
export type InboxDelivery = 'STEER' | 'QUEUE'
export type InboxStatus = 'ADMITTED' | 'DELIVERED' | 'CANCELLED' | 'FAILED'

/** `bus/inboxList` 的单行视图（不暴露附件二进制；正文给可读文本）。 */
export interface InboxInputView {
  inputId: string
  sessionId: string
  kind: InboxInputKind
  controlKind: InboxControlKind | null
  delivery: InboxDelivery
  status: InboxStatus
  /** 普通消息正文（控制命令为空字符串）。 */
  text: string
  createdAt: number
  deliveredAt: number | null
  error: string | null
}

export interface InboxSubmitRequest {
  sessionId: string
  text: string
  /** 幂等键；网页命令路径缺省用 command_id。 */
  inputId?: string
  delivery?: InboxDelivery
  /** U1：用户已确认的结构化写入 pin（与 text 一起进队列；仅 USER_MESSAGE）。 */
  write?: InboxSubmitWriteInput
}

/**
 * U1 · 结构化写入 pin（wire 形状与 `session_inputs.payload.write` 同源）。
 *
 * 两条纪律：
 * 1. 表单提交必须带**机器可校验**的意图与所见版本，不能只发一句自然语言；
 * 2. 形状不合法一律降级为普通文本（不产生写入），绝不让半个 pin 进入执行面。
 */
export interface InboxSubmitWriteInput {
  path: string
  content: string
  intent: 'createIfAbsent' | 'replaceIfVersion'
  expectedSha256?: string
}

export interface InboxSubmitResponse {
  inputId: string
  sessionId: string
  status: InboxStatus
  delivery: InboxDelivery
  /** true = 命中同 id 同载荷的既有行（网络重试不应重复入队）。 */
  deduplicated: boolean
  /** true = 合并进一条 pending 控制命令。 */
  merged: boolean
  mergedInto?: string
}

export interface InboxCancelRequest {
  inputId: string
  reason?: string
}

export interface InboxReclassifyRequest {
  inputId: string
  delivery: InboxDelivery
}

export interface InboxMutationResponse {
  ok: boolean
  input: InboxInputView | null
  /** 被拒绝的真实原因（not-admitted = 已送达 / 已取消 / 已失败，不伪称撤回成功）。 */
  reason?: string
}

export interface InboxListRequest {
  sessionId: string
  limit?: number
  pendingOnly?: boolean
}

export interface InboxListResponse {
  generatedAt: number
  pending: InboxInputView[]
  recent: InboxInputView[]
}

/** `bus/sessionClear` / `bus/sessionCompact`：控制命令接纳回执（不是执行完成）。 */
export interface SessionControlRequest {
  sessionId: string
  inputId?: string
}

export interface SessionControlResponse {
  inputId: string
  sessionId: string
  controlKind: InboxControlKind
  status: InboxStatus
  deduplicated: boolean
  merged: boolean
  mergedInto?: string
}

export interface SessionContextBoundaryView {
  seq: number
  at: number
  clearedEventCount: number
}

export interface SessionContextCheckpointView {
  summarySeq: number
  at: number
  provider: string
  model: string
  shadowedRange: { start: number; end: number }
  shadowedEventCount: number
  usage: Record<string, unknown> | null
  artifactPath: string | null
  artifactSha256: string | null
  compressorVersion: string | null
  /** D4：压缩记录补全（来自 compaction_records；旧组合可能缺省）。 */
  triggerSource?: 'manual' | 'automatic' | null
  /** 被压缩输入的规范化哈希（可独立复算，用于核对记录与原文）。 */
  inputHash?: string | null
  /** 原文导出状态（export_failed 时 error 给原因，不伪造成功）。 */
  exportStatus?: 'exported' | 'export_failed' | null
  exportError?: string | null
}

/** 最近一次失败的压缩（失败不替换旧上下文；普通输入不被锁死）。 */
export interface SessionContextFailureView {
  inputId: string
  at: number
  error: string
}

export interface SessionContextStatusRequest {
  sessionId: string
}

export interface SessionContextStatusResponse {
  sessionId: string
  generatedAt: number
  boundary: SessionContextBoundaryView | null
  checkpoint: SessionContextCheckpointView | null
  pendingControls: number
  /** 未闭合的 compaction/start：崩溃残留，需要人工对账（不自动重放）。 */
  unmatchedCompactionStart: { seq: number; at: number } | null
  /** 最近一次失败的压缩（null = 没有失败记录 / 记录读面不可用）。 */
  lastFailure?: SessionContextFailureView | null
}

// ───────────── 第三阶段 D7：旁问 / 撤销重做（薄委托到 ctx.conversationCommands） ─────────────

/** `bus/sessionSideQuestion`：旁问基于当前上下文快照，独立只读请求（不写会话历史）。 */
export interface SessionSideQuestionRequest {
  sessionId: string
  question: string
}

export interface SessionSideQuestionUsageView {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  mark: string
}

export interface SessionSideQuestionResponse {
  ok: boolean
  requestId?: string
  answer?: string
  providerId?: string
  modelId?: string
  usage?: SessionSideQuestionUsageView | null
  /** 用量是否真的写进既有 usage_ledger（false 时 message 给真实原因，不伪造）。 */
  usageRecorded?: boolean
  code?: string
  message?: string
}

/** `bus/sessionUndo`：撤销最近一次纯对话输入；prompt 返回给输入器。 */
export interface SessionUndoRequest {
  sessionId: string
}

export interface SessionUndoResponse {
  ok: boolean
  /** 被撤销的用户输入（前端放回输入器；不是自动重发）。 */
  prompt?: string
  /** prompt 是安全回填版（不含展开的文件正文）；有截断时给中文说明。 */
  promptNote?: string
  targetSeq?: number
  markerSeq?: number
  removedCount?: number
  /** 拒绝时的中文原因（工具轮 / 活跃 Run / claim / 连续 undo 等）。 */
  code?: string
  message?: string
}

/** `bus/sessionRedo`：在未发送新输入前恢复最近一次 undo。 */
export interface SessionRedoRequest {
  sessionId: string
}

export interface SessionRedoResponse {
  ok: boolean
  restoredCount?: number
  code?: string
  message?: string
}

/** 控制命令词表：斜杠输入绝不作为普通提示词发给模型。 */
export const SESSION_CONTROL_COMMANDS = {
  clear: '/clear',
  compact: '/compact',
} as const

/** 解析一条**精确**控制命令（前后空白忽略；带参数一律不认，避免误吞普通消息）。 */
export function parseSessionControlCommand(text: string): InboxControlKind | undefined {
  const trimmed = text.trim()
  if (trimmed === SESSION_CONTROL_COMMANDS.clear) return 'CLEAR'
  if (trimmed === SESSION_CONTROL_COMMANDS.compact) return 'COMPACT'
  return undefined
}
