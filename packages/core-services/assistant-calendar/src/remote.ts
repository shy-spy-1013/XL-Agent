import ICAL from 'ical.js'
import { createAccount, fetchCalendarObjects, createCalendarObject, updateCalendarObject, deleteCalendarObject } from 'tsdav'
import { externalUrl, guardedFetch } from '@personal/assistant-connectors'
import type { CalendarSource, EventInput } from './contract.ts'

const day = 86_400_000
const maxBytes = 5 * 1024 * 1024
type Time = InstanceType<typeof ICAL.Time>
export type Imported = EventInput & {
  remoteUid: string; remoteHref: string; etag: string; rawIcs: string; status: 'confirmed' | 'cancelled'
}

async function bounded(response: Response) {
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new Error('日历下载失败或超过 5MB。')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('日历为空。')
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) { await reader.cancel(); throw new Error('日历超过 5MB。') }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

// 未内嵌 VTIMEZONE 时，按事件的 IANA 时区解释浮动时间。
function instant(t: Time, tz: string) {
  if (!t.isDate && t.zone.tzid !== 'floating') return t.toUnixTime() * 1000
  const wall = Date.UTC(t.year, t.month - 1, t.day, t.hour, t.minute, t.second)
  if (tz === 'Asia/Shanghai') return wall - 8 * 3600000
  const format = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'medium' })
  let epoch = wall
  for (let i = 0; i < 2; i++) epoch += wall - Date.parse(format.format(epoch).replace(' ', 'T') + 'Z')
  return epoch
}

function parse(raw: string, href: string, etag: string, now: number): Imported[] {
  if (!/^BEGIN:VCALENDAR\s/im.test(raw) || !/END:VCALENDAR\s*$/i.test(raw)) throw new Error()
  const root = new ICAL.Component(ICAL.parse(raw))
  const rows: Imported[] = []
  const events = root.getAllSubcomponents('vevent')
  if (root.name !== 'vcalendar' || events.length > 5000) throw new Error()
  const exceptions = new Map<string, typeof events>()
  for (const c of events) {
    if (!c.hasProperty('recurrence-id')) continue
    const uid = String(c.getFirstPropertyValue('uid'))
    if (!exceptions.has(uid)) exceptions.set(uid, [])
    exceptions.get(uid)!.push(c)
  }
  let steps = 0
  for (const component of events) {
    if (component.hasProperty('recurrence-id')) continue
    const event = new ICAL.Event(component, { exceptions: exceptions.get(String(component.getFirstPropertyValue('uid'))) ?? [] })
    if (!event.uid || !event.startDate) throw new Error()
    const recurring = event.isRecurring()
    const iterator = recurring ? event.iterator() : null
    while (true) {
      if (++steps > 20000) throw new Error('超出日历展开上限。')
      const occurrence = iterator ? iterator.next() : event.startDate
      if (!occurrence) break
      const { item, startDate, endDate } = event.getOccurrenceDetails(occurrence)
      const tz = String(item.component.getFirstProperty('dtstart')?.getParameter('tzid') ??
        (startDate.zone.tzid === 'UTC' ? 'UTC' : 'Asia/Shanghai'))
      const startAt = instant(startDate, tz)
      const endAt = instant(endDate, tz)
      if (!Number.isFinite(startAt) || !Number.isFinite(endAt)) throw new Error()
      if (recurring && startAt > now + 366 * day) break
      if (recurring && endAt < now - 31 * day) continue
      rows.push({
        remoteUid: event.uid + (recurring ? '#' + occurrence.toString() : ''), remoteHref: href, etag,
        rawIcs: href && !recurring && events.length === 1 ? raw : '',
        title: item.summary || '未命名日程', location: item.location ?? '', description: item.description ?? '',
        allDay: startDate.isDate, timezone: tz, startAt, endAt: Math.max(startAt + 1, endAt),
        status: item.component.getFirstPropertyValue('status') === 'CANCELLED' ? 'cancelled' : 'confirmed',
      })
      if (rows.length > 5000) throw new Error()
      if (!iterator) break
    }
  }
  return rows
}

function transport(s: CalendarSource, secret: string, allowPrivate: boolean) {
  const base = externalUrl(s.url, allowPrivate)
  const signal = AbortSignal.timeout(15000)
  const request: typeof fetch = async (input, init) => {
    const url = externalUrl(String(input), allowPrivate)
    const shard = base.origin === 'https://caldav.icloud.com' && /^p\d+-caldav\.icloud\.com$/u.test(url.host)
    const response = await guardedFetch(shard ? url : base, allowPrivate, signal)(input, init)
    if (init?.method === 'REPORT' || init?.method === 'PROPFIND') {
      const xml = await bounded(response)
      if (/<!DOCTYPE|<!ENTITY/iu.test(xml) || !/multistatus/i.test(xml)) throw new Error()
      return new Response(xml, { status: response.status, headers: response.headers })
    }
    return response
  }
  const headers = { Authorization: 'Basic ' + Buffer.from(s.username + ':' + secret).toString('base64') }
  return { headers, fetch: request }
}

export async function download(s: CalendarSource, secret: string, allowPrivate: boolean, now: number) {
  if (s.kind === 'ics') {
    const url = externalUrl(secret || s.url, allowPrivate)
    const response = await guardedFetch(url, allowPrivate, AbortSignal.timeout(15000))(url)
    return { events: parse(await bounded(response), '', '', now), calendarPath: '', ctag: '', syncToken: '' }
  }
  if (!secret) throw new Error()
  const options = transport(s, secret, allowPrivate)
  const url = new URL(s.url)
  let calendarPath = s.calendarPath
  let ctag = '', syncToken = ''
  if (!calendarPath && url.pathname === '/') {
    const account = await createAccount({ ...options, account: { accountType: 'caldav', serverUrl: s.url, rootUrl: s.url }, loadCollections: true })
    const first = account.calendars?.find(c => !c.components?.length || c.components.includes('VEVENT'))
    if (!first) throw new Error()
    calendarPath = first.url
    ctag = first.ctag ?? ''
    syncToken = first.syncToken ?? ''
  }
  calendarPath = new URL(calendarPath || s.url, s.url).href
  const objects = await fetchCalendarObjects({ ...options, calendar: { url: calendarPath }, useMultiGet: false, urlFilter: () => true })
  const events = objects.flatMap(o => {
    const href = externalUrl(o.url, allowPrivate)
    const collection = new URL(calendarPath)
    if (href.origin !== collection.origin || !href.pathname.startsWith(collection.pathname.replace(/\/?$/, '/')) ||
      typeof o.data !== 'string') throw new Error()
    return parse(o.data, o.url, o.etag ?? '', now)
  })
  return { events, calendarPath, ctag, syncToken }
}

export async function writeRemote(s: CalendarSource, secret: string, allowPrivate: boolean, event: Imported) {
  if (!secret || !s.calendarPath) throw new Error()
  const options = transport(s, secret, allowPrivate)
  const creating = !event.remoteHref
  if (!creating && (!event.etag || !event.rawIcs)) throw new Error('无法安全修改外部日程。')
  const calendarObject = { url: event.remoteHref, etag: event.etag }
  if (event.status === 'cancelled') {
    const res = await deleteCalendarObject({ ...options, calendarObject })
    if (!res.ok) throw new Error()
    return event
  }
  const root = creating ? new ICAL.Component('vcalendar') : new ICAL.Component(ICAL.parse(event.rawIcs))
  const item = creating ? new ICAL.Event() : new ICAL.Event(root.getFirstSubcomponent('vevent')!)
  if (creating) {
    root.addPropertyWithValue('version', '2.0')
    root.addPropertyWithValue('prodid', '-//Xiaoling//Calendar//CN')
    root.addSubcomponent(item.component)
    item.uid = event.remoteUid
  }
  const time = (ms: number) => {
    const t = ICAL.Time.fromJSDate(new Date(ms + (event.allDay ? 28800000 : 0)), true)
    t.isDate = !!event.allDay
    return t
  }
  item.component.removeAllProperties('duration')
  item.component.updatePropertyWithValue('dtstamp', ICAL.Time.now().convertToZone(ICAL.Timezone.utcTimezone))
  item.summary = event.title
  item.location = event.location ?? ''
  item.description = event.description ?? ''
  item.startDate = time(event.startAt)
  item.endDate = time(event.endAt!)
  const data = root.toString()
  const filename = event.remoteUid + '.ics'
  const response = creating
    ? await createCalendarObject({ ...options, calendar: { url: s.calendarPath }, iCalString: data, filename })
    : await updateCalendarObject({ ...options, calendarObject: { ...calendarObject, data } })
  if (!response.ok) throw new Error()
  return { ...event, rawIcs: data, etag: response.headers.get('etag') ?? '',
    remoteHref: event.remoteHref || new URL(filename, s.calendarPath.replace(/\/?$/, '/')).href }
}
