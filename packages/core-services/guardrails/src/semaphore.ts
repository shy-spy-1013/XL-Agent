
/** 默认并发上限（铁律 3）。 */
export const DEFAULT_MAX_CONCURRENT_REQUESTS = 3

export type ReleasePermit = () => void

export class Semaphore {
  private max: number
  private running = 0
  private readonly waiters: Array<(release: ReleasePermit) => void> = []

  constructor(limit: number = DEFAULT_MAX_CONCURRENT_REQUESTS) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error(`Semaphore 的 limit 必须是正整数，收到 ${String(limit)}`)
    }
    this.max = limit
  }

  get limit(): number {
    return this.max
  }

  setLimit(limit: number): { previous: number; limit: number } {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new Error(`Semaphore 的 limit 必须是正整数，收到 ${String(limit)}`)
    }
    const previous = this.max
    this.max = limit
    // 调高：把等待者按 FIFO 补进新增名额；调低不主动放行（release 时自然收敛）。
    while (this.waiters.length > 0 && this.running < this.max) {
      const next = this.waiters.shift()
      if (next === undefined) break
      this.running += 1
      next(this.makeRelease())
    }
    return { previous, limit: this.max }
  }

  /** 当前活跃数。 */
  active(): number {
    return this.running
  }

  /** 剩余名额（含「马上会被放行的等待者」不预留，简单直白；调低上限后的超额期按 0 计）。 */
  available(): number {
    return Math.max(0, this.max - this.running)
  }

  /** 等待中的数量（测试 / 观测用）。 */
  waiting(): number {
    return this.waiters.length
  }

  /**
   * 获取一个许可；名额满时排队等待（FIFO）。
   * 返回的 release 调用一次即归还名额，重复调用无副作用。
   */
  acquire(): Promise<ReleasePermit> {
    if (this.running < this.max) {
      this.running += 1
      return Promise.resolve(this.makeRelease())
    }
    return new Promise<ReleasePermit>((resolve) => {
      this.waiters.push(resolve)
    })
  }

  /** 句柄式便捷：拿到许可 → 执行 → 必还（抛错也还）。 */
  async run<T>(task: () => Promise<T> | T): Promise<T> {
    const release = await this.acquire()
    try {
      return await task()
    } finally {
      release()
    }
  }

  private makeRelease(): ReleasePermit {
    let released = false
    return () => {
      if (released) return
      released = true
      // 只有「释放后活跃数 < 当前上限」才把名额转交等待者；调低上限后
      if (this.waiters.length > 0 && this.running - 1 < this.max) {
        const next = this.waiters.shift()
        if (next !== undefined) {
          // 名额直接转交：running 不变（同一时刻仍只有 max 个活跃者）。
          next(this.makeRelease())
          return
        }
      }
      this.running -= 1
    }
  }
}
