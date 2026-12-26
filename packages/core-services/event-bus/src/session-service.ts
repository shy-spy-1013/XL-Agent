import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import { extractUploadedFilesFromContent } from '@personal/document-reader/context'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import {
  deleteSessionSettingRecord,
  getSessionSettingRecord,
  setSessionSettingRecord,
  type EngineStore,
  type SessionRow,
} from '@personal/persistence'
import { topicOf } from './envelope.ts'
import { ASSISTANT_TASK_WORKER_SETTING_KEY } from '@personal/assistant-tasks/contract'
import {
  ASSISTANT_SESSION_ORIGIN,
  SESSION_SEARCH_LIMIT,
  SESSION_SEARCH_QUERY_MAX_CHARS,
  SESSION_SETTING_KEYS,
  SESSION_TITLE_MAX_CHARS,
  WEB_DEFAULT_SESSION_ID,
  type SessionCreateOptions,
  type SessionCreateResponse,
  type SessionListResponse,
  type SessionMutationResponse,
  type SessionOrigin,
  type SessionSearchGroup,
  type SessionSearchHit,
  type SessionSearchResponse,
  type SessionSummaryView,
} from './session-contract.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** 会话命令指向的会话在库里不存在。 */
    'bus/session-not-found': { readonly endpoint: string; readonly sessionId: string }
    /** 当前组合没有可用的 agent 服务 / 默认模型，无法新建会话（不是参数错误）。 */
    'bus/session-create-unavailable': { readonly endpoint: string }
    /** 5A 严格归档门禁拒绝：会话仍有未处理消息 / 未保存日志 / 未结束任务。 */
    'bus/session-archive-blocked': { readonly endpoint: string; readonly sessionId: string }
  }
}

/** agent 运行时的最小结构面（只用到 create / resume / get；不 import dsh-agent 具体类）。 */
export interface SessionAgentOptions {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface SessionAgentHandleLike {
  agent: { id: string }
}

export interface SessionAgentsSeam {
  get(id: SessionId): { id: string } | undefined
  create(input: { sessionId: SessionId; agentOptions: SessionAgentOptions }): Promise<SessionAgentHandleLike>
  resume(input: { resumeSessionId: SessionId; agentOptions: SessionAgentOptions }): Promise<SessionAgentHandleLike>
}

export interface SessionCommandOptions {
  /** 插件 context：用于取 `ctx.agents` / `agentDefaultModel`（与既有 seam 同口径）。 */
  ctx: Context
  /** 持久化真源懒取；没有持久化的组合 = 会话管理不可用（调用时 fail loud）。 */
  store(): EngineStore | undefined
  /** 暴露主题（复用 EventBusService.expose；归档会话也要暴露，保证只读可打开）。 */
  expose(sessionId: string): string
  now?(): number
  /** 测试注入：默认从 ctx 懒取（生产不要传）。 */
  agents?(): SessionAgentsSeam | undefined
  /** 测试注入：默认模型的当前选择（生产从 agentDefaultModel 读）。 */
  agentOptions?(): SessionAgentOptions | undefined
  /**
   * 第 5 题（5A）：严格归档门禁的可选运行时探针。
   *
   * 三个回调都是可选：纯单测（只有 EngineStore）没有运行时，仍按库内事实（收件箱表 / 任务表）
   * 判定；真实运行装配（`web.ts`）把「内存态收件箱 / 持久化写队列 / 活跃任务」完整接入。
   * 任一门禁不通过 → 拒绝归档并给出明确中文原因。
   */
  archiveGuards?: SessionArchiveGuards
}

/**
 * 归档前置门禁（全部为「有活动即拒绝」）：
 * - `inboxBusy`：该会话仍有未处理完的收件箱消息（内存态 / 队列泵）；
 * - `persistenceBusy`：持久化日志队列仍有未排干写入或未结算写错红牌；
 * - `activeTaskCount`：绑定该会话的未终态任务数（PENDING / RUNNING / WAITING_HUMAN /
 *   SCHEDULED_* / CANCELLING）。
 */
export interface SessionArchiveGuards {
  inboxBusy?(sessionId: string): boolean
  persistenceBusy?(sessionId: string): boolean
  activeTaskCount?(sessionId: string): number
}

/** 仍算「活跃」的任务状态；只有 COMPLETED / CANCELLED / FAILED_HALT 允许归档。 */
const ACTIVE_TASK_STATUSES = [
  'PENDING',
  'RUNNING',
  'WAITING_HUMAN',
  'SCHEDULED_POLL',
  'SCHEDULED_ONCE',
  'CANCELLING',
] as const

interface SessionMeta {
  title?: string
  pinned: boolean
  archived: boolean
  origin?: typeof ASSISTANT_SESSION_ORIGIN
  isBackgroundWorker?: boolean
  mainSession?: boolean
  legacyArchive?: boolean
}

const EMPTY_META: SessionMeta = { pinned: false, archived: false }

export class SessionCommands {
  private readonly options: SessionCommandOptions
  /** 本进程内确认活跃的会话 id（agent 服务查询的兜底，避免 repeated resume）。 */
  private readonly live = new Set<string>()

  constructor(options: SessionCommandOptions) {
    this.options = options
  }

  /**
   * `bus/sessionList({includeArchived?})`。
   *
   * 副作用（有意为之，见交卷报告「供否决取舍」）：列表会确保非归档会话在进程内是
   * **活的**（要 resume 的才 resume，已活的不重复建），这样「继续一个旧会话」马上能发消息；
   * 归档会话只暴露主题不 resume（只读）。失败不阻断列表——该行如实 `live:false`。
   */
  async sessionList(includeArchived?: boolean): Promise<SessionListResponse> {
    const endpoint = 'bus/sessionList'
    const store = this.requireStore(endpoint)
    if (includeArchived !== undefined && typeof includeArchived !== 'boolean') {
      throw this.invalid(endpoint, 'includeArchived 必须是布尔值（可省略）')
    }
    const rows = store.listSessionRows()
    const meta = this.readMeta(store, rows.map((row) => row.id))
    const counts = this.readMessageCounts(store, rows.map((row) => row.id))
    const sessions: SessionSummaryView[] = []
    for (const row of rows) {
      const facts = meta.get(row.id) ?? EMPTY_META
      if (facts.isBackgroundWorker === true) continue
      if (facts.archived && includeArchived !== true) continue
      const readOnly = facts.archived || facts.legacyArchive === true
      const live = await this.ensureLive(row, readOnly)
      sessions.push({
        sessionId: row.id,
        title: facts.title ?? this.deriveTitle(store, row.id),
        pinned: facts.pinned,
        archived: facts.archived,
        origin: this.originOf(row, facts),
        lastActiveAt: row.updatedAt,
        createdAt: row.createdAt,
        messageCount: counts.get(row.id) ?? 0,
        topic: topicOf(row.id),
        live,
        ...(facts.mainSession === true ? { mainSession: true } : {}),
        ...(facts.legacyArchive === true ? { legacyArchive: true } : {}),
      })
    }
    sessions.sort(compareSessions)
    return { generatedAt: this.now(), sessions }
  }

  /**
   * `bus/sessionCreate({title?, options?})`：真正建一个新会话（agent + 持久化行由 dsh 创建），
   * 并立即暴露它的主题。不是「先记一个列表项、以后再建」——列表里出现的会话都可打开。
   *
   * 时序契约：传入 `options.origin === 'assistant'` 时，必须在调用 `agents.create` **之前**
   * 把 `session.origin = 'assistant'` 写入 `session_settings`，以便串行触发的 `agent/created`
   * 监听器能立即识别并完成助手专属装配；创建失败时回滚预写键。
   */
  async sessionCreate(title?: string, options?: SessionCreateOptions): Promise<SessionCreateResponse> {
    const endpoint = 'bus/sessionCreate'
    const store = this.requireStore(endpoint)
    if (options !== undefined) {
      if (typeof options !== 'object' || options === null || Array.isArray(options)) {
        throw this.invalid(endpoint, 'options 必须是对象')
      }
      if (options.origin !== undefined && options.origin !== ASSISTANT_SESSION_ORIGIN) {
        throw this.invalid(endpoint, `options.origin 仅支持 '${ASSISTANT_SESSION_ORIGIN}'`)
      }
    }
    const isAssistant = options?.origin === ASSISTANT_SESSION_ORIGIN
    const agents = this.agentsOf()
    const agentOptions = this.agentOptionsOf()
    if (agents === undefined || agentOptions === undefined) {
      throw new RemoteError(
        'bus/session-create-unavailable',
        `${endpoint}: 当前组合没有可用的 agent 服务或默认模型，无法新建会话`,
        { endpoint },
      )
    }
    const hasExplicitTitle = typeof title === 'string' && title.trim().length > 0
    const normalized = isAssistant
      ? (hasExplicitTitle ? normalizeTitle(title, endpoint) : undefined)
      : normalizeTitle(title, endpoint, '新会话')
    const sessionId = this.newSessionId(store)
    if (isAssistant) {
      setSessionSettingRecord(store, {
        sessionId,
        key: SESSION_SETTING_KEYS.origin,
        value: ASSISTANT_SESSION_ORIGIN,
        now: this.now(),
      })
    }
    let handle: SessionAgentHandleLike
    try {
      handle = await agents.create({ sessionId: SessionId(sessionId), agentOptions })
    } catch (error) {
      if (isAssistant) {
        this.deleteSessionSetting(store, sessionId, SESSION_SETTING_KEYS.origin)
      }
      throw error
    }
    const actualId = typeof handle?.agent?.id === 'string' && handle.agent.id.length > 0
      ? handle.agent.id
      : sessionId
    if (isAssistant && actualId !== sessionId) {
      this.deleteSessionSetting(store, sessionId, SESSION_SETTING_KEYS.origin)
      setSessionSettingRecord(store, {
        sessionId: actualId,
        key: SESSION_SETTING_KEYS.origin,
        value: ASSISTANT_SESSION_ORIGIN,
        now: this.now(),
      })
    }
    if (normalized !== undefined) {
      // 非助手（或显式传标题）：标题先落库；助手未传标题时留空，由首条用户消息自动派生。
      setSessionSettingRecord(store, {
        sessionId: actualId,
        key: SESSION_SETTING_KEYS.title,
        value: normalized,
        now: this.now(),
      })
    }
    this.live.add(actualId)
    return { sessionId: actualId, topic: this.options.expose(actualId) }
  }

  /** `bus/sessionRename({sessionId, title})`。 */
  sessionRename(sessionId?: string, title?: string): SessionMutationResponse {
    const endpoint = 'bus/sessionRename'
    const store = this.requireStore(endpoint)
    const id = this.requireSession(store, endpoint, sessionId)
    const normalized = normalizeTitle(title, endpoint)
    setSessionSettingRecord(store, {
      sessionId: id,
      key: SESSION_SETTING_KEYS.title,
      value: normalized,
      now: this.now(),
    })
    return { ok: true, sessionId: id, title: normalized }
  }

  /** `bus/sessionPin({sessionId, pinned})`。 */
  sessionPin(sessionId?: string, pinned?: boolean): SessionMutationResponse {
    const endpoint = 'bus/sessionPin'
    const store = this.requireStore(endpoint)
    const id = this.requireSession(store, endpoint, sessionId)
    if (typeof pinned !== 'boolean') throw this.invalid(endpoint, 'pinned 必须是布尔值')
    setSessionSettingRecord(store, {
      sessionId: id,
      key: SESSION_SETTING_KEYS.pinned,
      value: pinned,
      now: this.now(),
    })
    return { ok: true, sessionId: id, pinned }
  }

  /**
   * `bus/sessionArchive({sessionId, archived})`：只改标记，不删任何行。
   * 取消归档时尽力把会话恢复为活会话（失败仍返回成功——归档标记已改，可只读打开）。
   *
   * 5A 严格锁：**归档前**必须过三道门禁（未处理收件箱消息 / 未排干或写错的持久化队列 /
   * 未终态活跃任务），任一命中一律拒绝（不写 archived、不删 live），并给出中文原因。
   * 已经是归档态时重复归档保持幂等，不再重复过门禁。
   */
  async sessionArchive(sessionId?: string, archived?: boolean): Promise<SessionMutationResponse> {
    const endpoint = 'bus/sessionArchive'
    const store = this.requireStore(endpoint)
    const id = this.requireSession(store, endpoint, sessionId)
    if (typeof archived !== 'boolean') throw this.invalid(endpoint, 'archived 必须是布尔值')
    if (archived && !this.isArchived(id)) {
      const blocked = this.archiveBlockedReason(store, id)
      if (blocked !== null) {
        throw new RemoteError(
          'bus/session-archive-blocked',
          `无法归档：${blocked}，请等处理完成后再归档。`,
          { endpoint, sessionId: id },
        )
      }
    }
    setSessionSettingRecord(store, {
      sessionId: id,
      key: SESSION_SETTING_KEYS.archived,
      value: archived,
      now: this.now(),
    })
    if (archived) {
      this.live.delete(id)
      this.options.expose(id)
    } else {
      const row = store.sessionRow(id)
      if (row !== undefined) await this.ensureLive(row, false)
    }
    return { ok: true, sessionId: id, archived }
  }

  /**
   * `bus/sessionSearch({query})`：复用 persistence FTS5。
   *
   * 不在这里强制 `maintain()`：索引是派生读模型，写后最迟约 2s 补齐（既有纪律）。
   * 查询不足 3 个字符时 FTS trigram 不可能命中——如实返回空结果 + note，不伪装成「无历史」。
   */
  sessionSearch(query?: string): SessionSearchResponse {
    const endpoint = 'bus/sessionSearch'
    const store = this.requireStore(endpoint)
    const text = typeof query === 'string' ? query.trim() : ''
    if (text.length === 0) throw this.invalid(endpoint, 'query 必须是非空字符串')
    if (Array.from(text).length > SESSION_SEARCH_QUERY_MAX_CHARS) {
      throw this.invalid(endpoint, `query 不能超过 ${SESSION_SEARCH_QUERY_MAX_CHARS} 个字符`)
    }
    const hits: SessionSearchHit[] = []
    const found = store.search(text, { limit: SESSION_SEARCH_LIMIT })
    const meta = this.readMeta(store, unique(found.map((hit) => hit.sessionId)))
    for (const hit of found) {
      const row = store.sessionRow(hit.sessionId)
      if (row === undefined) continue
      const facts = meta.get(hit.sessionId) ?? EMPTY_META
      if (facts.isBackgroundWorker === true) continue
      hits.push({
        sessionId: hit.sessionId,
        title: facts.title ?? this.deriveTitle(store, hit.sessionId),
        archived: facts.archived,
        seq: hit.seq,
        type: hit.type,
        time: hit.time,
        snippet: hit.snippet,
      })
    }
    return {
      query: text,
      hits,
      sessions: groupSearchHits(hits),
      ...(Array.from(text).length < 3
        ? { note: 'FTS trigram 至少需要 3 个字符才能命中；请再输入几个字' }
        : {}),
    }
  }

  async ensureLiveAgent(sessionId: string): Promise<{ id: string } | undefined> {
    const id = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (id.length === 0) return undefined
    const agents = this.agentsOf()
    if (agents === undefined) return undefined
    const existing = agents.get(SessionId(id))
    if (existing !== undefined) {
      this.live.add(id)
      return existing
    }
    const store = this.options.store()
    if (store === undefined) return undefined
    const row = store.sessionRow(id)
    if (row === undefined) return undefined
    if (row.header.origin === 'subagent') return undefined
    if (this.isReadOnlyArchive(id)) return undefined
    const options = this.agentOptionsOf()
    if (options === undefined) return undefined
    try {
      const handle = await agents.resume({ resumeSessionId: SessionId(id), agentOptions: options })
      const agent = handle?.agent
      if (agent === undefined) return undefined
      this.live.add(id)
      return agent
    } catch {
      return undefined
    }
  }

  /**
   * 只读判定（供集成者在 `bus/command` 定向路由时拒绝向归档会话写消息）。
   * 不新增状态：事实就是 `session_settings.archived`。
   */
  isArchived(sessionId: string): boolean {
    const store = this.options.store()
    if (store === undefined) return false
    const value = getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.archived)?.value
    return value === true
  }

  /** 晓灵步骤 1：升级前老会话只读归档判定（仅限查看，不能继续发消息）。 */
  isLegacyArchive(sessionId: string): boolean {
    const store = this.options.store()
    if (store === undefined) return false
    const value = getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.legacyArchive)?.value
    return value === true || value === '1'
  }

  isReadOnlyArchive(sessionId: string): boolean {
    return this.isArchived(sessionId) || this.isLegacyArchive(sessionId)
  }

  /** 是否为日常助手独立通道会话（仅由新建时的 `session.origin = 'assistant'` 决定）。 */
  isAssistantOrigin(sessionId: string): boolean {
    const store = this.options.store()
    if (store === undefined) return false
    const value = getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.origin)?.value
    return value === ASSISTANT_SESSION_ORIGIN
  }

  /**
   * 会话显示名（与 `bus/sessionList` 同一口径：显式标题 → 首条用户消息派生 → 固定文案）。
   *
   * K23：决策中心跨会话续跑的回执要写清「已在原会话『X』」，标题必须与列表一致（不另拼）。
   * 会话不存在时返回 null（调用方明确说明「推不出」，不编造）。
   */
  titleOf(sessionId: string): string | null {
    const store = this.options.store()
    if (store === undefined) return null
    if (!store.hasSession(sessionId)) return null
    const title = this.readMeta(store, [sessionId]).get(sessionId)?.title
    return title ?? this.deriveTitle(store, sessionId)
  }

  // ───────────────────────── 内部 ─────────────────────────

  /** 5A：归档门禁的判定（返回 null = 三道门都通过）。 */
  private archiveBlockedReason(store: EngineStore, sessionId: string): string | null {
    const guards = this.options.archiveGuards
    // 库内事实（收件箱表 / 任务表）与运行时内存态取并集：任一「有活动」都拒绝。
    const inboxBusy = this.defaultInboxBusy(store, sessionId) || guards?.inboxBusy?.(sessionId) === true
    if (inboxBusy) return '该会话仍有未处理完的消息'
    if (guards?.persistenceBusy?.(sessionId) === true) {
      return '日志还没有保存完（仍有未排干的写入或未结算的写错）'
    }
    const activeTasks = Math.max(
      this.defaultActiveTaskCount(store, sessionId),
      guards?.activeTaskCount?.(sessionId) ?? 0,
    )
    if (activeTasks > 0) return `仍有 ${activeTasks} 个未结束的任务`
    return null
  }

  /** 未处理完的收件箱消息：以库内 ADMITTED 行为准（重启 / 跨进程也成立）。 */
  private defaultInboxBusy(store: EngineStore, sessionId: string): boolean {
    try {
      const row = store.db
        .prepare("SELECT 1 AS hit FROM session_inputs WHERE session_id = ? AND status = 'ADMITTED' LIMIT 1")
        .get(sessionId)
      return row !== undefined
    } catch {
      // 读不到收件箱事实时 fail-closed：宁可拒绝归档，也不把在途消息锁进只读会话。
      return true
    }
  }

  private defaultActiveTaskCount(store: EngineStore, sessionId: string): number {
    const placeholders = ACTIVE_TASK_STATUSES.map(() => '?').join(', ')
    try {
      const row = store.db
        .prepare(
          `SELECT COUNT(*) AS n FROM tasks
            WHERE (created_session_id = ? OR schedule_session_id = ?
              OR id IN (SELECT task_id FROM task_claims WHERE session_id = ?
                AND status IN ('ACTIVE', 'RECONCILE_REQUIRED')))
              AND status IN (${placeholders})`,
        )
        .get(sessionId, sessionId, sessionId, ...ACTIVE_TASK_STATUSES) as { n?: unknown } | undefined
      return Number(row?.n ?? 0)
    } catch {
      // 同样 fail-closed：任务表 / claim 表读不到就不允许归档。
      return 1
    }
  }

  private requireStore(endpoint: string): EngineStore {
    const store = this.options.store()
    if (store === undefined) {
      throw new RemoteError(
        'bus/store-unavailable',
        `${endpoint}: 组合里没有持久化真源（sessionPersistence.store）`,
        { endpoint },
      )
    }
    return store
  }

  private requireSession(store: EngineStore, endpoint: string, sessionId: string | undefined): string {
    const id = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (id.length === 0) throw this.invalid(endpoint, 'sessionId 必须是非空字符串')
    if (!store.hasSession(id)) {
      throw new RemoteError('bus/session-not-found', `${endpoint}: 会话不存在 ${id}`, { endpoint, sessionId: id })
    }
    return id
  }

  private invalid(endpoint: string, message: string): RemoteError {
    return new RemoteError('bus/invalid-args', `${endpoint}: ${message}`, { endpoint })
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private agentsOf(): SessionAgentsSeam | undefined {
    if (this.options.agents !== undefined) return this.options.agents()
    const ctx = this.options.ctx as unknown as { agents?: SessionAgentsSeam }
    return ctx.agents
  }

  /** 默认模型：与 web/chat 入口同一份 `agentDefaultModel.currentSelection()`。 */
  private agentOptionsOf(): SessionAgentOptions | undefined {
    if (this.options.agentOptions !== undefined) return this.options.agentOptions()
    const ctx = this.options.ctx as unknown as {
      get?: (name: string) => unknown
      agentDefaultModel?: { currentSelection?: () => { provider?: unknown; model?: unknown; reasoningEffort?: unknown } }
    }
    type DefaultModelSeam = {
      currentSelection?: () => { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
    }
    /**
     * Cordis 纪律：本插件没有 static inject `agentDefaultModel`，**直接属性访问会被拒绝**
     * （"cannot get property ... without inject"）。先走官方可选取服务路径 `ctx.get`；
     * 只有纯对象夹具（没有 `get`）才退回直接属性，且失败按「没有默认模型」处理。
     */
    let seam: DefaultModelSeam | undefined
    if (typeof ctx.get === 'function') {
      try {
        seam = ctx.get('agentDefaultModel') as DefaultModelSeam | undefined
      } catch {
        seam = undefined
      }
    } else {
      try {
        seam = ctx.agentDefaultModel
      } catch {
        seam = undefined
      }
    }
    const selection = seam?.currentSelection?.()
    if (selection === undefined) return undefined
    if (typeof selection.provider !== 'string' || selection.provider.length === 0) return undefined
    if (typeof selection.model !== 'string' || selection.model.length === 0) return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.length > 0
        ? { reasoningEffort: selection.reasoningEffort }
        : {}),
    }
  }

  /**
   * 保证会话在进程内可继续。归档会话不 resume（只读），但仍暴露主题让历史可 follow。
   * resume 失败不抛：列表如实 `live:false`，失败原因由入口日志可见（不静默删行）。
   */
  private async ensureLive(row: SessionRow, archived: boolean): Promise<boolean> {
    this.options.expose(row.id)
    if (archived) {
      this.live.delete(row.id)
      return false
    }
    // 子代理会话是某次委派的子链，不该被网页列表当作顶层会话 resume 起来；只读历史可看。
    if (row.header.origin === 'subagent') {
      this.live.delete(row.id)
      return false
    }
    const agents = this.agentsOf()
    if (agents !== undefined && agents.get(SessionId(row.id)) !== undefined) {
      this.live.add(row.id)
      return true
    }
    this.live.delete(row.id)
    const options = this.agentOptionsOf()
    if (agents === undefined) return false
    if (options === undefined) return false
    try {
      await agents.resume({ resumeSessionId: SessionId(row.id), agentOptions: options })
      this.live.add(row.id)
      return true
    } catch {
      // 单行失败不阻断整个列表；该行仍可只读打开（主题已暴露）。
      return false
    }
  }

  private originOf(row: SessionRow, meta?: SessionMeta): SessionOrigin {
    if (row.header.origin === 'subagent') return 'subagent'
    if (meta?.origin === ASSISTANT_SESSION_ORIGIN) return ASSISTANT_SESSION_ORIGIN
    return row.id === WEB_DEFAULT_SESSION_ID ? 'web-default' : 'web'
  }

  private deleteSessionSetting(store: EngineStore, sessionId: string, key: string): void {
    try {
      deleteSessionSettingRecord(store, sessionId, key)
    } catch {
      // 回滚清理失败不掩盖原始创建错误
    }
  }

  /** 批量读元数据（一次 SQL，避免每会话多次查询）。坏值按默认值处理，不炸列表。 */
  private readMeta(store: EngineStore, ids: readonly string[]): Map<string, SessionMeta> {
    const result = new Map<string, SessionMeta>()
    if (ids.length === 0) return result
    const wanted = new Set(ids)
    const rows = store.db
      .prepare(
        `SELECT session_id, key, value
           FROM session_settings
          WHERE key IN (?, ?, ?, ?, ?, ?, ?)`,
      )
      .all(
        SESSION_SETTING_KEYS.title,
        SESSION_SETTING_KEYS.pinned,
        SESSION_SETTING_KEYS.archived,
        SESSION_SETTING_KEYS.origin,
        SESSION_SETTING_KEYS.mainSession,
        SESSION_SETTING_KEYS.legacyArchive,
        ASSISTANT_TASK_WORKER_SETTING_KEY,
      ) as Array<{ session_id: string; key: string; value: string }>
    for (const row of rows) {
      if (!wanted.has(row.session_id)) continue
      const current = result.get(row.session_id) ?? { ...EMPTY_META }
      let value: unknown
      try {
        value = JSON.parse(row.value) as unknown
      } catch {
        continue
      }
      if (row.key === SESSION_SETTING_KEYS.title && typeof value === 'string' && value.trim().length > 0) {
        current.title = value
      } else if (row.key === SESSION_SETTING_KEYS.pinned) {
        current.pinned = value === true
      } else if (row.key === SESSION_SETTING_KEYS.archived) {
        current.archived = value === true
      } else if (row.key === SESSION_SETTING_KEYS.origin && value === ASSISTANT_SESSION_ORIGIN) {
        current.origin = ASSISTANT_SESSION_ORIGIN
      } else if (row.key === SESSION_SETTING_KEYS.mainSession && (value === true || value === '1')) {
        current.mainSession = true
      } else if (row.key === SESSION_SETTING_KEYS.legacyArchive && (value === true || value === '1')) {
        current.legacyArchive = true
      } else if (row.key === ASSISTANT_TASK_WORKER_SETTING_KEY && value !== undefined && value !== null) {
        current.isBackgroundWorker = true
      }
      result.set(row.session_id, current)
    }
    return result
  }

  /** user/message + assistant/message 条数（一条 SQL，避免把事件全读进内存）。 */
  private readMessageCounts(store: EngineStore, ids: readonly string[]): Map<string, number> {
    const result = new Map<string, number>()
    if (ids.length === 0) return result
    const wanted = new Set(ids)
    const rows = store.db
      .prepare(
        `SELECT session_id, COUNT(*) AS n
           FROM session_events
          WHERE type IN ('user/message', 'assistant/message')
          GROUP BY session_id`,
      )
      .all() as Array<{ session_id: string; n: number }>
    for (const row of rows) {
      if (wanted.has(row.session_id)) result.set(row.session_id, Number(row.n))
    }
    return result
  }

  /**
   * 没有显式标题时从首条用户消息派生（最多读前 80 条事件）。
   * 空会话：web-default 固定「默认会话」，其余「未命名会话」——不拿随机 id 冒充标题。
   */
  private deriveTitle(store: EngineStore, sessionId: string): string {
    return deriveSessionTitleFromEvents(store, sessionId)
  }

  private newSessionId(store: EngineStore): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = `web-${randomUUID().replace(/-/gu, '').slice(0, 12)}`
      if (!store.hasSession(id)) return id
    }
    throw new RemoteError(
      'bus/session-create-unavailable',
      `bus/sessionCreate: 连续 8 次生成的会话 id 都已存在（库异常？）`,
      { endpoint: 'bus/sessionCreate' },
    )
  }
}

/** 兼容两种 message content 形状（`user/message` 直接带 content；防御未来包裹）。 */
/**
 * 没有显式标题时从首条用户消息派生（最多读前 80 条事件，取首行前 28 字）。
 * 空会话：web-default 固定「默认会话」，其余「未命名会话」——不拿随机 id 冒充标题。
 */
export function deriveSessionTitleFromEvents(store: EngineStore, sessionId: string): string {
  try {
    for (const event of store.readEvents(sessionId, 0, 80)) {
      if (event.type !== 'user/message') continue
      const data = event.data as { content?: unknown }
      const text = contentText(data.content)
      if (text.length === 0) continue
      const firstLine = text.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
      if (firstLine.length === 0) continue
      const chars = Array.from(firstLine)
      return chars.length <= 28 ? firstLine : `${chars.slice(0, 28).join('')}…`
    }
  } catch {
    // 读库失败不阻断列表：退回固定文案。
  }
  return sessionId === WEB_DEFAULT_SESSION_ID ? '默认会话' : '未命名会话'
}

/**
 * 会话显示名（与 `bus/sessionList` 同一口径）：显式标题 → 首条用户消息派生 → 固定文案。
 * 供费用页「最费钱的对话」等只读展示复用，保证与左侧对话列表一字不差。
 */
export function sessionDisplayTitleOf(store: EngineStore, sessionId: string): string {
  try {
    const row = store.db
      .prepare('SELECT value FROM session_settings WHERE session_id = ? AND key = ? LIMIT 1')
      .get(sessionId, SESSION_SETTING_KEYS.title) as { value: string } | undefined
    if (row !== undefined) {
      const value: unknown = JSON.parse(row.value)
      if (typeof value === 'string' && value.trim().length > 0) return value
    }
  } catch {
    // 标题设置读不到：退回派生标题。
  }
  return deriveSessionTitleFromEvents(store, sessionId)
}

function contentText(content: unknown): string {
  const extracted = extractUploadedFilesFromContent(content)
  if (extracted.userText.length > 0) return extracted.userText
  if (extracted.files.length > 0) return extracted.files[0]!.name
  return ''
}

function normalizeTitle(title: string | undefined, endpoint: string, fallback?: string): string {
  const text = typeof title === 'string' ? title.trim() : ''
  if (text.length === 0) {
    if (fallback !== undefined) return fallback
    throw new RemoteError('bus/invalid-args', `${endpoint}: title 必须是非空字符串`, { endpoint })
  }
  const chars = Array.from(text)
  if (chars.length > SESSION_TITLE_MAX_CHARS) {
    throw new RemoteError(
      'bus/invalid-args',
      `${endpoint}: title 不能超过 ${SESSION_TITLE_MAX_CHARS} 个字符`,
      { endpoint },
    )
  }
  return text
}

function compareSessions(left: SessionSummaryView, right: SessionSummaryView): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
  if (left.lastActiveAt !== right.lastActiveAt) return right.lastActiveAt - left.lastActiveAt
  return left.sessionId.localeCompare(right.sessionId)
}

function groupSearchHits(hits: readonly SessionSearchHit[]): SessionSearchGroup[] {
  const groups = new Map<string, SessionSearchGroup>()
  for (const hit of hits) {
    const existing = groups.get(hit.sessionId)
    if (existing === undefined) {
      groups.set(hit.sessionId, {
        sessionId: hit.sessionId,
        title: hit.title,
        archived: hit.archived,
        hitCount: 1,
        snippet: hit.snippet,
      })
    } else {
      existing.hitCount += 1
    }
  }
  return [...groups.values()]
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

/** 仅供自测直接驱动（不经 service.ts 注册）。 */
export function createSessionCommands(options: SessionCommandOptions): SessionCommands {
  return new SessionCommands(options)
}

/**
 * 集成者路由辅助（契约 §2.3）：从客户端命令里取定向 `sessionId`。
 *
 * `bus/command` 的默认行为仍是「缺省 = 默认主题」（兼容旧客户端）；只有拿到非空
 * `sessionId` 时才改解析到 `session:<id>`。不要在这里猜测 / 回退到当前主题——
 * 定向失败应当结构化拒绝，而不是把消息发进别的会话。
 */
export function directedSessionIdOf(command: unknown): string | undefined {
  if (typeof command !== 'object' || command === null) return undefined
  const payload = (command as { payload?: unknown }).payload
  if (typeof payload !== 'object' || payload === null) return undefined
  const sessionId = (payload as { sessionId?: unknown }).sessionId
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined
}

/** 读单键元数据的便捷出口（测试与后端其他只读面可复用）。 */
export function sessionSettingOf(
  store: EngineStore,
  sessionId: string,
  key: keyof typeof SESSION_SETTING_KEYS,
): unknown {
  return getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS[key])?.value
}
