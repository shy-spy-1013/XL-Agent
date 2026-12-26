import {
  getNotificationRecord,
  getWatchdogReportRecord,
  listWatchdogReportRecords,
  notificationIdOf,
  saveWatchdogReportRecord,
  type EngineStore,
  type WatchdogReportRecord,
} from '@personal/persistence'
import {
  WATCHDOG_SEVERITIES,
  type WatchdogFinding,
  type WatchdogModelCallRecord,
  type WatchdogRepairRecord,
} from '@personal/task-domain'
import { DecisionCommandConflictError, runDecisionCommand } from './decision-idempotency.ts'


export type WatchdogReportDecision = 'RESOLVED' | 'IGNORED'

export type WatchdogReportServiceErrorCode =
  | 'WATCHDOG_REPORT_INVALID_INPUT'
  | 'WATCHDOG_REPORT_NOT_FOUND'
  | 'WATCHDOG_REPORT_VERSION_CONFLICT'
  | 'WATCHDOG_REPORT_ACTOR_REQUIRED'
  | 'WATCHDOG_REPORT_COMMAND_CONFLICT'

export class WatchdogReportServiceError extends Error {
  readonly code: WatchdogReportServiceErrorCode
  readonly details: Record<string, unknown>

  constructor(code: WatchdogReportServiceErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'WatchdogReportServiceError'
    this.code = code
    this.details = details
  }
}

export interface WatchdogReportView {
  reportId: string
  incidentKey: string
  triggerId: string
  severity: 'NORMAL' | 'HIGH'
  status: 'OPEN' | 'RESOLVED' | 'IGNORED'
  requiresAction: boolean
  title: string
  summary: string
  findings: WatchdogFinding[]
  modelCalls: WatchdogModelCallRecord[]
  repairs: WatchdogRepairRecord[]
  version: number
  createdAt: number
  resolvedAt: number | null
  resolvedBy: string | null
  /** 同一报告的稳定通知引用（派生 ID，不含 recipient）。 */
  notificationId: string | null
  notificationDeliveryState: string | null
}

export interface WatchdogReportListRequest {
  status?: string | readonly string[]
  severity?: string
  requiresAction?: boolean
  limit?: number
}

export interface WatchdogReportListResponse {
  generatedAt: number
  items: WatchdogReportView[]
  total: number
}

export interface WatchdogReportResolveInput {
  reportId: string
  actorSessionId: string
  expectedVersion: number
  commandId: string
  decision?: WatchdogReportDecision
}

export type WatchdogReportStoreSource = EngineStore | (() => EngineStore | undefined)

function upper(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : ''
}

function requireText(name: string, value: unknown, maxChars = 512): string {
  if (typeof value !== 'string') {
    throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', `${name} 必须是字符串`)
  }
  const trimmed = value.trim()
  if (trimmed.length === 0) {
    throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', `${name} 不能为空`)
  }
  if (trimmed.length > maxChars) {
    throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', `${name} 超过 ${maxChars} 字符上限`)
  }
  return trimmed
}

function severityOf(value: string): 'NORMAL' | 'HIGH' {
  const normalized = upper(value)
  return normalized === 'HIGH' ? 'HIGH' : 'NORMAL'
}

function statusOf(value: string): 'OPEN' | 'RESOLVED' | 'IGNORED' {
  const normalized = upper(value)
  if (normalized === 'RESOLVED') return 'RESOLVED'
  if (normalized === 'IGNORED') return 'IGNORED'
  return 'OPEN'
}

export class WatchdogReportService {
  private readonly storeSource: WatchdogReportStoreSource
  private readonly now: () => number

  constructor(options: { store: WatchdogReportStoreSource; now?: () => number }) {
    this.storeSource = options.store
    this.now = options.now ?? Date.now
  }

  private store(): EngineStore {
    if (typeof this.storeSource === 'function') {
      const store = this.storeSource()
      if (store === undefined) {
        throw new WatchdogReportServiceError('WATCHDOG_REPORT_NOT_FOUND', '当前组合没有持久化真源，报告不可用')
      }
      return store
    }
    return this.storeSource
  }

  private viewOf(store: EngineStore, record: WatchdogReportRecord): WatchdogReportView {
    const notificationId = notificationIdOf({
      channel: 'IN_APP',
      notificationKind: 'WATCHDOG_REPORT',
      sourceKind: 'WATCHDOG_REPORT',
      sourceId: record.reportId,
    })
    const notification = getNotificationRecord(store, notificationId)
    return {
      reportId: record.reportId,
      incidentKey: record.incidentKey,
      triggerId: record.triggerId,
      severity: severityOf(record.severity),
      status: statusOf(record.status),
      requiresAction: record.requiresAction,
      title: record.title,
      summary: record.summary,
      findings: Array.isArray(record.findings) ? (record.findings as WatchdogFinding[]) : [],
      modelCalls: Array.isArray(record.modelCalls) ? (record.modelCalls as WatchdogModelCallRecord[]) : [],
      repairs: Array.isArray(record.repairs) ? (record.repairs as WatchdogRepairRecord[]) : [],
      version: record.version,
      createdAt: record.createdAt,
      resolvedAt: record.resolvedAt,
      resolvedBy: record.resolvedBy,
      notificationId,
      notificationDeliveryState: notification?.deliveryState ?? null,
    }
  }

  list(request: WatchdogReportListRequest = {}): WatchdogReportListResponse {
    const store = this.store()
    const limit = request.limit === undefined ? 50 : request.limit
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', 'limit 必须是 1..200 的整数')
    }
    if (request.severity !== undefined && !(WATCHDOG_SEVERITIES as readonly string[]).includes(upper(request.severity))) {
      throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', 'severity 必须是 NORMAL / HIGH')
    }
    if (request.status !== undefined) {
      const statuses = Array.isArray(request.status) ? request.status : [request.status]
      for (const status of statuses) {
        if (!['OPEN', 'RESOLVED', 'IGNORED'].includes(upper(status))) {
          throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', `未知报告状态 ${JSON.stringify(status)}`)
        }
      }
    }
    const normalizedStatus = request.status === undefined
      ? undefined
      : Array.isArray(request.status)
        ? request.status.map((status) => upper(status))
        : upper(request.status)
    const records = listWatchdogReportRecords(store, {
      ...(normalizedStatus === undefined ? {} : { status: normalizedStatus }),
      ...(request.severity === undefined ? {} : { severity: upper(request.severity) }),
      limit: 1000,
    })
    const filtered = request.requiresAction === undefined
      ? records
      : records.filter((record) => record.requiresAction === request.requiresAction)
    return {
      generatedAt: this.now(),
      items: filtered.slice(0, limit).map((record) => this.viewOf(store, record)),
      total: filtered.length,
    }
  }

  get(reportId: string): WatchdogReportView {
    const store = this.store()
    const id = requireText('reportId', reportId)
    const record = getWatchdogReportRecord(store, id)
    if (record === undefined) {
      throw new WatchdogReportServiceError('WATCHDOG_REPORT_NOT_FOUND', `报告 ${id} 不存在`, { reportId: id })
    }
    return this.viewOf(store, record)
  }

  /**
   * 显式解决 / 忽略报告：`expectedVersion` 乐观锁 + `commandId` 幂等 + actor Session 校验。
   * 重复 commandId 返回首次结果；READ 不会走到这里。
   */
  resolve(input: WatchdogReportResolveInput): { report: WatchdogReportView; deduplicated: boolean; alreadyResolved: boolean } {
    const store = this.store()
    const reportId = requireText('reportId', input.reportId)
    const actor = requireText('actorSessionId', input.actorSessionId, 256)
    const commandId = requireText('commandId', input.commandId, 256)
    const decision = input.decision ?? 'RESOLVED'
    if (decision !== 'RESOLVED' && decision !== 'IGNORED') {
      throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', 'decision 必须是 RESOLVED / IGNORED')
    }
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
      throw new WatchdogReportServiceError('WATCHDOG_REPORT_INVALID_INPUT', 'expectedVersion 必须是非负整数')
    }
    if (!store.hasSession(actor) || store.isInternalSession(actor)) {
      throw new WatchdogReportServiceError(
        'WATCHDOG_REPORT_ACTOR_REQUIRED',
        `actorSessionId ${actor} 不是可写的用户 Session`,
        { actorSessionId: actor },
      )
    }
    try {
      const outcome = runDecisionCommand(
        store,
        {
          commandId,
          type: 'watchdog.report.resolve',
          payload: { reportId, actorSessionId: actor, expectedVersion: input.expectedVersion, decision },
        },
        () => store.transaction((tx) => {
          const record = getWatchdogReportRecord(tx, reportId)
          if (record === undefined) {
            throw new WatchdogReportServiceError('WATCHDOG_REPORT_NOT_FOUND', `报告 ${reportId} 不存在`, { reportId })
          }
          if (record.version !== input.expectedVersion) {
            throw new WatchdogReportServiceError(
              'WATCHDOG_REPORT_VERSION_CONFLICT',
              `报告 ${reportId} 版本冲突：期望 ${input.expectedVersion}，当前 ${record.version}`,
              { reportId, expectedVersion: input.expectedVersion, currentVersion: record.version },
            )
          }
          if (statusOf(record.status) !== 'OPEN') {
            return { report: this.viewOf(tx, record), alreadyResolved: true }
          }
          const now = this.now()
          const next: WatchdogReportRecord = {
            ...record,
            status: decision,
            version: record.version + 1,
            resolvedAt: now,
            resolvedBy: actor,
          }
          saveWatchdogReportRecord(tx, next)
          return { report: this.viewOf(tx, next), alreadyResolved: false }
        }),
        this.now(),
      )
      return { ...outcome.result, deduplicated: outcome.deduplicated }
    } catch (error) {
      if (error instanceof DecisionCommandConflictError) {
        throw new WatchdogReportServiceError('WATCHDOG_REPORT_COMMAND_CONFLICT', error.message)
      }
      throw error
    }
  }
}
