import { MODEL_FAILOVER_NOTICE_RECORD_TYPE, isModelFailoverNotice, type ModelFailoverNotice } from '../protocol/failover-contract.ts'
import { isReactionEmoji, USER_REACTION_RECORD_TYPE } from '@personal/bundle-assistant/reaction'
import { extractReplyQuoteFromContent, type ReplyQuoteMeta } from '@personal/event-bus/reply-quote'
import type { FollowFrame, ServerEvent, SnapshotFrame } from '@personal/event-bus/envelope'
import type { SessionContextMeterSnapshot } from '@personal/cost-metering/contract'
import { extractUploadedFilesFromContent, type FileAttachmentSummary } from '@personal/document-reader/context'
import type { AssistantScheduleNoticeKind, DispatchScheduleView as AssistantScheduleView } from '@personal/assistant-schedule/contract'
import { ASSISTANT_TASK_NOTICE_RECORD_TYPE, type AssistantTaskNoticePayload } from '@personal/assistant-tasks/contract'
import { ASSISTANT_SKILL_NOTICE_RECORD_TYPE, type SkillNoticePayload } from '../protocol/skill-contract.ts'
import { ASSISTANT_APPROVAL_RECORD_TYPE, MAIL_NOTICE_RECORD_TYPE, type ApprovalTicketView } from '@personal/assistant-connectors/contract'
import { isSessionFileFormat, type SessionFileView } from '@personal/session-files/contract'

export interface ScheduleNoticeView {
  kind: AssistantScheduleNoticeKind
  turn: number | null
  schedule: AssistantScheduleView
  seq: number
}

export interface SessionFileNoticeView {
  turn: number | null
  file: SessionFileView
  seq: number
}

/** 阶段 1a：对话里的后台长任务轻事件（dispatched 按 turn 挂回复下；result 按 seq 序插入消息流）。 */
export type BackgroundTaskNoticeView = AssistantTaskNoticePayload & {
  seq: number
}

/** 外部账户连接器第 1 拍：对话内智能分级审批卡片轻事件。 */
export interface ApprovalNoticeView {
  readonly ticket: ApprovalTicketView
  readonly seq: number
}


export type MessageRole = 'user' | 'assistant' | 'error'
export type MessageStatus = 'streaming' | 'settled' | 'error'

export interface MessageView {
  time?: number
  reasoning?: string
  replyTo?: ReplyQuoteMeta
  /** 稳定 key：持久消息 `m:<seq>`，流式行 `s:<turn>`（见 `rowsOf`）。 */
  key: string
  role: MessageRole
  text: string
  status: MessageStatus
  /** 持久事件的 seq；瞬态错误卡片没有。 */
  seq?: number
  turn?: number
  /** 仅错误卡片：结构化的 code/message。 */
  error?: { code: string; message: string }
  skillNotice?: SkillNoticePayload
  sourceKind?: string
  /** 定时来源的触发类型（SCHEDULED / MANUAL_TEST）；非定时来源为 undefined。 */
  triggerKind?: 'SCHEDULED' | 'MANUAL_TEST'
  memoryNotices?: MemoryNoticeView[]
  /** 图片只保存附件引用，显示时再按会话加载。 */
  imageAttachments?: readonly { attachmentId: string; mediaType?: string; bytes?: number }[]
  fileAttachments?: readonly FileAttachmentSummary[]
  visionProxyImageCount?: number
  modelFailover?: ModelFailoverNotice
}

export interface VisionProxyNoticeView {
  imageCount: number
  turn?: number
}

export interface MemoryNoticeView {
  kind: 'recalled' | 'saved' | 'updated' | 'forgotten' | 'promoted'
  items: Array<{
    id: string
    content: string
    category: string
    pinned?: boolean
    /** 该条是「更新」时被替代的旧记忆 id（撤销要连旧条一起恢复）。 */
    replacesId?: string | null
  }>
  /** 服务端绑定的真实轮次（与助手消息 `data.turn` 同源；旧记录可能没有）。 */
  turn?: number
}

/**
 * 进行中的一轮：`text` 是**已展示的连续文本**。
 *
 * - 实时：从空串开始，每条 CONTENT_DELTA 追加；
 * - 重连：以快照 `inFlight.text` 为起点，之后到达的增量**接着追加**
 *   （R1 修订后增量即收即发、不再整段重放，所以不存在「重放导致的重复」）。
 *
 * 两条路径共用「追加」这一条规则——这正是 V6 对拍仍然成立的原因。
 */
export interface StreamingView {
  turn: number
  text: string
}

/** 持久 seq 出现缺口：容器据此标记断线并强制重连（不自行修补）。 */
export interface SeqGap {
  expected: number
  received: number
}

export interface TerminalView {
  callId: string
  taskId: string | null
  stdout: string
  stderr: string
  /** 已接收的最后一个 chunk_seq（per stream）；用于去重与顺序判断。 */
  stdoutSeq: number
  stderrSeq: number
  truncated: boolean
  /** 服务端广播的缺口区间（有 rawLogPath 时可一键补拉）。 */
  gap: { fromSeq: number; toSeq: number; rawLogPath: string | null } | null
  /** 补拉成功后的标记（本地视图已被磁盘原文替换）。 */
  repaired: boolean
}

export interface HumanGateView {
  taskId: string
  kind: 'HUMAN_VERIFICATION' | 'AUTHORIZATION' | 'TASK_PAUSED' | 'USER_QUESTION'
  prompt: string
  authorization?: {
    tool: string
    action: string
    resource: string
    paramDigest: string
    auditId: string | null
    /** P2-4：具体命令 / 调用摘要（知情同意）。 */
    argv: string[]
    /**
     * K2（2026-11-12）：授权 payload 里的**字符串型**附加字段（字段可能存在）。
     * 后端若附写入预览（targetText / replacementText / content 等），这里原样透传；
     * 缺省 = 后端没给，授权卡不渲染预览块。本层不做任何权限判定。
     */
    writePreview?: Record<string, string>
  }
}

/** COST_UPDATE 的最小投影（状态条显示最近一次任务的用量 / 估算费用）。 */
export interface CostView {
  taskId: string | null
  totalTokens: number | null
  estCost: number | null
  confidence: 'exact' | 'estimated' | 'unavailable'
}

/**
 * 工具活动事实（D1）：会话 `tool/call` + `tool/result` 的同一条事件投影，
 * **不是第二事实源**。保留 turn / seq / 原始参数 / 结果文本，供 UI 派生
 * `ToolActivityView`（动作摘要、脱敏资源、状态、错误）。
 */
export type ToolActivityStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'CANCELLED'

export interface ToolActivityFact {
  callId: string
  /** 最近一次相关事件的持久 seq（调用或结果）。 */
  seq: number
  turn: number | null
  name: string
  /**
   * FILE-DIFF-RECALL-01：这条活动归属的任务（信封 `task_id` / 事件 `data.task_id`）。
   * 重载后据此把重建的写入事实归到**它自己的任务**，不借用「当前会话最近任务」。
   * 没有事实时 null / 省略（调用方再退回会话任务投影；旧夹具不必补字段）。
   */
  taskId?: string | null
  /** 模型给的原始参数 JSON 字符串（不可信；UI 展示前必须脱敏 / 截断）。 */
  arguments: string
  status: ToolActivityStatus
  /** 结果文本（成功后用于摘要，失败后用于错误摘要）。 */
  resultText?: string
  /** 失败原因（`tool/result.data.error.reason`）。 */
  errorReason?: string
  /** 原始日志指针（有事实才带；没有就不编）。 */
  rawLogRef?: string
  /** 结果事件的 seq（用于区分「还在跑」与「已结算」）。 */
  finishedSeq?: number
}

/** 最近一轮的权威结束事实（TURN_DONE；瞬态事件，快照不含）。 */
export interface TurnDoneFact {
  /** 本轮因果根 seq（= 触发轮的 user/message seq）。 */
  seq: number
  turn: number | null
  finishReason: string
}

export interface ChatState {
  reactionsByUserSeq: Record<number, { emoji: string; live: boolean }>
  messages: MessageView[]
  pendingMemoryNotices: MemoryNoticeView[]
  pendingVisionProxyNotices: VisionProxyNoticeView[]
  pendingModelFailovers: ModelFailoverNotice[]
  scheduleNotices: ScheduleNoticeView[]
  fileNotices: SessionFileNoticeView[]
  /** 阶段 1a：本对话的后台长任务状态与结果轻事件。 */
  backgroundTaskNotices: BackgroundTaskNoticeView[]
  /** 外部账户连接器第 1 拍：本对话内的审批确认卡片。 */
  approvalNotices: ApprovalNoticeView[]
  /**
   * D7：redo 为模型上下文重建的副本 seq（网页不重复展示；历史原文仍在）。
   * 由 `plugin:personal/conversation-redo` 记录写入，快照重放时同样生效。
   */
  suppressedMessageSeqs: number[]
  streaming: StreamingView | null
  /** 已接受的最后一个持久 seq；空状态为 -1（session 的第一条事件 seq 是 0）。 */
  lastSeq: number
  /**
   * 当前是否有一轮真的在跑（D1）：user/message 置 true，TURN_DONE / ERROR 置 false；
   * 快照以 `inFlight` 是否存在为准（运行时事实）。它区分「等待模型」与
   * 「这一轮早就结束了、只是没有 assistant 正文」——不靠猜。
   */
  turnActive: boolean
  /** 最近一轮结束事实（TURN_DONE 的 finish_reason；用于「已停止」等展示）。 */
  turnDone: TurnDoneFact | null
  /** 工具活动事实（最近 100 条；更早的由 toolActivitiesDropped 计数）。 */
  toolActivities: ToolActivityFact[]
  toolActivitiesDropped: number
  gap: SeqGap | null
  pending: Record<number, ServerEvent>
  /** 快照告知的主题；协议发现阶段为 null。 */
  topic: string | null
  schemaVersion: string | null
  tools: ToolView[]
  /** 因 200 条上限被丢弃的旧条目数（>0 时终端条显示「更早已省略」）。 */
  toolsDropped: number
  toolCalls: Record<string, { name: string; argsSummary: string; resultSeen?: boolean }>
  /**
   * FILE-DIFF-RECALL-01：领域 callId → 任务 id（来自既有 `TOOL_CALL` / `TOOL_RESULT`
   * 业务事件的 `task_id`）。会话 `tool/result` 信封本身没有任务归属（信封字段恒 null），
   * 但它的渲染文本带 `call: <领域 callId>`；重载后用这张既有事实表把写入归到自己的任务。
   */
  toolCallTasks: Record<string, string>
  terminals: TerminalView[]
  /** 因 50 条上限被丢弃的终端流条数。 */
  terminalsDropped: number
  /** 思考尾部滚动窗口（最近 ~400 字符；REASONING_DELTA 瞬态累积，TURN_DONE 清空）。 */
  reasoning: string
  reasoningDetail?: string
  reasoningTurn: number | null
  humanGates: Record<string, HumanGateView>
  taskStatuses: Record<string, string>
  cost: CostView | null
  sessionMeter: SessionContextMeterSnapshot | null
  notificationSignal: number
  scheduleSignal: number
  claimSignal: number
  watchdogSignal: number
  memorySignal: number
  governanceSignal: number
}

/** 终端条的一行（工具结果）。 */
export interface ToolView {
  /** 稳定 key：`t:<seq>`（同一 seq 的 tool/result 只会有一条）。 */
  key: string
  callId: string
  name: string
  /** argv / 参数摘要（一行，供筛选与「最近工具活动」使用）。 */
  argsSummary: string
  /** 渲染文本（`message.content` 的 text part 拼接；UI 侧再按 4000 字符截断显示）。 */
  text: string
  status: 'ok' | 'error'
  /** 会话事件时间（毫秒）。 */
  time: number
}

export function createEmptyChatState(): ChatState {
  return {
    messages: [],
    reactionsByUserSeq: {},
    pendingMemoryNotices: [],
    pendingVisionProxyNotices: [],
    pendingModelFailovers: [],
    scheduleNotices: [],
    fileNotices: [],
    backgroundTaskNotices: [],
    approvalNotices: [],
    suppressedMessageSeqs: [],
    streaming: null,
    lastSeq: -1,
    turnActive: false,
    turnDone: null,
    toolActivities: [],
    toolActivitiesDropped: 0,
    gap: null,
    pending: {},
    topic: null,
    schemaVersion: null,
    tools: [],
    toolsDropped: 0,
    toolCalls: {},
    toolCallTasks: {},
    terminals: [],
    terminalsDropped: 0,
    reasoning: '',
    reasoningTurn: null,
    humanGates: {},
    taskStatuses: {},
    cost: null,
    sessionMeter: null,
    notificationSignal: 0,
    scheduleSignal: 0,
    claimSignal: 0,
    watchdogSignal: 0,
    memorySignal: 0,
    governanceSignal: 0,
  }
}

/** 现在展示的流式文本。 */
export function streamingText(streaming: StreamingView): string {
  return streaming.text
}

/**
 * 渲染列表 = 已落定消息 + 进行中的那一行。
 * 没有流式时直接返回 `state.messages`（引用稳定，虚拟列表不会白算）。
 */
export function rowsOf(state: ChatState): MessageView[] {
  const streaming = state.streaming
  if (streaming === null) {
    // TURN_DONE 会清空 reasoning，所以落定后这一行自动消失。
    if (state.reasoning.length === 0 || state.reasoningTurn === null) return state.messages
    return [
      ...state.messages,
      { key: `s:${state.reasoningTurn}`, role: 'assistant', text: '', status: 'streaming', turn: state.reasoningTurn },
    ]
  }
  return [
    ...state.messages,
    {
      key: `s:${streaming.turn}`,
      role: 'assistant',
      text: streamingText(streaming),
      status: 'streaming',
      turn: streaming.turn,
    },
  ]
}

export function formatSettled(text: string): string {
  return text
}

/** 单帧折叠：唯一的实时入口。 */
export function applyFrame(state: ChatState, frame: FollowFrame): ChatState {
  switch (frame.kind) {
    case 'snapshot':
      return foldSnapshot(frame)
    case 'event':
      return applyEnvelope(state, frame.envelope, true)
    case 'delta':
      return applyEnvelope(state, frame.envelope, false)
    default:
      return state
  }
}

/** 快照 → 全新状态：与实时折叠走同一个 `applyEnvelope`。 */
export function foldSnapshot(frame: SnapshotFrame): ChatState {
  let state: ChatState = {
    ...createEmptyChatState(),
    topic: frame.topic,
    schemaVersion: frame.schemaVersion,
  }
  for (const envelope of frame.events) state = applyEnvelope(state, envelope, true)
  // 快照折叠产生全新对象，回放的角标不播入场动画。
  for (const item of Object.values(state.reactionsByUserSeq)) item.live = false
  if (frame.inFlight !== undefined) {
    state = { ...state, streaming: { turn: frame.inFlight.turn, text: frame.inFlight.text }, turnActive: true }
  }
  /**
   * D1：快照是「运行时当前有没有在途轮」的权威面。历史事件会把 turnActive 推成 true，
   * 但快照没有 `inFlight` 就表示此刻没有在跑的轮——不能被一条没有正文的历史 user 消息
   * 误导成「一直在等待模型」。
   */
  if (frame.inFlight === undefined && state.turnActive && state.streaming === null) {
    state = { ...state, turnActive: false }
  }
  return state
}

function applyEnvelope(state: ChatState, envelope: ServerEvent, persistent: boolean): ChatState {
  if (!persistent) return applyEnvelopePayload(state, envelope)
  const seq = envelope.event_seq
  if (seq <= state.lastSeq) return state
  if (seq !== state.lastSeq + 1) {
    if (Object.keys(state.pending).length >= MAX_PENDING_EVENTS) {
      const gap = state.gap ?? { expected: state.lastSeq + 1, received: seq }
      // 清除条件语义不变（仍要求 lastSeq 追上 received）；这里只保证「被丢的更大 seq」不会
      // 从 received 里消失，让补拉继续直到把尾帧也取回来。
      return { ...state, gap: { expected: gap.expected, received: Math.max(gap.received, seq) } }
    }
    return {
      ...state,
      gap: state.gap ?? { expected: state.lastSeq + 1, received: seq },
      pending: { ...state.pending, [seq]: envelope },
    }
  }
  let next = applyEnvelopePayload({ ...state, lastSeq: seq }, envelope)
  // 排空紧邻的缓冲帧（整数键按升序枚举，天然按 seq 处理）。
  while (true) {
    const candidate = next.pending[next.lastSeq + 1]
    if (candidate === undefined) break
    const rest = { ...next.pending }
    delete rest[next.lastSeq + 1]
    next = applyEnvelopePayload({ ...next, lastSeq: candidate.event_seq, pending: rest }, candidate)
  }
  next = reconcileGap(next)
  return next
}

/** 缺口状态与缓冲对齐：排空到 received 且无残留 → 清 gap；仍有洞 → 记录新的首见。 */
function reconcileGap(state: ChatState): ChatState {
  if (state.gap === null) return state
  const pendingSeqs = Object.keys(state.pending).map(Number)
  if (pendingSeqs.length === 0) {
    return state.lastSeq >= state.gap.received ? { ...state, gap: null } : state
  }
  const nextSeq = Math.min(...pendingSeqs)
  if (nextSeq > state.lastSeq + 1) {
    return { ...state, gap: { expected: state.lastSeq + 1, received: nextSeq } }
  }
  return state
}

/** 乱序缓冲上限：正常缺口只有几帧；超过说明补拉失效，交给重连兜底。 */
export const MAX_PENDING_EVENTS = 2_000

function applyEnvelopePayload(state: ChatState, envelope: ServerEvent): ChatState {
  switch (envelope.type) {
    case 'SESSION_UPDATED':
      return applySessionUpdated(state, envelope)
    case 'CONTENT_DELTA':
      return applyContentDelta(state, envelope)
    case 'REASONING_DELTA':
      return applyReasoningDelta(state, envelope)
    case 'TURN_DONE':
      return applyTurnDone(state, envelope)
    case 'ERROR':
      return applyError(state, envelope)
    case 'TERMINAL_STDOUT':
      return applyTerminalStdout(state, envelope)
    case 'TERMINAL_GAP':
      return applyTerminalGap(state, envelope)
    case 'TASK_STATE_CHANGED':
      return applyTaskStateChanged(state, envelope)
    case 'TOOL_CALL':
      return applyToolCall(state, envelope)
    case 'TOOL_RESULT':
      return applyToolResult(state, envelope)
    case 'TASK_CHECKLIST_UPDATE':
      return applyTaskChecklist(state, envelope)
    case 'HUMAN_INPUT_REQUIRED':
      return applyHumanInputRequired(state, envelope)
    case 'COST_UPDATE':
      return applyCostUpdate(state, envelope)
    case 'NOTIFICATION_CHANGED':
      return { ...state, notificationSignal: state.notificationSignal + 1 }
    case 'MEMORY_ASSET_STATE_CHANGED':
      return { ...state, memorySignal: state.memorySignal + 1 }
    case 'SCHEDULE_OCCURRENCE_CHANGED':
      return { ...state, scheduleSignal: state.scheduleSignal + 1 }
    case 'TASK_CLAIM_CHANGED':
      return { ...state, claimSignal: state.claimSignal + 1 }
    case 'WATCHDOG_TRIGGERED':
    case 'WATCHDOG_REPORT_CHANGED':
      return { ...state, watchdogSignal: state.watchdogSignal + 1 }
    default:
      return state
  }
}

/** 任务状态更新 + 清掉不再适用的等待卡片。 */
function withTaskStatus(state: ChatState, taskId: string, status: string): ChatState {
  const taskStatuses = { ...state.taskStatuses, [taskId]: status }
  if (status === 'WAITING_HUMAN' || state.humanGates[taskId] === undefined) {
    return { ...state, taskStatuses }
  }
  const humanGates = { ...state.humanGates }
  delete humanGates[taskId]
  return { ...state, taskStatuses, humanGates }
}

function applyTaskStateChanged(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { task_id?: unknown; to?: unknown }
  const taskId = typeof payload.task_id === 'string' ? payload.task_id : ''
  if (taskId.length === 0) return state
  const to = typeof payload.to === 'string' ? payload.to : ''
  return to.length === 0 ? state : withTaskStatus(state, taskId, to)
}

function applyTaskChecklist(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { task_id?: unknown; overall_status?: unknown }
  const taskId = typeof payload.task_id === 'string' ? payload.task_id : ''
  const status = typeof payload.overall_status === 'string' ? payload.overall_status : ''
  if (taskId.length === 0 || status.length === 0) return state
  return withTaskStatus(state, taskId, status)
}

function applyHumanInputRequired(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as {
    task_id?: unknown
    prompt?: unknown
    kind?: unknown
    resolved?: unknown
    authorization?: unknown
  }
  const taskId = typeof payload.task_id === 'string' ? payload.task_id : ''
  if (taskId.length === 0) return state
  if (payload.resolved === true) {
    if (state.humanGates[taskId] === undefined) return state
    const next = { ...state.humanGates }
    delete next[taskId]
    return { ...state, humanGates: next }
  }
  // 快照重放：之后已经有 RUNNING / COMPLETED 的持久状态 → 这张是过期卡片，不再弹出。
  const knownStatus = state.taskStatuses[taskId]
  if (knownStatus !== undefined && knownStatus !== 'WAITING_HUMAN') return state
  const kind = payload.kind === 'AUTHORIZATION' || payload.kind === 'HUMAN_VERIFICATION' || payload.kind === 'USER_QUESTION'
    ? payload.kind
    : 'TASK_PAUSED'
  const authorization = payload.authorization as Record<string, unknown> | undefined
  const gate: HumanGateView = {
    taskId,
    kind,
    prompt: typeof payload.prompt === 'string' ? payload.prompt : '任务在等人工处理',
    ...(authorization === undefined || typeof authorization !== 'object' || authorization === null
      ? {}
      : {
          authorization: {
            tool: String(authorization.tool ?? ''),
            action: String(authorization.action ?? ''),
            resource: String(authorization.resource ?? ''),
            paramDigest: String(authorization.param_digest ?? ''),
            auditId: typeof authorization.audit_id === 'string' ? authorization.audit_id : null,
            argv: Array.isArray(authorization.argv) ? authorization.argv.map(String) : [],
            ...(writePreviewOfAuthorization(authorization) === undefined
              ? {}
              : { writePreview: writePreviewOfAuthorization(authorization) }),
          },
        }),
  }
  return { ...state, humanGates: { ...state.humanGates, [taskId]: gate } }
}

/**
 * K2：把授权 payload 的字符串型附加字段透传给授权卡（字段可能存在——不存在就不加）。
 *
 * `DecisionItemAuthorization` 没有自由 payload 字段，而 live gate 的事件 payload 可能带
 * `targetText` / `replacementText` / `content` 等预览；这里只挑字符串、跳过已知身份字段，
 * 解析与截断归 `vault-write.ts`（纯函数），本层不做权限判定、不补默认值。
 */
function writePreviewOfAuthorization(authorization: Record<string, unknown>): Record<string, string> | undefined {
  const KNOWN_IDENTITY_KEYS = new Set(['tool', 'action', 'resource', 'param_digest', 'audit_id'])
  const preview: Record<string, string> = {}
  const sources: unknown[] = [authorization]
  for (const key of ['preview', 'write_preview', 'writePreview'] as const) {
    const nested = authorization[key]
    if (typeof nested === 'object' && nested !== null && !Array.isArray(nested)) sources.push(nested)
  }
  for (const source of sources) {
    if (typeof source !== 'object' || source === null) continue
    for (const [key, value] of Object.entries(source as Record<string, unknown>)) {
      if (typeof value !== 'string' || value.length === 0) continue
      if (KNOWN_IDENTITY_KEYS.has(key)) continue
      if (preview[key] === undefined) preview[key] = value
    }
  }
  return Object.keys(preview).length === 0 ? undefined : preview
}

function applyCostUpdate(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as {
    task_id?: unknown
    total_tokens?: unknown
    est_cost?: unknown
    cost_confidence?: unknown
    usage_snapshot?: Record<string, unknown>
  }
  const confidence = payload.cost_confidence === 'exact' || payload.cost_confidence === 'estimated'
    ? payload.cost_confidence
    : 'unavailable'
  const rawMeter = payload.usage_snapshot?.session_meter
  const hasMeter = isSessionMeterSnapshot(rawMeter)
  const sessionMeter = hasMeter
    ? (
        rawMeter.repliesPartial === true
        && state.sessionMeter !== null
        && state.sessionMeter.sessionId === rawMeter.sessionId
          ? {
              ...rawMeter,
              repliesByTurn: {
                ...state.sessionMeter.repliesByTurn,
                ...rawMeter.repliesByTurn,
              },
            }
          : rawMeter
      )
    : state.sessionMeter
  const incomingTaskId = typeof payload.task_id === 'string' ? payload.task_id : null
  const isSessionOnlyMeterUpdate = hasMeter
    && incomingTaskId === null
    && payload.est_cost === null
    && confidence === 'unavailable'
    && state.cost !== null
    && state.cost.taskId !== null
  return {
    ...state,
    cost: isSessionOnlyMeterUpdate
      ? state.cost
      : {
          taskId: incomingTaskId,
          totalTokens: typeof payload.total_tokens === 'number' ? payload.total_tokens : null,
          estCost: typeof payload.est_cost === 'number' ? payload.est_cost : null,
          confidence,
        },
    sessionMeter,
  }
}

function isSessionMeterSnapshot(value: unknown): value is SessionContextMeterSnapshot {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return typeof rec.sessionId === 'string'
    && typeof rec.usedTokens === 'number'
    && Array.isArray(rec.breakdown)
    && typeof rec.sessionCost === 'object'
    && rec.sessionCost !== null
    && typeof rec.repliesByTurn === 'object'
    && rec.repliesByTurn !== null
}

function applyToolCall(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { call_id?: unknown; tool?: unknown; args_digest?: unknown; task_id?: unknown }
  const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
  if (callId.length === 0) return state
  const name = typeof payload.tool === 'string' && payload.tool.length > 0 ? payload.tool : '工具'
  const digest = typeof payload.args_digest === 'string' ? payload.args_digest.slice(0, 12) : ''
  const taskId = typeof payload.task_id === 'string' && payload.task_id.length > 0 ? payload.task_id : undefined
  return {
    ...state,
    toolCalls: {
      ...state.toolCalls,
      [callId]: { name, argsSummary: digest.length === 0 ? '' : `参数摘要 ${digest}` },
    },
    // 只登记有事实的任务归属；没有 task_id 的事件不改既有映射（不猜）。
    ...(taskId === undefined ? {} : { toolCallTasks: { ...state.toolCallTasks, [callId]: taskId } }),
  }
}

/** 卡的可读摘要（前端只做展示，不参与判定）。 */
export function projectionCardText(card: Record<string, unknown>): string {
  const lines: string[] = []
  const id = typeof card.projection_id === 'string' ? card.projection_id : ''
  if (id.length > 0) lines.push(`[ProjectionCard ${id}]`)
  if (typeof card.step_executed === 'string' && card.step_executed.length > 0) lines.push(`step: ${card.step_executed}`)
  const exit = card.exit_code
  lines.push(`exit: ${exit === null || exit === undefined ? 'null' : String(exit)}`)
  const verifier = card.verifier_result as Record<string, unknown> | undefined
  if (verifier !== undefined && typeof verifier.status === 'string') lines.push(`verifier: ${verifier.status}`)
  if (typeof card.summary === 'string' && card.summary.length > 0) lines.push(`summary: ${card.summary}`)
  const artifacts = card.disk_artifacts
  if (typeof artifacts === 'object' && artifacts !== null && !Array.isArray(artifacts)) {
    const pairs = Object.entries(artifacts as Record<string, unknown>)
      .filter(([, value]) => typeof value === 'string' && value.length > 0)
    if (pairs.length > 0) lines.push(`artifacts: ${pairs.map(([key, value]) => `${key}=${String(value)}`).join(' ')}`)
  }
  return lines.join('\n')
}

function applyToolResult(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { call_id?: unknown; card?: unknown; task_id?: unknown }
  const callId = typeof payload.call_id === 'string' ? payload.call_id : ''
  if (callId.length === 0) return state
  const taskId = typeof payload.task_id === 'string' && payload.task_id.length > 0 ? payload.task_id : undefined
  const withTask = taskId === undefined
    ? state
    : { ...state, toolCallTasks: { ...state.toolCallTasks, [callId]: taskId } }
  const card = typeof payload.card === 'object' && payload.card !== null && !Array.isArray(payload.card)
    ? payload.card as Record<string, unknown>
    : null
  if (card === null) return withTask
  const known = withTask.toolCalls[callId]
  if (known === undefined) return withTask
  return {
    ...withTask,
    toolCalls: {
      ...withTask.toolCalls,
      [callId]: { ...known, resultSeen: true },
    },
  }
}

/**
 * 只认 `user/message` 与 `assistant/message` 两种 session 事件；其余（inbox/spliced、
 * turn/start、step/start、request/header、system/message……）一律忽略。
 *
 * 两种事件的 data 形状不同（踩点纠偏，实测于 dsh-session 0.2.1-rc.3）：
 * - user/message：`{ content, source, role, id }`（没有 turn）；
 * - assistant/message：`{ turn, step, message: { content }, stream }`——正文在 `data.message.content`。
 */
function applySessionUpdated(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { event_type?: unknown; data?: unknown }
  const data = payload.data as Record<string, unknown> | undefined
  if (!data) return state
  if (payload.event_type === USER_REACTION_RECORD_TYPE) {
    const { userSeq, emoji } = data
    if (typeof userSeq !== 'number' || !Number.isSafeInteger(userSeq) || userSeq < 0
      || userSeq >= envelope.event_seq || state.reactionsByUserSeq[userSeq] || !isReactionEmoji(emoji)) return state
    return { ...state, reactionsByUserSeq: { ...state.reactionsByUserSeq, [userSeq]: { emoji, live: true } } }
  }
  if (payload.event_type === 'plugin:personal/memory-notice') {
    const kind = data.kind
    if (kind !== 'recalled' && kind !== 'saved' && kind !== 'updated' && kind !== 'forgotten' && kind !== 'promoted') return state
    const noticeKind = kind as MemoryNoticeView['kind']
    const rawItems = Array.isArray(data.items) ? data.items : []
    const items = rawItems.flatMap((raw) => {
      if (typeof raw !== 'object' || raw === null) return []
      const record = raw as Record<string, unknown>
      if (typeof record.id !== 'string' || typeof record.content !== 'string') return []
      return [{
        id: record.id,
        content: record.content,
        category: typeof record.category === 'string' ? record.category : 'preference',
        ...(record.pinned === true ? { pinned: true } : {}),
        ...(typeof record.replacesId === 'string' && record.replacesId.length > 0 ? { replacesId: record.replacesId } : {}),
      }]
    })
    if (items.length === 0) return state
    const turn = typeof data.turn === 'number' ? data.turn : undefined
    const notice: MemoryNoticeView = { kind: noticeKind, items, ...(turn === undefined ? {} : { turn }) }
    /**
     * 精准归属：服务端已经给了真实轮次。
     * - 该轮助手消息已存在（后台提炼发生在轮结束之后）→ 直接挂到它上面，不再排队给下一轮；
     * - 还没到 → 记为 pending，只等**同一轮**的助手消息来认领。
     */
    if (turn !== undefined) {
      const index = state.messages.findIndex((message) => message.role === 'assistant' && message.turn === turn)
      if (index >= 0) {
        const messages = state.messages.map((message, at) => (
          at === index
            ? { ...message, memoryNotices: [...(message.memoryNotices ?? []), notice] }
            : message
        ))
        return { ...state, messages }
      }
    }
    /**
     * 同轮可能一口气到达多条写入 / 更新 / 忘掉提示（模型连续调用 save_memory / forget_memory）。
     * 上限必须足够大：一旦截断，被丢掉的那条连同它的「撤销」入口就永久消失了。
     * 30 条远高于单轮真实写入量，同时仍给异常刷屏留了兜底。
     */
    return { ...state, pendingMemoryNotices: [...state.pendingMemoryNotices, notice].slice(-30) }
  }
  if (payload.event_type === 'plugin:personal/schedule-notice') {
    const kind = data.kind
    if (kind !== 'created' && kind !== 'proposed' && kind !== 'updated' && kind !== 'cancelled') return state
    const schedule = data.schedule as AssistantScheduleView | undefined
    if (schedule === undefined || schedule === null || typeof schedule.id !== 'string') return state
    if (state.scheduleNotices.some((notice) => notice.seq === envelope.event_seq)) return state
    const notice: ScheduleNoticeView = {
      kind,
      turn: typeof data.turn === 'number' ? data.turn : null,
      schedule,
      seq: envelope.event_seq,
    }
    return { ...state, scheduleNotices: [...state.scheduleNotices, notice].slice(-50) }
  }
  if (payload.event_type === 'plugin:personal/session-file') {
    const file = data.file as SessionFileView | undefined
    if (file === undefined || file === null || typeof file.id !== 'string' || !isSessionFileFormat(file.format)) return state
    if (state.fileNotices.some((notice) => notice.seq === envelope.event_seq)) return state
    const notice: SessionFileNoticeView = {
      turn: typeof data.turn === 'number' ? data.turn : null,
      file,
      seq: envelope.event_seq,
    }
    return { ...state, fileNotices: [...state.fileNotices, notice].slice(-100) }
  }
  if (payload.event_type === ASSISTANT_TASK_NOTICE_RECORD_TYPE) {
    const kind = data.kind
    const taskId = typeof data.taskId === 'string' ? data.taskId : ''
    const title = typeof data.title === 'string' ? data.title : ''
    if ((kind !== 'dispatched' && kind !== 'result') || taskId.length === 0 || title.length === 0) return state
    if (state.backgroundTaskNotices.some((notice) => notice.seq === envelope.event_seq)) return state
    const notice: BackgroundTaskNoticeView = {
      ...(data as unknown as AssistantTaskNoticePayload),
      kind,
      taskId,
      title,
      turn: typeof data.turn === 'number' ? data.turn : null,
      createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
      seq: envelope.event_seq,
    }
    return { ...state, backgroundTaskNotices: [...state.backgroundTaskNotices, notice].slice(-100) }
  }
  if (payload.event_type === ASSISTANT_SKILL_NOTICE_RECORD_TYPE) {
    const key = 'skill-notice:' + envelope.event_seq
    if (!['created','updated','executed'].includes(String(data.kind)) || typeof data.name !== 'string'
      || !['manual','schedule','mail'].includes(String(data.triggerMode))
      || typeof data.summary !== 'string' || state.messages.some(m => m.key === key)) return state
    if (data.bullets !== undefined && (!Array.isArray(data.bullets) || data.bullets.some(b => typeof b !== 'string'))) return state
    if (data.recordedWrites !== undefined && (!Array.isArray(data.recordedWrites) || data.recordedWrites.some(w =>
      !w || typeof w.writeId !== 'string' || typeof w.label !== 'string' || !['todo','ledger','calendar'].includes(w.kind)))) return state
    const skillNotice = data as unknown as SkillNoticePayload
    return { ...state, messages: [...state.messages, {
      key, skillNotice, time: Date.parse(envelope.timestamp), role: 'assistant', status: 'settled',
      sourceKind: 'skill-notice', seq: envelope.event_seq, text: '流程卡',
    }] }
  }
  if (payload.event_type === MAIL_NOTICE_RECORD_TYPE) {
    // 仅界面投影，既不发起用户轮次，也不占用流式回复或记忆提示。
    if (typeof data.text !== 'string' || !data.text || typeof data.eventKey !== 'string') return state
    const key = data.eventKey
    if (state.messages.some(message => message.key === key)) return state
    return { ...state, messages: [...state.messages, {
      key, time: Date.parse(envelope.timestamp), role: 'assistant', status: 'settled', sourceKind: 'mail-notice', seq: envelope.event_seq, text: data.text,
    }] }
  }
  if (payload.event_type === ASSISTANT_APPROVAL_RECORD_TYPE) {
    const id = typeof data.id === 'string' ? data.id : ''
    const kind = data.kind
    const title = typeof data.title === 'string' ? data.title : ''
    if (id.length === 0 || title.length === 0 || (kind !== 'email_send' && kind !== 'email_batch_trash' && kind !== 'external_write' && kind !== 'local_action')
      || (kind === 'local_action' && !validLocalAction(data.localAction))) {
      return state
    }
    const ticket = data as unknown as ApprovalTicketView
    const existingIdx = state.approvalNotices.findIndex((item) => item.ticket.id === id)
    if (existingIdx >= 0) {
      const next = state.approvalNotices.map((item, idx) => (idx === existingIdx ? { ticket, seq: item.seq } : item))
      return { ...state, approvalNotices: next }
    }
    return { ...state, approvalNotices: [...state.approvalNotices, { ticket, seq: envelope.event_seq }].slice(-100) }
  }
  if (payload.event_type === MODEL_FAILOVER_NOTICE_RECORD_TYPE) {
    if (!isModelFailoverNotice(data)) return state
    // 最后一次切换才是本轮实际使用的线路。只认同轮正文，绝不由无轮次消息兜领。
    const index = state.messages.findIndex(message => message.role === 'assistant' && message.turn === data.turn)
    if (index >= 0) {
      return { ...state, messages: state.messages.map((message, at) =>
        at === index ? { ...message, modelFailover: data } : message) }
    }
    return {
      ...state,
      pendingModelFailovers: [...state.pendingModelFailovers.filter(item => item.turn !== data.turn), data].slice(-30),
    }
  }
  if (payload.event_type === 'plugin:personal/vision-proxy-notice') {
    const rawCount = typeof data.imageCount === 'number' ? Math.trunc(data.imageCount) : 0
    if (rawCount <= 0) return state
    const turn = typeof data.turn === 'number' ? data.turn : undefined
    if (turn !== undefined) {
      const index = state.messages.findIndex((message) => message.role === 'assistant' && message.turn === turn)
      if (index >= 0) {
        const messages = state.messages.map((message, at) => (
          at === index
            ? { ...message, visionProxyImageCount: (message.visionProxyImageCount ?? 0) + rawCount }
            : message
        ))
        return { ...state, messages }
      }
    }
    return {
      ...state,
      pendingVisionProxyNotices: [
        ...state.pendingVisionProxyNotices,
        { imageCount: rawCount, ...(turn === undefined ? {} : { turn }) },
      ].slice(-30),
    }
  }
  // D7：redo 的模型上下文副本不重复展示（历史原文仍在消息流里）。
  if (payload.event_type === 'plugin:personal/conversation-redo') {
    const raw = Array.isArray(data.restoredCopySeqs) ? data.restoredCopySeqs : []
    const copySeqs = raw.filter((seq): seq is number => typeof seq === 'number')
    if (copySeqs.length === 0) return state
    const hidden = new Set([...state.suppressedMessageSeqs, ...copySeqs])
    return {
      ...state,
      suppressedMessageSeqs: [...hidden],
      messages: state.messages.filter((message) => message.seq === undefined || !hidden.has(message.seq)),
    }
  }
  if (payload.event_type === 'user/message') {
    const source = data.source as Record<string, unknown> | undefined
    const sourceKind = typeof source?.kind === 'string' && source.kind.length > 0 ? source.kind : undefined
    // D7：redo 重建的用户副本只进模型上下文，不在网页重复显示。
    if (sourceKind === 'conversation-redo-copy') return state
    const triggerKind = sourceKind === 'scheduled-trigger'
      ? (String(source?.trigger_kind ?? '').toUpperCase() === 'MANUAL_TEST' ? 'MANUAL_TEST' as const : 'SCHEDULED' as const)
      : undefined
    // 上下文边界 / 压缩摘要也是 `user/message`，但它们是系统记录，不是用户发起的一轮：
    // 不能让它们把 turnActive 打开（否则会在 clear 后永远显示「等待模型」）。
    // D7：undo 边界同样是系统记录，不能把输入器误判成「等待模型」。
    const startsTurn = sourceKind !== 'session-context-clear'
      && sourceKind !== 'compact-checkpoint'
      && sourceKind !== 'conversation-undo'
    const quote = extractReplyQuoteFromContent(data.content)
    const extractedFiles = typeof data.content === 'string'
      ? { userText: data.content, files: [] as readonly FileAttachmentSummary[], hasFileContextBlock: false }
      : extractUploadedFilesFromContent(data.content)
    const images = extractImages(data.content)
    const message: MessageView = {
      ...(images.length ? { imageAttachments: images } : {}),
      key: `m:${envelope.event_seq}`,
      time: Date.parse(envelope.timestamp),
      role: 'user',
      text: quote.hasReplyQuoteBlock || extractedFiles.hasFileContextBlock ? extractedFiles.userText : contentText(data.content),
      ...(quote.replyTo ? { replyTo: quote.replyTo } : {}),
      status: 'settled',
      seq: envelope.event_seq,
      ...(extractedFiles.files.length > 0 ? { fileAttachments: extractedFiles.files } : {}),
      ...(typeof data.turn === 'number' ? { turn: data.turn } : {}),
      ...(sourceKind === undefined ? {} : { sourceKind }),
      ...(triggerKind === undefined ? {} : { triggerKind }),
    }
    return {
      ...state,
      messages: [...state.messages, message],
      turnActive: startsTurn ? true : state.turnActive,
      turnDone: startsTurn ? null : state.turnDone,
    }
  }
  if (payload.event_type === 'assistant/message') {
    // D7：redo 的助手副本只进模型上下文；网页保留原消息，不显示重复气泡。
    if (state.suppressedMessageSeqs.includes(envelope.event_seq)) return state
    const turn = typeof data.turn === 'number' ? data.turn : undefined
    const inner = data.message as Record<string, unknown> | undefined
    const text = contentText(inner?.content)
    // 落定的 assistant 消息是权威文本：同一轮的流式行就此让位（不留重复气泡）。
    const streaming = state.streaming !== null && (turn === undefined || state.streaming.turn === turn)
      ? null
      : state.streaming
    /**
     * D1：只有 tool-call / 推理块、没有 text 的 assistant/message 不进消息流。
     * 旧实现把它渲染成空助手气泡（用户实测的「空气泡」）；工具事实由 tool/call、
     * tool/result 的独立投影展示，不靠一条空消息占位。
     */
    if (text.length === 0) return { ...state, streaming }
    const claimed = turn === undefined
      ? state.pendingMemoryNotices
      : state.pendingMemoryNotices.filter((notice) => notice.turn === undefined || notice.turn === turn)
    const remaining = turn === undefined
      ? []
      : state.pendingMemoryNotices.filter((notice) => notice.turn !== undefined && notice.turn !== turn)
    const modelFailover = state.pendingModelFailovers.find(item => item.turn === turn)
    const claimedVision = turn === undefined
      ? state.pendingVisionProxyNotices
      : state.pendingVisionProxyNotices.filter((notice) => notice.turn === undefined || notice.turn === turn)
    const remainingVision = turn === undefined
      ? []
      : state.pendingVisionProxyNotices.filter((notice) => notice.turn !== undefined && notice.turn !== turn)
    const visionProxyImageCount = claimedVision.reduce((sum, entry) => sum + entry.imageCount, 0)
    const reasoning = turn === undefined || turn === state.reasoningTurn ? state.reasoningDetail : undefined
    const message: MessageView = {
      key: `m:${envelope.event_seq}`,
      time: Date.parse(envelope.timestamp),
      role: 'assistant',
      ...(reasoning ? { reasoning } : {}),
      text,
      status: 'settled',
      seq: envelope.event_seq,
      ...(turn === undefined ? {} : { turn }),
      ...(claimed.length === 0 ? {} : { memoryNotices: claimed }),
      ...(modelFailover && { modelFailover }),
      ...(visionProxyImageCount > 0 ? { visionProxyImageCount } : {}),
    }
    return {
      ...state,
      messages: [...state.messages, message],
      streaming,
      ...(reasoning ? { reasoning: '', reasoningDetail: undefined, reasoningTurn: null } : {}),
      pendingMemoryNotices: remaining,
      pendingVisionProxyNotices: remainingVision,
      pendingModelFailovers: modelFailover ? state.pendingModelFailovers.filter(item => item !== modelFailover) : state.pendingModelFailovers,
    }
  }
  if (payload.event_type === 'tool/call') {
    const callId = typeof data.callId === 'string' ? data.callId : ''
    if (callId.length === 0) return state
    const name = typeof data.name === 'string' && data.name.length > 0 ? data.name : '工具'
    const rawArgs = typeof data.arguments === 'string' ? data.arguments : ''
    const turn = typeof data.turn === 'number' ? data.turn : null
    const withCall = {
      ...state,
      toolCalls: { ...state.toolCalls, [callId]: { name, argsSummary: summarizeToolArgs(rawArgs) } },
    }
    return withToolActivity(withCall, callId, (activity) => ({
      ...activity,
      seq: Math.max(activity.seq, envelope.event_seq),
      turn: turn ?? activity.turn,
      taskId: activityTaskIdOf(envelope, data) ?? activity.taskId,
      name,
      arguments: rawArgs,
      // 结果先到（异常乱序）时不把已结算状态降级回 RUNNING。
      status: activity.status === 'SUCCEEDED' || activity.status === 'FAILED' ? activity.status : 'RUNNING',
    }))
  }
  if (payload.event_type === 'tool/result') {
    const inner = data.message as Record<string, unknown> | undefined
    if (inner === undefined) return state
    const callId = typeof inner.toolCallId === 'string' ? inner.toolCallId : ''
    const known = callId.length === 0 ? undefined : state.toolCalls[callId]
    const error = data.error as Record<string, unknown> | undefined
    const reason = typeof error?.reason === 'string' ? error.reason : ''
    const text = contentText(inner.content)
    const rendered = text.length > 0 ? text : reason
    const view: ToolView = {
      key: `t:${envelope.event_seq}`,
      callId,
      name: known?.name ?? '工具',
      argsSummary: known?.argsSummary ?? '',
      text: rendered,
      status: inner.isError === true ? 'error' : 'ok',
      time: Date.parse(envelope.timestamp) || 0,
    }
    const next = [...state.tools, view]
    const dropped = Math.max(0, next.length - MAX_TOOL_VIEWS)
    const withResult = {
      ...state,
      tools: dropped > 0 ? next.slice(dropped) : next,
      toolsDropped: state.toolsDropped + dropped,
    }
    if (callId.length === 0) return withResult
    const turn = typeof data.turn === 'number' ? data.turn : null
    const rawLogRef = rawLogRefOf(data, text)
    // 会话 `tool/result` 信封不带任务归属；渲染文本**元数据区**里的 `call: <领域 callId>`
    // 是既有生产结果字段。只在 write_task_file 结果里取，并对照 TOOL_CALL / TOOL_RESULT
    // 业务事件建立的受信 task 表；绝不从 BEFORE 旧文正文 / 错误字符串里读身份。
    const metadata = writeResultMetadataOf(text)
    const isWriteResult = metadata.startsWith('[write_task_file] ') || known?.name === 'write_task_file'
    const domainCallId = isWriteResult ? /^call:\s*(\S+)\s*$/mu.exec(metadata)?.[1] : undefined
    const taskIdFromResult = domainCallId === undefined
      ? undefined
      : withResult.toolCallTasks[domainCallId]
    return withToolActivity(withResult, callId, (activity) => ({
      ...activity,
      seq: Math.max(activity.seq, envelope.event_seq),
      turn: turn ?? activity.turn,
      taskId: activityTaskIdOf(envelope, data) ?? taskIdFromResult ?? activity.taskId,
      name: activity.name === '工具' && known !== undefined ? known.name : activity.name,
      status: inner.isError === true ? 'FAILED' : 'SUCCEEDED',
      resultText: text,
      finishedSeq: envelope.event_seq,
      ...(reason.length === 0 ? {} : { errorReason: reason }),
      ...(rawLogRef === undefined ? {} : { rawLogRef }),
    }))
  }
  /**
   * `turn/end` 是持久、恰一次的轮边界（TURN_DONE 的权威来源）。快照重建时它让我们
   * 不依赖瞬态 TURN_DONE 也能知道「这一轮结束了 / 是停止还是失败」。
   */
  if (payload.event_type === 'turn/end') {
    const turn = typeof data.turn === 'number' ? data.turn : null
    const reason = (data.reason as { kind?: unknown } | undefined)?.kind
    const kind = typeof reason === 'string' ? reason : 'completed'
    const finishReason = finishReasonOfSessionKind(kind)
    const settled: ChatState = {
      ...state,
      turnActive: false,
      turnDone: { seq: envelope.event_seq, turn, finishReason },
      ...(turn === null || state.reasoningTurn === turn ? { reasoning: '', reasoningDetail: undefined, reasoningTurn: null } : {}),
    }
    const status: ToolActivityStatus | null = finishReason === 'interrupt'
      ? 'CANCELLED'
      : finishReason === 'failed_halt' || finishReason === 'circuit_break'
        ? 'UNKNOWN'
        : null
    return status === null ? settled : settleRunningTools(settled, turn, status)
  }
  return state
}

/** 与桥接层 `finishReasonOf` 同一口径（web 不 import 服务端模块，避免把桥打进前端）。 */
function finishReasonOfSessionKind(kind: string): string {
  if (kind === 'completed' || kind === 'max-tokens') return 'stop'
  if (kind === 'aborted' || kind === 'interrupted') return 'interrupt'
  return 'failed_halt'
}

/** 工具活动的任务归属：信封顶层 `task_id` 优先，其次事件数据里的 `task_id`；无事实 → null。 */
function activityTaskIdOf(envelope: ServerEvent, data: Record<string, unknown>): string | null {
  if (typeof envelope.task_id === 'string' && envelope.task_id.length > 0) return envelope.task_id
  const fromData = data['task_id']
  return typeof fromData === 'string' && fromData.length > 0 ? fromData : null
}

/**
 * FILE-DIFF-RECALL-01：写入工具结果的**元数据区**（生产渲染头部）。
 *
 * 为什么截断：`before_text` / `<<<BEFORE` 是用户文件正文，`[ProjectionCard` 之后是卡投影；
 * 身份（`call:`）只能从生产元数据区读，不能被旧文正文 / 错误字符串里的同名文本冒充。
 */
function writeResultMetadataOf(text: string): string {
  const markers = ['\nbefore_text:', '\n<<<BEFORE', '\n[ProjectionCard']
  let end = text.length
  for (const marker of markers) {
    const index = text.indexOf(marker)
    if (index >= 0 && index < end) end = index
  }
  return text.slice(0, end)
}

/** 工具活动最多保留的条数（只影响易失投影；完整审计仍在会话日志 / 任务全页）。 */
export const MAX_TOOL_ACTIVITIES = 100

/**
 * 工具活动投影的唯一写口：按 callId 更新（幂等）；新条目进列表并受上限约束。
 * 与 `tools` / `toolCalls` 同源同序，不引入第二份事实。
 */
function withToolActivity(
  state: ChatState,
  callId: string,
  update: (activity: ToolActivityFact) => ToolActivityFact,
): ChatState {
  const index = state.toolActivities.findIndex((item) => item.callId === callId)
  if (index === -1) {
    const created = update({
      callId,
      seq: 0,
      turn: null,
      taskId: null,
      name: '工具',
      arguments: '',
      status: 'RUNNING',
    })
    const next = [...state.toolActivities, created]
    const dropped = Math.max(0, next.length - MAX_TOOL_ACTIVITIES)
    return {
      ...state,
      toolActivities: dropped > 0 ? next.slice(dropped) : next,
      toolActivitiesDropped: state.toolActivitiesDropped + dropped,
    }
  }
  const next = [...state.toolActivities]
  next[index] = update(state.toolActivities[index]!)
  return { ...state, toolActivities: next }
}

/** `tool/result` 的原始日志指针：可能是字段，也可能写在渲染文本的「终端原文：」尾注里。 */
function rawLogRefOf(data: Record<string, unknown>, text: string): string | undefined {
  if (typeof data.rawLogPath === 'string' && data.rawLogPath.length > 0) return data.rawLogPath
  const matched = /终端原文：([^\s）)]+)/u.exec(text)
  return matched?.[1]
}

/** 终端条最多保留的工具结果条数（更早的由 `toolsDropped` 计数如实标注）。 */
export const MAX_TOOL_VIEWS = 200

/**
 * 工具参数 → 一行 argv 摘要（`tool/call.arguments` 是模型给的原始 JSON 字符串，不可信）：
 * 优先 `command` 字段，其次 `argv` 数组，最后原样截断；解析失败不抛，按原文处理。
 */
export function summarizeToolArgs(raw: string): string {
  const text = raw.trim()
  if (text.length === 0) return ''
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      if (typeof record.command === 'string' && record.command.trim().length > 0) return clip(record.command)
      if (Array.isArray(record.argv)) {
        const argv = record.argv.filter((item): item is string => typeof item === 'string')
        if (argv.length > 0) return clip(argv.join(' '))
      }
    }
  } catch {
    // 模型偶尔给出非 JSON 参数：保留原文，筛选仍可命中。
  }
  return clip(text)
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/gu, ' ').trim()
  return oneLine.length > 160 ? `${oneLine.slice(0, 160)}…` : oneLine
}

function applyContentDelta(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { turn?: unknown; text?: unknown }
  const turn = typeof payload.turn === 'number' ? payload.turn : 0
  const text = typeof payload.text === 'string' ? payload.text : ''
  if (text.length === 0) return state
  const current = state.streaming
  const staleReasoning = state.reasoningTurn !== null && state.reasoningTurn !== turn
  const base = staleReasoning ? { ...state, reasoning: '', reasoningDetail: undefined, reasoningTurn: null, turnActive: true } : { ...state, turnActive: true }
  if (current === null || current.turn !== turn) {
    return { ...base, streaming: { turn, text } }
  }
  return { ...base, streaming: { turn: current.turn, text: current.text + text } }
}

/** REASONING_DELTA：只保留尾部滚动窗口（默认 400 字符），不参与对话历史。 */
export function applyReasoningDelta(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { turn?: unknown; text?: unknown }
  const turn = typeof payload.turn === 'number' ? payload.turn : 0
  const text = typeof payload.text === 'string' ? payload.text : ''
  if (text.length === 0) return state
  const tail = (state.reasoningTurn === turn ? state.reasoning : '') + text
  return {
    ...state,
    turnActive: true,
    reasoningDetail: (state.reasoningTurn === turn ? state.reasoningDetail ?? '' : '') + text,
    reasoning: tail.length > REASONING_TAIL_CHARS ? tail.slice(-REASONING_TAIL_CHARS) : tail,
    reasoningTurn: turn,
  }
}

/** 思考摘要的滚动窗口长度（任务卡 §1/§2：最近 ~400 字符）。 */
export const REASONING_TAIL_CHARS = 400

function applyTurnDone(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { turn?: unknown; finish_reason?: unknown }
  const streaming = state.streaming
  const clearsReasoning = state.reasoningTurn === null || typeof payload.turn !== 'number' || payload.turn === state.reasoningTurn
  const turn = typeof payload.turn === 'number' ? payload.turn : null
  const finishReason = typeof payload.finish_reason === 'string' ? payload.finish_reason : 'stop'
  // 迟到的旧轮收尾：不影响当前仍在流式的新轮，也不把 turnDone 倒退。
  if (streaming !== null && turn !== null && streaming.turn !== turn) return state
  if (turn !== null && state.turnDone !== null && state.turnDone.turn !== null && turn < state.turnDone.turn) return state
  // 快速连续消息：新一轮的 user/message 已经先到 → 这条 TURN_DONE 属于更早一轮，忽略。
  const latestUserSeq = latestTurnUserSeq(state)
  if (latestUserSeq !== null && latestUserSeq > envelope.event_seq) return state
  const settled: ChatState = {
    ...state,
    streaming: streaming !== null && (turn === null || streaming.turn === turn) ? null : streaming,
    turnActive: false,
    turnDone: { seq: envelope.event_seq, turn, finishReason },
    ...(clearsReasoning ? { reasoning: '', reasoningDetail: undefined, reasoningTurn: null } : {}),
  }
  /**
   * 轮结束还停在 RUNNING 的工具必须如实收尾：用户打断 = CANCELLED；
   * 其他非正常收尾（failed_halt / circuit_break）= UNKNOWN（状态未知，不伪造成成功）。
   * 只动同一 turn 的条目，避免把别的轮的在途工具误收。
   */
  const status: ToolActivityStatus | null = finishReason === 'interrupt'
    ? 'CANCELLED'
    : finishReason === 'failed_halt' || finishReason === 'circuit_break'
      ? 'UNKNOWN'
      : null
  return status === null ? settled : settleRunningTools(settled, turn, status)
}

function settleRunningTools(state: ChatState, turn: number | null, status: ToolActivityStatus): ChatState {
  let changed = false
  const next = state.toolActivities.map((activity) => {
    if (activity.status !== 'RUNNING') return activity
    if (turn !== null && activity.turn !== null && activity.turn !== turn) return activity
    changed = true
    return { ...activity, status }
  })
  return changed ? { ...state, toolActivities: next } : state
}

/**
 * ERROR 是瞬态帧：一张内联错误卡片，流本身继续活着（后续命令照常）。
 * 进行中的那一轮视为失败收尾，不清空历史。
 */
function applyError(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { turn?: unknown; code?: unknown; message?: unknown }
  const turn = typeof payload.turn === 'number' ? payload.turn : undefined
  const code = typeof payload.code === 'string' ? payload.code : 'agent/error'
  const message = typeof payload.message === 'string' ? payload.message : '未知错误'
  const sameSeqErrors = state.messages.filter((row) => row.role === 'error' && row.seq === envelope.event_seq).length
  const row: MessageView = {
    key: `e:${envelope.event_seq}:${sameSeqErrors}`,
    role: 'error',
    text: message,
    status: 'error',
    seq: envelope.event_seq,
    error: { code, message },
    ...(turn === undefined ? {} : { turn }),
  }
  const latestUserSeq = latestTurnUserSeq(state)
  const stale = latestUserSeq !== null && latestUserSeq > envelope.event_seq
  const failed: ChatState = {
    ...state,
    // 迟到旧错误按 seq 插回原位；当前轮错误按到达顺序追加（可能在部分正文之后）。
    messages: stale ? insertMessageBySeq(state.messages, row) : [...state.messages, row],
    // 迟到的旧轮错误仍保留错误事实，但不把当前新一轮的等待 / 流式状态收掉。
    streaming: stale ? state.streaming : null,
    turnActive: stale ? state.turnActive : false,
    turnDone: stale ? state.turnDone : { seq: envelope.event_seq, turn: turn ?? null, finishReason: 'failed_halt' },
    // 失败轮收尾：思考窗口一起清掉（否则 reasoning-only 的幽灵流式行会留在列表里）。
    ...(stale ? {} : { reasoning: '', reasoningDetail: undefined, reasoningTurn: null }),
  }
  return stale ? failed : settleRunningTools(failed, turn ?? null, 'UNKNOWN')
}

/** 瞬态错误可能晚于下一轮的用户消息到达：按 seq 插回真实位置，不把旧错误顶到末尾。 */
function insertMessageBySeq(messages: readonly MessageView[], message: MessageView): MessageView[] {
  const seq = message.seq
  if (seq === undefined) return [...messages, message]
  const index = messages.findIndex((existing) => existing.seq !== undefined && existing.seq > seq)
  if (index === -1) return [...messages, message]
  const next = [...messages]
  next.splice(index, 0, message)
  return next
}

/** 最新一轮真正由用户发起的事件 seq（跳过上下文边界 / 压缩摘要）。 */
function latestTurnUserSeq(state: ChatState): number | null {
  for (let index = state.messages.length - 1; index >= 0; index -= 1) {
    const message = state.messages[index]
    if (message?.role !== 'user') continue
    if (message.sourceKind === 'session-context-clear' || message.sourceKind === 'compact-checkpoint') continue
    return message.seq ?? null
  }
  return null
}

/** 终端条最多保留的实时终端流条数（更早的由 `terminalsDropped` 计数）。 */
export const MAX_TERMINAL_VIEWS = 50

function terminalViewOf(state: ChatState, callId: string): { view: TerminalView | undefined; index: number } {
  const index = state.terminals.findIndex((item) => item.callId === callId)
  return { view: index === -1 ? undefined : state.terminals[index], index }
}

function withTerminal(state: ChatState, callId: string, update: (view: TerminalView) => TerminalView): ChatState {
  const found = terminalViewOf(state, callId)
  if (found.view === undefined) {
    const created = update({
      callId,
      taskId: null,
      stdout: '',
      stderr: '',
      stdoutSeq: 0,
      stderrSeq: 0,
      truncated: false,
      gap: null,
      repaired: false,
    })
    const next = [...state.terminals, created]
    const dropped = Math.max(0, next.length - MAX_TERMINAL_VIEWS)
    return {
      ...state,
      terminals: dropped > 0 ? next.slice(dropped) : next,
      terminalsDropped: state.terminalsDropped + dropped,
    }
  }
  const next = [...state.terminals]
  next[found.index] = update(found.view)
  return { ...state, terminals: next }
}

/**
 * TERMINAL_STDOUT：按 callId 聚合、按 chunkSeq 去重追加。
 * 服务端保证 chunkSeq 单调；乱序 / 重复到达时只接受更新的 chunk（不自造内容）。
 */
function applyTerminalStdout(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as {
    callId?: unknown
    taskId?: unknown
    stream?: unknown
    chunkSeq?: unknown
    text?: unknown
    truncated?: unknown
  }
  if (typeof payload.callId !== 'string' || payload.callId.length === 0) return state
  const callId = payload.callId
  const stream = payload.stream === 'stderr' ? 'stderr' : 'stdout'
  const chunkSeq = typeof payload.chunkSeq === 'number' ? payload.chunkSeq : 0
  const text = typeof payload.text === 'string' ? payload.text : ''
  return withTerminal(state, callId, (view) => {
    const last = stream === 'stderr' ? view.stderrSeq : view.stdoutSeq
    const next: TerminalView = {
      ...view,
      taskId: typeof payload.taskId === 'string' ? payload.taskId : view.taskId,
      truncated: view.truncated || payload.truncated === true,
    }
    if (chunkSeq <= last || text.length === 0) return next
    if (stream === 'stderr') {
      return { ...next, stderr: view.stderr + text, stderrSeq: chunkSeq }
    }
    return { ...next, stdout: view.stdout + text, stdoutSeq: chunkSeq }
  })
}

/** TERMINAL_GAP：标记缺口区间 + 磁盘原文指针（前端据此显示徽标与「补拉」）。 */
function applyTerminalGap(state: ChatState, envelope: ServerEvent): ChatState {
  const payload = envelope.payload as { callId?: unknown; fromSeq?: unknown; toSeq?: unknown; rawLogPath?: unknown }
  if (typeof payload.callId !== 'string' || payload.callId.length === 0) return state
  const fromSeq = typeof payload.fromSeq === 'number' ? payload.fromSeq : 0
  const toSeq = typeof payload.toSeq === 'number' ? payload.toSeq : 0
  const rawLogPath = typeof payload.rawLogPath === 'string' ? payload.rawLogPath : null
  return withTerminal(state, payload.callId, (view) => ({
    ...view,
    gap: { fromSeq, toSeq, rawLogPath },
    repaired: false,
  }))
}

/** GAP 补拉成功：用磁盘原文替换本地缓存（stdout 含全文，stderr 已包含在分节里）。 */
export function repairTerminalText(state: ChatState, callId: string, text: string): ChatState {
  return withTerminal(state, callId, (view) => ({
    ...view,
    stdout: text,
    stderr: '',
    gap: null,
    repaired: true,
  }))
}

function validSkillInput(value: unknown) {
  if (!value || typeof value !== 'object') return false
  const input = value as Record<string, unknown>
  const strings = (v: unknown) => v === undefined || (Array.isArray(v) && v.every(x => typeof x === 'string'))
  const filter = input.mailFilter as Record<string, unknown> | undefined
  return [input.name,input.summary,input.instructions].every(v => typeof v === 'string' && !!v.trim())
    && ['manual','schedule','mail'].includes(String(input.triggerMode)) && strings(input.capabilities)
    && (input.triggerMode !== 'mail' || !!filter)
    && (!filter || (strings(filter.senderKeywords) && strings(filter.subjectKeywords) && strings(filter.accountIds)
      && typeof filter.dailyLimit === 'number' && (!filter.screeningPrompt || typeof filter.screeningPrompt === 'string')))
}

export function validLocalAction(value: unknown): value is NonNullable<ApprovalTicketView['localAction']> {
  if (!value || typeof value !== 'object') return false
  const plan = value as Record<string, unknown>
  return typeof plan.actionType === 'string' && ['todo_add', 'ledger_add', 'reminder_add', 'file_create', 'skill_save'].includes(plan.actionType)
    && (plan.actionType !== 'skill_save' || validSkillInput(plan.payload))
    && typeof plan.title === 'string' && plan.title.trim().length > 0
    && Array.isArray(plan.summaryLines) && plan.summaryLines.every(line => typeof line === 'string')
    && typeof plan.payload === 'object' && plan.payload !== null && !Array.isArray(plan.payload)
}

function extractImages(content: unknown): NonNullable<MessageView['imageAttachments']> {
  if (!Array.isArray(content)) return []
  return content.flatMap(block => {
    const ref = block?.type === 'image' ? block.attachment : undefined
    if (typeof ref?.attachmentId !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(ref.attachmentId)) return []
    return [{
      attachmentId: ref.attachmentId as string,
      ...(typeof ref.mediaType === 'string' ? { mediaType: ref.mediaType } : {}),
      ...(Number.isSafeInteger(ref.bytes) && ref.bytes > 0 ? { bytes: ref.bytes } : {}),
    }]
  })
}

/** 只合并正文，图片和文件单独渲染。 */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const part of content) {
    if (typeof part !== 'object' || part === null) continue
    const candidate = part as { type?: unknown; text?: unknown }
    if (candidate.type === 'text' && typeof candidate.text === 'string') parts.push(candidate.text)
  }
  return parts.join('')
}
