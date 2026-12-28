import {
  compareAndUpdateAssistantSchedule,
  compareAndUpdateAssistantScheduleFire,
  findAssistantScheduleFire,
  isLatestAssistantScheduleFire,
  listPendingDispatchFires,
  listEnqueuedFires,
  getAssistantSchedule,
  getAssistantScheduleFire,
  insertAssistantSchedule,
  insertAssistantScheduleFire,
  listAssistantSchedules,
  listDueAssistantSchedules,
  listDueSnoozedFires,
  listUnreadAssistantScheduleFires,
  markAssistantScheduleFiresRead,
  updateAssistantSchedule,
  updateAssistantScheduleFire,
  withAssistantScheduleTransaction,
  type AssistantScheduleFireRow,
  type AssistantScheduleRow,
  type EngineStore,
} from '@personal/persistence'
import {
  computeScheduleConfirmDigest,
  type ScheduleExpectation,
  beijingParts,
  describeAssistantRule,
  formatBeijingDateTime,
  nextAssistantOccurrence,
  normalizeAssistantRule,
  parseBeijingDateTime,
  validateAssistantRule,
  type AssistantFireStatus,
  type AssistantMissedPolicy,
  type AssistantScheduleCreateInput,
  type AssistantScheduleInboxItem,
  type AssistantScheduleKind,
  type AssistantScheduleNoticeKind,
  type AssistantScheduleRule,
  type AssistantScheduleStatus,
  type AssistantScheduleUpdatePatch,
  type DispatchScheduleView as AssistantScheduleView,
  type AssistantRepeatKind,
} from './contract.ts'

export class AssistantScheduleError extends Error {
  readonly code: 'invalid' | 'not_found' | 'unavailable' | 'conflict'

  constructor(message: string, code: 'invalid' | 'not_found' | 'unavailable' | 'conflict' = 'invalid') {
    super(message)
    this.name = 'AssistantScheduleError'
    this.code = code
  }
}

type Delivery = void | { status: 'skipped'; detail: string } | { status: 'enqueued'; taskId: string } | { status: 'completed'; detail?: string }
type DispatchInspection = { state: 'missing' | 'unknown' } |
  { state: 'enqueued' | 'running' | 'completed' | 'failed' | 'skipped'; taskId: string; detail?: string }
type DispatchOutcome = { status: 'completed' | 'failed' | 'reconcile_required'; detail?: string }

export interface AssistantScheduleServiceOptions {
  store: EngineStore
  now?: () => number
  /** 延误多久算「错过」（毫秒）；默认 5 分钟。 */
  graceMs?: number
  /** 周期 tick 间隔（毫秒）；默认 15 秒。 */
  tickIntervalMs?: number
  /** 步骤 2：开启单流统一回流模式时，主对话不再被当成隔离结果只读区屏蔽新建/修改定时任务。 */
  unifiedMainSession?: boolean
  /** 为 AI 任务新建或解析结果对话，返回 sessionId。 */
  createResultSession?: (input: { title: string; scheduleId: string }) => Promise<string>
  /** 往结果对话或后台任务通道投递一条 AI 任务（幂等键 = inputId）。 */
  deliverAiTask?: (input: {
    sessionId: string
    inputId: string
    text: string
    scheduleId?: string
    title?: string
    instruction?: string
  }) => Delivery | Promise<Delivery>
  inspectDispatch?: (inputId: string) => DispatchInspection | Promise<DispatchInspection>
  /** 到点后通知宿主（23b 推送通道在此接入）。 */
  onFired?: (event: { schedule: AssistantScheduleView; fire: AssistantScheduleFireRow }) => void
  onRemoved?: (scheduleId: string) => void
  onError?: (error: unknown) => void
}

export interface AssistantScheduleTickReport {
  at: number
  fired: string[]
  skipped: string[]
  failed: Array<{ scheduleId: string; reason: string }>
}

export interface AssistantScheduleToolResult {
  text: string
  notice?: { kind: AssistantScheduleNoticeKind; schedule: AssistantScheduleView }
}

const MAX_TITLE = 60
const MAX_BODY = 2000
const DEFAULT_GRACE_MS = 5 * 60 * 1000
const DEFAULT_TICK_MS = 15 * 1000
const MAX_SNOOZE_MINUTES = 24 * 60

const KINDS: readonly AssistantScheduleKind[] = ['reminder', 'ai_task']
const POLICIES: readonly AssistantMissedPolicy[] = ['catch_up', 'skip']

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function cleanBody(value: unknown): string {
  return typeof value === 'string' ? value.trim().slice(0, MAX_BODY) : ''
}

export class AssistantScheduleService {
  private readonly store: EngineStore
  private readonly nowFn: () => number
  private readonly graceMs: number
  private readonly tickIntervalMs: number
  private timer: ReturnType<typeof setInterval> | undefined
  // 手动扫描时没有定时器，stop 仍要使本轮及其等待中的回调失效。
  private generation = 0
  private notifiedSnoozes = new Map<string, { scheduleId: string; count: number }>()
  private ticking: Promise<AssistantScheduleTickReport> | undefined

  private readonly options: AssistantScheduleServiceOptions

  constructor(options: AssistantScheduleServiceOptions) {
    this.options = options
    this.store = options.store
    this.nowFn = options.now ?? Date.now
    this.graceMs = options.graceMs ?? DEFAULT_GRACE_MS
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_MS
  }

  now(): number {
    return this.nowFn()
  }

  // ───────────────────────── 生命周期 ─────────────────────────

  start(): void {
    if (this.timer !== undefined) return
    const timer = setInterval(() => {
      if (this.timer === timer) void this.tick().catch(error => this.reportError(error))
    }, this.tickIntervalMs)
    this.timer = timer
    timer.unref?.()
    void this.recoverPendingDispatches()
      .then(() => this.timer === timer ? this.tick() : undefined)
      .catch(error => this.reportError(error))
  }

  stop(): void {
    this.generation++
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    this.ticking = undefined
    // 只退回尚未交给下游的记录。调用已发出时保留原来的对账路径，不能盲目重发。
    for (const [id, flight] of this.dispatching) {
      if (flight.submitted) continue
      this.dispatching.delete(id)
      try {
        this.transition(flight.claimed, 'pending_dispatch', flight.claimed.detail ?? undefined)
      } catch (error) { this.reportError(error) }
    }
  }

  private reportError(error: unknown): void {
    try {
      void Promise.resolve(this.options.onError?.(error)).catch(() => {})
    } catch { /* 诊断失败不能中断下一项派发 */ }
  }

  // ───────────────────────── 视图 ─────────────────────────

  private view(row: AssistantScheduleRow): AssistantScheduleView {
    const rule = JSON.parse(row.ruleJson) as AssistantScheduleRule
    return {
      id: row.id,
      kind: row.kind as AssistantScheduleKind,
      status: row.status as AssistantScheduleStatus,
      title: row.title,
      body: row.body,
      rule,
      ruleText: describeAssistantRule(rule, this.now()),
      nextAt: row.nextAt,
      push: row.push,
      missedPolicy: row.missedPolicy as AssistantMissedPolicy,
      sourceSessionId: row.sourceSessionId,
      resultSessionId: row.resultSessionId,
      lastFireAt: row.lastFireAt,
      lastResult: row.lastResult as AssistantFireStatus | null,
      lastError: row.lastError,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      version: row.version,
      confirmDigest: computeScheduleConfirmDigest(row),
    }
  }

  private require(id: unknown): AssistantScheduleRow {
    const row = typeof id === 'string' && id.length > 0 ? getAssistantSchedule(this.store, id) : undefined
    if (row === undefined || row.status === 'deleted') throw new AssistantScheduleError('找不到这条定时任务（可能已删除）', 'not_found')
    return row
  }

  list(): AssistantScheduleView[] {
    return listAssistantSchedules(this.store).map((row) => this.view(row))
  }

  get(id: string): AssistantScheduleView {
    return this.view(this.require(id))
  }

  // ───────────────────────── 新建 / 修改 ─────────────────────────

  private checkRule(rule: unknown, now: number): AssistantScheduleRule {
    const error = validateAssistantRule(rule)
    if (error !== null) throw new AssistantScheduleError(error)
    const normalized = normalizeAssistantRule(rule as AssistantScheduleRule)
    if (nextAssistantOccurrence(normalized, now) === null) {
      throw new AssistantScheduleError(normalized.repeat === 'once' ? '这个时间已经过去了，换一个以后的时间吧' : '算不出下一次时间')
    }
    return normalized
  }

  /**
   * 新建。`pendingConfirm` 只用于晓灵代建的 AI 任务（等用户在卡片上确认）；
   * 页面直接新建的 AI 任务立即启用并建结果对话。
   */
  async create(input: AssistantScheduleCreateInput, options: { pendingConfirm?: boolean } = {}): Promise<AssistantScheduleView> {
    const now = this.now()
    if (!KINDS.includes(input.kind)) throw new AssistantScheduleError('类型只能是 提醒 / AI 任务')
    const title = cleanText(input.title, MAX_TITLE)
    const body = cleanBody(input.body)
    if (title.length === 0) throw new AssistantScheduleError('名称不能为空')
    if (input.kind === 'ai_task' && body.length === 0) throw new AssistantScheduleError('AI 任务要写清楚让晓灵做什么')
    const rule = this.checkRule(input.rule, now)
    const missedPolicy = input.missedPolicy ?? 'catch_up'
    if (!POLICIES.includes(missedPolicy)) throw new AssistantScheduleError('错过策略只能是 补发 / 跳过')
    const pending = options.pendingConfirm === true && input.kind === 'ai_task'
    const row = insertAssistantSchedule(this.store, {
      kind: input.kind,
      status: pending ? 'pending_confirm' : 'active',
      title,
      body: body.length > 0 ? body : title,
      ruleJson: JSON.stringify(rule),
      sourceSessionId: input.sourceSessionId ?? null,
      resultSessionId: null,
      push: input.push ?? true,
      missedPolicy,
      nextAt: pending ? null : nextAssistantOccurrence(rule, now),
      now,
    })
    if (input.kind === 'ai_task' && !pending) {
      try {
        await this.ensureResultSession(row.id)
      } catch (error) {
        updateAssistantSchedule(this.store, row.id, { status: 'deleted', nextAt: null }, this.now())
        throw error
      }
    }
    return this.get(row.id)
  }

  /** 同一任务的「建结果对话」只允许一个在途（快速连点确认不会建出两个对话）。 */
  private readonly resultSessionInFlight = new Map<string, Promise<string>>()

  private async ensureResultSession(id: string): Promise<string> {
    const sessionId = await this.prepareResultSession(id)
    return withAssistantScheduleTransaction(this.store, () => {
      const row = this.require(id)
      if (row.resultSessionId !== null) return row.resultSessionId
      updateAssistantSchedule(this.store, id, { resultSessionId: sessionId }, this.now())
      return sessionId
    })
  }

  private prepareResultSession(id: string): Promise<string> {
    const inFlight = this.resultSessionInFlight.get(id)
    if (inFlight !== undefined) return inFlight
    const job = this.createResultSessionOnce(id).finally(() => this.resultSessionInFlight.delete(id))
    this.resultSessionInFlight.set(id, job)
    return job
  }

  private async createResultSessionOnce(id: string): Promise<string> {
    const row = this.require(id)
    if (row.resultSessionId !== null) return row.resultSessionId
    if (this.options.createResultSession === undefined) {
      throw new AssistantScheduleError('当前环境不能新建结果对话，AI 任务暂不可用', 'unavailable')
    }
    const sessionId = await this.options.createResultSession({ title: `定时任务 · ${row.title}`, scheduleId: id })
    return sessionId
  }

  update(id: string, patch: AssistantScheduleUpdatePatch): AssistantScheduleView {
    const row = this.require(id)
    const now = this.now()
    const next: Parameters<typeof updateAssistantSchedule>[2] = {}
    if (patch.title !== undefined) {
      const title = cleanText(patch.title, MAX_TITLE)
      if (title.length === 0) throw new AssistantScheduleError('名称不能为空')
      next.title = title
    }
    if (patch.body !== undefined) {
      const body = cleanBody(patch.body)
      if (row.kind === 'ai_task' && body.length === 0) throw new AssistantScheduleError('AI 任务要写清楚让晓灵做什么')
      next.body = body.length > 0 ? body : (next.title ?? row.title)
    }
    if (patch.push !== undefined) next.push = patch.push === true
    if (patch.missedPolicy !== undefined) {
      if (!POLICIES.includes(patch.missedPolicy)) throw new AssistantScheduleError('错过策略只能是 补发 / 跳过')
      next.missedPolicy = patch.missedPolicy
    }
    if (patch.rule !== undefined) {
      const rule = this.checkRule(patch.rule, now)
      next.ruleJson = JSON.stringify(rule)
      if (row.status === 'active' || row.status === 'done') {
        next.status = 'active'
        next.nextAt = nextAssistantOccurrence(rule, now)
      }
      if (row.kind === 'reminder' && rule.repeat === 'once') {
        const previous = JSON.parse(row.ruleJson) as AssistantScheduleRule
        if (previous.repeat === 'once' && previous.at !== rule.at) {
          return this.retireFiresAndUpdate(row.id, next, now)
        }
      }
    }
    return this.view(updateAssistantSchedule(this.store, id, next, now)!)
  }

  setEnabled(id: string, enabled: boolean): AssistantScheduleView {
    const row = this.require(id)
    const now = this.now()
    if (row.status === 'pending_confirm') throw new AssistantScheduleError('这条 AI 任务还没确认创建')
    if (!enabled) {
      if (row.status !== 'active') return this.view(row)
      return this.view(updateAssistantSchedule(this.store, id, { status: 'paused', nextAt: null }, now)!)
    }
    if (row.status === 'active') return this.view(row)
    const rule = JSON.parse(row.ruleJson) as AssistantScheduleRule
    const nextAt = nextAssistantOccurrence(rule, now)
    if (nextAt === null) throw new AssistantScheduleError('这个时间已经过去了，先改个时间再开启')
    return this.view(updateAssistantSchedule(this.store, id, { status: 'active', nextAt }, now)!)
  }

  private retireFiresAndUpdate(id: string, patch: Parameters<typeof updateAssistantSchedule>[2], now: number) {
    const row = withAssistantScheduleTransaction(this.store, () => {
      markAssistantScheduleFiresRead(this.store, id, now)
      return updateAssistantSchedule(this.store, id, patch, now)!
    })
    for (const [fireId, entry] of this.notifiedSnoozes) {
      if (entry.scheduleId === id) this.notifiedSnoozes.delete(fireId)
    }
    return this.view(row)
  }

  remove(id: string): AssistantScheduleView {
    const row = this.require(id)
    const removed = this.retireFiresAndUpdate(row.id, { status: 'deleted', nextAt: null }, this.now())
    try {
      void Promise.resolve(this.options.onRemoved?.(id)).catch(error => this.reportError(error))
    } catch (error) {
      // 删除已提交，跨库解绑失败由日历下次保存时修复。
      this.reportError(error)
    }
    return removed
  }

  private readonly confirmations = new Map<string, Promise<AssistantScheduleView>>()

  async confirm(id: string, expected?: ScheduleExpectation): Promise<AssistantScheduleView> {
    const conflict = () => new AssistantScheduleError('该任务状态已变更，请刷新后重试', 'conflict')
    const row = getAssistantSchedule(this.store, id)
    if (row?.status !== 'pending_confirm') throw conflict()
    const digest = computeScheduleConfirmDigest(row)
    if ((expected?.expectedVersion !== undefined && expected.expectedVersion !== row.version) ||
        (expected?.expectedDigest !== undefined && expected.expectedDigest !== digest)) throw conflict()
    const key = [id, row.version, digest].join(':')
    const pending = this.confirmations.get(key)
    if (pending) return pending
    const job = this.prepareResultSession(id).then(resultSessionId => withAssistantScheduleTransaction(this.store, () => {
      const latest = getAssistantSchedule(this.store, id)
      if (latest?.status !== 'pending_confirm' || latest.version !== row.version ||
          computeScheduleConfirmDigest(latest) !== digest) throw conflict()
      const now = this.now()
      const nextAt = nextAssistantOccurrence(JSON.parse(latest.ruleJson), now)
      if (nextAt === null) throw new AssistantScheduleError('这个时间已经过去了，先改个时间再确认')
      const saved = compareAndUpdateAssistantSchedule(this.store, id, latest, { status: 'active', nextAt, resultSessionId }, now)
      if (!saved) throw conflict()
      return this.view(saved)
    })).finally(() => this.confirmations.delete(key))
    this.confirmations.set(key, job)
    return job
  }

  // ───────────────────────── 到点 ─────────────────────────

  /** 「现在执行一次」：不影响原定的下一次时间。 */
  async runNow(id: string): Promise<{ schedule: AssistantScheduleView; fireId: string | null }> {
    const { row, fire } = withAssistantScheduleTransaction(this.store, () => {
      const row = this.require(id)
      if (row.status === 'pending_confirm') throw new AssistantScheduleError('这条 AI 任务还没确认创建')
      const now = this.now()
      // 手动执行与正式到点可能同一毫秒：唯一键冲突时顺延 1ms（手动执行永远算一次新的）。
      let fire: AssistantScheduleFireRow | undefined
      for (let offset = 0; fire === undefined && offset < 50; offset += 1) {
        fire = insertAssistantScheduleFire(this.store, {
          scheduleId: row.id,
          occurrenceAt: now + offset,
          dueAt: now,
          firedAt: now,
          status: row.kind === 'reminder' ? 'reminded' : 'pending_dispatch',
          detail: 'manual',
        })
      }
      if (fire === undefined) return { row, fire }
      updateAssistantSchedule(this.store, row.id, { lastFireAt: now, lastResult: fire.status, lastError: null }, now)
      return { row, fire }
    })
    if (!fire) return { schedule: this.view(row), fireId: null }
    if (row.kind === 'ai_task') await this.dispatchFire(row.id, fire)
    this.notifyFired(row.id, fire.id)
    return { schedule: this.get(row.id), fireId: fire.id }
  }

  /** 周期扫描：并发调用合并为同一次。 */
  tick(): Promise<AssistantScheduleTickReport> {
    if (this.ticking !== undefined) return this.ticking
    // 提醒回调可能在第一次 await 之前再次申请扫描。先登记共享结果，再同步认领到期项。
    let publish!: (result: Promise<AssistantScheduleTickReport>) => void
    const pending = new Promise<AssistantScheduleTickReport>(resolve => { publish = resolve }).finally(() => {
      if (this.ticking === pending) this.ticking = undefined
    })
    this.ticking = pending
    publish(this.runTick())
    return pending
  }

  private async runTick(): Promise<AssistantScheduleTickReport> {
    const generation = this.generation
    const now = this.now()
    const report: AssistantScheduleTickReport = { at: now, fired: [], skipped: [], failed: [] }
    for (const due of listDueAssistantSchedules(this.store, now)) {
      if (generation !== this.generation) return report
      try {
        const outcome = this.claimDue(due, now)
        if (outcome === undefined) continue
        if (outcome.fire.status === 'skipped') {
          report.skipped.push(due.id)
          continue
        }
        report.fired.push(due.id)
        if (due.kind === 'ai_task') await this.dispatchFire(due.id, outcome.fire)
        if (generation !== this.generation) return report
        this.notifyFired(due.id, outcome.fire.id)
      } catch (error) {
        report.failed.push({ scheduleId: due.id, reason: error instanceof Error ? error.message : String(error) })
        this.reportError(error)
      }
    }
    // 进程内避免每 15 秒重复回调。重启后由通知账本的唯一键裁决。
    if (this.options.onFired !== undefined && generation === this.generation) {
      const notified = new Map<string, { scheduleId: string; count: number }>()
      for (const fire of listDueSnoozedFires(this.store, now)) {
        const prior = this.notifiedSnoozes.get(fire.id)
        if (prior?.count === fire.snoozeCount) {
          notified.set(fire.id, prior)
        } else if (generation === this.generation) {
          try {
            const event = { scheduleId: fire.scheduleId, count: fire.snoozeCount }
            const pending = this.options.onFired({ schedule: this.get(fire.scheduleId), fire })
            notified.set(fire.id, event)
            void Promise.resolve(pending).catch(error => {
              if (this.notifiedSnoozes.get(fire.id) === event) this.notifiedSnoozes.delete(fire.id)
              this.reportError(error)
            })
          } catch (error) {
            this.reportError(error)
          }
        }
      }
      this.notifiedSnoozes = notified
    }
    return report
  }

  /** 单事务：插入到点记录（唯一索引裁决）+ 推进 next_at。 */
  private claimDue(due: AssistantScheduleRow, now: number): { fire: AssistantScheduleFireRow } | undefined {
    return withAssistantScheduleTransaction(this.store, () => {
      const row = getAssistantSchedule(this.store, due.id)
      if (row === undefined || row.status !== 'active' || row.nextAt === null || row.nextAt > now) return undefined
      const rule = JSON.parse(row.ruleJson) as AssistantScheduleRule
      // 连续错过多次只算最近一次。
      let latest = row.nextAt
      let following = nextAssistantOccurrence(rule, latest)
      for (let guard = 0; following !== null && following <= now && guard < 5000; guard += 1) {
        latest = following
        following = nextAssistantOccurrence(rule, latest)
      }
      const late = now - latest > this.graceMs
      const skip = late && row.missedPolicy === 'skip'
      const status: AssistantFireStatus = skip ? 'skipped' : row.kind === 'reminder' ? 'reminded' : 'pending_dispatch'
      const fire = insertAssistantScheduleFire(this.store, {
        scheduleId: row.id,
        occurrenceAt: latest,
        dueAt: now,
        firedAt: now,
        status,
        detail: late ? 'late' : null,
      })
      const nextAt = following
      updateAssistantSchedule(this.store, row.id, {
        nextAt,
        ...(nextAt === null ? { status: 'done' as const } : {}),
        ...(fire === undefined ? {} : { lastFireAt: now, lastResult: status, lastError: null }),
      }, now)
      return fire === undefined ? undefined : { fire }
    })
  }

  private readonly dispatching = new Map<string, { claimed: AssistantScheduleFireRow; submitted: boolean }>()

  private transition(fire: AssistantScheduleFireRow, status: AssistantFireStatus, detail?: string) {
    return withAssistantScheduleTransaction(this.store, () => {
      const note = detail?.slice(0, 500) ?? null
      if (!compareAndUpdateAssistantScheduleFire(this.store, fire.id, fire.status, status, note)) return false
      if (isLatestAssistantScheduleFire(this.store, fire)) {
        updateAssistantSchedule(this.store, fire.scheduleId, {
          lastResult: status, lastError: status === 'failed' || status === 'reconcile_required' ? note : null,
        }, this.now())
      }
      return true
    })
  }

  reportDispatchOutcome(inputId: string, outcome: DispatchOutcome) {
    const fire = findAssistantScheduleFire(this.store, inputId)
    if (!fire || !['dispatching', 'enqueued', 'reconcile_required'].includes(fire.status)) return false
    return this.transition(fire, outcome.status, outcome.detail ?? fire.detail ?? undefined)
  }

  private async dispatchFire(scheduleId: string, fire: AssistantScheduleFireRow, recovering = false): Promise<void> {
    if (fire.status !== 'pending_dispatch' || !this.transition(fire, 'dispatching', fire.detail ?? undefined)) return
    const claimed = { ...fire, status: 'dispatching' }
    const flight = { claimed, submitted: false }
    this.dispatching.set(fire.id, flight)
    const inputId = `assistant-schedule:${fire.id}`
    try {
      const sessionId = await this.ensureResultSession(scheduleId)
      if (this.dispatching.get(fire.id) !== flight) return
      if (this.options.deliverAiTask === undefined) {
        throw new AssistantScheduleError('当前环境不能执行 AI 任务', 'unavailable')
      }
      const row = this.require(scheduleId)
      if (recovering && !this.canResume(row, fire)) {
        this.transition(claimed, 'skipped', row.status)
        return
      }
      flight.submitted = true
      const result = await this.options.deliverAiTask({
        sessionId, inputId,
        text: `【定时任务 · ${row.title}】${row.body}\n\n（这是用户事先设定、到点自动发出的任务，请直接完成并给出结果。）`,
        scheduleId: row.id, title: row.title, instruction: row.body,
      })
      if (result && result.status !== 'enqueued') this.transition(claimed, result.status, result.detail)
      else this.transition(claimed, 'enqueued', result ? result.taskId : undefined)
    } catch (error) {
      if (this.dispatching.get(fire.id) !== flight) return
      const reason = error instanceof Error ? error.message : String(error)
      const uncertain = (error as { uncertain?: boolean } | null)?.uncertain ||
        /timeout|timed out|ECONNRESET|ETIMEDOUT|AbortError|超时|不确定|回执不明/iu.test(String(error))
      this.transition(claimed, uncertain ? 'reconcile_required' : 'failed', reason)
      throw error
    } finally {
      if (this.dispatching.get(fire.id) === flight) this.dispatching.delete(fire.id)
    }
  }

  private canResume(row: AssistantScheduleRow, fire: AssistantScheduleFireRow) {
    if (row.status === 'active') return true
    const rule = JSON.parse(row.ruleJson) as AssistantScheduleRule
    return row.status === 'done' && rule.repeat === 'once' && row.nextAt === null &&
      (rule.at === fire.occurrenceAt || fire.detail === 'manual')
  }

  async inspectDispatch(inputId: string) {
    const fire = findAssistantScheduleFire(this.store, inputId)
    const key = fire ? `assistant-schedule:${fire.id}` : inputId
    const downstream = await this.options.inspectDispatch?.(key) ?? { state: 'unknown' as const }
    return { fire, downstream }
  }

  async recoverPendingDispatches() {
    const generation = this.generation
    const fires = listPendingDispatchFires(this.store)
    // 回写之前退出的任务也要核对，绝不重发已入队记录。
    if (this.options.inspectDispatch) fires.push(...listEnqueuedFires(this.store))
    for (const fire of fires) {
      if (generation !== this.generation) return
      if (this.dispatching.has(fire.id)) continue
      const inputId = `assistant-schedule:${fire.id}`
      let inspected: DispatchInspection
      try {
        inspected = await this.options.inspectDispatch?.(inputId) ?? { state: 'missing' }
      } catch {
        inspected = { state: 'unknown' }
      }
      if (generation !== this.generation) return
      if ('taskId' in inspected) {
        const status = inspected.state === 'running' ? 'enqueued' : inspected.state
        if (status !== fire.status) this.transition(fire, status, status === 'enqueued' ? inspected.taskId : inspected.detail ?? inspected.taskId)
      } else if (fire.status !== 'pending_dispatch' || inspected.state === 'unknown') {
        this.transition(fire, 'reconcile_required', '无法确认上次派发结果，请核对。')
      } else {
        const row = getAssistantSchedule(this.store, fire.scheduleId)
        if (!row || !this.canResume(row, fire)) {
          this.transition(fire, 'skipped', row?.status ?? 'deleted')
          continue
        }
        try {
          await this.dispatchFire(row.id, fire, true)
        } catch (error) {
          this.reportError(error)
        }
      }
    }
  }

  private notifyFired(scheduleId: string, fireId: string): void {
    if (this.options.onFired === undefined) return
    try {
      const fire = getAssistantScheduleFire(this.store, fireId)
      if (fire !== undefined) {
        void Promise.resolve(this.options.onFired({ schedule: this.get(scheduleId), fire }))
          .catch(error => this.reportError(error))
      }
    } catch (error) {
      this.reportError(error)
    }
  }

  // ───────────────────────── 网页到点收件箱 ─────────────────────────

  inbox(): AssistantScheduleInboxItem[] {
    const now = this.now()
    const items: AssistantScheduleInboxItem[] = []
    for (const fire of listUnreadAssistantScheduleFires(this.store, now)) {
      const row = getAssistantSchedule(this.store, fire.scheduleId)
      if (row === undefined || row.status === 'deleted') continue
      items.push({
        fireId: fire.id,
        scheduleId: row.id,
        kind: row.kind as AssistantScheduleKind,
        title: row.title,
        body: row.body,
        occurrenceAt: fire.occurrenceAt,
        dueAt: fire.dueAt,
        late: fire.detail === 'late',
        snoozeCount: fire.snoozeCount,
        sourceSessionId: row.sourceSessionId,
      })
    }
    return items
  }

  markRead(fireId: string): void {
    const fire = getAssistantScheduleFire(this.store, fireId)
    if (fire === undefined) throw new AssistantScheduleError('找不到这条提醒', 'not_found')
    if (fire.readAt === null) updateAssistantScheduleFire(this.store, fireId, { readAt: this.now() })
  }

  snooze(fireId: string, minutes: number): { dueAt: number } {
    const fire = getAssistantScheduleFire(this.store, fireId)
    if (fire === undefined) throw new AssistantScheduleError('找不到这条提醒', 'not_found')
    // 另一端可能还显示改期前的旧卡片，不能再把它写回未读。
    const schedule = this.get(fire.scheduleId)
    if (schedule.kind === 'reminder' && schedule.rule.repeat === 'once' &&
        fire.detail !== 'manual' && fire.occurrenceAt !== schedule.rule.at) {
      throw new AssistantScheduleError('提醒已改期，请查看最新时间。', 'conflict')
    }
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > MAX_SNOOZE_MINUTES) {
      throw new AssistantScheduleError('稍后提醒的分钟数要在 1 到 1440 之间')
    }
    const dueAt = this.now() + Math.round(minutes) * 60_000
    updateAssistantScheduleFire(this.store, fireId, { dueAt, readAt: null, snoozeCount: fire.snoozeCount + 1 })
    return { dueAt }
  }

  // ───────────────────────── 模型工具 ─────────────────────────

  async executeTool(name: string, args: Record<string, unknown>, context: { sessionId: string }): Promise<AssistantScheduleToolResult> {
    try {
      // AI 任务的结果对话会读联网内容：这里只许查看，不许建 / 改 / 取消定时任务，
      // 防止网页里夹带的指令借自动执行悄悄改任务或加花费。
      if (name !== 'list_schedules' && this.isResultSession(context.sessionId)) {
        return { text: '没有成功：定时任务的结果对话里不能新建、修改或取消定时任务，请到普通对话或「定时任务」页里操作。' }
      }
      switch (name) {
        case 'create_reminder':
          return await this.toolCreate('reminder', args, context)
        case 'propose_scheduled_task':
          return await this.toolCreate('ai_task', args, context)
        case 'list_schedules':
          return this.toolList()
        case 'update_schedule':
          return this.toolUpdate(args)
        case 'cancel_schedule': {
          const view = this.remove(String(args.id ?? ''))
          return { text: `已取消「${view.title}」。`, notice: { kind: 'cancelled', schedule: view } }
        }
        default:
          return { text: `未知工具：${name}` }
      }
    } catch (error) {
      if (error instanceof AssistantScheduleError) return { text: `没有成功：${error.message}` }
      throw error
    }
  }

  private isResultSession(sessionId: string): boolean {
    if (this.options.unifiedMainSession === true) return false
    return listAssistantSchedules(this.store).some((row) => row.resultSessionId === sessionId)
  }

  private nowText(): string {
    const parts = beijingParts(this.now())
    return `现在北京时间 ${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')} ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
  }

  /** 工具参数 → 规则；`partial` 时允许不给规则（返回 undefined）。 */
  ruleFromToolArgs(args: Record<string, unknown>, partial = false): AssistantScheduleRule | undefined {
    const now = this.now()
    const inMinutes = typeof args.inMinutes === 'number' ? args.inMinutes : Number.NaN
    if (Number.isFinite(inMinutes) && inMinutes > 0) {
      return { repeat: 'once', at: Math.ceil((now + inMinutes * 60_000) / 1000) * 1000 }
    }
    const repeat = (typeof args.repeat === 'string' && args.repeat.length > 0 ? args.repeat : undefined) as AssistantRepeatKind | undefined
    const hasTiming = repeat !== undefined || args.datetime !== undefined || args.time !== undefined
    if (!hasTiming) {
      if (partial) return undefined
      throw new AssistantScheduleError('需要时间：一次性用 datetime（YYYY-MM-DD HH:MM），相对时间用 inMinutes，重复用 repeat + time')
    }
    const kind = repeat ?? 'once'
    if (kind === 'once') {
      const at = parseBeijingDateTime(args.datetime)
      if (at === null) throw new AssistantScheduleError('一次性提醒的 datetime 要写成 YYYY-MM-DD HH:MM（北京时间）')
      return { repeat: 'once', at }
    }
    const rule: AssistantScheduleRule = { repeat: kind, time: typeof args.time === 'string' ? args.time : '' }
    if (kind === 'weekly') rule.weekday = Number(args.weekday)
    if (kind === 'monthly') rule.monthDay = Number(args.monthDay)
    return rule
  }

  private async toolCreate(kind: AssistantScheduleKind, args: Record<string, unknown>, context: { sessionId: string }): Promise<AssistantScheduleToolResult> {
    const rule = this.ruleFromToolArgs(args)!
    const title = kind === 'reminder'
      ? cleanText(args.title ?? args.content, 30) || cleanText(args.content, 30)
      : cleanText(args.title, MAX_TITLE)
    const view = await this.create({
      kind,
      title,
      body: kind === 'reminder' ? cleanBody(args.content) : cleanBody(args.instruction),
      rule,
      sourceSessionId: context.sessionId,
    }, { pendingConfirm: kind === 'ai_task' })
    const when = view.rule.repeat === 'once' && view.nextAt !== null
      ? formatBeijingDateTime(view.nextAt, this.now())
      : view.ruleText
    if (kind === 'reminder') {
      return {
        text: `已建好提醒（id=${view.id}）：${when}，内容「${view.body}」。界面已显示提醒卡，用户可修改或撤销。${this.nowText()}。`,
        notice: { kind: 'created', schedule: view },
      }
    }
    return {
      text: `已生成待确认的 AI 定时任务（id=${view.id}）：${when}，「${view.title}」。还没生效：请告诉用户点卡片上的「确认创建」，确认后每次执行会花模型费用。${this.nowText()}。`,
      notice: { kind: 'proposed', schedule: view },
    }
  }

  private toolList(): AssistantScheduleToolResult {
    const items = this.list()
    if (items.length === 0) return { text: `还没有任何定时任务。${this.nowText()}。` }
    const now = this.now()
    const lines = items.map((item) => {
      const kind = item.kind === 'reminder' ? '提醒' : 'AI 任务'
      const state = item.status === 'active' ? (item.nextAt === null ? '' : `下次 ${formatBeijingDateTime(item.nextAt, now)}`)
        : item.status === 'paused' ? '已暂停'
        : item.status === 'pending_confirm' ? '待确认'
        : '已结束'
      return `- id=${item.id}｜${kind}｜${item.title}｜${item.ruleText}｜${state}`
    })
    return { text: `${this.nowText()}。\n${lines.join('\n')}` }
  }

  private toolUpdate(args: Record<string, unknown>): AssistantScheduleToolResult {
    const id = String(args.id ?? '')
    const row = this.require(id)
    const patch: AssistantScheduleUpdatePatch = {}
    if (typeof args.title === 'string') patch.title = args.title
    if (typeof args.content === 'string') patch.body = args.content
    if (typeof args.instruction === 'string') patch.body = args.instruction
    const rule = this.ruleFromToolArgs(args, true)
    if (rule !== undefined) patch.rule = rule
    let view = Object.keys(patch).length > 0 ? this.update(id, patch) : this.view(row)
    if (typeof args.enabled === 'boolean') view = this.setEnabled(id, args.enabled)
    const next = view.nextAt === null ? '' : `，下次 ${formatBeijingDateTime(view.nextAt, this.now())}`
    return { text: `已更新「${view.title}」：${view.ruleText}${next}。`, notice: { kind: 'updated', schedule: view } }
  }
}
