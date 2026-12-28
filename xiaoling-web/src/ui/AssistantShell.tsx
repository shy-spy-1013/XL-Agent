import type { AssistantTaskView } from '@personal/assistant-tasks/contract'
import { findTaskSourceSeq, formatQuotePreview } from './message-threading.ts'
import { clearComposerDraft, draftPersistHint, readComposerDraft, writeComposerDraft } from './ComposerDraft.ts'
import { approvalTitle } from './calendar-api.ts'
import { AssistantOrb } from './AssistantOrb.tsx'
import { reflectTheme, useTabMotion } from './surface-motion.ts'
import { truncateGraphemes, type ReplyQuoteMeta } from '@personal/event-bus/reply-quote'
import { ReplyArrow, type ComposerQuoteTarget } from './ReplyQuoteLine.tsx'
import type { AttachFileInput, AttachImageResponse } from '@personal/event-bus/board-contract'
import {
  ASSISTANT_FILE_ACCEPT,
  ASSISTANT_NON_VISION_FILE_ACCEPT,
  modelVisionKey,
  resolveModelVisionMode,
} from '@personal/document-reader/contract'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { rpc } from '../protocol/rpc.ts'
import { useChatStore } from '../store/chat-store.ts'
import { selectEffectiveSessionMeter, useCostMeterStore } from '../store/cost-meter-store.ts'
import { usePersonalMemoryStore } from '../store/personal-memory-store.ts'
import { useProviderStore } from '../store/provider-store.ts'
import { selectMainAssistantSession, useSessionStore } from '../store/session-store.ts'
import { useSettingsStore } from '../store/settings-store.ts'
import { interruptRun, retryConnection, submitText } from '../session.ts'
import { AddModelPanel } from './AddModelPanel.tsx'
import { MAX_PENDING_ATTACHMENTS, uploadImageFile, type PendingAttachment } from './ComposerAttachments.ts'
import { ComposerFileCards } from './FileAttachmentCards.tsx'
import {
  hasBusyFileAttachments,
  isImageFileCandidate,
  kindLabelForFileName,
  nextPendingFileLocalId,
  precheckFileBeforeUpload,
  readyFileAttachmentRefs,
  removePendingFile,
  runFileAttachmentUpload,
  type PendingFileAttachment,
} from './FileAttachmentUpload.ts'
import { MessageList } from './MessageList.tsx'
import { displayText } from '../store/personal-skills-store.ts'
import { PersonalMemoryPanel } from './PersonalMemoryPanel.tsx'
import { ContextMeterRing } from './ContextMeterRing.tsx'
import { BudgetAlertBanner } from './BudgetAlertBanner.tsx'
import { CostDashboardView } from './CostDashboardView.tsx'
import { AssistantDailyView } from './AssistantDailyView.tsx'
import { useVoiceInput, consumeSharedDraft } from './VoiceInput.tsx'
import { AssistantScheduleView } from './AssistantScheduleView.tsx'
import { AssistantTasksView } from './AssistantTasksView.tsx'
import { AssistantTaskDetailModal } from './AssistantTaskCards.tsx'
import { AssistantTaskToasts } from './AssistantTaskToasts.tsx'
import { AssistantLegacyArchiveView } from './AssistantLegacyArchiveView.tsx'
import { ScheduleReminderComposerCards, ScheduleReminderToasts, useScheduleInboxPolling } from './ScheduleReminderAlerts.tsx'
import { useAssistantScheduleStore } from '../store/assistant-schedule-store.ts'
import { useAssistantTasksPolling, useAssistantTasksStore } from '../store/assistant-tasks-store.ts'
import { ensureServiceWorkerRegistered, useAssistantNotificationsStore } from '../store/assistant-notifications-store.ts'
import { useMessageLocate } from '../store/message-locate.ts'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'
import { WeixinChannelCard } from './WeixinChannelCard.tsx'
import { ConnectionCard } from './CalendarConnections.tsx'
import { ConnectorsSettingsCard } from './ConnectorsSettingsCard.tsx'
import { NotificationSettingsCard } from './NotificationSettingsCard.tsx'
import { WelcomeUpgradeModal } from './WelcomeUpgradeModal.tsx'
import { XiaolingLogo } from './XiaolingLogo.tsx'
import { ReplyCostDisplayCard } from './ReplyCostDisplayCard.tsx'
import { SearchProviderCard } from './SearchProviderCard.tsx'
import { needsAssistantModelGuidance } from './assistant-model-guidance.ts'
import { resolveAssistantSelectedModel } from './assistant-tool-sources.ts'
import { greetingForHour, readAssistantTheme, writeAssistantTheme, type AssistantTheme } from './assistant-theme.ts'
import { shellIcon } from './icons.ts'
import { useSessionFilesStore } from '../store/session-files-store.ts'
import { FilePreviewPane } from './FilePreviewPane.tsx'
import {
  FRIEND_OWNER_PROVIDER_ID,
  FRIEND_QUOTA_EXCEEDED_MESSAGE,
  FRIEND_TURNS_EXCEEDED_MESSAGE,
  isFriendCustomCredentialRef,
  type FriendQuotaView,
} from '@personal/friend-mode/contract'
import { friendLogout, useFriendStore } from '../store/friend-store.ts'
import { DockSearch, tabs, useRowLocation, type Destination, type DockTab } from './DockSearch.tsx'
import { Clippings, Watches, useDockFeed } from './DockPanels.tsx'
import { VoiceSettings } from './VoiceSettings.tsx'


type AssistantTab = 'chat' | 'tasks' | 'memory' | 'legacy' | 'cost' | 'settings'
type SettingsSubTab = 'models' | 'connectors' | 'weixin' | 'notifications' | 'voice'

const SETTINGS_SUBTABS: readonly { id: SettingsSubTab; label: string }[] = [
  { id: 'models', label: 'API 与模型' },
  { id: 'connectors', label: '账户连接' },
  { id: 'weixin', label: '微信助手' },
  { id: 'notifications', label: '通知与推送' },
  { id: 'voice', label: '语音与分享' },
]

const SUGGESTIONS: readonly { icon: string; label: string; prompt: string }[] = [
  { icon: 'sun', label: '今天 AI 圈有什么大事', prompt: '今天 AI 圈有什么值得关注的新动态？' },
  { icon: 'spark', label: '帮我理清一个想法', prompt: '帮我梳理一下这周最该优先推进的 3 件事' },
  { icon: 'grid', label: '列一张简明对比表', prompt: '对比一下我常用工具的优缺点，用简表给我看' },
]

/** 等新创建/切换的会话拿到初始快照并回到 live 再投递首条消息，防止 session/switching 竞态拒收。 */
function waitForSessionReady(sessionId: string, timeoutMs = 5_000): Promise<boolean> {
  const readyNow = (): boolean => {
    const s = useSessionStore.getState()
    const c = useChatStore.getState()
    return s.currentSessionId === sessionId && !s.switching && c.connection.kind === 'live'
  }
  if (readyNow()) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubSession()
      unsubChat()
      resolve(ok)
    }
    const check = (): void => {
      if (readyNow()) {
        finish(true)
        return
      }
      const s = useSessionStore.getState()
      if (s.currentSessionId !== null && s.currentSessionId !== sessionId) finish(false)
    }
    const timer = setTimeout(() => finish(readyNow()), timeoutMs)
    const unsubSession = useSessionStore.subscribe(check)
    const unsubChat = useChatStore.subscribe(check)
  })
}

export function AssistantShell() {
  const [tab, setTab] = useState<AssistantTab>('chat')
  const [settingsSubTab, setSettingsSubTab] = useState<SettingsSubTab>('models')
  const [costSubpage, setCostSubpage] = useState<'overview' | 'prices'>('overview')
  const [addModelSignal, setAddModelSignal] = useState(0)
  const isFriendMode = useFriendStore((state) => !state.ownerConfirmed || state.account?.role === 'friend')
  const friendLoaded = useFriendStore((state) => state.loaded)
  useEffect(() => {
    // 表单只响应本次「新增模型」，切换分组再回来时不重复打开。
    if (tab !== 'settings' || settingsSubTab !== 'models') setAddModelSignal(0)
  }, [tab, settingsSubTab])
  const [scheduleEditId, setScheduleEditId] = useState<string | null>(null)
  /** 阶段 1a：从「顺着追问」或空态示例传入对话输入框的文本指令。 */
  const [composerSignal, setComposerSignal] = useState<{ seq: number; text: string; autoSend: boolean } | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  /** 电脑宽屏（≥1024px）侧栏常驻在左侧；用户点收起后记住，手机仍是临时弹出。 */
  const isWideScreen = useWideScreen()
  const [sidebarPinned, setSidebarPinnedState] = useState<boolean>(() => readSidebarPinned())
  const setSidebarPinned = useCallback((pinned: boolean) => {
    setSidebarPinnedState(pinned)
    writeSidebarPinned(pinned)
  }, [])
  const wide = useWideScreen('(min-width: 1200px)')
  const filePane = useSessionFilesStore(state => state.pane)
  const fileCount = useSessionFilesStore(state => state.items.length)
  const [panel, setPanel] = useState<Exclude<DockTab, 'files'> | null>(null)
  const [searchFiles, setSearchFiles] = useState(false)
  const dock = filePane ? 'files' : panel
  const overlay = !!dock && !wide
  const sidebarDocked = isWideScreen && sidebarPinned && !overlay
  const [search, setSearch] = useState(false)
  const [target, setTarget] = useState<Destination | null>(null)
  useEffect(() => {
    if (!filePane) {
      setSearchFiles(false)
      return
    }
    setPanel(null)
    if (filePane.mode === 'preview') setTarget(null)
  }, [filePane])
  const missed = useRowLocation(target, dock)
  const feed = useDockFeed(dock === 'watches')
  const center = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (center.current) center.current.inert = overlay
  }, [overlay])
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !event.isComposing) {
        event.preventDefault()
        if (document.querySelector('dialog[open]') && !search) return
        setDrawerOpen(false)
        setSearch(!search)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [search])
  useScheduleInboxPolling()
  useAssistantTasksPolling()
  const runningTaskCount = useAssistantTasksStore((state) =>
    state.items.filter((item) => item.status === 'queued' || item.status === 'running' || item.status === 'waiting_approval').length,
  )
  const [theme, setTheme] = useState<AssistantTheme>(() => readAssistantTheme())
  const currentSessionId = useSessionStore((state) => state.currentSessionId)
  const sessions = useSessionStore((state) => state.sessions)
  const sessionLoading = useSessionStore((state) => state.loading)
  const sessionSwitching = useSessionStore((state) => state.switching)
  const sessionError = useSessionStore((state) => state.error)
  const sessionLoadError = useSessionStore((state) => state.loadError)
  const connection = useChatStore((state) => state.connection)
  const chat = useChatStore((state) => state.chat)
  const catalog = useSettingsStore((state) => state.catalog)
  const fetchCatalog = useSettingsStore((state) => state.fetchCatalog)
  const [creating, setCreating] = useState(false)
  const [sessionsReady, setSessionsReady] = useState(false)
  const [pendingNewChat, setPendingNewChat] = useState(false)
  // 空白迎屏尚无晓灵会话，暂存选择，首发创建后再写入该会话。
  const [pendingRouteId, setPendingRouteId] = useState<string | null>(null)
  const [shellError, setShellError] = useState<string | null>(null)

  const assistantSessions = useMemo(
    () => sessions.filter((entry) => entry.origin === 'assistant'),
    [sessions],
  )
  const mainAssistantSession = useMemo(() => selectMainAssistantSession(sessions), [sessions])
  const [legacyJump, setLegacyJump] = useState<{ sessionId: string } | null>(null)
  const legacySessions = useMemo(
    () => assistantSessions.filter(entry => entry.legacyArchive || entry.archived || entry.sessionId === legacyJump?.sessionId),
    [assistantSessions, legacyJump],
  )
  const activeAssistantSession = currentSessionId === null
    ? null
    : (assistantSessions.find((entry) => entry.sessionId === currentSessionId) ?? null)

  const archived = !pendingNewChat && (activeAssistantSession?.archived === true || activeAssistantSession?.legacyArchive === true)
  const bootstrapFailed = sessionsReady && !sessionLoading && mainAssistantSession === null && sessionError !== null
  // 只有主对话需要等待首次内容，往期聊天由只读视图自行加载。
  const waitingForMainSession = tab !== 'legacy' && !archived && (
    !sessionsReady
    || (mainAssistantSession !== null && (activeAssistantSession === null || currentSessionId !== mainAssistantSession.sessionId))
    || (activeAssistantSession !== null && !pendingNewChat && (sessionSwitching || chat.topic !== activeAssistantSession.topic))
  )
  const streamFailedBeforeSnapshot = waitingForMainSession && (
    sessionLoadError !== null || connection.kind === 'offline' || connection.kind === 'reconnecting'
    || connection.kind === 'incompatible' || connection.kind === 'stopped'
  )
  const loadFailed = bootstrapFailed || streamFailedBeforeSnapshot
  const hydrating = waitingForMainSession && !loadFailed
  const loadErrorDetail = bootstrapFailed ? sessionError.code : (sessionLoadError?.code ?? `connection/${connection.kind}`)

  const bootstrapSessions = useCallback(() => {
    void useSessionStore.getState().bootstrap().finally(() => setSessionsReady(true))
  }, [])

  function retryLoad() {
    const store = useSessionStore.getState()
    if (bootstrapFailed) {
      // 先回到加载态，清错时不能短暂进入新对话并切换草稿。
      setSessionsReady(false)
      store.clearError()
      bootstrapSessions()
      return
    }
    retryConnection()
    if (mainAssistantSession !== null && store.currentSessionId !== mainAssistantSession.sessionId) {
      void store.selectSession(mainAssistantSession.sessionId)
    }
  }

  // 晓灵入口自己完成会话列表引导、模型目录与记忆条数读取。
  useEffect(() => {
    if (!useSessionStore.getState().loading) bootstrapSessions()
    void fetchCatalog()
    void usePersonalMemoryStore.getState().load()
    void useProviderStore.getState().fetchProviders()
    void useAssistantNotificationsStore.getState().registerCurrentDevice()
    void useAssistantNotificationsStore.getState().load()
    void ensureServiceWorkerRegistered()
  }, [bootstrapSessions, fetchCatalog])

  useEffect(() => {
    if (!friendLoaded) return
    void useAssistantConnectorsStore.getState().load()
  }, [friendLoaded])

  // 步骤 3：监听服务端跨端通知变化信号，立即刷新任务/提醒/通知状态（秒级跨端消撤）。
  const notificationSignal = useChatStore((state) => state.chat.notificationSignal)
  const [approvalTarget, setApprovalTarget] = useState('')
  const targetTicket = useAssistantConnectorsStore(state => state.approvalsById[approvalTarget])
  const pendingApproval = useAssistantConnectorsStore(state => Object.values(state.approvalsById).find(ticket => ticket.status === 'pending'))
  useEffect(() => {
    if (!friendLoaded) return
    void useAssistantConnectorsStore.getState().syncApprovals(chat.approvalNotices.map(item => item.ticket.id))
  }, [friendLoaded, chat.approvalNotices, notificationSignal])
  useEffect(() => {
    if (notificationSignal === 0) return
    void useAssistantTasksStore.getState().load()
    void useAssistantScheduleStore.getState().pollInbox()
    void useAssistantNotificationsStore.getState().load()
    if (friendLoaded) {
      void useAssistantConnectorsStore.getState().load()
    }
  }, [notificationSignal, friendLoaded])

  // 冷启动时确认卡晚于 URL 到达，等主对话事件恢复再定位。
  useEffect(() => {
    if (!approvalTarget || tab !== 'chat') return
    const match = chat.approvalNotices.find(item => item.ticket.id === approvalTarget)
    // 右栏发起的变更只有审批账本记录，不一定有对应聊天消息。
    if (!match && targetTicket?.status === 'pending' && targetTicket.sessionId === currentSessionId &&
      targetTicket.kind === 'external_write' && targetTicket.title.endsWith('外部日程')) {
      changeDock('watches')
      setApprovalTarget('')
      return
    }
    if (!match || match.ticket.sessionId !== currentSessionId) return
    useMessageLocate.getState().request({ sessionId: match.ticket.sessionId, seq: match.seq })
    setApprovalTarget('')
  }, [approvalTarget, tab, currentSessionId, chat.approvalNotices, targetTicket])

  // 步骤 3：接收系统推送点击（URL 参数或 Service Worker postMessage）→ 明确标记已读并定位。
  useEffect(() => {
    if (!friendLoaded || typeof window === 'undefined') return
    const handleNotificationTarget = (eventKey: string, taskId: string, fireId: string, approvalId = '') => {
      setTab('chat')
      if (eventKey.length > 0 || taskId.length > 0 || fireId.length > 0 || approvalId.length > 0) {
        void useAssistantNotificationsStore.getState().markRead({
          ...(eventKey.length > 0 ? { eventKey } : {}),
          ...(taskId.length > 0
            ? { sourceId: taskId }
            : fireId.length > 0
              ? { sourceId: fireId }
              : approvalId.length > 0
                ? { sourceId: approvalId }
                : {}),
        })
      }
      if (taskId.length > 0) {
        void useAssistantTasksStore.getState().load().then(() => {
          useAssistantTasksStore.getState().openDetail(taskId)
        })
      }
      if (fireId.length > 0) {
        void useAssistantScheduleStore.getState().markRead(fireId)
      }
      setApprovalTarget(approvalId)
      if (approvalId.length > 0) {
        void useAssistantConnectorsStore.getState().syncApprovals([approvalId])
        void useAssistantConnectorsStore.getState().load()
      }
    }
    const params = new URLSearchParams(window.location.search)
    const notifyEvent = params.get('notifyEvent') ?? ''
    const taskId = params.get('taskId') ?? ''
    const fireId = params.get('fireId') ?? ''
    const approvalId = params.get('approvalId') ?? ''
    if (notifyEvent.length > 0 || taskId.length > 0 || fireId.length > 0 || approvalId.length > 0) {
      handleNotificationTarget(notifyEvent, taskId, fireId, approvalId)
      params.delete('notifyEvent')
      params.delete('taskId')
      params.delete('fireId')
      params.delete('approvalId')
      const qs = params.toString()
      const cleanUrl = `${window.location.pathname}${qs.length > 0 ? `?${qs}` : ''}${window.location.hash}`
      window.history.replaceState(null, '', cleanUrl)
    }
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; eventKey?: unknown; sourceId?: unknown; kind?: unknown } | null
      if (data?.type !== 'xiaoling-notification-click') return
      const kind = typeof data.kind === 'string' ? data.kind : ''
      const sourceId = typeof data.sourceId === 'string' ? data.sourceId : ''
      handleNotificationTarget(
        typeof data.eventKey === 'string' ? data.eventKey : '',
        kind === 'bg_task' || kind === 'schedule_ai' ? sourceId : '',
        kind === 'schedule_reminder' ? sourceId : '',
        kind === 'approval' ? sourceId : '',
      )
    }
    navigator.serviceWorker?.addEventListener('message', onSwMessage)
    return () => {
      navigator.serviceWorker?.removeEventListener('message', onSwMessage)
    }
  }, [friendLoaded])

  // 唯一连续主对话引导：等 sessions bootstrap 完成后自动选中唯一主对话；没有时进入未创建空态。
  useEffect(() => {
    if (!sessionsReady || sessionLoading || bootstrapFailed) return
    if (tab === 'legacy') return
    if (mainAssistantSession !== null) {
      if (pendingNewChat) setPendingNewChat(false)
      if (currentSessionId !== mainAssistantSession.sessionId) {
        void useSessionStore.getState().selectSession(mainAssistantSession.sessionId)
      }
      return
    }
    if (!pendingNewChat && activeAssistantSession === null) {
      setPendingNewChat(true)
    }
  }, [sessionsReady, sessionLoading, bootstrapFailed, tab, pendingNewChat, mainAssistantSession, activeAssistantSession, currentSessionId])

  useEffect(() => {
    if (currentSessionId === null) return
    // 切换会话后设置页必须显示「该会话真实对应的模型」，不能只在首次挂载读一次目录。
    void fetchCatalog()
  }, [currentSessionId, fetchCatalog])

  const settingsTabs = useTabMotion(tab === 'settings' ? settingsSubTab : null)
  const dockTabs = useTabMotion(dock)
  useLayoutEffect(() => { writeAssistantTheme(theme) }, [theme])
  const toggleTheme = useCallback(() => {
    reflectTheme(() => setTheme(current => current === 'light' ? 'dark' : 'light'))
  }, [])

  const ensureAssistantChat = useCallback(async (): Promise<string | null> => {
    const store = useSessionStore.getState()
    const existing = store.sessions.find((entry) => entry.sessionId === store.currentSessionId && entry.origin === 'assistant')
    if (!pendingNewChat && existing !== undefined) return existing.sessionId
    if (creating) return null
    setCreating(true)
    setShellError(null)
    try {
      const ok = await store.createSession(undefined, { origin: 'assistant' })
      if (!ok) {
        const reason = useSessionStore.getState().error?.message ?? '会话服务没有给出原因'
        useSessionStore.getState().clearError()
        setShellError(`新对话没有创建成功：${reason}。可以再试一次。`)
        return null
      }
      const createdId = useSessionStore.getState().currentSessionId
      if (createdId === null) return null
      const createdEntry = useSessionStore.getState().sessions.find(
        (entry) => entry.sessionId === createdId && entry.origin === 'assistant',
      )
      if (createdEntry === undefined) return null
      setPendingNewChat(false)
      const ready = await waitForSessionReady(createdId)
      if (!ready || useSessionStore.getState().currentSessionId !== createdId) return null
      return createdId
    } finally {
      setCreating(false)
    }
  }, [creating, pendingNewChat])

  const returnToMainChat = useCallback(() => {
    setShellError(null)
    setDrawerOpen(false)
    setTab('chat')
    if (mainAssistantSession !== null) {
      setPendingNewChat(false)
      if (useSessionStore.getState().currentSessionId !== mainAssistantSession.sessionId) {
        void useSessionStore.getState().selectSession(mainAssistantSession.sessionId)
      }
    } else {
      setPendingNewChat(true)
    }
  }, [mainAssistantSession])

  const selectChat = useCallback((sessionId: string, task?: AssistantTaskView) => {
    setShellError(null)
    const isLegacyTarget = sessionId !== mainAssistantSession?.sessionId
      && assistantSessions.some(entry => entry.sessionId === sessionId)
    if (isLegacyTarget) {
      setLegacyJump({ sessionId })
      setTab('legacy')
    }
    void useSessionStore.getState().selectSession(sessionId).then(async (ok) => {
      if (!ok) return
      setPendingNewChat(false)
      setDrawerOpen(false)
      setTab(isLegacyTarget ? 'legacy' : 'chat')
      if (!task || !await waitForSessionReady(sessionId)) return
      const session = useSessionStore.getState()
      const chat = useChatStore.getState().chat
      if (session.currentSessionId !== sessionId || chat.topic !== session.currentTopic) return
      const seq = findTaskSourceSeq(task, chat)
      if (seq !== undefined) useMessageLocate.getState().request({ sessionId, seq, query: task.title })
    })
  }, [assistantSessions, mainAssistantSession])

  const locateApproval = () => {
    if (!pendingApproval) return
    setApprovalTarget(pendingApproval.id)
    if (currentSessionId === pendingApproval.sessionId) setTab('chat')
    else selectChat(pendingApproval.sessionId)
  }

  const restoreArchivedChat = useCallback(async (sessionId: string) => {
    const ok = await useSessionStore.getState().setArchived(sessionId, false)
    if (!ok) {
      const reason = useSessionStore.getState().error?.message ?? '会话服务没有给出原因'
      useSessionStore.getState().clearError()
      setShellError(`恢复没有完成：${reason}`)
    }
  }, [])

  const isSubpage = tab !== 'chat'
  // 文件搜索指向主对话文件，关闭后往期页恢复自己会话的文件。
  const filesSessionId = (tab === 'legacy' && !searchFiles ? activeAssistantSession : mainAssistantSession)?.sessionId ?? null
  const fileNoticeCount = chat.fileNotices.length
  useEffect(() => {
    const files = useSessionFilesStore.getState()
    const reopen = files.sessionId !== filesSessionId && files.pane?.mode === 'list'
    void files.loadList(filesSessionId)
    if (reopen) files.openList()
  }, [filesSessionId, fileNoticeCount])
  const fileListReady = useSessionFilesStore(state => state.loaded && !state.loading)
  useEffect(() => {
    const url = new URL(window.location.href)
    const id = url.searchParams.get('previewFile')
    if (!id || !sessionsReady || sessionLoading || sessionSwitching) return
    if (mainAssistantSession && (filesSessionId !== mainAssistantSession.sessionId || tab !== 'chat')) {
      returnToMainChat()
      return
    }
    const files = useSessionFilesStore.getState()
    if (mainAssistantSession && (!fileListReady || files.loading || files.sessionId !== filesSessionId)) return
    if (mainAssistantSession && files.items.some(file => file.id === id && file.sessionId === filesSessionId)) {
      void files.openPreview(id)
    } else {
      setShellError('当前对话找不到这个文件，请确认登录的账号和文件是否有效。')
    }
    url.searchParams.delete('previewFile')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [sessionsReady, sessionLoading, sessionSwitching, mainAssistantSession, filesSessionId, tab, fileListReady, returnToMainChat])
  const hasActiveAssistant = !pendingNewChat && activeAssistantSession !== null
  const turnRunning = hasActiveAssistant && (
    chat.turnActive
    || chat.streaming !== null
    || chat.reasoningTurn !== null
    || chat.toolActivities.some((activity) => activity.status === 'RUNNING')
  )
  const inActiveConversation = tab === 'chat' && !hydrating && !loadFailed && !pendingNewChat && (chat.messages.length > 0 || turnRunning)
  const activeSessionTitle = pendingNewChat
    ? '新对话'
    : (activeAssistantSession?.title ?? '新对话')
  const loadFriendStatus = useFriendStore((state) => state.load)
  const loadAccount = useFriendStore((state) => state.loadAccount)
  useEffect(() => { void loadAccount() }, [loadAccount])
  useEffect(() => {
    void loadFriendStatus()
    const timer = window.setInterval(() => { void loadFriendStatus() }, 30_000)
    return () => window.clearInterval(timer)
  }, [loadFriendStatus])
  useEffect(() => {
    if (!turnRunning) void loadFriendStatus()
  }, [turnRunning, loadFriendStatus])
  function changeDock(next: DockTab | null, destination: Destination | null = null) {
    setTarget(destination)
    setDrawerOpen(false)
    const files = useSessionFilesStore.getState()
    setSearchFiles(next === 'files' && destination !== null)
    if (next === 'files') {
      setPanel(null)
      files.openList()
    } else {
      files.closePane()
      setPanel(next)
    }
  }
  function jump(to: Destination) {
    const { area, hit, query } = to
    setSearch(false)
    if (area === 'chat') {
      changeDock(null)
      const sessionId = String(hit.locator.sessionId)
      const seq = Number(hit.locator.seq)
      const legacy = hit.locator.legacy === 1 || sessionId !== mainAssistantSession?.sessionId
      if (legacy) selectChat(sessionId)
      else returnToMainChat()
      if (!legacy || seq > 0) useMessageLocate.getState().request({ sessionId, seq, query })
      else useMessageLocate.getState().clear()
    } else if (area === 'skills') {
      changeDock(null, to)
      setTab('memory')
    } else if (area === 'memory') {
      changeDock(null, to)
      const store = usePersonalMemoryStore.getState()
      store.setCategory('all')
      store.setQuery('')
      void store.load(query)
      setTab('memory')
    } else {
      changeDock(area === 'calendar' ? 'watches' : area, to)
    }
  }
  const openModelSettings = () => {
    setSettingsSubTab('models')
    setTab('settings')
  }
  // 常驻与弹出共用同一组动作；弹出式选完就收起，常驻时 setDrawerOpen(false) 无副作用。
  const drawerProps = {
    activeTab: tab,
    legacyCount: legacySessions.length,
    onOpenTab: (next: AssistantTab) => {
      changeDock(null)
      if (next === 'chat') {
        returnToMainChat()
        return
      }
      if (next === 'legacy') setLegacyJump(null)
      if (next === 'cost') setCostSubpage('overview')
      setTab(next)
    },
  }

  return (
    <div
      data-testid="assistant-shell"
      data-mode="assistant"
      data-assistant-theme={theme}
      data-section={tab}
      data-store-session-id={currentSessionId ?? ''}
      data-sidebar-docked={sidebarDocked ? 'true' : 'false'}
      className={`${theme === 'dark' ? 'dark ' : ''}a-bg a-text relative flex h-full min-h-0 w-full flex-row overflow-hidden`}
    >
      {sidebarDocked ? <AssistantSessionDrawer docked {...drawerProps} onClose={() => setSidebarPinned(false)} /> : null}
      <div ref={center} className="xl-center relative flex min-h-0 min-w-0 flex-1 flex-col">
      <header
        data-testid="assistant-header"
        className={isSubpage
          ? 'z-10 flex h-14 shrink-0 items-center justify-between gap-2 px-3.5 sm:px-5'
          : 'xl-chat-header absolute inset-x-0 top-0 z-20 pointer-events-none px-3.5 sm:px-5'}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {sidebarDocked ? null : (
          <button
            type="button"
            data-testid="assistant-sessions-toggle"
            aria-label="打开菜单"
            onClick={() => {
              if (isWideScreen) {
                setSidebarPinned(true)
              } else setDrawerOpen((open) => !open)
            }}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl a-text-2 a-hover transition-colors"
          >
            {shellIcon('sidebar', 'h-[19px] w-[19px]')}
          </button>
          )}
          {isSubpage ? (
            <button
              type="button"
              data-testid={tab === 'cost' && costSubpage === 'prices' ? 'assistant-back-cost' : 'assistant-back-chat'}
              onClick={() => {
                if (tab === 'cost' && costSubpage === 'prices') {
                  setCostSubpage('overview')
                } else {
                  returnToMainChat()
                }
              }}
              className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-xl px-2.5 text-sm a-text-2 a-hover transition-colors"
            >
              {shellIcon('chevron-left', 'h-4 w-4')}
              <span>{tab === 'cost' && costSubpage === 'prices' ? '返回费用' : '返回对话'}</span>
            </button>
          ) : null}
          <span
            data-testid="assistant-header-title"
            className="sr-only"
          >
            {inActiveConversation ? activeSessionTitle : ''}
          </span>
        </div>

        {!isSubpage && (
          <AssistantOrb chat={chat} running={turnRunning} approval={pendingApproval?.status === 'pending'}
            count={runningTaskCount} open={pendingApproval ? locateApproval : () => setTab('tasks')} />
        )}
        <div className="flex shrink-0 items-center gap-1">
          <button type="button" data-testid="assistant-search-button" aria-label="全局搜索" title="全局搜索（⌘K / Ctrl+K）"
            className="xl-head-action a-text-2 a-hover" onClick={() => setSearch(true)}>
            {shellIcon('search', 'size-[18px]')}<span>搜索</span>
          </button>
          <button type="button" data-testid="assistant-dock-button" aria-label="工作台" title="工作台" aria-expanded={!!dock}
            className={'xl-head-action a-text-2 a-hover relative ' + (dock ? 'a-active' : '')}
            onClick={() => changeDock(dock ? null : 'todo')}>
            {shellIcon('daily', 'size-[18px]')}<span>工作台</span>
            {feed.badge > 0 && <b data-testid="assistant-dock-count" className="xl-count">{feed.badge > 99 ? '99+' : feed.badge}</b>}
          </button>
          <button
            type="button"
            data-testid="assistant-theme-toggle"
            aria-label={theme === 'light' ? '切至深邃暗黑' : '切至温润米白'}
            title={theme === 'light' ? '切换深邃暗黑' : '切换温润米白'}
            onClick={toggleTheme}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl a-text-2 a-hover transition-colors"
          >
            {shellIcon(theme === 'light' ? 'moon' : 'sun', 'h-[17px] w-[17px]')}
          </button>
        </div>
      </header>

      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {isSubpage && friendLoaded && pendingApproval?.status === 'pending' ? (
          <button
            type="button"
            data-testid="pending-approval-hint"
            className="mx-auto mt-2 flex w-[calc(100%-2rem)] max-w-[720px] shrink-0 items-center justify-between gap-3 rounded-xl border px-4 py-2 text-xs"
            style={{ backgroundColor: 'var(--a-warn-bg)', borderColor: 'var(--a-warn-border)', color: 'var(--a-warn-text)' }}
            onClick={locateApproval}
          >
            <span className="truncate">待你确认 · {displayText(approvalTitle(pendingApproval.title))}</span>
            <span className="shrink-0 font-medium">回对话查看 →</span>
          </button>
        ) : null}
        {shellError !== null ? (
          <div
            data-testid="assistant-shell-error"
            role="alert"
            className="a-err-banner mx-auto mt-2 flex w-full max-w-[720px] items-center justify-between gap-2 rounded-2xl px-4 py-2.5 text-xs"
          >
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{shellError}</span>
            <button
              type="button"
              aria-label="关闭提示"
              onClick={() => setShellError(null)}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl a-hover"
            >
              {shellIcon('close', 'h-3.5 w-3.5')}
            </button>
          </div>
        ) : null}
        <div data-testid="assistant-toast-stack" className="relative z-30 order-last mr-3 mb-[max(12px,env(safe-area-inset-bottom))] flex max-h-[42%] w-[calc(100%-1.5rem)] max-w-[420px] shrink-0 flex-col gap-2 self-end overflow-y-auto rounded-2xl shadow-md empty:hidden sm:mr-4 sm:mb-4">
          <ScheduleReminderToasts
            activeSessionId={pendingNewChat ? null : (activeAssistantSession?.sessionId ?? null)}
            inChat={tab === 'chat'}
            onOpenSession={selectChat}
          />
          {tab !== 'tasks' && <AssistantTaskToasts onOpenSession={selectChat} />}
        </div>
        <div className={tab === 'chat' ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden' : 'hidden'}>
          <ChatTab
            visible={tab === 'chat' && !overlay && !search && !drawerOpen}
            pendingNewChat={pendingNewChat}
            archived={archived}
            hydrating={hydrating}
            loadFailed={loadFailed}
            loadErrorDetail={loadErrorDetail}
            onRetryLoad={retryLoad}
            activeSessionId={activeAssistantSession?.sessionId ?? null}
            pendingRouteId={pendingRouteId}
            clearPendingRoute={() => setPendingRouteId(null)}
            onEnsureSession={ensureAssistantChat}
            onRestoreSession={restoreArchivedChat}
            onOpenSettings={openModelSettings}
            onOpenAddModel={() => {
              setAddModelSignal((n) => n + 1)
              openModelSettings()
            }}
            onOpenMemory={() => { changeDock(null); setTab('memory') }}
            composerSignal={composerSignal}
            onOpenSkill={id => jump({ area: 'skills', query: '', hit: {
              kind: 'skills', id, locator: { skillId: id }, title: '', snippet: '', timestamp: Date.now(),
            } })}
            onOpenSchedules={(scheduleId) => {
              setScheduleEditId(scheduleId ?? null)
              changeDock('watches')
            }}
            onOpenCost={() => {
              setCostSubpage('overview')
              setTab('cost')
            }}
            {...(isFriendMode
              ? {}
              : {
                  onOpenPrices: () => {
                    setCostSubpage('prices')
                    setTab('cost')
                  },
                })}
          />
        </div>
        {tab === 'legacy' ? (
          <AssistantLegacyArchiveView
            legacySessions={legacySessions}
            jump={legacyJump}
            onBackToChat={returnToMainChat}
            onOpenSettings={openModelSettings}
          />
        ) : null}
        {tab === 'tasks' ? (
          <AssistantTasksView
            onBackToChat={returnToMainChat}
            onOpenSession={selectChat}
            onDispatchExample={(promptText) => {
              returnToMainChat()
              setComposerSignal((prev) => ({ seq: (prev?.seq ?? 0) + 1, text: promptText, autoSend: true }))
            }}
          />
        ) : null}
        {tab === 'memory' ? (
          <div data-testid="assistant-memory-view" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6">
            <div className="mx-auto flex min-h-0 w-full max-w-[680px] flex-1 flex-col">
              <PersonalMemoryPanel audience="assistant" initialTab={target?.area === 'skills' ? 'skills' : 'memory'}
                location={target} locateSkillId={target?.area === 'skills' ? String(target.hit.locator.skillId) : undefined}
                locateId={target?.area === 'memory' ? target.hit.id : undefined} />
            </div>
          </div>
        ) : null}
        {tab === 'cost' ? (
          <CostDashboardView
            variant="assistant"
            readOnly={isFriendMode}
            subpage={costSubpage}
            onSubpageChange={setCostSubpage}
            onBackToChat={returnToMainChat}
            onOpenSession={({ sessionId }) => {
              selectChat(sessionId)
            }}
            onRefreshMeter={() => {
              const sid = pendingNewChat ? null : (activeAssistantSession?.sessionId ?? null)
              void useCostMeterStore.getState().refreshSessionMeter({ sessionId: sid, mode: 'assistant' })
            }}
          />
        ) : null}
        {tab === 'settings' && friendLoaded ? (
          <div data-testid="assistant-settings-view" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6">
            <div className="mx-auto flex w-full max-w-[680px] flex-col gap-6">
              <header>
                <h1 className="text-2xl font-semibold tracking-tight a-text">设置</h1>
                <p className="mt-1 min-w-0 [overflow-wrap:anywhere] text-sm a-text-2">
                  管理模型、账户连接、微信助手、通知、语音与分享。
                </p>
              </header>
              <div
                role="tablist"
                ref={settingsTabs}
                aria-label="设置分组"
                data-testid="assistant-settings-subtabs"
                className="a-surface-2 a-border grid grid-cols-3 gap-1 rounded-2xl border p-1 sm:grid-cols-5 sm:rounded-full"
              >
                {SETTINGS_SUBTABS.map(({ id, label }, index) => {
                  const selected = settingsSubTab === id
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      id={`settings-subtab-${id}`}
                      data-testid={`settings-subtab-${id}`}
                      aria-selected={selected}
                      aria-controls="settings-panel"
                      tabIndex={selected ? 0 : -1}
                      onClick={() => setSettingsSubTab(id)}
                      onKeyDown={event => {
                        const count = SETTINGS_SUBTABS.length
                        let next: number
                        switch (event.key) {
                          case 'ArrowLeft': next = (index + count - 1) % count; break
                          case 'ArrowRight': next = (index + 1) % count; break
                          case 'Home': next = 0; break
                          case 'End': next = count - 1; break
                          default: return
                        }
                        event.preventDefault()
                        setSettingsSubTab(SETTINGS_SUBTABS[next].id)
                        document.getElementById(`settings-subtab-${SETTINGS_SUBTABS[next].id}`)?.focus()
                      }}
                      className={`min-h-11 flex-1 whitespace-nowrap rounded-full px-1 text-xs transition-colors sm:px-3 sm:text-sm ${
                        selected ? 'a-surface a-text shadow-sm font-medium' : 'a-text-2 a-hover'
                      }`}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
              <div
                id="settings-panel"
                role="tabpanel"
                aria-labelledby={`settings-subtab-${settingsSubTab}`}
                className="flex min-w-0 flex-col gap-6"
              >
                {settingsSubTab === 'models' && <>
                  <AddModelPanel
                    catalog={catalog}
                    audience={isFriendMode ? 'friend' : 'assistant'}
                    openFormSignal={addModelSignal}
                    onEnsureSession={ensureAssistantChat}
                    activeSessionId={filesSessionId}
                    pendingRouteId={pendingRouteId}
                    onPendingSelect={pendingNewChat || filesSessionId ? setPendingRouteId : undefined}
                  />
                  {isFriendMode ? null : <SearchProviderCard audience="assistant" />}
                  <ReplyCostDisplayCard audience="assistant" />
                </>}
                {settingsSubTab === 'connectors' && <>
                  <ConnectorsSettingsCard />
                  <ConnectionCard calendar />
                  {!isFriendMode && <ConnectionCard />}
                </>}
                {settingsSubTab === 'weixin' && <WeixinChannelCard isFriendMode={isFriendMode} />}
                {settingsSubTab === 'voice' && <VoiceSettings />}
                {settingsSubTab === 'notifications' && <NotificationSettingsCard />}
              </div>
            </div>
          </div>
        ) : null}
      </main>
      </div>

      {dock && <aside className="xl-dock a-drawer a-border flex min-h-0 flex-col" data-testid="assistant-dock" aria-label="右侧工作台">
        <header className="a-border flex shrink-0 items-center justify-between border-b px-4 py-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">{shellIcon('daily', 'size-4')}工作台</h2>
          <div className="flex items-center gap-1">
            {overlay && <button className="a-hover rounded-xl p-3" aria-label="全局搜索" onClick={() => setSearch(true)}>{shellIcon('search','size-4')}</button>}
            <button className="a-hover rounded-xl p-3" data-testid="dock-close" aria-label="收起工作台" onClick={() => changeDock(null)}>{shellIcon('close', 'size-4')}</button>
          </div>
        </header>
        <div role="tablist" ref={dockTabs} aria-label="工作台分组" className="a-border flex shrink-0 gap-1.5 overflow-x-auto scroll-smooth border-b px-3 py-2.5">
          {(Object.keys(tabs) as DockTab[]).map(key =>
            <button key={key} role="tab" aria-selected={key === dock} data-testid={'dock-' + key}
              className={'min-h-10 grow shrink-0 whitespace-nowrap rounded-xl px-2 text-xs font-medium ' + (key === dock ? 'a-primary' : 'a-text-2 a-hover')}
              tabIndex={key === dock ? 0 : -1}
              onKeyDown={event => {
                const order = Object.keys(tabs) as DockTab[]
                const index = order.indexOf(key)
                const offset = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? order.length - 1
                  : offset ? (index + offset + order.length) % order.length : -1
                if (next < 0) return
                event.preventDefault()
                changeDock(order[next])
                dockTabs.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus()
              }}
              onClick={() => changeDock(key)}>
              {tabs[key]}
              {key === 'todo' && feed.count > 0 && <span> ({feed.count > 99 ? '99+' : feed.count})</span>}
              {key === 'watches' && feed.active > 0 && <span className="ml-1 inline-block size-1.5 rounded-full bg-current" />}
              {key === 'files' && fileCount > 0 && <span data-testid="assistant-files-count" className="ml-1">{fileCount}</span>}
            </button>)}
        </div>
        {dock === 'files' && <div className="min-h-0 flex-1"><FilePreviewPane overlay mobile={!wide} /></div>}
        {(dock === 'todo' || dock === 'ledger') && <AssistantDailyView tab={dock} key={dock + (target?.hit.id ?? '')}
          initialMonth={dock === 'ledger' ? target?.hit.snippet.match(/^\d{4}-\d{2}/)?.[0] : undefined} />}
        {dock === 'watches' && <AssistantScheduleView
          sessionId={currentSessionId}
          calendarTarget={target?.area === 'calendar' ? target.hit.id : undefined}
          tracking={<Watches feed={feed} />}
          onBackToChat={() => { changeDock(null); returnToMainChat() }}
          onOpenSession={id => { changeDock(null); selectChat(id) }}
          editId={scheduleEditId} onEditHandled={() => setScheduleEditId(null)} />}
        {dock === 'clippings' && <Clippings key={target?.query ?? ''} initialQuery={target?.query} ask={text => {
          if (!wide) changeDock(null)
          returnToMainChat()
          setComposerSignal(prev => ({ seq: (prev?.seq ?? 0) + 1, text, autoSend: false }))
        }} />}
      </aside>}
      {missed && <button className="a-warn absolute bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl p-3 text-sm" onClick={() => setTarget(null)}>没有找到原记录，请重新搜索。 ×</button>}
      {search && <DockSearch close={() => setSearch(false)} open={jump} />}

      {drawerOpen && !sidebarDocked ? (
        <AssistantSessionDrawer
          {...drawerProps}
          onClose={() => setDrawerOpen(false)}
        />
      ) : null}
      <AssistantTaskDetailModal onOpenSession={selectChat} />
      {friendLoaded && <WelcomeUpgradeModal />}
    </div>
  )
}

const SIDEBAR_PINNED_KEY = 'assistant.sidebar.pinned'

function readSidebarPinned(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_PINNED_KEY) !== 'false'
  } catch {
    return true
  }
}

function writeSidebarPinned(pinned: boolean): void {
  try {
    window.localStorage.setItem(SIDEBAR_PINNED_KEY, pinned ? 'true' : 'false')
  } catch {
    // 无痕模式等写不进本地存储：只影响下次打开的默认值。
  }
}

const WIDE_SCREEN_QUERY = '(min-width: 1024px)'

/** 电脑宽屏判断（与侧栏常驻同一断点）；窗口拖窄会实时切回弹出式。 */
function useWideScreen(query: string = WIDE_SCREEN_QUERY): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const onChange = () => setWide(media.matches)
    onChange()
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [query])
  return wide
}

/**
 * 晓灵步骤 1 · 极简左栏导航：
 * 一级入口保留「主对话 / 后台任务 / 个人记忆」，
 * 底部次级入口保留「往期聊天（仅存在历史多会话时显示）/ 费用 / 设置或微信助手」。
 */
function AssistantSessionDrawer(props: {
  /** 电脑宽屏常驻在左侧（无遮罩、不浮起）；否则为手机式临时弹出。 */
  docked?: boolean
  activeTab: AssistantTab
  legacyCount: number
  onClose: () => void
  onOpenTab: (tab: AssistantTab) => void
}) {
  const friendStatus = useFriendStore((state) => state.status)
  const account = useFriendStore((state) => state.account)
  const friend = friendStatus?.friendMode === true || account?.role === 'friend'
  const adminUrl = friend ? null : (account?.role === 'owner' ? '/admin' : (friendStatus?.adminUrl ?? null))
  const memoryCount = usePersonalMemoryStore((state) => state.items.length)
  const taskItems = useAssistantTasksStore((state) => state.items)
  const bgRunningCount = useMemo(
    () => taskItems.filter((item) => item.status === 'queued' || item.status === 'running').length,
    [taskItems],
  )
  useEffect(() => {
    void usePersonalMemoryStore.getState().load()
  }, [])

  const docked = props.docked === true
  const navBtnClass = (active: boolean) =>
    `flex min-h-10 w-full items-center justify-between rounded-xl px-3 text-sm transition-colors ${active ? 'a-active a-text font-medium' : 'a-text-2 a-hover'}`
  const panel = (
      <aside
        data-testid="assistant-session-drawer"
        data-docked={docked ? 'true' : 'false'}
        className={docked
          ? 'a-drawer a-border relative flex h-full w-[240px] shrink-0 flex-col border-r'
          : 'a-drawer a-border relative z-10 flex h-full w-[268px] max-w-[82vw] flex-col border-r shadow-2xl'}
      >
        <div className="flex h-14 shrink-0 items-center justify-between px-3.5">
          <div className="flex items-center gap-2.5">
            <XiaolingLogo className="h-7 w-7 rounded-[8px] shrink-0" testId="xiaoling-sidebar-logo" />
            <span className="text-sm font-medium tracking-tight a-text">晓灵</span>
          </div>
          <button
            type="button"
            data-testid="assistant-drawer-close"
            aria-label="收起侧栏"
            onClick={props.onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl a-text-2 a-hover transition-colors"
          >
            {shellIcon('sidebar-close', 'h-[18px] w-[18px]')}
          </button>
        </div>

        <nav
          data-testid="assistant-main-nav"
          aria-label="晓灵功能导航"
          className="flex min-h-0 flex-1 flex-col justify-between overflow-y-auto px-2.5 pb-3 pt-1"
        >
          <div className="space-y-0.5">
            <button
              type="button"
              data-testid="assistant-chat-tab"
              data-active={props.activeTab === 'chat' ? 'true' : 'false'}
              onClick={() => props.onOpenTab('chat')}
              className={navBtnClass(props.activeTab === 'chat')}
            >
              <span className="flex items-center gap-2.5">
                {shellIcon('conversation', 'h-4 w-4')}
                <span>主对话</span>
              </span>
            </button>
            <button
              type="button"
              data-testid="assistant-tasks-tab"
              data-active={props.activeTab === 'tasks' ? 'true' : 'false'}
              onClick={() => props.onOpenTab('tasks')}
              className={navBtnClass(props.activeTab === 'tasks')}
            >
              <span className="flex items-center gap-2.5">
                {shellIcon('check', 'h-4 w-4')}
                <span>后台任务</span>
              </span>
              {bgRunningCount > 0 ? (
                <span
                  data-testid="assistant-tasks-count"
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background: 'color-mix(in srgb, #2563EB 10%, transparent)',
                    color: 'var(--cost-s1)',
                  }}
                >
                  <span className="h-1.5 w-1.5 rounded-full animate-pulse" style={{ background: 'var(--cost-s1)' }} />
                  <span>{bgRunningCount} 进行中</span>
                </span>
              ) : null}
            </button>
            <button
              type="button"
              data-testid="assistant-memory-tab"
              data-active={props.activeTab === 'memory' ? 'true' : 'false'}
              onClick={() => props.onOpenTab('memory')}
              className={navBtnClass(props.activeTab === 'memory')}
            >
              <span className="flex items-center gap-2.5">
                {shellIcon('memory', 'h-4 w-4')}
                <span>个人记忆</span>
              </span>
              {memoryCount > 0 ? <span data-testid="assistant-memory-count" className="text-[11px] a-text-3">{memoryCount}</span> : null}
            </button>
          </div>

          <div className="a-border mt-3 space-y-0.5 border-t pt-2.5">
              <button
                type="button"
                data-testid="assistant-legacy-tab"
                data-active={props.activeTab === 'legacy' ? 'true' : 'false'}
                onClick={() => props.onOpenTab('legacy')}
                className={navBtnClass(props.activeTab === 'legacy')}
              >
                <span className="flex items-center gap-2.5">
                  {shellIcon('session', 'h-4 w-4')}
                  <span>往期聊天（只读）</span>
                </span>
                <span data-testid="assistant-legacy-count" className="text-[11px] a-text-3">
                  {props.legacyCount}
                </span>
              </button>
            <button
              type="button"
              data-testid="assistant-cost-tab"
              data-active={props.activeTab === 'cost' ? 'true' : 'false'}
              onClick={() => props.onOpenTab('cost')}
              className={navBtnClass(props.activeTab === 'cost')}
            >
              <span className="flex items-center gap-2.5">
                {shellIcon('cost', 'h-4 w-4')}
                <span>费用</span>
              </span>
            </button>
            {friendStatus && (
              <button
                type="button"
                data-testid="assistant-settings-tab"
                data-active={props.activeTab === 'settings' ? 'true' : 'false'}
                onClick={() => props.onOpenTab('settings')}
                className={navBtnClass(props.activeTab === 'settings')}
              >
                <span className="flex items-center gap-2.5">
                  {shellIcon('sliders', 'h-4 w-4')}
                  <span>设置</span>
                </span>
              </button>
            )}
            {friend || (adminUrl === null && account?.role !== 'owner') ? null : (
              <div className="a-border mt-1.5 border-t pt-1.5">
                {adminUrl === null ? null : (
                  <a
                    data-testid="drawer-friends-admin"
                    href={adminUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-10 w-full items-center gap-2.5 rounded-xl px-3 text-sm a-text-2 a-hover transition-colors"
                  >
                    {shellIcon('memory', 'h-4 w-4')}
                    <span>朋友管理</span>
                  </a>
                )}
                <OwnerAccountRow />
              </div>
            )}
          </div>
        </nav>
        {friend ? <FriendQuotaFooter /> : null}
      </aside>
  )

  if (docked) return panel
  return (
    <div className="fixed inset-0 z-40 flex">
      <button
        type="button"
        aria-label="收起侧栏"
        data-testid="assistant-drawer-backdrop"
        onClick={props.onClose}
        className="absolute inset-0 bg-black/25 backdrop-blur-[1px]"
      />
      {panel}
    </div>
  )
}

// ───────────────────────── 随手聊（方案 A 沉浸式） ─────────────────────────

function ChatTab(props: {
  visible: boolean
  hydrating: boolean
  loadFailed: boolean
  loadErrorDetail: string
  onRetryLoad: () => void
  pendingNewChat: boolean
  archived: boolean
  activeSessionId: string | null
  pendingRouteId: string | null
  clearPendingRoute: () => void
  onEnsureSession: () => Promise<string | null>
  onRestoreSession: (sessionId: string) => Promise<void>
  onOpenSettings: () => void
  onOpenAddModel: () => void
  onOpenMemory: () => void
  onOpenSkill: (id: string) => void
  onOpenSchedules: (scheduleId?: string) => void
  onOpenCost: () => void
  onOpenPrices?: () => void
  composerSignal?: { seq: number; text: string; autoSend: boolean } | null
}) {
  const friend = useFriendStore((state) => state.status?.friendMode === true)
  const friendQuota = useFriendStore((state) => (state.status?.friendMode === true ? state.status.quota : null))
  const chat = useChatStore((state) => state.chat)
  const submitting = useChatStore((state) => state.submitting)
  const catalog = useSettingsStore((state) => state.catalog)
  const selectModel = useSettingsStore((state) => state.selectModel)
  const providers = useProviderStore((state) => state.providers)
  const credentials = useProviderStore((state) => state.credentials)
  const draftKey = (props.pendingNewChat ? null : props.activeSessionId) ?? 'assistant-main'
  const [loadedKey, setLoadedKey] = useState(draftKey)
  const [text, setText] = useState(() => readComposerDraft(draftKey)?.text ?? '')
  const [draftHint, setDraftHint] = useState('')
  const [pending, setPending] = useState<PendingAttachment[]>([])
  const [pendingFiles, setPendingFiles] = useState<PendingFileAttachment[]>([])
  const [sending, setSending] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [dragActive, setDragActive] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [pendingQuote, setPendingQuote] = useState<ComposerQuoteTarget | null>(null)
  const [queuedMessages, setQueuedMessages] = useState<Array<{ id: string; text: string; baselineUserCount: number; replyTo?: ReplyQuoteMeta }>>([])
  const [dockClearance, setDockClearance] = useState(208)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composerCapsuleRef = useRef<HTMLDivElement | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  const dragDepth = useRef(0)
  const uploadSeq = useRef(0)
  const previewUrls = useRef(new Set<string>())
  const createdFromPendingRef = useRef(false)
  const pendingRef = useRef<PendingAttachment[]>([])
  const pendingFilesRef = useRef<PendingFileAttachment[]>([])
  pendingRef.current = pending

  const commitPendingFiles = useCallback(
    (updater: (current: PendingFileAttachment[]) => PendingFileAttachment[]): void => {
      const next = updater(pendingFilesRef.current)
      pendingFilesRef.current = next
      setPendingFiles(next)
    },
    [],
  )

  const releasePreview = useCallback((url: string | undefined) => {
    if (url === undefined) return
    previewUrls.current.delete(url)
    URL.revokeObjectURL(url)
  }, [])

  const streaming = chat.streaming !== null || chat.reasoningTurn !== null
  const hasActiveAssistant = !props.pendingNewChat && props.activeSessionId !== null
  const turnRunning = hasActiveAssistant && (
    chat.turnActive
    || streaming
    || chat.toolActivities.some((activity) => activity.status === 'RUNNING')
  )
  const busy = sending || submitting || props.hydrating || props.loadFailed
  const hasBusyFiles = uploading || hasBusyFileAttachments(pendingFiles)
  const readyFileRefs = readyFileAttachmentRefs(pendingFiles)
  const empty = !props.hydrating && !props.loadFailed
    && (props.pendingNewChat || props.activeSessionId === null || (chat.messages.length === 0 && chat.approvalNotices.length === 0 && queuedMessages.length === 0))
    && !turnRunning

  // 首次加载结束时，输入框会从悬浮栏移到迎屏。只延续当前草稿上仍在进行的编辑。
  const editing = useRef<{ key: string; start: number; end: number; direction: HTMLTextAreaElement['selectionDirection'] } | null>(null)
  const bindComposer = useCallback((area: HTMLTextAreaElement | null) => {
    const previous = textareaRef.current
    textareaRef.current = area
    if (!area) {
      editing.current = props.hydrating && props.visible && previous && previous === document.activeElement
        ? { key: draftKey, start: previous.selectionStart, end: previous.selectionEnd, direction: previous.selectionDirection }
        : null
      return
    }
    const selection = editing.current
    editing.current = null
    if (!selection || selection.key !== draftKey || !empty || !props.visible || area.disabled || document.activeElement !== document.body) return
    area.focus({ preventScroll: true })
    area.setSelectionRange(selection.start, selection.end, selection.direction)
  }, [draftKey, empty, props.hydrating, props.visible])

  useLayoutEffect(() => {
    if (loadedKey !== draftKey) {
      const saved = readComposerDraft(draftKey)
      const firstConnection = loadedKey === 'assistant-main'
      setText(saved?.text ?? (firstConnection ? text : ''))
      if (firstConnection) clearComposerDraft(loadedKey)
      setLoadedKey(draftKey)
      return
    }
    const flush = () => {
      if (!text) {
        clearComposerDraft(draftKey)
        return ''
      }
      const result = writeComposerDraft(draftKey, { text, attachments: [] })
      return result.saved ? '' : draftPersistHint(result.reason)
    }
    setDraftHint(flush())
    window.addEventListener('pagehide', flush)
    return () => window.removeEventListener('pagehide', flush)
  }, [draftKey, loadedKey, text])

  useLayoutEffect(() => {
    const area = textareaRef.current
    if (!area) return
    const resize = () => {
      if (!area.clientWidth) return
      area.style.height = 'auto'
      area.style.overflowY = 'hidden'
      const height = area.scrollHeight
      area.style.height = Math.min(200, height) + 'px'
      area.style.overflowY = height > 200 ? 'auto' : 'hidden'
    }
    resize()
    const observer = new ResizeObserver(entries => {
      if (entries[0]?.contentRect.width) resize()
    })
    observer.observe(area)
    return () => observer.disconnect()
  }, [text, empty, props.visible])

  // 步骤 2：切换会话或服务端已把排队消息合批/单独落入会话日志后，自动消掉本地「排队中」气泡。
  useEffect(() => {
    setQueuedMessages([])
    setPendingQuote(null)
  }, [props.activeSessionId, props.pendingNewChat])

  const quoteMessage = useCallback((target: ComposerQuoteTarget) => {
    setPendingQuote(target)
    textareaRef.current?.focus()
  }, [])

  useEffect(() => {
    if (queuedMessages.length === 0) return
    const userTexts = chat.messages
      .filter((message) => message.role === 'user')
      .map((message) => message.text.trim())
    setQueuedMessages((current) => current.filter((item) => {
      const slice = userTexts.slice(item.baselineUserCount)
      const needle = item.text.trim()
      return !slice.some((settledText) => settledText === needle || settledText.includes(needle))
    }))
  }, [chat.messages, queuedMessages.length])
  const showModelGuide = needsAssistantModelGuidance({ catalog, providers, credentials })
  const { pendingRouteId } = props
  const selectedModel = resolveAssistantSelectedModel({ catalog, pendingRouteId })
  const selectedProviderEntry = selectedModel === null ? undefined : providers?.find((p) => p.id === selectedModel.provider)
  const usingOwnerModel = selectedModel === null
    || selectedModel.provider === FRIEND_OWNER_PROVIDER_ID
    || (selectedProviderEntry !== undefined && !isFriendCustomCredentialRef(selectedProviderEntry.apiKeyEnv ?? ''))
  const quotaOver = friend && friendQuota?.tier === 'over' && usingOwnerModel
  const locked = props.archived || quotaOver
  const catalogProviders = catalog?.providers as
    | readonly { id: string; models?: ReadonlyArray<{ id: string; modalities?: readonly string[] }> }[]
    | undefined
  const flashVisionAvailable = catalog?.flashVisionAvailable ?? (
    catalog?.models.some(
      (model) => model.provider === 'deepseek' && model.model === 'deepseek-flash' && model.light?.light !== 'RED',
    ) ?? false
  )
  const confirmedNoVision = selectedModel !== null
    && (catalog?.visionUnsupportedModels?.includes(modelVisionKey(selectedModel.provider, selectedModel.model)) ?? false)
  const visionMode = selectedModel === null
    ? 'try-direct'
    : resolveModelVisionMode({
        model: selectedModel,
        providers,
        catalogProviders,
        confirmedNoVision,
        flashAvailable: friend && !usingOwnerModel ? false : flashVisionAvailable,
      })
  const canAttachImage = visionMode !== 'unavailable'
  const limits = '图片 ≤32MB，文档/文本/压缩包 ≤20MB，单次最多 5 个'
  const attachmentHint = '添加附件（' + (canAttachImage
    ? visionMode === 'flash-proxy' ? '图片由 DeepSeek Flash 代看，' : ''
    : '当前模型不支持识图，') + '支持 PDF、Word、Excel、PPT、ZIP、文本。' + limits + '）'
  // 引导时即使默认主题先到，也不把它当成一次用户切换对话。
  const effectiveSessionKey = props.pendingNewChat ? '__pending__' : (props.activeSessionId ?? '__none__')
  const meterSessionId = props.pendingNewChat ? null : props.activeSessionId
  const pushedMeter = useChatStore((state) => state.chat.sessionMeter)
  const fetchedMeter = useCostMeterStore((state) => state.fetched)
  const meterLoading = useCostMeterStore((state) => state.loading)
  const meterError = useCostMeterStore((state) => state.error)
  const refreshSessionMeter = useCostMeterStore((state) => state.refreshSessionMeter)
  const effectiveMeter = selectEffectiveSessionMeter(pushedMeter, fetchedMeter, meterSessionId)

  useEffect(() => {
    void refreshSessionMeter({
      sessionId: meterSessionId,
      providerId: selectedModel?.provider ?? null,
      modelId: selectedModel?.model ?? null,
      mode: 'assistant',
    })
  }, [meterSessionId, selectedModel?.provider, selectedModel?.model, refreshSessionMeter])

  const wasTurnRunningRef = useRef(false)
  useEffect(() => {
    if (wasTurnRunningRef.current && !turnRunning && !props.pendingNewChat && props.activeSessionId !== null) {
      void useSessionStore.getState().refresh(true)
      void refreshSessionMeter({
        sessionId: props.activeSessionId,
        providerId: selectedModel?.provider ?? null,
        modelId: selectedModel?.model ?? null,
        mode: 'assistant',
      })
    }
    wasTurnRunningRef.current = turnRunning
  }, [turnRunning, props.pendingNewChat, props.activeSessionId, selectedModel?.provider, selectedModel?.model, refreshSessionMeter])

  // 首次认领对话保留抢先输入的草稿，不依赖列表或首帧的响应速度。
  const [sharedImage, setSharedImage] = useState<File>()
  const prevSessionKeyRef = useRef(effectiveSessionKey)
  useEffect(() => {
    const previousKey = prevSessionKeyRef.current
    prevSessionKeyRef.current = effectiveSessionKey
    if (createdFromPendingRef.current) {
      createdFromPendingRef.current = false
      return
    }
    if (previousKey === '__none__' || previousKey === effectiveSessionKey) return
    uploadSeq.current += 1
    setSharedImage(undefined)
    setNotice(null)
    setUploading(false)
    setDragActive(false)
    dragDepth.current = 0
    props.clearPendingRoute()
    commitPendingFiles(() => [])
    setPending((current) => {
      for (const item of current) {
        if (item.previewUrl !== undefined) {
          previewUrls.current.delete(item.previewUrl)
          URL.revokeObjectURL(item.previewUrl)
        }
      }
      return []
    })
  }, [effectiveSessionKey])

  useEffect(() => () => {
    for (const url of previewUrls.current) URL.revokeObjectURL(url)
    previewUrls.current.clear()
  }, [])

  const uploadOneImage = useCallback(async (file: File) => {
    if (locked) return
    if (!canAttachImage) {
      setNotice('当前模型不支持识图，请到「设置 → API 与模型」切换到支持识图的模型（文档与压缩包可直接发送）')
      return
    }
    const totalCount = pendingRef.current.length + pendingFilesRef.current.filter((item) => item.status !== 'error').length
    if (totalCount >= MAX_PENDING_ATTACHMENTS) {
      setNotice(`一条消息最多携带 ${MAX_PENDING_ATTACHMENTS} 个附件，先发出当前这些吧`)
      return
    }
    const forSession = props.pendingNewChat ? '__pending__' : useSessionStore.getState().currentSessionId
    const seq = uploadSeq.current + 1
    uploadSeq.current = seq
    setUploading(true)
    setNotice(null)
    const port = {
      uploadImage: (input: { name?: string; dataBase64: string; mimeType: string }) =>
        rpc<AttachImageResponse>('bus/attachImage', input),
    }
    try {
      const outcome = await uploadImageFile(file, port as never, { createPreview: (item) => URL.createObjectURL(item as unknown as Blob) })
      const currentKeyNow = props.pendingNewChat ? '__pending__' : useSessionStore.getState().currentSessionId
      if (seq !== uploadSeq.current || currentKeyNow !== forSession) {
        if (outcome.ok && outcome.pending.previewUrl !== undefined) {
          URL.revokeObjectURL(outcome.pending.previewUrl)
        }
        return
      }
      if (!outcome.ok) {
        setNotice(outcome.message)
        return
      }
      if (outcome.pending.previewUrl !== undefined) previewUrls.current.add(outcome.pending.previewUrl)
      setPending((current) => {
        if (current.some((item) => item.attachmentId === outcome.pending.attachmentId)) return current
        const next = [...current, outcome.pending]
        pendingRef.current = next
        return next
      })
      return true
    } finally {
      if (seq === uploadSeq.current) setUploading(false)
    }
  }, [canAttachImage, locked, props.pendingNewChat])

  const uploadOneFile = useCallback(async (file: File) => {
    if (locked) return
    const check = precheckFileBeforeUpload({
      file,
      currentFiles: pendingFilesRef.current,
      currentImageCount: pendingRef.current.length,
    })
    const baseName = file.name.trim().length > 0 ? file.name.trim() : '未命名文件'
    if (!check.ok) {
      if (check.rejectListReason !== undefined) {
        setNotice(check.rejectListReason)
        return
      }
      if (check.cardError !== undefined) {
        const errCard: PendingFileAttachment = {
          localId: nextPendingFileLocalId(),
          name: baseName,
          bytes: file.size,
          kindLabel: kindLabelForFileName(baseName),
          status: 'error',
          errorMessage: check.cardError.message,
          technicalDetail: check.cardError.detail,
        }
        commitPendingFiles((current) => [...current, errCard])
      }
      return
    }

    const forSession = props.pendingNewChat ? '__pending__' : useSessionStore.getState().currentSessionId
    const localId = nextPendingFileLocalId()
    const initial: PendingFileAttachment = {
      localId,
      name: baseName,
      bytes: file.size,
      kindLabel: kindLabelForFileName(baseName),
      status: 'uploading',
    }
    commitPendingFiles((current) => [...current, initial])
    setNotice(null)

    const patchItem = (patch: Partial<PendingFileAttachment>): void => {
      const currentKeyNow = props.pendingNewChat ? '__pending__' : useSessionStore.getState().currentSessionId
      if (currentKeyNow !== forSession) return
      commitPendingFiles((current) => current.map((entry) => (entry.localId === localId ? { ...entry, ...patch } : entry)))
    }

    const result = await runFileAttachmentUpload({
      localId,
      file,
      uploadFile: (input: AttachFileInput) => rpc('bus/attachFile', { ...input }),
      onUpdate: patchItem,
    })

    const currentKeyNow = props.pendingNewChat ? '__pending__' : useSessionStore.getState().currentSessionId
    if (currentKeyNow !== forSession) return
    if (result.status === 'ready' && result.attachmentId !== undefined) {
      // 同内容文件去重：只保留唯一一条 ready 卡片。
      commitPendingFiles((current) => {
        const firstIdx = current.findIndex((entry) => entry.attachmentId === result.attachmentId)
        if (firstIdx < 0) return current
        return current.filter((entry, idx) => entry.attachmentId !== result.attachmentId || idx === firstIdx)
      })
    }
  }, [commitPendingFiles, locked, props.pendingNewChat])

  const addSelectedFiles = useCallback(async (files: readonly File[]) => {
    if (files.length === 0 || locked) return
    for (const file of files) {
      if (isImageFileCandidate(file)) {
        await uploadOneImage(file)
      } else {
        await uploadOneFile(file)
      }
    }
  }, [locked, uploadOneFile, uploadOneImage])

  const send = useCallback(async (overrideText?: string) => {
    if (locked || busy || hasBusyFiles) return
    const value = (overrideText ?? text).trim()
    const readyFiles = overrideText === undefined ? readyFileAttachmentRefs(pendingFilesRef.current) : []
    const hasImages = overrideText === undefined && pending.length > 0
    const hasFiles = readyFiles.length > 0
    if (value.length === 0 && !hasImages && !hasFiles) return
    const payloadText = value.length > 0
      ? value
      : hasFiles
        ? '请先帮我看看这份文件的主要内容。'
        : '请看看这张图片，说说你注意到的要点。'
    const shouldShowQueuedBubble = turnRunning
    const sentRawText = overrideText === undefined ? text : null
    const baselineUserCount = useChatStore.getState().chat.messages.filter((m) => m.role === 'user').length
    setSending(true)
    setNotice(null)
    try {
      let targetSessionId = props.pendingNewChat ? null : useSessionStore.getState().currentSessionId
      if (targetSessionId === null || props.activeSessionId === null) {
        createdFromPendingRef.current = true
        const ensured = await props.onEnsureSession()
        if (ensured === null) {
          createdFromPendingRef.current = false
          setNotice('新对话没有创建成功，请稍后重试')
          return
        }
        targetSessionId = ensured
      }
      if (useSessionStore.getState().currentSessionId !== targetSessionId) {
        setNotice('已切换到其它对话：这条消息没有发出，请在当前对话重新发送')
        return
      }
      const targetIsAssistant = useSessionStore.getState().sessions.some(
        (entry) => entry.sessionId === targetSessionId && entry.origin === 'assistant',
      )
      if (!targetIsAssistant) {
        setNotice('当前会话已切换或失效：这条消息没有发出')
        return
      }
      if (pendingRouteId !== null) {
        if (!await selectModel(pendingRouteId, undefined, targetSessionId)) {
          setNotice('模型切换没有成功，消息未发送。请到「设置 → API 与模型」检查后重试。')
          return
        }
        props.clearPendingRoute()
        if (useSessionStore.getState().currentSessionId !== targetSessionId) {
          setNotice('已切换到其它对话：这条消息没有发出，请在当前对话重新发送')
          return
        }
      }
      const attachmentRefs = overrideText === undefined
        ? [
            ...pending.map((item) => ({ attachmentId: item.attachmentId })),
            ...readyFiles,
          ]
        : []
      const quote = overrideText === undefined ? pendingQuote : null
      const replyTo = quote ? { ...quote, snippet: truncateGraphemes(quote.snippet.trim(), 300) } : undefined
      const ok = await submitText(payloadText, attachmentRefs, undefined, replyTo)
      if (useSessionStore.getState().currentSessionId !== targetSessionId) return
      if (!ok) {
        setNotice('消息没有发出：保留输入，稍后重试')
        return
      }
      if (quote) setPendingQuote((current) => current === quote ? null : current)
      if (shouldShowQueuedBubble) {
        const preview = quote && {
          targetSeq: quote.seq, role: quote.role, targetText: truncateGraphemes(quote.snippet, 120),
          fullText: quote.snippet, ...(quote.taskId ? { taskId: quote.taskId } : {}),
        }
        setQueuedMessages((current) => [
          ...current,
          { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text: payloadText, baselineUserCount, ...(preview ? { replyTo: preview } : {}) },
        ])
      }
      if (overrideText === undefined) {
        for (const item of pending) releasePreview(item.previewUrl)
        setText((current) => (sentRawText !== null && current === sentRawText ? '' : current))
        pendingRef.current = []
        setPending([])
        commitPendingFiles((current) => current.filter((item) => item.status === 'error'))
      }
      textareaRef.current?.focus()
      return true
    } finally {
      setSending(false)
    }
  }, [locked, busy, hasBusyFiles, pending, pendingQuote, pendingRouteId, props, releasePreview, selectModel, text, turnRunning])

  const sendRef = useRef(send)
  sendRef.current = send
  const voice = useVoiceInput(locked || busy || hasBusyFiles, props.visible, effectiveSessionKey, text => sendRef.current(text))
  const claiming = useRef(false)
  useEffect(() => {
    if (props.hydrating || props.loadFailed || locked || claiming.current) return
    if (new URLSearchParams(location.search).get('shared') !== '1') return
    claiming.current = true
    void consumeSharedDraft().then(draft => {
      const url = new URL(location.href)
      url.searchParams.delete('shared')
      history.replaceState(history.state, '', url)
      if (!draft || useChatStore.getState().connection.kind === 'auth-failed') {
        setNotice('分享已过期或已领取，请重新分享。')
        return
      }
      setText(prev => [prev, draft.text].filter(Boolean).join('\n'))
      setSharedImage(draft.image)
      setNotice('已收到手机分享，请核对草稿后手动发送。')
    }).catch(() => setNotice('未能读取手机分享，请重新分享。'))
  }, [props.hydrating, props.loadFailed, locked])
  const handledSignalSeqRef = useRef<number>(0)
  useEffect(() => {
    const signal = props.composerSignal
    if (signal === undefined || signal === null || signal.seq === handledSignalSeqRef.current) return
    handledSignalSeqRef.current = signal.seq
    if (signal.autoSend) {
      void sendRef.current(signal.text)
    } else {
      setText(prev => [prev, signal.text].filter(Boolean).join('\n'))
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
      })
    }
  }, [props.composerSignal])

  useLayoutEffect(() => {
    if (empty) return
    const element = dockRef.current
    if (element === null) return
    const measure = () => {
      const height = Math.ceil(element.getBoundingClientRect().height)
      if (height > 0) setDockClearance(Math.max(180, height + 20))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [empty, props.hydrating, props.loadFailed, showModelGuide, locked, visionMode, notice, pendingQuote, pending.length, pendingFiles.length])

  const noKeyPill = showModelGuide ? (
    <div
      data-testid="assistant-model-guide"
      className="a-warn flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-2.5 text-xs"
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] leading-relaxed">
        还没有可用的模型，请到「设置 → API 与模型」添加接口或填写密钥。
      </span>
      <button
        type="button"
        data-testid="assistant-model-guide-settings"
        onClick={props.onOpenAddModel}
        className="a-surface a-text a-border min-h-10 shrink-0 rounded-xl border px-3 font-medium transition-opacity hover:opacity-80"
      >
        去设置
      </button>
    </div>
  ) : null

  const quotaBanner = friendQuota === null || !usingOwnerModel || (friendQuota.tier !== 'over' && friendQuota.tier !== 'low') ? null : (
    <div
      data-testid={friendQuota.tier === 'over' ? 'friend-quota-over-banner' : 'friend-quota-low-banner'}
      role="status"
      className={`${friendQuota.tier === 'over' ? 'a-err-banner' : 'a-warn'} flex w-full items-center gap-3 rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed`}
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{friendQuotaBannerText(friendQuota)}</span>
      {friendQuota.tier === 'over' && (
        <button type="button" data-testid="friend-quota-use-own-api" onClick={props.onOpenAddModel}
          className="a-surface a-text a-border a-hover min-h-10 shrink-0 rounded-xl border px-3 font-medium">
          用自己的 API
        </button>
      )}
    </div>
  )

  const archivedBanner = props.archived && props.activeSessionId !== null ? (
    <div
      data-testid="assistant-archived-banner"
      className="a-warn flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-2 text-xs"
    >
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere] leading-relaxed">
        已归档只读，恢复后可继续聊
      </span>
      <button
        type="button"
        data-testid="assistant-archived-restore"
        onClick={() => { void props.onRestoreSession(props.activeSessionId!) }}
        className="a-surface a-text a-border min-h-10 shrink-0 rounded-xl border px-3 font-medium transition-opacity hover:opacity-80"
      >
        恢复对话
      </button>
    </div>
  ) : null

  const composerCapsule = (
    <div
      data-testid="assistant-composer"
      data-dragging={dragActive}
      onDragEnter={(event: DragEvent<HTMLDivElement>) => {
        if (locked || !event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        dragDepth.current += 1
        setDragActive(true)
      }}
      onDragOver={(event: DragEvent<HTMLDivElement>) => {
        if (locked || !event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={(event: DragEvent<HTMLDivElement>) => {
        if (!event.dataTransfer.types.includes('Files')) return
        dragDepth.current = Math.max(0, dragDepth.current - 1)
        if (dragDepth.current === 0) setDragActive(false)
      }}
      onDrop={(event: DragEvent<HTMLDivElement>) => {
        if (locked || !event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        dragDepth.current = 0
        setDragActive(false)
        const files = Array.from(event.dataTransfer.files)
        if (files.length > 0) void addSelectedFiles(files)
      }}
      className={`a-capsule relative w-full rounded-[24px] px-3.5 py-3 ${dragActive ? 'ring-2 ring-[var(--a-border-strong)]' : ''}`}
      ref={composerCapsuleRef}
    >
      {pendingQuote && (
        <div data-testid="composer-quote-bar" className="a-surface-2 a-text-2 mb-2 flex min-w-0 items-start gap-2 rounded-2xl px-3 py-2">
          <span className="mt-1 shrink-0"><ReplyArrow /></span>
          <span title={pendingQuote.snippet} className="line-clamp-3 min-w-0 flex-1 whitespace-pre-wrap text-sm leading-5 [overflow-wrap:anywhere]">
            {formatQuotePreview(pendingQuote.snippet)}
          </span>
          <button
            type="button"
            data-testid="composer-quote-clear"
            aria-label="取消引用"
            onClick={() => { setPendingQuote(null); textareaRef.current?.focus() }}
            className="a-hover -my-2 -mr-2 grid size-10 shrink-0 place-items-center rounded-xl text-xl"
          >×</button>
        </div>
      )}
      {draftHint && <p role="status" className="a-text-2 mb-2 text-xs">{draftHint}</p>}
      {voice.status}
      {sharedImage && <div className="a-surface-2 mb-2 flex flex-wrap items-center gap-2 rounded-xl p-2 text-xs">
        <span className="min-w-0 flex-1 truncate">待确认图片 · {sharedImage.name}</span>
        <button className="a-primary min-h-10 rounded-lg px-2" disabled={locked || hasBusyFiles} onClick={async () => {
          if (await uploadOneImage(sharedImage)) setSharedImage(undefined)
        }}>添加到草稿</button>
        <button onClick={() => setSharedImage(undefined)}>忽略</button>
      </div>}
      {notice === null ? null : (
        <p data-testid="assistant-composer-notice" role="alert" className="a-err-banner mb-2 min-w-0 [overflow-wrap:anywhere] rounded-xl px-3 py-2 text-xs">
          {notice}
        </p>
      )}
      {visionMode === 'unavailable' ? (
        <p data-testid="assistant-vision-unsupported" className="mb-2 text-[11px] a-text-3">
          {friend && !usingOwnerModel
            ? '当前模型不支持识图，无法传图片（可到「设置 → API 与模型」切回默认或选择支持读图的模型。PDF / Word / Excel / PPT / ZIP / 文本可直接发送）。'
            : '当前模型不支持识图，无法传图片（PDF / Word / Excel / PPT / ZIP / 文本可直接发送）。'}
        </p>
      ) : visionMode === 'flash-proxy' ? (
        <p data-testid="assistant-vision-proxy-hint" className="mb-2 text-[11px] a-text-3">
          当前模型不能直接看图，图片与扫描页将由 DeepSeek Flash 代看。
        </p>
      ) : null}
      <ComposerFileCards
        items={pendingFiles}
        variant="assistant"
        visionMode={visionMode}
        onRemove={(localId) => {
          commitPendingFiles((current) => removePendingFile(current, localId))
        }}
      />
      {pending.length === 0 ? null : (
        <div data-testid="assistant-attachments" className="mb-2 flex flex-wrap gap-1.5">
          {pending.map((item) => (
            <span key={item.attachmentId} data-testid="assistant-attachment-chip" className="a-surface-2 a-border a-text-2 inline-flex max-w-full items-center gap-1 rounded-xl border px-2.5 py-1 text-xs">
              {item.previewUrl ? (
                <img src={item.previewUrl} alt="待发图片" className="size-10 shrink-0 rounded-lg object-cover" />
              ) : <span aria-hidden="true" className="inline-flex shrink-0 items-center a-text-3">
                {shellIcon('image', 'h-3.5 w-3.5')}
              </span>}
              <span className="truncate">{item.name}</span>
              <button
                type="button"
                aria-label="移除图片"
                onClick={() => setPending((current) => current.filter((entry) => {
                  if (entry.attachmentId !== item.attachmentId) return true
                  releasePreview(entry.previewUrl)
                  return false
                }))}
                className="a-text-3 a-hover inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg px-1"
              >
                {shellIcon('close', 'h-3 w-3')}
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <input
          ref={fileRef}
          type="file"
          multiple
          accept={canAttachImage ? ASSISTANT_FILE_ACCEPT : ASSISTANT_NON_VISION_FILE_ACCEPT}
          data-testid="assistant-image-input"
          className="hidden"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? [])
            event.target.value = ''
            if (files.length > 0) void addSelectedFiles(files)
          }}
        />
        <textarea
          ref={bindComposer}
          data-testid="assistant-composer-input"
          aria-label="给晓灵的消息"
          rows={empty ? 2 : 1}
          value={text}
          disabled={locked}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event: ClipboardEvent<HTMLTextAreaElement>) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length === 0) return
            if (event.clipboardData.getData('text').length === 0) event.preventDefault()
            void addSelectedFiles(files)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && pendingQuote && !event.nativeEvent.isComposing) {
              event.preventDefault()
              setPendingQuote(null)
            }
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              if (!locked && !busy && !hasBusyFiles) void send()
            }
          }}
          placeholder={quotaOver ? '本月额度已用完' : locked ? '当前对话已归档只读…' : (empty ? '问一句，或拖入附件。' + limits : '继续聊聊…')}
          className="max-h-[200px] min-h-10 w-full resize-none bg-transparent px-1.5 py-1 text-[15px] leading-relaxed a-text placeholder:opacity-45 focus:outline-none disabled:opacity-50"
        />
        <div className="mt-1 flex items-center justify-between gap-2 pt-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              data-testid="assistant-attach-image"
              data-vision-supported={canAttachImage ? 'true' : 'false'}
              data-vision-mode={visionMode}
              data-image-attach-enabled={canAttachImage ? 'true' : 'false'}
              aria-label={attachmentHint}
              title={attachmentHint}
              disabled={locked}
              onClick={() => fileRef.current?.click()}
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full a-text-2 a-hover transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            >
              {hasBusyFiles ? <span className="text-sm a-text-3">…</span> : shellIcon('image', 'h-[18px] w-[18px]')}
            </button>
            {voice.button}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {hasBusyFiles ? (
              <span data-testid="assistant-attachments-busy" className="text-[11px] a-text-3">
                附件还在读取
              </span>
            ) : null}
            <ContextMeterRing
              snapshot={effectiveMeter}
              loading={meterLoading}
              error={meterError}
              variant="assistant"
              anchorRef={composerCapsuleRef}
              onOpenCost={props.onOpenCost}
              {...(props.onOpenPrices === undefined ? {} : { onOpenPrices: props.onOpenPrices })}
            />
            <button
              type="submit"
              data-testid="assistant-send"
              data-pending={!props.loadFailed && (busy || hasBusyFiles)}
              aria-label="发送"
              title={hasBusyFiles ? '附件还在读取' : '发送'}
              disabled={locked || busy || hasBusyFiles || (text.trim().length === 0 && pending.length === 0 && readyFileRefs.length === 0)}
              className="a-primary inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-85 disabled:opacity-25"
            >
              {busy || hasBusyFiles
                ? <span className="xl-dots" aria-hidden="true"><i /><i /><i /></span>
                : shellIcon('arrow-up', 'h-[17px] w-[17px]')}
            </button>
          </div>
        </div>
      </form>
    </div>
  )

  const budgetBanner = (
    <BudgetAlertBanner
      budget={effectiveMeter?.monthlyBudget}
      variant="assistant"
      onOpenCost={props.onOpenCost}
    />
  )

  return (
    <div data-testid="assistant-chat" className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      {empty ? (
        <div data-testid="assistant-empty" className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-12 pt-32 sm:pt-36">
          <div className="my-auto flex w-full max-w-[700px] shrink-0 flex-col items-center">
            <div className="mb-4 w-full">{budgetBanner}</div>
            <h1 data-testid="assistant-greeting" className="mb-7 text-center text-[26px] font-medium tracking-tight a-text sm:text-[30px]">
              {greetingForHour(new Date().getHours())}
            </h1>
            {quotaBanner === null ? null : <div className="mb-3.5 w-full">{quotaBanner}</div>}
            {archivedBanner === null ? null : <div className="mb-3.5 w-full">{archivedBanner}</div>}
            {noKeyPill === null ? null : <div className="mb-3.5 w-full">{noKeyPill}</div>}
            {composerCapsule}
            <div className="xl-starters mt-5 flex w-full flex-wrap items-center justify-center gap-2">
              {SUGGESTIONS.map((item, index) => (
                <button
                  key={item.label}
                  type="button"
                  data-testid={`assistant-suggestion-${index}`}
                  disabled={locked || busy}
                  onClick={() => { void send(item.prompt) }}
                  className="a-border a-text-2 a-hover min-h-10 rounded-full border px-3.5 text-xs transition-colors disabled:opacity-45"
                >
                  {shellIcon(item.icon, 'size-4')}
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="xl-budget-slot mx-auto w-full max-w-[720px] shrink-0 px-4 empty:hidden pt-32 sm:pt-36">
            {budgetBanner}
          </div>
          {props.hydrating || props.loadFailed ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4" style={{ paddingBottom: dockClearance }}>
              <div className="flex min-h-full items-center justify-center py-6">
                {props.loadFailed ? (
                  <div data-testid="assistant-chat-load-error" role="alert" className="a-card w-full max-w-sm rounded-2xl p-5 text-center">
                    <h2 className="a-text text-base font-medium">对话暂时没有加载出来</h2>
                    <p className="a-text-2 mt-2 text-sm">请检查网络连接，稍后再试一次。</p>
                    <button
                      type="button"
                      data-testid="assistant-chat-retry"
                      onClick={props.onRetryLoad}
                      className="a-primary mt-4 min-h-11 rounded-full px-5 text-sm"
                    >
                      重新加载
                    </button>
                    <details className="a-text-3 mt-4 text-xs">
                      <summary className="cursor-pointer">技术细节</summary>
                      <code className="mt-2 block break-all">{props.loadErrorDetail}</code>
                    </details>
                  </div>
                ) : (
                  <div data-testid="assistant-chat-loading" role="status" className="a-text-2 flex items-center gap-2 text-sm">
                    <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current opacity-50 motion-safe:animate-pulse" />
                    正在加载对话…
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div data-testid="assistant-message-stream" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <MessageList
                variant="assistant"
                locateEnabled={props.visible}
                bottomClearancePx={dockClearance}
                queuedMessages={queuedMessages}
                onQuoteMessage={locked ? undefined : quoteMessage}
                onOpenSettings={props.onOpenSettings}
                onOpenMemory={props.onOpenMemory}
                onOpenSkill={props.onOpenSkill}
                onOpenSchedules={props.onOpenSchedules}
                onOpenPrices={props.onOpenPrices}
                onFocusComposer={() => textareaRef.current?.focus()}
                onFollowUpTask={(draftText) => {
                  setText(draftText)
                  requestAnimationFrame(() => {
                    textareaRef.current?.focus()
                  })
                }}
                onInterrupt={interruptRun}
                onRetryConnection={retryConnection}
                onRetrySubmit={async ({ sessionId, text: retryText }) => {
                  if (useSessionStore.getState().currentSessionId !== sessionId) {
                    return { accepted: false, message: '已切换到其它对话，请回到原对话再试' }
                  }
                  const ok = await submitText(retryText)
                  return ok ? { accepted: true } : { accepted: false, message: '重试没有发出，请稍后重试' }
                }}
              />
            </div>
          )}
          <div ref={dockRef} data-testid="assistant-composer-dock" className="a-fade-bottom pointer-events-none absolute inset-x-0 bottom-0 z-10 px-4 pb-4 pt-6">
            <div className="pointer-events-auto mx-auto flex w-full max-w-[720px] flex-col gap-2.5">
              <ScheduleReminderComposerCards activeSessionId={props.activeSessionId} />
              {quotaBanner}
              {archivedBanner}
              {noKeyPill}
              {composerCapsule}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

/** 额度横幅文案：轮数用完 / 金额用完 / 快用完分别说清是哪一项。 */
function friendQuotaBannerText(quota: FriendQuotaView): string {
  const turnsOver = quota.capTurns !== null && quota.usedTurns >= quota.capTurns
  if (quota.tier === 'over') {
    return `${turnsOver ? FRIEND_TURNS_EXCEEDED_MESSAGE : FRIEND_QUOTA_EXCEEDED_MESSAGE}可到设置填自己的 API 继续聊。历史对话和文件仍可查看、下载。`
  }
  if (quota.capTurns !== null && quota.capTurns - quota.usedTurns < quota.capTurns * 0.1) {
    return `本月对话轮数快用完了（还剩 ${String(Math.max(0, quota.capTurns - quota.usedTurns))} 轮）。`
  }
  return '本月额度快用完了（剩不到 10%）。'
}

function OwnerAccountRow() {
  const account = useFriendStore((state) => state.account)
  if (account?.role !== 'owner') return null
  return (
    <div data-testid="owner-account-row" className="mt-1.5 flex min-w-0 flex-col gap-1 px-3 py-1.5 text-sm">
      <span className="flex min-w-0 items-center gap-1.5">
        <span data-testid="owner-account-name" className="min-w-0 truncate font-medium a-text">{account.username ?? '管理员'}</span>
        <span className="shrink-0 rounded-full bg-[#fde7d9] px-1.5 py-0.5 text-[10px] leading-none text-[#9a3412]">管理员</span>
      </span>
      <span className="-ml-2 flex items-center gap-1">
        <a data-testid="owner-change-password" href="/account/password" className="rounded-lg px-2 py-1 text-xs a-text-2 a-hover">改密码</a>
        <button type="button" data-testid="owner-logout" onClick={() => { void friendLogout() }} className="rounded-lg px-2 py-1 text-xs a-text-2 a-hover">退出</button>
      </span>
    </div>
  )
}

function formatFriendQuotaCny(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '¥0.00'
  if (amount < 0.01) return '< ¥0.01'
  return '¥' + amount.toFixed(2)
}

function FriendQuotaFooter() {
  const status = useFriendStore((state) => state.status)
  const quota = status?.quota ?? null
  if (status?.friendMode !== true) return null
  const cap = quota?.capCny ?? null
  const spent = quota?.spentCny ?? 0
  const capTurns = quota?.capTurns ?? null
  const usedTurns = quota?.usedTurns ?? 0
  const moneyRatio = cap === null ? 0 : cap <= 0 ? 1 : Math.min(1, spent / cap)
  const turnsRatio = capTurns === null ? 0 : capTurns <= 0 ? 1 : Math.min(1, usedTurns / capTurns)
  const ratio = quota?.tier === 'over' ? 1 : Math.max(moneyRatio, turnsRatio)
  const [, month, ] = (quota?.resetsOn ?? '').split('-')
  const tone = quota?.tier === 'over' ? 'bg-[#d92d20]' : quota?.tier === 'low' ? 'bg-[#dc6803]' : 'bg-[var(--a-text)]'
  return (
    <div data-testid="friend-quota-footer" className="a-border shrink-0 border-t px-3.5 py-3">
      {quota === null || (cap === null && capTurns === null) ? null : (
        <div className="a-surface a-border rounded-xl border px-3 py-2.5">
          {capTurns === null ? null : (
            <div className="flex items-baseline justify-between text-xs a-text-2">
              <span>本月对话</span>
              <span data-testid="friend-turns-text" className="a-text">
                <b>{usedTurns}</b> / {capTurns} 轮
              </span>
            </div>
          )}
          {cap === null ? null : (
            <div className={`flex items-baseline justify-between text-xs a-text-2 ${capTurns === null ? '' : 'mt-1'}`}>
              <span>本月额度</span>
              <span data-testid="friend-quota-text" className="a-text">
                {capTurns === null ? <b>{formatFriendQuotaCny(spent)}</b> : formatFriendQuotaCny(spent)} / ¥{cap.toFixed(0)}
              </span>
            </div>
          )}
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[var(--a-border)]">
            <span className={`block h-full rounded-full ${tone}`} style={{ width: `${String(Math.round(ratio * 100))}%` }} />
          </div>
          <p className="mt-1 text-[11px] a-text-3">
            {quota.tier === 'over' ? `${String(Number(month))} 月 1 日恢复` : '每月 1 日（北京时间）重置'}
          </p>
        </div>
      )}
      <div className="mt-2.5 flex items-center justify-between text-sm">
        <span data-testid="friend-name" className="truncate a-text">{status.displayName ?? '朋友'}</span>
        <span className="flex shrink-0 items-center gap-1">
          <a data-testid="friend-change-password" href="/account/password" className="rounded-lg px-2 py-1 text-xs a-text-2 a-hover">改密码</a>
          <button
            type="button"
            data-testid="friend-logout"
            onClick={() => { void friendLogout() }}
            className="shrink-0 rounded-lg px-2 py-1 text-xs a-text-2 a-hover"
          >
            退出
          </button>
        </span>
      </div>
    </div>
  )
}
