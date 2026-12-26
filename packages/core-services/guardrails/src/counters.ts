import type { GuardrailConfig } from './config.ts'


export const DEFAULT_RATE_WINDOW_MS = 60_000

/**
 * 60 秒滑动窗计数（**真实模型 API 请求**，不是本地命令次数）。
 *
 * 时钟来源二选一：构造注入 `now`（推荐，测试用 FakeClock），或 `tap(at)` 显式给时间戳；
 * 两者都没有就用 `Date.now`。**测试里绝不需要真实 sleep**。
 */
export class RateWindow {
  private readonly now: () => number
  private readonly windowMs: number
  private timestamps: number[] = []

  constructor(options: { now?: () => number; windowMs?: number } = {}) {
    this.now = options.now ?? Date.now
    this.windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS
    if (!Number.isFinite(this.windowMs) || this.windowMs <= 0) {
      throw new Error(`RateWindow 的 windowMs 必须是正数，收到 ${String(this.windowMs)}`)
    }
  }

  /** 记一次请求；`at` 缺省取注入时钟。 */
  tap(at?: number): number {
    const time = at ?? this.now()
    this.timestamps.push(time)
    this.prune(time)
    return this.count(time)
  }

  /** 当前窗口内的请求数（`at` 缺省取注入时钟）。 */
  count(at?: number): number {
    const time = at ?? this.now()
    this.prune(time)
    return this.timestamps.length
  }

  /**
   * 是否已达 T_rate 上限（`>=`）。
   *
   * 配置值就是「60 秒窗口内最多允许发出的真实模型请求数」：count 达到上限后，
   * 运行时准入必须拒绝下一条请求，绝不能再 tap 放行第 N+1 条。
   */
  exceeded(config: GuardrailConfig, at?: number): boolean {
    return this.wouldExceed(config, at)
  }

  /**
   * **只读**预判：此刻再发一条是否超线（不 tap、不消耗名额）。
   *
   * 派发临界段必须先 `wouldExceed` 再构造下游迭代器：下游在真正派发给适配器前同步
   * 抛错时，这个「未发生的请求」不该占用限流名额；只有迭代器构造成功后才会 tap。
   * 判定口径与 {@link exceeded} 完全一致（`>=`）。
   */
  wouldExceed(config: GuardrailConfig, at?: number): boolean {
    return this.count(at) >= config.thresholds.rate_per_minute
  }

  /** 清空（会话 / 任务边界重置用）。 */
  reset(): void {
    this.timestamps = []
  }

  private prune(at: number): void {
    const cutoff = at - this.windowMs
    // 窗口是 (cutoff, at]：恰好落在 cutoff 上的请求已滑出窗口。
    let drop = 0
    while (drop < this.timestamps.length && (this.timestamps[drop] as number) <= cutoff) drop += 1
    if (drop > 0) this.timestamps.splice(0, drop)
  }
}

export class ToolFailureStreak {
  private failures = 0
  /** 记录是哪一种工具 / 调用在连败（证据用）。 */
  private lastTool: string | null = null

  recordFailure(tool?: string): number {
    this.failures += 1
    if (tool !== undefined) this.lastTool = tool
    return this.failures
  }

  recordSuccess(): number {
    this.failures = 0
    this.lastTool = null
    return this.failures
  }

  streak(): number {
    return this.failures
  }

  tool(): string | null {
    return this.lastTool
  }

  /** 达到/超过阈值即触发（「连续失败 N 次」→ `>=`）。 */
  exceeded(config: GuardrailConfig): boolean {
    return this.failures >= config.thresholds.tool_failure_streak
  }
}
