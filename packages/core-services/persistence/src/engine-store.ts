import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import { assertContiguous, SessionAlreadyOwnedError } from '@deepseek-ai/dsh-session-persistence'
import { isCredentialContent, isCredentialPath } from '@personal/backup'
import {
  ARTIFACT_FILES_TABLE,
  ARTIFACT_FTS_TABLE,
  ARTIFACT_INDEX_MAX_BYTES,
  ARTIFACT_SCAN_TABLE,
  COMPACTION_SCAN_TABLE,
  COMPRESSOR_PACKAGE,
  ENGINE_SESSION_ID,
  FTS_STATE_TABLE,
  FTS_TABLE,
  TASK_LOG_FTS_STATE_TABLE,
  TASK_LOG_FTS_TABLE,
} from './constants.ts'
import {
  ARTIFACT_REBUILD_SQL,
  FTS_REBUILD_SQL,
  openEngineDatabase,
  withImmediateTransaction,
  type ArtifactRef,
  type OpenEngineMigrationInfo,
  type PreMigrationOptions,
} from './schema.ts'
import { extractSearchableText } from './text.ts'

/**
 * SQLite 引擎库的**唯一**读写口。
 *
 * 分工（任务卡 §13.1 / §13.2）：
 * - 会话事件表 = 真源（append-only，同步事务）；
 * - 领域表 = 真源（本包只给最小读写）；
 * - FTS5 = 派生读模型（可落后、可整体重建）；
 * - compaction_records + 原文文件 = 压缩回溯证据。
 *
 * 本类不依赖 Cordis，也不解释事件语义：它只回答「库里有什么」与「怎么安全地写进去」。
 */

export interface EngineStoreOptions {
  dbPath: string
  artifactsDir: string
  preMigration?: PreMigrationOptions
  artifactSource?: { defaultRoot?: string } | null
  onMigrated?: (info: OpenEngineMigrationInfo) => void
}

export class EngineInstanceLockedError extends Error {
  readonly dbPath: string
  readonly owner: string
  readonly pid: number

  constructor(dbPath: string, owner: string, pid: number) {
    super(
      `拒绝打开数据库 ${dbPath}：已有另一个引擎实例在运行（owner=${owner} pid=${pid}）。`
      + '本引擎要求单后端实例（否则同一任务会出现双头执行）；请先结束那个进程，或删除残留锁行后再启动。',
    )
    this.name = 'EngineInstanceLockedError'
    this.dbPath = dbPath
    this.owner = owner
    this.pid = pid
  }
}

export interface SessionRow {
  id: string
  header: SessionHeader
  /** 从 fork 父会话继承的事件前缀长度（0 = 非 fork）。 */
  inheritedEventCount: number
  /** 下一条事件的 seq（= 当前事件数，稠密）。 */
  nextSeq: number
  /** 会话行单调递增计数器：append 就 +1，编码成 revision 品牌串。 */
  revision: number
  createdAt: number
  updatedAt: number
}

export interface SearchHit {
  sessionId: string
  seq: number
  type: string
  time: number
  /** 是否已被某次压缩遮蔽（仍然可检索，只是历史不再进模型上下文）。 */
  surface: 'current' | 'shadowed'
  snippet: string
}

export interface CompactionRecord {
  id: string
  sessionId: string
  occurredAt: number
  triggerSource: 'manual' | 'automatic'
  compressorVersion: string
  provider: string
  model: string
  artifactPath: string | null
  artifactSha256: string | null
  inputHash: string
  shadowedSeqStart: number
  shadowedSeqEnd: number
  shadowedEventCount: number
  summarySeq: number
  status: 'exported' | 'export_failed'
  error: string | null
}

export interface MaintenanceReport {
  /** 本次新进倒排的事件数。 */
  indexedEvents: number
  indexedTaskLogRows: number
  indexedArtifactFiles: number
  /** 本次新处理的压缩 summary 事件数。 */
  compactions: number
  /** 其中原文导出成功的条数。 */
  exported: number
  /** 导出失败原因（可见，不吞）。 */
  failures: string[]
}

export interface ArtifactIndexReport {
  /** 文本已入倒排的文件数。 */
  indexedFiles: number
  /** 只登记 path + sha256（二进制 / 超限 / 敏感）的文件数。 */
  registeredOnly: number
  /** 清掉的孤儿索引行数。 */
  removed: number
  /** 因凭证路径规则**完全不登记**的文件数。 */
  excluded: number
  /** 扫描命中条目 / 深度上限（不是全量）。 */
  truncated: boolean
  /** 逐文件失败原因（不吞）。 */
  failures: string[]
}

export interface ArtifactSearchHit {
  taskId: string
  path: string
  time: number
  snippet: string
}

export interface ArtifactFileRecord {
  taskId: string
  path: string
  sha256: string
  bytes: number
  indexed: boolean
  reason: string | null
  updatedAt: number
}

export interface SearchRebuildReport {
  startedAt: number
  finishedAt: number
  durationMs: number
  indexedEvents: number
  indexedTaskLogRows: number
  indexedArtifactFiles: number
  registeredArtifactFiles: number
  excludedArtifactFiles: number
  truncated: boolean
  /** 丢弃项（逐文件原因；空 = 没有丢弃）。 */
  dropped: string[]
}

export interface TaskLogSearchHit {
  taskId: string
  /** `task` | `step` | `audit`。 */
  kind: string
  /** 来源行 id（task_id / step_id / audit_id）。 */
  ref: string
  time: number
  snippet: string
}

/** 领域表白名单：只允许这些表名进入动态 SQL（表名不可参数化，白名单是唯一防线）。 */
export const DOMAIN_TABLES = [
  'tasks',
  'task_steps',
  'memories',
  'memory_assets',
  'correction_cases',
  'applicable_rule_sets',
  'rule_enforcements',
  'memory_asset_versions',
  'memory_maintenance_runs',
  'rule_enforcement_results',
  'runs',
  'turns',
  'tool_calls',
  'task_contracts',
  'plan_revisions',
  'task_domain_events',
  'side_effect_intents',
  'checkpoints',
  'verifier_results',
  'failure_records',
  'completion_proposals',
  'usage_ledger',
  'guardrail_configs',
  'circuit_events',
  'degradation_log',
  'provider_capabilities',
  'authorization_records',
  'audit_records',
  'user_questions',
  'client_commands',
  'scenario_presets',
  'workspaces',
  'policy_snapshots',
  'agent_decisions',
  'working_state_snapshots',
  'session_settings',
  'code_tasks',
  'code_diffs',
  'code_feedback',
  'code_reclaims',
  'schedule_occurrences',
  'notifications',
] as const

export type DomainTable = (typeof DOMAIN_TABLES)[number]

type SqlValue = string | number | null

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function transaction<T>(db: DatabaseSync, run: () => T): T {
  return withImmediateTransaction(db, run)
}

function asJson<T>(text: string): T {
  return JSON.parse(text) as T
}

export class EngineStore {
  readonly db: DatabaseSync
  readonly dbPath: string
  readonly artifactsDir: string
  readonly readOnly: boolean
  readonly migratedFrom: number | null
  readonly artifactDefaultRoot: string | null
  /** 嵌套事务深度：>0 表示当前已有外层事务（内层不再 BEGIN/COMMIT）。 */
  private transactionDepth = 0

  constructor(options: EngineStoreOptions, readOnly = false) {
    this.dbPath = options.dbPath
    this.artifactsDir = options.artifactsDir
    this.readOnly = readOnly
    this.artifactDefaultRoot = options.artifactSource?.defaultRoot ?? null
    let migratedFrom: number | null = null
    this.db = openEngineDatabase({
      dbPath: options.dbPath,
      readOnly,
      ...(options.preMigration === undefined ? {} : { preMigration: options.preMigration }),
      onMigrated: (info: OpenEngineMigrationInfo) => {
        migratedFrom = info.from
        options.onMigrated?.(info)
      },
    })
    this.migratedFrom = migratedFrom
  }

  close(): void {
    this.db.close()
  }

  /**
   * 公开事务边界（D4）：领域命令层靠它把「校验 + 写实体 + 写审计事件 + 递增版本」
   * 合成一个原子提交；中途抛错整体回滚（V7）。
   *
   * **嵌套语义：内层直接在外层事务里跑，不另开事务**（不引入 savepoint）。
   * 理由：本包没有「内层失败但外层继续」的语义需求，SAVEPOINT 反而让人误以为
   * 可以局部回滚——真正的边界只有最外层一次 COMMIT/ROLLBACK。
   */
  transaction<T>(run: (store: EngineStore) => T): T {
    if (this.readOnly) throw new Error('只读打开的库不能开写事务')
    if (this.transactionDepth > 0) return run(this)
    this.transactionDepth += 1
    try {
      return transaction(this.db, () => run(this))
    } finally {
      this.transactionDepth -= 1
    }
  }

  // ───────────────────────── 会话事件日志（真源） ─────────────────────────

  hasSession(sessionId: string): boolean {
    const row = this.db.prepare('SELECT 1 AS hit FROM sessions WHERE id = ?').get(sessionId)
    return row !== undefined
  }

  sessionRow(sessionId: string): SessionRow | undefined {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as
      | Record<string, unknown>
      | undefined
    if (row === undefined) return undefined
    return {
      id: String(row.id),
      header: asJson<SessionHeader>(String(row.header)),
      inheritedEventCount: Number(row.inherited_event_count),
      nextSeq: Number(row.next_seq),
      revision: Number(row.revision),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }
  }

  listSessionRows(): SessionRow[] {
    const rows = this.db
      .prepare('SELECT id FROM sessions WHERE id <> ? ORDER BY created_at, id')
      .all(ENGINE_SESSION_ID) as Array<{ id: string }>
    return rows.flatMap((row) => {
      const found = this.sessionRow(String(row.id))
      return found === undefined ? [] : [found]
    })
  }

  /** 内部保留会话（`__engine__`）不参与任何用户可见列表 / 操作面。 */
  isInternalSession(sessionId: string): boolean {
    return sessionId === ENGINE_SESSION_ID
  }

  createSession(header: SessionHeader, inheritedEventCount: number): void {
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO sessions (id, header, inherited_event_count, next_seq, revision, created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, ?, ?)`,
      )
      .run(header.id, JSON.stringify(header), inheritedEventCount, now, now)
  }

  /**
   * 追加一批事件（同步事务，append 即 COMMIT）。
   * 首批 seq 必须等于库内 next-seq；committed 事件永不重写。
   */
  appendEvents(sessionId: string, events: readonly SessionEvent[]): void {
    if (events.length === 0) return
    const row = this.sessionRow(sessionId)
    if (row === undefined) throw new Error(`session "${sessionId}" is not stored`)
    assertContiguous(sessionId as never, events, row.nextSeq)
    transaction(this.db, () => {
      const insert = this.db.prepare(
        'INSERT INTO session_events (session_id, seq, type, time, record) VALUES (?, ?, ?, ?, ?)',
      )
      for (const event of events) {
        insert.run(sessionId, event.seq, event.type, event.time, JSON.stringify(event))
      }
      this.db
        .prepare('UPDATE sessions SET next_seq = ?, revision = revision + 1, updated_at = ? WHERE id = ?')
        .run(row.nextSeq + events.length, Date.now(), sessionId)
    })
  }

  /** 读一段连续事件；返回全新解析的对象（调用方可以交给 dsh 的校验器冻结）。 */
  readEvents(sessionId: string, offset = 0, length?: number): SessionEvent[] {
    const limit = length === undefined ? -1 : Math.max(0, length)
    const rows = this.db
      .prepare('SELECT record FROM session_events WHERE session_id = ? AND seq >= ? ORDER BY seq LIMIT ?')
      .all(sessionId, offset, limit) as Array<{ record: string }>
    return rows.map((row) => asJson<SessionEvent>(String(row.record)))
  }

  /** 仅取会话自己的消息，跳过工具、进度等事件；逐行解析，避免一次性加载全部原始记录。 */
  *readMessageEvents(sessionId: string): IterableIterator<SessionEvent> {
    const rows = this.db.prepare(`
      SELECT record FROM session_events
      WHERE session_id = ? AND type IN ('user/message', 'assistant/message') ORDER BY seq
    `).iterate(sessionId)
    for (const row of rows) yield asJson<SessionEvent>(String(row.record))
  }

  /** 按时间倒序查找真人消息。后台任务也会以 user 身份发言，由调用方按会话来源过滤。 */
  lastHumanMessageTime(filterSession?: (sessionId: string) => boolean): number | null {
    const rows = this.db.prepare(`
      SELECT session_id, time, record FROM session_events WHERE type = 'user/message' ORDER BY time DESC
    `).iterate()
    for (const row of rows) {
      if (filterSession && !filterSession(String(row.session_id))) continue
      const time = Number(row.time)
      if (!Number.isFinite(time) || time <= 0) continue
      try {
        const event = asJson<{ data?: { source?: { kind?: unknown } } }>(String(row.record))
        const kind = event.data?.source?.kind
        if (kind === undefined || kind === 'user') return Math.floor(time)
      } catch {
        // 单条记录损坏时继续查找更早的消息。
      }
    }
    return null
  }

  /** 最新一条实际落库事件，包含工具、卡片等非消息事件。 */
  lastEventSeq(sessionId: string): number | undefined {
    const row = this.db.prepare('SELECT seq FROM session_events WHERE session_id = ? ORDER BY seq DESC LIMIT 1').get(sessionId)
    return row === undefined ? undefined : Number(row.seq)
  }

  /** 按 seq 集合取事件（压缩原文导出用）；返回顺序同传入顺序。 */
  readEventsBySeq(sessionId: string, seqs: readonly number[]): SessionEvent[] {
    if (seqs.length === 0) return []
    const statement = this.db.prepare('SELECT record FROM session_events WHERE session_id = ? AND seq = ?')
    const events: SessionEvent[] = []
    for (const seq of seqs) {
      const row = statement.get(sessionId, seq) as { record: string } | undefined
      if (row !== undefined) events.push(asJson<SessionEvent>(String(row.record)))
    }
    return events
  }

  // ───────────────────────── 写所有权（跨进程互斥） ─────────────────────────

  claimOwnership(sessionId: string, owner: string): void {
    const existing = this.ownerOf(sessionId)
    if (existing !== undefined) {
      if (existing.owner === owner) return
      if (isProcessAlive(existing.pid)) throw new SessionAlreadyOwnedError(sessionId as never)
      // 上个进程崩了：它的所有权行是残留，收回（崩溃恢复不阻塞续写）。
      this.db.prepare('DELETE FROM session_ownership WHERE session_id = ?').run(sessionId)
    }
    this.db
      .prepare('INSERT INTO session_ownership (session_id, owner, pid, acquired_at) VALUES (?, ?, ?, ?)')
      .run(sessionId, owner, process.pid, Date.now())
  }

  ownerOf(sessionId: string): { owner: string; pid: number } | undefined {
    const row = this.db
      .prepare('SELECT owner, pid FROM session_ownership WHERE session_id = ?')
      .get(sessionId) as { owner: string; pid: number } | undefined
    return row === undefined ? undefined : { owner: String(row.owner), pid: Number(row.pid) }
  }

  releaseOwnership(sessionId: string, owner: string): void {
    this.db.prepare('DELETE FROM session_ownership WHERE session_id = ? AND owner = ?').run(sessionId, owner)
  }

  // ───────────────────────── 全局单实例锁（`__engine__` 保留行） ─────────────────────────

  /**
   * 获取全局实例锁。**必须**在打开库后、启动任何执行路径前调用。
   *
   * - 同进程多个 service 实例（测试 / 同进程重建）共享同一把锁，不互相拒绝；
   * - 另一个**存活进程**持锁 → 抛 {@link EngineInstanceLockedError}（不静默降级成多写者）；
   * - 持锁进程已死 → 残留行可安全回收（与 `claimOwnership` 同一判定口径）。
   */
  acquireEngineInstanceLock(owner: string, pid: number = process.pid): void {
    this.ensureEngineSessionRow()
    const existing = this.ownerOf(ENGINE_SESSION_ID)
    if (existing !== undefined && existing.owner !== owner && existing.pid !== pid && isProcessAlive(existing.pid)) {
      throw new EngineInstanceLockedError(this.dbPath, existing.owner, existing.pid)
    }
    this.db
      .prepare(
        `INSERT INTO session_ownership (session_id, owner, pid, acquired_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET owner = excluded.owner, pid = excluded.pid, acquired_at = excluded.acquired_at`,
      )
      .run(ENGINE_SESSION_ID, owner, pid, Date.now())
  }

  /** 释放全局实例锁；只释放自己的行（幂等，进程退出时残留由下一次启动按 pid 回收）。 */
  releaseEngineInstanceLock(owner: string): void {
    this.db.prepare('DELETE FROM session_ownership WHERE session_id = ? AND owner = ?').run(ENGINE_SESSION_ID, owner)
  }

  /** 当前全局锁持有者（诊断 / 测试）。 */
  engineInstanceOwner(): { owner: string; pid: number } | undefined {
    return this.ownerOf(ENGINE_SESSION_ID)
  }

  /**
   * 内部会话行：`session_ownership` 的外键要求 sessions 里有同名行。
   * Header 只为满足 NOT NULL 形状，不含用户数据；列表查询显式排除它。
   */
  private ensureEngineSessionRow(): void {
    if (this.hasSession(ENGINE_SESSION_ID)) return
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO sessions (id, header, inherited_event_count, next_seq, revision, created_at, updated_at)
         VALUES (?, ?, 0, 0, 0, ?, ?)`,
      )
      .run(ENGINE_SESSION_ID, JSON.stringify({ id: ENGINE_SESSION_ID }), now, now)
  }

  // ───────────────────────── FTS 读模型（派生，可重建） ─────────────────────────

  /** 对账一批事件进倒排；返回本次新索引的事件数。 */
  private indexSession(sessionId: string, fromSeq: number, toSeqExclusive: number): number {
    const events = this.readEvents(sessionId, fromSeq, toSeqExclusive - fromSeq)
    const insert = this.db.prepare(
      `INSERT INTO ${FTS_TABLE} (text, session_id, seq, type, surface, time) VALUES (?, ?, ?, ?, 'current', ?)`,
    )
    const shadow = this.db.prepare(`UPDATE ${FTS_TABLE} SET surface = 'shadowed' WHERE session_id = ? AND seq = ?`)
    let indexed = 0
    for (const event of events) {
      const text = extractSearchableText(event)
      if (text !== undefined && text.trim().length > 0) {
        insert.run(text, sessionId, event.seq, event.type, event.time)
        indexed += 1
      }
      // 压缩事件本身不进倒排，但它们的 shadowedSeqs 决定「哪些正文是历史」。
      const shadowedSeqs = shadowedSeqsOf(event)
      for (const seq of shadowedSeqs) shadow.run(sessionId, seq)
    }
    return indexed
  }

  private ftsState(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT indexed_seq FROM ${FTS_STATE_TABLE} WHERE session_id = ?`)
      .get(sessionId) as { indexed_seq: number } | undefined
    return row === undefined ? 0 : Number(row.indexed_seq)
  }

  private setFtsState(sessionId: string, indexedSeq: number): void {
    this.db
      .prepare(`INSERT INTO ${FTS_STATE_TABLE} (session_id, indexed_seq) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET indexed_seq = excluded.indexed_seq`)
      .run(sessionId, indexedSeq)
  }

  /**
   * 对账（BEGIN IMMEDIATE）：把每条会话从水位补到 next-seq。
   * 索引允许落后——它只是读模型，落后由下一次对账补齐（D6）。
   */
  reconcileFts(): number {
    let indexed = 0
    transaction(this.db, () => {
      for (const row of this.listSessionRows()) {
        const from = this.ftsState(row.id)
        if (from >= row.nextSeq) continue
        indexed += this.indexSession(row.id, from, row.nextSeq)
        this.setFtsState(row.id, row.nextSeq)
      }
    })
    return indexed
  }

  rebuildFts(): { indexedEvents: number; indexedTaskLogRows: number } {
    const indexedEvents = transaction(this.db, () => {
      this.db.exec(FTS_REBUILD_SQL)
      let count = 0
      for (const row of this.listSessionRows()) {
        count += this.indexSession(row.id, 0, row.nextSeq)
        this.setFtsState(row.id, row.nextSeq)
      }
      return count
    })
    const indexedTaskLogRows = this.rebuildTaskLogFts().rows
    return { indexedEvents, indexedTaskLogRows }
  }


  /**
   * 整表重建任务日志索引（派生设施：DROP 后重灌，事实表零改动）。
   *
   * 三类来源：`tasks`（标题 + 目标）、`task_steps`（标题 + 摘要）、`audit_records`
   * （argv + 结论 + stderr 摘要——stdout 可达 64KB，只截前 4000 字符，避免把倒排撑爆）。
   * 每行都带 task_id，因此「某个任务为什么失败」可以直接按任务过滤。
   */
  rebuildTaskLogFts(): { rows: number } {
    const rows = transaction(this.db, () => {
      this.db.exec(`DELETE FROM ${TASK_LOG_FTS_TABLE}`)
      const insert = this.db.prepare(
        `INSERT INTO ${TASK_LOG_FTS_TABLE} (text, task_id, kind, ref, time) VALUES (?, ?, ?, ?, ?)`,
      )
      let count = 0
      const tasks = this.db
        .prepare('SELECT id, title, objective, updated_at FROM tasks')
        .all() as Array<Record<string, unknown>>
      for (const task of tasks) {
        const text = [String(task.title ?? ''), String(task.objective ?? '')].filter((item) => item.length > 0).join('\n')
        insert.run(text, String(task.id), 'task', String(task.id), Number(task.updated_at ?? 0))
        count += 1
      }
      const steps = this.db
        .prepare('SELECT id, task_id, title, summary, updated_at FROM task_steps')
        .all() as Array<Record<string, unknown>>
      for (const step of steps) {
        const text = [String(step.title ?? ''), String(step.summary ?? '')].filter((item) => item.length > 0).join('\n')
        insert.run(text, String(step.task_id), 'step', String(step.id), Number(step.updated_at ?? 0))
        count += 1
      }
      const audits = this.db
        .prepare(
          `SELECT id, task_id, argv, verdict, rule, stderr, stdout, started_at
             FROM audit_records WHERE task_id IS NOT NULL`,
        )
        .all() as Array<Record<string, unknown>>
      for (const audit of audits) {
        const argv = parseJsonTextArray(audit.argv)
        const stderr = typeof audit.stderr === 'string' ? audit.stderr.slice(0, 2000) : ''
        const stdout = typeof audit.stdout === 'string' ? audit.stdout.slice(0, 4000) : ''
        const text = [
          argv.join(' '),
          String(audit.verdict ?? ''),
          typeof audit.rule === 'string' ? audit.rule : '',
          stderr,
          stdout,
        ].filter((item) => item.length > 0).join('\n')
        insert.run(text, String(audit.task_id), 'audit', String(audit.id), Number(audit.started_at ?? 0))
        count += 1
      }
      this.db
        .prepare(
          `INSERT INTO ${TASK_LOG_FTS_STATE_TABLE} (name, fingerprint) VALUES ('task-log', ?)
           ON CONFLICT(name) DO UPDATE SET fingerprint = excluded.fingerprint`,
        )
        .run(this.taskLogFingerprint())
      return count
    })
    return { rows }
  }

  /**
   * 对账：源表指纹变了才整表重建（个人规模下重建比逐行 diff 更可靠）。
   * 返回本次重建的行数；指纹未变返回 0。
   */
  reconcileTaskLogFts(): number {
    const current = this.taskLogFingerprint()
    const row = this.db
      .prepare(`SELECT fingerprint FROM ${TASK_LOG_FTS_STATE_TABLE} WHERE name = 'task-log'`)
      .get() as { fingerprint?: string } | undefined
    if (row?.fingerprint === current) return 0
    return this.rebuildTaskLogFts().rows
  }

  /** 任务日志关键词检索（trigram：少于 3 个字符不会命中）。 */
  searchTaskLogs(
    keyword: string,
    options: { limit?: number; since?: number; until?: number; taskId?: string } = {},
  ): TaskLogSearchHit[] {
    const terms = keyword.trim().split(/\s+/u).filter((term) => term.length > 0)
    if (terms.length === 0) return []
    const expression = terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ')
    const filters: string[] = []
    const args: Array<string | number> = [expression]
    if (options.taskId !== undefined) {
      filters.push('AND task_id = ?')
      args.push(options.taskId)
    }
    if (options.since !== undefined) {
      filters.push('AND time >= ?')
      args.push(options.since)
    }
    if (options.until !== undefined) {
      filters.push('AND time <= ?')
      args.push(options.until)
    }
    args.push(options.limit ?? 20)
    const rows = this.db
      .prepare(
        `SELECT task_id, kind, ref, time,
                snippet(${TASK_LOG_FTS_TABLE}, 0, '《', '》', '…', 16) AS snippet
           FROM ${TASK_LOG_FTS_TABLE}
          WHERE ${TASK_LOG_FTS_TABLE} MATCH ? ${filters.join(' ')}
          ORDER BY rank, time DESC
          LIMIT ?`,
      )
      .all(...args) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      taskId: String(row.task_id),
      kind: String(row.kind),
      ref: String(row.ref),
      time: Number(row.time),
      snippet: String(row.snippet ?? ''),
    }))
  }

  /** 当前任务日志索引行数（诊断 / 测试）。 */
  countTaskLogRows(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM ${TASK_LOG_FTS_TABLE}`).get() as { n: number }
    return Number(row.n)
  }


  /**
   * 产物索引对账（派生设施，可落后）。
   *
   * - 只处理「任务行 updated_at 变了」或「从未扫过」的任务；文件被用户改动但任务行没变，
   *   要等下次任务状态变化或显式 `rebuildArtifactFts()`（这是有意的成本取舍：
   *   每 2s 维护不能把整个工作区读一遍）。
   * - 没有配置产物根（`artifactSource`）时零动作。
   * - 已删除的任务，其索引行 / 登记行同步清除（与权威表一致）。
   */
  reconcileArtifactFts(): ArtifactIndexReport {
    if (this.readOnly) throw new Error('只读打开的库不能做维护')
    const report: ArtifactIndexReport = {
      indexedFiles: 0,
      registeredOnly: 0,
      removed: 0,
      excluded: 0,
      truncated: false,
      failures: [],
    }
    transaction(this.db, () => {
      report.removed += this.dropOrphanArtifactRows()
      const tasks = this.db
        .prepare('SELECT id, origin_workspace, updated_at, status FROM tasks')
        .all() as Array<Record<string, unknown>>
      const scanned = new Map<string, number>()
      const stateRows = this.db.prepare(`SELECT task_id, task_updated_at FROM ${ARTIFACT_SCAN_TABLE}`).all() as Array<
        Record<string, unknown>
      >
      for (const row of stateRows) scanned.set(String(row.task_id), Number(row.task_updated_at))
      for (const task of tasks) {
        const taskId = String(task.id)
        const updatedAt = Number(task.updated_at ?? 0)
        if (scanned.get(taskId) === updatedAt) continue
        // 对账只扫**已收口**的任务：运行中的工作区每次步骤转移都会变，逐次重扫是写放大；
        // 收口后扫一次即可（显式 `searchRebuild` 仍会全量扫，包括运行中的任务）。
        if (!ARTIFACT_RECONCILE_STATUSES.has(String(task.status ?? '').toUpperCase())) continue
        const outcome = this.indexTaskArtifacts(taskId, String(task.origin_workspace ?? ''), updatedAt)
        report.indexedFiles += outcome.indexedFiles
        report.registeredOnly += outcome.registeredOnly
        report.excluded += outcome.excluded
        report.truncated ||= outcome.truncated
        report.failures.push(...outcome.failures)
        this.db
          .prepare(
            `INSERT INTO ${ARTIFACT_SCAN_TABLE} (task_id, task_updated_at, scanned_at) VALUES (?, ?, ?)
             ON CONFLICT(task_id) DO UPDATE SET task_updated_at = excluded.task_updated_at, scanned_at = excluded.scanned_at`,
          )
          .run(taskId, updatedAt, Date.now())
      }
    })
    return report
  }

  /**
   * 整表重建产物索引：丢弃三张派生表 → 重新扫描全部任务的引用文件。
   * 幂等：同一批文件重复重建得到同样的行与 `path + sha256`（契约 §5）。
   */
  rebuildArtifactFts(): ArtifactIndexReport {
    if (this.readOnly) throw new Error('只读打开的库不能重建索引')
    const report: ArtifactIndexReport = {
      indexedFiles: 0,
      registeredOnly: 0,
      removed: 0,
      excluded: 0,
      truncated: false,
      failures: [],
    }
    transaction(this.db, () => {
      this.db.exec(ARTIFACT_REBUILD_SQL)
      const tasks = this.db
        .prepare('SELECT id, origin_workspace, updated_at FROM tasks ORDER BY id')
        .all() as Array<Record<string, unknown>>
      for (const task of tasks) {
        const taskId = String(task.id)
        const updatedAt = Number(task.updated_at ?? 0)
        const outcome = this.indexTaskArtifacts(taskId, String(task.origin_workspace ?? ''), updatedAt)
        report.indexedFiles += outcome.indexedFiles
        report.registeredOnly += outcome.registeredOnly
        report.excluded += outcome.excluded
        report.truncated ||= outcome.truncated
        report.failures.push(...outcome.failures)
        this.db
          .prepare(`INSERT INTO ${ARTIFACT_SCAN_TABLE} (task_id, task_updated_at, scanned_at) VALUES (?, ?, ?)`)
          .run(taskId, updatedAt, Date.now())
      }
    })
    return report
  }

  /** 产物关键词检索（trigram；少于 3 个字符不会命中）。 */
  searchArtifacts(
    keyword: string,
    options: { limit?: number; taskId?: string; since?: number; until?: number } = {},
  ): ArtifactSearchHit[] {
    const terms = keyword.trim().split(/\s+/u).filter((term) => term.length > 0)
    if (terms.length === 0) return []
    const expression = terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ')
    const filters: string[] = [`${ARTIFACT_FILES_TABLE}.indexed = 1`]
    const args: Array<string | number> = [expression]
    if (options.taskId !== undefined) {
      filters.push('AND artifact_fts.task_id = ?')
      args.push(options.taskId)
    }
    if (options.since !== undefined) {
      filters.push('AND artifact_fts.time >= ?')
      args.push(options.since)
    }
    if (options.until !== undefined) {
      filters.push('AND artifact_fts.time <= ?')
      args.push(options.until)
    }
    args.push(options.limit ?? 20)
    const rows = this.db
      .prepare(
        `SELECT artifact_fts.task_id, artifact_fts.path, artifact_fts.time,
                snippet(${ARTIFACT_FTS_TABLE}, 0, '《', '》', '…', 24) AS snippet
           FROM ${ARTIFACT_FTS_TABLE}
           JOIN ${ARTIFACT_FILES_TABLE}
             ON ${ARTIFACT_FILES_TABLE}.task_id = ${ARTIFACT_FTS_TABLE}.task_id
            AND ${ARTIFACT_FILES_TABLE}.path = ${ARTIFACT_FTS_TABLE}.path
          WHERE ${ARTIFACT_FTS_TABLE} MATCH ? ${filters.join(' ')}
          ORDER BY rank, artifact_fts.time DESC
          LIMIT ?`,
      )
      .all(...args) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      taskId: String(row.task_id),
      path: String(row.path),
      time: Number(row.time),
      snippet: String(row.snippet ?? ''),
    }))
  }

  /** 当前产物索引行数（诊断 / 测试）。 */
  countArtifactRows(): { indexed: number; registered: number } {
    const indexed = this.db.prepare(`SELECT COUNT(*) AS n FROM ${ARTIFACT_FTS_TABLE}`).get() as { n: number }
    const registered = this.db.prepare(`SELECT COUNT(*) AS n FROM ${ARTIFACT_FILES_TABLE}`).get() as { n: number }
    return { indexed: Number(indexed.n), registered: Number(registered.n) }
  }

  /** 产物索引的登记行（测试 / 诊断 / 删除链核对）。 */
  listArtifactFiles(taskId?: string): ArtifactFileRecord[] {
    const rows = (taskId === undefined
      ? this.db.prepare(`SELECT * FROM ${ARTIFACT_FILES_TABLE} ORDER BY task_id, path`).all()
      : this.db.prepare(`SELECT * FROM ${ARTIFACT_FILES_TABLE} WHERE task_id = ? ORDER BY path`).all(taskId)) as Array<
      Record<string, unknown>
    >
    return rows.map((row) => ({
      taskId: String(row.task_id),
      path: String(row.path),
      sha256: String(row.sha256),
      bytes: Number(row.bytes),
      indexed: Number(row.indexed) === 1,
      reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
      updatedAt: Number(row.updated_at),
    }))
  }

  /**
   * 整库检索重建（契约 §5）：三索引一起从权威表 + 原文重建，返回可核对的行数与丢弃项。
   * 重建走同步事务；重建期间旧索引在**同一连接**上不可用，但其它连接（CLI / 读面）
   * 看到的是重建前的一致快照（WAL），因此 `searchQuery` 不会被阻塞。
   */
  rebuildSearchIndexes(onPhase?: (phase: 'sessions' | 'task-log' | 'artifacts', report: Partial<SearchRebuildReport>) => void): SearchRebuildReport {
    const startedAt = Date.now()
    const session = this.rebuildFts()
    onPhase?.('sessions', { indexedEvents: session.indexedEvents })
    onPhase?.('task-log', { indexedTaskLogRows: session.indexedTaskLogRows })
    const artifacts = this.rebuildArtifactFts()
    onPhase?.('artifacts', {
      indexedArtifactFiles: artifacts.indexedFiles,
      registeredArtifactFiles: artifacts.registeredOnly,
    })
    return {
      startedAt,
      finishedAt: Date.now(),
      durationMs: Math.max(0, Date.now() - startedAt),
      indexedEvents: session.indexedEvents,
      indexedTaskLogRows: session.indexedTaskLogRows,
      indexedArtifactFiles: artifacts.indexedFiles,
      registeredArtifactFiles: artifacts.registeredOnly,
      excludedArtifactFiles: artifacts.excluded,
      truncated: artifacts.truncated,
      dropped: [...artifacts.failures],
    }
  }

  /** 删除某任务的产物索引行（删除链用；与行删除同事务）。 */
  dropArtifactRowsForTask(taskId: string): number {
    const indexed = this.db.prepare(`DELETE FROM ${ARTIFACT_FTS_TABLE} WHERE task_id = ?`).run(taskId).changes
    const registered = this.db.prepare(`DELETE FROM ${ARTIFACT_FILES_TABLE} WHERE task_id = ?`).run(taskId).changes
    this.db.prepare(`DELETE FROM ${ARTIFACT_SCAN_TABLE} WHERE task_id = ?`).run(taskId)
    return Number(indexed) + Number(registered)
  }

  /**
   * 扫描一个任务的产物候选：任务 `origin_workspace` 优先，否则默认工作区根。
   * 边界与 `taskFiles` 一致：不跟符号链接、跳过依赖目录、敏感文件不登记内容。
   */
  private indexTaskArtifacts(
    taskId: string,
    originWorkspace: string,
    taskUpdatedAt: number,
  ): { indexedFiles: number; registeredOnly: number; excluded: number; truncated: boolean; failures: string[] } {
    const outcome = { indexedFiles: 0, registeredOnly: 0, excluded: 0, truncated: false, failures: [] as string[] }
    this.db.prepare(`DELETE FROM ${ARTIFACT_FTS_TABLE} WHERE task_id = ?`).run(taskId)
    this.db.prepare(`DELETE FROM ${ARTIFACT_FILES_TABLE} WHERE task_id = ?`).run(taskId)
    const root = originWorkspace.trim().length > 0
      ? resolve(originWorkspace)
      : this.artifactDefaultRoot === null ? null : resolve(this.artifactDefaultRoot)
    if (root === null || !existsSync(root)) return outcome
    const files = walkArtifactFiles(root)
    outcome.truncated ||= files.truncated
    const insertRegistry = this.db.prepare(
      `INSERT INTO ${ARTIFACT_FILES_TABLE} (task_id, path, sha256, bytes, indexed, reason, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id, path) DO UPDATE SET
         sha256 = excluded.sha256, bytes = excluded.bytes, indexed = excluded.indexed,
         reason = excluded.reason, updated_at = excluded.updated_at`,
    )
    const insertFts = this.db.prepare(
      `INSERT INTO ${ARTIFACT_FTS_TABLE} (text, task_id, path, time) VALUES (?, ?, ?, ?)`,
    )
    for (const file of files.files) {
      if (file.credential) {
        outcome.excluded += 1
        continue
      }
      let sha256 = ''
      let hashPartial = false
      try {
        const hashed = sha256FileSync(file.absolute)
        sha256 = hashed.sha256
        hashPartial = hashed.partial
      } catch (error) {
        outcome.failures.push(`${file.path}: 哈希失败（${error instanceof Error ? error.message : String(error)}）`)
        continue
      }
      if (file.indexable) {
        try {
          const text = readFileSync(file.absolute, 'utf8')
          insertFts.run(text, taskId, file.path, taskUpdatedAt)
          insertRegistry.run(taskId, file.path, sha256, file.bytes, 1, null, Date.now())
          outcome.indexedFiles += 1
        } catch (error) {
          outcome.failures.push(`${file.path}: 读取失败（${error instanceof Error ? error.message : String(error)}）`)
        }
        continue
      }
      const reason = hashPartial
        ? `${file.reason ?? 'not-text'}+partial-hash(>32MiB)`
        : file.reason ?? 'not-text'
      insertRegistry.run(taskId, file.path, sha256, file.bytes, 0, reason, Date.now())
      outcome.registeredOnly += 1
    }
    return outcome
  }

  /** 清掉权威表里已不存在的任务的产物索引行。 */
  private dropOrphanArtifactRows(): number {
    const indexed = this.db
      .prepare(`DELETE FROM ${ARTIFACT_FTS_TABLE} WHERE task_id NOT IN (SELECT id FROM tasks)`)
      .run().changes
    const registered = this.db
      .prepare(`DELETE FROM ${ARTIFACT_FILES_TABLE} WHERE task_id NOT IN (SELECT id FROM tasks)`)
      .run().changes
    this.db.prepare(`DELETE FROM ${ARTIFACT_SCAN_TABLE} WHERE task_id NOT IN (SELECT id FROM tasks)`).run()
    return Number(indexed) + Number(registered)
  }

  /**
   * 源表指纹（P2 修单）：**rowid 高水位** + 步骤 updated_at，不再 COUNT 全表。
   *
   * 为什么不是「行数 + 最大时间戳」：
   * - `COUNT(*)` 每次写批次都全表扫描（1k 任务 × 每批一次 = 写放大）；
   * - 任务的 `updated_at` 在每次状态转换时都变，但任务日志索引的是**不可变的**
   *   title / objective——用它当指纹会让每次状态转换都触发整表重建。
   * 步骤的 summary 会随转换更新，所以步骤表额外带 `MAX(updated_at)`（行数小，扫描廉价）；
   * 审计行 append-only，只需 rowid 高水位。
   */
  private taskLogFingerprint(): string {
    const scalar = (sql: string): number => {
      const row = this.db.prepare(sql).get() as { v?: number } | undefined
      return Number(row?.v ?? 0)
    }
    return [
      scalar('SELECT COALESCE(MAX(rowid), 0) AS v FROM tasks'),
      scalar('SELECT COALESCE(MAX(rowid), 0) AS v FROM task_steps'),
      scalar('SELECT COALESCE(MAX(updated_at), 0) AS v FROM task_steps'),
      // 只对**任务归属**的审计行取水位：MCP 等 session-scope 审计（task_id IS NULL）不进索引，
      // 不能因为它们的写入触发整表重建。
      scalar('SELECT COALESCE(MAX(rowid), 0) AS v FROM audit_records WHERE task_id IS NOT NULL'),
    ].join(':')
  }

  /**
   * 关键词检索（FTS5 MATCH）。
   * 多个词按 AND 组合；每个词整体加引号避免 FTS5 语法字符误伤。
   * 注意 trigram 分词器：**少于 3 个字符的词不会命中**（中文同理）。
   */
  search(keyword: string, options: { limit?: number; includeShadowed?: boolean } = {}): SearchHit[] {
    const terms = keyword
      .trim()
      .split(/\s+/u)
      .filter((term) => term.length > 0)
    if (terms.length === 0) return []
    const expression = terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' AND ')
    const limit = options.limit ?? 20
    const shadowClause = options.includeShadowed === false ? "AND surface = 'current'" : ''
    const rows = this.db
      .prepare(
        `SELECT session_id, seq, type, time, surface,
                snippet(${FTS_TABLE}, 0, '《', '》', '…', 16) AS snippet
           FROM ${FTS_TABLE}
          WHERE ${FTS_TABLE} MATCH ? ${shadowClause}
          ORDER BY rank, time DESC
          LIMIT ?`,
      )
      .all(expression, limit) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      seq: Number(row.seq),
      type: String(row.type),
      time: Number(row.time),
      surface: row.surface === 'shadowed' ? 'shadowed' : 'current',
      snippet: String(row.snippet ?? ''),
    }))
  }

  // ───────────────────────── 压缩回溯（原文 + 哈希 + 记录） ─────────────────────────

  private compactionScanState(sessionId: string): number {
    const row = this.db
      .prepare(`SELECT scanned_seq FROM ${COMPACTION_SCAN_TABLE} WHERE session_id = ?`)
      .get(sessionId) as { scanned_seq: number } | undefined
    return row === undefined ? 0 : Number(row.scanned_seq)
  }

  private setCompactionScanState(sessionId: string, scannedSeq: number): void {
    this.db
      .prepare(`INSERT INTO ${COMPACTION_SCAN_TABLE} (session_id, scanned_seq) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET scanned_seq = excluded.scanned_seq`)
      .run(sessionId, scannedSeq)
  }

  /**
   * 扫描新的 `compaction/summary` 事件（水位轮询，避免与 agent-loop 的写入顺序耦合）：
   * 每发生一次压缩就导出一份原文 JSON + 记一条回溯记录。
   */
  scanCompactions(): { compactions: number; exported: number; failures: string[] } {
    let compactions = 0
    let exported = 0
    const failures: string[] = []
    for (const row of this.listSessionRows()) {
      const from = this.compactionScanState(row.id)
      if (from >= row.nextSeq) continue
      const events = this.readEvents(row.id, from, row.nextSeq - from)
      for (const event of events) {
        // 同 shadowedSeqsOf：按稳定类型字符串识别压缩事件（不引 dsh-compaction 类型）。
        if ((event.type as string) !== 'compaction/summary') continue
        compactions += 1
        const outcome = this.recordCompaction(row.id, event)
        if (outcome.ok) exported += 1
        else failures.push(outcome.error)
      }
      this.setCompactionScanState(row.id, row.nextSeq)
    }
    return { compactions, exported, failures }
  }

  /** 导出一份压缩原文并落一条记录；导出失败也必须留下可见记录（不吞错）。 */
  private recordCompaction(sessionId: string, event: SessionEvent): { ok: true } | { ok: false; error: string } {
    const data = event.data as unknown as {
      compactionId?: unknown
      sourceCommandId?: unknown
      provider?: unknown
      model?: unknown
      shadowedRange?: { start?: unknown; end?: unknown }
      shadowedSeqs?: unknown
    }
    const shadowedSeqs = Array.isArray(data.shadowedSeqs) ? data.shadowedSeqs.map((seq) => Number(seq)) : []
    const shadowed = this.readEventsBySeq(sessionId, shadowedSeqs)
    const provider = typeof data.provider === 'string' ? data.provider : 'unknown'
    const model = typeof data.model === 'string' ? data.model : 'unknown'
    const triggerSource: CompactionRecord['triggerSource'] = data.sourceCommandId === undefined ? 'automatic' : 'manual'
    const compressorVersion = `${COMPRESSOR_PACKAGE}+${provider}/${model}`
    const start = Number(data.shadowedRange?.start ?? shadowedSeqs[0] ?? -1)
    const end = Number(data.shadowedRange?.end ?? shadowedSeqs[shadowedSeqs.length - 1] ?? -1)
    const inputHash = sha256Hex(JSON.stringify(shadowed))
    const id = `${sessionId}:${event.seq}`

    const record: CompactionRecord = {
      id,
      sessionId,
      occurredAt: event.time,
      triggerSource,
      compressorVersion,
      provider,
      model,
      artifactPath: null,
      artifactSha256: null,
      inputHash,
      shadowedSeqStart: start,
      shadowedSeqEnd: end,
      shadowedEventCount: shadowed.length,
      summarySeq: event.seq,
      status: 'export_failed',
      error: null,
    }

    try {
      const payload = {
        format: 'personal-agent/compaction-artifact@1',
        sessionId,
        compactionId: String(data.compactionId ?? ''),
        summarySeq: event.seq,
        shadowedRange: { start, end },
        shadowedSeqs,
        provider,
        model,
        compressorVersion,
        triggerSource,
        exportedAt: new Date().toISOString(),
        events: shadowed,
      }
      const text = `${JSON.stringify(payload, null, 2)}\n`
      const directory = join(this.artifactsDir, safeSegment(sessionId))
      mkdirSync(directory, { recursive: true })
      const stamp = new Date(event.time).toISOString().replace(/[:.]/gu, '-')
      const path = join(directory, `${stamp}-${start}-${end}.json`)
      writeFileSync(path, text, 'utf8')
      record.artifactPath = path
      record.artifactSha256 = sha256Hex(text)
      record.status = 'exported'
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error)
    }

    this.db
      .prepare(
        `INSERT INTO compaction_records (
           id, session_id, occurred_at, trigger_source, compressor_version, provider, model,
           artifact_path, artifact_sha256, input_hash, shadowed_seq_start, shadowed_seq_end,
           shadowed_event_count, summary_seq, status, error
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .run(
        record.id,
        record.sessionId,
        record.occurredAt,
        record.triggerSource,
        record.compressorVersion,
        record.provider,
        record.model,
        record.artifactPath,
        record.artifactSha256,
        record.inputHash,
        record.shadowedSeqStart,
        record.shadowedSeqEnd,
        record.shadowedEventCount,
        record.summarySeq,
        record.status,
        record.error,
      )

    return record.status === 'exported'
      ? { ok: true }
      : { ok: false, error: `${record.id}: ${record.error ?? 'unknown export failure'}` }
  }

  listCompactionRecords(sessionId?: string): CompactionRecord[] {
    const rows = (sessionId === undefined
      ? this.db.prepare('SELECT * FROM compaction_records ORDER BY occurred_at, id').all()
      : this.db
          .prepare('SELECT * FROM compaction_records WHERE session_id = ? ORDER BY occurred_at, id')
          .all(sessionId)) as Array<Record<string, unknown>>
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      occurredAt: Number(row.occurred_at),
      triggerSource: row.trigger_source === 'manual' ? 'manual' : 'automatic',
      compressorVersion: String(row.compressor_version),
      provider: String(row.provider),
      model: String(row.model),
      artifactPath: row.artifact_path === null ? null : String(row.artifact_path),
      artifactSha256: row.artifact_sha256 === null ? null : String(row.artifact_sha256),
      inputHash: String(row.input_hash),
      shadowedSeqStart: Number(row.shadowed_seq_start),
      shadowedSeqEnd: Number(row.shadowed_seq_end),
      shadowedEventCount: Number(row.shadowed_event_count),
      summarySeq: Number(row.summary_seq),
      status: row.status === 'exported' ? 'exported' : 'export_failed',
      error: row.error === null ? null : String(row.error),
    }))
  }

  // ───────────────────────── 对账总入口 ─────────────────────────

  /** 一次维护 = FTS 补索引 + 产物索引对账 + 压缩回溯扫描。可重复调用（幂等）。 */
  maintain(): MaintenanceReport {
    if (this.readOnly) throw new Error('只读打开的库不能做维护')
    const indexedEvents = this.reconcileFts()
    const indexedTaskLogRows = this.reconcileTaskLogFts()
    const indexedArtifactFiles = this.reconcileArtifactFts().indexedFiles
    const scanned = this.scanCompactions()
    return {
      indexedEvents,
      indexedTaskLogRows,
      indexedArtifactFiles,
      compactions: scanned.compactions,
      exported: scanned.exported,
      failures: scanned.failures,
    }
  }

  /**
   * 异步维护（P2 修单）：在三个阶段之间让出事件循环，避免一次 timer 回调长时间占住
   * Node 主线程（流式输出/心跳都在这条线程上）。**不是 worker**——个人规模下重建是
   * 毫秒级，逐段 yield 已经足够；worker 会引入跨线程库句柄与一致性窗口，收益不成比例。
   *
   * 语义与 {@link maintain} 相同（同样的三步、同样的报告）；测试/CLI 仍用同步版。
   */
  async maintainAsync(): Promise<MaintenanceReport> {
    if (this.readOnly) throw new Error('只读打开的库不能做维护')
    const indexedEvents = this.reconcileFts()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const indexedTaskLogRows = this.reconcileTaskLogFts()
    await new Promise<void>((resolve) => setImmediate(resolve))
    // 产物扫描可能读几十个文件：单独让出一次事件循环，避免流式输出被压住。
    const indexedArtifactFiles = this.reconcileArtifactFts().indexedFiles
    await new Promise<void>((resolve) => setImmediate(resolve))
    const scanned = this.scanCompactions()
    return {
      indexedEvents,
      indexedTaskLogRows,
      indexedArtifactFiles,
      compactions: scanned.compactions,
      exported: scanned.exported,
      failures: scanned.failures,
    }
  }

  // ───────────────────────── 领域表骨架（只读写，无行为） ─────────────────────────

  insertRow(table: DomainTable, values: Record<string, SqlValue>): void {
    assertDomainTable(table)
    const columns = Object.keys(values)
    if (columns.length === 0) throw new Error(`insertRow(${table}): 至少要有 1 列`)
    const placeholders = columns.map(() => '?').join(', ')
    this.db
      .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
      .run(...columns.map((column) => values[column] ?? null))
  }

  getRow(table: DomainTable, id: string): Record<string, unknown> | undefined {
    assertDomainTable(table)
    return this.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id) as Record<string, unknown> | undefined
  }

  listRows(table: DomainTable, limit = 100): Array<Record<string, unknown>> {
    assertDomainTable(table)
    return this.db.prepare(`SELECT * FROM ${table} LIMIT ?`).all(limit) as Array<Record<string, unknown>>
  }
}

export interface TaskInput {
  id: string
  title: string
  objective?: string
  status?: string
  artifact?: ArtifactRef
}

export function insertTask(store: EngineStore, input: TaskInput): Record<string, unknown> {
  const now = Date.now()
  store.insertRow('tasks', {
    id: input.id,
    title: input.title,
    objective: input.objective ?? null,
    status: input.status ?? 'pending',
    created_at: now,
    updated_at: now,
    artifact: input.artifact === undefined ? null : JSON.stringify(input.artifact),
  })
  const row = store.getRow('tasks', input.id)
  if (row === undefined) throw new Error(`task ${input.id} 写入后读不回来`)
  return row
}

export function insertTaskStep(
  store: EngineStore,
  input: { id: string; taskId: string; title: string; ordinal?: number; status?: string },
): void {
  const now = Date.now()
  store.insertRow('task_steps', {
    id: input.id,
    task_id: input.taskId,
    title: input.title,
    status: input.status ?? 'pending',
    ordinal: input.ordinal ?? 0,
    created_at: now,
    updated_at: now,
  })
}

export function upsertMemory(
  store: EngineStore,
  input: { id: string; entity: string; key: string; value: unknown; kind?: string },
): void {
  const now = Date.now()
  store.db
    .prepare(
      `INSERT INTO memories (id, entity, key, value, kind, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (entity, key) DO UPDATE SET value = excluded.value, kind = excluded.kind, updated_at = excluded.updated_at`,
    )
    .run(input.id, input.entity, input.key, JSON.stringify(input.value), input.kind ?? 'fact', now, now)
}

export function getMemory(store: EngineStore, entity: string, key: string): unknown {
  const row = store.db.prepare('SELECT value FROM memories WHERE entity = ? AND key = ?').get(entity, key) as
    | { value: string }
    | undefined
  return row === undefined ? undefined : asJson<unknown>(String(row.value))
}

function assertDomainTable(table: string): asserts table is DomainTable {
  if (!(DOMAIN_TABLES as readonly string[]).includes(table)) {
    throw new Error(`未知领域表 ${JSON.stringify(table)}；可用：${DOMAIN_TABLES.join(', ')}`)
  }
}

/** 压缩/遮蔽区间：summary 与 prune 事件都带 shadowedSeqs。 */
function shadowedSeqsOf(event: SessionEvent): number[] {
  // 按**事件类型字符串**识别，而不是依赖 `@deepseek-ai/dsh-compaction` 的类型合并：
  // 本包不直接依赖压缩实现（依赖清单锁定），只消费它写进日志的稳定字段名。
  const type = event.type as string
  if (type !== 'compaction/summary' && type !== 'compaction/prune') return []
  const data = (event as unknown as { data?: { shadowedSeqs?: unknown } }).data
  return Array.isArray(data?.shadowedSeqs) ? data.shadowedSeqs.map((seq) => Number(seq)) : []
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_')
}

/** 审计 argv 列是 JSON 文本数组；坏形状按空数组处理（只影响检索，不影响事实）。 */
function parseJsonTextArray(value: unknown): string[] {
  if (typeof value !== 'string' || value.length === 0) return []
  try {
    const decoded: unknown = JSON.parse(value)
    return Array.isArray(decoded) ? decoded.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}


/** 自动对账只处理这些状态（人工重建不受限）。 */
const ARTIFACT_RECONCILE_STATUSES: ReadonlySet<string> = new Set(['COMPLETED', 'CANCELLED', 'FAILED_HALT'])

/** 扫描上限与 `taskFiles` 的工作区扫描同口径：条目 500 / 深度 6。 */
const ARTIFACT_MAX_ENTRIES = 500
const ARTIFACT_MAX_DEPTH = 6
/** 二进制嗅探窗口。 */
const ARTIFACT_SNIFF_BYTES = 4096
/** 已知二进制扩展名（省掉嗅探读盘；未知扩展名仍按内容判定）。 */
const ARTIFACT_BINARY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.heic',
  '.pdf', '.zip', '.gz', '.tgz', '.bz2', '.xz', '.7z', '.rar', '.tar',
  '.mp3', '.mp4', '.mov', '.m4a', '.wav', '.webm', '.avi', '.mkv',
  '.db', '.sqlite', '.sqlite3', '.wal', '.shm', '.bin', '.exe', '.dylib', '.so', '.dll',
  '.woff', '.woff2', '.ttf', '.otf', '.eot', '.class', '.jar', '.wasm',
])
const ARTIFACT_SKIP_DIRS: ReadonlySet<string> = new Set([
  '.git', '.hg', '.svn', 'node_modules', '__pycache__', '.venv', 'venv',
  '.pnpm-store', '.cache', '.next', '.turbo', '.idea', '.vscode',
])

interface ArtifactCandidate {
  path: string
  absolute: string
  bytes: number
  credential: boolean
  indexable: boolean
  reason: string | null
}

/** 单文件哈希上限：超过只算前 32 MiB 并标记 `partial`（避免为登记一个视频读穿磁盘）。 */
const ARTIFACT_HASH_MAX_BYTES = 32 * 1024 * 1024

function sha256FileSync(path: string): { sha256: string; partial: boolean } {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let offset = 0
    for (;;) {
      const remaining = ARTIFACT_HASH_MAX_BYTES - offset
      if (remaining <= 0) return { sha256: hash.digest('hex'), partial: true }
      const read = readSync(fd, buffer, 0, Math.min(buffer.length, remaining), offset)
      if (read <= 0) break
      hash.update(buffer.subarray(0, read))
      offset += read
    }
    // 恰好读满上限且文件更大 → 仍是部分哈希。
    const partial = offset >= ARTIFACT_HASH_MAX_BYTES && statSync(path).size > offset
    return { sha256: hash.digest('hex'), partial }
  } finally {
    closeSync(fd)
  }
}

/** 内容嗅探：NUL 或大量替换字符 → 视为二进制。不整份读入内存。 */
function looksBinary(path: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const buffer = Buffer.allocUnsafe(ARTIFACT_SNIFF_BYTES)
    const read = readSync(fd, buffer, 0, ARTIFACT_SNIFF_BYTES, 0)
    if (read <= 0) return false
    const bytes = buffer.subarray(0, read)
    if (bytes.includes(0)) return true
    const text = bytes.toString('utf8')
    const replacement = (text.match(/\uFFFD/gu) ?? []).length
    return replacement > Math.max(2, Math.floor(text.length / 20))
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * 有界遍历任务工作区，产出「可索引 / 只登记 / 完全排除」三类候选。
 * 不跟符号链接；敏感路径（凭证 / .env / 私钥）完全不登记（连哈希都不留）。
 *
 * 内容级凭证嗅探（T05 F3）：路径规则看不见「普通文件名里写着 key」的情况，
 * 因此可索引的文本文件再用备份 / 导出同一条 `isCredentialContent` 嗅探一次；
 * 命中即**不进倒排**，但保留 path + sha256 + reason 登记行（用户看得见哪些文件被排除）。
 */
function walkArtifactFiles(root: string): { files: ArtifactCandidate[]; truncated: boolean } {
  const files: ArtifactCandidate[] = []
  let truncated = false
  const visit = (absoluteDir: string, relativeDir: string, depth: number): void => {
    if (files.length >= ARTIFACT_MAX_ENTRIES) {
      truncated = true
      return
    }
    let entries
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true })
    } catch {
      truncated = true
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (files.length >= ARTIFACT_MAX_ENTRIES) {
        truncated = true
        return
      }
      const relative = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (ARTIFACT_SKIP_DIRS.has(entry.name.toLowerCase())) continue
        if (depth + 1 > ARTIFACT_MAX_DEPTH) {
          truncated = true
          continue
        }
        visit(join(absoluteDir, entry.name), relative, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      const absolute = join(absoluteDir, entry.name)
      let bytes: number
      try {
        bytes = statSync(absolute).size
      } catch {
        continue
      }
      if (isCredentialPath(relative)) {
        files.push({ path: relative, absolute, bytes, credential: true, indexable: false, reason: 'credential-path' })
        continue
      }
      const extension = extname(entry.name).toLowerCase()
      if (bytes > ARTIFACT_INDEX_MAX_BYTES) {
        files.push({ path: relative, absolute, bytes, credential: false, indexable: false, reason: 'over-512kb' })
        continue
      }
      if (ARTIFACT_BINARY_EXTENSIONS.has(extension) || looksBinary(absolute)) {
        files.push({ path: relative, absolute, bytes, credential: false, indexable: false, reason: 'binary' })
        continue
      }
      // 内容级凭证（与备份 / 导出口径一致）：只登记 path + sha256 + reason，绝不进倒排。
      if (isCredentialContent(absolute)) {
        files.push({ path: relative, absolute, bytes, credential: false, indexable: false, reason: 'credential-content' })
        continue
      }
      files.push({ path: relative, absolute, bytes, credential: false, indexable: true, reason: null })
    }
  }
  visit(root, '', 0)
  return { files, truncated }
}
