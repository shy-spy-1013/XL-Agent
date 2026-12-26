import type { TaskRecord } from '@personal/persistence'
import { resolveCronOccurrence, type CronRule } from './cron.ts'
import { DomainIntegrityError } from './errors.ts'
import {
  MISSED_SCHEDULE_POLICIES,
  readTaskStatus,
  SCHEDULE_KINDS,
  type MissedSchedulePolicy,
  type ScheduleKind,
} from './states.ts'


export const DEFAULT_MISSED_SCHEDULE_POLICY: MissedSchedulePolicy = 'RESCHEDULE'

export type ScheduleAction = 'TRIGGER' | 'SKIP' | 'ASK'

/** 唤醒受理标记的动作词表（与 {@link ScheduleAction} 同一口径）。 */
export const SCHEDULE_WAKE_ACTIONS = ['TRIGGER', 'SKIP', 'ASK'] as const

export interface ScheduleCandidate {
  taskId: string
  /** 扫描时的任务状态（SCHEDULED_POLL / SCHEDULED_ONCE）。 */
  from: string
  kind: ScheduleKind
  /** 库里已提交的到期时刻（正式幂等键的成分；CRON 迟到时它是「最早未受理」的那次）。 */
  scheduledAt: number
  /** 本次实际发生的 occurrence（CRON 迟到折叠后的最近一次；POLL / ONCE 等于 scheduledAt）。 */
  occurrenceAt: number
  /** cron occurrence 的本地日历时间（审计 / occurrence 历史；非 CRON 为 null）。 */
  scheduledLocal: string | null
  /** 是否已错过（超 grace）。 */
  missed: boolean
  policy: MissedSchedulePolicy
  action: ScheduleAction
  /** 触发/跳过之后下一次到期时刻；null = 不再排程（ONCE）或无法推进（缺周期 / 规则耗尽）。 */
  nextScheduledAt: number | null
}

export interface SchedulePlan {
  triggered: ScheduleCandidate[]
  skipped: ScheduleCandidate[]
  ask: ScheduleCandidate[]
}

export interface ScheduleScanInput {
  tasks: readonly TaskRecord[]
  now: number
  graceMs?: number
}

/** 库内策略值归一：缺失/未知一律按默认 RESCHEDULE（已有任务的旧行为 = 补发）。 */
export function resolveMissedPolicy(raw: unknown): MissedSchedulePolicy {
  if (raw === null || raw === undefined) return DEFAULT_MISSED_SCHEDULE_POLICY
  const upper = String(raw).toUpperCase()
  return (MISSED_SCHEDULE_POLICIES as readonly string[]).includes(upper)
    ? (upper as MissedSchedulePolicy)
    : DEFAULT_MISSED_SCHEDULE_POLICY
}

/**
 * POLL 的下一次到期时刻：`scheduled_at += poll_interval_ms` 直到**严格晚于 now**。
 *
 * 为什么循环推进而不是一次加一个大间隔：机器休眠一周再回来，一次只加一个周期会让
 * 任务在随后的每次扫描里连续触发（补发风暴）。循环推进 = 只补一次，然后对齐到未来。
 */
export function advancePollSchedule(scheduledAt: number, intervalMs: number | null, now: number): number | null {
  if (intervalMs === null || !Number.isInteger(intervalMs) || intervalMs <= 0) return null
  let next = scheduledAt + intervalMs
  while (next <= now) next += intervalMs
  return next
}

/**
 * 调度 kind 与任务状态是否自洽（冻结契约 §4.1 / §4.3）。
 *
 * **列优先**：`tasks.schedule_kind` 是规则身份唯一来源；`SCHEDULED_*` 状态只作旧数据兼容。
 * - `SCHEDULED_ONCE` 必须表达 ONCE（列空按旧行为读成 ONCE）；
 * - `SCHEDULED_POLL` 可表达 POLL 或 CRON（列空按旧行为读成 POLL）；
 * - 其余状态返回列值本身（`POLL` / `CRON` 在 RUNNING / WAITING_HUMAN 期间保留为规则事实；
 *   `ONCE` 触发后由转移清理）。
 * 冲突行（例如 SCHEDULED_ONCE + POLL 列）是库被绕过领域层写过 → fail loud。
 */
export function scheduleKindOf(task: TaskRecord): ScheduleKind | null {
  const status = readTaskStatus(task.status)
  const raw = task.scheduleKind === null || task.scheduleKind === undefined
    ? null
    : String(task.scheduleKind).toUpperCase()
  let column: ScheduleKind | null = null
  if (raw !== null) {
    if (!(SCHEDULE_KINDS as readonly string[]).includes(raw)) {
      throw new DomainIntegrityError(
        `任务 ${task.id} 的 schedule_kind 取值 ${JSON.stringify(task.scheduleKind)} 不在枚举内（${SCHEDULE_KINDS.join(' / ')}）`,
      )
    }
    column = raw as ScheduleKind
  }

  if (status === 'SCHEDULED_ONCE') {
    if (column !== null && column !== 'ONCE') {
      throw new DomainIntegrityError(
        `任务 ${task.id} 状态 SCHEDULED_ONCE 与 schedule_kind=${column} 冲突（ONCE 只能表达一次性规则）`,
      )
    }
    return 'ONCE'
  }
  if (status === 'SCHEDULED_POLL') {
    if (column === 'ONCE') {
      throw new DomainIntegrityError(
        `任务 ${task.id} 状态 SCHEDULED_POLL 与 schedule_kind=ONCE 冲突（周期规则只能是 POLL / CRON）`,
      )
    }
    return column ?? 'POLL'
  }
  return column
}

/**
 * 读取任务的 cron 规则（CRON 专属接缝；缺列 / 非 canonical fail loud）。
 *
 * 为什么单独导出：T02 的 occurrence 协调器需要同一份「本次规则快照」，不能各自拼字段。
 */
export function cronRuleOf(task: TaskRecord): CronRule {
  if (task.cronExpression === null || task.cronExpression === undefined) {
    throw new DomainIntegrityError(`任务 ${task.id} 的 schedule_kind=CRON 但缺少 cron_expression`)
  }
  if (task.scheduleTimeZone === null || task.scheduleTimeZone === undefined) {
    throw new DomainIntegrityError(`任务 ${task.id} 的 schedule_kind=CRON 但缺少 schedule_time_zone`)
  }
  return { expression: task.cronExpression, timeZone: task.scheduleTimeZone }
}

/** 扫描计划：已到期的 SCHEDULED_* 任务按策略分成「触发 / 跳过 / 询问」三堆。 */
export function planScheduleScan(input: ScheduleScanInput): SchedulePlan {
  const graceMs = input.graceMs ?? 0
  const plan: SchedulePlan = { triggered: [], skipped: [], ask: [] }

  for (const task of input.tasks) {
    // 暂停只阻新 occurrence：规则 / next 都保留，但不占扫描与计时。
    if (task.scheduleEnabled === false) continue
    const kind = scheduleKindOf(task)
    if (kind === null) continue
    const status = readTaskStatus(task.status)
    if (status !== 'SCHEDULED_POLL' && status !== 'SCHEDULED_ONCE') continue
    if (task.scheduledAt === null) continue
    // 时钟回拨（now < scheduled_at）：未到期，不触发、不判错过（幂等无害，任务卡 §8）。
    if (task.scheduledAt > input.now) continue

    const missed = input.now - task.scheduledAt > graceMs
    const policy = resolveMissedPolicy(task.missedSchedulePolicy)
    const action: ScheduleAction =
      !missed ? 'TRIGGER' : policy === 'RESCHEDULE' ? 'TRIGGER' : policy === 'SKIP' ? 'SKIP' : 'ASK'

    let nextScheduledAt: number | null
    let occurrenceAt = task.scheduledAt
    let scheduledLocal: string | null = null
    if (kind === 'ONCE') {
      nextScheduledAt = null
    } else if (kind === 'POLL') {
      nextScheduledAt = advancePollSchedule(task.scheduledAt, task.pollIntervalMs, input.now)
    } else {
      // CRON：已提交的 scheduled_at 是最早未受理到期；迟到多周期折叠成「最近一次」，
      // 下一次严格晚于决策点（不背靠背风暴）。已提交 UTC 不按表达式重算。
      const decision = resolveCronOccurrence(cronRuleOf(task), task.scheduledAt, input.now)
      nextScheduledAt = decision.nextScheduledAt
      occurrenceAt = decision.occurrenceAt
      scheduledLocal = decision.scheduledLocal
    }

    const candidate: ScheduleCandidate = {
      taskId: task.id,
      from: status,
      kind,
      scheduledAt: task.scheduledAt,
      occurrenceAt,
      scheduledLocal,
      missed,
      policy,
      action,
      nextScheduledAt,
    }
    if (action === 'TRIGGER') plan.triggered.push(candidate)
    else if (action === 'SKIP') plan.skipped.push(candidate)
    else plan.ask.push(candidate)
  }

  const bySchedule = (left: ScheduleCandidate, right: ScheduleCandidate): number =>
    left.scheduledAt === right.scheduledAt ? 0 : left.scheduledAt - right.scheduledAt
  plan.triggered.sort(bySchedule)
  plan.skipped.sort(bySchedule)
  plan.ask.sort(bySchedule)
  return plan
}

export function scheduleWakeKeyOf(taskId: string, kind: ScheduleKind, scheduledAt: number): string {
  return `schedule:${taskId}:${kind}:${String(scheduledAt)}`
}

/**
 * 试运行的独立幂等键（冻结契约 §4）：`schedule:<taskId>:MANUAL_TEST:<commandId>`。
 *
 * 它与正式键不在同一命名空间：试运行**不写** `schedule.woken`、不推进正式 next，
 * 重复命令只返回同一条 occurrence，不重复执行。
 */
export function scheduleManualTestKeyOf(taskId: string, commandId: string): string {
  return `schedule:${taskId}:MANUAL_TEST:${commandId}`
}

