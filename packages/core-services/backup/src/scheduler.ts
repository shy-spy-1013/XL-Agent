import type { BackupManager } from './manager.ts'
import type { MaybeSnapshotResult } from './types.ts'

/**
 * 备份调度器（任务卡 §2.2）：轻量轮询 + 水位 + 节流。
 *
 * 为什么是轮询而不是在每次写入处埋钩子：引擎的写入点分布在持久化服务、任务域、
 * 事件桥三处，埋钩子会侵入三个生产面且容易漏；水位（三张 DOM 表的 max rowid）
 * 是**写入的等价观测**，而 60s 轮询的成本是每轮三条 `SELECT max(rowid)`。
 *
 * 状态只在内存：`lastWatermark` / `lastSnapshotAt` 从最新快照的 manifest 恢复，
 * 所以重启不会因「基线丢失」而多打一份快照，也不会漏掉重启期间的写入。
 */
export interface BackupSchedulerOptions {
  manager: BackupManager
  /** 轮询间隔（默认 60s）。 */
  intervalMs?: number
  now?: () => number
  /** 注入缝：定时器（测试用假定时器，零真实等待）。 */
  setIntervalFn?: (handler: () => void, ms: number) => unknown
  clearIntervalFn?: (handle: unknown) => void
  /** 启动时立刻跑一次（默认 true；首次运行只建立基线，不打快照）。 */
  immediate?: boolean
  onError?: (error: unknown) => void
}

export const DEFAULT_POLL_INTERVAL_MS = 60 * 1000

export class BackupScheduler {
  readonly manager: BackupManager
  readonly intervalMs: number
  private readonly now: () => number
  private readonly setIntervalFn: (handler: () => void, ms: number) => unknown
  private readonly clearIntervalFn: (handle: unknown) => void
  private readonly immediate: boolean
  private readonly onError: (error: unknown) => void

  private timer: unknown
  private running = false
  private baselineWatermark: string | null
  private lastSnapshotAt: number
  private readonly startedAt: number
  private lastResult: MaybeSnapshotResult | undefined

  constructor(options: BackupSchedulerOptions) {
    this.manager = options.manager
    this.intervalMs = options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS
    this.now = options.now ?? Date.now
    this.setIntervalFn = options.setIntervalFn
      ?? ((handler, ms) => setInterval(handler, ms))
    this.clearIntervalFn = options.clearIntervalFn
      ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>))
    this.immediate = options.immediate ?? true
    this.onError = options.onError ?? ((error) => {
      process.stderr.write(`backup: 调度轮询异常：${error instanceof Error ? error.message : String(error)}\n`)
    })

    const newest = this.manager.latest()
    this.startedAt = this.now()
    this.baselineWatermark = newest?.watermark ?? null
    this.lastSnapshotAt = newest?.created_at ?? 0
  }

  get last(): MaybeSnapshotResult | undefined {
    return this.lastResult
  }

  get started(): boolean {
    return this.running
  }

  /** 一次判定（测试直接调它，不依赖真实时钟）。 */
  poll(): MaybeSnapshotResult {
    let result: MaybeSnapshotResult
    try {
      result = this.manager.maybeSnapshot({
        lastWatermark: this.baselineWatermark,
        lastSnapshotAt: this.lastSnapshotAt,
        baselineAt: this.startedAt,
      })
    } catch (error) {
      this.onError(error)
      result = { created: false, reason: 'failed', snapshot: null, watermark: null }
    }
    if (result.created && result.watermark !== null) {
      this.baselineWatermark = result.watermark
      this.lastSnapshotAt = result.snapshot?.manifest?.created_at ?? this.now()
    } else if (this.baselineWatermark === null && result.watermark !== null) {
      // 首次观测：只建立基线。没有写入就不该产生快照（V1 第一条）。
      this.baselineWatermark = result.watermark
    }
    this.lastResult = result
    return result
  }

  start(): void {
    if (this.running) return
    this.running = true
    const timer = this.setIntervalFn(() => {
      this.poll()
    }, this.intervalMs)
    // 常驻引擎里，备份定时器不该单独阻止进程退出。
    const handle = timer as { unref?: () => void }
    if (typeof handle.unref === 'function') handle.unref()
    this.timer = timer
    if (this.immediate) this.poll()
  }

  stop(): void {
    if (!this.running) return
    this.running = false
    if (this.timer !== undefined) {
      this.clearIntervalFn(this.timer)
      this.timer = undefined
    }
  }

  get watermark(): string | null {
    return this.baselineWatermark
  }
}

export function startBackupScheduler(options: BackupSchedulerOptions): BackupScheduler {
  const scheduler = new BackupScheduler(options)
  scheduler.start()
  return scheduler
}
