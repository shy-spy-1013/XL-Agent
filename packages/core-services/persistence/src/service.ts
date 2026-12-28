import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionEvent, SessionHeader, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import {
  SessionAlreadyExistsError,
  SessionHandleClosedError,
  SessionPersistence,
  SessionPersistenceNotFoundError,
  SessionPersistenceRevision,
  SessionReadOnlyError,
  assertStoredId,
  assertVersion,
  materializeAppendBatch,
  materializeCreateHeader,
  validateStoredEvents,
  type SessionAccess,
  type SessionHandle,
  type SessionHandleReadResult,
  type SessionPersistenceSnapshot,
} from '@deepseek-ai/dsh-session-persistence'
import { dirname, join } from 'node:path'
import { defaultBackupDir } from '@personal/backup'
import { runPostMigrationDrill } from './data-admin.ts'
import {
  DEFAULT_ARTIFACTS_DIR,
  DEFAULT_DB_PATH,
  DEFAULT_WORKSPACE_ROOT,
  MAINTENANCE_DEBOUNCE_MS,
} from './constants.ts'
import {
  EngineStore,
  type CompactionRecord,
  type MaintenanceReport,
  type SearchHit,
  type SessionRow,
} from './engine-store.ts'

/**
 * `ctx.sessionPersistence` 的 SQLite 实现（D2）。
 *
 * 三个契约要点（dsh 抽象类的文档原话，别在这里改语义）：
 * 1. `append` 是 best-effort、`flush` 是持久屏障——本实现让 append 也同步事务落盘，
 *    于是 flush 退化成「等异步队列排干 + materialize-if-needed」（更强的保证，不更弱）；
 * 2. 每会话 seq 从 0 起稠密、committed 事件永不重写——靠 `(session_id, seq)` 主键 +
 *    `assertContiguous` 在写入前拒绝断号；
 * 3. `revision` 是后端自有的不透明变更令牌——本实现编码「会话行的单调递增计数器」。
 *
 * 另外，dsh 本版**没有**把已发布会话的实时事件接到 write handle（agent-loop 只在
 * create/resume 时 append 一次），所以本服务自带一座桥：订阅 `session/event`
 * 把实时事件按 seq 顺序补写进库（任务卡 §C 的退路方案）。
 */

export interface PersistenceConfig {
  /** 库文件路径；默认 `~/.agent_engine/engine.db`（测试必须传临时目录）。 */
  dbPath?: string
  /** 压缩原文导出目录；默认 `~/.agent_engine/compaction-artifacts`。 */
  artifactsDir?: string
  backupDir?: string
  preMigrationSnapshot?: boolean
  /** 备份集里的工作区产物目录；默认 `~/.agent_engine/workspace`。 */
  workspaceDir?: string
  postMigrationDrill?: boolean
}

export interface ResolvedPersistenceConfig {
  dbPath: string
  artifactsDir: string
  backupDir: string
  preMigrationSnapshot: boolean
  workspaceDir: string
  postMigrationDrill: boolean
}

export function resolvePersistenceConfig(config: PersistenceConfig = {}): ResolvedPersistenceConfig {
  const dbPath = config.dbPath ?? DEFAULT_DB_PATH
  return {
    dbPath,
    artifactsDir: config.artifactsDir ?? DEFAULT_ARTIFACTS_DIR,
    // 备份根跟着库文件走：生产是 ~/.agent_engine/backups，测试库在临时目录时
    // 备份也落在临时目录——测试永远不会往用户家目录写备份。
    backupDir: config.backupDir ?? defaultBackupDir(dbPath),
    preMigrationSnapshot: config.preMigrationSnapshot ?? true,
    // 工作区根跟着库文件走（与备份根同一纪律）：
    // - 生产默认库（~/.agent_engine/engine.db）→ 真实工作区根；
    // - 测试 / 临时库 → 库文件同目录下的 workspace（通常不存在 = 零扫描，绝不读用户家目录）。
    workspaceDir: config.workspaceDir
      ?? (dbPath === DEFAULT_DB_PATH ? DEFAULT_WORKSPACE_ROOT : join(dirname(dbPath), 'workspace')),
    postMigrationDrill: config.postMigrationDrill ?? true,
  }
}

/** 句柄的写所有权令牌：实例前缀相同 = 同一服务实例（进程内判断无需问库）。 */
function ownerToken(instanceToken: string): string {
  return `${instanceToken}/${randomUUID()}`
}

export class SqliteSessionPersistence extends SessionPersistence {
  readonly store: EngineStore
  readonly config: ResolvedPersistenceConfig
  /** 本服务实例的令牌：区分「自己占着」与「别的进程占着」。 */
  readonly instanceToken = `${process.pid}:${randomUUID()}`

  /** 有库中记录的会话：只有这些会话的实时事件值得补写。 */
  private readonly tracked = new Set<string>()
  /** 每会话一条串行队列：桥补写与句柄 append 共享它，保证 seq 顺序。 */
  private readonly queues = new Map<string, Promise<void>>()
  /**
   * 每会话尚未「结算」的写库失败（#15）。
   *
   * `queues` 里存的是吞错后的链（保证一次失败不永久卡死后续写入），但吞错不能让
   * `flush()` / `pending()` 报假成功。这里单独记账：
   * - 失败先标记 `observed=false`；
   * - flush / pending 读取时把它标成 `observed=true` 并真实 reject；
   * - 之后任一**成功写入**只清理已暴露过的旧错，未暴露的失败继续让屏障失败；
   * - 这样同一笔失败能被 flush 与 pending 都看见，又不会污染后续全新成功的写入。
   */
  private readonly queueFailures = new Map<string, Array<{ error: unknown; observed: boolean }>>()
  /** 在途写计数（未排干）：归档门禁的只读探针用，与调用方是否 await 无关。 */
  private readonly inFlight = new Map<string, number>()
  private readonly handles = new Set<SqliteSessionHandle>()
  private timer: NodeJS.Timeout | undefined
  private shuttingDown = false

  constructor(ctx: Context, config: PersistenceConfig = {}) {
    super(ctx)
    this.config = resolvePersistenceConfig(config)
    this.store = new EngineStore({
      dbPath: this.config.dbPath,
      artifactsDir: this.config.artifactsDir,
      artifactSource: { defaultRoot: this.config.workspaceDir },
      ...(this.config.preMigrationSnapshot
        ? { preMigration: { backupDir: this.config.backupDir, workspaceDir: this.config.workspaceDir } }
        : {}),
    })
    try {
      this.store.acquireEngineInstanceLock(this.instanceToken)
    } catch (error) {
      this.store.close()
      throw error
    }

    if (this.config.postMigrationDrill && this.store.migratedFrom !== null) {
      try {
        const outcome = runPostMigrationDrill({
          store: this.store,
          backupDir: this.config.backupDir,
          dbPath: this.config.dbPath,
        })
        if (outcome.outcome !== 'PASS') {
          process.stderr.write(
            `persistence: 迁移后恢复演练 ${outcome.outcome}${outcome.reason === null ? '' : `（${outcome.reason}）`}\n`,
          )
        }
      } catch (error) {
        process.stderr.write(
          `persistence: 迁移后恢复演练失败：${error instanceof Error ? error.message : String(error)}\n`,
        )
      }
    }

    // 实时事件桥 + 官方 flush 屏障（`session/flush` 是 session 层的并行 checkpoint 事件）。
    ctx.effect(() => {
      const offEvent = ctx.on('session/event', (session, event) => {
        this.capture(session.id, event)
      })
      const offFlush = ctx.on('session/flush', async (session) => {
        await this.pending(session.id)
      })
      return () => {
        offEvent()
        offFlush()
      }
    }, 'persistence.bridge()')

    ctx.effect(() => () => this.shutdown(), 'persistence.shutdown()')
  }

  // ───────────────────────── 抽象方法实现 ─────────────────────────

  async create(header: SessionHeader, options?: { inheritedEventCount?: SessionLogOffset }): Promise<SessionHandle> {
    this.assertRunning()
    const meta = materializeCreateHeader(header)
    assertVersion(meta)
    const inherited = options?.inheritedEventCount ?? 0
    if (meta.isSeeded && inherited <= 0) {
      throw new TypeError(`create("${meta.id}"): isSeeded 为 true 时必须给 inheritedEventCount（收到 ${inherited}）`)
    }
    if (!meta.isSeeded && inherited !== 0) {
      throw new TypeError(`create("${meta.id}"): 非 seeded 会话不得带 inheritedEventCount（收到 ${inherited}）`)
    }
    if (this.store.hasSession(meta.id)) throw new SessionAlreadyExistsError(meta.id)

    this.store.createSession(meta, inherited)
    const owner = ownerToken(this.instanceToken)
    this.store.claimOwnership(meta.id, owner)
    this.tracked.add(meta.id)
    const handle = new SqliteSessionHandle(this, meta.id, meta, inherited, 'write', owner)
    this.handles.add(handle)
    return handle
  }

  async open(id: SessionId, access: SessionAccess): Promise<SessionHandle> {
    this.assertRunning()
    const row = this.store.sessionRow(id)
    if (row === undefined) throw new SessionPersistenceNotFoundError(id)
    assertStoredId(id, row.header)
    assertVersion(row.header)

    let owner: string | undefined
    if (access === 'write') {
      owner = ownerToken(this.instanceToken)
      this.store.claimOwnership(id, owner)
      this.tracked.add(id)
    }
    const handle = new SqliteSessionHandle(this, id, row.header, row.inheritedEventCount, access, owner)
    this.handles.add(handle)
    return handle
  }

  async flush(): Promise<void> {
    const reasons: unknown[] = []
    const settled = await Promise.allSettled([...this.queues.values()])
    for (const result of settled) if (result.status === 'rejected') reasons.push(result.reason)
    // 写队列的失败被串行链吞掉以保障「后续写入不卡死」，但屏障必须真实暴露它们。
    reasons.push(...this.observeQueueFailures())
    for (const handle of [...this.handles]) {
      if (handle.access !== 'write') continue
      try {
        await handle.flush()
      } catch (error) {
        reasons.push(error)
      }
    }
    if (reasons.length > 0) throw new AggregateError(reasons, 'session persistence flush failed')
  }

  async stat(id: SessionId): Promise<SessionPersistenceSnapshot | undefined> {
    if (this.shuttingDown) return undefined
    const row = this.store.sessionRow(id)
    return row === undefined ? undefined : snapshotOf(row)
  }

  async list(): Promise<readonly SessionPersistenceSnapshot[]> {
    if (this.shuttingDown) return []
    return this.store.listSessionRows().map(snapshotOf)
  }

  // ───────────────────────── 附加面（CLI / 测试 / 入口用） ─────────────────────────

  /** 手动跑一次对账（FTS 补索引 + 压缩回溯扫描）；定时器平时自动做。 */
  maintainNow(): MaintenanceReport {
    return this.store.maintain()
  }

  /** 只读检索（与 CLI 共用同一套 SQL 与语义）。 */
  search(keyword: string, options?: { limit?: number; includeShadowed?: boolean }): SearchHit[] {
    return this.store.search(keyword, options)
  }

  listCompactionRecords(sessionId?: string): CompactionRecord[] {
    return this.store.listCompactionRecords(sessionId)
  }

  /** 领域表最小读写面（本包不做行为，只让测试与后续工作包有入口）。 */
  get domain(): EngineStore {
    return this.store
  }

  // ───────────────────────── 内部：队列与桥 ─────────────────────────

  /**
   * 把一次写入排进该会话的串行队列；前一个失败不阻塞后一个。
   *
   * 队列任务返回 `false` = **确定性跳过 / 未真实落库**（如实时桥 seq 断号、库中会话行消失）；
   * 只有真实提交的写入才允许清理已经暴露给屏障的旧失败——否则断号空操作会把
   * 先前的写失败洗成「假成功」，让 `pending()` / `flush()` 漏报两笔都未落库的事件。
   */
  private enqueue(sessionId: string, task: () => boolean | void): Promise<void> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve()
    this.inFlight.set(sessionId, (this.inFlight.get(sessionId) ?? 0) + 1)
    const next = previous.then(task, task)
    // 链上吞掉异常只为继续串行；失败另记一笔给 flush/pending，返回给调用方的 `next` 仍会 reject。
    const tracked = next.then(
      (committed) => {
        // 成功写入只清理已经暴露给屏障的旧错；未暴露的失败继续可见。
        if (committed !== false) this.clearObservedQueueFailures(sessionId)
      },
      (error: unknown) => {
        this.queueFailuresOf(sessionId).push({ error, observed: false })
      },
    )
    // 排干计数：归档门禁据此判断「是否还有在途写入」；与调用方是否 await 无关。
    void tracked.then(
      () => this.settleInFlight(sessionId),
      () => this.settleInFlight(sessionId),
    )
    this.queues.set(sessionId, tracked.then(() => undefined, () => undefined))
    this.scheduleMaintenance()
    return next.then(() => undefined)
  }

  /**
   * 4B：`append([])` 不是一次「成功写入」，绝不能清掉先前的未结算写错红牌。
   *
   * 空批直接短路（不排队、不触碰失败标记）；有内容才进入写队列。
   */
  appendThroughQueue(sessionId: string, batch: readonly SessionEvent[]): Promise<void> {
    if (batch.length === 0) return Promise.resolve()
    return this.enqueue(sessionId, () => {
      this.store.appendEvents(sessionId, batch)
      return true
    })
  }

  /**
   * 归档门禁用的只读探针：该会话是否仍有未排干的写入 / 未结算的写错红牌。
   * 不修改失败标记（与 `pending()` 的「暴露给屏障」语义分开）。
   */
  hasUnsettledWrites(sessionId: string): boolean {
    if ((this.inFlight.get(sessionId) ?? 0) > 0) return true
    const failures = this.queueFailures.get(sessionId)
    return failures !== undefined && failures.length > 0
  }

  private settleInFlight(sessionId: string): void {
    const current = this.inFlight.get(sessionId) ?? 0
    if (current <= 1) this.inFlight.delete(sessionId)
    else this.inFlight.set(sessionId, current - 1)
  }

  /** 等该会话队列排干（`session/flush` 与 handle.flush 的语义）。 */
  async pending(sessionId?: string): Promise<void> {
    if (sessionId === undefined) {
      await Promise.allSettled([...this.queues.values()])
      this.throwQueueFailures(this.observeQueueFailures(), 'session persistence pending failed')
      return
    }
    const queue = this.queues.get(sessionId)
    if (queue !== undefined) await queue
    this.throwQueueFailures(this.observeQueueFailures(sessionId), 'session persistence pending failed')
  }

  /** 只排干队列、不检查历史写失败（读面用：读失败应来自读本身，而不是旧写的记账）。 */
  async drainQueue(sessionId: string): Promise<void> {
    const queue = this.queues.get(sessionId)
    if (queue !== undefined) await queue
  }

  private queueFailuresOf(sessionId: string): Array<{ error: unknown; observed: boolean }> {
    let failures = this.queueFailures.get(sessionId)
    if (failures === undefined) {
      failures = []
      this.queueFailures.set(sessionId, failures)
    }
    return failures
  }

  /** 标记失败已暴露给屏障并返回它们（不删除：同一失败 flush 与 pending 都要能看见）。 */
  private observeQueueFailures(sessionId?: string): unknown[] {
    const ids = sessionId === undefined ? [...this.queueFailures.keys()] : [sessionId]
    const errors: unknown[] = []
    for (const id of ids) {
      const failures = this.queueFailures.get(id)
      if (failures === undefined) continue
      for (const failure of failures) {
        failure.observed = true
        errors.push(failure.error)
      }
    }
    return errors
  }

  /** 清理已经暴露过的失败；未暴露的失败保留，避免「后面碰巧写成功」把之前的失败洗掉。 */
  private clearObservedQueueFailures(sessionId: string): void {
    const failures = this.queueFailures.get(sessionId)
    if (failures === undefined) return
    const keep = failures.filter((failure) => !failure.observed)
    if (keep.length > 0) this.queueFailures.set(sessionId, keep)
    else this.queueFailures.delete(sessionId)
  }

  private throwQueueFailures(errors: readonly unknown[], message: string): void {
    if (errors.length === 0) return
    if (errors.length === 1) throw errors[0]
    throw new AggregateError(errors, message)
  }

  /** 释放一个句柄：写句柄要交还所有权。幂等（句柄自己保证只调一次）。 */
  async release(handle: SqliteSessionHandle): Promise<void> {
    this.handles.delete(handle)
    if (handle.access !== 'write') return
    try {
      /**
       * 4B：这里只**排干队列**，不调用 `pending()`。
       *
       * `pending()` 会把尚未向调用方报告过的写库失败标成「已报告」，随后任一成功写入
       * 就能把它们洗掉——`close()` 不是写库失败的报告出口，不能替调用方消费红牌。
       * 未报告的失败保留在 `queueFailures` 里，后续 `pending()` / `flush()` 仍会如实暴露。
       */
      await this.drainQueue(handle.id)
    } finally {
      // 无条件归还写锁：即使 pending() reject / 库已关，也要尝试清掉所有权行。
      try {
        this.store.releaseOwnership(handle.id, handle.ownerToken ?? '')
      } catch {
        // 库已关时不再写；所有权行随进程消失，不需要额外补偿。
      }
      if (![...this.handles].some((other) => other.id === handle.id)) this.tracked.delete(handle.id)
    }
  }

  /**
   * 实时事件桥：只补写「本来就有库记录的会话」，且只在 seq 正好接上时写。
   * 断号不猜、不重排——记一条告警，让问题可见（缺号本身是上游 bug）。
   */
  private capture(sessionId: string, event: SessionEvent): void {
    if (this.shuttingDown || !this.tracked.has(sessionId)) return
    void this.enqueue(sessionId, () => {
      const row = this.store.sessionRow(sessionId)
      // 库中会话行消失 / 已写过：没有真实新提交，不能算「成功恢复」。
      if (row === undefined) return false
      if (event.seq < row.nextSeq) return false
      if (event.seq > row.nextSeq) {
        this.ctx.logger.warn(
          `persistence: 会话 ${sessionId} 的实时事件 seq 断号（库内 next=${row.nextSeq}，来的是 ${event.seq}）；该事件未落库`,
        )
        return false
      }
      this.store.appendEvents(sessionId, [event])
      return true
    }).catch((error: unknown) => {
      this.ctx.logger.warn(
        `persistence: 会话 ${sessionId} 事件落库失败：${error instanceof Error ? error.message : String(error)}`,
      )
    })
  }

  private scheduleMaintenance(): void {
    if (this.timer !== undefined || this.shuttingDown) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      // P2：异步维护（阶段间让出事件循环）；失败只 warn，不影响写链。
      void this.store.maintainAsync().catch((error: unknown) => {
        this.ctx.logger.warn(`persistence: 维护（FTS 对账 / 压缩回溯）失败：${error instanceof Error ? error.message : String(error)}`)
      })
    }, MAINTENANCE_DEBOUNCE_MS)
    this.timer.unref()
  }

  private assertRunning(): void {
    if (this.shuttingDown) throw new Error('persistence: 服务正在退出，不再接受新的会话句柄')
  }

  /** 卸载顺序：排干队列 → 最后一轮维护 → 关句柄 → 关库。 */
  private async shutdown(): Promise<void> {
    if (this.shuttingDown) return
    this.shuttingDown = true
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    await Promise.allSettled([...this.queues.values()])
    try {
      this.store.maintain()
    } catch (error) {
      this.ctx.logger.warn(`persistence: 退出前维护失败：${error instanceof Error ? error.message : String(error)}`)
    }
    for (const handle of [...this.handles]) await handle.closeQuietly()
    try {
      this.store.releaseEngineInstanceLock(this.instanceToken)
      this.store.close()
    } catch {
      // 已关或库句柄被外部收走：退出路径不再制造二次失败。
    }
  }
}

const snapshotOf = (row: SessionRow): SessionPersistenceSnapshot => ({
  header: row.header,
  formatStatus: 'current',
  revision: SessionPersistenceRevision(String(row.revision)),
  eventCount: row.nextSeq,
})

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw signal.reason instanceof Error ? signal.reason : new Error('操作已取消')
}

/** 单个会话句柄：read / write 共用一份实现，写能力由 access 决定。 */
export class SqliteSessionHandle implements SessionHandle {
  readonly id: SessionId
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly access: SessionAccess
  readonly ownerToken: string | undefined

  private readonly service: SqliteSessionPersistence
  private closed = false

  constructor(
    service: SqliteSessionPersistence,
    id: SessionId,
    header: SessionHeader,
    inheritedEventCount: number,
    access: SessionAccess,
    owner: string | undefined,
  ) {
    this.service = service
    this.id = id
    this.header = header
    this.inheritedEventCount = inheritedEventCount as SessionLogOffset
    this.access = access
    this.ownerToken = owner
  }

  async read(offset = 0, length?: number, options?: { signal?: AbortSignal }): Promise<SessionHandleReadResult> {
    this.assertOpen('read')
    throwIfAborted(options?.signal)
    // 写队列排干后再读：append 已解析就一定能读到（freshness 契约的更强版本）。
    // 读面不因历史上已被 append 调用方看见的写失败而报错；屏障语义仍由 flush/pending 负责。
    await this.service.drainQueue(this.id)
    // 等待前序写入时读取可能已被取消，查库前再确认一次。
    throwIfAborted(options?.signal)
    const events = this.service.store.readEvents(this.id, offset, length)
    return { eventState: 'detached', events: validateStoredEvents(this.header, events) }
  }

  async append(events: readonly SessionEvent[], options?: { signal?: AbortSignal }): Promise<void> {
    this.assertOpen('append')
    if (this.access === 'read') throw new SessionReadOnlyError(this.id, 'append')
    throwIfAborted(options?.signal)
    const batch = materializeAppendBatch(events)
    await this.service.appendThroughQueue(this.id, batch)
  }

  async flush(options?: { signal?: AbortSignal }): Promise<void> {
    this.assertOpen('flush')
    if (this.access === 'read') throw new SessionReadOnlyError(this.id, 'flush')
    throwIfAborted(options?.signal)
    await this.service.pending(this.id)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.service.release(this)
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close()
  }

  /** shutdown 路径用：吞掉「库已关」这类收尾噪声。 */
  async closeQuietly(): Promise<void> {
    try {
      await this.close()
    } catch {
      this.closed = true
    }
  }

  private assertOpen(operation: string): void {
    if (this.closed) throw new SessionHandleClosedError(this.id, operation)
  }
}
