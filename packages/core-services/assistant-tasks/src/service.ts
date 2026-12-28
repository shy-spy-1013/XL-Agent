import { randomUUID } from 'node:crypto'
import type { SessionFileView } from '@personal/session-files/contract'
import {
  coarsePhaseLabel,
  DEFAULT_BG_TASK_TIMEOUT_MS,
  DEFAULT_MAX_BG_TASK_CONCURRENCY,
  DEFAULT_MAX_BG_TASK_STEPS,
  parseBackgroundTaskReport,
  type AssistantTaskNoticePayload,
  type AssistantTaskSource,
  type AssistantTaskTimelineEntry,
  type AssistantTaskView,
  type TaskDispatchReceipt,
  type ResearchBudget,
  type WorkerResearchOptions,
} from './contract.ts'
import { AssistantTaskStore } from './store.ts'

export class AssistantTaskError extends Error {
  readonly code: 'invalid' | 'not_found' | 'conflict' | 'unavailable' | 'budget'

  constructor(message: string, code: 'invalid' | 'not_found' | 'conflict' | 'unavailable' | 'budget' = 'invalid') {
    super(message)
    this.name = 'AssistantTaskError'
    this.code = code
  }
}

export interface BackgroundTaskWorkerContext {
  readonly taskId: string
  readonly research: WorkerResearchOptions
  readonly workerSessionId: string
  readonly readOnlyFinish: boolean
  readonly attempt: number
  readonly source: AssistantTaskSource
  readonly scheduleId: string | null
  readonly episodeId: string | null
  readonly sourceSessionId: string
  readonly sourceSessionTitle: string
  readonly title: string
  readonly goal: string
  readonly maxSteps: number
  readonly signal: AbortSignal
  readonly onProgress: (info: { step?: number; currentStepText: string; coarsePhase?: string; modelLabel?: string }) => void
  readonly onModelInvoked: () => void
  readonly registerSteer: (fn: (instruction: string) => boolean) => void
  readonly onFileCreated: (file: SessionFileView) => void
  readonly setModelLabel: (label: string) => void
}

export interface BackgroundTaskWorkerResult {
  readonly text: string
  readonly modelLabel?: string
  readonly modelInvoked?: boolean
}

export type BeforeStartGateResult =
  | { readonly ok: true; readonly release?: () => void }
  | { readonly ok: false; readonly message: string; readonly tech?: string }

export interface AssistantTasksServiceOptions {
  onDispatchOutcome?: (key: string, outcome: { status: 'completed' | 'failed'; detail?: string }) => void
  readonly dbPath: string
  readonly now?: () => number
  readonly maxSteps?: number
  readonly maxConcurrency?: number
  readonly timeoutMs?: number
  readonly researchBudget?: Partial<ResearchBudget> | ((task: AssistantTaskView) => Partial<ResearchBudget>)
  readonly beforeStart?: (input: { sourceSessionId: string; title: string; source?: AssistantTaskSource }) => BeforeStartGateResult
  readonly runWorker?: (ctx: BackgroundTaskWorkerContext) => Promise<BackgroundTaskWorkerResult>
  readonly appendSourceNotice?: (sourceSessionId: string, payload: AssistantTaskNoticePayload) => void | Promise<void>
  readonly onResultNoticeDelivered?: (task: AssistantTaskView, payload: AssistantTaskNoticePayload) => void | Promise<void>
  readonly onMarkedRead?: (taskId: string) => void | Promise<void>
  readonly hasUncertainAction?: (taskId: string) => boolean
  readonly onTaskSuperseded?: (taskId: string) => void | Promise<void>
  readonly isForegroundBusy?: (sourceSessionId: string) => boolean
  readonly onTaskCompleted?: (task: AssistantTaskView) => void | Promise<void>
  readonly onError?: (error: unknown) => void
}

export interface AssistantTaskToolResult {
  readonly text: string
  readonly receipt?: TaskDispatchReceipt
  readonly notice?: AssistantTaskNoticePayload
}

const MAX_TITLE_CHARS = 80
const MAX_GOAL_CHARS = 2000
const MAX_TIMELINE_ENTRIES = 60

function normalizeSingleLine(raw: unknown, max: number): string {
  return typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max) : ''
}

function normalizeMultiLine(raw: unknown, max: number): string {
  return typeof raw === 'string' ? raw.replace(/\r\n/gu, '\n').trim().slice(0, max) : ''
}

function appendGoal(goal: string, suffix: string): string {
  const tail = '\n\n' + suffix
  return goal.slice(0, MAX_GOAL_CHARS - tail.length) + tail
}

// 定时任务与旧调用方没有结构化收尾说明。只识别明确排在外部动作之后的交付要求。
function followUp(goal: string, explicit?: string): string {
  const requested = normalizeMultiLine(explicit, 600)
  if (requested) return requested
  const tail = goal.match(/(?:发送|发出|发信|发完|发邮件|清理|移入回收站|审批|批准)[^。！？\n]{0,60}?(?:之后|完成后|后|然后|再|并且|并)[，,、\s]*(?:再|继续|请|帮我|另外)*([^。！？\n]{1,200})/u)?.[1]
  if (!tail || /^(?:不要|无需|不用|禁止|不必)/u.test(tail)) return ''
  return /分析|整理|汇总|总结|统计|生成|导出|撰写|制作|归档|报告|文件|表格|Excel|Word|PDF/iu.test(tail) ? tail : ''
}

// 仅检查本次改向指令，不能让“再分析一下发件人”等只读追问重开审批。
function requestsNewMailAction(instruction: string): boolean {
  if (/不要|别再|不再|无需|禁止|不用|不必|取消|是否|[?？]/u.test(instruction)) return false
  return /(?:另(?:外)?|再|重新|改为|改成|继续)(?:给[^，。！？\n]{1,45})?(?:发(?:送)?(?:给|一封|另|第|邮件|信|到)|寄(?:给|一封|出)|清理)|(?:发(?:送)?|寄)(?:第[二三四五\d]+封|另一封|新邮件)/u.test(instruction)
}

function elapsedSecOf(startedAt: number | null, now: number): number {
  if (startedAt === null) return 0
  return Math.max(0, Math.round((now - startedAt) / 1000))
}

function appendTimeline(
  list: readonly AssistantTaskTimelineEntry[],
  entry: AssistantTaskTimelineEntry,
): AssistantTaskTimelineEntry[] {
  const settled = list.map((item) => (item.state === 'running' ? { ...item, state: 'done' as const } : item))
  settled.push(entry)
  return settled.length > MAX_TIMELINE_ENTRIES ? settled.slice(-MAX_TIMELINE_ENTRIES) : settled
}

function redactTechError(raw: string): string {
  return raw
    .replace(/\b(sk|pk|ghp|gho|ghs|xox[abps])[-_][A-Za-z0-9._-]{8,}/gu, '[已隐藏]')
    .replace(/(bearer\s+)[A-Za-z0-9._-]+/giu, '$1[已隐藏]')
    .replace(/[\r\n]+/gu, ' ')
    .trim()
    .slice(0, 320)
}

function classifyFailure(error: unknown, timedOut: boolean): { friendly: string; tech: string } {
  const raw = error instanceof Error ? error.message : String(error)
  const tech = redactTechError(raw.length > 0 ? raw : 'UNKNOWN_ERROR')
  if (timedOut || /timeout|timed out|超时/iu.test(raw)) {
    return {
      friendly: '这项后台任务运行时间太长超时了，已安全停下并保留之前的进展，点「一键重试」可重新跑一次。',
      tech: `TASK_TIMEOUT · ${tech}`,
    }
  }
  if (/预算|额度|quota|budget/iu.test(raw)) {
    return {
      friendly: raw.length <= 120 ? raw : '当前月度预算或额度已达上限，任务已暂停，调整额度后可重试。',
      tech: `BUDGET_BLOCKED · ${tech}`,
    }
  }
  if (/模型|凭证|api key|401|403|未配置/iu.test(raw)) {
    return {
      friendly: '当前模型服务暂时不可用或密钥未配置，点「设置 → 模型」检查后可一键重试。',
      tech: `MODEL_UNAVAILABLE · ${tech}`,
    }
  }
  return {
    friendly: '后台执行时遇到了一点意外中断，点「一键重试」通常就能恢复。',
    tech,
  }
}

// 执行器可能仍在等待上游响应。中止时释放本地等待，迟到的拒绝也必须被消费。
async function waitForWorker(worker: Promise<BackgroundTaskWorkerResult>, signal: AbortSignal) {
  let onAbort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([stopped, worker])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

interface ActiveRunEntry {
  readonly controller: AbortController
  readonly source: AssistantTaskSource
  readonly attempt: number
  steer?: (instruction: string) => boolean
}

export class AssistantTasksService {
  readonly store: AssistantTaskStore
  private readonly nowFn: () => number
  private readonly maxSteps: number
  private readonly maxConcurrency: number
  private readonly timeoutMs: number
  private readonly options: AssistantTasksServiceOptions
  private readonly activeRuns = new Map<string, ActiveRunEntry>()
  private readonly cancelledIds = new Set<string>()
  private readonly pendingReleases = new Map<string, () => void>()
  // 每个任务只保留最新一轮。以任务编号索引，重试时可同步撤下旧卡。
  private readonly deferredNotices = new Map<string, {
    taskId: string
    attempt: number
    sourceSessionId: string
    payload: AssistantTaskNoticePayload
  }>()
  private started = false
  private stopped = false

  constructor(options: AssistantTasksServiceOptions) {
    this.options = options
    this.store = new AssistantTaskStore({ dbPath: options.dbPath, ...(options.now === undefined ? {} : { now: options.now }) })
    this.nowFn = options.now ?? Date.now
    this.maxSteps = Math.max(1, Math.trunc(options.maxSteps ?? DEFAULT_MAX_BG_TASK_STEPS))
    this.maxConcurrency = Math.max(1, Math.trunc(options.maxConcurrency ?? DEFAULT_MAX_BG_TASK_CONCURRENCY))
    this.timeoutMs = Math.max(1_000, Math.trunc(options.timeoutMs ?? DEFAULT_BG_TASK_TIMEOUT_MS))
  }

  now(): number {
    return this.nowFn()
  }

  start(): void {
    if (this.started || this.stopped) return
    const recovered = this.store.recoverInterruptedTasks(this.now())
    this.started = true
    for (const task of recovered) this.reportOutcome(task)
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    for (const [id, entry] of this.activeRuns.entries()) {
      this.cancelledIds.add(id)
      this.safeNotifySuperseded(id)
      try {
        entry.controller.abort(new Error('assistant-tasks service stopped'))
      } catch {
        // 停机阶段尽力而为
      }
    }
    for (const release of this.pendingReleases.values()) this.runSideEffect(release)
    this.pendingReleases.clear()
    this.activeRuns.clear()
    this.deferredNotices.clear()
    this.store.close()
  }

  private annotateView(view: AssistantTaskView): AssistantTaskView {
    return this.deferredNotices.get(view.id)?.attempt === view.attempt ? { ...view, noticePending: true } : view
  }

  list(): AssistantTaskView[] {
    return this.store.listTasks().map((item) => this.annotateView(item))
  }

  listBySession(sessionId: string, limit = 10): AssistantTaskView[] {
    return this.store.listTasksBySession(sessionId, limit).map((item) => this.annotateView(item))
  }

  get(id: string): AssistantTaskView {
    const view = this.store.getTask(id)
    if (view === undefined) throw new AssistantTaskError('找不到这条后台任务', 'not_found')
    return this.annotateView(view)
  }

  hasActiveTask(taskId: string): boolean {
    const view = this.store.getTask(taskId)
    return view !== undefined && (view.status === 'queued' || view.status === 'running' || view.status === 'waiting_approval')
  }

  canAcceptTaskApproval(id: string, attempt: number): boolean {
    const current = this.store.getTask(id)
    const run = this.activeRuns.get(id)
    return !this.stopped && !this.cancelledIds.has(id) && current?.status === 'running'
      && this.store.taskApproval(id)?.approvalPhase === 'open'
      && current.attempt === attempt && run?.attempt === attempt && !run.controller.signal.aborted
  }

  canResolveTaskApproval(id: string, attempt: number): boolean {
    const current = this.store.getTask(id)
    return !this.stopped && !this.cancelledIds.has(id) && current?.status === 'waiting_approval' && current.attempt === attempt
  }

  listWaitingApprovalTasks(): AssistantTaskView[] {
    return this.store.listWaitingApprovalTasks()
  }

  restoreTaskApproval(id: string, attempt: number, title: string): void {
    const task = this.store.getTask(id)
    if (task?.attempt !== attempt || task.status !== 'failed' || !task.errorTech?.startsWith('SERVER_RESTART_INTERRUPTED')) return
    this.store.updateTask(id, {
      status: 'waiting_approval', currentStepText: '等待你确认：' + title, coarsePhase: '等待你确认',
      completedAt: null, errorTech: null, errorFriendly: null,
    })
  }

  requireApprovalReview(id: string): void {
    if (this.store.getTask(id)?.status !== 'waiting_approval') return
    this.store.updateTask(id, { currentStepText: '操作结果未知，请到邮箱核对并在对话中确认。', coarsePhase: '等待核对' }, this.now())
  }

  /** 外部操作需用户审批时：暂停后台任务、释放并发槽位并停超时（不退额、不覆盖为失败）。 */
  pauseForApproval(id: string, stepText: string): AssistantTaskView | undefined {
    const current = this.store.getTask(id)
    if (current === undefined || (current.status !== 'running' && current.status !== 'queued')) return current
    const now = this.now()
    const cleanStep = normalizeSingleLine(stepText, 120) || '等待你在审批卡中确认'
    const active = this.activeRuns.get(id)
    if (active !== undefined) {
      this.activeRuns.delete(id)
      try {
        active.controller.abort(new Error('waiting-approval'))
      } catch {
        // ignore abort cleanup errors
      }
    }
    const timeline = appendTimeline(current.timeline, {
      at: now,
      elapsedSec: elapsedSecOf(current.startedAt, now),
      text: cleanStep,
      state: 'running',
    })
    const updated = this.store.updateTask(id, {
      status: 'waiting_approval',
      currentStepText: cleanStep,
      coarsePhase: '等待你确认',
      timeline,
    }, now)
    return updated === undefined ? undefined : this.annotateView(updated)
  }

  async finishSuccessfulApproval(id: string, outcomeText: string): Promise<void> {
    const current = this.store.getTask(id)
    if (current?.status !== 'waiting_approval') return
    const approval = this.store.taskApproval(id)
    if (approval?.afterApproval || (approval?.actionNo === 1 && followUp(current.goal))) {
      this.resumeFromApproval(id, outcomeText)
    } else {
      await this.finishWaitingApproval(id, outcomeText, '已完成审批操作')
    }
  }

  /** 仅为剩余的只读工作唤醒模型。新轮次用于通知去重，不赋予写权限。 */
  resumeFromApproval(id: string, outcomeText: string): AssistantTaskView | undefined {
    if (this.stopped || this.options.runWorker === undefined) return undefined
    const current = this.store.getTask(id)
    if (current === undefined || current.status !== 'waiting_approval') return current
    const now = this.now()
    const note = normalizeMultiLine(outcomeText, 800) || '用户已完成审批确认。'
    const nextGoal = appendGoal(current.goal, '【审批结果】' + note + '\n只读收尾，禁止再次申请外部操作。' +
      (this.store.taskApproval(id)?.afterApproval ?? ''))
    const timeline = appendTimeline(current.timeline, {
      at: now,
      elapsedSec: elapsedSecOf(current.startedAt, now),
      text: normalizeSingleLine(note, 64),
      state: 'running',
    })
    const updated = this.store.updateTask(id, {
      goal: nextGoal,
      approvalPhase: 'readonly',
      status: 'queued',
      currentStepText: '已收到确认，继续收尾…',
      coarsePhase: '准备开始',
      startedAt: null,
      completedAt: null,
      readAt: null,
      attempt: current.attempt + 1,
      timeline,
    }, now)
    queueMicrotask(() => {
      this.pumpQueue()
    })
    return updated === undefined ? undefined : this.annotateView(updated)
  }

  /** 审批卡超过有效期未处理时的确定性收尾（零模型调用，绝不误重试外部动作）。 */
  async completeAfterApprovalExpired(id: string, note: string): Promise<AssistantTaskView | undefined> {
    return this.finishWaitingApproval(id, note, '确认超时，未执行操作')
  }

  async finishWaitingApproval(id: string, note: string, step = '本轮已结束'): Promise<AssistantTaskView | undefined> {
    if (this.stopped) return undefined
    const current = this.store.getTask(id)
    if (current === undefined || current.status !== 'waiting_approval') return current
    const now = this.now()
    const summary = normalizeSingleLine(note, 180) || '等待确认超过有效期，本次操作已自动取消，未改动你的邮箱。'
    const bullets = [summary]
    const fullReport = `## 核心结论\n- ${summary}\n\n本轮后台任务已经结束。如需继续，请在对话里告诉我。`
    const timeline = appendTimeline(current.timeline, {
      at: now,
      elapsedSec: elapsedSecOf(current.startedAt, now),
      text: summary,
      state: 'done',
    })
    const saved = this.store.updateTask(id, {
      status: 'done',
      approvalPhase: 'closed',
      currentStepText: step,
      coarsePhase: '已完成',
      summary,
      bullets,
      fullReport,
      timeline,
      completedAt: now,
      readAt: null,
      attempt: current.attempt + 1,
    }, now)
    if (saved === undefined) return undefined
    const elapsedMs = Math.max(0, now - (current.startedAt ?? current.createdAt))
    await this.emitOrDeferResultNotice(saved, elapsedMs)
    await this.reportCurrentCompletion(saved)
    return this.annotateView(saved)
  }

  private async reportCurrentCompletion(task: AssistantTaskView): Promise<void> {
    if (this.stopped || !this.options.onTaskCompleted) return
    try {
      // 通知写入期间可能已经重跑。旧结果不能覆盖新一轮的话题摘要。
      if (this.store.getTask(task.id)?.attempt !== task.attempt) return
      await this.options.onTaskCompleted(task)
    } catch (error) {
      this.reportError(error)
    }
  }

  private reportError(error: unknown): void {
    try {
      // 诊断回调自身异常时，不能中断清理或产生未处理的拒绝。
      void Promise.resolve(this.options.onError?.(error)).catch(() => {})
    } catch { /* 同步诊断异常同样隔离 */ }
  }

  private runSideEffect(effect: () => void | Promise<void>): void {
    try {
      void Promise.resolve(effect()).catch(error => this.reportError(error))
    } catch (error) {
      this.reportError(error)
    }
  }

  private persistReservedTask(gate: BeforeStartGateResult | undefined, persist: () => AssistantTaskView | undefined) {
    try {
      const saved = persist()
      if (!saved) throw new AssistantTaskError('后台任务保存失败', 'unavailable')
      return saved
    } catch (error) {
      if (gate?.ok && gate.release) this.runSideEffect(gate.release)
      throw error
    }
  }

  private safeNotifySuperseded(taskId: string): void {
    this.runSideEffect(() => this.options.onTaskSuperseded?.(taskId))
  }

  markRead(id: string): AssistantTaskView {
    const updated = this.store.markRead(id, this.now())
    if (updated === undefined) throw new AssistantTaskError('找不到这条后台任务', 'not_found')
    this.runSideEffect(() => this.options.onMarkedRead?.(id))
    return this.annotateView(updated)
  }

  findByIdempotencyKey(key: string) { return this.store.findByIdempotencyKey(key) }

  dispatch(input: {
    idempotencyKey?: string
    sourceSessionId: string
    sourceSessionTitle: string
    title: string
    goal: string
    afterApproval?: string
    sourceTurn: number | null
    source?: AssistantTaskSource
    scheduleId?: string | null
    episodeId?: string | null
    originDeviceId?: string | null
    originChannel?: string | null
  }): AssistantTaskView {
    if (this.stopped) throw new AssistantTaskError('后台任务服务当前不可用', 'unavailable')
    if (this.options.runWorker === undefined) throw new AssistantTaskError('后台执行通道尚未装配', 'unavailable')

    if (input.idempotencyKey !== undefined) {
      const prior = this.findByIdempotencyKey(input.idempotencyKey)
      if (prior) return this.annotateView(prior)
    }
    const goal = normalizeMultiLine(input.goal, MAX_GOAL_CHARS)
    if (goal.length === 0) throw new AssistantTaskError('需要写清楚让晓灵去办什么事', 'invalid')
    const title = normalizeSingleLine(input.title, MAX_TITLE_CHARS) || normalizeSingleLine(goal, MAX_TITLE_CHARS)
    const sourceSessionId = input.sourceSessionId.trim()
    if (sourceSessionId.length === 0) throw new AssistantTaskError('拿不到当前对话，无法创建后台任务', 'invalid')
    const source: AssistantTaskSource = input.source === 'schedule' ? 'schedule' : 'manual'

    const gate = this.options.beforeStart?.({ sourceSessionId, title, source })
    if (gate !== undefined && !gate.ok) {
      throw new AssistantTaskError(gate.message, 'budget')
    }

    const now = this.now()
    const id = `bgt_${randomUUID().replace(/-/gu, '').slice(0, 12)}`
    const initialTimeline: AssistantTaskTimelineEntry[] = [
      { at: now, elapsedSec: 0, text: '已接入后台任务队列，准备开始执行', state: 'running' },
    ]
    const task = this.persistReservedTask(gate, () => this.store.insertTask({
      idempotencyKey: input.idempotencyKey,
      id,
      sourceSessionId,
      sourceSessionTitle: normalizeSingleLine(input.sourceSessionTitle, 80) || '晓灵对话',
      title,
      goal,
      afterApproval: followUp(input.goal, input.afterApproval),
      source,
      scheduleId: input.scheduleId ?? null,
      episodeId: input.episodeId ?? null,
      originDeviceId: typeof input.originDeviceId === 'string' && input.originDeviceId.trim().length > 0 ? input.originDeviceId.trim() : null,
      originChannel: typeof input.originChannel === 'string' && input.originChannel.trim().length > 0 ? input.originChannel.trim() : null,
      status: 'queued',
      maxSteps: this.maxSteps,
      currentStepText: '已交由后台处理，正在准备执行…',
      coarsePhase: '准备开始',
      timeline: initialTimeline,
      sourceTurn: input.sourceTurn,
      now,
    }))

    if (task.id !== id) {
      if (gate?.ok && gate.release) this.runSideEffect(gate.release)
      return this.annotateView(task)
    }
    if (gate?.ok === true && gate.release !== undefined) {
      this.pendingReleases.set(id, gate.release)
    }

    // 通过微任务启动后台队列，确保调用方先写入「dispatched」卡片记录，再产生结果事件。
    queueMicrotask(() => {
      this.pumpQueue()
    })
    return this.annotateView(task)
  }

  cancel(id: string): AssistantTaskView {
    const current = this.get(id)
    if (current.status === 'done' || current.status === 'failed' || current.status === 'cancelled') {
      return current
    }
    const now = this.now()
    const timeline = appendTimeline(current.timeline, {
      at: now,
      elapsedSec: elapsedSecOf(current.startedAt, now),
      text: '你已取消这项后台任务',
      state: 'done',
    })
    const cancelled = this.store.updateTask(id, {
      status: 'cancelled',
      currentStepText: '已手动取消',
      coarsePhase: '已取消',
      timeline,
      completedAt: now,
      readAt: now,
    }, now)!
    this.cancelledIds.add(id)
    this.safeNotifySuperseded(id)
    if (current.status === 'queued') {
      const pendingRelease = this.pendingReleases.get(id)
      this.pendingReleases.delete(id)
      if (pendingRelease) this.runSideEffect(pendingRelease)
    }
    const active = this.activeRuns.get(id)
    if (active !== undefined) {
      this.activeRuns.delete(id)
      try {
        active.controller.abort(new Error('user-cancelled'))
      } catch {
        // 忽略中断清理异常
      }
    }
    this.reportOutcome(cancelled)
    return this.annotateView(cancelled)
  }

  retry(id: string): AssistantTaskView {
    if (this.stopped) throw new AssistantTaskError('后台任务服务当前不可用', 'unavailable')
    if (this.options.runWorker === undefined) throw new AssistantTaskError('后台执行通道尚未装配', 'unavailable')

    const current = this.get(id)
    if (current.status === 'waiting_approval' || this.options.hasUncertainAction?.(id)) throw new AssistantTaskError('请先处理确认卡或核对执行结果。', 'conflict')
    if (current.status === 'queued' || current.status === 'running') {
      throw new AssistantTaskError('这项任务还在运行中，不需要重试', 'conflict')
    }
    const gate = this.options.beforeStart?.({ sourceSessionId: current.sourceSessionId, title: current.title, source: current.source })
    if (gate !== undefined && !gate.ok) {
      throw new AssistantTaskError(gate.message, 'budget')
    }

    const now = this.now()
    const timeline = appendTimeline(current.timeline, {
      at: now,
      elapsedSec: 0,
      text: `第 ${current.attempt + 1} 次尝试：已重新加入后台队列`,
      state: 'running',
    })
    const updated = this.persistReservedTask(gate, () => this.store.updateTask(id, {
      status: 'queued',
      step: 0,
      currentStepText: '已重新加入队列，准备执行…',
      coarsePhase: '准备开始',
      errorFriendly: null,
      errorTech: null,
      startedAt: null,
      completedAt: null,
      readAt: null,
      attempt: current.attempt + 1,
      timeline,
    }, now))

    this.cancelledIds.delete(id)
    this.deferredNotices.delete(id)
    this.safeNotifySuperseded(id)
    if (gate?.ok === true && gate.release !== undefined) {
      this.pendingReleases.set(id, gate.release)
    }

    queueMicrotask(() => {
      this.pumpQueue()
    })
    return this.annotateView(updated)
  }

  /**
   * 晓灵步骤 2（C2 / C3 / C4）：给同一件后台事补充要求或修改方向：
   * - `queued`：直接把补充合并进待跑目标；
   * - `running`：同步更新目标并通过子助手步间插话（`agent.steer`）实时吸收新方向；
   * - `done`：刚跑完时自动基于上版摘要与文件起一轮轻续跑，不推倒重来；
   * - `failed` / `cancelled`：吸收新要求重新入队跑一次。
   */
  steerTask(input: {
    id: string
    sessionId: string
    instruction: string
    turn?: number | null
  }): {
    mode: 'queued-updated' | 'steered-running' | 'continued-after-done' | 'restarted'
    deliveredToLiveWorker: boolean
    task: AssistantTaskView
  } {
    if (this.stopped) throw new AssistantTaskError('后台任务服务当前不可用', 'unavailable')
    if (this.options.runWorker === undefined) throw new AssistantTaskError('后台执行通道尚未装配', 'unavailable')
    const id = input.id.trim()
    if (id.length === 0) throw new AssistantTaskError('需要指定要调整的后台任务编号', 'invalid')
    const instruction = normalizeMultiLine(input.instruction, 1000)
    if (instruction.length === 0) throw new AssistantTaskError('需要写清楚新的方向或补充要求', 'invalid')

    const current = this.get(id)
    if (current.sourceSessionId !== input.sessionId) {
      throw new AssistantTaskError('只能调整当前对话里的后台任务', 'not_found')
    }
    const now = this.now()

    if (this.options.hasUncertainAction?.(id)) {
      throw new AssistantTaskError('操作正在执行或结果未知，请先核对邮箱。', 'conflict')
    }
    const approval = this.store.taskApproval(id)!
    // 只有主人改掉待审批草稿，或明确要求另一次外部操作，才开启新动作。普通追问沿用原限制。
    const newAction = current.status === 'waiting_approval' || requestsNewMailAction(instruction)
    const actionPatch = newAction
      ? { actionNo: approval.actionNo + 1, approvalPhase: 'open' as const, afterApproval: followUp(instruction) }
      : { afterApproval: followUp(instruction) || approval.afterApproval }
    if (current.status === 'queued') {
      const nextGoal = appendGoal(current.goal, '【用户最新补充/方向调整】' + instruction)
      const timeline = appendTimeline(current.timeline, {
        at: now,
        elapsedSec: 0,
        text: `已合并用户新要求：${normalizeSingleLine(instruction, 48)}`,
        state: 'running',
      })
      const updated = this.store.updateTask(id, { goal: nextGoal, ...actionPatch, timeline }, now)!
      return { mode: 'queued-updated', deliveredToLiveWorker: true, task: this.annotateView(updated) }
    }

    if (current.status === 'waiting_approval' || (current.status === 'running' && newAction && approval.approvalPhase !== 'open')) {
      this.safeNotifySuperseded(id)
      const waiting = current.status === 'waiting_approval'
      if (!waiting) {
        const active = this.activeRuns.get(id)
        this.activeRuns.delete(id)
        active?.controller.abort(new Error('new-mail-action'))
      }
      const nextGoal = appendGoal(current.goal, (waiting ? '【用户修改方向（原审批已作废）】' : '【用户新增独立操作】') + instruction)
      const timeline = appendTimeline(current.timeline, {
        at: now,
        elapsedSec: 0,
        text: `已按新要求重跑：${normalizeSingleLine(instruction, 44)}`,
        state: 'running',
      })
      const updated = this.store.updateTask(id, {
        goal: nextGoal,
        ...actionPatch,
        status: 'queued',
        step: 0,
        currentStepText: '已按新方向重新加入队列…',
        coarsePhase: '准备开始',
        startedAt: null,
        completedAt: null,
        readAt: null,
        attempt: current.attempt + 1,
        timeline,
      }, now)!
      queueMicrotask(() => {
        this.pumpQueue()
      })
      return { mode: 'restarted', deliveredToLiveWorker: true, task: this.annotateView(updated) }
    }

    if (current.status === 'running') {
      this.safeNotifySuperseded(id)
      const nextGoal = appendGoal(current.goal, '【运行中方向调整】' + instruction)
      const timeline = appendTimeline(current.timeline, {
        at: now,
        elapsedSec: elapsedSecOf(current.startedAt, now),
        text: `已记录中途新要求：${normalizeSingleLine(instruction, 48)}`,
        state: 'running',
      })
      const updated = this.store.updateTask(id, { goal: nextGoal, ...actionPatch, timeline }, now)!
      const active = this.activeRuns.get(id)
      const deliveredToLiveWorker = active?.steer !== undefined ? active.steer(instruction) : false
      return { mode: 'steered-running', deliveredToLiveWorker, task: this.annotateView(updated) }
    }

    if (current.status === 'done') {
      const gate = this.options.beforeStart?.({ sourceSessionId: current.sourceSessionId, title: current.title, source: current.source })
      if (gate !== undefined && !gate.ok) {
        throw new AssistantTaskError(gate.message, 'budget')
      }
      const prevFiles = current.files.length > 0
        ? `\n已生成文件：${current.files.map((f) => `${f.name}（fileId=${f.id}）`).join('、')}`
        : ''
      const prevDigest = current.summary.length > 0 ? `\n上一轮结论摘要：${current.summary}` : ''
      const nextGoal = appendGoal(current.goal + prevDigest + prevFiles, '【用户追问/顺延新要求（请在既有成果基础上继续补充，不必推倒重来）】' + instruction)
      const timeline = appendTimeline(current.timeline, {
        at: now,
        elapsedSec: 0,
        text: `按新要求顺延续跑：${normalizeSingleLine(instruction, 48)}`,
        state: 'running',
      })
      const updated = this.persistReservedTask(gate, () => this.store.updateTask(id, {
        goal: nextGoal,
        ...actionPatch,
        status: 'queued',
        step: 0,
        currentStepText: '正在按新要求接着补充…',
        coarsePhase: '准备开始',
        errorFriendly: null,
        errorTech: null,
        startedAt: null,
        completedAt: null,
        readAt: null,
        attempt: current.attempt + 1,
        timeline,
      }, now))
      this.cancelledIds.delete(id)
      this.deferredNotices.delete(id)
      if (gate?.ok === true && gate.release !== undefined) {
        this.pendingReleases.set(id, gate.release)
      }
      queueMicrotask(() => {
        this.pumpQueue()
      })
      return { mode: 'continued-after-done', deliveredToLiveWorker: true, task: this.annotateView(updated) }
    }

    const gate = this.options.beforeStart?.({ sourceSessionId: current.sourceSessionId, title: current.title, source: current.source })
    if (gate !== undefined && !gate.ok) {
      throw new AssistantTaskError(gate.message, 'budget')
    }
    const nextGoal = appendGoal(current.goal, '【用户调整后重跑】' + instruction)
    const timeline = appendTimeline(current.timeline, {
      at: now,
      elapsedSec: 0,
      text: `按新方向重新入队：${normalizeSingleLine(instruction, 48)}`,
      state: 'running',
    })
    const updated = this.persistReservedTask(gate, () => this.store.updateTask(id, {
      goal: nextGoal,
      ...actionPatch,
      status: 'queued',
      step: 0,
      currentStepText: '已按新方向重新加入队列…',
      coarsePhase: '准备开始',
      errorFriendly: null,
      errorTech: null,
      startedAt: null,
      completedAt: null,
      readAt: null,
      attempt: current.attempt + 1,
      timeline,
    }, now))
    this.cancelledIds.delete(id)
    this.deferredNotices.delete(id)
    if (gate?.ok === true && gate.release !== undefined) {
      this.pendingReleases.set(id, gate.release)
    }
    queueMicrotask(() => {
      this.pumpQueue()
    })
    return { mode: 'restarted', deliveredToLiveWorker: true, task: this.annotateView(updated) }
  }

  private countActiveManualRuns(): number {
    let count = 0
    for (const entry of this.activeRuns.values()) {
      if (entry.source === 'manual') count += 1
    }
    return count
  }

  private pumpQueue(): void {
    const runWorker = this.options.runWorker
    if (this.stopped || !runWorker) return
    try {
      // 定时任务独立执行。手动任务仅在执行器运行期间占用并发名额。
      for (const source of ['schedule', 'manual'] as const) {
        while (!this.stopped && (source === 'schedule' || this.countActiveManualRuns() < this.maxConcurrency)) {
          const next = this.store.nextQueuedTask(source)
          if (!next) break
          // 先同步写入运行态，成功后才接管预占、计时器和并发名额。
          // 持久化异常时退出本轮，保留排队记录与预占，避免重复取同一项。
          const startedAt = this.now()
          const claimed = this.store.updateTask(next.id, {
            status: 'running',
            startedAt,
            currentStepText: '正在检索并整理所需资料…',
            coarsePhase: '正在查资料与整理',
            timeline: appendTimeline(next.timeline, {
              at: startedAt,
              elapsedSec: 0,
              text: '后台助手已接手，开始多步分析',
              state: 'running',
            }),
          }, startedAt)
          if (!claimed) throw new AssistantTaskError('后台任务启动失败', 'unavailable')
          const release = this.pendingReleases.get(next.id)
          this.pendingReleases.delete(next.id)
          void this.runTask(claimed, startedAt, runWorker, release).catch(error => this.reportError(error))
        }
      }
    } catch (error) {
      this.reportError(error)
    }
  }

  private async runTask(
    initial: AssistantTaskView,
    startedAt: number,
    runWorker: NonNullable<AssistantTasksServiceOptions['runWorker']>,
    releaseReservation?: () => void,
  ): Promise<void> {
    const controller = new AbortController()
    const runEntry: ActiveRunEntry = {
      controller,
      source: initial.source,
      attempt: initial.attempt,
    }
    this.activeRuns.set(initial.id, runEntry)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('background-task-timeout'))
    }, this.timeoutMs)
    timer.unref?.()

    let modelInvoked = false
    const workerSessionId = `bgt-${initial.id}-${initial.attempt}`
    let slotReleased = false
    const releaseSlot = () => {
      if (slotReleased) return
      slotReleased = true
      clearTimeout(timer)
      if (this.activeRuns.get(initial.id) === runEntry) this.activeRuns.delete(initial.id)
      if (!this.stopped) queueMicrotask(() => this.pumpQueue())
    }

    const collectedFiles: SessionFileView[] = [...initial.files]

    const runningTask = (allowTimeout = false): AssistantTaskView | undefined => {
      if (this.stopped || this.activeRuns.get(initial.id) !== runEntry || this.cancelledIds.has(initial.id)) return
      if (controller.signal.aborted && !(allowTimeout && timedOut)) return
      const latest = this.store.getTask(initial.id)
      if (latest?.attempt === initial.attempt && latest.status === 'running') return latest
    }

    try {
      const worker = runWorker({
        taskId: initial.id,
        workerSessionId,
        research: {
          startedAt, timeoutMs: this.timeoutMs, now: this.nowFn,
          budget: typeof this.options.researchBudget === 'function'
            ? this.options.researchBudget(initial)
            : this.options.researchBudget,
        },
        attempt: initial.attempt,
        source: initial.source,
        scheduleId: initial.scheduleId,
        episodeId: initial.episodeId,
        sourceSessionId: initial.sourceSessionId,
        sourceSessionTitle: initial.sourceSessionTitle,
        title: initial.title,
        goal: initial.goal,
        readOnlyFinish: this.store.taskApproval(initial.id)?.approvalPhase !== 'open',
        maxSteps: initial.maxSteps,
        signal: controller.signal,
        onModelInvoked: () => {
          modelInvoked = true
        },
        registerSteer: (fn) => {
          if (this.activeRuns.get(initial.id) === runEntry) {
            runEntry.steer = fn
          }
        },
        onProgress: ({ step, currentStepText, coarsePhase, modelLabel }) => {
          const cur = runningTask()
          if (!cur) return
          const now = this.now()
          const nextStep = step !== undefined ? Math.min(cur.maxSteps, Math.max(cur.step, step)) : cur.step
          const lastText = cur.timeline.at(-1)?.text
          const nextTimeline = lastText === currentStepText
            ? cur.timeline
            : appendTimeline(cur.timeline, {
                at: now,
                elapsedSec: elapsedSecOf(startedAt, now),
                text: currentStepText,
                state: 'running',
              })
          this.store.updateTask(initial.id, {
            step: nextStep,
            currentStepText,
            ...(coarsePhase === undefined ? {} : { coarsePhase }),
            ...(modelLabel === undefined ? {} : { modelLabel }),
            timeline: nextTimeline,
          }, now)
        },
        onFileCreated: (file) => {
          if (!runningTask()) return
          const existingIdx = collectedFiles.findIndex((item) => item.id === file.id)
          if (existingIdx >= 0) collectedFiles[existingIdx] = file
          else collectedFiles.push(file)
          this.store.updateTask(initial.id, { files: collectedFiles }, this.now())
        },
        setModelLabel: (label) => {
          if (!runningTask()) return
          this.store.updateTask(initial.id, { modelLabel: label }, this.now())
        },
      })
      const result = await waitForWorker(worker, controller.signal)
      clearTimeout(timer)
      if (result.modelInvoked === true) {
        modelInvoked = true
      }

      controller.signal.throwIfAborted()
      const cur = runningTask()
      if (!cur) {
        // 朋友版额度守卫：一旦实际调用过大模型，取消不退回轮次。
        if (!modelInvoked && releaseReservation) this.runSideEffect(releaseReservation)
        return
      }

      const parsed = parseBackgroundTaskReport(result.text)
      if (parsed.fullReport.length === 0) {
        throw new Error('后台任务没有生成任何答复内容')
      }

      const completedAt = this.now()
      const timeline = appendTimeline(cur.timeline, {
        at: completedAt,
        elapsedSec: elapsedSecOf(startedAt, completedAt),
        text: collectedFiles.length > 0
          ? `已完成整理并生成 ${collectedFiles.length} 份文件`
          : '已完成整理并输出核心结论',
        state: 'done',
      })
      const saved = this.store.updateTask(initial.id, {
        status: 'done',
        ...(this.store.taskApproval(initial.id)?.approvalPhase === 'readonly' ? { approvalPhase: 'closed' } : {}),
        currentStepText: '已完成',
        coarsePhase: '已完成',
        ...(result.modelLabel === undefined ? {} : { modelLabel: result.modelLabel }),
        summary: parsed.summary,
        bullets: parsed.bullets,
        fullReport: parsed.fullReport,
        files: collectedFiles,
        timeline,
        completedAt,
        readAt: null,
      }, completedAt)!

      releaseSlot()
      await this.emitOrDeferResultNotice(saved, completedAt - startedAt)
      await this.reportCurrentCompletion(saved)
    } catch (error) {
      if (slotReleased) {
        this.reportError(error)
        return
      }
      clearTimeout(timer)
      if (!modelInvoked && releaseReservation) this.runSideEffect(releaseReservation)
      const cur = runningTask(true)
      if (!cur) return
      const completedAt = this.now()
      const { friendly, tech } = classifyFailure(error, timedOut)
      const timeline = appendTimeline(cur.timeline, {
        at: completedAt,
        elapsedSec: elapsedSecOf(startedAt, completedAt),
        text: friendly,
        state: 'failed',
      })
      const failedView = this.store.updateTask(initial.id, {
        status: 'failed',
        currentStepText: friendly,
        coarsePhase: '未完成',
        timeline,
        errorFriendly: friendly,
        errorTech: tech,
        completedAt,
        readAt: null,
      }, completedAt)!

      releaseSlot()
      await this.emitOrDeferResultNotice(failedView, completedAt - startedAt)
    } finally {
      releaseSlot()
    }
  }

  private reportOutcome(task: AssistantTaskView) {
    const report = this.options.onDispatchOutcome
    if (!report) return
    this.runSideEffect(() => {
      const key = this.store.idempotencyKey(task.id)
      if (key) return report(key, {
        status: task.status === 'done' ? 'completed' : 'failed',
        detail: task.errorFriendly ?? (task.status === 'cancelled' ? '已取消' : task.summary),
      })
    })
  }

  private async emitOrDeferResultNotice(task: AssistantTaskView, elapsedMs: number): Promise<void> {
    this.reportOutcome(task)
    if (this.options.appendSourceNotice === undefined) return
    const payload: AssistantTaskNoticePayload = {
      kind: 'result',
      taskId: task.id,
      source: task.source,
      scheduleId: task.scheduleId,
      originDeviceId: task.originDeviceId,
      originChannel: task.originChannel,
      title: task.title,
      turn: task.sourceTurn,
      createdAt: task.completedAt ?? this.now(),
      status: task.status === 'done' ? 'done' : 'failed',
      summary: task.summary,
      bullets: task.bullets,
      files: task.files,
      step: task.step,
      maxSteps: task.maxSteps,
      elapsedMs: Math.max(0, elapsedMs),
      completedAt: task.completedAt ?? this.now(),
      errorFriendly: task.errorFriendly,
      errorTech: task.errorTech,
    }
    // D2 遵循 B1：若此时前台主对话正在流式回复，先暂存，等当前这句打完再插卡弹条。
    if (this.options.isForegroundBusy?.(task.sourceSessionId) === true) {
      const pending = this.deferredNotices.get(task.id)
      if (pending === undefined || pending.attempt < task.attempt) {
        this.deferredNotices.set(task.id, {
          taskId: task.id, attempt: task.attempt, sourceSessionId: task.sourceSessionId, payload,
        })
      }
      return
    }
    await this.deliverResultNotice(task, payload)
  }

  private async deliverResultNotice(task: AssistantTaskView, payload: AssistantTaskNoticePayload): Promise<void> {
    if (this.options.appendSourceNotice !== undefined) {
      try {
        await this.options.appendSourceNotice(task.sourceSessionId, payload)
      } catch (error) {
        this.reportError(error)
      }
    }
    if (!this.stopped && this.options.onResultNoticeDelivered !== undefined) {
      try {
        // 写入会话可能跨越一次重试，不能再推送已被替换的旧结果。
        if (this.store.getTask(task.id)?.attempt !== task.attempt) return
        await this.options.onResultNoticeDelivered(task, payload)
      } catch (error) {
        this.reportError(error)
      }
    }
  }

  /** 前台当前回复彻底落定后冲刷暂存的后台完成卡片（保证不截断也不半路抢眼）。 */
  async flushDeferredNotices(sourceSessionId: string): Promise<void> {
    // 退让一轮微任务：避免从 session/event('turn/end') 监听里同步调用时重入 session.append。
    await Promise.resolve()
    if (this.options.isForegroundBusy?.(sourceSessionId) === true) return
    for (const item of [...this.deferredNotices.values()]) {
      if (item.sourceSessionId !== sourceSessionId || this.deferredNotices.get(item.taskId) !== item) continue
      if (this.options.isForegroundBusy?.(sourceSessionId) === true) break
      this.deferredNotices.delete(item.taskId)
      const task = this.store.getTask(item.taskId)
      if (task === undefined || task.attempt !== item.attempt) continue
      await this.deliverResultNotice({ ...task, attempt: item.attempt }, item.payload)
    }
  }

  // ───────────────────────── 模型工具端口 ─────────────────────────

  async executeTool(
    name: string,
    args: Record<string, unknown>,
    context: {
      sessionId: string
      sessionTitle: string
      turn: number | null
      originDeviceId?: string | null
      originChannel?: string | null
    },
  ): Promise<AssistantTaskToolResult> {
    try {
      switch (name) {
        case 'start_background_task': {
          const title = typeof args.title === 'string' ? args.title : ''
          const goal = typeof args.goal === 'string' ? args.goal : ''
          const episodeId = typeof args.episodeId === 'string' && args.episodeId.trim().length > 0 ? args.episodeId.trim() : null
          const view = this.dispatch({
            sourceSessionId: context.sessionId,
            sourceSessionTitle: context.sessionTitle,
            title,
            goal,
            afterApproval: typeof args.afterApproval === 'string' ? args.afterApproval : undefined,
            episodeId,
            originDeviceId: context.originDeviceId ?? null,
            originChannel: context.originChannel ?? null,
            sourceTurn: context.turn,
          })
          return {
            receipt: { sessionId: view.sourceSessionId, turn: view.sourceTurn, taskId: view.id, title: view.title, operation: 'start' },
            text: `后台任务《${view.title}》（编号 ${view.id}）已入队。请勿重复派发或继续搜索。`,
            notice: {
              kind: 'dispatched',
              taskId: view.id,
              source: view.source,
              scheduleId: view.scheduleId,
              originDeviceId: view.originDeviceId,
              originChannel: view.originChannel,
              title: view.title,
              goal: view.goal,
              turn: context.turn,
              createdAt: view.createdAt,
            },
          }
        }
        case 'steer_background_task': {
          const id = typeof args.id === 'string' ? args.id : ''
          const instruction = typeof args.instruction === 'string' ? args.instruction : ''
          const res = this.steerTask({
            id,
            sessionId: context.sessionId,
            instruction,
            turn: context.turn,
          })
          const receipt: TaskDispatchReceipt = {
            sessionId: res.task.sourceSessionId, turn: context.turn, taskId: res.task.id, title: res.task.title,
            operation: 'steer', mode: res.mode, deliveredToLiveWorker: res.deliveredToLiveWorker,
          }
          return {
            receipt,
            text: `任务《${res.task.title}》（${res.task.id}）` + (
              !res.deliveredToLiveWorker ? '已记录要求，但未送达正在运行的助手。'
                : res.mode === 'queued-updated' ? '已更新排队目标。'
                : res.mode === 'steered-running' ? '已送达新要求。'
                : '已按新要求重新启动。'
            ),
          }
        }
        case 'list_background_tasks': {
          const list = this.listBySession(context.sessionId, 10)
          if (list.length === 0) return { text: '当前对话还没有派过后台任务。' }
          const lines = list.map((item) => {
            const filePart = item.files.length > 0 ? `；文件：${item.files.map((f) => f.name).join('、')}` : ''
            const stateDesc = item.status === 'done' || item.status === 'failed' || item.status === 'cancelled'
              ? item.coarsePhase
              : item.coarsePhase || '正在查资料与整理'
            return `- [${item.id}] ${item.title}（${stateDesc}${filePart}）`
          })
          return { text: `当前对话的后台任务：\n${lines.join('\n')}` }
        }
        case 'get_background_task': {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (id.length === 0) return { text: '请传入任务编号 id（可先调 list_background_tasks 查看）。' }
          const task = this.get(id)
          if (task.sourceSessionId !== context.sessionId) {
            return { text: '没有找到属于当前对话的后台任务，请先用 list_background_tasks 查看本对话的任务编号。' }
          }
          if (task.status === 'done') {
            const filesText = task.files.length > 0
              ? `\n生成文件：\n${task.files.map((f) => `- ${f.name}（fileId=${f.id}, format=${f.format}）`).join('\n')}`
              : ''
            return {
              text: `任务《${task.title}》已完成（耗时 ${Math.round(((task.completedAt ?? task.updatedAt) - (task.startedAt ?? task.createdAt)) / 1000)} 秒）。\n结论正文：\n${task.fullReport}${filesText}`,
            }
          }
          if (task.status === 'failed') {
            return { text: `任务《${task.title}》未完成：${task.errorFriendly ?? task.coarsePhase}` }
          }
          return { text: `任务《${task.title}》当前进展：${task.coarsePhase}（对外回答请只说概括进度，不要报具体步数、工具名或底层搜索词）。` }
        }
        case 'cancel_background_task': {
          const id = typeof args.id === 'string' ? args.id.trim() : ''
          if (id.length === 0) return { text: '请传入要取消的任务编号 id。' }
          const target = this.get(id)
          if (target.sourceSessionId !== context.sessionId) {
            return { text: '只能取消当前对话发起的后台任务。' }
          }
          const view = this.cancel(id)
          return { text: `已取消后台任务《${view.title}》（${view.id}）。` }
        }
        default:
          return { text: `未知后台任务工具：${name}` }
      }
    } catch (error) {
      if (error instanceof AssistantTaskError) return { text: `没有成功：${error.message}` }
      throw error
    }
  }

  /**
   * 仅在最新用户消息末尾附当前会话的排队、运行和待审批任务，最多十条。
   * 无活跃任务时不添加内容，静态系统提示保持不变。
   */
  buildActiveTasksTailSnapshot(sessionId: string): string {
    const active = this.store.listActiveTasksBySession(sessionId, 10)
    if (active.length === 0) return ''
    const lines = active.map((item) => `- [${item.id}] ${item.title}（${item.coarsePhase}）`)
    return [
      '【当前后台正在处理的任务（只含概括阶段；同主题补充请调 steer_background_task，绝不重开相似任务）】',
      ...lines,
    ].join('\n')
  }

  /** 兼容保留，不再注入静态系统提示词顶部（改由 buildActiveTasksTailSnapshot 贴进最新消息末尾）。 */
  buildRecentTasksPromptSection(sessionId: string): string {
    const items = this.listBySession(sessionId, 5)
    if (items.length === 0) return ''
    const lines = items.map((item) => {
      const fileLabel = item.files.length > 0 ? ` · 文件：${item.files.map((f) => f.name).join('、')}` : ''
      return `- [${item.id}] ${item.title}（${item.coarsePhase}${fileLabel}）`
    })
    return ['本对话近期后台任务（追问已完成详情可调 get_background_task）：', ...lines].join('\n')
  }
}
