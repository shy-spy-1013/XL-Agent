import { rpc } from '../protocol/rpc.ts'
import { abortSessionInFlight, selectSessionTopic, setSessionArchived, stopSessionStream } from '../protocol/client.ts'
import {
  SESSION_BRIDGE_COMMANDS,
  SESSION_BRIDGE_EVENT_TYPES,
  WEB_DEFAULT_SESSION_ID,
  type SessionListResponse,
  type SessionSearchResponse,
  type SessionSummaryView,
} from '@personal/event-bus/session-contract'
import { sessionIdOf, topicOf } from '@personal/event-bus/envelope'
import { create } from 'zustand'
import { useChatStore } from './chat-store.ts'


export interface SessionStoreNotice {
  kind: 'error' | 'info'
  code: string
  message: string
}

/**
 * 当前会话选择的本机持久化（D3：刷新 / 服务重启后回到刚才的 Session）。
 *
 * 只存 `sessionId`，不存消息、草稿或任何秘密；每次启动都先用服务端
 * `sessionList` 校验，失效则回退并如实提示。浏览器 localStorage 是按客户端隔离的，
 * 多客户端各自记住自己的选择，不互抢。
 */
export interface SessionSelectionStorage {
  read(): string | null
  write(sessionId: string): void
  clear(): void
}

export const CURRENT_SESSION_STORAGE_KEY = 'personal.currentSessionId'

function defaultSelectionStorage(): SessionSelectionStorage {
  const unavailable: SessionSelectionStorage = { read: () => null, write: () => {}, clear: () => {} }
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return unavailable
    return {
      read: () => {
        try {
          const value = window.localStorage.getItem(CURRENT_SESSION_STORAGE_KEY)
          return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
        } catch {
          return null
        }
      },
      write: (sessionId) => {
        try {
          window.localStorage.setItem(CURRENT_SESSION_STORAGE_KEY, sessionId)
        } catch {
          // 隐私模式 / 配额满：不阻断会话切换，只是下次不能自动恢复。
        }
      },
      clear: () => {
        try {
          window.localStorage.removeItem(CURRENT_SESSION_STORAGE_KEY)
        } catch {
          // 同上。
        }
      },
    }
  } catch {
    return unavailable
  }
}

export interface SessionStoreState {
  sessions: SessionSummaryView[]
  currentSessionId: string | null
  currentTopic: string | null
  loading: boolean
  /** 切换进行中：输入器禁用至快照到达（T02 消费；发送动作层也拦）。 */
  switching: boolean
  error: SessionStoreNotice | null
  /** 上次会话失效时的回退提示（info；与命令错误分开）。 */
  restoreNotice: SessionStoreNotice | null
  /**
   * 会话**内容**加载失败（快照超时 / 流级错误 / 连接未建立就切换）。
   * 与 `error` 分开：列表、重命名、固定、归档等命令错误不属于「对话加载失败」，
   * 不能把对话区误标成加载失败（方案 13 的四分空态依赖这条边界）。
   */
  loadError: SessionStoreNotice | null
  searchResult: SessionSearchResponse | null
  searching: boolean
  /** 首次挂载：拉列表并锁定当前会话（已跟随默认主题时不重复 follow）。 */
  bootstrap(): Promise<void>
  refresh(includeArchived?: boolean): Promise<boolean>
  createSession(title?: string, options?: { origin?: 'assistant' }): Promise<boolean>
  renameSession(sessionId: string, title: string): Promise<boolean>
  setPinned(sessionId: string, pinned: boolean): Promise<boolean>
  setArchived(sessionId: string, archived: boolean): Promise<boolean>
  selectSession(sessionId: string): Promise<boolean>
  /**
   * 归档前探测：该会话是否还有未释放的执行占用（ACTIVE / RECONCILE_REQUIRED）。
   *
   * 方案 15 §15.6：归档不是删除、也不暗中停止任务；存在活跃 Run / 未收尾 claim 时
   * 必须如实提示。返回 `null` = 读面不可用（无任务运行时的组合），此时按「未知」处理，
   * 不阻断归档，也不伪造「没有占用」。
   */
  probeActiveClaims(sessionId: string): Promise<{ taskIds: string[] } | null>
  /**
   * 归档前探测该会话的定时路由（D3）。`null` = 读面不可用（按未知处理，不伪造「没有」）。
   */
  probeScheduledRoutes(sessionId: string): Promise<{ taskIds: string[] } | null>
  search(query: string): Promise<SessionSearchResponse | null>
  clearSearch(): void
  clearRestoreNotice(): void
  /** 快照到达（由 session.ts 的 onSnapshot 调用）。旧主题 / 旧代直接忽略。 */
  noteSnapshot(topic: string): void
  /** 流级失败（主题不存在等）：切换中则结束等待并回显，不静默落回旧会话。 */
  noteStreamError(code: string, message: string): void
  clearError(): void
}

export interface SessionStoreDeps {
  rpc: typeof rpc
  /** 切主题（ChatClient.switchTopic）；false = 客户端未启动 / 已停。 */
  selectTopic(topic: string): boolean
  /** 清视图并设置旧代守卫主题。 */
  resetChat(topic: string | null): void
  /** 当前已跟随的主题（初次连接 / 重连后认领用）。 */
  currentTopic(): string | null
  /** 停旧 follow 流（契约 §2.2 第 2 步）。 */
  stopStream(): void
  /** 中止在途命令 / 拉取（契约 §2.2 第 2 步）。 */
  abortInFlight(): void
  /** 归档只读标记同步给提交入口。 */
  setArchived(archived: boolean): void
  /** 快照等待上限（超时回显 + 允许重试，不假装成功）。 */
  snapshotTimeoutMs: number
  /** 当前会话选择的本机存储（测试注入内存实现；浏览器默认 localStorage）。 */
  storage?: SessionSelectionStorage
}

const DEFAULT_SNAPSHOT_TIMEOUT_MS = 10_000

function defaultDeps(): SessionStoreDeps {
  return {
    rpc,
    selectTopic: selectSessionTopic,
    resetChat: (topic) => {
      useChatStore.getState().resetChat(topic)
    },
    currentTopic: () => useChatStore.getState().chat.topic ?? null,
    stopStream: stopSessionStream,
    abortInFlight: abortSessionInFlight,
    setArchived: setSessionArchived,
    snapshotTimeoutMs: DEFAULT_SNAPSHOT_TIMEOUT_MS,
    storage: defaultSelectionStorage(),
  }
}

export function createSessionStore(overrides: Partial<SessionStoreDeps> = {}) {
  const deps: SessionStoreDeps = { ...defaultDeps(), ...overrides }
  /** 切换代次：0 = 尚未切换；每次 selectSession 自增。 */
  let epoch = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let bootstrapped = false
  let listRequest: AbortController | undefined
  let searchRequest: AbortController | undefined

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  const armTimer = (forEpoch: number): void => {
    clearTimer()
    timer = setTimeout(() => {
      timer = undefined
      if (epoch !== forEpoch) return
      const state = useSessionStore.getState()
      if (!state.switching) return
      const timeout = {
        kind: 'error' as const,
        code: 'session/snapshot-timeout',
        message: '切换会话后没有等到快照：请重试（不会悄悄回退到旧会话）',
      }
      useSessionStore.setState({ switching: false, error: timeout, loadError: timeout })
    }, deps.snapshotTimeoutMs)
    // Node 测试环境没有 .unref 之外的引用问题；浏览器里 timer 生命周期跟随页面。
  }

  const useSessionStore = create<SessionStoreState>((set, get) => {
    const fail = (code: string, message: string): false => {
      set({ error: { kind: 'error', code, message } })
      return false
    }

    const applyList = (response: SessionListResponse): void => {
      const sessions = [...response.sessions].sort(compareSessions)
      const currentId = get().currentSessionId
        ?? sessionIdFromTopic(deps.currentTopic())
      const current = currentId === null ? undefined : sessions.find((item) => item.sessionId === currentId)
      set({
        sessions,
        loading: false,
        currentSessionId: current?.sessionId ?? null,
        currentTopic: current?.topic ?? null,
      })
      if (current !== undefined) deps.setArchived(current.archived)
    }

    return {
      sessions: [],
      currentSessionId: null,
      currentTopic: null,
      loading: false,
      switching: false,
      error: null,
      restoreNotice: null,
      loadError: null,
      searchResult: null,
      searching: false,

      async bootstrap() {
        if (bootstrapped || get().loading) return
        bootstrapped = true
        const ok = await get().refresh(true)
        if (!ok) {
          bootstrapped = false
          return
        }
        const { sessions, currentSessionId } = get()
        const currentTopic = deps.currentTopic()
        const mainAssistantSession = selectMainAssistantSession(sessions)
        if (mainAssistantSession !== null) {
          if (currentSessionId !== mainAssistantSession.sessionId || currentTopic !== mainAssistantSession.topic) {
            await get().selectSession(mainAssistantSession.sessionId)
          }
          return
        }
        if (currentSessionId !== null) return
        const stored = deps.storage?.read() ?? null
        let restoreNotice: SessionStoreNotice | null = null
        let preferred = currentTopic === null ? undefined : sessions.find((item) => item.topic === currentTopic)
        if (preferred === undefined && stored !== null) {
          const storedSession = sessions.find((item) => item.sessionId === stored)
          if (storedSession !== undefined && !storedSession.archived) {
            preferred = storedSession
          } else {
            restoreNotice = {
              kind: 'info',
              code: 'session/restore-fallback',
              message: storedSession?.archived === true
                ? `上次的会话「${storedSession.title}」已归档：已回到最近可用的会话；要回到它请先在会话页恢复。`
                : '上次的会话已不存在（可能已被删除）：已回到最近可用的会话。',
            }
          }
        }
        preferred ??= sessions.find((item) => item.sessionId === WEB_DEFAULT_SESSION_ID && !item.archived)
        preferred ??= sessions.find((item) => !item.archived)
        if (preferred === undefined) {
          bootstrapped = false
          const empty = { kind: 'error' as const, code: 'session/empty', message: '没有可用会话：请新建一个会话' }
          set({ error: empty, loadError: empty })
          return
        }
        if (preferred.topic === currentTopic) {
          set({ currentSessionId: preferred.sessionId, currentTopic: preferred.topic, ...(restoreNotice === null ? {} : { restoreNotice }) })
          deps.setArchived(preferred.archived)
          return
        }
        await get().selectSession(preferred.sessionId)
        // selectSession 会清掉旧提示（显式切换语义）；恢复提示在切换之后补回。
        if (restoreNotice !== null) set({ restoreNotice })
      },

      async refresh(includeArchived = true) {
        listRequest?.abort()
        const controller = new AbortController()
        listRequest = controller
        set({ loading: true })
        try {
          const outcome = await deps.rpc<SessionListResponse>(
            'bus/sessionList',
            { includeArchived },
            { signal: controller.signal },
          )
          if (listRequest !== controller) return false
          if (!outcome.ok) {
            set({ loading: false })
            return fail(outcome.error?.code ?? `bus/sessionList-http-${outcome.status}`, outcome.error?.message ?? '会话列表读取失败')
          }
          if (outcome.value === undefined) {
            set({ loading: false })
            return fail('bus/sessionList-empty', '会话列表返回为空')
          }
          applyList(outcome.value)
          return true
        } catch {
          // 迟到的旧请求不能清除新请求的加载态。
          if (listRequest !== controller) return false
          set({ loading: false })
          return fail('client/offline', '会话列表读取失败：服务不可达')
        } finally {
          if (listRequest === controller) listRequest = undefined
        }
      },

      async createSession(title, options) {
        const trimmed = typeof title === 'string' ? title.trim() : ''
        try {
          const outcome = await deps.rpc<{ sessionId: string; topic: string }>(
            'bus/sessionCreate',
            {
              ...(trimmed.length === 0 ? {} : { title: trimmed }),
              ...(options === undefined ? {} : { options }),
            },
          )
          if (!outcome.ok) return fail(outcome.error?.code ?? `bus/sessionCreate-http-${outcome.status}`, outcome.error?.message ?? '新建会话失败')
          const created = outcome.value
          if (created === undefined) return fail('bus/sessionCreate-empty', '新建会话回执为空')
          const refreshed = await get().refresh(true)
          if (!refreshed) return false
          return await get().selectSession(created.sessionId)
        } catch {
          return fail('client/offline', '新建会话失败：服务不可达')
        }
      },

      async renameSession(sessionId, title) {
        const trimmed = title.trim()
        if (trimmed.length === 0) return fail('session/title-empty', '标题不能为空')
        try {
          const outcome = await deps.rpc<{ ok: boolean; sessionId: string; title: string }>(
            'bus/sessionRename',
            { sessionId, title: trimmed },
          )
          if (!outcome.ok) return fail(outcome.error?.code ?? `bus/sessionRename-http-${outcome.status}`, outcome.error?.message ?? '重命名失败')
          if (outcome.value === undefined) return fail('bus/sessionRename-empty', '重命名回执为空')
          set((state) => ({
            sessions: state.sessions.map((item) => (
              item.sessionId === sessionId ? { ...item, title: trimmed } : item
            )),
            error: null,
          }))
          return true
        } catch {
          return fail('client/offline', '重命名失败：服务不可达')
        }
      },

      async setPinned(sessionId, pinned) {
        try {
          const outcome = await deps.rpc<{ ok: boolean }>('bus/sessionPin', { sessionId, pinned })
          if (!outcome.ok) return fail(outcome.error?.code ?? `bus/sessionPin-http-${outcome.status}`, outcome.error?.message ?? '固定状态更新失败')
          if (outcome.value === undefined) return fail('bus/sessionPin-empty', '固定状态回执为空')
          set((state) => ({
            sessions: state.sessions
              .map((item) => (item.sessionId === sessionId ? { ...item, pinned } : item))
              .sort(compareSessions),
            error: null,
          }))
          return true
        } catch {
          return fail('client/offline', '固定状态更新失败：服务不可达')
        }
      },

      async setArchived(sessionId, archived) {
        try {
          const outcome = await deps.rpc<{ ok: boolean }>('bus/sessionArchive', { sessionId, archived })
          if (!outcome.ok) return fail(outcome.error?.code ?? `bus/sessionArchive-http-${outcome.status}`, outcome.error?.message ?? '归档状态更新失败')
          if (outcome.value === undefined) return fail('bus/sessionArchive-empty', '归档状态回执为空')
          // live 状态由后端决定（恢复归档会 resume），因此重新拉一次列表而不是只改本地标记。
          const refreshed = await get().refresh(true)
          if (refreshed && get().currentSessionId === sessionId) deps.setArchived(archived)
          return refreshed
        } catch {
          return fail('client/offline', '归档状态更新失败：服务不可达')
        }
      },

      /**
       * 归档前探测未释放的执行占用（只读；读面不可用时返回 null，不伪造「无占用」）。
       * `bus/taskClaimList` 是既有只读面，不新增通道。
       */
      async probeActiveClaims(sessionId) {
        try {
          const outcome = await deps.rpc<{ claims?: Array<Record<string, unknown>> }>('bus/taskClaimList', { sessionId })
          if (!outcome.ok || outcome.value === undefined) return null
          const claims = Array.isArray(outcome.value.claims) ? outcome.value.claims : []
          const taskIds = claims
            .filter((claim) => claim.status === 'ACTIVE' || claim.status === 'RECONCILE_REQUIRED')
            .map((claim) => String(claim.task_id ?? claim.taskId ?? ''))
            .filter((id) => id.length > 0)
          return { taskIds }
        } catch {
          return null
        }
      },

      async selectSession(sessionId) {
        if (sessionId.trim().length === 0) return fail('session/invalid-id', '会话 id 不能为空')
        const target = get().sessions.find((item) => item.sessionId === sessionId)
        const topic = target?.topic ?? topicOf(sessionId)
        // 已在该会话且不在切换中：重复点击不重放 follow（重放会白清一次视图）。
        if (!get().switching && get().currentSessionId === sessionId && deps.currentTopic() === topic) {
          return true
        }
        const forEpoch = ++epoch
        const previousList = listRequest
        listRequest = undefined
        // 1) 先记目标（后续帧据此校验；旧代 epoch 已作废）。
        set({
          currentSessionId: sessionId,
          currentTopic: topic,
          loading: false,
          switching: true,
          error: null,
          restoreNotice: null,
          loadError: null,
        })
        // 2) 停旧订阅 + abort 在途（列表 / 命令），再清视图；顺序与契约 §2.2 一致。
        previousList?.abort()
        deps.stopStream()
        deps.abortInFlight()
        clearTimer()
        // 3) 清视图；guardTopic 切到新主题，旧主题迟到帧在 store 层也进不来。
        deps.resetChat(topic)
        deps.setArchived(target?.archived ?? false)
        // 4) 对新主题发起 follow（快照 + 增量）。
        const accepted = deps.selectTopic(topic)
        if (!accepted) {
          const notStarted = {
            kind: 'error' as const,
            code: 'client/not-started',
            message: '连接尚未建立：会话没有切换；连接恢复后重试',
          }
          set({ switching: false, error: notStarted, loadError: notStarted })
          return false
        }
        // 5) 等到快照才解除切换态；超时如实报错（不静默回退旧会话）。
        armTimer(forEpoch)
        return true
      },

      /**
       * 归档前探测该会话的定时路由（D3 §5：归档不是停止，定时任务会继续存在）。
       * 读面仍是既有 `bus/scheduleTaskList`，不新建通道；不可用时返回 null。
       */
      async probeScheduledRoutes(sessionId) {
        try {
          const outcome = await deps.rpc<{ items?: Array<Record<string, unknown>> }>(
            'bus/scheduleTaskList',
            { limit: 200, includeTerminal: false },
          )
          if (!outcome.ok || outcome.value === undefined) return null
          const items = Array.isArray(outcome.value.items) ? outcome.value.items : []
          const taskIds = items
            .filter((item) => item.scheduleSessionId === sessionId && item.scheduleEnabled === true)
            .map((item) => String(item.taskId ?? ''))
            .filter((id) => id.length > 0)
          return { taskIds }
        } catch {
          return null
        }
      },

      async search(query) {
        searchRequest?.abort()
        searchRequest = undefined
        const text = query.trim()
        if (text.length === 0) {
          set({ searchResult: { query: '', hits: [], sessions: [] }, searching: false })
          return null
        }
        const controller = new AbortController()
        searchRequest = controller
        set({ searching: true })
        try {
          const outcome = await deps.rpc<SessionSearchResponse>(
            'bus/sessionSearch', { query: text }, { signal: controller.signal },
          )
          if (searchRequest !== controller) return null
          if (!outcome.ok) {
            set({ searching: false })
            fail(outcome.error?.code ?? `bus/sessionSearch-http-${outcome.status}`, outcome.error?.message ?? '搜索失败')
            return null
          }
          if (outcome.value === undefined) {
            set({ searching: false })
            fail('bus/sessionSearch-empty', '搜索返回为空')
            return null
          }
          set({ searchResult: outcome.value, searching: false, error: null })
          return outcome.value
        } catch {
          if (searchRequest !== controller) return null
          set({ searching: false })
          fail('client/offline', '搜索失败：服务不可达')
          return null
        } finally {
          if (searchRequest === controller) searchRequest = undefined
        }
      },

      clearSearch() {
        searchRequest?.abort()
        searchRequest = undefined
        set({ searchResult: null, searching: false })
      },

      clearRestoreNotice() {
        set({ restoreNotice: null })
      },

      noteSnapshot(topic) {
        const state = get()
        if (state.currentTopic !== null && topic !== state.currentTopic) return
        const adopted = state.currentSessionId ?? sessionIdFromTopic(topic)
        if (!state.switching) {
          // 重连快照也会到这里：加载失败的事实已被新快照修复，必须清掉 loadError，
          // 否则有数据的会话仍会顶着「加载失败」横幅。
          if (adopted !== state.currentSessionId || state.loadError !== null) {
            set({ currentSessionId: adopted, currentTopic: topic, loadError: null })
          }
          if (adopted !== null) deps.storage?.write(adopted)
          return
        }
        clearTimer()
        set({ switching: false, currentSessionId: adopted, currentTopic: topic, error: null, loadError: null })
        if (adopted !== null) deps.storage?.write(adopted)
      },

      noteStreamError(code, message) {
        // 流级错误可能在切换中，也可能发生在首连订阅：两种都要如实落到对话区，
        // 不能因为「没在切换」就把失败吞掉、让界面永远停在加载中。
        clearTimer()
        const streamError = { kind: 'error' as const, code, message: `会话订阅失败：${message}（可重试）` }
        set({
          switching: false,
          error: streamError,
          loadError: streamError,
        })
      },

      clearError() {
        set({ error: null, loadError: null })
      },
    }
  })

  return useSessionStore
}

/** 默认进程级 store（App 与 session.ts 共用一份）。 */
export const useSessionStore = createSessionStore()

export function selectCurrentSession(state: SessionStoreState): SessionSummaryView | undefined {
  return state.sessions.find((item) => item.sessionId === state.currentSessionId)
}

/** 启动订阅和界面导航共用同一条主对话选择规则。 */
export function selectMainAssistantSession(sessions: readonly SessionSummaryView[]): SessionSummaryView | null {
  const candidates = sessions.filter((entry) => entry.origin === 'assistant' && !entry.archived && entry.legacyArchive !== true)
  return candidates.find((entry) => entry.mainSession === true)
    ?? candidates.sort((a, b) => (
      b.lastActiveAt - a.lastActiveAt || b.createdAt - a.createdAt || a.sessionId.localeCompare(b.sessionId)
    ))[0]
    ?? null
}

/** 桥词表草案再导出（集成者写 catalog / first-party 时直接用，不手抄）。 */
export { SESSION_BRIDGE_COMMANDS, SESSION_BRIDGE_EVENT_TYPES }

function sessionIdFromTopic(topic: string | null): string | null {
  if (topic === null) return null
  return sessionIdOf(topic) ?? null
}

function compareSessions(left: SessionSummaryView, right: SessionSummaryView): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
  if (left.lastActiveAt !== right.lastActiveAt) return right.lastActiveAt - left.lastActiveAt
  return left.sessionId.localeCompare(right.sessionId)
}

