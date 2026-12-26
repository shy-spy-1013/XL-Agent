/**
 * 步骤 3 · 晓灵统一确定性通知层共享契约（前后端共用，零 Node 依赖）。
 */

export type NotificationChannel = 'web' | 'pwa' | 'feishu' | 'wecom' | 'weixin'

export type NotificationEventKind = 'bg_task' | 'schedule_reminder' | 'schedule_ai' | 'approval' | 'watch' | 'new_mail' | 'channel_expired' | 'test'

export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = ['web', 'pwa', 'feishu', 'wecom', 'weixin'] as const

export const DEFAULT_DND_START = '23:00'
export const DEFAULT_DND_END = '07:30'
export const BEIJING_OFFSET_MS = 8 * 3_600_000

export interface PushSubscriptionInput {
  readonly endpoint: string
  readonly keys: {
    readonly p256dh: string
    readonly auth: string
  }
}

export interface NotificationDeviceView {
  readonly deviceId: string
  readonly channel: NotificationChannel
  readonly label: string
  readonly userAgentShort: string
  readonly pushEnabled: boolean
  readonly hasSubscription: boolean
  readonly createdAt: number
  readonly lastSeenAt: number
}

export interface NotificationSettingsView {
  readonly dndEnabled: boolean
  readonly dndStart: string
  readonly dndEnd: string
  readonly allowReminderDuringDnd: boolean
  readonly updatedAt: number
}

export interface NotificationSettingsPatch {
  readonly dndEnabled?: boolean
  readonly dndStart?: string
  readonly dndEnd?: string
  readonly allowReminderDuringDnd?: boolean
}

export interface NotificationEventView {
  readonly eventKey: string
  readonly kind: NotificationEventKind
  readonly sourceId: string
  readonly title: string
  readonly body: string
  readonly targetSessionId: string | null
  readonly originDeviceId: string | null
  readonly originChannel: NotificationChannel | null
  readonly createdAt: number
  readonly readAt: number | null
  readonly readByDeviceId: string | null
  readonly dndSuppressed: boolean
  readonly pushSentCount: number
}

export interface NotificationBootstrapResponse {
  readonly available: boolean
  readonly now: number
  readonly vapidPublicKey: string
  readonly settings: NotificationSettingsView
  readonly devices: readonly NotificationDeviceView[]
  readonly unread: readonly NotificationEventView[]
}

export interface NotificationPushPayload {
  readonly action: 'notify' | 'dismiss'
  readonly eventKey: string
  readonly tag: string
  readonly kind?: NotificationEventKind
  readonly sourceId?: string
  readonly title?: string
  readonly body?: string
  readonly targetSessionId?: string | null
  readonly url?: string
}

export interface AssistantNotificationsRpcPort {
  now(): number
  bootstrap(currentDeviceId?: string): NotificationBootstrapResponse
  registerDevice(input: {
    deviceId: string
    channel: NotificationChannel
    label: string
    userAgentShort?: string
  }): NotificationDeviceView
  subscribePush(input: {
    deviceId: string
    channel?: NotificationChannel
    label?: string
    userAgentShort?: string
    subscription: PushSubscriptionInput
  }): NotificationDeviceView
  unsubscribePush(deviceId: string): NotificationDeviceView
  removeDevice(deviceId: string): { ok: true }
  updateSettings(patch: NotificationSettingsPatch): NotificationSettingsView
  markRead(input: {
    eventKey?: string
    sourceId?: string
    deviceId?: string
  }): Promise<{ ok: true; updated: number; eventKeys: readonly string[] }>
  sendTest(deviceId: string): Promise<{ ok: true; sent: boolean }>
}

export function isNotificationChannel(value: unknown): value is NotificationChannel {
  return value === 'web' || value === 'pwa' || value === 'feishu' || value === 'wecom' || value === 'weixin'
}

/** 校验 24 小时制 `HH:mm`。 */
export function isValidClockTime(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = /^(\d{2}):(\d{2})$/u.exec(value.trim())
  if (match === null) return false
  const hour = Number(match[1])
  const minute = Number(match[2])
  return Number.isInteger(hour) && Number.isInteger(minute) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59
}

function minutesOfClock(hhmm: string): number {
  const [hStr = '0', mStr = '0'] = hhmm.trim().split(':')
  return Number(hStr) * 60 + Number(mStr)
}

/** 计算给定时间戳在北京时间（UTC+8）下处于当天第几分钟 [0, 1439]。 */
export function beijingMinutesOfDay(nowMs: number): number {
  const shifted = new Date(nowMs + BEIJING_OFFSET_MS)
  return shifted.getUTCHours() * 60 + shifted.getUTCMinutes()
}

/**
 * 判断指定时间是否处于夜间免打扰时段（北京时间）。
 * - 跨午夜（如 `23:00` → `07:30`）：`minutes >= 23:00 || minutes < 07:30`
 * - 同日（如 `13:00` → `14:00`）：`minutes >= 13:00 && minutes < 14:00`
 * - 起止相同：视为不拦截。
 */
export function isInQuietHours(
  nowMs: number,
  settings: Pick<NotificationSettingsView, 'dndEnabled' | 'dndStart' | 'dndEnd'>,
): boolean {
  if (!settings.dndEnabled) return false
  if (!isValidClockTime(settings.dndStart) || !isValidClockTime(settings.dndEnd)) return false
  const start = minutesOfClock(settings.dndStart)
  const end = minutesOfClock(settings.dndEnd)
  if (start === end) return false
  const current = beijingMinutesOfDay(nowMs)
  if (start > end) {
    return current >= start || current < end
  }
  return current >= start && current < end
}

/**
 * 确定性来源路由：
 * - 手动后台任务若记录了 `originDeviceId`，仅在发起设备出声弹条；
 * - 定时提醒、定时 AI 或历史无 `originDeviceId` 记录全端提示。
 */
export function shouldToastOnDevice(
  input: {
    readonly source?: 'manual' | 'schedule'
    readonly originDeviceId?: string | null
  },
  currentDeviceId: string | null | undefined,
): boolean {
  if (input.source === 'schedule') return true
  const origin = input.originDeviceId?.trim() ?? ''
  if (origin.length === 0) return true
  if (typeof currentDeviceId !== 'string' || currentDeviceId.trim().length === 0) return true
  return origin === currentDeviceId.trim()
}

export function buildBgTaskEventKey(taskId: string, attempt: number): string {
  const safeAttempt = Math.max(1, Math.trunc(attempt))
  return `bg-task:${taskId}:attempt:${safeAttempt}`
}

export function buildScheduleFireEventKey(fireId: string): string {
  return `schedule-fire:${fireId}`
}
