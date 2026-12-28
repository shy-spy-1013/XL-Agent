
export const WEB_DEFAULT_SESSION_ID = 'web-default'

/** 会话来源：网页默认会话 / 网页新建会话 / dsh 子代理会话 / 日常助手会话。 */
export type SessionOrigin = 'web-default' | 'web' | 'subagent' | 'assistant'

/** 助手会话来源值（仅新建时写入 `session_settings`）。 */
export const ASSISTANT_SESSION_ORIGIN = 'assistant' as const

export function isWorkbenchSession(session: { origin?: SessionOrigin | string | null }): boolean {
  return session.origin !== ASSISTANT_SESSION_ORIGIN
}

export interface SessionCreateOptions {
  origin?: typeof ASSISTANT_SESSION_ORIGIN
}

/** `bus/sessionList` 的单行视图。 */
export interface SessionSummaryView {
  sessionId: string
  /** 用户可改的标题；没有显式标题时由首条用户消息派生，再退化为固定文案。 */
  title: string
  pinned: boolean
  /** 归档 ≠ 删除：归档后数据仍在，可只读打开。 */
  archived: boolean
  origin: SessionOrigin
  /** 最近一次活动（库内 sessions.updated_at，毫秒）。 */
  lastActiveAt: number
  /** 会话创建时间（毫秒）。 */
  createdAt: number
  /** user/message + assistant/message 的条数（不是事件总数）。 */
  messageCount: number
  /** 该会话的主题（`session:<id>`）；切换会话 = 切换到这个主题。 */
  topic: string
  /**
   * 当前进程是否有活的 agent。
   * `false` 时仍可 follow 历史（快照来自持久库），但不能继续发消息；
   * 归档会话刻意保持 `false`（只读）。
   */
  live: boolean
  /** 晓灵步骤 1：是否为当前唯一的连续主对话。 */
  mainSession?: boolean
  /** 晓灵步骤 1：是否为升级前保留的只读「往期聊天」。 */
  legacyArchive?: boolean
}

export interface SessionListResponse {
  generatedAt: number
  sessions: SessionSummaryView[]
}

export interface SessionCreateResponse {
  sessionId: string
  topic: string
}

export interface SessionMutationResponse {
  ok: true
  sessionId: string
  title?: string
  pinned?: boolean
  archived?: boolean
}

/** `bus/sessionSearch` 的单条命中（来自 persistence FTS5）。 */
export interface SessionSearchHit {
  sessionId: string
  title: string
  archived: boolean
  seq: number
  /** session 事件类型（`user/message` / `assistant/message` …）。 */
  type: string
  time: number
  /** FTS snippet（`《》` 标出命中词）。 */
  snippet: string
}

/** 按会话聚合后的命中（UI 列表一行一个会话）。 */
export interface SessionSearchGroup {
  sessionId: string
  title: string
  archived: boolean
  hitCount: number
  /** 该会话得分最高（FTS rank）的片段。 */
  snippet: string
}

export interface SessionSearchResponse {
  query: string
  hits: SessionSearchHit[]
  sessions: SessionSearchGroup[]
  /**
   * FTS trigram 至少 3 个字符才可能命中；短查询如实给空结果 + 提示，
   * 不把「查询太短」伪装成「没有这段历史」。
   */
  note?: string
}

/** 会话元数据在 `session_settings` 里的键（复用既有表，不新增 schema）。 */
export const SESSION_SETTING_KEYS = {
  title: 'web.session.title',
  pinned: 'web.session.pinned',
  archived: 'web.session.archived',
  origin: 'session.origin',
  mainSession: 'assistant.main_session',
  legacyArchive: 'assistant.legacy_archive',
} as const

/** 标题上限（字符，不是字节）。 */
export const SESSION_TITLE_MAX_CHARS = 80

/** 搜索关键词上限（防止把整段文本拼进 FTS 表达式）。 */
export const SESSION_SEARCH_QUERY_MAX_CHARS = 200

/** 搜索默认返回条数 / 上限（与 persistence 的 `limit` 同口径）。 */
export const SESSION_SEARCH_LIMIT = 50

/**
 * 会话类命令的桥语义名（前端词表草案；集成者冻结后写入 `modules/catalog.ts`）。
 *
 * 为什么放在契约文件里：catalog 的 `BRIDGE_COMMAND_TYPES`、domain 桥 handler 与
 * 模块 `command_types` 三处必须一致——先有一份可引用的常量，集成时才不会手抄漏项。
 */
export const SESSION_BRIDGE_COMMANDS = [
  'session.list',
  'session.create',
  'session.rename',
  'session.pin',
  'session.archive',
  'session.search',
  'session.select',
] as const

export const SESSION_BRIDGE_EVENT_TYPES = ['session.state'] as const

/** 会话设置值为 { routeId: string | null, updatedAt: number }。 */
export const ASSISTANT_FALLBACK_MODEL_KEY = 'assistant.fallback_model'
/** 代看图模型，可填 { provider, model } 或 "provider/model"。 */
export const ASSISTANT_VISION_FALLBACK_MODEL_KEY = 'assistant.vision_fallback_model'
export const ASSISTANT_CROSS_PROVIDER_FAILOVER_KEY = 'assistant.cross_provider_failover'
export const MODEL_FAILOVER_NOTICE_RECORD_TYPE = 'plugin:personal/model-failover'
