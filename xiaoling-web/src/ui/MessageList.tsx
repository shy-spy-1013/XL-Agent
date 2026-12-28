import { beijingTodayYmd } from '@personal/assistant-daily/contract'
import { activeTool, assistantWaitingMood, latestHuman, latestTurnStart } from './assistant-waiting-mood.ts'
import type { ChatState } from '../store/apply-frame.ts'
import type { ReplyQuoteMeta } from '@personal/event-bus/reply-quote'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReplyCostDetail } from '@personal/cost-metering/contract'
import { retryConnection } from '../session.ts'
import { getLastDataAt, useChatStore } from '../store/chat-store.ts'
import type { BackgroundTaskNoticeView, ScheduleNoticeView, SessionFileNoticeView } from '../store/apply-frame.ts'
import { useAssistantTasksStore } from '../store/assistant-tasks-store.ts'
import { useSessionFilesStore } from '../store/session-files-store.ts'
import { AssistantTaskDispatchedCards, AssistantTaskResultCard } from './AssistantTaskCards.tsx'
import { ApprovalCard } from './ApprovalCard.tsx'
import { ScheduleNoticeCards } from './ScheduleNoticeCard.tsx'
import { SessionFileCards } from './SessionFileCard.tsx'
import { selectEffectiveSessionMeter, useCostMeterStore } from '../store/cost-meter-store.ts'
import { selectCurrentSession, useSessionStore } from '../store/session-store.ts'
import { useMessageLocate } from '../store/message-locate.ts'
import { formatDataAge } from '../shell/connection.ts'
import { useComposerSessionId } from './ComposerDraft.ts'
import { ConversationStaleBanner, ConversationStateView } from './ConversationState.tsx'
import { AssistantLiveToolStatus, AssistantWebSourcesFootnote } from './AssistantWebSources.tsx'
import {
  extractAssistantFileReadActivities,
  extractAssistantWebSources,
  type AssistantWebSourcesSummary,
} from './assistant-tool-sources.ts'
import { useConversationActivity } from './conversation-activity.ts'
import { conversationRowsOf, projectConversation } from './conversation-projection.ts'
import { useModelReadiness } from './model-readiness.ts'
import { deriveMessageThreading } from './message-threading.ts'
import { ReplyQuoteLine, type ComposerQuoteTarget } from './ReplyQuoteLine.tsx'
import { MessageRow, StreamingRow } from './MessageRow.tsx'
import { composerCommandPort } from './ComposerRuntime.ts'
import { TurnStatusRow } from './TurnStatusRow.tsx'

// 状态跟随会话与轮次，等待行被虚拟列表卸载或切到工具行也不能重置计时和防连点。
function useInlineStop(turn: string | null, toolCount: number, canStop: boolean) {
  const [elapsedTurn, setElapsedTurn] = useState<string | null>(null)
  const [stoppingTurn, setStoppingTurn] = useState<string | null>(null)
  useEffect(() => {
    setElapsedTurn(null)
    setStoppingTurn(null)
    if (turn === null) return
    const timer = window.setTimeout(() => setElapsedTurn(turn), 10_000)
    return () => window.clearTimeout(timer)
  }, [turn])

  if (!turn || !canStop || (elapsedTurn !== turn && toolCount < 3)) return null
  const stopping = stoppingTurn === turn
  const interrupt = async () => {
    if (stopping) return
    setStoppingTurn(turn)
    try {
      if ((await composerCommandPort().interrupt()).interrupted) return
    } catch { /* 连接失败时允许重试 */ }
    setStoppingTurn(current => current === turn ? null : current)
  }
  return (
    <button type="button" data-testid="assistant-inline-stop" disabled={stopping} onClick={() => void interrupt()}
      className="a-text-3 shrink-0 px-1.5 py-1 text-xs hover:underline disabled:opacity-50">
      {stopping ? '停止中…' : '停止'}
    </button>
  )
}

function stopRowKey(rows: ReturnType<typeof conversationRowsOf>) {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.kind === 'tools' || (row.kind === 'status' && row.status.phase !== 'TOOL_RUNNING')
      || (row.kind === 'message' && row.message.status === 'streaming')) return row.key
  }
}

function retryConversation(onRetryConnection?: () => void): void {
  if (onRetryConnection !== undefined) {
    onRetryConnection()
    return
  }
  retryConnection()
}

/**
 * 消息流（虚拟列表）。
 *
 * - 只渲染可视区 + `overscan` 行 → 1000+ 条历史 DOM 节点数有界（V5①）；
 * - 底部自动跟随，但用户往上滚就暂停跟随（`stickRef`），重新滚回底部再恢复；
 * - 行高不固定（文本换行），靠 `measureElement` 实测后回写。
 *
 * D1：行来源从「消息 + 流式」扩为「消息 + 工具证据 + 流式 + 轮状态」，
 * 状态与工具卡都由 `conversation-projection` 从同一份事件投影派生，不从 DOM 猜。
 * U6：历史轮证据按轮折叠（默认只渲染摘要行，展开才渲染明细），最新一轮保持现行展开式。
 */

const OVERSCAN = 6
const BOTTOM_SLACK_PX = 96

export interface QueuedUserBubble {
  readonly replyTo?: ReplyQuoteMeta
  readonly id: string
  readonly text: string
}

type DisplayRow =
  | ReturnType<typeof conversationRowsOf>[number]
  | (QueuedUserBubble & { readonly kind: 'queued-user'; readonly key: string })

export function MessageList(props: {
  locateEnabled?: boolean
  variant?: 'workbench' | 'assistant'
  bottomClearancePx?: number
  queuedMessages?: readonly QueuedUserBubble[]
  onQuoteMessage?: (target: ComposerQuoteTarget) => void
  onOpenSettings?: () => void
  onOpenMemory?: () => void
  onOpenSkill?: (id: string) => void
  onOpenSchedules?: (scheduleId?: string) => void
  onOpenPrices?: () => void
  onFocusComposer?: () => void
  onFollowUpTask?: (draftText: string) => void
  onRetrySubmit?: (input: { sessionId: string; text: string }) => Promise<{ accepted: boolean; code?: string; message?: string }>
  onInterrupt?: () => Promise<boolean>
  onRetryConnection?: () => void
} = {}) {
  const variant = props.variant ?? 'assistant'
  const assistantVariant = variant === 'assistant'
  const bottomClearancePx = assistantVariant ? (props.bottomClearancePx ?? 208) : 0
  const chat = useChatStore((state) => state.chat)
  const connection = useChatStore((state) => state.connection)
  const switching = useSessionStore((state) => state.switching)
  const loadError = useSessionStore((state) => state.loadError)
  const activitySessionId = useConversationActivity((state) => state.sessionId)
  const rawSubmittingText = useConversationActivity((state) => state.submittingText)
  const sessionId = useComposerSessionId()
  /** 提交中的临时提示只属于发起它的会话；切走会话不显示旧提交。 */
  const submittingText = activitySessionId === sessionId ? rawSubmittingText : null
  /** 离线 / 断线期间每 10s 推进一次年龄文案（这是本地面板时钟，不是数据轮询）。 */
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    if (connection.kind === 'live') return
    const timer = setInterval(() => setNow(Date.now()), 10_000)
    return () => clearInterval(timer)
  }, [connection.kind])
  const lastDataAt = getLastDataAt()
  const dataAgeText = lastDataAt === null ? null : formatDataAge(Math.max(0, now - lastDataAt))
  const streamingRowCount = chat.streaming !== null || chat.reasoningTurn !== null ? 1 : 0
  const projection = useMemo(
    () => projectConversation({
      chat,
      connection,
      switching,
      loadError,
      rowCount: chat.messages.length + streamingRowCount,
      dataAgeText,
      submittingText,
    }),
    [chat, connection, switching, loadError, streamingRowCount, dataAgeText, submittingText],
  )
  const mood = useMemo(() => {
    const user = latestHuman(chat)
    return assistantWaitingMood(activeTool(chat), user?.text ?? '')
  }, [chat])
  const status = projection.load
  const rawRows = useMemo(() => conversationRowsOf(chat, projection), [chat, projection])
  const assistantTurnRunning = projection.turnActive
    || chat.streaming !== null
    || chat.reasoningTurn !== null
    || projection.phase === 'SUBMITTING'
  const startSeq = assistantVariant && assistantTurnRunning ? latestTurnStart(chat)?.seq : undefined
  const inlineStop = useInlineStop(
    startSeq === undefined ? null : sessionId + ':' + startSeq,
    startSeq === undefined ? 0 : chat.toolActivities.filter(tool => tool.seq > startSeq).length,
    projection.canStop,
  )
  // 每轮只在最后一条等待行放一个入口。
  const stopRow = inlineStop && stopRowKey(rawRows)
  const assistantWebData = useMemo(() => {
    if (!assistantVariant) {
      return {
        sourcesByMessageKey: new Map<string, AssistantWebSourcesSummary>(),
        orphanHistorySources: new Map<string, AssistantWebSourcesSummary>(),
        fileReadsByMessageKey: new Map<string, string[]>(),
        orphanHistoryFileReads: new Map<string, string[]>(),
        latestTurnHasSettledAssistant: false,
        latestTurnSummary: null as AssistantWebSourcesSummary | null,
        latestTurnFileReads: [] as string[],
      }
    }
    const sourcesByMessageKey = new Map<string, AssistantWebSourcesSummary>()
    const orphanHistorySources = new Map<string, AssistantWebSourcesSummary>()
    const fileReadsByMessageKey = new Map<string, string[]>()
    const orphanHistoryFileReads = new Map<string, string[]>()
    const isTurnUserMsg = (index: number): boolean => {
      const msg = chat.messages[index]
      return msg !== undefined
        && msg.role === 'user'
        && msg.sourceKind !== 'session-context-clear'
        && msg.sourceKind !== 'compact-checkpoint'
    }
    const lastSettledAssistantInRange = (startIdx: number, endIdx: number): string | undefined => {
      let key: string | undefined
      for (let i = startIdx; i < endIdx; i += 1) {
        const msg = chat.messages[i]
        if (msg?.role === 'assistant' && msg.status === 'settled') key = msg.key
      }
      return key
    }

    let latestUserIdx = -1
    for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
      if (isTurnUserMsg(i)) {
        latestUserIdx = i
        break
      }
    }

    for (let h = 0; h < projection.history.length; h += 1) {
      const group = projection.history[h]!
      const nextGroup = projection.history[h + 1]
      const endIdx = nextGroup !== undefined
        ? nextGroup.userIndex
        : latestUserIdx > group.userIndex
          ? latestUserIdx
          : chat.messages.length
      const summary = extractAssistantWebSources(group.activities, group.evidence)
      const fileReads = extractAssistantFileReadActivities(group.activities)
      const targetKey = lastSettledAssistantInRange(group.userIndex + 1, endIdx)
      if (summary !== null) {
        if (targetKey !== undefined) sourcesByMessageKey.set(targetKey, summary)
        else orphanHistorySources.set(group.key, summary)
      }
      if (fileReads.length > 0) {
        if (targetKey !== undefined) fileReadsByMessageKey.set(targetKey, fileReads)
        else orphanHistoryFileReads.set(group.key, fileReads)
      }
    }

    const latestTargetKey = lastSettledAssistantInRange(latestUserIdx + 1, chat.messages.length)
    const latestTurnHasSettledAssistant = latestTargetKey !== undefined
    const latestTurnSummary = !assistantTurnRunning && projection.tools.length > 0
      ? extractAssistantWebSources(projection.tools, projection.evidence)
      : null
    const latestTurnFileReads = !assistantTurnRunning && projection.tools.length > 0
      ? extractAssistantFileReadActivities(projection.tools)
      : []
    if (latestTurnSummary !== null && latestTargetKey !== undefined) {
      sourcesByMessageKey.set(latestTargetKey, latestTurnSummary)
    }
    if (latestTurnFileReads.length > 0 && latestTargetKey !== undefined) {
      fileReadsByMessageKey.set(latestTargetKey, latestTurnFileReads)
    }
    return {
      sourcesByMessageKey,
      orphanHistorySources,
      fileReadsByMessageKey,
      orphanHistoryFileReads,
      latestTurnHasSettledAssistant,
      latestTurnSummary,
      latestTurnFileReads,
    }
  }, [assistantVariant, assistantTurnRunning, chat.messages, projection.history, projection.tools, projection.evidence])

  const showReplyCost = useCostMeterStore((state) => state.showReplyCost)
  const fetchedMeter = useCostMeterStore((state) => state.fetched)
  const effectiveMeter = selectEffectiveSessionMeter(chat.sessionMeter, fetchedMeter, sessionId)
  const repliesByTurn = effectiveMeter?.repliesByTurn ?? null
  const scheduleNoticesByMessageKey = useMemo(() => {
    const result = new Map<string, ScheduleNoticeView[]>()
    if (!assistantVariant || chat.scheduleNotices.length === 0) return result
    const lastKeyByTurn = new Map<number, string>()
    for (const message of chat.messages) {
      if (message.role === 'assistant' && message.status === 'settled' && message.turn !== undefined) {
        lastKeyByTurn.set(message.turn, message.key)
      }
    }
    for (const notice of chat.scheduleNotices) {
      if (notice.turn === null) continue
      const key = lastKeyByTurn.get(notice.turn)
      if (key === undefined) continue
      result.set(key, [...(result.get(key) ?? []), notice])
    }
    return result
  }, [assistantVariant, chat.scheduleNotices, chat.messages])
  const fileNoticesByMessageKey = useMemo(() => {
    const result = new Map<string, SessionFileNoticeView[]>()
    if (chat.fileNotices.length === 0) return result
    const lastKeyByTurn = new Map<number, string>()
    for (const message of chat.messages) {
      if (message.role === 'assistant' && message.status === 'settled' && message.turn !== undefined) {
        lastKeyByTurn.set(message.turn, message.key)
      }
    }
    for (const notice of chat.fileNotices) {
      if (notice.turn === null) continue
      const key = lastKeyByTurn.get(notice.turn)
      if (key === undefined) continue
      result.set(key, [...(result.get(key) ?? []), notice])
    }
    return result
  }, [chat.fileNotices, chat.messages])
  /** 阶段 1a：后台长任务派活状态卡按 turn 挂到该轮助手回复下方。 */
  const bgTaskDispatchedByMessageKey = useMemo(() => {
    const result = new Map<string, BackgroundTaskNoticeView[]>()
    if (!assistantVariant || chat.backgroundTaskNotices.length === 0) return result
    const lastKeyByTurn = new Map<number, string>()
    for (const message of chat.messages) {
      if (message.role === 'assistant' && message.status === 'settled' && message.turn !== undefined) {
        lastKeyByTurn.set(message.turn, message.key)
      }
    }
    for (const notice of chat.backgroundTaskNotices) {
      if (notice.kind !== 'dispatched' || notice.turn === null) continue
      const key = lastKeyByTurn.get(notice.turn)
      if (key === undefined) continue
      result.set(key, [...(result.get(key) ?? []), notice])
    }
    return result
  }, [assistantVariant, chat.backgroundTaskNotices, chat.messages])

  useEffect(() => {
    if (!assistantVariant || chat.backgroundTaskNotices.length === 0) return
    void useAssistantTasksStore.getState().load()
    const hasFileResult = chat.backgroundTaskNotices.some((n) => n.kind === 'result' && (n.files?.length ?? 0) > 0)
    if (hasFileResult && sessionId !== null) {
      void useSessionFilesStore.getState().loadList(sessionId)
    }
  }, [assistantVariant, chat.backgroundTaskNotices, sessionId])

  const rows = useMemo(() => {
    if (!assistantVariant) return rawRows
    return rawRows.filter((row) => {
      if (row.kind === 'history-tools') {
        return assistantWebData.orphanHistorySources.has(row.group.key)
          || assistantWebData.orphanHistoryFileReads.has(row.group.key)
      }
      if (row.kind === 'tools') {
        if (assistantTurnRunning) return true
        return !assistantWebData.latestTurnHasSettledAssistant
          && (assistantWebData.latestTurnSummary !== null || assistantWebData.latestTurnFileReads.length > 0)
      }
      if (row.kind === 'status') {
        if (row.status.phase === 'TOOL_RUNNING' && projection.tools.length > 0) return false
      }
      return true
    })
  }, [assistantVariant, assistantTurnRunning, assistantWebData, projection.tools.length, rawRows])
  const tasks = useAssistantTasksStore(state => assistantVariant ? state.items : undefined)
  const threading = useMemo(() => assistantVariant
    ? deriveMessageThreading({ messages: chat.messages, backgroundTaskNotices: chat.backgroundTaskNotices }, rows, tasks)
    : null, [assistantVariant, chat.messages, chat.backgroundTaskNotices, rows, tasks])

  // 循环跳转位置保留在列表层，虚拟行卸载或任务刷新都不会重置；切会话时清空。
  const repliesRef = useRef(threading?.repliesByUserSeq)
  const lastReply = useRef(new Map<number, number>())
  useLayoutEffect(() => { repliesRef.current = threading?.repliesByUserSeq }, [threading])
  useLayoutEffect(() => { lastReply.current.clear() }, [sessionId])
  const onJumpToSeq = useCallback((seq: number) => {
    useMessageLocate.getState().request({ sessionId, seq })
  }, [sessionId])
  const onJumpToReply = useCallback((userSeq: number) => {
    const replies = repliesRef.current?.get(userSeq)
    if (!replies?.length) return
    const last = lastReply.current.get(userSeq)
    const index = replies.findIndex(reply => reply.seq === last)
    const next = replies[(index + 1) % replies.length]!
    lastReply.current.set(userSeq, next.seq)
    onJumpToSeq(next.seq)
  }, [onJumpToSeq])

  const displayRows: DisplayRow[] = useMemo(() => {
    const queued = props.queuedMessages ?? []
    if (queued.length === 0) return rows
    return [
      ...rows,
      ...queued.map((item) => ({
        kind: 'queued-user' as const,
        key: `queued-user:${item.id}`,
        ...item,
      })),
    ]
  }, [props.queuedMessages, rows])

  // 日期与消息共用虚拟行，保留原有的序号映射和高度测量。
  const today = beijingTodayYmd()
  const dates = useMemo(() => {
    const map = new Map<number, string>()
    let previous = ''
    const yesterday = beijingTodayYmd(Date.now() - 86400000)
    displayRows.forEach((row, i) => {
      if (row.kind !== 'message' || !row.message.time) return
      const day = beijingTodayYmd(row.message.time)
      if (day === previous) return
      previous = day
      const [y,m,d] = day.split('-')
      const prefix = day === today ? '今天 · ' : day === yesterday ? '昨天 · ' : y + '年'
      map.set(i, prefix + Number(m) + '月' + Number(d) + '日')
    })
    return map
  }, [displayRows, today])
  const archived = useSessionStore((state) => selectCurrentSession(state)?.archived === true)
  const modelReadiness = useModelReadiness(status.phase === 'empty')
  const parentRef = useRef<HTMLDivElement | null>(null)
  const stickRef = useRef(true)
  const lastScrollHeightRef = useRef(0)
  const [stick, setStick] = useState(true)
  /** 可视区高度：内容不满一屏时用它把消息整体贴到底部（聊天惯例形态）。 */
  const [viewportHeight, setViewportHeight] = useState(0)

  const virtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 96,
    overscan: OVERSCAN,
    paddingEnd: bottomClearancePx,
    getItemKey: (index) => displayRows[index]?.key ?? index,
  })

  /**
   * 搜索结果定位（D3 §5）：`sessionId + messageSeq` 深链，不是只打开会话顶部。
   * 目标消息在虚拟列表里可能尚未渲染；按行 index 滚动后再由 measureElement 校正。
   * 快照尚未到达 / 正在切换时等待；等到了仍找不到 → 如实提示（不伪造定位）。
   */
  // 主对话在往期页仍挂载以保留草稿，只有可见列表消费定位。
  const locateTarget = useMessageLocate((state) => props.locateEnabled === false ? null : state.target)
  const clearLocate = useMessageLocate((state) => state.clear)
  const [located, setLocated] = useState<typeof locateTarget>(null)
  const locatedSeq = located?.sessionId === sessionId ? located.seq : null
  useEffect(() => {
    if (locateTarget === null || locateTarget.sessionId !== sessionId || switching) return
    if (rows.length === 0) return
    const index = rows.findIndex(row => (row.kind === 'approval-card' || (assistantVariant && row.kind === 'bg-task-result'))
      ? row.notice.seq === locateTarget.seq
      : row.kind === 'message' && row.message.seq === locateTarget.seq)
    if (index >= 0) {
      stickRef.current = false
      setStick(false)
      setLocated(locateTarget)
      const smooth = assistantVariant && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      // 卡片可能比估高大很多。对齐画布起点，利用顶部安全留白，末卡由底部留白兜住。
      const card = rows[index]?.kind === 'bg-task-result' || rows[index]?.kind === 'approval-card'
      virtualizer.scrollToIndex(index, { align: card ? 'start' : 'center', behavior: smooth ? 'smooth' : 'auto' })
      clearLocate()
      return
    }
    const timer = setTimeout(() => {
      useChatStore.getState().setNotice({
        kind: 'info',
        code: 'search/locate-miss',
        message: '已回到对话，暂时找不到这条原消息。',
      })
      clearLocate()
    }, 1_500)
    return () => clearTimeout(timer)
  }, [assistantVariant, clearLocate, locateTarget, rows, sessionId, switching, virtualizer])

  // 高亮只持续几秒；不改变消息内容 / 状态。
  useEffect(() => {
    if (located === null) return
    const timer = setTimeout(() => setLocated(null), 5_000)
    return () => clearTimeout(timer)
  }, [located])

  useEffect(() => {
    const element = parentRef.current
    if (element === null) return
    const observer = new ResizeObserver(() => {
      setViewportHeight(element.clientHeight)
    })
    observer.observe(element)
    setViewportHeight(element.clientHeight)
    return () => {
      observer.disconnect()
    }
  }, [])

  const onScroll = useCallback(() => {
    const element = parentRef.current
    if (element === null) return
    const prevHeight = lastScrollHeightRef.current
    const currHeight = element.scrollHeight
    lastScrollHeightRef.current = currHeight
    // 点击追问时，浏览器可能先滚回旧底部，再把滚动事件与引用栏增高合并到同一帧。
    const visibleEnd = element.scrollTop + element.clientHeight
    const atPreviousEnd = currHeight > prevHeight && Math.abs(prevHeight - visibleEnd) <= 1
    if (assistantVariant && prevHeight > 0 && currHeight !== prevHeight && (stickRef.current || atPreviousEnd)) {
      if (!stickRef.current) {
        stickRef.current = true
        setStick(true)
      }
      element.scrollTop = currHeight
      return
    }
    const distance = currHeight - visibleEnd
    const next = distance <= BOTTOM_SLACK_PX
    if (stickRef.current !== next) {
      stickRef.current = next
      setStick(next)
    }
  }, [assistantVariant])

  const lastKey = displayRows.length === 0 ? '' : displayRows[displayRows.length - 1]?.key ?? ''
  const lastText = displayRows.length === 0 ? '' : textOfRow(displayRows[displayRows.length - 1]!)
  const totalSize = virtualizer.getTotalSize()
  const assistantTotalSize = assistantVariant ? totalSize : 0
  const bottomOffset = assistantVariant ? 0 : Math.max(0, viewportHeight - totalSize)

  const pinAssistantBottom = useCallback(() => {
    const el = parentRef.current
    if (el === null) return
    lastScrollHeightRef.current = el.scrollHeight
    el.scrollTop = el.scrollHeight
  }, [])

  // 输入框增高后，在浏览器绘制前跟随新的底部留白。上翻阅读时保持位置。
  useLayoutEffect(() => {
    if (assistantVariant && stickRef.current) pinAssistantBottom()
  }, [assistantVariant, bottomClearancePx, pinAssistantBottom])

  // 新行 / 流式文本增长时跟随到底部（用户上滚时不打扰）。
  useEffect(() => {
    if (!stickRef.current || displayRows.length === 0) return
    if (assistantVariant) {
      // 直接滚到含动态底部留白的最底部，避免 scrollToIndex 在留白前停住或胶囊增高后遮住末尾。
      pinAssistantBottom()
      const id = requestAnimationFrame(() => {
        if (stickRef.current) pinAssistantBottom()
      })
      return () => cancelAnimationFrame(id)
    }
    virtualizer.scrollToIndex(displayRows.length - 1, { align: 'end' })
  }, [assistantVariant, bottomClearancePx, displayRows.length, lastKey, lastText, assistantTotalSize, viewportHeight, pinAssistantBottom, virtualizer])

  return (
    <div className={`relative flex min-h-0 min-w-0 max-w-full flex-1 flex-col overflow-hidden ${assistantVariant ? 'bg-transparent' : 'bg-white'}`}>
      {rows.length > 0 && status.phase === 'failed-stale' ? (
        <ConversationStaleBanner status={status} variant={variant} onRetry={() => retryConversation(props.onRetryConnection)} />
      ) : null}
      {chat.gap === null ? null : (
        <div
          data-testid="conversation-gap"
          className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-amber-300 bg-amber-100 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/80 dark:text-amber-200"
        >
          <span className="font-medium">正在同步最新消息…</span>
          <details data-testid="conversation-gap-technical" className="min-w-0 text-[10px] text-amber-900/80 dark:text-amber-200/80">
            <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2">技术细节</summary>
            <span className="mt-0.5 block break-all font-mono">
              期望 seq {chat.gap.expected} / 已见 {chat.gap.received}
            </span>
          </details>
          <span className="min-w-0 flex-1 text-[11px] opacity-80">
            补齐前不会跳过或伪造连续；如果长时间停在这里，可以重试连接。
          </span>
          <button
            type="button"
            data-testid="conversation-gap-retry"
            onClick={() => retryConversation(props.onRetryConnection)}
            className="shrink-0 rounded border border-amber-400 px-2 py-0.5 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
          >
            {assistantVariant ? '立即重连' : '重试连接'}
          </button>
        </div>
      )}
      <div ref={parentRef} onScroll={onScroll} data-testid="message-scroll" className={`min-h-0 min-w-0 max-w-full flex-1 overflow-y-auto ${assistantVariant ? 'xl-chat-scroll pb-4 pt-32 sm:pt-36' : 'pb-2'}`}>
        {displayRows.length === 0 ? (
          <ConversationStateView
            status={status}
            onRetry={() => retryConversation(props.onRetryConnection)}
            modelReadiness={modelReadiness}
            archived={archived}
            variant={variant}
            onOpenSettings={props.onOpenSettings}
          />
        ) : (
          <div
            className="relative w-full"
            data-testid="message-canvas"
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              // 内容比一屏矮时整体下移，使最后一条消息贴住输入框上方（聊天惯例）。
              ...(bottomOffset > 0 ? { transform: `translateY(${bottomOffset}px)` } : {}),
            }}
          >
            {virtualizer.getVirtualItems().map((item) => {
              const row = displayRows[item.index]
              if (row === undefined) return null
              return (
                <div
                  key={row.key}
                  ref={virtualizer.measureElement}
                  data-index={item.index}
                  className="absolute left-0 top-0 w-full"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {dates.has(item.index) && <div data-testid="chat-date" className="xl-date a-text-2">{dates.get(item.index)}</div>}
                  {row.kind === 'queued-user' ? (
                    <div
                      data-testid="queued-user-message"
                      className="mx-auto flex w-full max-w-[720px] flex-col items-end px-4 py-2"
                    >
                      <ReplyQuoteLine replyTo={row.replyTo} align="right" onJumpToSeq={onJumpToSeq} />
                      <div className="a-user-bubble a-text max-w-[82%] whitespace-pre-wrap min-w-0 [overflow-wrap:anywhere] rounded-[20px] rounded-br-[6px] px-4 py-2.5 text-[15px] leading-relaxed">
                        {row.text}
                      </div>
                      <span className="mt-0.5 pr-1 text-[11px] a-text-3">排队中</span>
                    </div>
                  ) : renderRow(row, projection.retry, sessionId, locatedSeq, variant, {
                    chat, mood, threading, inlineStop: stopRow === row.key ? inlineStop : null,
                    onJumpToSeq,
                    onJumpToReply,
                    assistantTurnRunning,
                    assistantWebData,
                    repliesByTurn,
                    scheduleNoticesByMessageKey,
                    fileNoticesByMessageKey,
                    bgTaskDispatchedByMessageKey,
                    showReplyCost,
                    onOpenSkill: props.onOpenSkill,
                    onOpenSchedules: props.onOpenSchedules,
                    onOpenSettings: props.onOpenSettings,
                    onOpenMemory: props.onOpenMemory,
                    onOpenPrices: props.onOpenPrices,
                    onFocusComposer: props.onFocusComposer,
                    onQuoteMessage: props.onQuoteMessage,
                    onFollowUpTask: props.onFollowUpTask,
                    onRetrySubmit: props.onRetrySubmit,
                    onInterrupt: props.onInterrupt,
                  })}
                </div>
              )
            })}
          </div>
        )}
      </div>
      {stick ? null : (
        <button
          type="button"
          data-testid="jump-to-bottom"
          onClick={() => {
            stickRef.current = true
            setStick(true)
            if (displayRows.length === 0) return
            if (assistantVariant) {
              pinAssistantBottom()
              requestAnimationFrame(() => {
                if (stickRef.current) pinAssistantBottom()
              })
            } else {
              virtualizer.scrollToIndex(displayRows.length - 1, { align: 'end' })
            }
          }}
          style={assistantVariant ? { bottom: `${Math.max(144, bottomClearancePx - 12)}px` } : undefined}
          className={assistantVariant
            ? 'min-h-10 absolute right-6 z-20 inline-flex items-center gap-1.5 rounded-full border a-border a-surface px-3.5 text-xs font-medium a-text shadow-md backdrop-blur transition-all a-hover active:scale-95'
            : 'absolute bottom-4 right-6 inline-flex items-center gap-1.5 rounded-full border border-zinc-200/80 bg-white/95 px-3 py-1.5 text-xs font-medium text-zinc-700 shadow-md backdrop-blur transition-all hover:bg-zinc-50 hover:text-zinc-900 active:scale-95'}
        >
          <span aria-hidden="true" className={`text-[11px] ${assistantVariant ? 'a-text-3' : 'text-zinc-400'}`}>↓</span>
          <span>回到最新</span>
        </button>
      )}
    </div>
  )
}

function renderRow(
  row: ReturnType<typeof conversationRowsOf>[number],
  retry: ReturnType<typeof projectConversation>['retry'],
  sessionId: string,
  locatedSeq: number | null,
  variant: 'workbench' | 'assistant',
  callbacks: {
    threading: ReturnType<typeof deriveMessageThreading> | null
    onJumpToSeq: (seq: number) => void
    onJumpToReply: (userSeq: number) => void
    assistantTurnRunning: boolean
    assistantWebData: {
      sourcesByMessageKey: Map<string, AssistantWebSourcesSummary>
      orphanHistorySources: Map<string, AssistantWebSourcesSummary>
      fileReadsByMessageKey: Map<string, string[]>
      orphanHistoryFileReads: Map<string, string[]>
      latestTurnHasSettledAssistant: boolean
      latestTurnSummary: AssistantWebSourcesSummary | null
      latestTurnFileReads: string[]
    }
    chat: ChatState
    inlineStop: React.ReactNode
    mood: ReturnType<typeof assistantWaitingMood>
    repliesByTurn: Readonly<Record<string, ReplyCostDetail>> | null
    scheduleNoticesByMessageKey: ReadonlyMap<string, ScheduleNoticeView[]>
    fileNoticesByMessageKey: ReadonlyMap<string, SessionFileNoticeView[]>
    bgTaskDispatchedByMessageKey: ReadonlyMap<string, BackgroundTaskNoticeView[]>
    showReplyCost: boolean
    onOpenSkill?: (id: string) => void
    onOpenSchedules?: (scheduleId?: string) => void
    onOpenSettings?: () => void
    onOpenMemory?: () => void
    onOpenPrices?: () => void
    onFocusComposer?: () => void
    onQuoteMessage?: (target: ComposerQuoteTarget) => void
    onFollowUpTask?: (draftText: string) => void
    onRetrySubmit?: (input: { sessionId: string; text: string }) => Promise<{ accepted: boolean; code?: string; message?: string }>
    onInterrupt?: () => Promise<boolean>
  },
) {
  const target = callbacks.threading?.replyToByRowKey.get(row.key)
  const runText = target && callbacks.threading?.runOriginalBySeq.get(target.targetSeq)
  const replyTo = target && runText ? { ...target, fullText: runText } : target
  if (row.kind === 'bg-task-result') {
    return (
      <AssistantTaskResultCard
        notice={row.notice}
        located={variant === 'assistant' && row.notice.seq === locatedSeq}
        replyTo={replyTo}
        onJumpToSeq={callbacks.onJumpToSeq}
        onQuote={callbacks.onQuoteMessage}
      />
    )
  }
  if (row.kind === 'approval-card') {
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 py-1">
        <ApprovalCard
          ticket={row.notice.ticket}
          located={variant === 'assistant' && row.notice.seq === locatedSeq}
          replyTo={replyTo}
          onJumpToSeq={callbacks.onJumpToSeq}
          {...(callbacks.onFollowUpTask === undefined ? {} : { onModifyPrompt: callbacks.onFollowUpTask })}
        />
      </div>
    )
  }
  if (row.kind === 'tools') {
    if (variant === 'assistant') {
      if (callbacks.assistantTurnRunning) {
        const pendingProxyCount = useChatStore.getState().chat.pendingVisionProxyNotices.reduce((sum, n) => sum + n.imageCount, 0)
        return <AssistantLiveToolStatus inlineStop={callbacks.inlineStop} mood={callbacks.chat.reasoningTurn === null && !callbacks.chat.streaming ? callbacks.mood : undefined} activities={row.activities} visionProxyCount={pendingProxyCount} />
      }
      const summary = callbacks.assistantWebData.latestTurnSummary
      const fileReads = callbacks.assistantWebData.latestTurnFileReads
      if (summary === null && fileReads.length === 0) return null
      return (
        <div className="mx-auto w-full max-w-[720px] px-4 py-1">
          {fileReads.length === 0 ? null : (
            <div data-testid="assistant-file-read-activity" className="mb-1 flex flex-col gap-0.5 text-xs a-text-3">
              {fileReads.map((line) => <p key={line} className="truncate">{line}</p>)}
            </div>
          )}
          {summary === null ? null : <AssistantWebSourcesFootnote summary={summary} />}
        </div>
      )
    }
    return null
  }
  if (row.kind === 'history-tools') {
    if (variant === 'assistant') {
      const summary = callbacks.assistantWebData.orphanHistorySources.get(row.group.key)
      const fileReads = callbacks.assistantWebData.orphanHistoryFileReads.get(row.group.key) ?? []
      if (summary === undefined && fileReads.length === 0) return null
      return (
        <div className="mx-auto w-full max-w-[720px] px-4 py-1">
          {fileReads.length === 0 ? null : (
            <div data-testid="assistant-file-read-activity" className="mb-1 flex flex-col gap-0.5 text-xs a-text-3">
              {fileReads.map((line) => <p key={line} className="truncate">{line}</p>)}
            </div>
          )}
          {summary === undefined ? null : <AssistantWebSourcesFootnote summary={summary} />}
        </div>
      )
    }
    return null
  }
  if (row.kind === 'status') return <TurnStatusRow inlineStop={callbacks.inlineStop} mood={callbacks.mood} status={row.status} variant={variant} onInterrupt={callbacks.onInterrupt} />
  const message = row.message
  if (message.status === 'streaming') {
    const chat = callbacks.chat
    return (
      <StreamingRow
        inlineStop={callbacks.inlineStop}
        mood={callbacks.mood}
        text={message.text}
        reasoning={variant === 'assistant' ? chat.reasoningDetail ?? chat.reasoning : chat.reasoning}
        variant={variant}
        {...(chat.tools.at(-1) === undefined ? {} : { lastTool: chat.tools.at(-1) })}
      />
    )
  }
  const retryForRow = retry !== null && retry.errorKey === message.key ? retry : null
  const webSources = variant === 'assistant'
    ? callbacks.assistantWebData.sourcesByMessageKey.get(message.key)
    : undefined
  const baseFileReads = variant === 'assistant'
    ? (callbacks.assistantWebData.fileReadsByMessageKey.get(message.key) ?? [])
    : []
  const proxyLine = variant === 'assistant' && (message.visionProxyImageCount ?? 0) > 0
    ? [`DeepSeek Flash 代看了 ${message.visionProxyImageCount} 张图`]
    : []
  const fileReads = [...proxyLine, ...baseFileReads]
  const replyCost = message.role === 'assistant' && message.status === 'settled' && message.turn !== undefined && callbacks.repliesByTurn !== null
    ? callbacks.repliesByTurn[String(message.turn)]
    : undefined
  const scheduleNotices = callbacks.scheduleNoticesByMessageKey.get(message.key)
  const fileNotices = callbacks.fileNoticesByMessageKey.get(message.key)
  const bgTaskDispatched = callbacks.bgTaskDispatchedByMessageKey.get(message.key)
  const messageRow = (
    <MessageRow
      sessionId={sessionId}
      skillNotice={message.skillNotice}
      modelFailover={message.modelFailover}
      onOpenSkill={callbacks.onOpenSkill}
      imageAttachments={message.imageAttachments}
      reaction={message.seq === undefined ? undefined : callbacks.chat.reactionsByUserSeq[message.seq]}
      reasoning={message.reasoning}
      onQuote={callbacks.onQuoteMessage}
      role={message.role}
      replyCount={message.seq === undefined ? 0 : callbacks.threading?.repliesByUserSeq.get(message.seq)?.length ?? 0}
      onJumpToReply={callbacks.onJumpToReply}
      text={message.text}
      status={message.status}
      messageKey={message.key}
      variant={variant}
      showReplyCost={callbacks.showReplyCost}
      {...(replyCost === undefined ? {} : { replyCost })}
      {...(webSources === undefined ? {} : { webSources })}
      {...(fileReads.length === 0 ? {} : { fileReads })}
      {...(message.fileAttachments === undefined || message.fileAttachments.length === 0 ? {} : { fileAttachments: message.fileAttachments })}
      {...(callbacks.onOpenSettings === undefined ? {} : { onOpenSettings: callbacks.onOpenSettings })}
      {...(callbacks.onOpenMemory === undefined ? {} : { onOpenMemory: callbacks.onOpenMemory })}
      {...(callbacks.onOpenPrices === undefined ? {} : { onOpenPrices: callbacks.onOpenPrices })}
      {...(callbacks.onFocusComposer === undefined ? {} : { onFocusComposer: callbacks.onFocusComposer })}
      {...(callbacks.onRetrySubmit === undefined ? {} : { onRetrySubmit: callbacks.onRetrySubmit })}
      {...(message.seq === undefined ? {} : { seq: message.seq })}
      {...(message.turn === undefined ? {} : { turn: message.turn })}
      {...(message.error === undefined ? {} : { errorCode: message.error.code })}
      {...(message.sourceKind === undefined ? {} : { sourceKind: message.sourceKind })}
      {...(message.triggerKind === undefined ? {} : { triggerKind: message.triggerKind })}
      {...(message.memoryNotices === undefined ? {} : { memoryNotices: message.memoryNotices })}
      {...(locatedSeq === null || message.seq !== locatedSeq ? {} : { located: true })}
      {...(retryForRow === null
        ? {}
        : {
            retrySessionId: sessionId,
            retryText: retryForRow.text,
            retryErrorKey: retryForRow.errorKey,
            retryBlockedByTools: retryForRow.blockedByTools,
          })}
    />
  )
  const quote = message.role === 'user' ? message.replyTo : undefined
  const original = quote && callbacks.threading?.originalBySeq.get(quote.targetSeq)
  const explicit = quote && original ? { ...quote, fullText: original } : quote
  if (explicit === undefined && replyTo === undefined && scheduleNotices === undefined && fileNotices === undefined && bgTaskDispatched === undefined) return messageRow
  return (
    <>
      {replyTo && (
        <div className="mx-auto flex w-full max-w-[720px] flex-col px-4 pt-2">
          <ReplyQuoteLine replyTo={replyTo} onJumpToSeq={callbacks.onJumpToSeq} />
        </div>
      )}
      {explicit && (
        <div className="mx-auto -mb-2 flex w-full max-w-[720px] flex-col px-4 pt-2">
          <ReplyQuoteLine replyTo={explicit} align="right" onJumpToSeq={callbacks.onJumpToSeq} />
        </div>
      )}
      {messageRow}
      {fileNotices === undefined ? null : <SessionFileCards notices={fileNotices} themed={variant !== 'assistant'} />}
      {scheduleNotices === undefined ? null : (
        <ScheduleNoticeCards notices={scheduleNotices} {...(callbacks.onOpenSchedules === undefined ? {} : { onOpenSchedules: callbacks.onOpenSchedules })} />
      )}
      {bgTaskDispatched === undefined ? null : <AssistantTaskDispatchedCards notices={bgTaskDispatched} onJumpToSeq={callbacks.onJumpToSeq} />}
    </>
  )
}

function textOfRow(row: DisplayRow): string {
  if (row.kind === 'queued-user') return row.text
  if (row.kind === 'message') return row.message.text
  if (row.kind === 'bg-task-result') return row.notice.title
  if (row.kind === 'approval-card') return row.notice.ticket.title
  if (row.kind === 'status') return row.status.title
  if (row.kind === 'history-tools') return `本轮 ${String(row.group.count)} 次工具调用`
  return row.activities.map((activity) => activity.callId).join(',')
}
