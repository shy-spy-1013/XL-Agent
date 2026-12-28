import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const hours = { '2h': 2, '4h': 4, '6h': 6, '12h': 12, daily: 24 }
const hour = 3600_000
const day = 24 * hour
export interface WatchPlan {
  target: string
  query: string
  stopCondition: string
  interval: keyof typeof hours
  days: number
  maxChecks: number
}
export interface Watch extends WatchPlan {
  id: string
  status: 'active' | 'paused' | 'resolved' | 'impossible' | 'expired' | 'cancelled'
  createdAt: number
  updatedAt: number
  expiresAt: number
  checkCount: number
  nextRunAt: number | null
  lastCheckedAt: number | null
  lastSummary: string | null
  consecutiveFailures: number
  lastError: string | null
  dndStart: string
  dndEnd: string
}
type Options = {
  dbPath: string
  now?: () => number
  check: (watch: Watch, signal: AbortSignal, cost: (cny: number) => void) => Promise<unknown>
  notify: (watch: Watch) => Promise<void>
}

export function watchPlan(args: Record<string, unknown>): WatchPlan {
  const field = (value: unknown, max: number) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('请写清追踪目标、公开查询词和停止条件')
    return value.trim()
  }
  const number = (value: unknown, max: number) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) throw new Error('追踪期限或次数超限')
    return value
  }
  const interval = args.interval ?? '4h'
  if (typeof interval !== 'string' || !Object.hasOwn(hours, interval)) throw new Error('不支持此间隔')
  return { target: field(args.target, 100), query: field(args.query, 180), stopCondition: field(args.stopCondition, 180),
    interval: interval as WatchPlan['interval'], days: number(args.days ?? 7, 14), maxChecks: number(args.maxChecks ?? 42, 100) }
}

export function afterQuietHours(time: number) {
  const midnight = Math.floor((time + 8 * hour) / day) * day - 8 * hour
  if (time < midnight + 7.5 * hour) return midnight + 7.5 * hour
  return time >= midnight + 23 * hour ? midnight + day + 7.5 * hour : time
}

export function parseWatchResult(raw: unknown) {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw
  if (!value || Object.keys(value).sort().join(',') !== 'outcome,summary'
    || !['unchanged', 'hit', 'impossible'].includes(value.outcome)
    || typeof value.summary !== 'string' || !value.summary.trim() || value.summary.length > 1000) throw new Error('检查结果无效')
  return { outcome: value.outcome as 'unchanged' | 'hit' | 'impossible', summary: value.summary.trim() as string }
}

const columns = `id,target,query,stop_condition AS stopCondition,interval,days,max_checks AS maxChecks,status,
 created_at AS createdAt,updated_at AS updatedAt,expires_at AS expiresAt,check_count AS checkCount,
 next_run_at AS nextRunAt,last_checked_at AS lastCheckedAt,last_summary AS lastSummary,last_error AS lastError,
 consecutive_failures AS consecutiveFailures,dnd_start AS dndStart,dnd_end AS dndEnd`

export class AssistantWatchesService {
  private readonly db: DatabaseSync
  private readonly options: Options
  private readonly now: () => number
  private timer?: ReturnType<typeof setInterval>
  private closed = false
  private readonly running = new Map<string, AbortController>()

  constructor(options: Options) {
    this.options = options
    this.now = options.now ?? Date.now
    const path = options.dbPath
    if (path !== ':memory:') {
      const dir = dirname(path)
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      const stat = lstatSync(dir)
      if (!stat.isDirectory() || (stat.mode & 0o1000) || dir === '.') throw new Error('请使用账号独立目录')
      chmodSync(dir, 0o700)
      for (const file of [path, path + '-wal', path + '-shm']) {
        const f = lstatSync(file, { throwIfNoEntry: false })
        if (f && (!f.isFile() || f.nlink !== 1)) throw new Error('追踪库文件异常')
        if (f) chmodSync(file, 0o600)
      }
      if (!lstatSync(path, { throwIfNoEntry: false })) closeSync(openSync(path, 'wx', 0o600))
    }
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS watches(
        id TEXT PRIMARY KEY, target TEXT NOT NULL, query TEXT NOT NULL, stop_condition TEXT NOT NULL,
        interval TEXT NOT NULL, days INTEGER NOT NULL, max_checks INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'active',
        dnd_start TEXT NOT NULL DEFAULT '23:00', dnd_end TEXT NOT NULL DEFAULT '07:30',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        check_count INTEGER NOT NULL DEFAULT 0, next_run_at INTEGER, last_checked_at INTEGER,
        last_summary TEXT, last_error TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0,
        run_id TEXT, lease_until INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS watch_checks(
        id TEXT PRIMARY KEY, watch_id TEXT NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
        checked_at INTEGER NOT NULL, outcome TEXT NOT NULL, summary TEXT NOT NULL, duration_ms INTEGER NOT NULL,
        estimated_cost REAL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS watch_history ON watch_checks(watch_id,checked_at DESC);
    `)
  }

  createWatch(input: Partial<WatchPlan>) {
    const p = watchPlan({ ...input })
    const now = this.now()
    const id = 'watch_' + randomUUID()
    this.db.prepare(`INSERT INTO watches(id,target,query,stop_condition,interval,days,max_checks,created_at,updated_at,expires_at,next_run_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, p.target, p.query, p.stopCondition, p.interval, p.days, p.maxChecks, now, now,
      now + p.days * day, afterQuietHours(now + hours[p.interval] * hour))
    return this.get(id)!
  }
  get(id: string) {
    return this.db.prepare('SELECT ' + columns + ' FROM watches WHERE id=?').get(id) as unknown as Watch | undefined
  }
  list() {
    return this.db.prepare('SELECT ' + columns + ' FROM watches ORDER BY updated_at DESC,id').all() as unknown as Watch[]
  }
  history(id: string) {
    return this.db.prepare(`SELECT checked_at AS checkedAt,outcome,summary,duration_ms AS durationMs,
      estimated_cost AS estimatedCost FROM watch_checks WHERE watch_id=? ORDER BY checked_at DESC,rowid DESC`).all(id)
  }
  private stopCheck(id: string) {
    const active = this.running.get(id)
    this.running.delete(id)
    active?.abort()
  }
  update(id: string, action: 'pause' | 'resume' | 'cancel' | 'delete') {
    if (action === 'delete') {
      const deleted = !!this.db.prepare('DELETE FROM watches WHERE id=?').run(id).changes
      this.stopCheck(id)
      return { deleted }
    }
    const now = this.now()
    const w = this.get(id)
    if (!w || !['active','paused'].includes(w.status) || !['pause','resume','cancel'].includes(action)
      || (action === 'pause' && w.status !== 'active') || (action === 'resume' && w.status !== 'paused')) throw new Error('追踪状态不允许此操作')
    const status = action === 'pause' ? 'paused' : action === 'resume' ? 'active' : 'cancelled'
    const next = action === 'resume' ? afterQuietHours(now) : null
    const changed = this.db.prepare(`UPDATE watches SET status=?,updated_at=?,next_run_at=?,run_id=NULL,lease_until=NULL
      WHERE id=? AND status=?`).run(status, now, next, id, w.status)
    if (!changed.changes) throw new Error('追踪状态已变化')
    this.stopCheck(id)
    if (action === 'resume' && (now >= w.expiresAt || w.checkCount >= w.maxChecks)) void this.checkNow(id)
    return this.get(id)!
  }

  private async announce(w: Watch) {
    try { await this.options.notify(w) } catch { /* 通知故障不能重启已停止的检查 */ }
  }
  async checkNow(id: string, manual = true) {
    const now = this.now()
    const expired = this.db.prepare(`UPDATE watches SET status='expired',updated_at=?,next_run_at=NULL,run_id=NULL,lease_until=NULL
      WHERE id=? AND status IN ('active','paused') AND (expires_at<=? OR (check_count>=max_checks AND (run_id IS NULL OR lease_until<=?)))
      RETURNING ` + columns).get(now, id, now, now) as unknown as Watch | undefined
    if (expired) {
      this.stopCheck(id)
      await this.announce(expired)
      return expired
    }
    const current = this.get(id)
    if (current?.status !== 'active' || this.running.has(id) || (!manual && current.nextRunAt! > now)) return current
    if (afterQuietHours(now) !== now) {
      this.db.prepare("UPDATE watches SET next_run_at=? WHERE id=? AND status='active' AND next_run_at<=?").run(afterQuietHours(now), id, now)
      return this.get(id)
    }
    // 跨进程原子占位，派发前扣次数。崩溃后只在租约结束且仍有额度时重试。
    const run = randomUUID()
    const w = this.db.prepare(`UPDATE watches SET run_id=?,lease_until=?,check_count=check_count+1
      WHERE id=? AND status='active' AND expires_at>? AND check_count<max_checks
      AND (run_id IS NULL OR lease_until<=?) AND (? OR next_run_at<=?) RETURNING ` + columns)
      .get(run, now + 120000, id, now, now, Number(manual), now) as unknown as Watch | undefined
    if (!w) return this.get(id)
    const controller = new AbortController()
    this.running.set(id, controller)
    let outcome: 'hit' | 'unchanged' | 'impossible' | 'error' = 'error'
    let estimatedCost: number | null = null
    let summary = '检查暂时失败'
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(Math.min(90000, w.expiresAt - now))])
    let onAbort: (() => void) | undefined
    try {
      const check = this.options.check(w, signal, cny => {
        if (!signal.aborted && Number.isFinite(cny) && cny >= 0) estimatedCost = cny
      })
      const stopped = new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason)
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      })
      const result = parseWatchResult(await Promise.race([stopped, check]))
      signal.throwIfAborted()
      outcome = result.outcome
      summary = result.summary
    } catch { /* 不存供应商响应或密钥 */ }
    finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
      if (this.running.get(id) === controller) this.running.delete(id)
    }
    if (this.closed || controller.signal.aborted) return
    const at = this.now()
    const status = at >= w.expiresAt ? 'expired' : outcome === 'hit' ? 'resolved' : outcome === 'impossible' ? 'impossible'
      : w.checkCount >= w.maxChecks ? 'expired' : 'active'
    const next = status === 'active' ? afterQuietHours(at + hours[w.interval] * hour) : null
    const failed = outcome === 'error'
    let updated: Watch | undefined
    this.db.exec('BEGIN IMMEDIATE')
    try {
      updated = this.db.prepare(`UPDATE watches SET status=?,updated_at=?,next_run_at=?,last_checked_at=?,
        last_summary=coalesce(?,last_summary),last_error=?,consecutive_failures=?,run_id=NULL,lease_until=NULL
        WHERE id=? AND run_id=? AND status='active' RETURNING ` + columns).get(status, at, next, at,
        failed ? null : summary, failed ? summary : null, failed ? w.consecutiveFailures + 1 : 0, id, run) as unknown as Watch | undefined
      if (updated) this.db.prepare('INSERT INTO watch_checks VALUES(?,?,?,?,?,?,?)').run(run, id, at, outcome, summary, Math.max(0, at - now), estimatedCost)
      this.db.exec('COMMIT')
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
    if (updated && status !== 'active') await this.announce(updated)
    return updated
  }
  async tick() {
    const due = this.db.prepare(`SELECT id FROM watches WHERE status IN ('active','paused')
      AND (expires_at<=? OR check_count>=max_checks OR next_run_at<=?) ORDER BY expires_at,id`).all(this.now(), this.now())
    await Promise.all(due.map(row => this.checkNow(String(row.id), false)))
  }
  start() {
    if (this.closed || this.timer) return
    const poll = () => { void this.tick().catch(() => {}) }
    this.timer = setInterval(poll, 60000)
    this.timer.unref()
    poll()
  }
  close() {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    for (const c of this.running.values()) c.abort()
    this.db.close()
  }
}
