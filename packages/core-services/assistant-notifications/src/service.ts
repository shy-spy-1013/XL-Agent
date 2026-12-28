import { Agent } from 'node:https'
import { isIP } from 'node:net'
import { generateVAPIDKeys, sendNotification } from 'web-push'
import {
  DEFAULT_DND_START, DEFAULT_DND_END,
  isInQuietHours,
  isNotificationChannel,
  isValidClockTime,
  type AssistantNotificationsRpcPort,
  type NotificationBootstrapResponse,
  type NotificationChannel,
  type NotificationDeviceView,
  type NotificationEventKind,
  type NotificationEventView,
  type NotificationPushPayload,
  type NotificationSettingsPatch,
  type NotificationSettingsView,
  type PushSubscriptionInput,
} from './contract.ts'
import { AssistantNotificationsStore, type StoredPushDevice } from './store.ts'
import { DEFAULT_VAPID_SUBJECT, loadOrCreateVapidKeys, type VapidKeyPair } from './vapid.ts'

// 按 Unicode 码点截取，避免拆开表情，也不为超长原文分配等长数组。
function limitBody(text: string, limit: number, suffix = ''): string {
  if (text.length <= limit) return text
  let end = 0
  for (const char of text) {
    if (limit-- === 0) return text.slice(0, end) + suffix
    end += char.length
  }
  return text
}

export class AssistantNotificationError extends Error {
  readonly code: string

  constructor(message: string, code = 'invalid') {
    super(message)
    this.name = 'AssistantNotificationError'
    this.code = code
  }
}

export interface PushSender {
  send(
    subscription: PushSubscriptionInput,
    payloadJson: string,
    options: { vapidDetails: VapidKeyPair; TTL: number },
  ): Promise<void>
}

export interface EmitNotificationInput {
  readonly pushEnabled?: boolean
  readonly eventKey: string
  readonly kind: Exclude<NotificationEventKind, 'test'>
  readonly sourceId: string
  readonly title: string
  readonly body: string
  readonly targetSessionId?: string | null
  readonly originDeviceId?: string | null
  readonly originChannel?: string | null
}

export interface EmitNotificationResult {
  readonly created: boolean
  readonly dndSuppressed: boolean
  readonly pushSentCount: number
  readonly event: NotificationEventView
}

export interface AssistantNotificationsServiceOptions {
  readonly escalationDelayMs?: number
  readonly externalDeliver?: (event: NotificationEventView, context: { url: string }) => Promise<{ delivered: boolean; fallbackNote?: string }>
  readonly dbPath: string
  readonly vapidPath?: string
  readonly vapidSubject?: string
  readonly now?: () => number
  readonly pushSender?: PushSender
  /** 向不受信任的客户端开放订阅时，发送前校验域名并固定本次连接的公网地址。 */
  readonly resolvePushHost?: (host: string) => Promise<{ resolvedIp: string }>
  readonly onChanged?: (info: { eventKey: string; state: 'GENERATED' | 'DELIVERED' | 'FAILED' }) => void
  readonly onSyncUnderlyingRead?: (info: { kind: NotificationEventKind; sourceId: string }) => void
  readonly onError?: (error: unknown) => void
}

function defaultPushSender(resolveHost: AssistantNotificationsServiceOptions['resolvePushHost']): PushSender {
  return {
    async send(subscription, payloadJson, options) {
      if (!resolveHost) {
        await sendNotification(subscription, payloadJson, options)
        return
      }
      const url = new URL(subscription.endpoint)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('推送订阅地址无效')
      const { resolvedIp } = await resolveHost(url.hostname)
      const family = isIP(resolvedIp)
      if (!family) throw new Error('推送地址解析失败')
      // 保留原始主机名供 TLS 校验，避免二次解析切换地址。
      const agent = new Agent({
        lookup: (_host, opts, callback) => {
          if (opts.all) callback(null, [{ address: resolvedIp, family }], family)
          else callback(null, resolvedIp, family)
        },
      })
      try {
        await sendNotification(subscription, payloadJson, { ...options, agent })
      } finally { agent.destroy() }
    },
  }
}

function isExpiredSubscriptionError(error: unknown): boolean {
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode
  return statusCode === 404 || statusCode === 410
}

function normalizeDeviceId(raw: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (value.length === 0 || value.length > 128) {
    throw new AssistantNotificationError('设备编号无效，请刷新页面后重试', 'invalid_device')
  }
  return value
}

function validateSubscription(raw: unknown): PushSubscriptionInput {
  if (typeof raw !== 'object' || raw === null) {
    throw new AssistantNotificationError('推送订阅信息不完整', 'invalid_subscription')
  }
  const obj = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
  const endpoint = typeof obj.endpoint === 'string' ? obj.endpoint.trim() : ''
  const p256dh = typeof obj.keys?.p256dh === 'string' ? obj.keys.p256dh.trim() : ''
  const auth = typeof obj.keys?.auth === 'string' ? obj.keys.auth.trim() : ''
  if (endpoint.length === 0 || (!endpoint.startsWith('https://') && !endpoint.startsWith('http://127.0.0.1') && !endpoint.startsWith('http://localhost'))) {
    throw new AssistantNotificationError('推送订阅地址不合法', 'invalid_subscription')
  }
  if (p256dh.length === 0 || auth.length === 0) {
    throw new AssistantNotificationError('推送加密密钥缺失，请重新开启', 'invalid_subscription')
  }
  return { endpoint, keys: { p256dh, auth } }
}

function buildTargetUrl(eventKey: string, kind: NotificationEventKind, sourceId: string): string {
  const params = new URLSearchParams({ notifyEvent: eventKey })
  if (kind === 'bg_task' || kind === 'schedule_ai') {
    params.set('taskId', sourceId)
  } else if (kind === 'schedule_reminder') {
    params.set('fireId', sourceId)
  } else if (kind === 'approval') {
    params.set('approvalId', sourceId)
  }
  return `/?${params.toString()}`
}

export class AssistantNotificationsService implements AssistantNotificationsRpcPort {
  private readonly store: AssistantNotificationsStore
  private readonly vapid: VapidKeyPair
  private readonly pushSender: PushSender
  private readonly nowFn: () => number
  private readonly externalDeliver: AssistantNotificationsServiceOptions['externalDeliver']
  private readonly onChanged: AssistantNotificationsServiceOptions['onChanged']
  private readonly onSyncUnderlyingRead: AssistantNotificationsServiceOptions['onSyncUnderlyingRead']
  private readonly onError: AssistantNotificationsServiceOptions['onError']
  private readonly escalationDelayMs: number
  private readonly escalations = new Map<string, ReturnType<typeof setTimeout>>()
  private closed = false
  private readonly syncingSourceIds = new Set<string>()

  constructor(options: AssistantNotificationsServiceOptions) {
    this.escalationDelayMs = options.escalationDelayMs ?? 30_000
    this.nowFn = options.now ?? (() => Date.now())
    this.store = new AssistantNotificationsStore({ dbPath: options.dbPath, now: this.nowFn })
    this.vapid = options.vapidPath !== undefined
      ? loadOrCreateVapidKeys(options.vapidPath, options.vapidSubject)
      : { ...generateVAPIDKeys(), subject: options.vapidSubject?.trim() || DEFAULT_VAPID_SUBJECT }
    this.pushSender = options.pushSender ?? defaultPushSender(options.resolvePushHost)
    this.externalDeliver = options.externalDeliver
    this.onChanged = options.onChanged
    this.onSyncUnderlyingRead = options.onSyncUnderlyingRead
    this.onError = options.onError
  }

  now(): number {
    return this.nowFn()
  }

  bootstrap(_currentDeviceId?: string): NotificationBootstrapResponse {
    return {
      available: true,
      now: this.now(),
      vapidPublicKey: this.vapid.publicKey,
      settings: this.store.getSettings(),
      devices: this.store.listDevices(),
      unread: this.store.listUnread(50),
    }
  }

  registerDevice(input: {
    deviceId: string
    channel: NotificationChannel
    label: string
    userAgentShort?: string
  }): NotificationDeviceView {
    const deviceId = normalizeDeviceId(input.deviceId)
    const channel: NotificationChannel = isNotificationChannel(input.channel) ? input.channel : 'web'
    const label = (typeof input.label === 'string' && input.label.trim().length > 0 ? input.label.trim() : '晓灵设备').slice(0, 80)
    return this.store.upsertDevice({
      deviceId,
      channel,
      label,
      ...(input.userAgentShort === undefined ? {} : { userAgentShort: input.userAgentShort }),
    }, this.now())
  }

  subscribePush(input: {
    deviceId: string
    channel?: NotificationChannel
    label?: string
    userAgentShort?: string
    subscription: PushSubscriptionInput
  }): NotificationDeviceView {
    const deviceId = normalizeDeviceId(input.deviceId)
    const subscription = validateSubscription(input.subscription)
    return this.store.setPushSubscription({
      deviceId,
      ...(input.channel !== undefined && isNotificationChannel(input.channel) ? { channel: input.channel } : {}),
      ...(input.label === undefined ? {} : { label: input.label }),
      ...(input.userAgentShort === undefined ? {} : { userAgentShort: input.userAgentShort }),
      subscription,
    }, this.now())
  }

  unsubscribePush(deviceIdRaw: string): NotificationDeviceView {
    const deviceId = normalizeDeviceId(deviceIdRaw)
    const updated = this.store.clearPushSubscription(deviceId, this.now())
    if (updated === undefined) {
      throw new AssistantNotificationError('未找到这台设备记录', 'not_found')
    }
    return updated
  }

  removeDevice(deviceIdRaw: string): { ok: true } {
    const deviceId = normalizeDeviceId(deviceIdRaw)
    this.store.removeDevice(deviceId)
    return { ok: true }
  }

  updateSettings(patch: NotificationSettingsPatch): NotificationSettingsView {
    if (patch.dndStart !== undefined && !isValidClockTime(patch.dndStart)) {
      throw new AssistantNotificationError('免打扰开始时间格式应为 HH:mm（例如 23:00）')
    }
    if (patch.dndEnd !== undefined && !isValidClockTime(patch.dndEnd)) {
      throw new AssistantNotificationError('免打扰结束时间格式应为 HH:mm（例如 07:30）')
    }
    return this.store.updateSettings(patch, this.now())
  }

  async emit(input: EmitNotificationInput): Promise<EmitNotificationResult> {
    const eventKey = input.eventKey.trim()
    if (eventKey.length === 0) {
      throw new AssistantNotificationError('通知事件编号不能为空')
    }
    const now = this.now()
    const originDeviceId = typeof input.originDeviceId === 'string' && input.originDeviceId.trim().length > 0
      ? input.originDeviceId.trim()
      : null
    const originChannel = isNotificationChannel(input.originChannel) ? input.originChannel : null
    const settings = this.store.getSettings()
    const inDnd = isInQuietHours(now, settings) || (input.kind === 'new_mail' && isInQuietHours(now, {
      dndEnabled: true, dndStart: DEFAULT_DND_START, dndEnd: DEFAULT_DND_END,
    }))
    const dndSuppressed = inDnd && !(input.kind === 'schedule_reminder' && settings.allowReminderDuringDnd)

    const inserted = this.store.insertEventIfAbsent({
      eventKey,
      kind: input.kind,
      sourceId: input.sourceId,
      title: input.title.trim().slice(0, 120),
      body: limitBody(input.body.trim(), 20_000),
      targetSessionId: input.targetSessionId ?? null,
      originDeviceId,
      originChannel,
      dndSuppressed,
      createdAt: now,
    })

    if (!inserted.created) {
      return {
        created: false,
        dndSuppressed: inserted.event.dndSuppressed,
        pushSentCount: inserted.event.pushSentCount,
        event: inserted.event,
      }
    }

    let pushSentCount = 0
    if (input.pushEnabled !== false && !dndSuppressed) {
      const manual = input.kind === 'bg_task' && (originChannel === 'web' || originChannel === 'pwa')
      pushSentCount = await this.dispatch(inserted.event, manual ? 'origin' : 'normal')
      if (this.closed) return { created: true, dndSuppressed, pushSentCount, event: inserted.event }
      const stored = this.store.getEvent(eventKey)
      if (manual && originDeviceId !== null && stored?.readAt === null) {
        const timer = setTimeout(() => {
          this.escalations.delete(eventKey)
          void this.escalate(eventKey).catch(error => this.reportError(error))
        }, this.escalationDelayMs)
        timer.unref()
        this.escalations.set(eventKey, timer)
      }
    }

    const latest = this.store.getEvent(eventKey) ?? inserted.event
    if (latest.readAt === null) this.safeNotifyChanged(eventKey, 'GENERATED')
    return {
      created: true,
      dndSuppressed,
      pushSentCount,
      event: latest,
    }
  }

  isQuietHours(now = this.now()): boolean {
    return isInQuietHours(now, this.store.getSettings())
  }

  private canEscalate(key: string): boolean {
    return !this.closed && this.store.getEvent(key)?.readAt === null && !this.isQuietHours()
  }

  private async escalate(key: string): Promise<void> {
    if (!this.canEscalate(key)) return
    const event = this.store.getEvent(key)!
    await this.dispatch(event, 'escalate')
  }

  private async dispatch(event: NotificationEventView, mode: 'normal' | 'origin' | 'escalate'): Promise<number> {
    const delivered: StoredPushDevice[] = []
    const sent = await this.sendEvent(event, mode, delivered)
    if (this.closed || !sent) return sent
    const stored = this.store.updateEventPushStats(event.eventKey, event.pushSentCount + sent, false)
    // 已读时回执尚未返回，markRead 还不知道哪些设备已经收到。只消撤本次确实发出的通知。
    if (stored && stored.readAt !== null && delivered.length) {
      await this.dismiss(stored.eventKey, delivered, stored.readByDeviceId)
    }
    return sent
  }

  private async sendEvent(event: NotificationEventView, mode: 'normal' | 'origin' | 'escalate', delivered: StoredPushDevice[]): Promise<number> {
    const { eventKey, kind, sourceId, title, targetSessionId, originChannel, originDeviceId } = event
    if (kind === 'test') return 0
    const url = buildTargetUrl(eventKey, kind, sourceId)
    let externalCount = 0
    let fallback = ''
    if (this.externalDeliver && mode !== 'origin') {
      try {
        const result = await this.externalDeliver(event, { url })
        if (result.delivered && kind !== 'watch') return 1
        if (result.delivered) externalCount = 1
        fallback = result.fallbackNote?.trim() ?? ''
      } catch {
        fallback = '微信消息发送失败，已改用网页推送。'
      }
    }
    if (this.closed || this.store.getEvent(eventKey)?.readAt !== null) return externalCount
    const preview = limitBody(event.body, 360, '…')
    const targets = mode === 'escalate'
      ? this.store.listPushEnabledDevices().filter(device => device.deviceId !== originDeviceId)
      : this.resolvePushTargets(kind, this.externalDeliver && originChannel === 'weixin' ? null : originDeviceId)
    return externalCount + await this.deliverToDevices(targets, {
      action: 'notify', eventKey, tag: eventKey, kind, sourceId, title, targetSessionId, url,
      body: fallback ? preview + '\n' + fallback : preview,
    }, mode === 'escalate', delivered)
  }

  private async dismiss(eventKey: string, devices: readonly StoredPushDevice[], reader: string | null) {
    const targets = devices.filter(device => device.deviceId !== reader)
    await this.deliverToDevices(targets, { action: 'dismiss', eventKey, tag: eventKey })
  }

  async markRead(input: {
    eventKey?: string
    sourceId?: string
    deviceId?: string
  }): Promise<{ ok: true; updated: number; eventKeys: readonly string[] }> {
    const deviceId = typeof input.deviceId === 'string' && input.deviceId.trim().length > 0
      ? input.deviceId.trim()
      : null
    const now = this.now()
    const changed: NotificationEventView[] = []

    if (typeof input.eventKey === 'string' && input.eventKey.trim().length > 0) {
      const hit = this.store.markReadByKey(input.eventKey.trim(), deviceId, now)
      if (hit !== undefined) changed.push(hit)
    }
    if (typeof input.sourceId === 'string' && input.sourceId.trim().length > 0) {
      const hits = this.store.markReadBySourceId(input.sourceId.trim(), deviceId, now)
      for (const hit of hits) {
        if (!changed.some((item) => item.eventKey === hit.eventKey)) changed.push(hit)
      }
    }

    for (const { eventKey } of changed) {
      clearTimeout(this.escalations.get(eventKey))
      this.escalations.delete(eventKey)
    }
    for (const item of changed) {
      if (this.closed) break
      this.safeSyncUnderlyingRead(item.kind, item.sourceId)
      this.safeNotifyChanged(item.eventKey, 'DELIVERED')
      // 没有发出过系统通知时，只同步站内已读，无需向手机发送消撤。
      if (item.pushSentCount === 0 || this.closed) continue
      await this.dismiss(item.eventKey, this.store.listPushEnabledDevices(), deviceId)
    }

    // 即使通知账本里没有未读项，只要传了 sourceId 且非递归重入，也通知在线端刷新。
    if (changed.length === 0 && typeof input.sourceId === 'string' && input.sourceId.trim().length > 0) {
      const key = input.sourceId.trim()
      if (!this.syncingSourceIds.has(key)) {
        this.safeNotifyChanged(key, 'DELIVERED')
      }
    }

    return {
      ok: true,
      updated: changed.length,
      eventKeys: changed.map((item) => item.eventKey),
    }
  }

  async sendTest(deviceIdRaw: string): Promise<{ ok: true; sent: boolean }> {
    const deviceId = normalizeDeviceId(deviceIdRaw)
    const device = this.store.getStoredPushDevice(deviceId)
    if (device === undefined || !device.pushEnabled || device.subscription === null) {
      throw new AssistantNotificationError('这台设备还没有开启系统推送，请先点「开启本机推送」', 'not_subscribed')
    }
    const payload: NotificationPushPayload = {
      action: 'notify',
      eventKey: `test:${this.now()}`,
      tag: 'xiaoling-test',
      kind: 'test',
      sourceId: 'test',
      title: '晓灵测试通知',
      body: '这条推送已经通了，以后锁屏也能收到晓灵的提醒和后台任务结果。',
      url: '/',
    }
    const sentCount = await this.deliverToDevices([device], payload)
    if (sentCount === 0) {
      throw new AssistantNotificationError('测试推送没有发出去，订阅可能已失效，请重新开启本机推送', 'push_failed')
    }
    return { ok: true, sent: true }
  }

  private resolvePushTargets(kind: Exclude<NotificationEventKind, 'test'>, originDeviceId: string | null): StoredPushDevice[] {
    if (kind === 'bg_task' && originDeviceId !== null) {
      const device = this.store.getStoredPushDevice(originDeviceId)
      if (device !== undefined && device.pushEnabled && device.subscription !== null) {
        return [device]
      }
      return []
    }
    return this.store.listPushEnabledDevices()
  }

  private async deliverToDevices(devices: readonly StoredPushDevice[], payload: NotificationPushPayload, escalation = false, delivered?: StoredPushDevice[]): Promise<number> {
    if (devices.length === 0) return 0
    const body = JSON.stringify(payload)
    let sent = 0
    for (const device of devices) {
      if (this.closed || (escalation && this.isQuietHours())) break
      if (delivered && this.store.getEvent(payload.eventKey)?.readAt !== null) break
      if (device.subscription === null) continue
      const current = this.store.getStoredPushDevice(device.deviceId)
      if (!current?.pushEnabled || current.subscription?.endpoint !== device.subscription.endpoint
        || current.subscription.keys.p256dh !== device.subscription.keys.p256dh
        || current.subscription.keys.auth !== device.subscription.keys.auth) continue
      try {
        await this.pushSender.send(device.subscription, body, {
          vapidDetails: this.vapid,
          TTL: payload.action === 'dismiss' ? 300 : 3600,
        })
        sent += 1
        delivered?.push(device)
      } catch (error) {
        if (this.closed) break
        if (isExpiredSubscriptionError(error)) {
          this.store.clearPushSubscription(device.deviceId, this.now(), device.subscription)
          continue
        }
        this.reportError(error)
      }
    }
    return sent
  }

  private reportError(error: unknown) {
    try {
      void Promise.resolve(this.onError?.(error)).catch(() => {})
    } catch { /* 诊断失败不影响其他设备 */ }
  }

  private safeNotifyChanged(eventKey: string, state: 'GENERATED' | 'DELIVERED' | 'FAILED'): void {
    try {
      void Promise.resolve(this.onChanged?.({ eventKey, state })).catch(error => this.reportError(error))
    } catch (error) {
      this.reportError(error)
    }
  }

  private safeSyncUnderlyingRead(kind: NotificationEventKind, sourceId: string): void {
    if (this.onSyncUnderlyingRead === undefined || sourceId.length === 0) return
    if (this.syncingSourceIds.has(sourceId)) return
    this.syncingSourceIds.add(sourceId)
    try {
      void Promise.resolve(this.onSyncUnderlyingRead({ kind, sourceId })).catch(error => this.reportError(error))
    } catch (error) {
      this.reportError(error)
    } finally {
      this.syncingSourceIds.delete(sourceId)
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const timer of this.escalations.values()) clearTimeout(timer)
    this.escalations.clear()
    this.store.close()
  }
}
