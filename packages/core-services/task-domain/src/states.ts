import { DomainError, DomainIntegrityError } from './errors.ts'



export const TASK_STATUSES = [
  'PENDING',
  'RUNNING',
  'WAITING_HUMAN',
  'SCHEDULED_POLL',
  'SCHEDULED_ONCE',
  'COMPLETED',
  'FAILED_HALT',
  'CANCELLING',
  'CANCELLED',
] as const

export type TaskStatus = (typeof TASK_STATUSES)[number]

export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  PENDING: ['RUNNING', 'WAITING_HUMAN', 'CANCELLED'],
  RUNNING: ['WAITING_HUMAN', 'SCHEDULED_POLL', 'SCHEDULED_ONCE', 'COMPLETED', 'FAILED_HALT', 'CANCELLING'],
  WAITING_HUMAN: ['RUNNING', 'CANCELLING'],
  SCHEDULED_POLL: ['RUNNING', 'WAITING_HUMAN', 'CANCELLING'],
  SCHEDULED_ONCE: ['RUNNING', 'WAITING_HUMAN', 'CANCELLING'],
  COMPLETED: [],
  FAILED_HALT: ['RUNNING', 'CANCELLED'],
  CANCELLING: ['CANCELLED', 'FAILED_HALT'],
  CANCELLED: [],
}

export const TASK_TERMINAL_STATUSES: readonly TaskStatus[] = ['COMPLETED', 'CANCELLED']

// ───────────────────────── Step（六状态） ─────────────────────────

export const STEP_STATUSES = ['PENDING', 'RUNNING', 'WAITING_HUMAN', 'CHECKED', 'FAILED', 'CANCELLED'] as const

export type StepStatus = (typeof STEP_STATUSES)[number]

/**
 * Step 白名单（任务卡 §13 指导 Agent 定案）：
 * - 标 CHECKED 前有**依赖门**（依赖步骤未全 CHECKED 拒绝，EXIT_DEPS_UNMET）；
 * - 「verifier PASS 才可标」的执行框架不在本包（A6），verifier 列只留位；
 * - FAILED → RUNNING 即「同步骤重试」，新 Run 的 attempt 由 run.start 递增。
 */
export const STEP_TRANSITIONS: Record<StepStatus, readonly StepStatus[]> = {
  PENDING: ['RUNNING', 'CANCELLED'],
  RUNNING: ['WAITING_HUMAN', 'CHECKED', 'FAILED', 'CANCELLED'],
  WAITING_HUMAN: ['RUNNING', 'CANCELLED'],
  CHECKED: [],
  FAILED: ['RUNNING', 'CANCELLED'],
  CANCELLED: [],
}

export const STEP_TERMINAL_STATUSES: readonly StepStatus[] = ['CHECKED', 'CANCELLED']


/**
 * occurrence 的七状态（冻结契约 §3）。
 *
 * 它不是第二套任务状态机：`schedule_occurrences` 只记录「这次触发被受理后发生了什么」，
 * 任务生命周期仍由 Task 九状态表达；occurrence 终态也**不会被后续普通 Run 回写**。
 */
export const OCCURRENCE_STATUSES = [
  'ACCEPTED',
  'EXECUTING',
  'SUCCEEDED',
  'FAILED',
  'WAITING_HUMAN',
  'UNKNOWN',
  'SKIPPED',
] as const

export type OccurrenceStatus = (typeof OCCURRENCE_STATUSES)[number]

/**
 * occurrence 状态白名单。
 *
 * - ACCEPTED → EXECUTING / SKIPPED / FAILED / WAITING_HUMAN / UNKNOWN；
 * - EXECUTING → SUCCEEDED / FAILED / WAITING_HUMAN / UNKNOWN；
 * - WAITING_HUMAN → ACCEPTED（显式 resume，复用同一 occurrence / Step）；
 * - UNKNOWN → ACCEPTED（仅对账证据证明可安全续做）/ FAILED（显式放弃）；
 * - 终态无出边（SUCCEEDED / FAILED / SKIPPED）。
 */
export const OCCURRENCE_TRANSITIONS: Record<OccurrenceStatus, readonly OccurrenceStatus[]> = {
  ACCEPTED: ['EXECUTING', 'WAITING_HUMAN', 'FAILED', 'SKIPPED', 'UNKNOWN'],
  EXECUTING: ['SUCCEEDED', 'FAILED', 'WAITING_HUMAN', 'UNKNOWN'],
  WAITING_HUMAN: ['ACCEPTED', 'FAILED', 'SKIPPED'],
  UNKNOWN: ['ACCEPTED', 'FAILED', 'SKIPPED'],
  SUCCEEDED: [],
  FAILED: [],
  SKIPPED: [],
}

export const OCCURRENCE_TRIGGER_KINDS = ['SCHEDULED', 'MANUAL_TEST'] as const
export type OccurrenceTriggerKind = (typeof OCCURRENCE_TRIGGER_KINDS)[number]

// ───────────────────────── Run（五状态） ─────────────────────────

export const RUN_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'] as const

export type RunStatus = (typeof RUN_STATUSES)[number]

export const RUN_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  RUNNING: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
  UNKNOWN: [],
}

// ───────────────────────── ToolCall（五状态） ─────────────────────────

export const TOOL_CALL_STATUSES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'] as const

export type ToolCallStatus = (typeof TOOL_CALL_STATUSES)[number]

/** 在途调用被强杀 / 崩溃判定为 UNKNOWN（D13）；UNKNOWN 无出边。 */
export const TOOL_CALL_TRANSITIONS: Record<ToolCallStatus, readonly ToolCallStatus[]> = {
  RUNNING: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'],
  SUCCEEDED: [],
  FAILED: [],
  CANCELLED: [],
  UNKNOWN: [],
}


export const SIDE_EFFECT_STATUSES = ['INTENDED', 'SENT', 'SUCCEEDED', 'FAILED', 'UNKNOWN'] as const

export type SideEffectStatus = (typeof SIDE_EFFECT_STATUSES)[number]

export const SIDE_EFFECT_TRANSITIONS: Record<SideEffectStatus, readonly SideEffectStatus[]> = {
  INTENDED: ['SENT', 'FAILED'],
  SENT: ['SUCCEEDED', 'FAILED', 'UNKNOWN'],
  SUCCEEDED: [],
  FAILED: [],
  UNKNOWN: ['SUCCEEDED', 'FAILED'],
}

// ───────────────────────── 其它枚举 ─────────────────────────

export const SIDE_EFFECT_CLASSES = ['NONE', 'REVERSIBLE', 'IRREVERSIBLE', 'UNKNOWN'] as const
export type SideEffectClass = (typeof SIDE_EFFECT_CLASSES)[number]

export const SCHEDULE_KINDS = ['POLL', 'CRON', 'ONCE'] as const
export type ScheduleKind = (typeof SCHEDULE_KINDS)[number]

export const MISSED_SCHEDULE_POLICIES = ['RESCHEDULE', 'SKIP', 'ASK'] as const
export type MissedSchedulePolicy = (typeof MISSED_SCHEDULE_POLICIES)[number]


export const INTERACTION_MODES = ['MINIMAL', 'PLAN', 'EXECUTE'] as const
export type InteractionMode = (typeof INTERACTION_MODES)[number]

export const DEFAULT_INTERACTION_MODE: InteractionMode = 'EXECUTE'

/** 枚举判定（命令 payload 校验用：大小写不敏感归一后比词表）。 */
export function isInteractionMode(value: unknown): value is InteractionMode {
  return typeof value === 'string' && (INTERACTION_MODES as readonly string[]).includes(value.toUpperCase())
}

/** 库内交互模式（枚举外 fail loud：库被绕过领域层写过要立刻暴露）。 */
export function readInteractionMode(raw: unknown): InteractionMode {
  return readEnum(INTERACTION_MODES, raw, 'tasks.interaction_mode')
}


export const VERIFIER_TYPES = ['COMMAND', 'SCHEMA', 'SOURCE', 'CUSTOM', 'HUMAN'] as const
export type VerifierType = (typeof VERIFIER_TYPES)[number]

export const VERIFIER_RESULT_STATUSES = ['PASS', 'FAIL', 'NOT_RUN', 'ERROR', 'PENDING_HUMAN'] as const
export type VerifierResultStatus = (typeof VERIFIER_RESULT_STATUSES)[number]

export const FAILURE_CATEGORIES = [
  'TRANSIENT_ENVIRONMENT',
  'PARAMETER_MISUSE',
  'PERMISSION',
  'INFO_GAP',
  'ASSUMPTION_OVERTURNED',
  'TOOL_CAPABILITY',
  'PLAN_ERROR',
] as const
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number]

export const COMPLETION_ITEM_STATUSES = ['MET', 'UNMET', 'UNKNOWN'] as const
export type CompletionItemStatus = (typeof COMPLETION_ITEM_STATUSES)[number]

// ───────────────────────── 读边界归一 / 通用判定 ─────────────────────────

function readEnum<T extends string>(
  values: readonly T[],
  raw: unknown,
  what: string,
): T {
  const upper = String(raw ?? '').toUpperCase()
  if (!(values as readonly string[]).includes(upper)) {
    throw new DomainIntegrityError(`库内 ${what} 取值 ${JSON.stringify(raw)} 不在枚举内（${values.join(' / ')}）`)
  }
  return upper as T
}

export function readTaskStatus(raw: unknown): TaskStatus {
  return readEnum(TASK_STATUSES, raw, 'tasks.status')
}

export function readStepStatus(raw: unknown): StepStatus {
  return readEnum(STEP_STATUSES, raw, 'task_steps.status')
}

export function readRunStatus(raw: unknown): RunStatus {
  return readEnum(RUN_STATUSES, raw, 'runs.status')
}

export function readToolCallStatus(raw: unknown): ToolCallStatus {
  return readEnum(TOOL_CALL_STATUSES, raw, 'tool_calls.status')
}

export function readSideEffectStatus(raw: unknown): SideEffectStatus {
  return readEnum(SIDE_EFFECT_STATUSES, raw, 'side_effect_intents.status')
}

export function readSideEffectClass(raw: unknown): SideEffectClass {
  return readEnum(SIDE_EFFECT_CLASSES, raw, 'task_steps.side_effect_class')
}

/** 库内验证结果状态（枚举外 fail loud：库不可信，不猜语义）。 */
export function readVerifierResultStatus(raw: unknown): VerifierResultStatus {
  return readEnum(VERIFIER_RESULT_STATUSES, raw, 'verifier_results.status')
}

/** 库内验证器类型（同上）。 */
export function readVerifierType(raw: unknown): VerifierType {
  return readEnum(VERIFIER_TYPES, raw, 'verifier_results.verifier_type')
}

/** 库内失败分类（同上；七类之外的取值说明库被绕过领域层写过）。 */
export function readFailureCategory(raw: unknown): FailureCategory {
  return readEnum(FAILURE_CATEGORIES, raw, 'failure_records.category')
}

/** 白名单判定：`from → to` 是不是一条合法边。 */
export function canTransition<S extends string>(
  transitions: Record<S, readonly S[]>,
  from: S,
  to: S,
): boolean {
  return transitions[from].includes(to)
}

/** 合法出边清单（错误信息用，便于用户直接看到「能去哪」）。 */
export function allowedTargets<S extends string>(transitions: Record<S, readonly S[]>, from: S): readonly S[] {
  return transitions[from]
}

/** 参数里的目标状态：非法枚举值属于**命令不合法**（EXIT_INVALID_COMMAND），不是非法转移。 */
export function parseTargetStatus<T extends string>(values: readonly T[], raw: unknown, what: string): T {
  const upper = String(raw ?? '').toUpperCase()
  if (!(values as readonly string[]).includes(upper)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 取值 ${JSON.stringify(raw)} 不是合法状态（可用：${values.join(' / ')}）`)
  }
  return upper as T
}
