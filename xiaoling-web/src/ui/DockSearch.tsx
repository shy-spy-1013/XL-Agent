import { displayText } from '../store/personal-skills-store.ts'
import { safeLabel } from './calendar-api.ts'
import { useEffect, useRef, useState } from 'react'
import type { AssistantSearchHitV3 as SearchHit } from '@personal/event-bus/board-contract'
import { rpc } from '../protocol/rpc.ts'
import { shellIcon } from './icons.ts'
import { ErrorBox } from './AssistantScheduleView.tsx'

export const tabs = { todo: '待办', ledger: '记账', watches: '日程提醒', clippings: '剪藏档案', files: '文件' }
export type DockTab = keyof typeof tabs
const labels = { chat: '聊天', clippings: '剪藏', memory: '记忆', skills: '流程卡', todo: '待办', ledger: '账本', calendar: '日程', watches: '追踪', files: '文件' }
type Area = keyof typeof labels
export type Destination = { area: Area; hit: SearchHit; query: string }
const areaOf = (hit: SearchHit): Area => hit.kind === 'daily' ? (hit.locator.tab === 'ledger' ? 'ledger' : 'todo') : hit.kind

export async function request<T>(method: string, input?: object, signal?: AbortSignal) {
  const result = await rpc<T>('bus/assistant' + method, input ? { input } : {}, { signal })
  if (!result.ok) throw new Error(result.error?.code ?? String(result.status))
  return result.value
}

function Highlight({ text, query }: { text: string; query: string }) {
  const pattern = new RegExp('(' + query.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + ')', 'gi')
  return <>{text.split(pattern).map((part, i) => i % 2 ? <mark className="xl-hit" key={i}>{part}</mark> : part)}</>
}

export function DockSearch({ close, open }: { close: () => void; open: (to: Destination) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [value, setValue] = useState('')
  const [scope, setScope] = useState<Area | 'all'>('all')
  const [hits, setHits] = useState<SearchHit[]>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const query = value.trim()
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.querySelector('input')?.focus()
    return () => el.close()
  }, [])
  useEffect(() => {
    setHits(undefined)
    setError('')
    if (!query) return
    const controller = new AbortController()
    const daily = scope === 'todo' || scope === 'ledger'
    const scopes = scope === 'all' ? undefined : [daily ? 'daily' : scope]
    const timer = window.setTimeout(async () => {
      try {
        const data = await request<{ hits: SearchHit[] }>('Search', { query, scopes, limit: 50, includeCalendar: true, includeSkills: true }, controller.signal)
        if (!controller.signal.aborted) setHits(data.hits.filter(hit => scope === 'all' || areaOf(hit) === scope))
      } catch (e) {
        if (!controller.signal.aborted) setError(String(e))
      }
    }, 180)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [query, scope, retry])

  return <dialog ref={dialog} aria-label="全局搜索" data-testid="assistant-search" onCancel={close}
    onClick={e => { if (e.target === e.currentTarget) close() }}
    className="a-card a-text mx-auto mt-[10dvh] w-[min(92vw,620px)] rounded-3xl p-0 backdrop:bg-black/35">
    <div className="flex max-h-[78dvh] flex-col p-4">
      <div className="flex items-center gap-2">
        {shellIcon('search', 'size-5 a-text-2')}
        <input aria-label="搜索内容" placeholder="搜索聊天、剪藏、记忆…" maxLength={128} value={value}
          onChange={e => setValue(e.target.value)} onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && hits?.[0]) open({ area: areaOf(hits[0]), hit: hits[0], query })
          }} className="h-10 min-w-0 flex-1 bg-transparent px-1" />
        <button className="a-hover rounded-xl p-3" onClick={close} aria-label="关闭搜索">{shellIcon('close', 'size-4')}</button>
      </div>
      <div className="a-border my-2 flex flex-wrap gap-1 border-b pb-3">
        {Object.entries({ all: '全部', ...labels }).map(([id,label]) =>
          <button key={id} aria-pressed={scope === id} onClick={() => setScope(id as typeof scope)}
            className={'min-h-9 rounded-full px-3 text-xs ' + (scope === id ? 'a-primary' : 'a-text-2 a-hover')}>{label}</button>)}
      </div>
      <div className="min-h-0 overflow-y-auto text-sm" aria-live="polite">
        {error ? <ErrorBox error={{ message: '搜索暂时不可用，请再试一次。', detail: error }} onRetry={() => setRetry(n => n + 1)} />
          : !query || !hits?.length ? <p className="a-text-2 py-8 text-center">{!query ? '输入关键词，查看原文' : !hits ? '正在搜索…' : '没有找到匹配内容，换个词试试。'}</p>
          : hits.map(hit => <button key={areaOf(hit) + hit.id} data-testid={'hit-' + areaOf(hit)}
            onClick={() => open({ area: areaOf(hit), hit, query })}
            className="a-hover flex w-full items-start gap-3 rounded-xl p-3 text-left">
            <span className="a-surface-2 a-text-2 shrink-0 rounded-lg px-2 py-1 text-xs">{hit.kind === 'chat' && hit.locator.legacy === 1 ? '往期聊天' : labels[areaOf(hit)]}</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]"><strong className="font-medium"><Highlight text={hit.kind === 'calendar' ? safeLabel(hit.title) : hit.kind === 'skills' ? displayText(hit.title) : hit.title} query={query} /></strong>
              <span className="a-text-2 mt-1 line-clamp-2"><Highlight text={hit.kind === 'calendar' ? safeLabel(hit.snippet) : hit.kind === 'skills' ? displayText(hit.snippet) : hit.snippet} query={query} /></span></span>
          </button>)}
      </div>
    </div>
  </dialog>
}

// 等异步列表真正挂载后滚动。切换目标、超时或卸载都会断开观察。
export function useRowLocation(target: Destination | null, dock: DockTab | null) {
  const [miss, setMiss] = useState(false)
  useEffect(() => {
    setMiss(false)
    if (!target || target.area === 'chat' || target.area === 'skills') return
    const root = document.querySelector(target.area === 'memory' ? '[data-testid="assistant-memory-view"]' : '[data-testid="assistant-dock"]')
    if (!root) return
    let row: HTMLElement | null = null
    let timer: number
    const locate = () => {
      row = root.querySelector<HTMLElement>('[data-locate-id="' + CSS.escape(target.hit.id) + '"]')
      if (!row) return
      observer.disconnect()
      clearTimeout(timer)
      row.dataset.located = 'true'
      row.scrollIntoView({ block: 'center', inline: 'nearest' })
      timer = window.setTimeout(() => { if (row) delete row.dataset.located }, 5000)
    }
    const observer = new MutationObserver(locate)
    observer.observe(root, { subtree: true, childList: true })
    timer = window.setTimeout(() => { observer.disconnect(); setMiss(true) }, 8000)
    locate()
    return () => { observer.disconnect(); clearTimeout(timer); if (row) delete row.dataset.located }
  }, [target, dock])
  return miss
}
