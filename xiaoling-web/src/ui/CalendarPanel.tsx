import { useEffect, useRef, useState, type FormEvent } from 'react'
import { formatBeijingDateTime, parseBeijingDateTime } from '@personal/assistant-schedule/contract'
import type { ApprovalTicketView } from '@personal/assistant-connectors/contract'
import { useAssistantConnectorsStore } from '../store/assistant-connectors-store.ts'
import { useAssistantScheduleStore } from '../store/assistant-schedule-store.ts'
import { ErrorBox } from './AssistantScheduleView.tsx'
import { ApprovalCard } from './ApprovalCard.tsx'
import { connectionCall, field, primary, safeLabel, secondary, wrap, type CalendarData, type CalendarEvent, type CalendarSource } from './calendar-api.ts'

type Edit = { event?: CalendarEvent; cancel?: boolean }
const stamp = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0,16)
const writable = (s: CalendarSource) => s.enabled && s.writable && s.status === 'connected'

function EventDialog({ edit, sources, sessionId, close, done }: {
  edit: Edit; sources: CalendarSource[]; sessionId: string; close: () => void
  done: (result: { ticket?: ApprovalTicketView; event?: CalendarEvent }) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { event, cancel } = edit
  const [dirty, setDirty] = useState(false)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const requestClose = () => {
    if (busy) return
    if (dirty) setConfirmDiscard(true)
    else close()
  }
  const [source, setSource] = useState(event?.sourceId ?? 'local')
  const start = event?.startAt ?? Math.ceil((Date.now() + 3600000) / 1800000) * 1800000
  const [end, setEnd] = useState(stamp(event?.endAt ?? start + 3600000))
  const heading = cancel ? '取消日程' : event ? '编辑日程' : '新建日程'
  const offset = event?.reminderOffsetMin ?? ''
  const fired = event?.linkedScheduleId && event.reminderOffsetMin !== null &&
    event.startAt - event.reminderOffsetMin * 60000 <= Date.now()
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (busy) return
    const data = new FormData(e.currentTarget)
    const title = String(data.get('title') ?? '').trim()
    // 输入框只显示到分钟，未动过的时间保留原始秒和毫秒。
    const startValue = data.get('start')
    const startAt = event && startValue === stamp(event.startAt) ? event.startAt : parseBeijingDateTime(startValue)
    const endAt = event && end === stamp(event.endAt) ? event.endAt : parseBeijingDateTime(end)
    const reminderOffsetMin = data.get('offset') ? Number(data.get('offset')) : null
    const offsetChanged = !event || reminderOffsetMin !== event.reminderOffsetMin
    if (!cancel) {
      if (!title) return setError('请填写日程标题。')
      if (!startAt || !endAt || endAt <= startAt || endAt <= Date.now()) return setError('请核对起止时间，结束时间需在开始时间和当前时间之后。')
      if ((!event || startAt !== event.startAt || offsetChanged) && reminderOffsetMin !== null &&
        startAt - reminderOffsetMin * 60000 <= Date.now()) return setError('提醒时间已过，请调整提前量或开始时间。')
    }
    const patch = { title, startAt, endAt, ...(offsetChanged && { reminderOffsetMin }), location: String(data.get('location') ?? '').trim() }
    const input = event ? { sessionId, id: event.id, ...(!cancel && { patch }) } : { sessionId, sourceId: source, ...patch }
    setBusy(true)
    try {
      const result = await connectionCall<{ ticket?: ApprovalTicketView }>('Calendar' + (cancel ? 'Cancel' : event ? 'Update' : 'Create'), { input })
      done(result)
    } catch {
      setError('未确认操作结果。请刷新核对日程，外部日历可先同步后重试。')
    } finally { setBusy(false) }
  }
  return <dialog ref={ref} aria-label={heading} onCancel={e => { e.preventDefault(); requestClose() }}
    className="a-card a-text m-auto max-h-[92dvh] w-[min(92vw,420px)] rounded-3xl p-5 text-sm backdrop:bg-black/40">
    <form onSubmit={submit} onChangeCapture={() => {
      if (error) setError('')
      if (!cancel) setDirty(true)
      setConfirmDiscard(false)
    }}>
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <header className="flex items-center justify-between"><h2 className="text-base font-semibold">{heading}</h2><span className="a-text-2 text-xs">北京时间</span></header>
        {cancel && event ? <p className={wrap}>确定取消「{safeLabel(event.title)}」吗？{event.linkedScheduleId && '关联提醒也会取消。'}</p> : <>
          <label>日程标题<input className={field} name="title" required defaultValue={event?.title} /></label>
          <label>所属日历<select className={field} disabled={!!event} value={source} onChange={e => setSource(e.target.value)}>
            {sources.filter(writable).map(s => <option key={s.id} value={s.id}>{safeLabel(s.name)}</option>)}
          </select></label>
          <label>开始时间<input className={field} type="datetime-local" name="start" required defaultValue={stamp(start)}
            onChange={e => {
              const at = parseBeijingDateTime(e.target.value)
              if (at) setEnd(stamp(at + (event ? event.endAt - event.startAt : 3600000)))
            }} /></label>
          <label>结束时间<input className={field} type="datetime-local" required value={end} onChange={e => setEnd(e.target.value)} /></label>
          <label>地点（可选）<input className={field} name="location" defaultValue={event?.location} /></label>
          <label>提醒时间<select className={field} name="offset" defaultValue={offset}>
            <option value="">不提醒</option>
            {offset !== '' && ![15,30,60].includes(offset) && <option value={offset}>提前 {offset} 分钟</option>}
            <option value="15">提前 15 分钟</option><option value="30">提前 30 分钟</option><option value="60">提前 1 小时</option>
          </select></label>
          {fired && <p className="a-text-2 text-xs">提醒已触发，修改标题或地点不受影响</p>}
        </>}
        {source !== 'local' && <p className="a-warn rounded-xl p-3 text-xs">提交后需要你在确认卡上批准，才会更改外部日历。</p>}
        {error && <ErrorBox error={{ message: error, detail: heading + '未完成' }} />}
        {confirmDiscard ? <div role="alert" data-testid="calendar-discard-confirm" className="a-warn rounded-xl p-3">
          <p>日程还没保存，确定放弃修改吗？</p>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <button type="button" className={secondary} onClick={() => setConfirmDiscard(false)}>继续编辑</button>
            <button type="button" className={secondary} onClick={close}>放弃关闭</button>
          </div>
        </div> : <div className="flex justify-end gap-2">
          <button type="button" className={secondary} onClick={requestClose}>返回</button>
          <button className={primary}>{busy ? '正在提交…' : source !== 'local' ? '提交确认' : cancel ? '确认取消' : '保存日程'}</button>
        </div>}
      </fieldset>
    </form>
  </dialog>
}

export function CalendarPanel({ sessionId, target, onLinked }: {
  sessionId: string | null; target?: string; onLinked: (ids: Set<string>) => void
}) {
  const [entries, setEntries] = useState<CalendarEvent[]>()
  const [sources, setSources] = useState<CalendarSource[]>([])
  const [edit, setEdit] = useState<Edit>()
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(true)
  const [notice, setNotice] = useState('')
  const [saved, setSaved] = useState<string>()
  const [limit, setLimit] = useState(5)
  const [revision, setRevision] = useState(0)
  const [submitted, setSubmitted] = useState<string>()
  const approvals = useAssistantConnectorsStore(s => s.approvalsById)
  const cards = Object.values(approvals).filter(t => t.sessionId === sessionId && t.kind === 'external_write'
    && !t.externalWrite && (t.status === 'pending' || t.id === submitted || t.executionState === 'unknown') && t.title.endsWith('外部日程'))
  const pending = cards.map(t => [t.id,t.status,t.executionState].join('/')).join(',')
  const external = sources.filter(s => s.kind !== 'local' && s.enabled)
  const retry = () => setRevision(n => n + 1)
  useEffect(() => {
    let live = true
    setBusy(true)
    if (submitted) void useAssistantScheduleStore.getState().load()
    setError(false)
    Promise.all([
      connectionCall<CalendarData>('CalendarBootstrap'),
      connectionCall<CalendarEvent[]>('CalendarList', { input: target ? {} : { from: Date.now() } }),
    ]).then(([data, items]) => {
      if (!live) return
      setEntries(items)
      setSources(data.sources)
      onLinked(new Set(items.flatMap(e => e.linkedScheduleId ? [e.linkedScheduleId] : [])))
    }).catch(() => { if (live) setError(true) }).finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [target, revision, pending, onLinked, submitted])
  async function sync() {
    setBusy(true)
    setNotice('')
    try {
      const results = await Promise.all(external.map(s => connectionCall<CalendarSource>('CalendarSync', { id: s.id })))
      if (results.every(s => s.status === 'connected')) setNotice('日历已同步。')
      retry()
    } catch { setBusy(false); setError(true) }
  }
  const upcoming = entries?.filter(e => e.endAt > Date.now()) ?? []
  const visible = new Set(upcoming.slice(0,limit))
  const shown = entries?.filter(e => e.id === target || e.id === saved || visible.has(e))
  return <section className={'a-card space-y-3 rounded-2xl p-4 ' + wrap} data-testid="calendar-panel">
    <header className="flex flex-wrap items-center gap-2">
      <h2 className="mr-auto font-semibold">近期日程</h2>
      <button className={secondary} disabled={busy} onClick={external.length ? sync : retry}>{external.length ? '同步' : '刷新'}</button>
      <button className={primary} disabled={!sessionId || busy || !sources.some(writable)} onClick={() => setEdit({})}>新建日程</button>
    </header>
    {busy ? <p role="status" className="a-text-2 text-sm">{entries ? '正在同步日历…' : '正在读取日程…'}</p> :
      error ? <ErrorBox error={{ message: '暂时无法读取最新日程。', detail: '日历服务未响应' }} onRetry={retry} /> :
      <>
        {notice && <p role="status" className="a-ok-banner rounded-xl p-2 text-xs">{notice}</p>}
        <p className="a-text-2 text-xs leading-relaxed">{external.length ? '北京时间 · 外部日历写入需确认' : '未连接外部日历，仍可使用本地日程和提醒。时间均为北京时间。'}</p>
        {external.some(s => s.status === 'error') && <p className="a-warn rounded-xl p-2 text-xs">有日历待重连，请在设置的「账户连接」核对授权。仍显示上次同步的日程。</p>}
        {!shown?.length && <p className="a-surface-2 a-text-2 rounded-xl py-5 text-center text-sm">近期没有日程</p>}
      </>}
    {cards.map(ticket => <div key={ticket.id}>
      <ApprovalCard ticket={ticket} />
      {ticket.status !== 'pending' && !['unknown','executing'].includes(ticket.executionState) &&
        <button className={secondary} onClick={() => setSubmitted(undefined)}>收起结果</button>}
    </div>)}
    {shown?.map(e => {
      const source = sources.find(s => s.id === e.sourceId)
      const label = source?.kind === 'local' ? '本地' : source?.kind === 'ics' ? '.ics · ' + source.name :
        [source && ({ icloud: 'iCloud', qq: 'QQ', netease: '网易', feishu: '飞书', dingtalk: '钉钉', custom_caldav: 'CalDAV', local: '', ics: '' })[source.presetId], source?.name]
          .filter((v,i,a) => v && a.indexOf(v) === i).join(' · ')
      return <article key={e.id} data-locate-id={e.id} className="a-surface-2 space-y-1.5 rounded-xl p-3 text-xs">
        <div className="flex flex-wrap items-center gap-2"><span className="a-surface a-text-2 max-w-full rounded-lg px-2 py-1">{safeLabel(label)}</span>
          <span>{formatBeijingDateTime(e.startAt, Date.now())}{e.allDay ? ' · 全天' : ' – ' + (stamp(e.startAt).slice(0,10) === stamp(e.endAt).slice(0,10) ? stamp(e.endAt).slice(-5) : formatBeijingDateTime(e.endAt, Date.now()))}</span></div>
        <h3 className="text-sm font-semibold">{safeLabel(e.title)}</h3>
        {e.location && <p className="a-text-2">{safeLabel(e.location)}</p>}
        {e.linkedScheduleId && e.reminderOffsetMin !== null && <p className="a-text-2">{formatBeijingDateTime(e.startAt - e.reminderOffsetMin * 60000, Date.now())} 提醒 · 提前 {e.reminderOffsetMin} 分钟</p>}
        {source && writable(source) && sessionId ? <div className="flex gap-2 pt-1">
          <button className={secondary} disabled={busy} onClick={() => setEdit({ event: e })}>编辑</button>
          <button className={secondary} disabled={busy} onClick={() => setEdit({ event: e, cancel: true })}>取消日程</button>
        </div> : <p className="a-text-2">只读</p>}
      </article>
    })}
    {upcoming.length > limit && <button className={secondary} onClick={() => setLimit(n => n + 10)}>显示更多日程</button>}
    {edit && sessionId && <EventDialog edit={edit} sources={sources} sessionId={sessionId} close={() => setEdit(undefined)}
      done={({ticket,event}) => {
        setSaved(event?.id)
        setNotice(ticket ? '' : edit.cancel ? '日程已取消。' : '日程已保存。')
        setEdit(undefined)
        if (ticket) {
          setSubmitted(ticket.id)
          useAssistantConnectorsStore.setState(s => ({ approvalsById: { ...s.approvalsById, [ticket.id]: ticket } }))
        } else {
          retry()
          void useAssistantScheduleStore.getState().load()
        }
      }} />}
  </section>
}
