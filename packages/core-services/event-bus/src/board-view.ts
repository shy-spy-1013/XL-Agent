import type {
  BoardResponse,
  DecisionCenterResponse,
  DecisionCounts,
  DecisionItem,
  DecisionKind,
  QuestionView,
  TaskCard,
  TaskDetailAudit,
  TaskDetailResponse,
  UsageView,
} from './board-contract.ts'
import type {
  AuditRecordRow,
  CheckpointRecord,
  DegradationLogRecord,
  QuestionRecordRow,
  RunRecord,
  StepRecord,
  TaskRecord,
  UsageTotalsRecord,
  VerifierResultRecord,
} from '@personal/persistence'
import { isScheduleRelatedTask, scheduleTaskCardFieldsOf } from './schedule-contract.ts'


/** `sumUsageByTaskRecord` 的四桶 + mark 推导（任务卡 §4 口径）。 */
export function usageMarkOf(totals: UsageTotalsRecord): UsageView['mark'] {
  if (totals.entryCount === 0) return 'unavailable'
  if (totals.unavailableEntries > 0) return 'unavailable'
  if (totals.estimatedEntries > 0) return 'estimated'
  return 'exact'
}

export function usageViewOf(totals: UsageTotalsRecord): UsageView {
  return {
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cachedTokens: totals.cachedTokens,
    reasoningTokens: totals.reasoningTokens,
    totalTokens: totals.totalTokens,
    mark: usageMarkOf(totals),
    unavailableEntries: totals.unavailableEntries,
    estimatedEntries: totals.estimatedEntries,
    entryCount: totals.entryCount,
  }
}

const ZERO_USAGE: UsageTotalsRecord = {
  inputTokens: 0,
  outputTokens: 0,
  cachedTokens: 0,
  reasoningTokens: 0,
  totalTokens: 0,
  entryCount: 0,
  unavailableEntries: 0,
  estimatedEntries: 0,
}

function statusOf(task: TaskRecord): string {
  const status = task.status.toUpperCase()
  switch (status) {
    case 'PENDING':
    case 'RUNNING':
    case 'WAITING_HUMAN':
    case 'SCHEDULED_POLL':
    case 'SCHEDULED_ONCE':
    case 'FAILED_HALT':
    case 'COMPLETED':
    case 'CANCELLING':
    case 'CANCELLED':
      return status
    default:
      throw new Error(`任务 ${task.id} 的状态 ${JSON.stringify(task.status)} 不在九状态枚举内（库被绕过领域层写过）`)
  }
}

function scheduleKindOf(task: TaskRecord): TaskCard['scheduleKind'] {
  const status = statusOf(task)
  if (status !== 'SCHEDULED_ONCE' && status !== 'SCHEDULED_POLL') return null
  const kind = (task.scheduleKind ?? '').toUpperCase()
  if (kind === 'ONCE' || kind === 'POLL' || kind === 'CRON') {
    if (status === 'SCHEDULED_ONCE' && kind !== 'ONCE') {
      throw new Error(`任务 ${task.id} 状态 SCHEDULED_ONCE 与 schedule_kind=${kind} 冲突`)
    }
    if (status === 'SCHEDULED_POLL' && kind === 'ONCE') {
      throw new Error(`任务 ${task.id} 状态 SCHEDULED_POLL 与 schedule_kind=ONCE 冲突`)
    }
    return kind
  }
  return status === 'SCHEDULED_ONCE' ? 'ONCE' : 'POLL'
}

export function taskCardOf(
  task: TaskRecord,
  options: { hasBlockingQuestion: boolean; usage?: UsageTotalsRecord },
): TaskCard {
  return {
    taskId: task.id,
    title: task.title,
    status: statusOf(task),
    scheduleKind: scheduleKindOf(task),
    updatedAt: task.updatedAt,
    hasBlockingQuestion: options.hasBlockingQuestion,
    usage: usageViewOf(options.usage ?? ZERO_USAGE),
    interactionMode: task.interactionMode,
    taskVersion: task.taskVersion,
    ...(isScheduleRelatedTask(task) ? scheduleTaskCardFieldsOf(task) : {}),
  }
}

/** 问题行 → 问题卡（全字段 + 由服务端算好的剩余秒数）。 */
export function questionViewOf(
  question: QuestionRecordRow,
  options: { now: number; taskTitle: string; taskVersion: number },
): QuestionView {
  const remainingSeconds = question.expiresAt === null
    ? null
    : Math.max(0, Math.ceil((question.expiresAt - options.now) / 1000))
  return {
    questionId: question.questionId,
    taskId: question.taskId,
    taskTitle: options.taskTitle,
    taskVersion: options.taskVersion,
    runId: question.runId,
    prompt: question.prompt,
    context: question.context,
    whyNow: question.whyNow,
    decisionImpact: question.decisionImpact,
    verificationAttempted: question.verificationAttempted,
    fallbackIfUnanswered: question.fallbackIfUnanswered,
    kind: question.kind,
    options: question.options,
    recommendedOptionIds: question.recommendedOptionIds,
    recommendationReason: question.recommendationReason,
    allowCustom: question.allowCustom,
    blocking: question.blocking,
    status: question.status,
    expiresAt: question.expiresAt,
    remainingSeconds,
    timeoutAction: question.timeoutAction,
    createdAt: question.createdAt,
  }
}

/** 计数（`total` = 条目数；`byKind` 七键永远齐全，零也出现）。 */
export function countDecisions(items: readonly DecisionItem[]): DecisionCounts {
  const byKind: Record<DecisionKind, number> = {
    question: 0,
    plan: 0,
    authorization: 0,
    verification: 0,
    paused: 0,
    memory: 0,
    evidence: 0,
  }
  for (const item of items) byKind[item.kind] += 1
  return { total: items.length, byKind }
}

export interface BoardInput {
  tasks: readonly TaskRecord[]
  /**
   * 不在 `tasks` 里、但被 OPEN 问题关联的任务行（F1）：
   * 任务列表可能被 `BOARD_LIST_LIMIT` 截断，问题卡仍必须带**真实 taskVersion**，
   * 否则前端拿 0 去回答会永远 EXIT_STALE_VERSION。调用方只读补查后传进来。
   */
  relatedTasks?: readonly TaskRecord[]
  questions: readonly QuestionRecordRow[]
  usageByTask: ReadonlyMap<string, UsageTotalsRecord>
  decisionCenter?: DecisionCenterResponse
  /** 聚合时刻（毫秒）；缺省 0 只为让纯函数测试不依赖真实时钟。 */
  now?: number
  listLimit?: number
}

/**
 * 五列 + 取消态 + 决策中心的唯一折叠。
 *
 * 列分类（任务卡默认假设 4）：PENDING 与 RUNNING 都算「进行中」（未完成在跑）；
 * WAITING_HUMAN / SCHEDULED_* / FAILED_HALT / COMPLETED 各归其列；
 * CANCELLING / CANCELLED 走过滤器（默认不显示）。
 */
export function buildBoard(input: BoardInput): BoardResponse {
  const now = input.now ?? 0
  const listLimit = input.listLimit ?? input.tasks.length
  const openQuestions = input.questions.filter((question) => question.status.toUpperCase() === 'OPEN')
  // 列表被截断时，问题关联的任务通过 relatedTasks 补进来（只用于问题卡与高亮判据，不生成列卡片）。
  const taskById = new Map(
    [...input.tasks, ...(input.relatedTasks ?? [])].map((task) => [task.id, task]),
  )

  /** 任务 → 是否有 blocking OPEN 问题（高亮与决策中心的共同判据）。 */
  const blockingTaskIds = new Set(
    openQuestions.filter((question) => question.blocking).map((question) => question.taskId),
  )

  const columns: BoardResponse['columns'] = {
    running: [],
    waitingHuman: [],
    scheduled: [],
    failedHalt: [],
    completed: [],
  }
  const cancelling: TaskCard[] = []
  const cancelled: TaskCard[] = []
  const pendingApprovals: TaskCard[] = []

  for (const task of input.tasks) {
    const status = statusOf(task)
    const usage = input.usageByTask.get(task.id)
    const card = taskCardOf(task, {
      hasBlockingQuestion: blockingTaskIds.has(task.id),
      ...(usage === undefined ? {} : { usage }),
    })
    switch (status) {
      case 'PENDING':
      case 'RUNNING':
        columns.running.push(card)
        break
      case 'WAITING_HUMAN':
        columns.waitingHuman.push(card)
        break
      case 'SCHEDULED_POLL':
      case 'SCHEDULED_ONCE':
        columns.scheduled.push(card)
        break
      case 'FAILED_HALT':
        columns.failedHalt.push(card)
        break
      case 'COMPLETED':
        columns.completed.push(card)
        break
      case 'CANCELLING':
        cancelling.push(card)
        break
      case 'CANCELLED':
        cancelled.push(card)
        break
    }
    if (
      task.interactionMode.toUpperCase() === 'PLAN'
      && status !== 'COMPLETED'
      && status !== 'CANCELLED'
      // F2：取消中的任务不再渲染批准入口（批准「正在取消」的任务语义自相矛盾）。
      && status !== 'CANCELLING'
    ) {
      pendingApprovals.push(card)
    }
  }

  const byUpdatedDesc = (left: TaskCard, right: TaskCard): number =>
    right.updatedAt - left.updatedAt || left.taskId.localeCompare(right.taskId)
  for (const list of [columns.running, columns.waitingHuman, columns.scheduled, columns.failedHalt, columns.completed, cancelling, cancelled, pendingApprovals]) {
    list.sort(byUpdatedDesc)
  }

  const openQuestionViews = openQuestions
    .map((question) => {
      const task = taskById.get(question.taskId)
      return questionViewOf(question, {
        now,
        taskTitle: task?.title ?? question.taskId,
        taskVersion: task?.taskVersion ?? 0,
      })
    })
    .sort((left, right) => left.createdAt - right.createdAt || left.questionId.localeCompare(right.questionId))

  const decisionItems: DecisionItem[] = input.decisionCenter?.items ?? [
    ...openQuestionViews.map((question): DecisionItem => ({
      id: `question:${question.questionId}`,
      kind: 'question',
      taskId: question.taskId,
      // 兼容路径没有会话映射：null 是诚实值（不冒充某个会话）。
      sessionId: null,
      taskVersion: question.taskVersion,
      status: 'OPEN',
      createdAt: question.createdAt,
      summary: question.prompt,
      question,
    })),
    ...pendingApprovals.map((card): DecisionItem => ({
      id: `plan:${card.taskId}`,
      kind: 'plan',
      taskId: card.taskId,
      sessionId: null,
      taskVersion: card.taskVersion,
      status: 'OPEN',
      createdAt: card.updatedAt,
      summary: `计划待批准：${card.title}`,
      plan: card,
    })),
  ]
  const decisionCounts = input.decisionCenter?.counts ?? countDecisions(decisionItems)

  return {
    generatedAt: now,
    columns,
    cancelling,
    cancelled,
    decisionCenter: {
      openQuestions: openQuestionViews,
      pendingApprovals,
      items: decisionItems,
      counts: decisionCounts,
    },
    limits: { listLimit },
  }
}

export interface TaskDetailInput {
  task: TaskRecord
  steps: readonly StepRecord[]
  runs: readonly RunRecord[]
  verifierResults: readonly VerifierResultRecord[]
  degradations: readonly DegradationLogRecord[]
  usageTotals: UsageTotalsRecord
  audits: readonly AuditRecordRow[]
  questions: readonly QuestionRecordRow[]
  checkpoints: readonly CheckpointRecord[]
  now?: number
}

/** 抽屉全量证据的折叠（bus/taskDetail 的唯一投影）。 */
export function buildTaskDetail(input: TaskDetailInput): TaskDetailResponse {
  const now = input.now ?? 0
  const audits: TaskDetailAudit[] = input.audits.map((audit) => ({
    id: audit.id,
    runId: audit.runId,
    toolCallId: audit.toolCallId,
    argv: audit.argv,
    cwd: audit.cwd,
    verdict: audit.verdict,
    rule: audit.rule,
    action: audit.action,
    exitCode: audit.exitCode,
    durationMs: audit.durationMs,
    decisionPath: audit.decisionPath,
    startedAt: audit.startedAt,
    stdout: audit.stdout,
    stderr: audit.stderr,
    truncated: audit.truncated,
  }))

  return {
    task: {
      taskId: input.task.id,
      title: input.task.title,
      objective: input.task.objective,
      status: statusOf(input.task),
      createdAt: input.task.createdAt,
      updatedAt: input.task.updatedAt,
      taskVersion: input.task.taskVersion,
      contractVersion: input.task.contractVersion,
      planVersion: input.task.planVersion,
      interactionMode: input.task.interactionMode,
      approvedPlanVersion: input.task.approvedPlanVersion,
      approvedContractVersion: input.task.approvedContractVersion,
      approvedAt: input.task.approvedAt,
      scheduleKind: input.task.scheduleKind,
      cancellingSince: input.task.cancellingSince,
      ...scheduleTaskCardFieldsOf(input.task),
    },
    steps: input.steps.map((step) => ({
      stepId: step.id,
      title: step.title,
      status: step.status,
      ordinal: step.ordinal,
      verifier: step.verifier,
      activeRunId: step.activeRunId,
      summary: step.summary,
      updatedAt: step.updatedAt,
    })),
    runs: input.runs.map((run) => ({
      runId: run.id,
      stepId: run.stepId,
      attempt: run.attempt,
      status: run.status,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
      error: run.error,
    })),
    verifierResults: input.verifierResults.map((result) => ({
      id: result.id,
      stepId: result.stepId,
      verifierType: result.verifierType,
      status: result.status,
      evidence: result.evidence,
      createdAt: result.createdAt,
    })),
    degradations: input.degradations.map((degradation) => ({
      id: degradation.id,
      runId: degradation.runId,
      fromProvider: degradation.fromProvider,
      fromModel: degradation.fromModel,
      toProvider: degradation.toProvider,
      toModel: degradation.toModel,
      reasonCode: degradation.reasonCode,
      note: degradation.note,
      createdAt: degradation.createdAt,
    })),
    usageTotals: usageViewOf(input.usageTotals),
    audits,
    questions: input.questions.map((question) =>
      questionViewOf(question, {
        now,
        taskTitle: input.task.title,
        taskVersion: input.task.taskVersion,
      }),
    ),
    checkpoints: input.checkpoints.map((checkpoint) => ({
      id: checkpoint.id,
      runId: checkpoint.runId,
      stepId: checkpoint.stepId,
      cursor: checkpoint.cursor,
      planVersion: checkpoint.planVersion,
      note: checkpoint.note,
      createdAt: checkpoint.createdAt,
    })),
  }
}
