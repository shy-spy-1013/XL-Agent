import {
  getAgentDecisionRecord,
  getNotificationRecord,
  getQuestionRecord,
  getSessionSettingRecord,
  insertNotificationRecordIfAbsent,
  notificationIdOf,
  queryNotificationRecords,
  rankNotificationInHour,
  saveNotificationRecord,
  setSessionSettingRecord,
  type EngineStore,
  type NotificationQueryFilter,
  type NotificationRecord,
} from '@personal/persistence'
import {
  NOTIFICATION_CHANNEL_IN_APP,
  NOTIFICATION_DELIVERY_STATES,
  NOTIFICATION_DIGEST_KIND,
  NOTIFICATION_DISPLAY_STATES,
  NOTIFICATION_HOUR_MS,
  NOTIFICATION_LIST_DEFAULT_LIMIT,
  NOTIFICATION_LIST_MAX_LIMIT,
  NOTIFICATION_LIST_SCAN_LIMIT,
  NOTIFICATION_NORMAL_PROMPT_BUDGET_PER_HOUR,
  NOTIFICATION_PREFERENCES_KEY,
  NOTIFICATION_SEVERITIES,
  decodeNotificationCursor,
  defaultSeverityForKind,
  encodeNotificationCursor,
  notificationDisplayStateOf,
  notificationDigestIdOf,
  notificationHourStart,
  notificationStateOf,
  sanitizeNotificationError,
  sanitizeNotificationSummary,
  type NotificationCursor,
  type NotificationDeliveryState,
  type NotificationDisplayState,
  type NotificationEnqueueInput,
  type NotificationEnqueueResult,
  type NotificationListRequest,
  type NotificationListResponse,
  type NotificationMarkReadInput,
  type NotificationMarkReadResponse,
  type NotificationPreferencesSetInput,
  type NotificationPreferencesSetResponse,
  type NotificationPreferencesView,
  type NotificationPromptDecision,
  type NotificationSeverity,
  type NotificationSourceResolution,
  type NotificationSourceResolver,
  type NotificationState,
  type NotificationView,
} from './notification-contract.ts'
import {
  StoreNotificationSourceResolver,
  ensureNotificationDigest,
  projectNotifications,
  type NotificationProjectionOptions,
  type NotificationProjectionReport,
} from './notification-projection.ts'
import {
  DecisionCommandConflictError,
  runDecisionCommand,
} from './decision-idempotency.ts'

/** 目标 / 来源引用的有界长度（大对象只存 ref，不存正文）。 */
const NOTIFICATION_REF_MAX_CHARS = 512

/** 库 / 服务不可用时的结构化错误码（与远程错误映射由集成者完成）。 */
export type NotificationServiceErrorCode =
  | 'NOTIFICATION_STORE_UNAVAILABLE'
  | 'NOTIFICATION_INVALID_INPUT'
  | 'NOTIFICATION_NOT_FOUND'
  | 'NOTIFICATION_VERSION_CONFLICT'
  | 'NOTIFICATION_NOT_DELIVERED'
  | 'NOTIFICATION_COMMAND_CONFLICT'
  | 'NOTIFICATION_INVALID_CURSOR'
  | 'NOTIFICATION_INTEGRITY'

export class NotificationServiceError extends Error {
  readonly code: NotificationServiceErrorCode
  readonly details: Record<string, unknown>

  constructor(code: NotificationServiceErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'NotificationServiceError'
    this.code = code
    this.details = details
  }
}

/** 持久库来源：可直接给实例（测试 / 单进程），也可给懒访问器（web 组合的 storeOrUndefined）。 */
export type NotificationStoreSource = EngineStore | (() => EngineStore | undefined)

export interface NotificationServiceOptions {
  store: NotificationStoreSource
  now?: () => number
  /** 注入式来源解析器（测试 / 未来来源）；缺省读 Task / Decision 原记录。 */
  sourceResolver?: NotificationSourceResolver
  /** 普通通知每小时即时提示预算；缺省 20。 */
  normalPromptBudgetPerHour?: number
  /** 读面单次扫描上限（影响计数完整度，不影响游标正确性）；缺省 2000。 */
  listScanLimit?: number
}

function upper(value: string): string {
  return value.trim().toUpperCase()
}

function optionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

function readQuiet(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>).quiet === true
    : false
}

function isDisplayState(value: string): value is NotificationDisplayState {
  return (NOTIFICATION_DISPLAY_STATES as readonly string[]).includes(value)
}

function isDeliveryState(value: string): value is NotificationDeliveryState {
  return (NOTIFICATION_DELIVERY_STATES as readonly string[]).includes(value)
}

function isSeverity(value: string): value is NotificationSeverity {
  return (NOTIFICATION_SEVERITIES as readonly string[]).includes(value)
}

/**
 * 来源 / 投递事实的完整服务面。
 *
 * 集成示例（`event-bus/src/service.ts`，由唯一集成者写）：
 *
 * ```ts
 * private notificationServiceInstance: NotificationService | undefined
 * private notifications(): NotificationService {
 *   this.notificationServiceInstance ??= new NotificationService({ store: () => this.storeOrUndefined() })
 *   return this.notificationServiceInstance
 * }
 * notificationList(request?: NotificationListRequest) { return this.notifications().notificationList(request) }
 * // …notificationMarkRead / notificationPreferencesSet / notificationPreferencesGet / drain
 * // 并在 markRemote(...) 里登记这四个方法。
 * ```
 */
export class NotificationService {
  private readonly storeSource: NotificationStoreSource
  private readonly sourceResolver: NotificationSourceResolver
  private readonly now: () => number
  private readonly budgetPerHour: number
  private readonly listScanLimit: number

  constructor(options: NotificationServiceOptions) {
    this.storeSource = options.store
    this.now = options.now ?? Date.now
    this.budgetPerHour = Math.max(
      1,
      Math.trunc(options.normalPromptBudgetPerHour ?? NOTIFICATION_NORMAL_PROMPT_BUDGET_PER_HOUR),
    )
    this.listScanLimit = Math.max(1, Math.trunc(options.listScanLimit ?? NOTIFICATION_LIST_SCAN_LIMIT))
    this.sourceResolver = options.sourceResolver ?? new StoreNotificationSourceResolver(
      () => this.resolveStore(),
      this.now,
    )
  }

  private resolveStore(): EngineStore {
    if (typeof this.storeSource === 'function') {
      const store = this.storeSource()
      if (store === undefined) {
        throw new NotificationServiceError(
          'NOTIFICATION_STORE_UNAVAILABLE',
          '当前组合没有持久化真源，通知服务不可用',
        )
      }
      return store
    }
    return this.storeSource
  }

  // ───────────────────────── outbox 入队 ─────────────────────────

  /**
   * 生成一条通知。**可在 `EngineStore.transaction` 内调用**：
   * 来源事实与通知行同事务提交；重复处理同一来源事实返回同一 `notification_id`。
   *
   * `storeOverride` 是集成接线用的**事务内 store**（outbox 适配器传入），缺省走本服务构造时的真源。
   *
   * 超出小时预算的普通通知仍会入库（GENERATED），并确保小时 digest 存在；
   * HIGH 不参与预算、不受 quiet 影响。
   */
  enqueue(input: NotificationEnqueueInput, storeOverride?: EngineStore): NotificationEnqueueResult {
    const store = storeOverride ?? this.resolveStore()
    const now = this.now()
    const record = this.buildRecord(store, input, now)
    const inserted = insertNotificationRecordIfAbsent(store, record)
    const current = inserted ? record : getNotificationRecord(store, record.notificationId)
    if (current === undefined) {
      throw new NotificationServiceError(
        'NOTIFICATION_INTEGRITY',
        `通知 ${record.notificationId} 插入冲突但读不回来`,
        { notificationId: record.notificationId },
      )
    }

    const prompt = this.promptDecisionFor(store, current)
    if (prompt.reason === 'BUDGET_DIGEST') {
      // 幂等：同一上下文同一小时只一条 digest；enqueue 与投影器都可补建。
      ensureNotificationDigest(store, current, now, null)
    }
    return { created: inserted, record: current, prompt }
  }

  private buildRecord(store: EngineStore, input: NotificationEnqueueInput, now: number): NotificationRecord {
    const notificationKind = upper(this.requireText('notificationKind', input.notificationKind, 128))
    const sourceKind = upper(this.requireText('sourceKind', input.sourceKind, 64))
    const sourceId = this.requireText('sourceId', input.sourceId, NOTIFICATION_REF_MAX_CHARS)
    const targetKind = upper(this.requireText('targetKind', input.targetKind, 64))
    const targetId = this.requireText('targetId', input.targetId, NOTIFICATION_REF_MAX_CHARS)
    const summary = sanitizeNotificationSummary(this.requireText('summary', input.summary, 4_000))
    if (summary.length === 0) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', 'summary 脱敏后为空')
    }
    const recipientSessionId = optionalText(input.recipientSessionId)
    if (typeof input.recipientSessionId === 'string' && recipientSessionId === null) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', 'recipientSessionId 不能是空字符串')
    }
    const severity = this.severityOf(store, input, notificationKind, sourceKind, sourceId)
    const channel = NOTIFICATION_CHANNEL_IN_APP
    const notificationId = notificationIdOf({
      channel,
      notificationKind,
      sourceKind,
      sourceId,
      occurrenceKey: optionalText(input.occurrenceKey),
    })
    return {
      notificationId,
      notificationKind,
      sourceKind,
      sourceId,
      recipientSessionId,
      taskId: optionalText(input.taskId),
      occurrenceKey: optionalText(input.occurrenceKey),
      severity,
      deliveryState: 'GENERATED',
      channel,
      targetKind,
      targetId,
      summary,
      attemptCount: 0,
      lastError: null,
      version: 1,
      createdAt: now,
      deliveredAt: null,
      readAt: null,
      updatedAt: now,
    }
  }

  private requireText(name: string, value: unknown, maxChars: number): string {
    if (typeof value !== 'string') {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', `${name} 必须是字符串`)
    }
    const trimmed = value.trim()
    if (trimmed.length === 0) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', `${name} 不能为空`)
    }
    if (trimmed.length > maxChars) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', `${name} 超过 ${maxChars} 字符上限`)
    }
    return trimmed
  }

  /**
   * 风险档只由后端代码派生（单调抬升，不允许调用方降级）：
   * 1. 显式传入的 severity 只能抬升，不能把 kind 默认 HIGH 降成 NORMAL；
   * 2. kind 默认档：授权 / 计划批准 / 预算熔断 / 路由缺失 = HIGH；
   * 3. 来源事实补高风险：HIGH 风险问题、BLOCK 决策。
   *
   * 前端永远不能直接决定 severity；未来来源可以继续在服务端补派生规则。
   */
  private severityOf(
    store: EngineStore,
    input: NotificationEnqueueInput,
    notificationKind: string,
    sourceKind: string,
    sourceId: string,
  ): NotificationSeverity {
    let elevated = defaultSeverityForKind(notificationKind) === 'HIGH'
    if (input.severity !== undefined) {
      const explicit = upper(String(input.severity))
      if (!isSeverity(explicit)) {
        throw new NotificationServiceError(
          'NOTIFICATION_INVALID_INPUT',
          `severity 必须是 NORMAL / HIGH，收到 ${JSON.stringify(input.severity)}`,
        )
      }
      if (explicit === 'HIGH') elevated = true
    }
    if (!elevated && sourceKind === 'QUESTION') {
      const question = getQuestionRecord(store, sourceId)
      if (question !== undefined && upper(question.risk) === 'HIGH') elevated = true
    }
    if (!elevated && (sourceKind === 'AGENT_DECISION' || sourceKind === 'DECISION')) {
      const decision = getAgentDecisionRecord(store, sourceId)
      if (decision !== undefined && upper(decision.kind) === 'BLOCK') elevated = true
    }
    return elevated ? 'HIGH' : 'NORMAL'
  }

  /**
   * 即时提示判定（纯读面）：
   * HIGH → 总是提示；普通通知先看小时预算（溢出 → digest），再看 recipient 的 quiet。
   */
  promptDecisionFor(store: EngineStore, record: NotificationRecord): NotificationPromptDecision {
    const severity = upper(record.severity)
    if (!isSeverity(severity)) {
      throw new NotificationServiceError(
        'NOTIFICATION_INTEGRITY',
        `通知 ${record.notificationId} 的 severity ${JSON.stringify(record.severity)} 不在 NORMAL/HIGH 内`,
      )
    }
    if (severity === 'HIGH') return { prompt: true, reason: 'HIGH', digestNotificationId: null }

    if (upper(record.notificationKind) !== NOTIFICATION_DIGEST_KIND) {
      const hourStart = notificationHourStart(record.createdAt)
      const rank = rankNotification(store, record, hourStart)
      if (rank >= this.budgetPerHour) {
        return {
          prompt: false,
          reason: 'BUDGET_DIGEST',
          digestNotificationId: notificationDigestIdOf(record.recipientSessionId, hourStart),
        }
      }
    }

    if (record.recipientSessionId !== null) {
      const preferences = this.preferencesViewOf(store, record.recipientSessionId)
      if (preferences.quiet) return { prompt: false, reason: 'QUIET', digestNotificationId: null }
    }
    return { prompt: true, reason: 'NORMAL', digestNotificationId: null }
  }

  // ───────────────────────── 投影 ─────────────────────────

  /** 提交后的通知投影 drain；返回本次投递 / 失败 / 预算合并统计。 */
  project(options: NotificationProjectionOptions = {}): NotificationProjectionReport {
    return projectNotifications(this.resolveStore(), { ...options, budgetPerHour: this.budgetPerHour }, this.now)
  }

  /** 兼容集成命名：drain 与 project 是同一件事。 */
  drain(options: NotificationProjectionOptions = {}): NotificationProjectionReport {
    return this.project(options)
  }

  // ───────────────────────── 读面 ─────────────────────────

  /**
   * 全局列表 + recipient 上下文 + 五态 / unread / pending / failed 过滤 + 稳定游标。
   * 默认不包含 GENERATED（管理过滤显式打开或按 deliveryState=GENERATED 查询）。
   */
  notificationList(request: NotificationListRequest = {}): NotificationListResponse {
    const store = this.resolveStore()
    const limit = this.limitOf(request.limit)
    const cursor = this.cursorOf(request.cursor)
    const states = this.statesOf(request.states)
    const includeGenerated =
      request.includeGenerated === true ||
      (request.deliveryState !== undefined && upper(request.deliveryState) === 'GENERATED') ||
      states.includes('GENERATED')
    const sqlFilter = this.sqlFilterOf(request, includeGenerated)
    const matches = (view: NotificationView): boolean => this.matchesRequest(view, request, states)

    const page = this.scan(store, sqlFilter, matches, limit, cursor)
    const counted = this.scan(store, sqlFilter, matches, null, undefined)
    const counts = {
      unread: counted.items.filter((item) => item.unread).length,
      pending: counted.items.filter((item) => item.pending).length,
      failed: counted.items.filter((item) => item.failed).length,
      total: counted.items.length,
      truncated: counted.truncated,
    }
    return { generatedAt: this.now(), items: page.items, counts, nextCursor: page.nextCursor }
  }

  private limitOf(value: number | undefined): number {
    if (value === undefined) return NOTIFICATION_LIST_DEFAULT_LIMIT
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', 'limit 必须是正整数')
    }
    return Math.min(value, NOTIFICATION_LIST_MAX_LIMIT)
  }

  private cursorOf(cursor: string | null | undefined): NotificationCursor | undefined {
    if (cursor === undefined || cursor === null) return undefined
    const decoded = decodeNotificationCursor(cursor)
    if (decoded === null) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_CURSOR', '通知游标非法或已损坏', { cursor })
    }
    return decoded
  }

  private statesOf(states: readonly NotificationDisplayState[] | undefined): NotificationDisplayState[] {
    if (states === undefined) return []
    const normalized: NotificationDisplayState[] = []
    for (const raw of states) {
      const value = upper(String(raw))
      if (!isDisplayState(value)) {
        throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', `未知通知状态 ${JSON.stringify(raw)}`)
      }
      if (!normalized.includes(value)) normalized.push(value)
    }
    return normalized
  }

  private sqlFilterOf(request: NotificationListRequest, includeGenerated: boolean): NotificationQueryFilter {
    const filter: NotificationQueryFilter = {}
    if (request.recipientSessionId !== undefined) {
      filter.recipientSessionId = request.recipientSessionId
      filter.includeGlobal = request.includeGlobal === true
    }
    if (request.notificationKind !== undefined) filter.notificationKind = upper(request.notificationKind)
    if (request.sourceKind !== undefined) filter.sourceKind = upper(request.sourceKind)
    if (request.sourceId !== undefined) filter.sourceId = request.sourceId
    if (request.taskId !== undefined) filter.taskId = request.taskId
    if (request.occurrenceKey !== undefined) filter.occurrenceKey = request.occurrenceKey
    if (request.severity !== undefined) {
      const severity = upper(String(request.severity))
      if (!isSeverity(severity)) {
        throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', `severity 非法：${request.severity}`)
      }
      filter.severity = severity
    }
    if (request.deliveryState !== undefined) {
      const deliveryState = upper(String(request.deliveryState))
      if (!isDeliveryState(deliveryState)) {
        throw new NotificationServiceError(
          'NOTIFICATION_INVALID_INPUT',
          `deliveryState 非法：${request.deliveryState}`,
        )
      }
      filter.deliveryState = deliveryState
    } else if (!includeGenerated) {
      filter.excludeGenerated = true
    }
    return filter
  }

  private matchesRequest(
    view: NotificationView,
    request: NotificationListRequest,
    states: readonly NotificationDisplayState[],
  ): boolean {
    if (states.length > 0) {
      // 五态过滤里的 PENDING 包含高风险变体 HIGH_PENDING（同一来源待处理事实）。
      const matchesState = states.includes(view.displayState) ||
        (states.includes('PENDING') && view.displayState === 'HIGH_PENDING')
      if (!matchesState) return false
    }
    if (request.unreadOnly === true && !view.unread) return false
    if (request.pendingOnly === true && !view.pending) return false
    if (request.failedOnly === true && !view.failed) return false
    return true
  }

  private scan(
    store: EngineStore,
    sqlFilter: NotificationQueryFilter,
    matches: (view: NotificationView) => boolean,
    limit: number | null,
    cursor: NotificationCursor | undefined,
  ): { items: NotificationView[]; nextCursor: string | null; truncated: boolean } {
    const batchSize = 200
    const items: NotificationView[] = []
    let after = cursor
    let lastScanned: NotificationCursor | undefined
    let scannedRows = 0
    let truncated = false
    while (true) {
      const batch = queryNotificationRecords(store, {
        ...sqlFilter,
        ...(after === undefined ? {} : { after }),
        limit: batchSize,
      })
      if (batch.length === 0) return { items, nextCursor: null, truncated }
      for (const row of batch) {
        scannedRows += 1
        lastScanned = { createdAt: row.createdAt, notificationId: row.notificationId }
        const view = this.toView(store, row)
        if (!matches(view)) continue
        items.push(view)
        if (limit !== null && items.length === limit + 1) {
          // 多扫到一条 → 说明还有下一页；游标停在「最后一条返回项」，不跳过它。
          const cut = items.slice(0, limit)
          const last = cut[cut.length - 1]
          return {
            items: cut,
            nextCursor: encodeNotificationCursor({
              createdAt: last.createdAt,
              notificationId: last.notificationId,
            }),
            truncated: false,
          }
        }
      }
      after = lastScanned
      if (batch.length < batchSize) return { items, nextCursor: null, truncated }
      if (scannedRows >= this.listScanLimit) {
        truncated = true
        return {
          items,
          nextCursor: lastScanned === undefined ? null : encodeNotificationCursor(lastScanned),
          truncated,
        }
      }
    }
  }

  private toView(store: EngineStore, record: NotificationRecord): NotificationView {
    const severity = upper(record.severity)
    if (!isSeverity(severity)) {
      throw new NotificationServiceError(
        'NOTIFICATION_INTEGRITY',
        `通知 ${record.notificationId} 的 severity ${JSON.stringify(record.severity)} 不在 NORMAL/HIGH 内`,
        { notificationId: record.notificationId },
      )
    }
    const deliveryState = upper(record.deliveryState)
    if (!isDeliveryState(deliveryState)) {
      throw new NotificationServiceError(
        'NOTIFICATION_INTEGRITY',
        `通知 ${record.notificationId} 的 delivery_state ${JSON.stringify(record.deliveryState)} 非法`,
        { notificationId: record.notificationId },
      )
    }
    const resolution = this.resolutionOf(record)
    const pending = resolution.pending === true
    const state: NotificationState = notificationStateOf({
      deliveryState,
      readAt: record.readAt,
      pending,
    })
    const displayState = notificationDisplayStateOf({
      deliveryState,
      severity,
      readAt: record.readAt,
      pending,
    })
    return {
      notificationId: record.notificationId,
      notificationKind: upper(record.notificationKind),
      sourceKind: upper(record.sourceKind),
      sourceId: record.sourceId,
      recipientSessionId: record.recipientSessionId,
      taskId: record.taskId,
      occurrenceKey: record.occurrenceKey,
      severity,
      deliveryState,
      channel: record.channel,
      targetKind: upper(record.targetKind),
      targetId: record.targetId,
      summary: sanitizeNotificationSummary(record.summary),
      state,
      displayState,
      unread: record.readAt === null && deliveryState === 'DELIVERED',
      pending,
      pendingState: resolution.state,
      pendingDegraded: resolution.degraded === true,
      failed: deliveryState === 'FAILED',
      attemptCount: record.attemptCount,
      lastError: record.lastError === null ? null : sanitizeNotificationError(record.lastError),
      version: record.version,
      createdAt: record.createdAt,
      deliveredAt: record.deliveredAt,
      readAt: record.readAt,
      updatedAt: record.updatedAt,
    }
  }

  private resolutionOf(record: NotificationRecord): NotificationSourceResolution {
    try {
      return this.sourceResolver.resolve(record)
    } catch (error) {
      // 读面不能因为解析器异常整页失败；降级为「无法证明 pending」，不制造假 PENDING。
      return {
        pending: false,
        state: null,
        degraded: true,
        reason: `resolver-error:${error instanceof Error ? error.name : 'unknown'}`,
      }
    }
  }

  /** 供测试 / 集成方直接解释某条通知的来源 pending（只读）。 */
  resolveSource(record: NotificationRecord): NotificationSourceResolution {
    return this.resolutionOf(record)
  }

  // ───────────────────────── 已读 ─────────────────────────

  /**
   * 标记已读：`notification version + command_id` 幂等，只写 `read_at`。
   * 重复 command_id 返回首次结果；已读后换新 command_id 返回 `alreadyRead: true`。
   * READ 不解决来源——问题 / 任务 / 授权记录保持原状。
   */
  notificationMarkRead(input: NotificationMarkReadInput): NotificationMarkReadResponse {
    const store = this.resolveStore()
    const notificationId = this.requireText('notificationId', input.notificationId, NOTIFICATION_REF_MAX_CHARS)
    if (input.expectedVersion !== undefined && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0)) {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', 'expectedVersion 必须是非负整数')
    }
    const commandId = input.commandId === undefined
      ? undefined
      : this.requireText('commandId', input.commandId, 256)
    const outcome = this.runIdempotent(
      store,
      {
        ...(commandId === undefined ? {} : { commandId }),
        type: 'notification.markRead',
        payload: { notificationId, expectedVersion: input.expectedVersion ?? null },
      },
      () =>
        store.transaction((tx): { notification: NotificationView; alreadyRead: boolean } => {
          const record = getNotificationRecord(tx, notificationId)
          if (record === undefined) {
            throw new NotificationServiceError('NOTIFICATION_NOT_FOUND', `通知 ${notificationId} 不存在`, {
              notificationId,
            })
          }
          if (input.expectedVersion !== undefined && record.version !== input.expectedVersion) {
            throw new NotificationServiceError(
              'NOTIFICATION_VERSION_CONFLICT',
              `通知 ${notificationId} 版本冲突：期望 ${input.expectedVersion}，当前 ${record.version}`,
              { notificationId, expectedVersion: input.expectedVersion, currentVersion: record.version },
            )
          }
          if (upper(record.deliveryState) === 'GENERATED') {
            throw new NotificationServiceError(
              'NOTIFICATION_NOT_DELIVERED',
              `通知 ${notificationId} 尚未投递，不能标记已读`,
              { notificationId },
            )
          }
          if (record.readAt !== null) {
            return { notification: this.toView(tx, record), alreadyRead: true }
          }
          const now = this.now()
          const next: NotificationRecord = {
            ...record,
            readAt: now,
            updatedAt: now,
            version: record.version + 1,
          }
          saveNotificationRecord(tx, next)
          return { notification: this.toView(tx, next), alreadyRead: false }
        }),
    )
    return { ...outcome.result, deduplicated: outcome.deduplicated }
  }

  // ───────────────────────── quiet（per-session） ─────────────────────────

  notificationPreferencesGet(sessionId: string): NotificationPreferencesView {
    const id = this.requireText('sessionId', sessionId, 256)
    return this.preferencesViewOf(this.resolveStore(), id)
  }

  private preferencesViewOf(store: EngineStore, sessionId: string): NotificationPreferencesView {
    const setting = getSessionSettingRecord(store, sessionId, NOTIFICATION_PREFERENCES_KEY)
    return {
      sessionId,
      quiet: setting === undefined ? false : readQuiet(setting.value),
      updatedAt: setting?.updatedAt ?? null,
    }
  }

  /**
   * 写 quiet：复用 `session_settings` 的 per-session key（不新增 schema、不宣称额外审计）。
   * quiet 只降低普通即时提示；HIGH / FAILED / 全局列表不受影响。
   */
  notificationPreferencesSet(input: NotificationPreferencesSetInput): NotificationPreferencesSetResponse {
    const store = this.resolveStore()
    const sessionId = this.requireText('sessionId', input.sessionId, 256)
    if (typeof input.quiet !== 'boolean') {
      throw new NotificationServiceError('NOTIFICATION_INVALID_INPUT', 'quiet 必须是布尔值')
    }
    const commandId = input.commandId === undefined
      ? undefined
      : this.requireText('commandId', input.commandId, 256)
    const outcome = this.runIdempotent(
      store,
      {
        ...(commandId === undefined ? {} : { commandId }),
        type: 'notification.preferences.set',
        payload: { sessionId, quiet: input.quiet },
      },
      () =>
        store.transaction((tx): NotificationPreferencesView => {
          const now = this.now()
          setSessionSettingRecord(tx, {
            sessionId,
            key: NOTIFICATION_PREFERENCES_KEY,
            value: { quiet: input.quiet },
            now,
          })
          return { sessionId, quiet: input.quiet, updatedAt: now }
        }),
    )
    return { ...outcome.result, deduplicated: outcome.deduplicated }
  }

  // ───────────────────────── 幂等写 ─────────────────────────

  private runIdempotent<T extends object>(
    store: EngineStore,
    identity: { commandId?: string; type: string; payload: unknown },
    effect: () => T,
  ): { result: T; deduplicated: boolean } {
    try {
      const outcome = runDecisionCommand(
        store,
        identity,
        () => effect() as unknown as Record<string, unknown>,
        this.now(),
      )
      return { result: outcome.result as T, deduplicated: outcome.deduplicated }
    } catch (error) {
      if (error instanceof DecisionCommandConflictError) {
        throw new NotificationServiceError('NOTIFICATION_COMMAND_CONFLICT', error.message)
      }
      throw error
    }
  }
}

// ───────────────────────── 预算 rank 小工具 ─────────────────────────

function rankNotification(store: EngineStore, record: NotificationRecord, hourStart: number): number {
  return rankNotificationInHour(store, {
    recipientSessionId: record.recipientSessionId,
    severity: 'NORMAL',
    notificationId: record.notificationId,
    hourStart,
    hourEnd: hourStart + NOTIFICATION_HOUR_MS,
    excludeNotificationKind: NOTIFICATION_DIGEST_KIND,
  })
}
