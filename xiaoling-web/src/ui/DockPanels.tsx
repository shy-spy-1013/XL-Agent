import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssistantClipping as ClippingRecord, AssistantWatch as Watch } from '@personal/event-bus/board-contract'
import { formatBeijingDateTime } from '@personal/assistant-schedule/contract'
import { useAssistantDailyStore } from '../store/assistant-daily-store.ts'
import { useChatStore } from '../store/chat-store.ts'
import { ErrorBox } from './AssistantScheduleView.tsx'
import { request } from './DockSearch.tsx'

const secondary = 'a-surface-2 a-hover min-h-10 rounded-xl px-3 text-xs font-medium'
const card = 'a-card space-y-3 rounded-2xl p-4 text-sm [overflow-wrap:anywhere]'
const states = { active: '静默追踪中', resolved: '已命中并自动停止', impossible: '已无法达成', paused: '已暂停', cancelled: '已取消', expired: '已到期' }
type Action = 'pause' | 'resume' | 'cancel' | 'delete' | 'check'
type Check = { checkedAt: number; summary: string; outcome: 'unchanged' | 'hit' | 'impossible' | 'error' }
const outcomes = { unchanged: '无变化', hit: '已命中', impossible: '无法达成', error: '检查失败' }

export function useDockFeed(visible: boolean) {
  const [items, setItems] = useState<Watch[]>()
  const [error, setError] = useState('')
  const revision = useRef(0)
  const count = useAssistantDailyStore(s => s.todos.filter(t => t.status === 'open').length)
  const signal = useChatStore(s => s.chat.notificationSignal)
  const last = useChatStore(s => [...s.chat.toolActivities].reverse().find(a =>
    ['manage_todo', 'manage_watches'].includes(a.name) && a.status === 'SUCCEEDED')?.callId)
  const turn = useChatStore(s => s.chat.turnDone?.seq)
  const refresh = useCallback(async () => {
    const seq = ++revision.current
    try {
      const data = await request<{items: Watch[]}>('WatchList')
      if (revision.current === seq) { setItems(data.items); setError('') }
    } catch (e) { if (revision.current === seq) setError(String(e)) }
  }, [])
  useEffect(() => {
    function sync() {
      if (document.hidden) return
      void useAssistantDailyStore.getState().loadBadge()
      void refresh()
    }
    sync()
    const timer = window.setInterval(sync, 30000)
    document.addEventListener('visibilitychange', sync)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', sync) }
  }, [refresh, signal, last, turn, visible])
  const active = items?.filter(item => item.status === 'active').length ?? 0
  return { items, error, refresh, count, active, badge: count + active }
}

function History({ watch }: { watch: Watch }) {
  const [open, setOpen] = useState(false)
  const [checks, setChecks] = useState<Check[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    const ctl = new AbortController()
    setError('')
    setChecks(undefined)
    void request<{checks: Check[]}>('WatchList', { id: watch.id }, ctl.signal)
      .then(data => { if (!ctl.signal.aborted) setChecks(data.checks) })
      .catch(e => { if (!ctl.signal.aborted) setError(String(e)) })
    return () => ctl.abort()
  }, [open, watch.id, watch.lastCheckedAt])
  return <details className="a-text-2 text-xs" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer py-1">检查历史 · {watch.checkCount} 次</summary>
    {error ? <ErrorBox error={{ message: '历史读取失败，请重新展开。', detail: error }} />
      : !checks ? '读取中…' : !checks.length ? '还没有检查记录' : checks.map((c,i) =>
        <p key={i} className="a-border border-t py-2 leading-relaxed">{formatBeijingDateTime(c.checkedAt, Date.now())} · {outcomes[c.outcome]}<br/>{c.summary}</p>)}
  </details>
}

function WatchCard({ watch: w, refresh }: { watch: Watch; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const active = w.status === 'active'
  const ongoing = active || w.status === 'paused'
  const minutes = Math.max(0, Math.ceil((w.expiresAt - Date.now()) / 60000))
  async function act(action: Action) {
    if (action === 'cancel' && !confirm('取消这项追踪？取消后不能恢复。')) return
    if (action === 'delete' && !confirm('删除这项追踪和全部检查记录？')) return
    setBusy(true)
    setNotice('')
    setError('')
    try {
      if (action === 'check') {
        const minute = (Math.floor(Date.now() / 60000) + 480) % 1440
        const next = await request<Watch>('WatchCheckNow', { id: w.id })
        if (next?.status === 'active' && next.lastCheckedAt === w.lastCheckedAt) {
          setNotice(minute >= 1380 || minute < 450 ? '当前处于夜间免打扰时段，将在 07:30 后自动检查' : '检查尚未更新，请稍后查看。')
        }
      } else await request('WatchUpdate', { id: w.id, action })
      await refresh()
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  return <article className={card} data-locate-id={w.id} data-testid="watch-row">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{w.target}</h3>
      <span className={'rounded-full px-2 py-1 text-xs ' + (active ? 'a-warn' : w.status === 'resolved' ? 'a-ok-banner' : 'a-surface-2')}>{states[w.status]}</span>
    </div>
    <p className="a-text-2 text-xs">{w.interval === 'daily' ? '每天一次' : '每 ' + parseInt(w.interval) + ' 小时一次'}
      {ongoing && ' · 剩余 ' + (minutes >= 60 ? Math.floor(minutes / 60) + ' 小时 ' : '') + minutes % 60 + ' 分钟'}</p>
    <p>{w.lastSummary || '等待首次检查'}</p>
    {w.consecutiveFailures > 0 && <p className="a-warn rounded-xl p-2 text-xs">最近的检查未成功，摘要可能已过时。</p>}
    <History watch={w} />
    {notice && active && <p role="status" className="a-warn rounded-xl p-2 text-xs">{notice}</p>}
    {error && <ErrorBox error={{ message: '操作没有完成，请刷新后重试。', detail: error }} onRetry={refresh} />}
    <fieldset disabled={busy} className="flex flex-wrap gap-2 disabled:opacity-60">
      {active && <button className={secondary} onClick={() => void act('check')}>立即查一次</button>}
      {ongoing ? <>
        <button className={secondary} onClick={() => void act(active ? 'pause' : 'resume')}>{active ? '暂停' : '恢复'}</button>
        <button className={secondary} onClick={() => void act('cancel')}>取消追踪</button>
      </> : <button className={secondary} onClick={() => void act('delete')}>删除记录</button>}
      {busy && <span role="status" className="a-text-2 self-center text-xs">处理中…</span>}
    </fieldset>
  </article>
}

export function Watches({ feed }: { feed: ReturnType<typeof useDockFeed> }) {
  return <section className="space-y-3" data-testid="watch-panel">
    <h2 className="font-semibold">事件自动追踪</h2>
    <p className="a-text-2 text-xs">有变化才提醒，夜间 23:00 至次日 07:30 暂停检查。</p>
    {feed.error ? <ErrorBox error={{ message: '没有读到最新追踪。', detail: feed.error }} onRetry={feed.refresh} />
      : !feed.items ? <p role="status">读取中…</p> : !feed.items.length ? <p className={card}>还没有追踪。试着说「帮我盯着车票开售时间，每两小时查一次」。</p> : null}
    {feed.items?.map(w => <WatchCard key={w.id} watch={w} refresh={feed.refresh} />)}
  </section>
}

export function Clippings({ initialQuery, ask }: { initialQuery?: string; ask: (text: string) => void }) {
  const [query, setQuery] = useState(initialQuery)
  const [items, setItems] = useState<ClippingRecord[]>()
  const [category, setCategory] = useState('')
  const [tag, setTag] = useState('')
  const hasFilter = Boolean(query?.trim() || category || tag)
  const [tags, setTags] = useState<string[]>([])
  const [retry, setRetry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    setItems(undefined)
    setError('')
    void request<{items: ClippingRecord[]}>('ClippingsList', { query, category: category || undefined, tag: tag || undefined, limit: 50 }, ctl.signal)
      .then(({ items }) => {
        if (ctl.signal.aborted) return
        setItems(items)
        if (!tag) setTags([...new Set(items.flatMap(c => c.tags ?? []))])
      }).catch(e => { if (!ctl.signal.aborted) setError(String(e)) })
    return () => ctl.abort()
  }, [category, tag, retry, query])
  async function remove(c: ClippingRecord) {
    if (!confirm('从剪藏档案删除「' + c.title + '」及配图？此操作无法撤销。')) return
    setBusy(true)
    try {
      await request('ClippingsDelete', { id: c.id })
      setRetry(n => n + 1)
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  return <section data-testid="clipping-panel" className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
    {query && <button className={secondary + ' max-w-full truncate'} onClick={() => setQuery('')}>搜索「{query}」 ×</button>}
    <div className="grid grid-cols-2 gap-2">
      <select className={secondary} aria-label="剪藏分类" value={category} onChange={e => { setCategory(e.target.value); setTag('') }}>
        <option value="">全部分类</option>
        {['文章','教程','攻略','工具','行业','发票','名片','合同','票据','其他'].map(v => <option key={v}>{v}</option>)}
      </select>
      <select className={secondary} aria-label="剪藏标签" value={tag} onChange={e => setTag(e.target.value)}>
        <option value="">全部标签</option>
        {tags.map(v => <option key={v}>{v}</option>)}
      </select>
    </div>
    {error ? <ErrorBox error={{ message: '操作未完成，请重新读取剪藏。', detail: error }} onRetry={() => setRetry(n => n + 1)} />
      : !items ? <p role="status">读取中…</p> : items.length ? null : hasFilter
        ? <div className={card}>
          <p>暂无匹配的剪藏，试试更换筛选条件。</p>
          <button className={secondary + ' mt-2'} onClick={() => { setQuery(''); setCategory(''); setTag('') }}>重置筛选</button>
        </div>
        : <p className={card} data-testid="clipping-empty">还没有剪藏。在对话里发来文章链接或照片，再告诉晓灵「帮我保存到坚果云」。</p>}
    {items?.map(c => <article key={c.id} className={card} data-locate-id={c.id} data-testid="clipping-row">
      <p className="a-text-2 text-xs">{c.category} · {c.beijingDate}　{c.tags?.map(t => '#' + t).join(' ')}</p>
      <h2 className="font-semibold">{c.title}</h2>
      {c.kind === 'photo_archive' && <img className="max-h-60 w-full rounded-xl object-contain" loading="lazy"
        src={'/api/assistant/clipping-image?id=' + encodeURIComponent(c.id)} alt={c.title + '配图'} />}
      <p className="a-text-2 whitespace-pre-wrap leading-relaxed">{c.summary}</p>
      {!!c.keyPoints?.length && <ul className="list-disc space-y-1 pl-5">{c.keyPoints.map((p,i) => <li key={i}>{p}</li>)}</ul>}
      {c.sourceUrl && /^https?:\/\//i.test(c.sourceUrl) && <a className="block underline" href={c.sourceUrl} target="_blank" rel="noreferrer">查看原文 ↗</a>}
      <div className="flex flex-wrap justify-between gap-2">
        <button className={secondary} onClick={() => ask('关于剪藏《' + c.title + '》，请根据这份档案回答我的问题：\n' + c.summary + '\n我的问题是：')}>发回对话追问</button>
        <button className="a-hover a-text-2 rounded-xl px-3 text-xs" disabled={busy} onClick={() => void remove(c)}>删除</button>
      </div>
    </article>)}
  </section>
}
