import { describeCircuitKind } from '@personal/guardrails'
import {
  findOccupyingTaskClaimRecord,
  getQuestionRecord,
  getScheduleOccurrenceRecord,
  getTaskRecord,
  listCircuitEventRecords,
  listCompletionProposalRecords,
  listPlanRevisionRecords,
  type EngineStore,
  type ScheduleOccurrenceRecord,
  type TaskRecord,
} from '@personal/persistence'

/** 通知严重度：只能由代码从来源风险派生（服务层还会做一次单调抬升）。 */
export type DomainNotificationSeverity = 'NORMAL' | 'HIGH'

/** 一条待写入 GENERATED 的通知事实（字段与 NotificationService.enqueue 入参同义）。 */
export interface DomainNotificationFact {
  notificationKind: string
  sourceKind: string
  sourceId: string
  recipientSessionId: string | null
  taskId: string | null
  occurrenceKey: string | null
  severity?: DomainNotificationSeverity
  targetKind: string
  targetId: string
  summary: string
}

/** occurrence 状态变化事实（瞬态事件 `SCHEDULE_OCCURRENCE_CHANGED` 的内部来源）。 */
export interface DomainOccurrenceChangedFact {
  occurrenceKey: string
  taskId: string
  status: string
  version: number
}

/**
 * 组合根注入的通知端口。
 *
 * - `notification` 在**领域事务内**调用，实现必须把行写进同一个 SQLite 事务；
 * - `occurrenceChanged` / `afterCommit` 在事务**提交后**调用（事件与投影），失败不得回滚已提交事实。
 */
export interface DomainNotificationOutbox {
  notification(store: EngineStore, fact: DomainNotificationFact): void
  occurrenceChanged?(fact: DomainOccurrenceChangedFact): void
  afterCommit?(): void
}

export interface DomainOutboxBatch {
  notifications: DomainNotificationFact[]
  occurrences: DomainOccurrenceChangedFact[]
}

function upper(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

function boundedText(value: unknown, maxChars = 160): string {
  const text = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
  const chars = Array.from(text)
  return chars.length <= maxChars ? text : `${chars.slice(0, maxChars - 1).join('')}…`
}

/** 任务通知的投递上下文：创建来源优先，其次定时默认路由；都没有 = 全局。 */
function recipientOf(store: EngineStore, task: TaskRecord | undefined): string | null {
  if (task === undefined) return null
  const holder = findOccupyingTaskClaimRecord(store, task.id)?.sessionId
  return holder ?? task.createdSessionId ?? task.scheduleSessionId ?? null
}

function occurrenceRecipientOf(
  store: EngineStore,
  task: TaskRecord | undefined,
  occurrence: ScheduleOccurrenceRecord,
): string | null {
  const holder = task === undefined ? undefined : findOccupyingTaskClaimRecord(store, task.id)?.sessionId
  return holder ?? occurrence.routeSessionId ?? recipientOf(store, task)
}

function taskTitle(task: TaskRecord | undefined, fallback: string): string {
  const title = task === undefined ? '' : task.title.trim()
  return title.length === 0 ? fallback : title
}

/**
 * 领域命令 → 通知 / occurrence 变化事实。
 *
 * 只在命令 `ok=true` 时调用；`dry_run` 的 scan 不产生任何事实（它本来就不写库）。
 */
export function collectDomainOutbox(
  store: EngineStore,
  command: { type: string; task_id?: string | null; payload?: unknown },
  result: Record<string, unknown>,
): DomainOutboxBatch {
  const notifications: DomainNotificationFact[] = []
  const occurrences: DomainOccurrenceChangedFact[] = []
  const push = (fact: DomainNotificationFact): void => {
    notifications.push(fact)
  }
  const taskIdOfResult = (): string | null => {
    const raw = result.taskId
    if (typeof raw === 'string' && raw.length > 0) return raw
    return typeof command.task_id === 'string' && command.task_id.length > 0 ? command.task_id : null
  }
  const payload = command.payload !== null && typeof command.payload === 'object' && !Array.isArray(command.payload)
    ? command.payload as Record<string, unknown>
    : {}

  switch (command.type) {
    case 'completion.propose': {
      // 只有「所有验收项都 MET」的提议才是可验收的完成事实；未闭合提议不冒充完成。
      if (result.complete !== true) break
      const taskId = taskIdOfResult()
      if (taskId === null) break
      const task = getTaskRecord(store, taskId)
      const proposalId = typeof result.proposalId === 'string' ? result.proposalId : ''
      if (proposalId.length === 0) break
      push({
        notificationKind: 'TASK_COMPLETED',
        sourceKind: 'COMPLETION_PROPOSAL',
        sourceId: proposalId,
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        targetKind: 'TASK',
        targetId: taskId,
        summary: `任务「${taskTitle(task, taskId)}」已提交完成提议，等待验收。`,
      })
      break
    }
    case 'failure.record': {
      const taskId = taskIdOfResult()
      const failureId = typeof result.failureId === 'string' ? result.failureId : ''
      if (taskId === null || failureId.length === 0) break
      const task = getTaskRecord(store, taskId)
      const category = boundedText(result.category, 64)
      push({
        notificationKind: 'TASK_FAILED',
        sourceKind: 'FAILURE',
        sourceId: failureId,
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        targetKind: 'TASK',
        targetId: taskId,
        summary: `任务「${taskTitle(task, taskId)}」记录失败${category.length === 0 ? '' : `（${category}）`}，需要处理。`,
      })
      break
    }
    case 'task.transition': {
      // 无验收项 / 无完成提议的任务可以直接 COMPLETED：补一条来源为 Task 本身的完成通知。
      // 有完成提议的任务已在 proposal 时通知过，不重复折叠成第二条。
      if (upper(payload.to) !== 'COMPLETED') break
      const taskId = taskIdOfResult()
      if (taskId === null) break
      const task = getTaskRecord(store, taskId)
      if (task === undefined) break
      const proposals = listCompletionProposalRecords(store, {
        taskId,
        contractVersion: task.contractVersion,
        limit: 1,
      })
      if (proposals.length > 0) break
      push({
        notificationKind: 'TASK_COMPLETED',
        sourceKind: 'TASK',
        sourceId: taskId,
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        targetKind: 'TASK',
        targetId: taskId,
        summary: `任务「${taskTitle(task, taskId)}」已完成。`,
      })
      break
    }
    case 'question.ask': {
      const questionRaw = result.question
      const question = questionRaw !== null && typeof questionRaw === 'object' && !Array.isArray(questionRaw)
        ? questionRaw as Record<string, unknown>
        : undefined
      const questionId = question === undefined ? '' : String(question.question_id ?? '')
      if (questionId.length === 0) break
      // 契约 §6.4 只把「阻塞问题」列为通知来源；非阻塞问题仍可在决策中心查询。
      if (question?.blocking !== true) break
      const taskId = taskIdOfResult() ?? (typeof question?.task_id === 'string' ? question.task_id : null)
      const task = taskId === null ? undefined : getTaskRecord(store, taskId)
      const record = getQuestionRecord(store, questionId)
      push({
        notificationKind: 'QUESTION_ASKED',
        sourceKind: 'QUESTION',
        sourceId: questionId,
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        ...(upper(record?.risk) === 'HIGH' ? { severity: 'HIGH' as const } : {}),
        targetKind: 'QUESTION',
        targetId: questionId,
        summary: `任务「${taskTitle(task, taskId ?? '')}」有一个阻塞问题待处理（${boundedText(question?.kind, 48)}）。`,
      })
      break
    }
    case 'plan.revise': {
      if (result.structural !== true) break
      const taskId = taskIdOfResult()
      if (taskId === null) break
      const task = getTaskRecord(store, taskId)
      // 只有 PLAN 模式下的结构计划才需要「批准」这个人工动作。
      if (task === undefined || upper(task.interactionMode) !== 'PLAN') break
      const revisions = listPlanRevisionRecords(store, taskId)
      const latest = revisions.at(-1)
      if (latest === undefined) break
      push({
        notificationKind: 'PLAN_APPROVAL_REQUIRED',
        sourceKind: 'PLAN_REVISION',
        sourceId: latest.id,
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        targetKind: 'PLAN',
        targetId: latest.id,
        summary: `任务「${taskTitle(task, taskId)}」的计划待批准（plan v${String(result.planVersion ?? latest.resultPlanVersion)}）。`,
      })
      break
    }
    case 'circuit.break': {
      const taskId = taskIdOfResult()
      const circuitEventId = result.circuitEventId
      if (taskId === null || circuitEventId === undefined || circuitEventId === null) break
      const task = getTaskRecord(store, taskId)
      push({
        notificationKind: 'BUDGET_CIRCUIT',
        sourceKind: 'CIRCUIT',
        sourceId: String(circuitEventId),
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        severity: 'HIGH',
        targetKind: 'CIRCUIT',
        targetId: String(circuitEventId),
        // P2-4：只给人话，不把内部断路 code 裸露到通知文案；原始 code 仍在 circuit_events.evidence。
        summary: `任务「${taskTitle(task, taskId)}」已暂停等待处理：${describeCircuitKind(result.kind)}。`,
      })
      break
    }
    case 'usage.record': {
      // usage.record 的单任务 / 全局预算门会在同一命令里补一条 circuit_events；
      // 读回该任务最新一条断路事实作为通知来源（同一事务内可见）。
      if (result.taskCircuitBroken !== true && result.globalBudgetExceeded !== true) break
      const taskId = taskIdOfResult()
      if (taskId === null) break
      const task = getTaskRecord(store, taskId)
      const events = listCircuitEventRecords(store, { taskId })
      const latest = events.at(-1)
      if (latest === undefined) break
      push({
        notificationKind: 'BUDGET_CIRCUIT',
        sourceKind: 'CIRCUIT',
        sourceId: String(latest.id),
        recipientSessionId: recipientOf(store, task),
        taskId,
        occurrenceKey: null,
        severity: 'HIGH',
        targetKind: 'CIRCUIT',
        targetId: String(latest.id),
        summary: `任务「${taskTitle(task, taskId)}」已暂停等待处理：${describeCircuitKind(latest.kind)}。`,
      })
      break
    }
    case 'schedule.occurrence.transition': {
      const occurrenceKey = typeof result.occurrenceKey === 'string' ? result.occurrenceKey : ''
      if (occurrenceKey.length === 0) break
      const occurrence = getScheduleOccurrenceRecord(store, occurrenceKey)
      if (occurrence === undefined) break
      occurrences.push({
        occurrenceKey,
        taskId: occurrence.taskId,
        status: String(result.status ?? occurrence.status),
        version: Number(result.version ?? occurrence.version),
      })
      const task = getTaskRecord(store, occurrence.taskId)
      const status = upper(result.status)
      const failureKind = upper(payload.failure_kind)
      if (status === 'SUCCEEDED' || status === 'FAILED' || status === 'UNKNOWN' || status === 'WAITING_HUMAN') {
        const high = status === 'UNKNOWN'
          || status === 'WAITING_HUMAN'
          || (status === 'FAILED' && (failureKind === 'ROUTE' || failureKind === 'UNRETRYABLE'))
        const triggered = occurrence.triggerKind === 'MANUAL_TEST' ? '定时试运行' : '定时任务'
        const detail = status === 'SUCCEEDED'
          ? '本次执行成功'
          : status === 'UNKNOWN'
            ? '结果未知，需先对账'
            : status === 'WAITING_HUMAN'
              ? '等待人工处理'
              : '本次执行失败'
        push({
          notificationKind: 'OCCURRENCE_RESULT',
          sourceKind: 'OCCURRENCE',
          sourceId: occurrenceKey,
          recipientSessionId: occurrenceRecipientOf(store, task, occurrence),
          taskId: occurrence.taskId,
          occurrenceKey,
          ...(high ? { severity: 'HIGH' as const } : {}),
          targetKind: 'OCCURRENCE',
          targetId: occurrenceKey,
          summary: `${triggered}「${taskTitle(task, occurrence.taskId)}」${detail}。`,
        })
      }
      // 路由缺失是**每任务一条**的全局待办：occurrenceKey 必须留空，否则每次失败都会生成新通知。
      // 只对正式触发成立；试运行的失败不把正式任务误标成「缺路由待办」。
      if (status === 'FAILED' && failureKind === 'ROUTE' && occurrence.triggerKind === 'SCHEDULED') {
        push({
          notificationKind: 'SCHEDULE_ROUTE_REQUIRED',
          sourceKind: 'SYSTEM',
          sourceId: `route-required:${occurrence.taskId}`,
          recipientSessionId: null,
          taskId: occurrence.taskId,
          occurrenceKey: null,
          severity: 'HIGH',
          targetKind: 'TASK',
          targetId: occurrence.taskId,
          summary: `定时任务「${taskTitle(task, occurrence.taskId)}」缺少执行会话路由，已暂停；请选择路由后恢复。`,
        })
      }
      break
    }
    case 'schedule.occurrence.wait': {
      if (result.changed !== true) break
      const occurrenceKey = typeof result.occurrenceKey === 'string' ? result.occurrenceKey : ''
      if (occurrenceKey.length === 0) break
      const occurrence = getScheduleOccurrenceRecord(store, occurrenceKey)
      if (occurrence === undefined) break
      occurrences.push({
        occurrenceKey,
        taskId: occurrence.taskId,
        status: occurrence.status,
        version: occurrence.version,
      })
      const task = getTaskRecord(store, occurrence.taskId)
      push({
        notificationKind: 'OCCURRENCE_WAIT',
        sourceKind: 'OCCURRENCE',
        sourceId: occurrenceKey,
        recipientSessionId: occurrenceRecipientOf(store, task, occurrence),
        taskId: occurrence.taskId,
        occurrenceKey,
        targetKind: 'OCCURRENCE',
        targetId: occurrenceKey,
        summary: `定时任务「${taskTitle(task, occurrence.taskId)}」的路由会话正忙，本次执行等待空闲后自动继续。`,
      })
      break
    }
    case 'schedule.occurrence.resume':
    case 'schedule.occurrence.reconcile':
    case 'schedule.test': {
      const occurrenceKey = typeof result.occurrenceKey === 'string' ? result.occurrenceKey : ''
      if (occurrenceKey.length === 0) break
      const occurrence = getScheduleOccurrenceRecord(store, occurrenceKey)
      if (occurrence === undefined) break
      occurrences.push({
        occurrenceKey,
        taskId: occurrence.taskId,
        status: String(result.status ?? occurrence.status),
        version: Number(result.version ?? occurrence.version),
      })
      break
    }
    case 'schedule.scan': {
      if (result.dry_run === true) break
      if (result === null || typeof result !== 'object') break
      for (const lane of ['triggered', 'skipped', 'ask']) {
        const entries = result[lane]
        if (!Array.isArray(entries)) continue
        for (const entry of entries) {
          if (entry === null || typeof entry !== 'object') continue
          const key = (entry as Record<string, unknown>).occurrence_key
          if (typeof key !== 'string' || key.length === 0) continue
          const occurrence = getScheduleOccurrenceRecord(store, key)
          if (occurrence === undefined) continue
          occurrences.push({
            occurrenceKey: key,
            taskId: occurrence.taskId,
            status: occurrence.status,
            version: occurrence.version,
          })
          // 错过触发被策略要求询问：这是一条需要用户处置的 occurrence，按结果通知（HIGH）。
          if (lane === 'ask') {
            const task = getTaskRecord(store, occurrence.taskId)
            push({
              notificationKind: 'OCCURRENCE_RESULT',
              sourceKind: 'OCCURRENCE',
              sourceId: key,
              recipientSessionId: occurrenceRecipientOf(store, task, occurrence),
              taskId: occurrence.taskId,
              occurrenceKey: key,
              severity: 'HIGH',
              targetKind: 'OCCURRENCE',
              targetId: key,
              summary: `定时任务「${taskTitle(task, occurrence.taskId)}」错过触发，等待你选择补发或跳过。`,
            })
          }
        }
      }
      break
    }
    default:
      break
  }

  return { notifications, occurrences }
}
