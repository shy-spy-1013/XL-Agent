import {
  getAgentDecisionRecord,
  getAuthorizationRecord,
  getCompletionProposalRecord,
  getFailureRecord,
  getNotificationRecord,
  getQuestionRecord,
  getScheduleOccurrenceRecord,
  getTaskRecord,
  getWatchdogReportRecord,
  insertNotificationRecordIfAbsent,
  listCircuitEventRecords,
  listPlanRevisionRecords,
  listProjectableNotificationRecords,
  rankNotificationInHour,
  saveNotificationRecord,
  type EngineStore,
  type NotificationRecord,
} from '@personal/persistence'
import {
  NOTIFICATION_CHANNEL_IN_APP,
  NOTIFICATION_DIGEST_KIND,
  NOTIFICATION_NORMAL_PROMPT_BUDGET_PER_HOUR,
  NOTIFICATION_SYSTEM_SOURCE_KIND,
  notificationDigestIdOf,
  notificationDigestSourceIdOf,
  notificationHourStart,
  NOTIFICATION_HOUR_MS,
  sanitizeNotificationError,
  type NotificationSourceResolution,
  type NotificationSourceResolver,
} from './notification-contract.ts'

export interface NotificationTargetReadiness {
  ready: boolean
  /** 已知目标缺失时的诊断（会被再次脱敏 / 截断后写入 last_error）。 */
  reason: string | null
}

/**
 * 目标引用是否已经进入可读面。
 *
 * 只对**已知**目标类型判定缺失；未知类型按 ready 处理，避免未来 Watchdog / SYSTEM
 * 命名空间被当前投影器判死。`FAILED` 因此只表达「我们明确知道引用丢了」。
 */
export function notificationTargetReadiness(store: EngineStore, record: NotificationRecord): NotificationTargetReadiness {
  const kind = record.targetKind.trim().toUpperCase()
  const missing = (): NotificationTargetReadiness => ({
    ready: false,
    reason: `target-missing:${kind}:${record.targetId}`,
  })
  switch (kind) {
    case 'SYSTEM':
      return { ready: true, reason: null }
    case 'TASK':
      return getTaskRecord(store, record.targetId) === undefined ? missing() : { ready: true, reason: null }
    case 'QUESTION':
      return getQuestionRecord(store, record.targetId) === undefined ? missing() : { ready: true, reason: null }
    case 'AUTHORIZATION':
      return getAuthorizationRecord(store, record.targetId) === undefined ? missing() : { ready: true, reason: null }
    case 'DECISION':
    case 'AGENT_DECISION':
      return getAgentDecisionRecord(store, record.targetId) === undefined ? missing() : { ready: true, reason: null }
    case 'FAILURE':
      return getFailureRecord(store, record.targetId) === undefined ? missing() : { ready: true, reason: null }
    case 'COMPLETION_PROPOSAL':
      return getCompletionProposalRecord(store, record.targetId) === undefined
        ? missing()
        : { ready: true, reason: null }
    case 'OCCURRENCE':
      return getScheduleOccurrenceRecord(store, record.targetId) === undefined
        ? missing()
        : { ready: true, reason: null }
    case 'WATCHDOG_REPORT':
      // 报告本身是独立事实；报告行存在即可投递（RESOLVED 仍是可读记录）。
      return getWatchdogReportRecord(store, record.targetId) === undefined
        ? missing()
        : { ready: true, reason: null }
    default:
      return { ready: true, reason: null }
  }
}

function upper(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const normalized = value.trim().toUpperCase()
  return normalized.length === 0 ? null : normalized
}

/**
 * 默认来源解析器（冻结契约 §2.4 / §6.4）。
 *
 * PENDING 口径（只读原记录，不写任何表）：
 * - QUESTION：`user_questions.status = OPEN`；
 * - AUTHORIZATION：未使用 / 未撤销 / 未过期；
 * - AGENT_DECISION / DECISION：`outcome = PROPOSED`；
 * - COMPLETION_PROPOSAL：关联 Task 仍 `WAITING_HUMAN`（等待人工验收）；
 * - FAILURE：关联 Task 未到 COMPLETED / CANCELLED；
 * - OCCURRENCE：仅 WAITING_HUMAN / UNKNOWN、路由缺失，或关联 Task 仍 WAITING_HUMAN /
 *   FAILED_HALT 时为 PENDING；ACCEPTED / EXECUTING / 可重试 FAILED（Task 已回
 *   SCHEDULED_POLL）不算用户待处理；
 * - TASK：Task 仍 `WAITING_HUMAN` / `FAILED_HALT`；
 * - SYSTEM：`route-required:<taskId>` 在任务仍无路由且暂停时保持 PENDING；
 * - 未知 / 来源已清理：`pending=false, degraded=true`（不制造假 PENDING）。
 */
export class StoreNotificationSourceResolver implements NotificationSourceResolver {
  private readonly store: () => EngineStore
  private readonly now: () => number

  constructor(store: () => EngineStore, now: () => number = Date.now) {
    this.store = store
    this.now = now
  }

  resolve(record: NotificationRecord): NotificationSourceResolution {
    const store = this.store()
    const sourceKind = upper(record.sourceKind)
    try {
      return this.resolveKind(store, record, sourceKind)
    } catch (error) {
      return {
        pending: false,
        state: null,
        degraded: true,
        reason: `source-resolution-failed:${error instanceof Error ? error.name : 'unknown'}`,
      }
    }
  }

  private resolveKind(
    store: EngineStore,
    record: NotificationRecord,
    sourceKind: string | null,
  ): NotificationSourceResolution {
    switch (sourceKind) {
      case 'QUESTION': {
        const question = getQuestionRecord(store, record.sourceId)
        if (question === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const state = upper(question.status)
        return { pending: state === 'OPEN', state }
      }
      case 'AUTHORIZATION': {
        const authorization = getAuthorizationRecord(store, record.sourceId)
        if (authorization === undefined) {
          return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        }
        const state = authorization.revokedAt !== null
          ? 'REVOKED'
          : authorization.usedAt !== null
            ? 'USED'
            : authorization.expiresAt <= this.now()
              ? 'EXPIRED'
              : 'GRANTED'
        return { pending: state === 'GRANTED', state }
      }
      case 'AUTHORIZATION_GAP': {
        // 「待授权」的来源是决策中心里那条 BLOCK(missing=authorization) 记录；
        // 授权被批准 / 拒绝后任务离开 WAITING_HUMAN，通知自动不再 PENDING。
        const decision = getAgentDecisionRecord(store, record.sourceId)
        if (decision === undefined || decision.taskId === null) {
          return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        }
        const task = getTaskRecord(store, decision.taskId)
        if (task === undefined) {
          return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        }
        const state = upper(task.status)
        return { pending: state === 'WAITING_HUMAN', state }
      }
      case 'AGENT_DECISION':
      case 'DECISION': {
        const decision = getAgentDecisionRecord(store, record.sourceId)
        if (decision === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const state = upper(decision.outcome)
        return { pending: state === 'PROPOSED', state }
      }
      case 'COMPLETION_PROPOSAL': {
        const proposal = getCompletionProposalRecord(store, record.sourceId)
        if (proposal === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const task = getTaskRecord(store, proposal.taskId)
        if (task === undefined) return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        const state = upper(task.status)
        return { pending: state === 'WAITING_HUMAN', state }
      }
      case 'FAILURE': {
        const failure = getFailureRecord(store, record.sourceId)
        if (failure === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const task = getTaskRecord(store, failure.taskId)
        if (task === undefined) return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        const state = upper(task.status)
        return { pending: state !== 'COMPLETED' && state !== 'CANCELLED', state }
      }
      case 'OCCURRENCE': {
        const occurrence = getScheduleOccurrenceRecord(store, record.occurrenceKey ?? record.sourceId)
        if (occurrence === undefined) {
          return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        }
        const state = upper(occurrence.status)
        const task = getTaskRecord(store, occurrence.taskId)
        const taskStatus = task === undefined ? null : upper(task.status)
        // 路由缺失只对已失败 / 等人处理的 occurrence 成立；ACCEPTED/EXECUTING 等待资源不算。
        const routeMissing =
          (state === 'FAILED' || state === 'WAITING_HUMAN') &&
          occurrence.routeSessionId === null &&
          occurrence.executedSessionId === null
        const pending =
          state === 'WAITING_HUMAN' ||
          state === 'UNKNOWN' ||
          routeMissing ||
          taskStatus === 'WAITING_HUMAN' ||
          taskStatus === 'FAILED_HALT'
        return {
          pending,
          state,
          ...(task === undefined ? { degraded: true, reason: 'task-missing' } : {}),
        }
      }
      case 'TASK': {
        const task = getTaskRecord(store, record.sourceId)
        if (task === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const state = upper(task.status)
        return { pending: state === 'WAITING_HUMAN' || state === 'FAILED_HALT', state }
      }
      case 'PLAN_REVISION': {
        // 计划批准门是任务级事实：PLAN 模式且当前计划版本未批准 → 仍待人工。
        const taskId = record.taskId
        if (taskId === null || taskId === undefined) {
          return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        }
        const revision = listPlanRevisionRecords(store, taskId).find((row) => row.id === record.sourceId)
        if (revision === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const task = getTaskRecord(store, revision.taskId)
        if (task === undefined) return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        const mode = upper(task.interactionMode)
        const pending = mode === 'PLAN'
          && task.approvedPlanVersion !== task.planVersion
          && upper(task.status) !== 'COMPLETED'
          && upper(task.status) !== 'CANCELLED'
        return { pending, state: mode }
      }
      case 'WATCHDOG_REPORT': {
        // PENDING = requires_action AND status='OPEN'（冻结契约 §7.2）；
        // READ 不解决报告，HIGH 已读未解决仍由 display_state 显示 HIGH_PENDING。
        const report = getWatchdogReportRecord(store, record.sourceId)
        if (report === undefined) {
          return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        }
        const state = upper(report.status)
        return { pending: report.requiresAction && state === 'OPEN', state }
      }
      case 'CIRCUIT': {
        // 预算熔断通知在任务恢复 / 结束后不再 PENDING；来源仍是那条 append-only 断路记录。
        const taskId = record.taskId
        if (taskId === null || taskId === undefined) {
          return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        }
        const event = listCircuitEventRecords(store, { taskId }).find((row) => String(row.id) === record.sourceId)
        if (event === undefined) return { pending: false, state: null, degraded: true, reason: 'source-missing' }
        const task = getTaskRecord(store, event.taskId)
        if (task === undefined) return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        const state = upper(task.status)
        return { pending: state === 'WAITING_HUMAN' || state === 'FAILED_HALT', state }
      }
      case 'SYSTEM': {
        if (!record.sourceId.startsWith('route-required:')) return { pending: false, state: null }
        const taskId = record.sourceId.slice('route-required:'.length)
        const task = getTaskRecord(store, taskId)
        if (task === undefined) return { pending: false, state: null, degraded: true, reason: 'task-missing' }
        const routeMissing =
          (task.scheduleSessionId === null || task.scheduleSessionId === undefined) && task.scheduleEnabled === false
        return { pending: routeMissing, state: routeMissing ? 'ROUTE_REQUIRED' : 'ROUTE_CONFIGURED' }
      }
      default:
        return {
          pending: false,
          state: null,
          degraded: true,
          reason: `unsupported-source-kind:${sourceKind ?? 'null'}`,
        }
    }
  }
}

export interface NotificationProjectionOptions {
  /** 本次最多处理多少条**投影候选**（不含被 digest 排除的永久 GENERATED 行，默认 1000）。 */
  limit?: number
  /** 普通通知每小时预算；缺省沿用契约常量。 */
  budgetPerHour?: number
  /**
   * 投影状态变化的提交后回调（集成接线用：广播瞬态 `NOTIFICATION_CHANGED`）。
   * 只在单行事务提交后调用；`version` / `delivery_state` 是库内新值。
   */
  onChanged?: (change: NotificationProjectionChange) => void
}

/** 一次投影造成的可见状态变化（最小重同步线索；不含通知正文）。 */
export interface NotificationProjectionChange {
  notificationId: string
  recipientSessionId: string | null
  version: number
  deliveryState: 'DELIVERED' | 'FAILED'
}

export interface NotificationProjectionReport {
  /** 本次实际处理的候选行数（不含被 digest 确定性排除的永久 GENERATED 行）。 */
  scanned: number
  /** 其中先行 lane（HIGH + NOTIFICATION_DIGEST）的处理数。 */
  priorityScanned: number
  /** 其中 NORMAL lane 的处理数。 */
  normalScanned: number
  delivered: number
  failed: number
  /**
   * 进入投影后才发现应被预算合并的行（正常路径已在候选查询阶段排除；仅补建 digest 的
   * 兼容 / 竞态窗口会计入）。不代表历史上所有被合并行。
   */
  suppressed: number
  /** 投影器补建的 digest 数（正常路径由 enqueue 同事务创建）。 */
  digestsCreated: number
}

type ProjectOneOutcome =
  | { kind: 'delivered'; digestCreated: false }
  | { kind: 'failed'; digestCreated: false }
  | { kind: 'suppressed'; digestCreated: boolean }
  | { kind: 'stale'; digestCreated: false }

/**
 * 确保小时摘要存在。`deliveredAt` 为 null 时按 GENERATED 生成（enqueue 同事务路径）；
 * 非 null 时直接 DELIVERED（投影器补建路径，避免摘要本身再等一轮扫描）。
 */
export function ensureNotificationDigest(
  store: EngineStore,
  record: NotificationRecord,
  now: number,
  deliveredAt: number | null = null,
): { notificationId: string; created: boolean } {
  const hourStart = notificationHourStart(record.createdAt)
  const notificationId = notificationDigestIdOf(record.recipientSessionId, hourStart)
  const created = insertNotificationRecordIfAbsent(store, {
    notificationId,
    notificationKind: NOTIFICATION_DIGEST_KIND,
    sourceKind: NOTIFICATION_SYSTEM_SOURCE_KIND,
    sourceId: notificationDigestSourceIdOf(record.recipientSessionId, hourStart),
    recipientSessionId: record.recipientSessionId,
    taskId: null,
    occurrenceKey: null,
    severity: 'NORMAL',
    deliveryState: deliveredAt === null ? 'GENERATED' : 'DELIVERED',
    channel: NOTIFICATION_CHANNEL_IN_APP,
    targetKind: 'SYSTEM',
    targetId: notificationDigestSourceIdOf(record.recipientSessionId, hourStart),
    summary: '普通通知超过每小时即时提示预算，已按小时合并；完整记录仍可在通知列表中查看。',
    attemptCount: 0,
    lastError: null,
    version: 1,
    createdAt: now,
    deliveredAt,
    readAt: null,
    updatedAt: now,
  })
  return { notificationId, created }
}

function projectOne(
  store: EngineStore,
  notificationId: string,
  budgetPerHour: number,
  now: number,
  onChanged?: (change: NotificationProjectionChange) => void,
): ProjectOneOutcome {
  const record = getNotificationRecord(store, notificationId)
  if (record === undefined || record.deliveryState.trim().toUpperCase() !== 'GENERATED') {
    return { kind: 'stale', digestCreated: false }
  }

  const kind = record.notificationKind.trim().toUpperCase()
  const severity = record.severity.trim().toUpperCase()
  if (kind !== NOTIFICATION_DIGEST_KIND && severity === 'NORMAL') {
    const hourStart = notificationHourStart(record.createdAt)
    const rank = rankNotificationInHour(store, {
      recipientSessionId: record.recipientSessionId,
      severity: 'NORMAL',
      notificationId: record.notificationId,
      hourStart,
      hourEnd: hourStart + NOTIFICATION_HOUR_MS,
      excludeNotificationKind: NOTIFICATION_DIGEST_KIND,
    })
    if (rank >= budgetPerHour) {
      // 超出预算：原始通知保留 GENERATED（仍可经管理过滤查询），小时摘要直接可见。
      const digest = ensureNotificationDigest(store, record, now, now)
      if (digest.created) {
        onChanged?.({
          notificationId: digest.notificationId,
          recipientSessionId: record.recipientSessionId,
          version: 1,
          deliveryState: 'DELIVERED',
        })
      }
      return { kind: 'suppressed', digestCreated: digest.created }
    }
  }

  const readiness = notificationTargetReadiness(store, record)
  if (readiness.ready) {
    const next = {
      ...record,
      deliveryState: 'DELIVERED' as const,
      deliveredAt: now,
      attemptCount: record.attemptCount + 1,
      lastError: null,
      version: record.version + 1,
      updatedAt: now,
    }
    saveNotificationRecord(store, next)
    onChanged?.({
      notificationId: next.notificationId,
      recipientSessionId: next.recipientSessionId,
      version: next.version,
      deliveryState: 'DELIVERED',
    })
    return { kind: 'delivered', digestCreated: false }
  }

  const failed = {
    ...record,
    deliveryState: 'FAILED' as const,
    attemptCount: record.attemptCount + 1,
    lastError: sanitizeNotificationError(readiness.reason ?? 'target-missing'),
    version: record.version + 1,
    updatedAt: now,
  }
  saveNotificationRecord(store, failed)
  onChanged?.({
    notificationId: failed.notificationId,
    recipientSessionId: failed.recipientSessionId,
    version: failed.version,
    deliveryState: 'FAILED',
  })
  return { kind: 'failed', digestCreated: false }
}

type LaneReport = Pick<
  NotificationProjectionReport,
  'scanned' | 'delivered' | 'failed' | 'suppressed' | 'digestsCreated'
>

function drainProjectionLane(
  store: EngineStore,
  lane: 'HIGH' | 'DIGEST' | 'NORMAL',
  max: number,
  budgetPerHour: number,
  now: () => number,
  onChanged?: (change: NotificationProjectionChange) => void,
): LaneReport {
  const report: LaneReport = { scanned: 0, delivered: 0, failed: 0, suppressed: 0, digestsCreated: 0 }
  if (max <= 0) return report
  const batchSize = 200
  let cursor: { createdAt: number; notificationId: string } | undefined
  while (report.scanned < max) {
    const batch = listProjectableNotificationRecords(store, {
      lane,
      budgetPerHour,
      ...(cursor === undefined ? {} : { after: cursor }),
      limit: Math.min(batchSize, max - report.scanned),
    })
    if (batch.length === 0) break
    for (const row of batch) {
      report.scanned += 1
      cursor = { createdAt: row.createdAt, notificationId: row.notificationId }
      const outcome = store.transaction((tx) => projectOne(tx, row.notificationId, budgetPerHour, now(), onChanged))
      if (outcome.kind === 'delivered') report.delivered += 1
      else if (outcome.kind === 'failed') report.failed += 1
      else if (outcome.kind === 'suppressed') report.suppressed += 1
      if (outcome.digestCreated) report.digestsCreated += 1
    }
    if (batch.length < batchSize) break
  }
  return report
}

/**
 * 提交后的通知投影 drain：按 notification_id 幂等重放，单行一个事务
 * （一行失败不会回滚已投递的其它行）。可在进程启动、来源事务提交后或定时调用。
 *
 * P1 修复后的三段式：
 * 1. **HIGH lane** 先投递 HIGH——不参与预算，且不会被 digest / 普通通知积压延迟；
 * 2. **DIGEST lane** 投递小时摘要；
 * 3. **NORMAL lane** 只返回真正可投递的普通行；被合并的永久 GENERATED 行由
 *    `listProjectableNotificationRecords` 用 digest 事实确定性排除，不进入本轮候选
 *    （重启后同样成立，因为依据是库内 digest 行而不是进程内集合）。
 */
export function projectNotifications(
  store: EngineStore,
  options: NotificationProjectionOptions = {},
  now: () => number = Date.now,
): NotificationProjectionReport {
  const budgetPerHour = Math.max(1, Math.trunc(options.budgetPerHour ?? NOTIFICATION_NORMAL_PROMPT_BUDGET_PER_HOUR))
  const max = Math.max(0, Math.trunc(options.limit ?? 1_000))
  const high = drainProjectionLane(store, 'HIGH', max, budgetPerHour, now, options.onChanged)
  const digest = drainProjectionLane(store, 'DIGEST', max - high.scanned, budgetPerHour, now, options.onChanged)
  const normal = drainProjectionLane(
    store,
    'NORMAL',
    max - high.scanned - digest.scanned,
    budgetPerHour,
    now,
    options.onChanged,
  )
  return {
    scanned: high.scanned + digest.scanned + normal.scanned,
    priorityScanned: high.scanned + digest.scanned,
    normalScanned: normal.scanned,
    delivered: high.delivered + digest.delivered + normal.delivered,
    failed: high.failed + digest.failed + normal.failed,
    suppressed: high.suppressed + digest.suppressed + normal.suppressed,
    digestsCreated: high.digestsCreated + digest.digestsCreated + normal.digestsCreated,
  }
}
