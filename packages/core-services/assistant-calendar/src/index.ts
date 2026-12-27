import { randomUUID } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, closeSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ConnectorSecretVault, externalUrl, type AssistantConnectorsService, type ApprovalTicketView } from '@personal/assistant-connectors'
import type { AssistantScheduleService } from '@personal/assistant-schedule'
import { calendarPresets, type CalendarEvent, type CalendarSource, type EventFilter, type EventMutation, type SourceInput } from './contract.ts'
import { download, writeRemote, type Imported } from './remote.ts'
export * from './contract.ts'

type Options = {
  dbPath: string
  vault: ConnectorSecretVault
  schedule: Pick<AssistantScheduleService, 'create' | 'update' | 'remove' | 'list' | 'now'>
  approvals: Pick<AssistantConnectorsService, 'proposeRemote'>
  allowPrivateBaseUrl?: boolean
}
type Row = CalendarEvent & Imported
type Plan = { event: Row; sourceVersion: number; previousVersion: number | null }
type Result = { event: CalendarEvent; ticket?: never } | { ticket: ApprovalTicketView; event?: never }

const selectEvents = `SELECT e.id,e.version,source_id sourceId,remote_uid remoteUid,remote_href remoteHref,etag,title,description,location,
  start_at startAt,end_at endAt,all_day allDay,timezone,e.status,reminder_offset_min reminderOffsetMin,
  linked_schedule_id linkedScheduleId,raw_ics rawIcs,e.updated_at updatedAt FROM calendar_events e`

function view(row: Row): CalendarEvent {
  const { remoteUid, remoteHref, rawIcs, etag, ...event } = row
  return { ...event, allDay: !!event.allDay }
}

function open(path: string) {
  if (path !== ':memory:') {
    const dir = dirname(path)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!lstatSync(dir).isDirectory()) throw new Error('日历目录异常。')
    chmodSync(dir, 0o700)
    for (const suffix of ['', '-wal', '-shm']) {
      const stat = lstatSync(path + suffix, { throwIfNoEntry: false })
      if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error('日历文件异常。')
      if (stat) chmodSync(path + suffix, 0o600)
      else if (!suffix) closeSync(openSync(path, 'wx', 0o600))
    }
  }
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS calendar_sources (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('local','caldav','ics')), preset_id TEXT NOT NULL,
      name TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', username TEXT NOT NULL DEFAULT '', secret_ref TEXT,
      calendar_path TEXT NOT NULL DEFAULT '', sync_token TEXT, ctag TEXT, enabled INTEGER NOT NULL,
      writable INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('connected','error','disabled')),
      last_sync_at INTEGER, last_error_friendly TEXT, updated_at INTEGER NOT NULL
    ) STRICT;
    INSERT OR IGNORE INTO calendar_sources(id,kind,preset_id,name,enabled,writable,status,updated_at)
      VALUES ('local','local','local','本地日程',1,1,'connected',0);
    CREATE TABLE IF NOT EXISTS calendar_events (
      id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES calendar_sources(id) ON DELETE CASCADE,
      remote_uid TEXT NOT NULL, remote_href TEXT NOT NULL, etag TEXT NOT NULL, title TEXT NOT NULL,
      description TEXT NOT NULL, location TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
      all_day INTEGER NOT NULL, timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      status TEXT NOT NULL CHECK(status IN ('confirmed','cancelled')), reminder_offset_min INTEGER,
      linked_schedule_id TEXT, raw_ics TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(source_id, remote_uid)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS calendar_by_date ON calendar_events(start_at,end_at);`)
  db.exec('BEGIN IMMEDIATE')
  try {
    if (!db.prepare('PRAGMA table_info(calendar_events)').all().some(col => col.name === 'version')) {
      db.exec('ALTER TABLE calendar_events ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
    }
    db.exec('COMMIT')
  } catch (error) { db.close(); throw error }
  return db
}

export class AssistantCalendarService {
  private readonly options: Options
  private readonly db: DatabaseSync
  private readonly busy = new Map<string, Promise<unknown>>()
  private timer?: NodeJS.Timeout
  private closing = false
  constructor(options: Options) {
    this.options = options
    this.db = open(options.dbPath)
    this.refreshTimer()
  }

  private run<T>(id: string, work: () => Promise<T>): Promise<T> {
    if (this.closing || this.busy.has(id)) return Promise.reject(new Error('日历正在处理其他操作，请稍后重试。'))
    const job = Promise.resolve().then(work).finally(() => this.busy.delete(id))
    this.busy.set(id, job)
    return job
  }

  private refreshTimer() {
    clearInterval(this.timer)
    const subscribed = () => this.sources().filter(s => s.kind !== 'local' && s.enabled)
    if (this.closing || !subscribed().length) return
    this.timer = setInterval(() => {
      for (const s of subscribed()) void this.sync(s.id).catch(() => {})
    }, 30 * 60000).unref()
  }

  async close() {
    this.closing = true
    clearInterval(this.timer)
    await Promise.allSettled(this.busy.values())
    this.db.close()
  }

  sources(): CalendarSource[] {
    const rows = this.db.prepare(`SELECT id,kind,preset_id presetId,name,url,username,calendar_path calendarPath,
      enabled,writable,status,last_sync_at lastSyncAt,last_error_friendly lastErrorFriendly,updated_at updatedAt
      FROM calendar_sources ORDER BY rowid`).all() as unknown as CalendarSource[]
    return rows.map(s => ({ ...s, enabled: !!s.enabled, writable: !!s.writable }))
  }

  bootstrap() { return { sources: this.sources(), presets: calendarPresets } }

  private source(id: string) {
    const source = this.sources().find(s => s.id === id)
    if (!source) throw new Error('找不到日历来源。')
    return source
  }

  private draft(input: SourceInput) {
    const preset = calendarPresets.find(p => p.id === input.presetId)
    if (!preset || input.id === 'local') throw new Error('不能修改本地来源。')
    const old = input.id ? this.source(input.id) : undefined
    const id = old?.id ?? randomUUID()
    const ref = 'calendar:' + id
    const ics = preset.id === 'ics'
    const saved = old && this.options.vault.get(ref)
    const url = externalUrl(input.url || (ics ? saved : old?.url) || preset.url, this.options.allowPrivateBaseUrl)
    const username = input.username?.trim() ?? old?.username ?? ''
    const calendarPath = input.calendarPath?.trim() ?? old?.calendarPath ?? ''
    if (old && (old.presetId !== preset.id || old.username !== username || old.calendarPath !== calendarPath ||
      (ics ? saved && saved !== url.href : old.url !== url.href))) throw new Error('变更账号或地址请新建来源。')
    if (!ics && (url.search || (calendarPath && !old && new URL(calendarPath, url).origin !== url.origin))) throw new Error('请核对日历路径。')
    const secret = ics ? url.href : input.secret?.trim() || saved
    if (!secret || (!ics && !username) || this.options.vault.mode !== 'encrypted') throw new Error('请检查账号、授权和加密凭证箱。')
    const enabled = input.enabled ?? old?.enabled ?? true
    if (typeof enabled !== 'boolean' || (input.writable !== undefined && typeof input.writable !== 'boolean')) throw new Error('日历开关无效。')
    const source: CalendarSource = {
      id, kind: ics ? 'ics' : 'caldav', presetId: preset.id, name: input.name?.trim() || old?.name || preset.name,
      url: ics ? url.origin : url.href, username, calendarPath, enabled,
      writable: !ics && (input.writable ?? old?.writable ?? true), status: enabled ? 'error' : 'disabled',
      lastSyncAt: old?.lastSyncAt ?? null, lastErrorFriendly: null,
      updatedAt: Math.max(this.options.schedule.now(), (old?.updatedAt ?? 0) + 1),
    }
    return { source, ref, secret }
  }

  async testSource(input: SourceInput) {
    const { source, secret } = this.draft(input)
    try {
      const result = await download(source, secret, !!this.options.allowPrivateBaseUrl, this.options.schedule.now())
      return { ok: true, count: result.events.length }
    } catch { return { ok: false, message: '日历连接失败，请检查地址、权限及文件格式。' } }
  }

  async upsertSource(input: SourceInput) {
    const { source: s, ref, secret } = this.draft(input)
    return this.run(s.id, async () => {
      this.options.vault.set(ref, secret)
      this.db.prepare(`INSERT INTO calendar_sources(id,kind,preset_id,name,url,username,secret_ref,calendar_path,enabled,writable,status,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,enabled=excluded.enabled,
        writable=excluded.writable,status=excluded.status,last_error_friendly=NULL,updated_at=excluded.updated_at`)
        .run(s.id, s.kind, s.presetId, s.name, s.url, s.username, ref, s.calendarPath, +s.enabled, +s.writable, s.status, s.updatedAt)
      this.refreshTimer()
      if (s.enabled) return this.pull(s)
      await this.detach(s.id)
      return this.source(s.id)
    })
  }

  private async detach(id: string) {
    for (const row of this.rows(id)) if (row.linkedScheduleId) await this.save({ ...row, status: 'cancelled' })
  }

  async removeSource(id: string) {
    if (this.source(id).kind === 'local') throw new Error('不能删除本地来源。')
    return this.run(id, async () => {
      await this.detach(id)
      this.options.vault.delete('calendar:' + id)
      this.db.prepare('DELETE FROM calendar_sources WHERE id=?').run(id)
      this.refreshTimer()
      return { ok: true }
    })
  }

  sync(id: string) {
    return this.run(id, () => this.pull(this.source(id)))
  }

  private async pull(s: CalendarSource) {
    if (!s.enabled || s.kind === 'local') return s
    try {
      const secret = this.options.vault.get('calendar:' + s.id)
      if (!secret) throw new Error()
      const now = this.options.schedule.now()
      const snapshot = await download(s, secret, !!this.options.allowPrivateBaseUrl, now)
      const remaining = new Map(this.rows(s.id).map(e => [e.remoteUid, e]))
      if (new Set(snapshot.events.map(e => e.remoteUid)).size !== snapshot.events.length) throw new Error()
      for (const e of snapshot.events) {
        const prev = remaining.get(e.remoteUid)
        remaining.delete(e.remoteUid)
        if (prev && prev.startAt === e.startAt && prev.endAt === e.endAt && prev.title === e.title &&
          prev.status === e.status && prev.description === e.description && prev.location === e.location &&
          prev.etag === e.etag && prev.remoteHref === e.remoteHref && prev.rawIcs === e.rawIcs &&
          prev.timezone === e.timezone && !!prev.allDay === e.allDay) continue
        await this.save({ description: '', location: '', timezone: 'Asia/Shanghai', allDay: false, ...e,
          id: prev?.id ?? randomUUID(), sourceId: s.id, endAt: e.endAt!, reminderOffsetMin: prev?.reminderOffsetMin ?? null,
          linkedScheduleId: prev?.linkedScheduleId ?? null, updatedAt: Math.max(now, (prev?.updatedAt ?? 0) + 1) })
      }
      for (const row of remaining.values()) if (row.status !== 'cancelled') await this.save({ ...row, status: 'cancelled', updatedAt: now })
      this.db.prepare(`UPDATE calendar_sources SET calendar_path=?,ctag=?,sync_token=?,status='connected',
        last_sync_at=?,last_error_friendly=NULL WHERE id=?`).run(snapshot.calendarPath, snapshot.ctag, snapshot.syncToken, now, s.id)
    } catch {
      this.db.prepare("UPDATE calendar_sources SET status='error',last_error_friendly=? WHERE id=?")
        .run('日历同步失败，请检查地址、授权、文件格式和大小。已保留本地日程。', s.id)
    }
    return this.source(s.id)
  }

  private rows(id: string) {
    return this.db.prepare(selectEvents + ' WHERE source_id=?').all(id) as unknown as Row[]
  }

  list(filter: EventFilter = {}) {
    const query = filter.query?.trim().toLowerCase() ?? ''
    const rows = this.db.prepare(selectEvents + ` JOIN calendar_sources s ON s.id=e.source_id WHERE s.enabled=1
      AND end_at>? AND start_at<? AND (? OR e.status='confirmed') AND (?='' OR source_id=?)
      AND instr(lower(title||' '||description||' '||location),?)>0 ORDER BY start_at,e.id`)
      .all(filter.from ?? -8640000000000000, filter.to ?? 8640000000000000, +!!filter.includeCancelled,
        filter.sourceId ?? '', filter.sourceId ?? '', query) as unknown as Row[]
    return rows.map(view)
  }

  private row(id: string) {
    const row = this.db.prepare(selectEvents + ' WHERE e.id=?').get(id) as unknown as Row | undefined
    if (!row || row.status !== 'confirmed') throw new Error('找不到有效日程。')
    return row
  }

  undoCreateLocalEvent(id: string, expected: { version: number; snapshot: Record<string, unknown> }) {
    return this.run('local', async () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const row = this.db.prepare(selectEvents + ' WHERE e.id=?').get(id) as unknown as Row | undefined
        if (!row || row.status !== 'confirmed') {
          this.db.exec('COMMIT')
          return { status: 'missing' as const }
        }
        const current = view(row)
        const fields = { title: '标题', startAt: '开始时间', endAt: '结束时间', allDay: '全天',
          location: '地点', description: '说明', reminderOffsetMin: '提前提醒（分钟）' }
        const display = (key: string, value: unknown) => {
          if (value == null || value === '') return '无'
          if (typeof value === 'boolean') return value ? '是' : '否'
          if (key === 'startAt' || key === 'endAt') return new Date(Number(value)).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
          return String(value)
        }
        const diffs = Object.entries(fields).flatMap(([key, field]) => {
          const before = expected.snapshot[key]
          const after = current[key as keyof CalendarEvent]
          return before === after ? [] : [{ field, before: display(key, before), after: display(key, after) }]
        })
        if (current.sourceId !== 'local') diffs.push({ field: '来源', before: '本地', after: '外部日历' })
        if (current.version !== expected.version && !diffs.length) {
          diffs.push({ field: '版本', before: String(expected.version), after: String(current.version) })
        }
        if (diffs.length) {
          this.db.exec('COMMIT')
          return { status: 'conflict' as const, current, diffs }
        }
        // 先解除日程侧关联，避免删除提醒时的解绑回调二次修改。
        const schedule = this.options.schedule
        this.db.prepare(`UPDATE calendar_events SET status='cancelled', linked_schedule_id=NULL,
          version=version+1, updated_at=max(updated_at+1,?) WHERE id=?`).run(schedule.now(), id)
        const linked = current.linkedScheduleId
        if (linked && schedule.list().some(t => t.id === linked && t.kind === 'reminder' && t.rule.repeat === 'once')) {
          schedule.remove(linked)
        }
        this.db.exec('COMMIT')
        return { status: 'undone' as const }
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  unlinkSchedule(scheduleId: string): void {
    this.db.prepare(`UPDATE calendar_events SET version=version+1, reminder_offset_min=NULL, linked_schedule_id=NULL,
      updated_at=max(updated_at+1, ?) WHERE linked_schedule_id=?`).run(this.options.schedule.now(), scheduleId)
  }

  private async save(e: Row, sessionId?: string, explicitReminderOffsetChange = false) {
    const schedule = this.options.schedule
    const existing = e.linkedScheduleId ? schedule.list().find(t => t.id === e.linkedScheduleId && t.kind === 'reminder' && t.rule.repeat === 'once') : undefined
    // 兼容旧数据及跨库删除后未完成解绑的情况。表单原样传回提前量不算重设。
    if (e.linkedScheduleId !== null && !existing && !explicitReminderOffsetChange) e.reminderOffsetMin = null
    const at = e.startAt - (e.reminderOffsetMin ?? 0) * 60000
    let linked: string | null = null
    if (e.status === 'confirmed' && e.reminderOffsetMin !== null) {
      const content = { title: e.title, body: e.title }
      if (existing && (existing.rule.at === at || at <= schedule.now())) {
        // 已响的提醒不能重交旧规则，否则会重新校验时间或重启任务。
        linked = existing.id
        if (existing.title !== e.title || existing.body !== e.title) schedule.update(linked, content)
      } else if (at > schedule.now()) {
        const data = { ...content, rule: { repeat: 'once' as const, at } }
        linked = existing ? schedule.update(existing.id, data).id :
          (await schedule.create({ ...data, kind: 'reminder', sourceSessionId: sessionId })).id
      }
    } else if (existing) schedule.remove(existing.id)
    e.linkedScheduleId = linked
    const saved = this.db.prepare(`INSERT OR REPLACE INTO calendar_events
      (id,source_id,remote_uid,remote_href,etag,title,description,location,start_at,end_at,all_day,timezone,status,
      reminder_offset_min,linked_schedule_id,raw_ics,updated_at,version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,
        max(?,coalesce((SELECT updated_at+1 FROM calendar_events WHERE id=?),0)),
        coalesce((SELECT version+1 FROM calendar_events WHERE id=?),1)) RETURNING version,updated_at`)
      .get(e.id,e.sourceId,e.remoteUid,e.remoteHref,e.etag,e.title,e.description,e.location,e.startAt,e.endAt,+e.allDay,
        e.timezone,e.status,e.reminderOffsetMin,linked,e.rawIcs,e.updatedAt,e.id,e.id)!
    return view({ ...e, version: Number(saved.version), updatedAt: Number(saved.updated_at) })
  }

  async mutate(input: EventMutation, sessionId: string): Promise<Result> {
    if (!['create','update','cancel'].includes(input.action)) throw new Error('日程操作无效。')
    const prev = input.action === 'create' ? undefined : this.row(input.id)
    const patch = input.action === 'create' ? input.event : input.action === 'update' ? input.patch : {}
    const source = this.source(prev?.sourceId ?? patch.sourceId ?? 'local')
    if (!source.enabled || !source.writable || source.status !== 'connected' || (prev?.remoteHref && !prev.rawIcs)) throw new Error('该日历或重复日程不可写。')
    const startAt = patch.startAt ?? prev?.startAt
    const title = (patch.title ?? prev?.title)?.trim()
    if (!title || !startAt || !Number.isSafeInteger(startAt)) throw new Error('请填写标题和开始时间。')
    const allDay = patch.allDay ?? !!prev?.allDay
    const endAt = patch.endAt ?? startAt + (prev ? prev.endAt - prev.startAt : allDay ? 86400000 : 3600000)
    const offset = patch.reminderOffsetMin === undefined ? prev?.reminderOffsetMin ?? null : patch.reminderOffsetMin
    const explicitReminderOffsetChange = patch.reminderOffsetMin !== undefined && offset !== prev?.reminderOffsetMin
    const checkReminderTime = !prev || startAt !== prev.startAt || explicitReminderOffsetChange
    const now = this.options.schedule.now()
    if (!Number.isSafeInteger(endAt) || endAt <= startAt || Math.max(Math.abs(startAt), Math.abs(endAt)) > 8640000000000000 ||
      typeof allDay !== 'boolean' || (offset !== null && (!Number.isInteger(offset) || offset < 0 || offset > 525600 ||
        (checkReminderTime && startAt - offset * 60000 <= now)))) throw new Error('请核对日程时间及提醒提前量。')
    if (source.kind === 'caldav' && prev && !prev.etag) throw new Error('请先同步日程版本。')
    const event: Row = {
      id: prev?.id ?? randomUUID(), sourceId: source.id, title, startAt, endAt, allDay,
      location: patch.location?.trim() ?? prev?.location ?? '', description: patch.description?.trim() ?? prev?.description ?? '',
      timezone: patch.timezone?.trim() || prev?.timezone || 'Asia/Shanghai', status: input.action === 'cancel' ? 'cancelled' : 'confirmed',
      linkedScheduleId: prev?.linkedScheduleId ?? null, reminderOffsetMin: offset, updatedAt: Math.max(now, (prev?.updatedAt ?? 0) + 1),
      remoteUid: prev?.remoteUid ?? randomUUID(), remoteHref: prev?.remoteHref ?? '', rawIcs: prev?.rawIcs ?? '', etag: prev?.etag ?? '',
    }
    if (source.kind === 'local') return this.run(source.id, async () => ({ event: await this.save(event, sessionId, explicitReminderOffsetChange) }))
    const plan: Plan = { event, sourceVersion: source.updatedAt, previousVersion: prev?.updatedAt ?? null }
    const action = { create: '新建', update: '修改', cancel: '取消' }[input.action]
    const summary = [source.name, title, new Date(startAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
      new Date(endAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }), event.location, event.description].join('\n')
    return { ticket: await this.options.approvals.proposeRemote(sessionId, action + '外部日程', summary, { kind: 'calendar', data: plan }) }
  }

  // 仅由已核验摘要且成功认领的审批票调用，不对总线或模型导出。
  async executeApproved(data: unknown, sessionId: string) {
    const { event, sourceVersion, previousVersion } = data as Plan
    return this.run(event.sourceId, async () => {
      const s = this.source(event.sourceId)
      const previous = previousVersion === null ? undefined : this.row(event.id)
      if (s.kind !== 'caldav' || !s.enabled || !s.writable || s.status !== 'connected' || s.updatedAt !== sourceVersion ||
        (previous && previous.updatedAt !== previousVersion)) throw new Error('日程已变更。')
      const secret = this.options.vault.get('calendar:' + s.id)
      const result = await writeRemote(s, secret ?? '', !!this.options.allowPrivateBaseUrl, event)
      await this.save({ ...event, ...result }, sessionId, event.reminderOffsetMin !== previous?.reminderOffsetMin)
      return '已按确认内容更新日程。'
    })
  }
}
