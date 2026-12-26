import { existsSync } from 'node:fs'
import { ARTIFACT_FILES_TABLE, ARTIFACT_FTS_TABLE, TASK_LOG_FTS_TABLE, FTS_TABLE } from './constants.ts'
import type { EngineStore } from './engine-store.ts'


export const SEARCH_KINDS = ['session', 'task', 'log', 'artifact'] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]

export const SEARCH_DEFAULT_LIMIT = 20
export const SEARCH_MAX_LIMIT = 100
/**
 * 每一类索引最多取多少行再合并（防止一次查询把无边界的整表拉进内存）。
 *
 * **固定窗口，与 offset 无关**：合并排序按 (time DESC, kind, id) 是全局全序，候选集若随
 * 分页偏移变化（旧的 `offset + limit + 1`），同一排序在不同页上看到的前缀不同，
 * rank 并列时就会重复 / 漏项（T05 F2）。这里始终取每类 top-N，分页只切同一个数组。
 */
export const SEARCH_MAX_FETCH_PER_KIND = 500

export interface SearchQuery {
  q: string
  kinds?: readonly SearchKind[]
  /** epoch ms（含）。 */
  from?: number
  /** epoch ms（含）。 */
  to?: number
  sessionId?: string
  taskId?: string
  /** 显式工作区（需要 `includeCrossScope` 才能跨出当前工作区）。 */
  workspaceId?: string
  limit?: number
  cursor?: string
}

export interface SearchSourceRef {
  /**
   * 回原文的既有读面：
   * - `session-page`：`bus/page({topic, afterSeq, limit})`；
   * - `task-page`：`bus/taskPage({taskId})`；
   * - `terminal-log`：`GET /api/terminal-log?path=`（Range 读）；
   * - `task-files`：`bus/taskFiles({taskId})` + `bus/fileRead({taskId, path})`。
   */
  surface: 'session-page' | 'task-page' | 'terminal-log' | 'task-files'
  topic?: string
  /**
   * `session-page` 的排他游标（与 `bus/page` 同义）：读 `seq > afterSeq` 的第一条。
   * `seq=0` 用 `-1`（「第一条之前」的专门锚），因此首条消息同样可以按 sourceRef 回原文。
   */
  afterSeq?: number
  limit?: number
  taskId?: string
  stepId?: string
  auditId?: string
  path?: string
  /** `task-files` 命中时同时给出逐文件读取入口（不复制第二套原文通道）。 */
  read?: { surface: 'file-read'; taskId: string; path: string }
}

export interface UnifiedSearchHit {
  kind: SearchKind
  /** 稳定命中 id（会话 `session:seq`；任务 / 步骤 / 审计 / 产物各自的权威行 id）。 */
  id: string
  sessionId: string | null
  taskId: string | null
  title: string
  /** FTS snippet（命中词用 `《》` 高亮，与 CLI 的口径一致）。 */
  snippet: string
  ts: number
  sourceRef: SearchSourceRef
  /** 会话命中：是否已被压缩遮蔽（仍可检索，只是不再进模型上下文）。 */
  surface?: 'current' | 'shadowed'
}

export interface SearchScope {
  /** null = 未限定工作区（单用户本地库的全量可见集）。 */
  workspaceId: string | null
  workspaceWorkdir: string | null
  crossScope: boolean
}

export interface SearchResponse {
  query: {
    q: string
    kinds: SearchKind[]
    from: number | null
    to: number | null
    sessionId: string | null
    taskId: string | null
    workspaceId: string | null
  }
  scope: SearchScope
  hits: UnifiedSearchHit[]
  /** 本次实际返回的各类命中数（过滤后）。 */
  counts: Record<SearchKind, number>
  /** 因权威表联查不一致而丢弃的命中数（可见，不静默）。 */
  dropped: number
  nextCursor: string | null
  tookMs: number
}

export interface WorkspaceResolution {
  workspaceId: string | null
  workdir: string | null
}

export class SearchQueryError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'SearchQueryError'
    this.code = code
  }
}

function quoteTerm(term: string): string {
  return `"${term.replace(/"/g, '""')}"`
}

function matchExpression(q: string): string | null {
  const terms = q.trim().split(/\s+/u).filter((term) => term.length > 0)
  if (terms.length === 0) return null
  return terms.map(quoteTerm).join(' AND ')
}

function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return SEARCH_DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new SearchQueryError('search/invalid-args', `limit 必须是正整数（收到 ${JSON.stringify(limit)}）`)
  }
  return Math.min(limit, SEARCH_MAX_LIMIT)
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0
  const match = /^offset:(\d+)$/u.exec(cursor)
  if (match === null) {
    throw new SearchQueryError('search/invalid-args', `cursor 不合法（收到 ${JSON.stringify(cursor)}）`)
  }
  const offset = Number(match[1])
  if (!Number.isSafeInteger(offset)) {
    throw new SearchQueryError('search/invalid-args', 'cursor 超出安全整数范围')
  }
  return offset
}

function normalizeKinds(kinds: readonly SearchKind[] | undefined): SearchKind[] {
  if (kinds === undefined || kinds.length === 0) return [...SEARCH_KINDS]
  const set = new Set<SearchKind>()
  for (const kind of kinds) {
    if (!(SEARCH_KINDS as readonly string[]).includes(kind)) {
      throw new SearchQueryError('search/invalid-args', `未知检索类别 ${JSON.stringify(kind)}（可用：${SEARCH_KINDS.join(' / ')}）`)
    }
    set.add(kind)
  }
  return [...set]
}

function numberArg(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SearchQueryError('search/invalid-args', `${name} 必须是 epoch ms 整数（收到 ${JSON.stringify(value)}）`)
  }
  return Math.trunc(value)
}

/**
 * 当前工作区解析：优先调用方注入（bus 走 workspaceBinding），否则按 `workspaceId` 查 `workspaces`。
 * 解析不到 → 返回 null（未限定；单用户本地库仍只在本机数据内）。
 */
export function resolveSearchWorkspace(store: EngineStore, workspaceId: string | undefined): WorkspaceResolution {
  if (workspaceId === undefined || workspaceId.trim().length === 0) {
    return { workspaceId: null, workdir: null }
  }
  const row = store.db
    .prepare('SELECT workspace_id, workdir FROM workspaces WHERE workspace_id = ?')
    .get(workspaceId) as { workspace_id: string; workdir: string } | undefined
  return { workspaceId: row === undefined ? workspaceId : String(row.workspace_id), workdir: row === undefined ? null : String(row.workdir) }
}

interface WorkspaceFilter {
  workspaceId: string | null
  workdir: string | null
}

function workspaceMatches(filter: WorkspaceFilter, originWorkspace: string | null): boolean {
  if (filter.workspaceId === null) return true
  if (originWorkspace === null) return false
  return originWorkspace === filter.workspaceId || (filter.workdir !== null && originWorkspace === filter.workdir)
}

interface TaskRowLite {
  id: string
  title: string
  origin_workspace: string | null
  created_session_id: string | null
}

/** 会话标题：`session_settings` 里任意 `*.title` 键（不绑定具体前端键名），否则首条用户消息。 */
export function sessionTitleOf(store: EngineStore, sessionId: string): string {
  try {
    const row = store.db
      .prepare("SELECT value FROM session_settings WHERE session_id = ? AND key LIKE '%.title' ORDER BY updated_at DESC LIMIT 1")
      .get(sessionId) as { value: string } | undefined
    if (row !== undefined) {
      try {
        const parsed: unknown = JSON.parse(String(row.value))
        if (typeof parsed === 'string' && parsed.trim().length > 0) return parsed.trim()
      } catch {
        if (String(row.value).trim().length > 0) return String(row.value).trim()
      }
    }
  } catch {
    // 旧库没有 session_settings：退回首条用户消息。
  }
  try {
    for (const event of store.readEvents(sessionId, 0, 80)) {
      if ((event.type as string) !== 'user/message') continue
      const data = event.data as { content?: unknown }
      const content = data.content
      if (!Array.isArray(content)) continue
      const text = content
        .flatMap((block) => (typeof block === 'object' && block !== null
          && (block as { type?: unknown }).type === 'text'
          && typeof (block as { text?: unknown }).text === 'string'
          ? [String((block as { text: string }).text)]
          : []))
        .join('\n')
        .trim()
      const firstLine = text.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0)
      if (firstLine !== undefined) {
        const chars = Array.from(firstLine)
        return chars.length <= 40 ? firstLine : `${chars.slice(0, 40).join('')}…`
      }
    }
  } catch {
    // 标题只是展示信息：读不到就退回会话 id。
  }
  return sessionId
}

function taskRows(store: EngineStore, taskIds: readonly string[]): Map<string, TaskRowLite> {
  const result = new Map<string, TaskRowLite>()
  if (taskIds.length === 0) return result
  const placeholders = taskIds.map(() => '?').join(', ')
  const rows = store.db
    .prepare(`SELECT id, title, origin_workspace, created_session_id FROM tasks WHERE id IN (${placeholders})`)
    .all(...taskIds) as Array<Record<string, unknown>>
  for (const row of rows) {
    result.set(String(row.id), {
      id: String(row.id),
      title: String(row.title),
      origin_workspace: row.origin_workspace === null || row.origin_workspace === undefined ? null : String(row.origin_workspace),
      created_session_id:
        row.created_session_id === null || row.created_session_id === undefined ? null : String(row.created_session_id),
    })
  }
  return result
}

/**
 * 联合检索（只读）。返回命中 + 回原文指针 + 丢弃计数；不做授权判定（那是 bus 层的事）。
 */
export function searchUnified(
  store: EngineStore,
  query: SearchQuery,
  options: { workspace?: WorkspaceFilter; now?: () => number } = {},
): SearchResponse {
  const startedAt = (options.now ?? Date.now)()
  const q = typeof query.q === 'string' ? query.q.trim() : ''
  const expression = matchExpression(q)
  if (expression === null) {
    throw new SearchQueryError('search/invalid-args', '检索需要非空关键词 q')
  }
  const kinds = normalizeKinds(query.kinds)
  const limit = normalizeLimit(query.limit)
  const offset = parseCursor(query.cursor)
  const from = numberArg(query.from, 'from')
  const to = numberArg(query.to, 'to')
  const sessionFilter = typeof query.sessionId === 'string' && query.sessionId.trim().length > 0 ? query.sessionId.trim() : null
  const taskFilter = typeof query.taskId === 'string' && query.taskId.trim().length > 0 ? query.taskId.trim() : null
  const workspace: WorkspaceFilter = options.workspace ?? { workspaceId: null, workdir: null }
  // 固定候选窗口：分页必须切同一个数组，否则 rank 并列时同一行在不同页上排位不同（T05 F2）。
  const fetchLimit = SEARCH_MAX_FETCH_PER_KIND

  const hits: UnifiedSearchHit[] = []
  let dropped = 0

  if (kinds.includes('session')) {
    const clauses = [`${FTS_TABLE} MATCH ?`]
    const args: Array<string | number> = [expression]
    if (sessionFilter !== null) {
      clauses.push('session_id = ?')
      args.push(sessionFilter)
    }
    if (from !== null) {
      clauses.push('time >= ?')
      args.push(from)
    }
    if (to !== null) {
      clauses.push('time <= ?')
      args.push(to)
    }
    args.push(fetchLimit)
    const rows = store.db
      .prepare(
        `SELECT session_id, seq, type, time, surface,
                snippet(${FTS_TABLE}, 0, '《', '》', '…', 18) AS snippet
           FROM ${FTS_TABLE}
          WHERE ${clauses.join(' AND ')}
          -- rank 全并列（同文本 / 同 bm25）时仅 time 不足以定义全序：翻页会重复 / 漏项（T05 F2）。
          -- session_id + seq 是事件表的唯一键，保证跨页前缀稳定。
          ORDER BY rank, time DESC, session_id, CAST(seq AS INTEGER)
          LIMIT ?`,
      )
      .all(...args) as Array<Record<string, unknown>>
    const titleCache = new Map<string, string>()
    const exists = store.db.prepare('SELECT 1 AS hit FROM session_events WHERE session_id = ? AND seq = ?')
    for (const row of rows) {
      const sessionId = String(row.session_id)
      const seq = Number(row.seq)
      if (exists.get(sessionId, seq) === undefined) {
        dropped += 1
        continue
      }
      // 工作区过滤：会话本身无工作区归属；以「该会话创建过该工作区的任务」为准。
      if (workspace.workspaceId !== null) {
        const owned = store.db
          .prepare('SELECT 1 AS hit FROM tasks WHERE created_session_id = ? LIMIT 1')
          .get(sessionId) as { hit?: number } | undefined
        if (owned === undefined) {
          dropped += 1
          continue
        }
      }
      if (!titleCache.has(sessionId)) titleCache.set(sessionId, sessionTitleOf(store, sessionId))
      hits.push({
        kind: 'session',
        id: `session:${sessionId}:${String(seq)}`,
        sessionId,
        taskId: null,
        title: titleCache.get(sessionId) ?? sessionId,
        snippet: String(row.snippet ?? ''),
        ts: Number(row.time),
        surface: row.surface === 'shadowed' ? 'shadowed' : 'current',
        sourceRef: {
          surface: 'session-page',
          topic: `session:${sessionId}`,
          // 与 `bus/page` 的**排他游标**同一语义：afterSeq = 目标 seq 的前一条。
          // 首个事件（seq=0）用 -1 这个专门锚（「第一条之前」），因此 seq=0 也能读回自己，
          // 不再退化成「从 seq=1 开始读」。
          afterSeq: seq - 1,
          limit: 1,
        },
      })
    }
  }

  const taskIndexHits = kinds.includes('task')
  const logIndexHits = kinds.includes('log')
  if (taskIndexHits || logIndexHits) {
    const wantedKinds = [taskIndexHits ? 'task' : null, taskIndexHits ? 'step' : null, logIndexHits ? 'audit' : null]
      .filter((kind): kind is string => kind !== null)
    const clauses = [`${TASK_LOG_FTS_TABLE} MATCH ?`, `kind IN (${wantedKinds.map(() => '?').join(', ')})`]
    const args: Array<string | number> = [expression, ...wantedKinds]
    if (taskFilter !== null) {
      clauses.push('task_id = ?')
      args.push(taskFilter)
    }
    if (from !== null) {
      clauses.push('time >= ?')
      args.push(from)
    }
    if (to !== null) {
      clauses.push('time <= ?')
      args.push(to)
    }
    args.push(fetchLimit)
    const rows = store.db
      .prepare(
        `SELECT task_id, kind, ref, time,
                snippet(${TASK_LOG_FTS_TABLE}, 0, '《', '》', '…', 20) AS snippet
           FROM ${TASK_LOG_FTS_TABLE}
          WHERE ${clauses.join(' AND ')}
          -- 同 F2：rank / time 并列时用 (task_id, kind, ref) 收成全序。
          ORDER BY rank, time DESC, task_id, kind, ref
          LIMIT ?`,
      )
      .all(...args) as Array<Record<string, unknown>>
    const tasks = taskRows(store, [...new Set(rows.map((row) => String(row.task_id)))])
    const stepExists = store.db.prepare('SELECT title FROM task_steps WHERE id = ? AND task_id = ?')
    const auditExists = store.db
      .prepare('SELECT id, raw_log_path FROM audit_records WHERE id = ? AND task_id = ?')
    for (const row of rows) {
      const taskId = String(row.task_id)
      const task = tasks.get(taskId)
      if (task === undefined || !workspaceMatches(workspace, task.origin_workspace)) {
        dropped += 1
        continue
      }
      if (sessionFilter !== null && task.created_session_id !== sessionFilter) {
        dropped += 1
        continue
      }
      const kind = String(row.kind)
      const ref = String(row.ref)
      const ts = Number(row.time)
      const snippet = String(row.snippet ?? '')
      if (kind === 'task') {
        hits.push({
          kind: 'task',
          id: `task:${taskId}`,
          sessionId: task.created_session_id,
          taskId,
          title: task.title,
          snippet,
          ts,
          sourceRef: { surface: 'task-page', taskId },
        })
        continue
      }
      if (kind === 'step') {
        const step = stepExists.get(ref, taskId) as { title: string } | undefined
        if (step === undefined) {
          dropped += 1
          continue
        }
        hits.push({
          kind: 'task',
          id: `step:${ref}`,
          sessionId: task.created_session_id,
          taskId,
          title: `${task.title} · ${String(step.title)}`,
          snippet,
          ts,
          sourceRef: { surface: 'task-page', taskId, stepId: ref },
        })
        continue
      }
      const audit = auditExists.get(ref, taskId) as { id: string; raw_log_path: string | null } | undefined
      if (audit === undefined) {
        dropped += 1
        continue
      }
      const rawLogPath = audit.raw_log_path === null ? null : String(audit.raw_log_path)
      hits.push({
        kind: 'log',
        id: `audit:${ref}`,
        sessionId: task.created_session_id,
        taskId,
        title: `${task.title} · 执行审计`,
        snippet,
        ts,
        sourceRef:
          rawLogPath !== null
            ? { surface: 'terminal-log', path: rawLogPath, taskId, auditId: ref }
            : { surface: 'task-page', taskId, auditId: ref },
      })
    }
  }

  if (kinds.includes('artifact')) {
    const clauses = [`${ARTIFACT_FTS_TABLE} MATCH ?`, `${ARTIFACT_FILES_TABLE}.indexed = 1`]
    const args: Array<string | number> = [expression]
    if (taskFilter !== null) {
      clauses.push(`${ARTIFACT_FTS_TABLE}.task_id = ?`)
      args.push(taskFilter)
    }
    if (from !== null) {
      clauses.push(`${ARTIFACT_FTS_TABLE}.time >= ?`)
      args.push(from)
    }
    if (to !== null) {
      clauses.push(`${ARTIFACT_FTS_TABLE}.time <= ?`)
      args.push(to)
    }
    args.push(fetchLimit)
    const rows = store.db
      .prepare(
        `SELECT ${ARTIFACT_FTS_TABLE}.task_id AS task_id, ${ARTIFACT_FTS_TABLE}.path AS path,
                ${ARTIFACT_FTS_TABLE}.time AS time,
                snippet(${ARTIFACT_FTS_TABLE}, 0, '《', '》', '…', 22) AS snippet
           FROM ${ARTIFACT_FTS_TABLE}
           JOIN ${ARTIFACT_FILES_TABLE}
             ON ${ARTIFACT_FILES_TABLE}.task_id = ${ARTIFACT_FTS_TABLE}.task_id
            AND ${ARTIFACT_FILES_TABLE}.path = ${ARTIFACT_FTS_TABLE}.path
          WHERE ${clauses.join(' AND ')}
          -- 同 F2：rank / time 并列时用 (task_id, path) 收成全序。
          ORDER BY rank, ${ARTIFACT_FTS_TABLE}.time DESC, ${ARTIFACT_FTS_TABLE}.task_id, ${ARTIFACT_FTS_TABLE}.path
          LIMIT ?`,
      )
      .all(...args) as Array<Record<string, unknown>>
    const tasks = taskRows(store, [...new Set(rows.map((row) => String(row.task_id)))])
    const fileRow = store.db.prepare(
      `SELECT bytes FROM ${ARTIFACT_FILES_TABLE} WHERE task_id = ? AND path = ? AND indexed = 1`,
    )
    for (const row of rows) {
      const taskId = String(row.task_id)
      const path = String(row.path)
      const task = tasks.get(taskId)
      if (task === undefined || !workspaceMatches(workspace, task.origin_workspace)) {
        dropped += 1
        continue
      }
      if (sessionFilter !== null && task.created_session_id !== sessionFilter) {
        dropped += 1
        continue
      }
      if (fileRow.get(taskId, path) === undefined) {
        dropped += 1
        continue
      }
      hits.push({
        kind: 'artifact',
        id: `artifact:${taskId}:${path}`,
        sessionId: task.created_session_id,
        taskId,
        title: path,
        snippet: String(row.snippet ?? ''),
        ts: Number(row.time),
        sourceRef: {
          surface: 'task-files',
          taskId,
          path,
          read: { surface: 'file-read', taskId, path },
        },
      })
    }
  }

  hits.sort((left, right) => right.ts - left.ts || left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id))
  const page = hits.slice(offset, offset + limit)
  const counts: Record<SearchKind, number> = { session: 0, task: 0, log: 0, artifact: 0 }
  for (const hit of page) counts[hit.kind] += 1
  const nextCursor = hits.length > offset + limit ? `offset:${String(offset + limit)}` : null

  return {
    query: {
      q,
      kinds,
      from,
      to,
      sessionId: sessionFilter,
      taskId: taskFilter,
      workspaceId: workspace.workspaceId,
    },
    scope: {
      workspaceId: workspace.workspaceId,
      workspaceWorkdir: workspace.workdir,
      crossScope: false,
    },
    hits: page,
    counts,
    dropped,
    nextCursor,
    tookMs: Math.max(0, (options.now ?? Date.now)() - startedAt),
  }
}

/** 产物文件是否仍在盘上（删除链 / 读面核对用；命中时可选的二次校验）。 */
export function artifactFileExists(path: string): boolean {
  return existsSync(path)
}
