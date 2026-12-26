import type { ConnectionStatus } from '../protocol/client.ts'
import type { ApprovalNoticeView, BackgroundTaskNoticeView, ChatState, MessageView, ToolActivityFact } from '../store/apply-frame.ts'
import type { VaultSourceRef } from '@personal/event-bus/vault-contract'
import {
  combineEvidenceOutcomes,
  toolEvidenceOf,
  type EvidenceOutcome,
  type ToolEvidenceView,
} from './basic-work.ts'
import { describeConversationStatus, type ConversationStatusView } from './conversation-status.ts'
import { extractVaultCitations } from './knowledge-reference.ts'
import { extractVaultWriteOutcome, type VaultWriteOutcomeView } from './vault-write.ts'

/**
 * 对话轮状态与工具活动的**只读投影**（D1）。
 *
 * 为什么单独一层：
 * - `apply-frame.ts` 负责把事件折成事实（消息 / 工具活动 / 轮开始与结束）；
 * - 这里只把事实翻译成「用户现在该看到什么」，是纯函数、可表驱动测试；
 * - UI 不再各自猜「是不是在等模型」「有没有工具在跑」，避免同一事实多处分叉。
 *
 * 硬规则：没有事实就不说。`WAITING_MODEL` 只在运行时确实有一轮在跑（turnActive /
 * 在途工具 / 流式）且已有一条 user/message 时出现；`SUBMITTING` 只覆盖
 * 「已发起、尚未收到服务端回执」的窗口；工具卡只来自真实 `tool/call` / `tool/result`。
 */

export type TurnPhase =
  | 'IDLE'
  | 'SUBMITTING'
  | 'WAITING_MODEL'
  | 'STREAMING'
  | 'TOOL_RUNNING'
  | 'WAITING_USER'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'

export type ToolActivityStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'CANCELLED'

/** 目标契约里的 ToolActivityView（字段名与任务卡一致）。 */
export interface ToolActivityView {
  callId: string
  toolName: string
  /**
   * FILE-DIFF-RECALL-01：这条活动所属任务（事实里有就带；没有则省略）。
   * 用于重载重建对照时把写入归到它自己的任务，而不是会话当前任务。
   */
  taskId?: string | null
  /** 读取文件 / 搜索网页 / 运行命令…… */
  actionSummary: string
  /** 经脱敏的文件、URL 或命令摘要（空串 = 没有可展示资源）。 */
  resourceLabel: string
  status: ToolActivityStatus
  errorSummary?: string
  rawLogRef?: string
  /** D6：真实资源引用（文件路径 / URL / 命令），来自参数与工具渲染文本。 */
  resourceRef?: string
  /** D6：网页来源的 URL（只接受 http/https）。 */
  sourceUrl?: string
  /** D6：工作区产物条目的稳定引用（与后端 `workspace:<path>` 同形；拿不到就省略）。 */
  artifactId?: string
  /** D6：真实退出码（拿不到就是 undefined，不补 0）。 */
  exitCode?: number
  /** D6：可回查的 diff 引用（`code_diff:vN` 或 `file:<path>`）。 */
  diffRef?: string
  /** K1：工具输出里的真实知识库来源（只有 obsidian_* 工具才可能非空）。 */
  vaultCitations?: VaultSourceRef[]
  /** K2：写工具输出的 operation 事实（成功 / 冲突 / 待对账 + 索引态；非写工具为 undefined）。 */
  vaultWrite?: VaultWriteOutcomeView
  /**
   * U1：工具结果的渲染原文（只给**本地**解析用：`write_task_file` 的服务端旧文 / 冲突事实
   * 只能从这里读，界面不另造事实源；不直接展示这段原文）。
   */
  resultText?: string
}

export interface TurnStatusView {
  phase: TurnPhase
  /** 主行文案（界面原文）。 */
  title: string
  /** 解释当前事实 / 下一步（可为空）。 */
  detail: string | null
  /** 是否提供停止入口（只在一轮真的在跑时）。 */
  canStop: boolean
}

export interface RetryFacts {
  /** 失败轮对应的错误行 key（重试幂等的去重键）。 */
  errorKey: string
  /** 原输入（重试不要求用户重打）。 */
  text: string
  /** 本轮是否发生过工具活动：为 true 时**不**自动重放，只给安全入口。 */
  blockedByTools: boolean
}

export interface ConversationProjection {
  load: ConversationStatusView
  phase: TurnPhase
  /** 最新一轮（最后一条用户消息之后）的工具活动，按现行展开式渲染。 */
  tools: ToolActivityView[]
  /** D6：与 tools 同源的工具证据投影（退出码 / 输出 / 来源 / 搜索命中）。 */
  evidence: ToolEvidenceView[]
  /** D6：本轮工具事实的合并语义（不是任务完成状态）。 */
  evidenceOutcome: EvidenceOutcome
  /**
   * U6：**历史轮**（最后一条用户消息之前的每一轮）的工具证据，按轮分组、默认折叠。
   * 数据全部来自既有 `toolActivities` 投影（seq 驱动），刷新 / 重连后同一份事实重建。
   */
  history: HistoricalToolEvidence[]
  /** 需要渲染在消息流尾部的状态行；null = 没有额外状态行。 */
  status: TurnStatusView | null
  /** 停止入口（首 token 前也成立）。 */
  canStop: boolean
  /** 纯对话失败后的显式重试事实；null = 当前没有可重试的失败轮。 */
  retry: RetryFacts | null
  /** 是否有一轮真的在跑（供输入器 / 其他视图复用）。 */
  turnActive: boolean
}

export interface ConversationProjectionInput {
  chat: ChatState
  connection: ConnectionStatus
  switching: boolean
  loadError: { code: string; message: string } | null
  rowCount: number
  dataAgeText?: string | null
  /** 本页刚发起、尚未收到服务端回执的消息文本（Composer 的临时事实）。 */
  submittingText?: string | null
}

export interface ConversationRowBase {
  key: string
}

export type ConversationRow =
  | (ConversationRowBase & { kind: 'message'; message: MessageView })
  | (ConversationRowBase & {
      kind: 'tools'
      activities: ToolActivityView[]
      evidence: ToolEvidenceView[]
      outcome: EvidenceOutcome
    })
  /** U6：历史轮证据的折叠行（默认收起；展开才渲染明细 DOM）。 */
  | (ConversationRowBase & { kind: 'history-tools'; group: HistoricalToolEvidence })
  | (ConversationRowBase & { kind: 'bg-task-result'; notice: BackgroundTaskNoticeView })
  | (ConversationRowBase & { kind: 'approval-card'; notice: ApprovalNoticeView })
  | (ConversationRowBase & { kind: 'status'; status: TurnStatusView })

/**
 * U6：历史轮的工具证据（按「用户消息边界」分组）。
 *
 * 只带**摘要所需的计数**与上限内的明细：折叠行默认只渲染摘要，展开才把
 * `activities / evidence` 交给既有 `ToolActivityPanel`——长会话不会被历史明细的 DOM 拖慢。
 */
export interface HistoricalToolEvidence {
  /** 稳定 key（`history-tools:<该轮用户消息 seq>`）：虚拟列表重挂载 / 刷新都不漂移。 */
  key: string
  /** 该轮起点用户消息的持久 seq（服务端事实序，也是分组边界）。 */
  turnSeq: number
  /** 该轮起点用户消息在消息数组里的下标（折叠行插在它后面）。 */
  userIndex: number
  /** 上限内（见 `TURN_EVIDENCE_RENDER_LIMIT`）的工具活动视图。 */
  activities: ToolActivityView[]
  evidence: ToolEvidenceView[]
  outcome: EvidenceOutcome
  /** 该轮**真实**工具调用条数（含被上限截断的部分；摘要据此如实计数）。 */
  count: number
  /**
   * 该轮真实失败条数（红点 / 「N 失败」文案据此如实计数）。
   *
   * U7：口径是**证据 outcome**——非零退出码 / http_error 工具事实本身是 SUCCEEDED，
   * 但证据判定为 failed，必须计入；isError 事实（status FAILED）照旧计入
   * （除非它被判定为 blocked——那是「等待授权」，不是失败）。
   */
  failedCount: number
  /** U7：等待授权 / 被权限挡住的条数（单独成段，不混入失败红点）。 */
  pendingAuthCount: number
  /** 只渲染了前 N 条时，未渲染的差额（>0 时展开处如实标注）。 */
  omittedCount: number
}

/** 单个历史轮展开时最多渲染的工具行数（沿用「上限 + 如实标注」的既有口径）。 */
export const TURN_EVIDENCE_RENDER_LIMIT = 50

/** 一轮工具活动的分组结果（事实层，不构造视图）。 */
interface TurnToolsGroup {
  userIndex: number
  turnSeq: number
  facts: ToolActivityFact[]
}

export function projectConversation(input: ConversationProjectionInput): ConversationProjection {
  const { chat } = input
  const load = describeConversationStatus({
    chat,
    connection: input.connection,
    switching: input.switching,
    loadError: input.loadError,
    rowCount: input.rowCount,
    ...(input.dataAgeText === undefined ? {} : { dataAgeText: input.dataAgeText }),
  })

  const latestUserIndex = lastTurnUserIndex(chat.messages)
  const latestUser = latestUserIndex === -1 ? undefined : chat.messages[latestUserIndex]
  const latestUserSeq = latestUser?.seq
  const lastMessage = chat.messages.at(-1)
  const groups = turnToolsGroupsOf(chat)
  const latestGroup = groups.at(-1)
  const currentTools = (latestGroup?.facts ?? []).map(projectToolActivity)
  const tools = currentTools.map((item) => item.view)
  const evidence = currentTools.map((item) => item.evidence)
  const evidenceOutcome = combineEvidenceOutcomes(evidence.map((item) => item.outcome))
  // U6：历史轮按轮折叠（没有工具事实的轮不生成条目，不留空条）。
  const history = groups
    .slice(0, -1)
    .map(historicalEvidenceOf)
    .filter((item): item is HistoricalToolEvidence => item !== null)
  const runningTools = tools.filter((activity) => activity.status === 'RUNNING')
  const streaming = chat.streaming !== null || chat.reasoningTurn !== null
  const hasGate = Object.keys(chat.humanGates).length > 0
  const turnActive = chat.turnActive || runningTools.length > 0
  const done = chat.turnDone
  const cancelled = done !== null
    && done.finishReason === 'interrupt'
    && latestUserSeq !== undefined
    && done.seq >= latestUserSeq
  const failed = lastMessage?.role === 'error'
  const answeredAfterUser = latestUserIndex !== -1
    && chat.messages.slice(latestUserIndex + 1).some((message) => message.role === 'assistant' || message.role === 'error')

  let phase: TurnPhase = 'IDLE'
  if (failed) phase = 'FAILED'
  else if (streaming) phase = 'STREAMING'
  else if (runningTools.length > 0) phase = 'TOOL_RUNNING'
  else if (cancelled && !turnActive) phase = 'CANCELLED'
  else if (turnActive && hasGate) phase = 'WAITING_USER'
  else if (turnActive && latestUser !== undefined && !answeredAfterUser) phase = 'WAITING_MODEL'
  else if (input.submittingText !== null && input.submittingText !== undefined) phase = 'SUBMITTING'
  else if (latestUser !== undefined && answeredAfterUser) phase = 'COMPLETED'

  const status = statusViewOf(phase, {
    chat,
    connection: input.connection,
    submittingText: input.submittingText ?? null,
    runningTools,
  })
  const canStop = canStopPhase(phase) && input.connection.kind === 'live'

  const retry = failed && latestUser !== undefined && lastMessage !== undefined
    ? {
        errorKey: lastMessage.key,
        text: latestUser.text,
        blockedByTools: tools.length > 0,
      }
    : null

  return { load, phase, tools, evidence, evidenceOutcome, history, status, canStop, retry, turnActive }
}

/**
 * 是否有一轮**真的在跑**（UI-INBOX-01 的「忙碌」口径）。
 *
 * 只用于呈现分流：忙碌时发出的消息需要一条「待送达」气泡（送达前可撤回），
 * 空闲时发出的消息就是普通消息，直接出现在对话里，**不渲染任何 inbox 构件**。
 * 判定只看既有 chat 事实（流式 / 推理 / 运行中的工具 / 等人工 / 这一轮未收尾），
 * 不新增状态源。
 */
export function conversationBusy(chat: ChatState): boolean {
  const running = chat.toolActivities.some((activity) => activity.status === 'RUNNING')
  const streaming = chat.streaming !== null || chat.reasoningTurn !== null
  const human = Object.keys(chat.humanGates).length > 0
  return streaming || running || human || chat.turnActive
}

/** 轻量判定：输入器只需知道「现在该不该显示停止」。 */
export function canStopConversationTurn(chat: ChatState, connection: ConnectionStatus): boolean {
  const running = chat.toolActivities.some((activity) => activity.status === 'RUNNING')
  const streaming = chat.streaming !== null || chat.reasoningTurn !== null
  const human = Object.keys(chat.humanGates).length > 0
  // 助手正文已落定、只差 TURN_DONE 的窗口里不再显示停止（没有可打断的输出了）。
  const waiting = chat.turnActive && chat.messages.at(-1)?.role !== 'assistant'
  return connection.kind === 'live' && (streaming || running || human || waiting)
}

function canStopPhase(phase: TurnPhase): boolean {
  return phase === 'WAITING_MODEL' || phase === 'STREAMING' || phase === 'TOOL_RUNNING' || phase === 'WAITING_USER'
}

function statusViewOf(
  phase: TurnPhase,
  input: {
    chat: ChatState
    connection: ConnectionStatus
    submittingText: string | null
    runningTools: ToolActivityView[]
  },
): TurnStatusView | null {
  if (phase === 'SUBMITTING') {
    const text = input.submittingText ?? ''
    return {
      phase,
      title: text.length === 0 ? '正在提交…' : `正在提交「${clip(text, 40)}」…`,
      detail: '还没有收到服务端回执：这条消息尚未确认送达。',
      canStop: false,
    }
  }
  if (phase === 'WAITING_MODEL') {
    const gap = input.chat.gap !== null
    const live = input.connection.kind === 'live'
    return {
      phase,
      title: live ? '已送达，等待模型响应…' : '连接中断，状态待恢复…',
      detail: gap
        ? '事件流有缺口：恢复后会继续补齐；当前状态以下一次快照为准。'
        : live
          ? '消息已进入会话；模型还没有产生第一段输出。'
          : '恢复连接后会继续；这条消息的送达状态暂时无法确认。',
      canStop: live,
    }
  }
  if (phase === 'TOOL_RUNNING') {
    const first = input.runningTools[0]
    return {
      phase,
      title: '已送达，正在执行工具…',
      detail: first === undefined
        ? '工具执行结果会显示在上方。'
        : `${first.actionSummary}${first.resourceLabel.length === 0 ? '' : `：${first.resourceLabel}`}`,
      canStop: input.connection.kind === 'live',
    }
  }
  if (phase === 'CANCELLED') {
    return {
      phase,
      title: '已停止当前一轮',
      detail: '可以继续发消息；已排队的消息会保留到下一轮。',
      canStop: false,
    }
  }
  return null
}

/** 事实 → 目标契约视图（纯投影；脱敏与截断都在这里）。 */
export function toolActivityViewOf(fact: ToolActivityFact): ToolActivityView {
  return projectToolActivity(fact).view
}

/** 事实 → 证据投影：摘要计数与展开明细共用**同一份** outcome 判定（不另造口径）。 */
function evidenceOfFact(fact: ToolActivityFact): ToolEvidenceView {
  return toolEvidenceOf({
    callId: fact.callId,
    toolName: fact.name,
    arguments: fact.arguments,
    ...(fact.resultText === undefined ? {} : { resultText: fact.resultText }),
    status: fact.status,
    ...(fact.errorReason === undefined ? {} : { errorReason: fact.errorReason }),
  })
}

function formatReadAttachmentResourceLabel(
  args: Record<string, unknown> | null,
  resultText: string | undefined,
): string {
  if (typeof resultText === 'string' && resultText.length > 0) {
    const match = /以下为\s+(《[^》]+》(?:\s*中的\s*.+?)?)\s*（([^，）]+)/u.exec(resultText)
    if (match?.[1] !== undefined && match?.[2] !== undefined) {
      return `${match[1].trim()} ${match[2].trim()}`
    }
    const zipCatalogMatch = /压缩包目录：(《[^》]+》)/u.exec(resultText)
    if (zipCatalogMatch?.[1] !== undefined) {
      return `${zipCatalogMatch[1]} 目录`
    }
  }
  const entry = typeof args?.entry === 'string' ? args.entry.trim() : ''
  if (entry.length > 0) return entry
  return ''
}

/** D6：一次解析同时得到「D1 工具卡」与「办事证据」两份只读投影。 */
export function projectToolActivity(fact: ToolActivityFact): {
  view: ToolActivityView
  evidence: ToolEvidenceView
} {
  const args = parseArgs(fact.arguments)
  const actionSummary = actionSummaryOf(fact.name, args)
  const resourceLabel = fact.name === 'read_attachment'
    ? formatReadAttachmentResourceLabel(args, fact.resultText)
    : resourceLabelOf(fact.name, args)
  const errorSummary = fact.status === 'FAILED'
    ? clip(fact.errorReason ?? fact.resultText ?? '', 200)
    : undefined
  const evidence = evidenceOfFact(fact)
  const resourceRef = resourceRefOf(evidence, args)
  const sourceUrl = sourceUrlOf(evidence, args)
  const artifactPath = firstArtifactPath(evidence)
  const touched = evidence.touchedPaths[0]
  const vaultCitations = fact.resultText === undefined ? [] : extractVaultCitations(fact.name, fact.resultText)
  const vaultWrite = extractVaultWriteOutcome(fact.name, fact.resultText)
  const view: ToolActivityView = {
    callId: fact.callId,
    toolName: fact.name,
    ...(fact.taskId === null || fact.taskId === undefined ? {} : { taskId: fact.taskId }),
    actionSummary,
    resourceLabel,
    status: fact.status,
    ...(errorSummary === undefined || errorSummary.length === 0 ? {} : { errorSummary }),
    ...(fact.rawLogRef === undefined ? {} : { rawLogRef: fact.rawLogRef }),
    ...(fact.resultText === undefined ? {} : { resultText: fact.resultText }),
    ...(resourceRef === undefined ? {} : { resourceRef }),
    ...(sourceUrl === undefined ? {} : { sourceUrl }),
    ...(artifactPath === undefined ? {} : { artifactId: `workspace:${artifactPath}` }),
    ...(evidence.exitCode === null ? {} : { exitCode: evidence.exitCode }),
    ...(evidence.diffVersion !== null
      ? { diffRef: `code_diff:v${String(evidence.diffVersion)}` }
      : touched === undefined ? {} : { diffRef: `file:${touched}` }),
    ...(vaultCitations.length === 0 ? {} : { vaultCitations }),
    ...(vaultWrite === undefined ? {} : { vaultWrite }),
  }
  return { view, evidence }
}

function resourceRefOf(evidence: ToolEvidenceView, args: Record<string, unknown> | null): string | undefined {
  if (evidence.kind === 'web-fetch') return evidence.webFetch?.url ?? undefined
  if (evidence.kind === 'web-search') return evidence.webSearch?.query ?? undefined
  const touched = evidence.touchedPaths[0]
  if (touched !== undefined) return touched
  if (evidence.command !== null) return evidence.command
  const raw = args?.path ?? args?.file_path ?? args?.file
  return typeof raw === 'string' && raw.length > 0 ? raw : undefined
}

function sourceUrlOf(evidence: ToolEvidenceView, args: Record<string, unknown> | null): string | undefined {
  const raw = evidence.webFetch?.url
    ?? (typeof args?.url === 'string' ? args.url : undefined)
  if (raw === undefined) return undefined
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined
  } catch {
    return undefined
  }
}

/** 证据里最像「单文件产物」的路径（优先清洗稿，再原文 / 元数据，最后命令触碰的文件）。 */
function firstArtifactPath(evidence: ToolEvidenceView): string | undefined {
  const ordered = [
    evidence.artifacts.page,
    evidence.artifacts.raw,
    evidence.artifacts.meta,
    evidence.touchedPaths[0],
  ]
  return ordered.find((path): path is string => typeof path === 'string'
    && path.length > 0
    && path !== '.'
    && path !== './'
    && path !== '/'
    && !path.startsWith('audit:'))
}

/**
 * 渲染行 = 消息 + 每轮工具证据 + 流式行 + 轮状态行。
 *
 * - **历史轮**（最后一条用户消息之前）的工具证据按轮折叠（U6），插在该轮用户消息之后，
 *   默认收起；没有工具事实的轮不生成行（不留空条）。
 * - **最新一轮**的工具卡保持现行展开式，插在最后一条用户消息之后；
 * - 工具卡插在流式 / 落定正文之前，状态行在最后：用户先看到「做了什么」，
 *   再看到「现在在等什么」。没有任何工具事实时不会生成工具行。
 */
export function conversationRowsOf(state: ChatState, projection: ConversationProjection): ConversationRow[] {
  const rows: ConversationRow[] = []
  const latestUserIndex = lastTurnUserIndex(state.messages)
  const toolsRow: ConversationRow | null = projection.tools.length > 0
    ? {
        kind: 'tools',
        key: `tools:${projection.tools[0]!.callId}`,
        activities: projection.tools,
        evidence: projection.evidence,
        outcome: projection.evidenceOutcome,
      }
    : null
  const historyRows = new Map<number, ConversationRow>()
  for (const group of projection.history) {
    historyRows.set(group.userIndex, { kind: 'history-tools', key: group.key, group })
  }
  const seqNotices: Array<
    | { seq: number; kind: 'bg-task-result'; notice: BackgroundTaskNoticeView }
    | { seq: number; kind: 'approval-card'; notice: ApprovalNoticeView }
  > = [
    ...state.backgroundTaskNotices
      .filter((notice) => notice.kind === 'result')
      .map((notice) => ({ seq: notice.seq, kind: 'bg-task-result' as const, notice })),
    ...state.approvalNotices
      .map((notice) => ({ seq: notice.seq, kind: 'approval-card' as const, notice })),
  ].sort((a, b) => a.seq - b.seq)
  let nextSeqNoticeIdx = 0
  const flushResultsBefore = (beforeSeq: number): void => {
    while (nextSeqNoticeIdx < seqNotices.length && seqNotices[nextSeqNoticeIdx]!.seq < beforeSeq) {
      const item = seqNotices[nextSeqNoticeIdx]!
      if (item.kind === 'bg-task-result') {
        rows.push({ kind: 'bg-task-result', key: `bg-res:${item.seq}`, notice: item.notice })
      } else {
        rows.push({ kind: 'approval-card', key: `apr:${item.notice.ticket.id}`, notice: item.notice })
      }
      nextSeqNoticeIdx += 1
    }
  }
  state.messages.forEach((message, index) => {
    if (message.seq !== undefined) flushResultsBefore(message.seq)
    rows.push({ kind: 'message', key: message.key, message })
    // 历史轮折叠证据行与该轮用户消息绑定（该轮没有工具事实时不会出现在表里）。
    const historyRow = historyRows.get(index)
    if (historyRow !== undefined) rows.push(historyRow)
    // 最新轮工具卡放在「最新一轮用户消息之后、任何后续错误 / 正文之前」：
    // 失败卡里「检查上方工具活动」的方向才是对的。
    if (toolsRow !== null && index === latestUserIndex) rows.push(toolsRow)
  })
  if (toolsRow !== null && latestUserIndex === -1) rows.push(toolsRow)
  flushResultsBefore(Number.POSITIVE_INFINITY)
  const streamingRow = streamingRowOf(state)
  if (streamingRow !== null) rows.push(streamingRow)
  if (projection.status !== null) {
    rows.push({ kind: 'status', key: `turn:${projection.status.phase}`, status: projection.status })
  }
  return rows
}

function streamingRowOf(state: ChatState): ConversationRow | null {
  if (state.streaming !== null) {
    return {
      kind: 'message',
      key: `s:${state.streaming.turn}`,
      message: {
        key: `s:${state.streaming.turn}`,
        role: 'assistant',
        text: state.streaming.text,
        status: 'streaming',
        turn: state.streaming.turn,
      },
    }
  }
  if (state.reasoning.length === 0 || state.reasoningTurn === null) return null
  return {
    kind: 'message',
    key: `s:${state.reasoningTurn}`,
    message: {
      key: `s:${state.reasoningTurn}`,
      role: 'assistant',
      text: '',
      status: 'streaming',
      turn: state.reasoningTurn,
    },
  }
}

/** 真正发起一轮的用户消息：跳过上下文边界 / 压缩摘要这类系统记录。 */
function isTurnUser(message: MessageView | undefined): boolean {
  if (message === undefined || message.role !== 'user') return false
  return message.sourceKind !== 'session-context-clear' && message.sourceKind !== 'compact-checkpoint'
}

function lastTurnUserIndex(messages: readonly MessageView[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isTurnUser(messages[index])) return index
  }
  return -1
}

/**
 * 按「用户消息边界」把工具活动分组（U6）：每轮的区间 = [该轮 user seq, 下一条轮 user seq)。
 * 只用 seq（服务端持久事实序），不猜轮号，也不另存一份事实。
 *
 * 边界之前（还没有任何用户消息）的工具活动不属于任何轮：保持原口径不展示（由终端条 / 任务页承担）。
 */
function turnToolsGroupsOf(chat: ChatState): TurnToolsGroup[] {
  const turns: Array<{ seq: number; userIndex: number }> = []
  chat.messages.forEach((message, index) => {
    if (!isTurnUser(message) || message.seq === undefined) return
    turns.push({ seq: message.seq, userIndex: index })
  })
  return turns.map((turn, index) => {
    const next = turns[index + 1]
    return {
      userIndex: turn.userIndex,
      turnSeq: turn.seq,
      facts: chat.toolActivities.filter((activity) => activity.seq >= turn.seq
        && (next === undefined || activity.seq < next.seq)),
    }
  })
}

/** 历史轮 → 折叠行数据（没有工具事实返回 null；只投影上限内的明细）。 */
function historicalEvidenceOf(group: TurnToolsGroup): HistoricalToolEvidence | null {
  if (group.facts.length === 0) return null
  const count = group.facts.length
  /**
   * U7：摘要计数按**证据 outcome**如实统计（与展开明细同一判定）：
   * - 非零退出码 / http_error：工具事实是 SUCCEEDED，但证据是 failed → 计入失败；
   * - need_auth / blocked：证据是 blocked → 单独「待授权」，不亮失败红点；
   * - isError 事实（status FAILED）继续计入失败（V4 回归口径不变），除非它本身就是 blocked。
   */
  const outcomes = group.facts.map((fact) => ({
    status: fact.status,
    outcome: evidenceOfFact(fact).outcome,
  }))
  const failedCount = outcomes.filter((item) => item.outcome === 'failed'
    || (item.status === 'FAILED' && item.outcome !== 'blocked')).length
  const pendingAuthCount = outcomes.filter((item) => item.outcome === 'blocked').length
  const shown = group.facts.slice(0, TURN_EVIDENCE_RENDER_LIMIT).map(projectToolActivity)
  return {
    key: `history-tools:${String(group.turnSeq)}`,
    turnSeq: group.turnSeq,
    userIndex: group.userIndex,
    activities: shown.map((item) => item.view),
    evidence: shown.map((item) => item.evidence),
    outcome: combineEvidenceOutcomes(shown.map((item) => item.evidence.outcome)),
    count,
    failedCount,
    pendingAuthCount,
    omittedCount: count - shown.length,
  }
}

// ───────────────────────── 工具动作 / 资源 ─────────────────────────

function parseArgs(raw: string): Record<string, unknown> | null {
  const text = raw.trim()
  if (text.length === 0) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

/** 工具名 → 用户可读动作（未知工具如实显示工具名，不编造能力）。 */
export function actionSummaryOf(name: string, args: Record<string, unknown> | null): string {
  const normalized = name.trim().toLowerCase().replace(/[-.]/gu, '_')
  const mapped = TOOL_ACTIONS[normalized]
  if (mapped !== undefined) return mapped
  if (normalized.includes('read') && normalized.includes('file')) return '读取文件'
  if (normalized.includes('write') && normalized.includes('file')) return '写入文件'
  if (normalized.includes('search')) return '搜索'
  if (normalized.includes('fetch') || normalized.includes('url')) return '读取网页'
  if (normalized.includes('command') || normalized.includes('shell') || normalized.includes('exec')) return '运行命令'
  if (args === null && name.trim().length === 0) return '调用工具'
  return `调用工具 ${name.trim().length === 0 ? '' : name.trim()}`.trim()
}

const TOOL_ACTIONS: Record<string, string> = {
  read_file: '读取文件',
  file_read: '读取文件',
  read_text: '读取文件',
  write_file: '写入文件',
  file_write: '写入文件',
  edit_file: '修改文件',
  apply_patch: '修改文件',
  list_dir: '列出目录',
  list_directory: '列出目录',
  ls: '列出目录',
  search_files: '搜索文件',
  grep: '搜索文件',
  find: '查找文件',
  web_search: '搜索网页',
  search_web: '搜索网页',
  web_fetch: '读取网页',
  fetch_url: '读取网页',
  read_url: '读取网页',
  fetch: '读取网页',
  read_attachment: '读取文件',
  manage_todo: '处理待办',
  manage_ledger: '整理账本',
  run_command: '运行命令',
  run_shell: '运行命令',
  shell: '运行命令',
  exec: '运行命令',
  execute: '运行命令',
}

/** 工具参数 → 脱敏后的资源摘要（命令 / 文件 / URL / 查询词）。 */
export function resourceLabelOf(name: string, args: Record<string, unknown> | null): string {
  if (args === null) return ''
  const raw = firstResource(args)
  if (raw.length === 0) return ''
  return redactResource(raw, name)
}

function firstResource(args: Record<string, unknown>): string {
  const command = args.command
  if (typeof command === 'string' && command.trim().length > 0) return command
  const argv = args.argv
  if (Array.isArray(argv)) {
    const parts = argv.filter((item): item is string => typeof item === 'string')
    if (parts.length > 0) return parts.join(' ')
  }
  for (const key of ['path', 'file_path', 'file', 'resource', 'url', 'query', 'q', 'pattern']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim().length > 0) return value
  }
  return ''
}

/**
 * 资源脱敏：隐藏常见密钥对、URL 凭据与令牌形状；控制字符与换行压平，超长截断。
 * 这是**展示层**脱敏，不改变审计 / 原始日志（原文仍由服务端保存）。
 */
export function redactResource(value: string, toolName = ''): string {
  let text = value.replace(/[\u0000-\u001f\u007f]/gu, ' ')
  text = text.replace(
    /\b(api[_-]?key|access[_-]?key|token|secret|password|passwd|authorization)\b(\s*[=:]\s*)([^\s&"']+)/giu,
    (_match, key: string, separator: string) => `${key}${separator}[已隐藏]`,
  )
  text = text.replace(/\b(sk|pk|ghp|gho|ghs|xox[abps])[-_][A-Za-z0-9._-]{8,}/gu, '[已隐藏]')
  text = text.replace(/(\/\/)[^/@\s]+@/gu, '$1[已隐藏]@')
  text = text.replace(/[?&](token|key|secret|password)=[^&\s]+/giu, (_match, key: string) => `&${key}=[已隐藏]`)
  text = text.replace(/\s+/gu, ' ').trim()
  if (text.length === 0) return ''
  const clipped = clip(text, 140)
  return toolName.length === 0 ? clipped : clipped
}

function clip(text: string, max: number): string {
  const oneLine = text.replace(/\s+/gu, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine
}
