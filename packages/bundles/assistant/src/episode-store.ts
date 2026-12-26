import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'


export const MAX_EPISODE_HEADLINE_LENGTH = 80
export const MAX_EPISODE_DETAIL_LENGTH = 500
export const EPISODE_HOT_LIMIT = 15
export const EPISODE_WARM_SUSPENDED_LIMIT = 20
export const EPISODE_WARM_DONE_LIMIT = 40
export const EPISODE_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000

export type EpisodeStatus = 'active' | 'suspended' | 'done' | 'archived'
export type EpisodeStatusInput = EpisodeStatus | 'ongoing'

export function normalizeEpisodeStatusValue(raw: unknown): EpisodeStatus {
  if (raw === 'done') return 'done'
  if (raw === 'suspended') return 'suspended'
  if (raw === 'archived') return 'archived'
  return 'active'
}

export type EpisodeRange = readonly [number, number]
export interface NewConstraint {
  readonly kind: 'budget' | 'veto' | 'requirement' | 'decision'
  readonly content: string
  readonly sourceSeq: number
}
export interface EpisodeConstraint extends NewConstraint {
  readonly id: string
  readonly status: 'active' | 'superseded'
  readonly supersededBySeq?: number
}

export interface AssistantSessionEpisode {
  readonly taskNote?: string
  readonly version?: number
  readonly constraints?: readonly EpisodeConstraint[]
  readonly sourceRanges?: readonly EpisodeRange[]
  readonly id: string
  readonly sessionId: string
  readonly eventDate: string
  readonly headline: string
  readonly detail: string
  readonly status: EpisodeStatus
  readonly wakeCondition: string | null
  readonly scheduleId: string | null
  readonly taskIds: readonly string[]
  readonly attachmentIds: readonly string[]
  readonly sourceStartSeq: number
  readonly sourceEndSeq: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly lastActiveAt: number
}

export interface CreateEpisodeInput {
  readonly sourceRanges?: readonly EpisodeRange[]
  readonly constraints?: readonly NewConstraint[]
  readonly eventDate: string
  readonly headline: string
  readonly detail: string
  readonly status: EpisodeStatusInput
  readonly wakeCondition?: string | null
  readonly scheduleId?: string | null
  readonly taskIds?: readonly string[]
  readonly attachmentIds?: readonly string[]
}

export interface UpdateEpisodeInput extends CreateEpisodeInput {
  readonly id: string
  readonly taskNote?: string
  readonly supersede?: readonly { id: string; supersededBySeq: number }[]
}

/** 预览和落库使用相同的增量合并，模型不能替换旧数组或指定新增记录的状态。 */
export function mergeConstraints(
  previous: readonly EpisodeConstraint[], entry: CreateEpisodeInput | UpdateEpisodeInput,
): EpisodeConstraint[] {
  const result = [...previous]
  for (const change of ('supersede' in entry ? entry.supersede : undefined) ?? []) {
    const i = result.findIndex(c => c.id === change.id && c.status === 'active')
    if (i < 0 || !Number.isSafeInteger(change.supersededBySeq) || change.supersededBySeq <= result[i]!.sourceSeq) {
      throw new Error('无效的约束变更')
    }
    result[i] = { ...result[i]!, status: 'superseded', supersededBySeq: change.supersededBySeq }
  }
  for (const { kind, content, sourceSeq } of entry.constraints ?? []) {
    if (result.some(c => c.kind === kind && c.content === content && c.status === 'active')) continue
    result.push({ id: `c_${result.length + 1}`, kind, content, sourceSeq, status: 'active' })
  }
  return result
}

export function activeConstraintText(ep: Pick<AssistantSessionEpisode, 'constraints'>): string {
  return (ep.constraints ?? []).filter(c => c.status === 'active')
    .map(c => `[${c.kind} #${c.sourceSeq}] ${c.content}`).join(' ｜ ')
}

function searchText(detail: string, constraints: readonly EpisodeConstraint[] = []): string {
  return [detail, activeConstraintText({ constraints })].join('\n').normalize('NFKC')
}

export interface EpisodeSearchQuery {
  readonly sessionId: string
  readonly query: string
  readonly limit?: number
  readonly statuses?: readonly EpisodeStatus[]
}

export interface EpisodeSearchHit {
  readonly episode: AssistantSessionEpisode
  readonly score: number
  readonly matchedBy: 'fts' | 'substring'
}

export interface AssistantEpisodeRetriever {
  search(input: EpisodeSearchQuery): Promise<readonly EpisodeSearchHit[]> | readonly EpisodeSearchHit[]
}

export interface ApplyTierLifecycleOptions {
  readonly nowMs?: number
  readonly cooldownMs?: number
  readonly hotLimit?: number
  readonly warmSuspendedLimit?: number
  readonly warmDoneLimit?: number
  readonly hasActiveTask?: (taskId: string) => boolean
}

export interface ApplyTierLifecycleResult {
  readonly cooledIds: readonly string[]
  readonly archivedIds: readonly string[]
  readonly all: readonly AssistantSessionEpisode[]
}

export interface ApplyEpisodeBatchInput {
  readonly commitId?: string
  readonly expectedVersions?: ReadonlyMap<string, number>
  readonly create: readonly CreateEpisodeInput[]
  readonly update: readonly UpdateEpisodeInput[]
  readonly sourceStartSeq: number
  readonly sourceEndSeq: number
}

export interface AssistantEpisodeStoreOptions {
  readonly dbPath: string
  readonly now?: () => number
}

interface RawEpisodeRow {
  task_note: string
  version: number
  constraints_json: string
  source_ranges_json: string
  session_id: string
  id: string
  event_date: string
  headline: string
  detail: string
  status: string
  wake_condition?: string | null
  schedule_id?: string | null
  task_ids_json?: string | null
  attachment_ids_json?: string | null
  source_start_seq: number
  source_end_seq: number
  created_at: number
  updated_at: number
  last_active_at?: number | null
}

function truncateCodePoints(text: string, limit: number): string {
  const chars = [...text]
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit).join('')
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || raw.length === 0) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      if (trimmed.length === 0 || seen.has(trimmed)) continue
      seen.add(trimmed)
      out.push(trimmed)
    }
    return out
  } catch {
    return []
  }
}

function normalizeStringArray(values: readonly string[] | undefined): string[] {
  if (!Array.isArray(values)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of values) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function normalizeOptionalText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null
  const collapsed = raw.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (collapsed.length === 0) return null
  return truncateCodePoints(collapsed, maxLen)
}

export function normalizeHeadline(raw: string): string {
  const collapsed = String(raw ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim()
  return truncateCodePoints(collapsed, MAX_EPISODE_HEADLINE_LENGTH)
}

export function normalizeDetail(raw: string): string {
  const normalized = String(raw ?? '').normalize('NFKC').replace(/\r\n/gu, '\n').trim()
  return truncateCodePoints(normalized, MAX_EPISODE_DETAIL_LENGTH)
}

function toEpisode(row: RawEpisodeRow): AssistantSessionEpisode {
  const updatedAt = Number(row.updated_at)
  const rawLastActive = Number(row.last_active_at ?? 0)
  return {
    id: row.id,
    taskNote: row.task_note,
    version: row.version,
    constraints: JSON.parse(row.constraints_json),
    sourceRanges: JSON.parse(row.source_ranges_json),
    sessionId: row.session_id,
    eventDate: row.event_date,
    headline: row.headline,
    detail: row.detail,
    status: normalizeEpisodeStatusValue(row.status),
    wakeCondition: typeof row.wake_condition === 'string' && row.wake_condition.length > 0 ? row.wake_condition : null,
    scheduleId: typeof row.schedule_id === 'string' && row.schedule_id.length > 0 ? row.schedule_id : null,
    taskIds: parseJsonStringArray(row.task_ids_json),
    attachmentIds: parseJsonStringArray(row.attachment_ids_json),
    sourceStartSeq: Number(row.source_start_seq),
    sourceEndSeq: Number(row.source_end_seq),
    createdAt: Number(row.created_at),
    updatedAt,
    lastActiveAt: Number.isFinite(rawLastActive) && rawLastActive > 0 ? rawLastActive : updatedAt,
  }
}

function tokenizeEpisodeSearchQuery(rawQuery: string): { phrase: string; terms: string[] } {
  const phrase = rawQuery.normalize('NFKC').trim().toLowerCase()
  if (phrase.length === 0) return { phrase: '', terms: [] }
  const seen = new Set<string>()
  const terms: string[] = []
  const add = (token: string): void => {
    const cleaned = token.trim()
    if (cleaned.length === 0 || seen.has(cleaned)) return
    seen.add(cleaned)
    terms.push(cleaned)
  }
  add(phrase)
  for (const part of phrase.split(/[\s,，。；;、/\\|()（）\[\]{}:："'!?！？]+/u)) {
    if (part.length === 0) continue
    add(part)
    // 中日韩短词补 2-gram 切分（覆盖长句查询中的核心实体名）。
    if (/[\u4e00-\u9fff]/u.test(part) && [...part].length >= 2) {
      const chars = [...part]
      for (let i = 0; i < chars.length - 1; i += 1) {
        const bigram = `${chars[i]!}${chars[i + 1]!}`
        if (/^[\u4e00-\u9fff]{2}$/u.test(bigram)) add(bigram)
      }
    }
  }
  return { phrase, terms }
}

function parseEpisodeNumber(id: string): number {
  const match = /^ep_(\d+)$/u.exec(id)
  if (match === null) return 0
  const n = Number.parseInt(match[1]!, 10)
  return Number.isFinite(n) ? n : 0
}

function formatEpisodeId(num: number): string {
  return `ep_${String(num).padStart(2, '0')}`
}

export class AssistantEpisodeStore {
  readonly dbPath: string
  private readonly db: DatabaseSync
  private readonly now: () => number
  private closed = false

  constructor(options: AssistantEpisodeStoreOptions) {
    this.dbPath = options.dbPath
    this.now = options.now ?? (() => Date.now())
    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(this.dbPath)
    if (this.dbPath !== ':memory:') {
      try {
        chmodSync(this.dbPath, 0o600)
      } catch {
        // 文件系统不支持 chmod 时保持可用。
      }
    }
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.migrate()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      this.db.close()
      throw error
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assistant_session_episodes (
        session_id TEXT NOT NULL,
        id TEXT NOT NULL,
        event_date TEXT NOT NULL,
        headline TEXT NOT NULL,
        detail TEXT NOT NULL,
        status TEXT NOT NULL,
        wake_condition TEXT,
        schedule_id TEXT,
        task_ids_json TEXT NOT NULL DEFAULT '[]',
        attachment_ids_json TEXT NOT NULL DEFAULT '[]',
        source_start_seq INTEGER NOT NULL,
        source_end_seq INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_active_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, id)
      );
      CREATE TABLE IF NOT EXISTS assistant_episode_commits (
        session_id TEXT NOT NULL, commit_id TEXT NOT NULL, PRIMARY KEY(session_id, commit_id)
      );
      CREATE INDEX IF NOT EXISTS idx_assistant_episodes_session_date
        ON assistant_session_episodes(session_id, event_date, id);
    `)
    const columns = this.db.prepare('PRAGMA table_info(assistant_session_episodes)').all() as unknown as Array<{ name: string }>
    const existingCols = new Set(columns.map((c) => c.name))
    const addCols: Array<[string, string]> = [
      ['task_note', "TEXT NOT NULL DEFAULT ''"],
      ['version', 'INTEGER NOT NULL DEFAULT 0'],
      ['constraints_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['source_ranges_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['wake_condition', 'TEXT'],
      ['schedule_id', 'TEXT'],
      ['task_ids_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['attachment_ids_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['last_active_at', 'INTEGER NOT NULL DEFAULT 0'],
    ]
    for (const [col, def] of addCols) {
      if (!existingCols.has(col)) {
        this.db.exec(`ALTER TABLE assistant_session_episodes ADD COLUMN ${col} ${def};`)
      }
    }
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS assistant_episodes_fts USING fts5(
        session_id UNINDEXED,
        id UNINDEXED,
        headline,
        detail,
        tokenize = 'trigram'
      );
      INSERT INTO assistant_episodes_fts(session_id, id, headline, detail)
      SELECT e.session_id, e.id, e.headline, e.detail || char(10) || e.task_note || char(10) || COALESCE((
          SELECT group_concat(json_extract(value, '$.content'), ' ')
            FROM json_each(e.constraints_json) WHERE json_extract(value, '$.status') = 'active'
        ), '')
        FROM assistant_session_episodes e
       WHERE NOT EXISTS (
         SELECT 1
           FROM assistant_episodes_fts f
          WHERE f.session_id = e.session_id AND f.id = e.id
       );
    `)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // 已关闭时幂等返回。
    }
  }

  listBySession(sessionId: string): AssistantSessionEpisode[] {
    const sid = sessionId.trim()
    if (sid.length === 0) return []
    const rows = this.db
      .prepare(
        `SELECT * FROM assistant_session_episodes
         WHERE session_id = ?
         ORDER BY event_date ASC, created_at ASC, id ASC`,
      )
      .all(sid) as unknown as RawEpisodeRow[]
    return rows.map(toEpisode)
  }

  getByIds(
    sessionId: string,
    ids: readonly string[],
  ): { episodes: AssistantSessionEpisode[]; missingIds: string[] } {
    const sid = sessionId.trim()
    const episodes: AssistantSessionEpisode[] = []
    const missingIds: string[] = []
    const seen = new Set<string>()
    const stmt = this.db.prepare('SELECT * FROM assistant_session_episodes WHERE session_id = ? AND id = ?')
    for (const rawId of ids) {
      const id = rawId.trim()
      if (id.length === 0 || seen.has(id)) continue
      seen.add(id)
      const row = sid.length === 0 ? undefined : (stmt.get(sid, id) as unknown as RawEpisodeRow | undefined)
      if (row === undefined) {
        missingIds.push(id)
      } else {
        episodes.push(toEpisode(row))
      }
    }
    return { episodes, missingIds }
  }

  recordTaskResult(sessionId: string, task: {
    id: string; attempt: number; title: string; episodeId: string | null; scheduleId: string | null
    eventDate: string; summary: string; lastSeq: number
  }): void {
    this.applyBatch(sessionId, existing => {
      const target = task.episodeId !== null
        ? existing.find(ep => ep.id === task.episodeId)
        : existing.find(ep => ep.taskIds.includes(task.id))
          ?? existing.find(ep => (ep.status === 'active' || ep.status === 'suspended')
            && (ep.headline.includes(task.title) || task.title.includes(ep.headline)))
      const note = truncateCodePoints(task.summary, 380)
      const common = {
        commitId: `task:${task.id}:${task.attempt}`,
        sourceStartSeq: Math.max(0, task.lastSeq),
        sourceEndSeq: Math.max(0, task.lastSeq),
      }
      if (!target) return {
        ...common, update: [],
        create: [{
          eventDate: task.eventDate, headline: task.title.slice(0, 48), detail: note,
          status: 'done', taskIds: [task.id], scheduleId: task.scheduleId,
        }],
      }
      return {
        ...common, create: [],
        update: [{
          id: target.id, eventDate: task.eventDate, headline: target.headline, status: 'done',
          detail: target.detail, taskNote: note, taskIds: [...target.taskIds, task.id],
          scheduleId: task.scheduleId ?? target.scheduleId,
          // 完成通知并非用户原话，不扩大卡片的原话回读范围。
          sourceRanges: [],
        }],
      }
    })
  }

  hasCommit(sessionId: string, commitId: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM assistant_episode_commits WHERE session_id = ? AND commit_id = ?')
      .get(sessionId.trim(), commitId)
  }

  applyBatch(
    sessionId: string,
    batch: ApplyEpisodeBatchInput | ((current: readonly AssistantSessionEpisode[]) => ApplyEpisodeBatchInput),
  ): { created: AssistantSessionEpisode[]; updated: AssistantSessionEpisode[]; all: AssistantSessionEpisode[] } {
    const sid = sessionId.trim()
    if (sid.length === 0) throw new Error('episodeStore.applyBatch: sessionId 不能为空')
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // 后台回写在取得写锁后定位目标，不在锁外拼接过期详情。
      const input = typeof batch === 'function' ? batch(this.listBySession(sid)) : batch
      const startSeq = Math.trunc(input.sourceStartSeq)
      const endSeq = Math.trunc(input.sourceEndSeq)
      if (input.commitId !== undefined) {
        const inserted = this.db.prepare('INSERT OR IGNORE INTO assistant_episode_commits VALUES (?, ?)').run(sid, input.commitId)
        if (!inserted.changes) {
          const all = this.listBySession(sid)
          this.db.exec('COMMIT')
          return { created: [], updated: [], all }
        }
      }
      const existingRows = this.db
        .prepare('SELECT * FROM assistant_session_episodes WHERE session_id = ?')
        .all(sid) as unknown as RawEpisodeRow[]
      const existingById = new Map<string, RawEpisodeRow>()
      let maxNum = 0
      for (const row of existingRows) {
        existingById.set(row.id, row)
        maxNum = Math.max(maxNum, parseEpisodeNumber(row.id))
      }

      const versions = input.expectedVersions
      if (versions && (versions.size !== existingRows.length || existingRows.some(row => versions.get(row.id) !== row.version))) {
        throw new Error('事件卡已变化，放弃过期压缩结果')
      }
      // 先校验全部 update 目标必须属于本会话，确保整批原子 fail-closed。
      const touched = new Set<string>()
      for (const entry of input.update) {
        if (touched.has(entry.id)) throw new Error('同一批不能重复更新事件卡')
        touched.add(entry.id)
        if (!existingById.has(entry.id)) {
          throw new Error(`episodeStore.applyBatch: 事件编号 ${entry.id} 不属于会话 ${sid}`)
        }
      }

      const updated: AssistantSessionEpisode[] = []
      const deleteFtsStmt = this.db.prepare('DELETE FROM assistant_episodes_fts WHERE session_id = ? AND id = ?')
      const insertFtsStmt = this.db.prepare(
        'INSERT INTO assistant_episodes_fts(session_id, id, headline, detail) VALUES (?, ?, ?, ?)',
      )
      const updateStmt = this.db.prepare(
        `UPDATE assistant_session_episodes
         SET event_date = ?, headline = ?, detail = ?, status = ?,
             wake_condition = ?, schedule_id = ?, task_ids_json = ?, attachment_ids_json = ?,
             version = version + 1, task_note = ?, constraints_json = ?, source_ranges_json = ?,
             source_start_seq = ?, source_end_seq = ?, updated_at = ?, last_active_at = ?
         WHERE session_id = ? AND id = ?`,
      )
      for (const entry of input.update) {
        const current = existingById.get(entry.id)!
        const headline = normalizeHeadline(entry.headline)
        const detail = normalizeDetail(entry.detail)
        if (headline.length === 0 || detail.length === 0) {
          throw new Error(`episodeStore.applyBatch: 更新 ${entry.id} 时 headline/detail 不能为空`)
        }
        const status = normalizeEpisodeStatusValue(entry.status)
        const nextWakeCondition = entry.wakeCondition === undefined
          ? (typeof current.wake_condition === 'string' && current.wake_condition.length > 0 ? current.wake_condition : null)
          : normalizeOptionalText(entry.wakeCondition, 120)
        const nextScheduleId = entry.scheduleId === undefined
          ? (typeof current.schedule_id === 'string' && current.schedule_id.length > 0 ? current.schedule_id : null)
          : normalizeOptionalText(entry.scheduleId, 80)
        const nextTaskIds = entry.taskIds === undefined
          ? parseJsonStringArray(current.task_ids_json)
          : normalizeStringArray([...parseJsonStringArray(current.task_ids_json), ...entry.taskIds])
        const nextAttachmentIds = entry.attachmentIds === undefined
          ? parseJsonStringArray(current.attachment_ids_json)
          : normalizeStringArray([...parseJsonStringArray(current.attachment_ids_json), ...entry.attachmentIds])
        const previous = toEpisode(current)
        const taskNote = entry.taskNote ?? current.task_note
        const constraints = mergeConstraints(previous.constraints ?? [], entry)
        const ranges: EpisodeRange[] = previous.sourceRanges?.length
          ? [...previous.sourceRanges] : [[previous.sourceStartSeq, previous.sourceEndSeq]]
        ranges.push(...(entry.sourceRanges ?? [[startSeq, endSeq] as const]))
        const nextStart = Math.min(...ranges.map(r => r[0]))
        const nextEnd = Math.max(...ranges.map(r => r[1]))
        updateStmt.run(
          entry.eventDate,
          headline,
          detail,
          status,
          nextWakeCondition,
          nextScheduleId,
          JSON.stringify(nextTaskIds),
          JSON.stringify(nextAttachmentIds),
          taskNote,
          JSON.stringify(constraints),
          JSON.stringify(ranges),
          nextStart,
          nextEnd,
          now,
          now,
          sid,
          entry.id,
        )
        deleteFtsStmt.run(sid, entry.id)
        insertFtsStmt.run(sid, entry.id, headline, searchText(detail + '\n' + taskNote, constraints))
        const fresh = this.db
          .prepare('SELECT * FROM assistant_session_episodes WHERE session_id = ? AND id = ?')
          .get(sid, entry.id) as unknown as RawEpisodeRow
        updated.push(toEpisode(fresh))
      }

      const created: AssistantSessionEpisode[] = []
      const insertStmt = this.db.prepare(
        `INSERT INTO assistant_session_episodes(
          session_id, id, event_date, headline, detail, status,
          wake_condition, schedule_id, task_ids_json, attachment_ids_json,
          constraints_json, source_ranges_json, source_start_seq, source_end_seq, created_at, updated_at, last_active_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      for (const entry of input.create) {
        maxNum += 1
        const newId = formatEpisodeId(maxNum)
        const headline = normalizeHeadline(entry.headline)
        const detail = normalizeDetail(entry.detail)
        if (headline.length === 0 || detail.length === 0) {
          throw new Error('episodeStore.applyBatch: 新增事件卡 headline/detail 不能为空')
        }
        const status = normalizeEpisodeStatusValue(entry.status)
        const wakeCondition = normalizeOptionalText(entry.wakeCondition, 120)
        const scheduleId = normalizeOptionalText(entry.scheduleId, 80)
        const taskIds = normalizeStringArray(entry.taskIds)
        const attachmentIds = normalizeStringArray(entry.attachmentIds)
        const constraints = mergeConstraints([], entry)
        const ranges: readonly EpisodeRange[] = entry.sourceRanges?.length ? entry.sourceRanges : [[startSeq, endSeq]]
        insertStmt.run(
          sid,
          newId,
          entry.eventDate,
          headline,
          detail,
          status,
          wakeCondition,
          scheduleId,
          JSON.stringify(taskIds),
          JSON.stringify(attachmentIds),
          JSON.stringify(constraints),
          JSON.stringify(ranges),
          Math.min(...ranges.map(r => r[0])),
          Math.max(...ranges.map(r => r[1])),
          now,
          now,
          now,
        )
        insertFtsStmt.run(sid, newId, headline, searchText(detail, constraints))
        const fresh = this.db
          .prepare('SELECT * FROM assistant_session_episodes WHERE session_id = ? AND id = ?')
          .get(sid, newId) as unknown as RawEpisodeRow
        created.push(toEpisode(fresh))
      }

      this.db.exec('COMMIT')
      return {
        created,
        updated,
        all: this.listBySession(sid),
      }
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 保留原始错误。
      }
      throw error
    }
  }

  /**
   * 晓灵 v1.0 三层冷热生命周期确定性流转：
   * 1. `active` 超过 14 天未推进且未绑定定时任务 / 活跃后台任务 → 自动降温为 `suspended`；
   * 2. `done` 超出温层窗口（默认最新 40 条）→ 自动沉降为 `archived`（不再占上下文，靠检索捞回）。
   */
  applyTierLifecycle(sessionId: string, options: ApplyTierLifecycleOptions = {}): ApplyTierLifecycleResult {
    const sid = sessionId.trim()
    if (sid.length === 0) return { cooledIds: [], archivedIds: [], all: [] }
    const nowMs = options.nowMs ?? this.now()
    const cooldownMs = Math.max(1_000, Math.trunc(options.cooldownMs ?? EPISODE_COOLDOWN_MS))
    const warmDoneLimit = Math.max(0, Math.trunc(options.warmDoneLimit ?? EPISODE_WARM_DONE_LIMIT))
    const cooledIds: string[] = []
    const archivedIds: string[] = []

    this.db.exec('BEGIN IMMEDIATE')
    try {
      const episodes = this.listBySession(sid)
      const coolStmt = this.db.prepare(
        `UPDATE assistant_session_episodes
            SET version = version + 1, status = 'suspended',
                wake_condition = COALESCE(NULLIF(wake_condition, ''), ?),
                updated_at = ?
          WHERE session_id = ? AND id = ?`,
      )
      for (const ep of episodes) {
        if (ep.status !== 'active') continue
        const idleDuration = nowMs - (ep.lastActiveAt || ep.updatedAt)
        if (idleDuration < cooldownMs) continue
        if (ep.scheduleId !== null && ep.scheduleId.length > 0) continue
        const hasRunningTask = options.hasActiveTask !== undefined && ep.taskIds.some((id) => options.hasActiveTask!(id))
        if (hasRunningTask) continue
        coolStmt.run('超过 14 天未提及，暂挂', nowMs, sid, ep.id)
        cooledIds.push(ep.id)
      }

      const doneEpisodes = episodes
        .filter((ep) => ep.status === 'done')
        .sort((a, b) => (
          (b.lastActiveAt || b.updatedAt) - (a.lastActiveAt || a.updatedAt)
          || b.updatedAt - a.updatedAt
          || parseEpisodeNumber(b.id) - parseEpisodeNumber(a.id)
        ))
      if (doneEpisodes.length > warmDoneLimit) {
        const archiveStmt = this.db.prepare(
          `UPDATE assistant_session_episodes
              SET version = version + 1, status = 'archived',
                  updated_at = ?
            WHERE session_id = ? AND id = ?`,
        )
        for (const ep of doneEpisodes.slice(warmDoneLimit)) {
          archiveStmt.run(nowMs, sid, ep.id)
          archivedIds.push(ep.id)
        }
      }

      this.db.exec('COMMIT')
      return {
        cooledIds,
        archivedIds,
        all: this.listBySession(sid),
      }
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 保留原始错误。
      }
      throw error
    }
  }

  /**
   * 严格按 sessionId 隔离的冷层/全库检索：FTS5 trigram + 中文短词子串双路综合打分。
   */
  search(input: EpisodeSearchQuery): EpisodeSearchHit[] {
    const sid = input.sessionId.trim()
    if (sid.length === 0) return []
    const { phrase, terms } = tokenizeEpisodeSearchQuery(input.query)
    if (phrase.length === 0) return []
    const limit = Math.max(1, Math.min(20, Math.trunc(input.limit ?? 5)))
    const statusFilter = input.statuses !== undefined && input.statuses.length > 0
      ? new Set<EpisodeStatus>(input.statuses)
      : null

    const ftsIds = new Set<string>()
    for (const term of terms) {
      if ([...term].length < 3) continue
      const quoted = `"${term.replaceAll('"', '""')}"`
      try {
        const rows = this.db
          .prepare(
            `SELECT id FROM assistant_episodes_fts
              WHERE assistant_episodes_fts MATCH ? AND session_id = ?
              LIMIT 50`,
          )
          .all(quoted, sid) as unknown as Array<{ id: string }>
        for (const row of rows) ftsIds.add(row.id)
      } catch {
        // FTS 查询语法异常时平稳回退到子串评分。
      }
    }

    const candidates = this.listBySession(sid)
    const hits: EpisodeSearchHit[] = []
    for (const ep of candidates) {
      if (statusFilter !== null && !statusFilter.has(ep.status)) continue
      const headlineLower = ep.headline.normalize('NFKC').toLowerCase()
      const detailLower = searchText(ep.detail + '\n' + (ep.taskNote ?? ''), ep.constraints).toLowerCase()
      let score = ftsIds.has(ep.id) ? 5 : 0
      let subScore = 0
      if (headlineLower.includes(phrase)) subScore += 6
      if (detailLower.includes(phrase)) subScore += 3
      for (const term of terms) {
        if (term === phrase) continue
        if (headlineLower.includes(term)) subScore += 2.5
        if (detailLower.includes(term)) subScore += 1
      }
      score += subScore
      if (score <= 0) continue
      if (ep.status === 'active') score += 0.4
      else if (ep.status === 'suspended') score += 0.2
      else if (ep.status === 'done') score += 0.1
      hits.push({
        episode: ep,
        score,
        matchedBy: ftsIds.has(ep.id) ? 'fts' : 'substring',
      })
    }

    hits.sort((a, b) => (
      b.score - a.score
      || b.episode.lastActiveAt - a.episode.lastActiveAt
      || parseEpisodeNumber(b.episode.id) - parseEpisodeNumber(a.episode.id)
    ))
    return hits.slice(0, limit)
  }
}

/** 阶段 1 默认 SQLite FTS5 + 中日韩短词兜底检索器（实现可替换接口，方便后续叠加稠密向量重排）。 */
export class SqliteFtsEpisodeRetriever implements AssistantEpisodeRetriever {
  private readonly store: AssistantEpisodeStore

  constructor(store: AssistantEpisodeStore) {
    this.store = store
  }

  search(input: EpisodeSearchQuery): readonly EpisodeSearchHit[] {
    return this.store.search(input)
  }
}
