
export interface RateLimitOptions {
  /** 滑动窗口长度（默认 5 分钟）。 */
  windowMs?: number
  /** 窗口内允许的失败次数（默认 5）。 */
  maxFailures?: number
  /** 达到上限后的锁定时长（默认 5 分钟）。 */
  lockMs?: number
  /** 内存条目上限（默认 10,000）。 */
  maxEntries?: number
  /** 时钟注入（测试用）。 */
  now?: () => number
}

export interface RateLimitDecision {
  locked: boolean
  /** 锁定剩余秒数（未锁定为 0）；用于 `Retry-After` 与中文倒计时。 */
  retryAfterSeconds: number
}

export interface FailureDecision extends RateLimitDecision {
  /** 本次失败之后还剩多少次机会（0 = 已锁定）。 */
  remainingAttempts: number
}

export interface ReservationDecision extends RateLimitDecision {
  /** 本次是否被允许进入真正的口令校验（true 时已经预占 1 次名额）。 */
  allowed: boolean
  /** 预占之后还剩多少次机会（0 = 本次就是最后一次）。 */
  remainingAttempts: number
}

export interface FailureLimiter {
  /**
   * **同步预占**一次尝试名额：已锁定 / 窗口内已达上限 → `allowed: false`。
   *
   * 必须在 `await` 验密之前调用：Node 单线程里这段同步读改写之间不会被其它请求插入，
   * 因此同一 IP 的并发突发请求数量被严格钉在 `maxFailures` 以内。
   */
  reserve(ip: string): ReservationDecision
  /**
   * 确认这次**已预占**的尝试失败：不再加计数，只读取当前状态并补锁。
   *
   * 与 `reserve` 成对使用，避免同一次失败被记两次。
   */
  confirmFailure(ip: string): FailureDecision
  /** 登录成功 / 显式放行时清空该 IP 的计数（连同已预占的名额）。 */
  reset(ip: string): void
  /** 当前跟踪的 IP 数（测试观察容量上限用）。 */
  size(): number
}

/**
 * 全局在途验密并发闸门。
 *
 * 固定口令（尤其是 scrypt 哈希模式）单次派生要占用可观测的 CPU 时间；若攻击者
 * 从多个来源同时提交，Node 的单线程事件循环会被大量并行派生拖慢，连静态页都响应不了。
 * 用一个小上限把「同时真正进入验密」的请求数钉住，超出直接快速回 503 + Retry-After，
 * 不排队、不占内存。
 */
export interface ConcurrencyGate {
  /** 尝试占用一个并发位；超限返回 false（调用方快速拒绝）。 */
  tryEnter(): boolean
  /** 释放并发位（必须放在 finally 里，异常也不能泄漏）。 */
  leave(): void
  /** 当前在途数量（测试观察用）。 */
  size(): number
}

export function createConcurrencyGate(limit: number): ConcurrencyGate {
  const capacity = Math.max(1, Math.floor(limit))
  let inFlight = 0
  return {
    tryEnter(): boolean {
      if (inFlight >= capacity) return false
      inFlight += 1
      return true
    },
    leave(): void {
      if (inFlight > 0) inFlight -= 1
    },
    size(): number {
      return inFlight
    },
  }
}

interface Entry {
  /** 窗口内失败时间戳（升序）。 */
  failures: number[]
  /** 锁定到期时间（毫秒）；0 = 未锁定。 */
  lockedUntil: number
}

const DEFAULT_WINDOW_MS = 5 * 60 * 1000
const DEFAULT_MAX_FAILURES = 5
const DEFAULT_LOCK_MS = 5 * 60 * 1000
const DEFAULT_MAX_ENTRIES = 10_000

export function createFailureLimiter(options: RateLimitOptions = {}): FailureLimiter {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS
  const maxFailures = Math.max(1, options.maxFailures ?? DEFAULT_MAX_FAILURES)
  const lockMs = options.lockMs ?? DEFAULT_LOCK_MS
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES)
  const now = options.now ?? Date.now
  /** Map 保持插入顺序：每次访问把条目移到末尾，超限从头部淘汰最旧。 */
  const entries = new Map<string, Entry>()

  const touch = (ip: string, entry: Entry): void => {
    entries.delete(ip)
    entries.set(ip, entry)
  }

  const prune = (entry: Entry, at: number): void => {
    while (entry.failures.length > 0 && at - (entry.failures[0] ?? 0) >= windowMs) entry.failures.shift()
  }

  const lockDecision = (entry: Entry, at: number): RateLimitDecision => ({
    locked: entry.lockedUntil > at,
    retryAfterSeconds: entry.lockedUntil > at ? Math.max(1, Math.ceil((entry.lockedUntil - at) / 1000)) : 0,
  })

  const ensureEntry = (ip: string): Entry => {
    const existing = entries.get(ip)
    if (existing !== undefined) {
      touch(ip, existing)
      return existing
    }
    if (entries.size >= maxEntries) {
      const oldest = entries.keys().next()
      if (!oldest.done) entries.delete(oldest.value)
    }
    const created: Entry = { failures: [], lockedUntil: 0 }
    entries.set(ip, created)
    return created
  }

  return {
    reserve(ip: string): ReservationDecision {
      const at = now()
      const entry = ensureEntry(ip)
      prune(entry, at)
      if (entry.lockedUntil > at) {
        return { allowed: false, ...lockDecision(entry, at), remainingAttempts: 0 }
      }
      if (entry.failures.length >= maxFailures) {
        // 窗口内失败已满（上一次预占刚好用尽）：补锁并拒绝，不进入验密。
        entry.lockedUntil = at + lockMs
        return { allowed: false, ...lockDecision(entry, at), remainingAttempts: 0 }
      }
      entry.failures.push(at)
      const count = entry.failures.length
      // 预占到上限就立即落锁：并发里排在后面的请求会立刻看到锁定，而不是再等一次失败。
      if (count >= maxFailures) entry.lockedUntil = at + lockMs
      touch(ip, entry)
      return {
        allowed: true,
        locked: false,
        retryAfterSeconds: 0,
        remainingAttempts: Math.max(0, maxFailures - count),
      }
    },

    confirmFailure(ip: string): FailureDecision {
      const at = now()
      const entry = entries.get(ip)
      if (entry === undefined) {
        // 不该发生（reserve 必先创建条目）；保守按「一次新失败」处理：名额不翻倍。
        return { locked: false, retryAfterSeconds: 0, remainingAttempts: maxFailures }
      }
      prune(entry, at)
      const count = entry.failures.length
      if (count >= maxFailures) entry.lockedUntil = at + lockMs
      touch(ip, entry)
      return { ...lockDecision(entry, at), remainingAttempts: Math.max(0, maxFailures - count) }
    },

    reset(ip: string): void {
      entries.delete(ip)
    },

    size(): number {
      return entries.size
    },
  }
}

/** 判断一个地址是否回环（`:ffff:` 映射形态一并归一）。 */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (typeof address !== 'string') return false
  let value = address.trim().toLowerCase()
  if (value.length === 0) return false
  const zoneAt = value.indexOf('%')
  if (zoneAt !== -1) value = value.slice(0, zoneAt)
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1)
  if (value === '::1' || value === 'localhost') return true
  if (value.startsWith('::ffff:')) value = value.slice('::ffff:'.length)
  return /^127(?:\.\d{1,3}){3}$/u.test(value)
}

/** 取单一请求头值（node:http 会给出 string / string[] / undefined）。 */
function headerValue(headers: Record<string, string | string[] | undefined>, name: string): string | undefined {
  const value = headers[name]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.find((item) => typeof item === 'string' && item.trim().length > 0)
  return undefined
}

/**
 * 规范化代理头里的地址文本：允许 `1.2.3.4`、`[::1]`、`1.2.3.4:5678`、`[::1]:5678`。
 * 明显非地址 / 过长 / 含非法字符 → undefined（调用方回落到 socket 地址）。
 */
export function normalizeForwardedAddress(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string') return undefined
  let value = raw.trim().replace(/^"|"$/gu, '').trim()
  if (value.length === 0 || value.length > 64) return undefined
  if (value.startsWith('[')) {
    const close = value.indexOf(']')
    if (close === -1) return undefined
    value = value.slice(1, close)
  } else if (value.split(':').length === 2 && value.includes('.')) {
    // IPv4:port
    value = value.slice(0, value.indexOf(':'))
  }
  if (!/^[0-9a-fA-F:.]+$/u.test(value)) return undefined
  return value.toLowerCase()
}

/**
 * 解析客户端 IP：只有直连来源是回环地址时才信任代理转发头。
 *
 * `X-Forwarded-For` 取**最右一跳**（由可信反代追加，最贴近真实客户端）；
 * 攻击者自己伪造的左侧条目不会被采信。缺失时退回 `X-Real-IP`。
 */
export function clientAddressOf(
  request: { socket?: { remoteAddress?: string }; headers: Record<string, string | string[] | undefined> },
  options: { trustProxyHeaders?: boolean } = {},
): string {
  const remote = typeof request.socket?.remoteAddress === 'string' ? request.socket.remoteAddress.trim().toLowerCase() : ''
  const fallback = remote.length > 0 ? remote.replace(/^::ffff:/u, '') : 'unknown'
  if (options.trustProxyHeaders === false || !isLoopbackAddress(remote)) return fallback
  const forwardedFor = headerValue(request.headers, 'x-forwarded-for')
  if (forwardedFor !== undefined) {
    const hops = forwardedFor.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
    const rightmost = normalizeForwardedAddress(hops[hops.length - 1])
    if (rightmost !== undefined) return rightmost
  }
  const realIp = normalizeForwardedAddress(headerValue(request.headers, 'x-real-ip'))
  if (realIp !== undefined) return realIp
  return fallback
}
