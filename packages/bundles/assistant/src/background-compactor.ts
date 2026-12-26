import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  ASSISTANT_SILENT_COOLDOWN_MS,
  ASSISTANT_SILENT_IDLE_MS,
} from './compaction-policy.ts'


export interface AssistantCompactionScheduler {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export type SilentCompactOutcome =
  | { status: 'compacted'; summarySeq: number; shadowedCount: number }
  | { status: 'skipped'; reason: string }
  | { status: 'aborted'; reason: string }
  | { status: 'failed'; reason: string }

export interface AssistantBackgroundCompactorOptions {
  readonly idleMs?: number
  readonly failureCooldownMs?: number
  readonly shutdownGraceMs?: number
  readonly scheduler?: AssistantCompactionScheduler
  readonly now?: () => number
  readonly budgetCheck?: () => boolean
  readonly compactAgent: (input: {
    agent: Agent
    signal: AbortSignal
    isInterrupted: () => boolean
  }) => Promise<SilentCompactOutcome>
}

interface TrackedCompactionSession {
  readonly sessionId: string
  readonly getAgent: () => Agent | undefined
  timer: unknown
}

interface InflightCompaction {
  readonly controller: AbortController
  interrupted: boolean
  promise: Promise<SilentCompactOutcome>
}

const MAX_TRACKED_SESSIONS = 128

const DEFAULT_SCHEDULER: AssistantCompactionScheduler = {
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms)
    timer.unref?.()
    return timer
  },
  clearTimeout(handle) {
    if (handle !== null && handle !== undefined) {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    }
  },
}

export class AssistantBackgroundCompactor {
  private readonly idleMs: number
  private readonly failureCooldownMs: number
  private readonly shutdownGraceMs: number
  private readonly scheduler: AssistantCompactionScheduler
  private readonly now: () => number
  private budgetCheck: (() => boolean) | undefined
  private compactAgent: AssistantBackgroundCompactorOptions['compactAgent']
  private readonly tracked = new Map<string, TrackedCompactionSession>()
  private readonly inflight = new Map<string, InflightCompaction>()
  private readonly cooldownUntil = new Map<string, number>()
  private disposed = false

  constructor(options: AssistantBackgroundCompactorOptions) {
    this.idleMs = Math.max(1, Math.trunc(options.idleMs ?? ASSISTANT_SILENT_IDLE_MS))
    this.failureCooldownMs = Math.max(1, Math.trunc(options.failureCooldownMs ?? ASSISTANT_SILENT_COOLDOWN_MS))
    this.shutdownGraceMs = Math.max(0, Math.trunc(options.shutdownGraceMs ?? 1_500))
    this.scheduler = options.scheduler ?? DEFAULT_SCHEDULER
    this.now = options.now ?? (() => Date.now())
    this.budgetCheck = options.budgetCheck
    this.compactAgent = options.compactAgent
  }

  setBudgetCheck(budgetCheck: (() => boolean) | undefined): void {
    this.budgetCheck = budgetCheck
  }

  setCompactAgent(compactAgent: AssistantBackgroundCompactorOptions['compactAgent']): void {
    this.compactAgent = compactAgent
  }

  get trackedCount(): number {
    return this.tracked.size
  }

  isInCooldown(sessionId: string): boolean {
    const until = this.cooldownUntil.get(sessionId)
    return until !== undefined && this.now() < until
  }

  /** 用户开始活动 / 发新消息：立即取消闲置定时并让在途后台整理让位作废。 */
  notifyUserActivity(sessionId: string): void {
    const sid = sessionId.trim()
    if (sid.length === 0) return
    const entry = this.tracked.get(sid)
    if (entry !== undefined && entry.timer !== null) {
      this.scheduler.clearTimeout(entry.timer)
      entry.timer = null
    }
    const running = this.inflight.get(sid)
    if (running !== undefined) {
      running.interrupted = true
      running.controller.abort(new Error('user-activity'))
    }
  }

  /** 轮末登记活跃会话并重置「10 分钟闲置后台静默压缩」定时器。 */
  trackSession(sessionId: string, getAgent: () => Agent | undefined): void {
    if (this.disposed) return
    const sid = sessionId.trim()
    if (sid.length === 0) return
    const existing = this.tracked.get(sid)
    if (existing !== undefined) {
      if (existing.timer !== null) this.scheduler.clearTimeout(existing.timer)
      this.tracked.delete(sid)
    } else if (this.tracked.size >= MAX_TRACKED_SESSIONS) {
      const oldestKey = this.tracked.keys().next().value
      if (typeof oldestKey === 'string') {
        const oldest = this.tracked.get(oldestKey)
        if (oldest !== undefined && oldest.timer !== null) this.scheduler.clearTimeout(oldest.timer)
        this.tracked.delete(oldestKey)
        this.cooldownUntil.delete(oldestKey)
      }
    }
    const entry: TrackedCompactionSession = {
      sessionId: sid,
      getAgent,
      timer: null,
    }
    entry.timer = this.scheduler.setTimeout(() => {
      entry.timer = null
      void this.flushSession(sid).catch(() => undefined)
    }, this.idleMs)
    this.tracked.set(sid, entry)
  }

  async flushSession(sessionId: string): Promise<SilentCompactOutcome> {
    if (this.disposed) return { status: 'skipped', reason: 'disposed' }
    const sid = sessionId.trim()
    const entry = this.tracked.get(sid)
    if (entry === undefined) return { status: 'skipped', reason: 'untracked-session' }
    if (entry.timer !== null) {
      this.scheduler.clearTimeout(entry.timer)
      entry.timer = null
    }
    const existingInflight = this.inflight.get(sid)
    if (existingInflight !== undefined) {
      return { status: 'skipped', reason: 'locked' }
    }
    const until = this.cooldownUntil.get(sid)
    if (until !== undefined) {
      if (this.now() < until) {
        return { status: 'skipped', reason: 'cooldown' }
      }
      this.cooldownUntil.delete(sid)
    }
    if (this.budgetCheck !== undefined) {
      let allowed = false
      try {
        allowed = this.budgetCheck() === true
      } catch {
        allowed = false
      }
      if (!allowed) {
        return { status: 'skipped', reason: 'budget-exceeded' }
      }
    }
    const agent = entry.getAgent()
    if (agent === undefined) {
      if (this.tracked.get(sid) === entry && entry.timer === null) {
        this.tracked.delete(sid)
      }
      return { status: 'skipped', reason: 'agent-unavailable' }
    }

    const controller = new AbortController()
    const inflightEntry: InflightCompaction = {
      controller,
      interrupted: false,
      promise: Promise.resolve({ status: 'skipped', reason: 'init' }),
    }
    this.inflight.set(sid, inflightEntry)
    const task = (async (): Promise<SilentCompactOutcome> => {
      try {
        const result = await this.compactAgent({
          agent,
          signal: controller.signal,
          isInterrupted: () => inflightEntry.interrupted || controller.signal.aborted || this.disposed,
        })
        if (result.status === 'failed') {
          this.cooldownUntil.set(sid, this.now() + this.failureCooldownMs)
        } else if (result.status === 'compacted') {
          this.cooldownUntil.delete(sid)
          if (this.tracked.get(sid) === entry && entry.timer === null) {
            this.tracked.delete(sid)
          }
        } else if (
          result.status === 'skipped'
          && (result.reason === 'below-soft-threshold' || result.reason === 'no-compactable-range')
        ) {
          if (this.tracked.get(sid) === entry && entry.timer === null) {
            this.tracked.delete(sid)
          }
        }
        return result
      } catch (error) {
        if (inflightEntry.interrupted || controller.signal.aborted) {
          return { status: 'aborted', reason: 'interrupted' }
        }
        this.cooldownUntil.set(sid, this.now() + this.failureCooldownMs)
        return {
          status: 'failed',
          reason: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300),
        }
      } finally {
        if (this.inflight.get(sid) === inflightEntry) {
          this.inflight.delete(sid)
        }
      }
    })()

    inflightEntry.promise = task
    return task
  }

  /** 新建或切换到其他会话时，触发其他闲置助手会话的后台静默整理。 */
  async compactOtherSessions(activeSessionId?: string | null): Promise<SilentCompactOutcome[]> {
    if (this.disposed) return []
    const otherIds = [...this.tracked.keys()].filter((id) => id !== activeSessionId)
    if (otherIds.length === 0) return []
    const settled = await Promise.allSettled(otherIds.map((id) => this.flushSession(id)))
    return settled
      .filter((item): item is PromiseFulfilledResult<SilentCompactOutcome> => item.status === 'fulfilled')
      .map((item) => item.value)
  }

  async shutdown(): Promise<void> {
    this.disposed = true
    for (const entry of this.tracked.values()) {
      if (entry.timer !== null) {
        this.scheduler.clearTimeout(entry.timer)
        entry.timer = null
      }
    }
    this.tracked.clear()
    this.cooldownUntil.clear()
    for (const item of this.inflight.values()) {
      item.interrupted = true
      item.controller.abort(new Error('compactor-shutdown'))
    }
    const pending = Promise.allSettled([...this.inflight.values()].map((item) => item.promise))
    let timer: NodeJS.Timeout | undefined
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.shutdownGraceMs)
      timer.unref?.()
    })
    try {
      await Promise.race([pending, grace])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      this.inflight.clear()
    }
  }
}
