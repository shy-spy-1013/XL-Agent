import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_DND_END,
  DEFAULT_DND_START,
  isNotificationChannel,
  type NotificationChannel,
  type NotificationDeviceView,
  type NotificationEventKind,
  type NotificationEventView,
  type NotificationSettingsPatch,
  type NotificationSettingsView,
  type PushSubscriptionInput,
} from './contract.ts'

interface RawDeviceRow {
  device_id: string
  channel: string
  label: string
  user_agent_short: string
  push_endpoint: string | null
  push_p256dh: string | null
  push_auth: string | null
  push_enabled: number
  created_at: number
  last_seen_at: number
}

interface RawEventRow {
  event_key: string
  kind: string
  source_id: string
  title: string
  body: string
  target_session_id: string | null
  origin_device_id: string | null
  origin_channel: string | null
  created_at: number
  read_at: number | null
  read_by_device_id: string | null
  dnd_suppressed: number
  push_sent_count: number
}

interface RawSettingsRow {
  id: number
  dnd_enabled: number
  dnd_start: string
  dnd_end: string
  allow_reminder_during_dnd: number
  updated_at: number
}

export interface StoredPushDevice extends NotificationDeviceView {
  readonly subscription: PushSubscriptionInput | null
}

function toDeviceView(row: RawDeviceRow): NotificationDeviceView {
  const hasSubscription = Boolean(row.push_endpoint && row.push_p256dh && row.push_auth)
  return {
    deviceId: row.device_id,
    channel: isNotificationChannel(row.channel) ? row.channel : 'web',
    label: row.label,
    userAgentShort: row.user_agent_short,
    pushEnabled: Number(row.push_enabled) === 1 && hasSubscription,
    hasSubscription,
    createdAt: Number(row.created_at),
    lastSeenAt: Number(row.last_seen_at),
  }
}

function toStoredPushDevice(row: RawDeviceRow): StoredPushDevice {
  const view = toDeviceView(row)
  const subscription = row.push_endpoint && row.push_p256dh && row.push_auth
    ? {
        endpoint: row.push_endpoint,
        keys: {
          p256dh: row.push_p256dh,
          auth: row.push_auth,
        },
      }
    : null
  return { ...view, subscription }
}

function toEventView(row: RawEventRow): NotificationEventView {
  const kind: NotificationEventKind = row.kind === 'bg_task'
    || row.kind === 'schedule_reminder'
    || row.kind === 'watch' || row.kind === 'schedule_ai'
    || row.kind === 'new_mail'
    || row.kind === 'channel_expired'
    || row.kind === 'approval'
    || row.kind === 'test'
    ? row.kind
    : 'bg_task'
  return {
    eventKey: row.event_key,
    kind,
    sourceId: row.source_id,
    title: row.title,
    body: row.body,
    targetSessionId: row.target_session_id,
    originDeviceId: row.origin_device_id,
    originChannel: isNotificationChannel(row.origin_channel) ? row.origin_channel : null,
    createdAt: Number(row.created_at),
    readAt: row.read_at === null ? null : Number(row.read_at),
    readByDeviceId: row.read_by_device_id,
    dndSuppressed: Number(row.dnd_suppressed) === 1,
    pushSentCount: Number(row.push_sent_count),
  }
}

function toSettingsView(row: RawSettingsRow): NotificationSettingsView {
  return {
    dndEnabled: Number(row.dnd_enabled) === 1,
    dndStart: row.dnd_start,
    dndEnd: row.dnd_end,
    allowReminderDuringDnd: Number(row.allow_reminder_during_dnd) === 1,
    updatedAt: Number(row.updated_at),
  }
}

export class AssistantNotificationsStore {
  private readonly db: DatabaseSync
  private readonly now: () => number

  constructor(options: { dbPath: string; now?: () => number }) {
    this.now = options.now ?? (() => Date.now())
    if (options.dbPath !== ':memory:') {
      const parent = dirname(options.dbPath)
      if (!existsSync(parent)) {
        mkdirSync(parent, { recursive: true, mode: 0o700 })
      }
    }
    this.db = new DatabaseSync(options.dbPath)
    if (options.dbPath !== ':memory:') {
      try {
        chmodSync(options.dbPath, 0o600)
      } catch {
        // 忽略特殊文件系统 chmod 错误
      }
      this.db.exec('PRAGMA journal_mode = WAL;')
    }
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.initSchema()
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notification_devices (
        device_id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        label TEXT NOT NULL,
        user_agent_short TEXT NOT NULL DEFAULT '',
        push_endpoint TEXT,
        push_p256dh TEXT,
        push_auth TEXT,
        push_enabled INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notification_events (
        event_key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        source_id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        target_session_id TEXT,
        origin_device_id TEXT,
        origin_channel TEXT,
        created_at INTEGER NOT NULL,
        read_at INTEGER,
        read_by_device_id TEXT,
        dnd_suppressed INTEGER NOT NULL DEFAULT 0,
        push_sent_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_notification_events_unread
        ON notification_events (read_at, created_at DESC);

      CREATE INDEX IF NOT EXISTS idx_notification_events_source
        ON notification_events (source_id);

      CREATE TABLE IF NOT EXISTS notification_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        dnd_enabled INTEGER NOT NULL DEFAULT 1,
        dnd_start TEXT NOT NULL DEFAULT '${DEFAULT_DND_START}',
        dnd_end TEXT NOT NULL DEFAULT '${DEFAULT_DND_END}',
        allow_reminder_during_dnd INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );
    `)
    this.db.prepare(`
      INSERT OR IGNORE INTO notification_settings (
        id, dnd_enabled, dnd_start, dnd_end, allow_reminder_during_dnd, updated_at
      ) VALUES (1, 1, ?, ?, 1, ?)
    `).run(DEFAULT_DND_START, DEFAULT_DND_END, this.now())
  }

  upsertDevice(input: {
    deviceId: string
    channel: NotificationChannel
    label: string
    userAgentShort?: string
  }, now = this.now()): NotificationDeviceView {
    const existing = this.db.prepare('SELECT * FROM notification_devices WHERE device_id = ?').get(input.deviceId) as unknown as RawDeviceRow | undefined
    const ua = (input.userAgentShort ?? '').trim().slice(0, 120)
    if (existing === undefined) {
      this.db.prepare(`
        INSERT INTO notification_devices (
          device_id, channel, label, user_agent_short, push_enabled, created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, 0, ?, ?)
      `).run(input.deviceId, input.channel, input.label, ua, now, now)
    } else {
      this.db.prepare(`
        UPDATE notification_devices
        SET channel = ?,
            label = ?,
            user_agent_short = ?,
            last_seen_at = ?
        WHERE device_id = ?
      `).run(input.channel, input.label, ua.length > 0 ? ua : existing.user_agent_short, now, input.deviceId)
    }
    return this.getDevice(input.deviceId)!
  }

  setPushSubscription(input: {
    deviceId: string
    channel?: NotificationChannel
    label?: string
    userAgentShort?: string
    subscription: PushSubscriptionInput
  }, now = this.now()): NotificationDeviceView {
    const existing = this.db.prepare('SELECT * FROM notification_devices WHERE device_id = ?').get(input.deviceId) as unknown as RawDeviceRow | undefined
    const channel: NotificationChannel = input.channel ?? (existing !== undefined && isNotificationChannel(existing.channel) ? existing.channel : 'web')
    const label = (input.label?.trim().length ?? 0) > 0 ? input.label!.trim().slice(0, 80) : (existing?.label ?? '晓灵设备')
    const ua = (input.userAgentShort ?? existing?.user_agent_short ?? '').trim().slice(0, 120)
    if (existing === undefined) {
      this.db.prepare(`
        INSERT INTO notification_devices (
          device_id, channel, label, user_agent_short,
          push_endpoint, push_p256dh, push_auth, push_enabled,
          created_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(
        input.deviceId,
        channel,
        label,
        ua,
        input.subscription.endpoint,
        input.subscription.keys.p256dh,
        input.subscription.keys.auth,
        now,
        now,
      )
    } else {
      this.db.prepare(`
        UPDATE notification_devices
        SET channel = ?,
            label = ?,
            user_agent_short = ?,
            push_endpoint = ?,
            push_p256dh = ?,
            push_auth = ?,
            push_enabled = 1,
            last_seen_at = ?
        WHERE device_id = ?
      `).run(
        channel,
        label,
        ua,
        input.subscription.endpoint,
        input.subscription.keys.p256dh,
        input.subscription.keys.auth,
        now,
        input.deviceId,
      )
    }
    return this.getDevice(input.deviceId)!
  }

  clearPushSubscription(deviceId: string, now = this.now(), expected?: PushSubscriptionInput): NotificationDeviceView | undefined {
    // 手动取消按设备处理。失效回执只允许清除发出请求时使用的那份订阅。
    this.db.prepare(`
      UPDATE notification_devices
      SET push_endpoint = NULL,
          push_p256dh = NULL,
          push_auth = NULL,
          push_enabled = 0,
          last_seen_at = ?
      WHERE device_id = ? AND (? = 0 OR (push_endpoint = ? AND push_p256dh = ? AND push_auth = ?))
    `).run(now, deviceId, expected ? 1 : 0, expected?.endpoint ?? null, expected?.keys.p256dh ?? null, expected?.keys.auth ?? null)
    return this.getDevice(deviceId)
  }

  removeDevice(deviceId: string): boolean {
    const res = this.db.prepare('DELETE FROM notification_devices WHERE device_id = ?').run(deviceId)
    return Number(res.changes) > 0
  }

  getDevice(deviceId: string): NotificationDeviceView | undefined {
    const row = this.db.prepare('SELECT * FROM notification_devices WHERE device_id = ?').get(deviceId) as unknown as RawDeviceRow | undefined
    return row === undefined ? undefined : toDeviceView(row)
  }

  getStoredPushDevice(deviceId: string): StoredPushDevice | undefined {
    const row = this.db.prepare('SELECT * FROM notification_devices WHERE device_id = ?').get(deviceId) as unknown as RawDeviceRow | undefined
    return row === undefined ? undefined : toStoredPushDevice(row)
  }

  listDevices(): NotificationDeviceView[] {
    const rows = this.db.prepare('SELECT * FROM notification_devices ORDER BY last_seen_at DESC, created_at DESC').all() as unknown as RawDeviceRow[]
    return rows.map(toDeviceView)
  }

  listPushEnabledDevices(): StoredPushDevice[] {
    const rows = this.db.prepare(`
      SELECT * FROM notification_devices
      WHERE push_enabled = 1
        AND push_endpoint IS NOT NULL
        AND push_p256dh IS NOT NULL
        AND push_auth IS NOT NULL
      ORDER BY last_seen_at DESC
    `).all() as unknown as RawDeviceRow[]
    return rows.map(toStoredPushDevice)
  }

  getSettings(): NotificationSettingsView {
    const row = this.db.prepare('SELECT * FROM notification_settings WHERE id = 1').get() as unknown as RawSettingsRow | undefined
    if (row === undefined) {
      return {
        dndEnabled: true,
        dndStart: DEFAULT_DND_START,
        dndEnd: DEFAULT_DND_END,
        allowReminderDuringDnd: true,
        updatedAt: this.now(),
      }
    }
    return toSettingsView(row)
  }

  updateSettings(patch: NotificationSettingsPatch, now = this.now()): NotificationSettingsView {
    const current = this.getSettings()
    const next: NotificationSettingsView = {
      dndEnabled: patch.dndEnabled ?? current.dndEnabled,
      dndStart: patch.dndStart ?? current.dndStart,
      dndEnd: patch.dndEnd ?? current.dndEnd,
      allowReminderDuringDnd: patch.allowReminderDuringDnd ?? current.allowReminderDuringDnd,
      updatedAt: now,
    }
    this.db.prepare(`
      UPDATE notification_settings
      SET dnd_enabled = ?,
          dnd_start = ?,
          dnd_end = ?,
          allow_reminder_during_dnd = ?,
          updated_at = ?
      WHERE id = 1
    `).run(
      next.dndEnabled ? 1 : 0,
      next.dndStart,
      next.dndEnd,
      next.allowReminderDuringDnd ? 1 : 0,
      next.updatedAt,
    )
    return next
  }

  insertEventIfAbsent(input: {
    eventKey: string
    kind: NotificationEventKind
    sourceId: string
    title: string
    body: string
    targetSessionId: string | null
    originDeviceId: string | null
    originChannel: NotificationChannel | null
    dndSuppressed: boolean
    createdAt?: number
  }): { created: boolean; event: NotificationEventView } {
    const createdAt = input.createdAt ?? this.now()
    const res = this.db.prepare(`
      INSERT OR IGNORE INTO notification_events (
        event_key, kind, source_id, title, body,
        target_session_id, origin_device_id, origin_channel,
        created_at, dnd_suppressed, push_sent_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
    `).run(
      input.eventKey,
      input.kind,
      input.sourceId,
      input.title,
      input.body,
      input.targetSessionId,
      input.originDeviceId,
      input.originChannel,
      createdAt,
      input.dndSuppressed ? 1 : 0,
    )
    const row = this.db.prepare('SELECT * FROM notification_events WHERE event_key = ?').get(input.eventKey) as unknown as RawEventRow
    return { created: Number(res.changes) > 0, event: toEventView(row) }
  }

  updateEventPushStats(eventKey: string, pushSentCount: number, dndSuppressed: boolean): NotificationEventView | undefined {
    this.db.prepare(`
      UPDATE notification_events
      SET push_sent_count = ?, dnd_suppressed = ?
      WHERE event_key = ?
    `).run(Math.max(0, Math.trunc(pushSentCount)), dndSuppressed ? 1 : 0, eventKey)
    const row = this.db.prepare('SELECT * FROM notification_events WHERE event_key = ?').get(eventKey) as unknown as RawEventRow | undefined
    return row === undefined ? undefined : toEventView(row)
  }

  getEvent(eventKey: string): NotificationEventView | undefined {
    const row = this.db.prepare('SELECT * FROM notification_events WHERE event_key = ?').get(eventKey) as unknown as RawEventRow | undefined
    return row === undefined ? undefined : toEventView(row)
  }

  markReadByKey(eventKey: string, deviceId: string | null, now = this.now()): NotificationEventView | undefined {
    const existing = this.getEvent(eventKey)
    if (existing === undefined) return undefined
    if (existing.readAt !== null) return undefined
    this.db.prepare(`
      UPDATE notification_events
      SET read_at = ?, read_by_device_id = ?
      WHERE event_key = ? AND read_at IS NULL
    `).run(now, deviceId, eventKey)
    return this.getEvent(eventKey)
  }

  markReadBySourceId(sourceId: string, deviceId: string | null, now = this.now()): NotificationEventView[] {
    const rows = this.db.prepare(`
      SELECT * FROM notification_events
      WHERE source_id = ? AND read_at IS NULL
    `).all(sourceId) as unknown as RawEventRow[]
    if (rows.length === 0) return []
    this.db.prepare(`
      UPDATE notification_events
      SET read_at = ?, read_by_device_id = ?
      WHERE source_id = ? AND read_at IS NULL
    `).run(now, deviceId, sourceId)
    return rows.map((row) => this.getEvent(row.event_key)!).filter(Boolean)
  }

  listUnread(limit = 50): NotificationEventView[] {
    const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)))
    const rows = this.db.prepare(`
      SELECT * FROM notification_events
      WHERE read_at IS NULL
      ORDER BY created_at DESC
      LIMIT ?
    `).all(safeLimit) as unknown as RawEventRow[]
    return rows.map(toEventView)
  }

  close(): void {
    this.db.close()
  }
}
