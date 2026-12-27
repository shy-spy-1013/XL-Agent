import type { PersonalMemoryItemView } from '@personal/event-bus/board-contract'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  PERSONAL_MEMORY_CATEGORY_LABELS,
  PERSONAL_MEMORY_CATEGORY_OPTIONS,
  filteredPersonalMemories,
  usePersonalMemoryStore,
} from '../store/personal-memory-store.ts'
import { PersonalSkillsPanel } from './PersonalSkillsPanel.tsx'
import { displayText } from '../store/personal-skills-store.ts'
import { shellIcon } from './icons.ts'


function categoryChip(category: PersonalMemoryItemView['category']): string {
  switch (category) {
    case 'preference':
      return 'bg-amber-100 text-amber-900'
    case 'profile':
      return 'bg-sky-100 text-sky-900'
    case 'project':
      return 'bg-violet-100 text-violet-900'
    case 'lesson':
      return 'bg-rose-100 text-rose-900'
  }
}

function dayText(value: number | undefined): string {
  if (value === undefined || value <= 0) return '—'
  // 与记忆库一致按北京时间取日历日（浏览器不在东八区也不差一天）。
  const day = new Date(value + 8 * 3_600_000).toISOString().slice(0, 10)
  const thisYear = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 4)
  return `${day.slice(0, 4) === thisYear ? '' : `${day.slice(0, 4)}年`}${monthDayOf(day)}`
}

function monthDayOf(date: string): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`
}

function timeTagText(item: PersonalMemoryItemView): string | null {
  switch (item.timeState) {
    case 'current':
      return item.validUntil === undefined ? '近况' : `近况 · 到 ${monthDayOf(item.validUntil)}`
    case 'future':
      return item.validFrom === undefined ? '近况' : `${monthDayOf(item.validFrom)}起`
    case 'expired':
      return item.validUntil === undefined ? '已过期' : `已过期 · ${monthDayOf(item.validUntil)}结束`
    case 'uncertain':
      return '时间不确定'
    default:
      return null
  }
}

function validityText(validFrom: string, validUntil: string): string {
  if (validFrom === '' && validUntil === '') return '长期（不过期）'
  if (validFrom !== '' && validUntil !== '' && validFrom === validUntil) return `${monthDayOf(validFrom)}（当天）`
  if (validFrom !== '' && validUntil !== '') return `${monthDayOf(validFrom)} 至 ${monthDayOf(validUntil)}`
  return validUntil !== '' ? `到 ${monthDayOf(validUntil)}` : `${monthDayOf(validFrom)}起`
}

type PanelProps = {
  audience?: 'workbench' | 'assistant'
  locateId?: string
  initialTab?: 'memory' | 'skills'
  locateSkillId?: string
  location?: object | null
}
export function PersonalMemoryPanel(props: PanelProps = {}) {
  const initial = props.locateSkillId ? 'skills' : props.initialTab ?? 'memory'
  const [tab,setTab] = useState(initial)
  useEffect(() => { setTab(initial) },[initial,props.location,props.locateId,props.locateSkillId])
  if (props.audience !== 'assistant') return <Memories {...props} />
  return <>
    <div role="tablist" aria-label="个人资料" className="a-surface-2 mb-6 flex w-fit shrink-0 gap-1 rounded-2xl p-1">
      {(['memory','skills'] as const).map(id => <button key={id} role="tab" aria-selected={tab === id}
        className={'rounded-xl px-5 py-2 text-sm font-medium ' + (tab === id ? 'a-surface a-text shadow-sm' : 'a-text-2 a-hover')}
        onClick={() => setTab(id)}>{id === 'memory' ? '个人记忆' : '流程卡'}</button>)}
    </div>
    {tab === 'skills' ? <PersonalSkillsPanel locateSkillId={props.locateSkillId} location={props.location} /> : <Memories {...props} />}
  </>
}

function Memories(props: PanelProps) {
  const assistant = props.audience === 'assistant'
  const items = usePersonalMemoryStore((state) => state.items)
  const pinnedCount = usePersonalMemoryStore((state) => state.pinnedCount)
  const pinnedLimit = usePersonalMemoryStore((state) => state.pinnedLimit)
  const pinnedFullCount = usePersonalMemoryStore((state) => state.pinnedFullCount)
  const pinnedIndexCount = usePersonalMemoryStore((state) => state.pinnedIndexCount)
  const pinnedOmittedCount = usePersonalMemoryStore((state) => state.pinnedOmittedCount)
  const coreCharBudget = usePersonalMemoryStore((state) => state.coreCharBudget)
  const autoExtractEnabled = usePersonalMemoryStore((state) => state.autoExtractEnabled)
  const loading = usePersonalMemoryStore((state) => state.loading)
  const error = usePersonalMemoryStore((state) => state.error)
  const notice = usePersonalMemoryStore((state) => state.notice)
  const busy = usePersonalMemoryStore((state) => state.busy)
  const category = usePersonalMemoryStore((state) => state.category)
  const query = usePersonalMemoryStore((state) => state.query)
  const editor = usePersonalMemoryStore((state) => state.editor)
  const exportPreview = usePersonalMemoryStore((state) => state.exportPreview)
  const setCategory = usePersonalMemoryStore((state) => state.setCategory)
  const setQuery = usePersonalMemoryStore((state) => state.setQuery)
  const openEditor = usePersonalMemoryStore((state) => state.openEditor)
  const closeEditor = usePersonalMemoryStore((state) => state.closeEditor)
  const save = usePersonalMemoryStore((state) => state.save)
  const archive = usePersonalMemoryStore((state) => state.archive)
  const undoArchive = usePersonalMemoryStore((state) => state.undoArchive)
  const togglePinned = usePersonalMemoryStore((state) => state.togglePinned)
  const undoMerge = usePersonalMemoryStore((state) => state.undoMerge)
  const setAutoExtract = usePersonalMemoryStore((state) => state.setAutoExtract)
  const exportBackup = usePersonalMemoryStore((state) => state.exportBackup)
  const clearNotice = usePersonalMemoryStore((state) => state.clearNotice)
  const setExportPreview = usePersonalMemoryStore((state) => state.setExportPreview)

  const [purgeTarget, setPurgeTarget] = useState<PersonalMemoryItemView | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [showExpired, setShowExpired] = useState(false)

  useEffect(() => {
    if (props.locateId && items.some(i => i.id === props.locateId && i.timeState === 'expired')) setShowExpired(true)
  }, [items, props.locateId])
  const filtered = filteredPersonalMemories(items, { category, query })
  const pinnedItems = filtered.filter((item) => item.pinned)
  const normalItems = filtered.filter((item) => !item.pinned && item.timeState !== 'expired')
  const expiredItems = filtered.filter((item) => !item.pinned && item.timeState === 'expired')
  const pendingPins = items.filter((item) => item.status === 'active' && item.pinPending === true)
  const workspaceScopes = [...new Set(items.map((item) => item.scope).filter((scope) => scope.startsWith('workspace:')))]

  async function submitEditor(): Promise<boolean> {
    if (editor === null || saving) return false
    if (editor.content.trim().length === 0) {
      setFormError('先写一句要记住的话吧')
      return false
    }
    if (editor.validFrom !== '' && editor.validUntil !== '' && editor.validFrom > editor.validUntil) {
      setFormError('有效期的开始日期不能晚于结束日期')
      return false
    }
    setSaving(true)
    setFormError(null)
    const ok = await save({
      content: editor.content,
      category: editor.category,
      scope: editor.scope,
      pinned: editor.pinned,
      ...(editor.item === null ? {} : { replacesId: editor.item.id }),
      ...(editor.item === null && editor.validFrom === '' && editor.validUntil === ''
        ? {}
        : { validFrom: editor.validFrom === '' ? null : editor.validFrom, validUntil: editor.validUntil === '' ? null : editor.validUntil }),
    })
    setSaving(false)
    if (!ok) {
      /**
       * 保存失败（凭证拒收 / 断网 / 服务端报错）：把红框直接放进弹窗内部。
       * 外层 toast 在弹窗遮罩之下，用户看不到；清掉 saving、保留表单输入，用户可原地重试。
       */
      const notice = usePersonalMemoryStore.getState().notice
      setFormError(notice?.kind === 'error' ? notice.text : '保存没有成功，请稍后重试')
      return false
    }
    setFormError(null)
    return true
  }

  return (
    <div data-testid="personal-memory-panel" className={`flex min-h-0 min-w-0 flex-1 flex-col ${assistant ? 'gap-5 overflow-visible bg-transparent' : 'overflow-hidden bg-white'}`}>
      <div className={assistant ? 'min-w-0 space-y-4' : 'min-w-0 border-b border-zinc-200 px-3 py-3 sm:px-4'}>
        <div className={`flex min-w-0 flex-col gap-3 sm:flex-row ${assistant ? 'sm:items-end' : 'sm:items-start'}`}>
          <div className="min-w-0 flex-1">
            {assistant ? (
              <h1 className="text-2xl font-semibold tracking-tight a-text">个人记忆</h1>
            ) : (
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-zinc-400" aria-hidden="true">{shellIcon('memory', 'h-5 w-5')}</span>
                <h1 className="text-lg font-semibold tracking-tight text-zinc-900">个人记忆</h1>
              </div>
            )}
            <p className={`mt-1 min-w-0 [overflow-wrap:anywhere] leading-relaxed ${assistant ? 'text-sm a-text-2' : 'mt-0.5 text-[11px] text-zinc-500'}`}>
              {assistant
                ? '对话开始时会优先带上常驻记忆，其余在聊到相关话题时自然想起。'
                : '你让它记住的事会立即生效：对话开始时会优先带上常驻记忆，其他的聊到相关话题会自动想起。'}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
            <button
              type="button"
              data-testid="personal-memory-export"
              disabled={busy === 'export'}
              onClick={() => void exportBackup()}
              className={assistant
                ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-3.5 text-xs font-medium transition-colors disabled:opacity-40'
                : 'min-h-10 rounded-lg border border-zinc-200 px-3 text-xs font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 disabled:opacity-40'}
            >
              {busy === 'export' ? '导出中…' : '导出备份'}
            </button>
          </div>
        </div>

        <div className={assistant ? 'flex flex-col gap-3' : 'contents'}>
          <div className={assistant ? 'flex min-w-0 flex-col gap-2' : 'mt-2 flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center'}>
            <div className={assistant ? 'relative min-w-0 flex-1' : 'min-w-0 flex-1'}>
              {assistant ? (
                <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 a-text-3" aria-hidden="true">
                  {shellIcon('search', 'h-4 w-4')}
                </span>
              ) : null}
              <input
                data-testid="personal-memory-search"
                aria-label="搜索记住的事"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索记住的事（例如：周报、腾讯云）"
                className={assistant
                  ? 'a-border a-surface a-text h-11 w-full min-w-0 rounded-xl border pl-10 pr-4 text-sm placeholder:opacity-45 focus:border-[var(--a-border-strong)] focus:outline-none'
                  : 'w-full min-w-0 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs text-zinc-800 placeholder:text-zinc-400'}
              />
            </div>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {PERSONAL_MEMORY_CATEGORY_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    data-testid={option.testId}
                    aria-pressed={category === option.id}
                    data-active={category === option.id ? 'true' : 'false'}
                    onClick={() => setCategory(option.id)}
                    className={assistant
                      ? `inline-flex min-h-10 items-center rounded-full px-3.5 text-xs font-medium transition-colors ${category === option.id ? 'a-primary' : 'a-border a-text-2 a-hover border'}`
                      : `inline-flex min-h-10 items-center rounded-full px-3 text-[11px] font-medium transition-colors ${category === option.id ? 'bg-zinc-900 text-white' : 'border border-zinc-200 text-zinc-500 hover:border-zinc-300 hover:text-zinc-800'}`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              {assistant ? (
                <label className="inline-flex min-h-10 cursor-pointer select-none items-center gap-2 text-xs a-text-2">
                  <input
                    data-testid="personal-memory-auto-toggle"
                    type="checkbox"
                    checked={autoExtractEnabled}
                    disabled={loading}
                    onChange={(event) => void setAutoExtract(event.target.checked)}
                    className="h-3.5 w-3.5 accent-current"
                  />
                  <span>对话后自动整理</span>
                </label>
              ) : null}
            </div>
          </div>

          {assistant ? null : (
            <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2">
              <label className="flex min-w-0 items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] text-zinc-600">
                <input
                  data-testid="personal-memory-auto-toggle"
                  type="checkbox"
                  checked={autoExtractEnabled}
                  disabled={loading}
                  onChange={(event) => void setAutoExtract(event.target.checked)}
                  className="h-3.5 w-3.5 accent-emerald-600"
                />
                <span>对话后自动整理</span>
              </label>
              <span className="min-w-0 [overflow-wrap:anywhere] text-[10px] text-zinc-400">只保存在本机独立记忆库，不动你的笔记库</span>
            </div>
          )}
        </div>
      </div>

      {notice === null || purgeTarget !== null ? null : (
        <div
          data-testid="personal-memory-toast"
          data-kind={notice.kind}
          className={assistant
            ? `flex min-w-0 flex-wrap items-center gap-2 rounded-2xl px-3.5 py-2 text-xs ${notice.kind === 'ok' ? 'a-ok-banner' : 'a-err-banner'}`
            : `mx-3 mt-2 flex min-w-0 flex-wrap items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px] sm:mx-4 ${notice.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-300 bg-rose-50 text-rose-900'}`}
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{displayText(notice.text)}</span>
          {notice.undoId === undefined ? null : (
            <button
              type="button"
              data-testid="personal-memory-undo"
              onClick={() => void undoArchive()}
              className={assistant ? 'a-surface a-text a-border shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium' : 'shrink-0 rounded-md border border-emerald-300 px-2 py-0.5 text-[11px] font-medium hover:bg-emerald-100'}
            >
              撤销
            </button>
          )}
          <button type="button" onClick={() => clearNotice()} aria-label="关闭提示" className={assistant ? 'a-text-2 a-hover inline-flex shrink-0 items-center justify-center rounded-md p-1' : 'inline-flex shrink-0 items-center justify-center rounded-md p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800'}>
            {shellIcon('close', 'h-3.5 w-3.5')}
          </button>
        </div>
      )}

      {error === null ? null : (
        <p data-testid="personal-memory-error" className={assistant ? 'a-err-banner min-w-0 [overflow-wrap:anywhere] rounded-2xl px-3.5 py-2 text-xs' : 'mx-3 mt-2 min-w-0 [overflow-wrap:anywhere] rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5 text-[12px] text-rose-900 sm:mx-4'}>
          个人记忆读取失败，请稍后再试。
          <button type="button" disabled={loading} className="ml-2 font-medium underline underline-offset-2"
            onClick={() => void usePersonalMemoryStore.getState().load()}>重试</button>
        </p>
      )}

      <div className={assistant ? 'min-h-0 flex-1' : 'min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4'}>
        {loading && items.length === 0 ? (
          <div data-testid="personal-memory-loading" className="flex flex-col gap-2">
            {[0, 1, 2].map((index) => <div key={index} className={`h-14 animate-pulse rounded-2xl ${assistant ? 'a-surface-2' : 'bg-zinc-100'}`} />)}
            <span className={`text-center text-xs ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>正在读取你的记忆…</span>
          </div>
        ) : error !== null && items.length === 0 ? null : items.length === 0 ? (
          <div data-testid="personal-memory-empty" className={assistant ? 'a-card rounded-2xl border-dashed p-7 text-center' : 'rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/60 p-6 text-center'}>
            <span className={assistant ? 'a-surface-2 a-text-2 mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full' : 'mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-white text-zinc-400 shadow-sm'} aria-hidden="true">
              {shellIcon('memory', 'h-6 w-6')}
            </span>
            <p className={`mt-2 text-sm font-semibold ${assistant ? 'a-text' : 'text-zinc-800'}`}>还没有记住任何事</p>
            <p className={`mt-1 min-w-0 [overflow-wrap:anywhere] text-xs leading-relaxed ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>
              聊天时我会自动记住有用的事，这里可以查看和修改
            </p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-5">
            <section>
              <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
                <h2 className={`inline-flex items-center gap-1.5 text-sm font-semibold ${assistant ? 'a-text' : 'text-zinc-800'}`}>
                  <span className={assistant ? 'a-text-2' : 'text-amber-600'} aria-hidden="true">{shellIcon('pin', 'h-4 w-4')}</span>
                  常驻记忆
                </h2>
                <span data-testid="personal-memory-pinned-count" className={assistant ? 'a-surface-2 a-text-2 rounded-full px-2 py-0.5 text-[11px] font-medium' : 'rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-900'}>
                  {pinnedCount}/{pinnedLimit}
                </span>
                {pinnedIndexCount > 0 || pinnedOmittedCount > 0 ? (
                  <span
                    data-testid="personal-memory-carry-summary"
                    title={`受开场记忆字数预算（${coreCharBudget ?? 2400} 字）限制，超出部分先带标题索引或按需查原文，健康安全项优先。`}
                    className={`min-w-0 rounded-xl px-2 py-1 text-[11px] [overflow-wrap:anywhere] sm:ml-auto ${assistant ? 'a-surface-2 a-text-2' : 'bg-zinc-100 text-zinc-600'}`}
                  >
                    全文直带 {pinnedFullCount ?? 0} 条
                    {pinnedIndexCount > 0 && ` · 仅索引 ${pinnedIndexCount} 条`}
                    {pinnedOmittedCount > 0 && ` · 需按需查 ${pinnedOmittedCount} 条`}
                  </span>
                ) : (
                  <span className={`text-[11px] ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>对话开始时优先带上</span>
                )}
              </div>
              {pendingPins.length > 0 ? (
                <div data-testid="personal-memory-pin-full-banner" role="status" className={assistant ? 'a-warn mb-3 min-w-0 rounded-2xl px-4 py-3 text-[13px] leading-relaxed' : 'mb-3 min-w-0 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[12px] leading-relaxed text-amber-950'}>
                  <p className="min-w-0 [overflow-wrap:anywhere]">
                    <span className="font-semibold">常驻记忆满了</span>，有 {pendingPins.length} 条重要的事没能常驻：
                    {pendingPins.slice(0, 3).map((item) => `「${displayText(item.summary ?? item.content.slice(0, 18))}」`).join('、')}
                    {pendingPins.length > 3 ? ' 等' : ''}。现在只在聊到相关话题时才会想起。
                  </p>
                  <p className="mt-1 min-w-0 [overflow-wrap:anywhere]">可以取消几条不常用的常驻，空出位置后会自动补上。</p>
                  <button
                    type="button"
                    data-testid="personal-memory-pin-full-view"
                    onClick={() => revealMemory(pendingPins[0]!.id)}
                    className={assistant ? 'a-surface a-border a-text a-hover mt-2 min-h-9 rounded-xl border px-3 text-xs font-medium' : 'mt-2 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-950 hover:bg-amber-100'}
                  >
                    查看这条
                  </button>
                </div>
              ) : null}
              {pinnedItems.length === 0 ? (
                <p data-testid="personal-memory-pinned-empty" className={assistant ? 'a-card rounded-2xl px-4 py-3 text-xs a-text-2' : 'rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] text-zinc-500'}>
                  还没有常驻记忆。经常用到的习惯和背景会自动设为常驻，也可以手动设置。
                </p>
              ) : (
                <div data-testid="personal-memory-pinned-grid" className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {pinnedItems.map((item) => (
                    <MemoryCard key={item.id} item={item} busy={busy} assistant={assistant} onEdit={() => openEditor(item)} onDelete={() => void archive(item.id)} onPurge={setPurgeTarget} onTogglePin={() => void togglePinned(item)} onUndoMerge={() => void undoMerge(item.id)} />
                  ))}
                </div>
              )}
            </section>

            <section>
              <div className="mb-2 flex min-w-0 items-center gap-2">
                <h2 className={`inline-flex items-center gap-1.5 text-sm font-semibold ${assistant ? 'a-text' : 'text-zinc-800'}`}>
                  <span className={assistant ? 'a-text-2' : 'text-zinc-400'} aria-hidden="true">{shellIcon('knowledge', 'h-4 w-4')}</span>
                  长期记忆库
                </h2>
                <span className={`min-w-0 flex-1 [overflow-wrap:anywhere] text-[11px] ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>聊到相关话题会自动想起</span>
                {/* 这里的计数只算**长期记忆库**（非置顶）的条目，不是整页总数（视觉预审返修）。 */}
                <span data-testid="personal-memory-filter-count" className={`text-[11px] ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>{normalItems.length} 条</span>
              </div>
              {normalItems.length === 0 ? (
                <p data-testid="personal-memory-list-empty" className={assistant ? 'a-card rounded-2xl px-4 py-3 text-xs a-text-2' : 'rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-[11px] text-zinc-500'}>
                  {items.length === 0 ? '还没有保存任何记忆。' : '这个筛选下没有普通记忆。'}
                </p>
              ) : (
                <ul data-testid="personal-memory-list" className="flex min-w-0 flex-col gap-2">
                  {normalItems.map((item) => (
                    <li key={item.id}>
                      <MemoryCard item={item} busy={busy} assistant={assistant} onEdit={() => openEditor(item)} onDelete={() => void archive(item.id)} onPurge={setPurgeTarget} onTogglePin={() => void togglePinned(item)} onUndoMerge={() => void undoMerge(item.id)} compact />
                    </li>
                  ))}
                </ul>
              )}
              {expiredItems.length === 0 ? null : (
                <div className="mt-2">
                  <button
                    type="button"
                    data-testid="personal-memory-expired-toggle"
                    aria-expanded={showExpired}
                    onClick={() => setShowExpired((value) => !value)}
                    className={assistant
                      ? 'a-border a-text-2 a-hover w-full rounded-2xl border border-dashed px-4 py-2.5 text-left text-xs'
                      : 'w-full rounded-xl border border-dashed border-zinc-300 px-3 py-2 text-left text-[11px] text-zinc-500 hover:bg-zinc-50'}
                  >
                    已过期的近况（{expiredItems.length} 条）· 晓灵不再当作现在的事，仍可搜索 {showExpired ? '▾' : '▸'}
                  </button>
                  {showExpired ? (
                    <ul data-testid="personal-memory-expired-list" className="mt-2 flex min-w-0 flex-col gap-2">
                      {expiredItems.map((item) => (
                        <li key={item.id}>
                          <MemoryCard item={item} busy={busy} assistant={assistant} onEdit={() => openEditor(item)} onDelete={() => void archive(item.id)} onPurge={setPurgeTarget} onTogglePin={() => void togglePinned(item)} onUndoMerge={() => void undoMerge(item.id)} compact />
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              )}
            </section>
          </div>
        )}
        {loading && items.length === 0 ? null : (
          <div className={assistant ? 'mt-5 flex justify-center' : 'mt-4 flex justify-center pb-2'}>
            <button
              type="button"
              data-testid="personal-memory-add"
              disabled={loading}
              onClick={() => openEditor(null)}
              className={assistant
                ? 'a-text-3 inline-flex min-h-10 items-center rounded-xl px-3 text-xs underline-offset-4 transition-opacity hover:opacity-80 hover:underline disabled:opacity-40'
                : 'inline-flex min-h-10 items-center rounded-lg px-3 text-xs text-zinc-400 underline-offset-4 hover:text-zinc-600 hover:underline disabled:opacity-40'}
            >
              + 记一条
            </button>
          </div>
        )}
      </div>

      {purgeTarget !== null && (
        <PurgeDialog item={purgeTarget} assistant={assistant} onClose={() => setPurgeTarget(null)} />
      )}

      {editor === null ? null : (
        <div
          className={assistant
            ? 'fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-0 backdrop-blur-[2px] sm:items-center sm:p-4'
            : 'fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/40 p-0 sm:items-center sm:p-4'}
          role="dialog"
          aria-modal="true"
        >
          <div
            data-testid="personal-memory-editor"
            onChangeCapture={() => setFormError(null)}
            className={assistant
              ? 'a-card a-text flex max-h-[92vh] w-full min-w-0 flex-col overflow-y-auto rounded-t-2xl p-5 shadow-xl sm:max-w-lg sm:rounded-2xl'
              : 'flex max-h-[92vh] w-full min-w-0 flex-col overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl sm:max-w-lg sm:rounded-2xl'}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className={`text-base font-semibold ${assistant ? 'a-text' : 'text-zinc-900'}`}>{editor.item === null ? '记一条' : '编辑这条记忆'}</h2>
              <button type="button" data-testid="personal-memory-editor-cancel" onClick={() => { setFormError(null); closeEditor() }} aria-label="关闭" className={assistant ? 'a-text-2 a-hover inline-flex min-h-10 items-center justify-center rounded-lg px-2' : 'rounded-md px-2 py-0.5 text-sm text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700'}>
                {assistant ? shellIcon('close', 'h-4 w-4') : '✕'}
              </button>
            </div>
            <p className={`mt-1 min-w-0 [overflow-wrap:anywhere] ${assistant ? 'text-xs a-text-2' : 'text-[11px] text-zinc-500'}`}>用一句自然语言写清楚；保存后立即生效。</p>
            <textarea
              data-testid="personal-memory-editor-content"
              value={editor.content}
              maxLength={500}
              onChange={(event) => usePersonalMemoryStore.setState((state) => state.editor === null ? state : { editor: { ...state.editor, content: event.target.value } })}
              placeholder="例如：周报喜欢用表格，先给结论再给细节。"
              rows={4}
              className={assistant ? 'a-border a-surface-2 a-text mt-3 w-full min-w-0 resize-y rounded-xl border px-3 py-2.5 text-sm placeholder:opacity-50 focus:border-[var(--a-border-strong)] focus:outline-none' : 'mt-2 w-full min-w-0 resize-y rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-800 placeholder:text-zinc-400'}
            />
            <div className={`mt-1 flex justify-end text-[10px] ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>{editor.content.length}/500</div>
            <div className={`mt-2 grid min-w-0 grid-cols-1 gap-2 ${assistant && workspaceScopes.length === 0 ? '' : 'sm:grid-cols-2'}`}>
              <label className={`flex min-w-0 flex-col gap-1 text-xs ${assistant ? 'a-text-2' : 'text-zinc-600'}`}>
                分类
                <select
                  data-testid="personal-memory-editor-category"
                  value={editor.category}
                  onChange={(event) => usePersonalMemoryStore.setState((state) => state.editor === null ? state : { editor: { ...state.editor, category: event.target.value as typeof state.editor.category } })}
                  className={assistant ? 'a-border a-surface-2 a-text min-h-10 rounded-xl border px-2.5 py-1.5 text-xs focus:outline-none' : 'rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-xs text-zinc-800'}
                >
                  {PERSONAL_MEMORY_CATEGORY_OPTIONS.filter((option) => option.id !== 'all').map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </label>
              {assistant && workspaceScopes.length === 0 ? null : (
                <label className={`flex min-w-0 flex-col gap-1 text-xs ${assistant ? 'a-text-2' : 'text-zinc-600'}`}>
                  作用范围
                  <select
                    data-testid="personal-memory-editor-scope"
                    value={editor.scope}
                    onChange={(event) => usePersonalMemoryStore.setState((state) => state.editor === null ? state : { editor: { ...state.editor, scope: event.target.value } })}
                    className={assistant ? 'a-border a-surface-2 a-text min-h-10 min-w-0 rounded-xl border px-2.5 py-1.5 text-xs focus:outline-none' : 'min-w-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-xs text-zinc-800'}
                  >
                    <option value="global">所有对话</option>
                    {workspaceScopes.map((scope) => (
                      <option key={scope} value={scope}>{`工作区 ${scope.slice('workspace:'.length)}`}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <label className={assistant ? 'mt-2.5 flex items-center gap-2 text-xs a-text-2' : 'mt-2 flex items-center gap-2 text-[12px] text-zinc-700'}>
              <input
                data-testid="personal-memory-editor-pinned"
                type="checkbox"
                checked={editor.pinned}
                onChange={(event) => usePersonalMemoryStore.setState((state) => state.editor === null ? state : { editor: { ...state.editor, pinned: event.target.checked } })}
                className={assistant ? 'h-3.5 w-3.5 accent-current' : 'h-3.5 w-3.5 accent-amber-600'}
              />
              设为常驻记忆（对话开始时优先带上，最多 {pinnedLimit} 条）
            </label>
            <div className={`mt-2.5 min-w-0 text-xs ${assistant ? 'a-text-2' : 'text-zinc-600'}`}>
              有效期（只有短期近况才需要填；长期的事留空）
              <div className="mt-1 grid min-w-0 grid-cols-2 gap-2">
                {(['validFrom', 'validUntil'] as const).map((key) => (
                  <label key={key} className="flex min-w-0 flex-col gap-1">
                    <input
                      type="date"
                      data-testid={key === 'validFrom' ? 'personal-memory-editor-valid-from' : 'personal-memory-editor-valid-until'}
                      value={editor[key]}
                      onChange={(event) => usePersonalMemoryStore.setState((state) => state.editor === null ? state : { editor: { ...state.editor, [key]: event.target.value } })}
                      className={assistant ? 'a-border a-surface-2 a-text min-h-10 min-w-0 rounded-xl border px-2.5 py-1.5 text-xs focus:outline-none' : 'min-w-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2 py-1.5 text-xs text-zinc-800'}
                    />
                    <span className={`text-[10px] ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>{key === 'validFrom' ? '从哪天起' : '到哪天为止（含这天）'}</span>
                  </label>
                ))}
              </div>
            </div>
            {editor.item === null ? null : (
              <div data-testid="personal-memory-editor-times" className={assistant ? 'a-surface-2 mt-2.5 rounded-xl px-3 py-2 text-xs leading-relaxed a-text-2' : 'mt-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-600'}>
                <div>日期　{dayText(editor.item.saidAt ?? editor.item.createdAt)}</div>
                <div>有效期　{validityText(editor.validFrom, editor.validUntil)}</div>
              </div>
            )}
            {formError === null ? null : (
              <p data-testid="personal-memory-editor-error" className={assistant ? 'a-err-banner mt-2 min-w-0 [overflow-wrap:anywhere] rounded-xl px-3 py-2 text-xs' : 'mt-2 min-w-0 [overflow-wrap:anywhere] rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900'}>{displayText(formError)}</p>
            )}
            <div className={`${assistant ? 'mt-4' : 'mt-3'} flex flex-wrap justify-end gap-2`}>
              <button type="button" data-testid="personal-memory-editor-cancel-footer" onClick={() => { setFormError(null); closeEditor() }} className={assistant ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-4 text-xs font-medium' : 'rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50'}>
                取消
              </button>
              <button
                type="button"
                data-testid="personal-memory-editor-save"
                disabled={saving}
                onClick={() => void submitEditor()}
                className={assistant ? 'a-primary inline-flex min-h-10 items-center rounded-xl px-4 text-xs font-medium hover:opacity-85 disabled:opacity-50' : 'rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50'}
              >
                {saving ? '保存中…' : '立即保存并生效'}
              </button>
            </div>
          </div>
        </div>
      )}

      {exportPreview === null ? null : (
        <div
          className={assistant
            ? 'fixed inset-0 z-50 flex items-end justify-center bg-black/35 p-0 backdrop-blur-[2px] sm:items-center sm:p-4'
            : 'fixed inset-0 z-50 flex items-end justify-center bg-zinc-950/40 p-0 sm:items-center sm:p-4'}
          role="dialog"
          aria-modal="true"
        >
          <div
            data-testid="personal-memory-export-dialog"
            className={assistant
              ? 'a-card a-text flex max-h-[92vh] w-full min-w-0 flex-col overflow-y-auto rounded-t-2xl p-5 shadow-xl sm:max-w-lg sm:rounded-2xl'
              : 'flex max-h-[92vh] w-full min-w-0 flex-col overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl sm:max-w-lg sm:rounded-2xl'}
          >
            <h2 className={`text-base font-semibold ${assistant ? 'a-text' : 'text-zinc-900'}`}>导出备份</h2>
            <p className={`mt-1 min-w-0 [overflow-wrap:anywhere] ${assistant ? 'text-xs a-text-2' : 'text-[11px] text-zinc-500'}`}>这是纯文本预览，可直接复制或下载；不会写进你的笔记库。</p>
            <textarea
              readOnly
              data-testid="personal-memory-export-text"
              value={exportPreview}
              rows={12}
              className={assistant ? 'a-border a-surface-2 a-text mt-2 w-full min-w-0 resize-y rounded-xl border px-3 py-2 font-mono text-xs leading-relaxed' : 'mt-2 w-full min-w-0 resize-y rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-800'}
            />
            <div className={`${assistant ? 'mt-3' : 'mt-2'} flex flex-wrap justify-end gap-2`}>
              <button
                type="button"
                data-testid="personal-memory-export-copy"
                onClick={() => {
                  void navigator.clipboard?.writeText(exportPreview).then(() => {
                    setCopied(true)
                    window.setTimeout(() => setCopied(false), 1_500)
                  }).catch(() => setCopied(false))
                }}
                className={assistant ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-3.5 text-xs font-medium' : 'rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50'}
              >
                {copied ? '已复制' : '复制'}
              </button>
              <a
                data-testid="personal-memory-export-download"
                href={`data:text/markdown;charset=utf-8,${encodeURIComponent(exportPreview)}`}
                download="个人记忆备份.md"
                className={assistant ? 'a-border a-text-2 a-hover inline-flex min-h-10 items-center rounded-xl border px-3.5 text-xs font-medium' : 'rounded-lg border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50'}
              >
                下载 .md
              </a>
              <button type="button" data-testid="personal-memory-export-close" onClick={() => setExportPreview(null)} className={assistant ? 'a-primary min-h-10 rounded-xl px-4 text-xs font-medium hover:opacity-85' : 'rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-700'}>
                关闭
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const PIN_REASON_LABELS = { user: '你设的', frequent: '常聊到', critical: '很重要' } as const
const PIN_REASON_HINTS = {
  user: '你手动设为常驻。',
  frequent: '在 3 个不同自然日或 3 个以上对话里用到过，所以自动常驻。取消后不会再自动常驻回来。',
  critical: '晓灵判断：忘了这条可能给你带来伤害、损失或明显麻烦，所以一记下就常驻。取消后不会再自动常驻回来。',
} as const

function revealMemory(id: string): void {
  const element = document.querySelector<HTMLElement>(`[data-testid="personal-memory-item"][data-id="${CSS.escape(id)}"]`)
  if (element === null) return
  element.scrollIntoView({ block: 'center', behavior: 'smooth' })
  element.classList.add('ring-2', 'ring-amber-400')
  window.setTimeout(() => element.classList.remove('ring-2', 'ring-amber-400'), 1_800)
}

function PurgeDialog({ item, assistant, onClose }: {
  item: PersonalMemoryItemView
  assistant: boolean
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const purge = usePersonalMemoryStore((state) => state.purge)
  const purging = usePersonalMemoryStore((state) => state.busy === `purge:${item.id}`)
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  async function confirmPurge() {
    if (purging) return
    setFailed(false)
    if (await purge(item.id)) {
      onClose()
      return
    }
    // 失败只在弹窗内提示，避免底层提示条显示原始错误。
    usePersonalMemoryStore.getState().clearNotice()
    setFailed(true)
  }

  return (
    <dialog
      ref={dialog}
      data-testid="personal-memory-purge-dialog"
      role="dialog"
      aria-modal="true"
      aria-labelledby="memory-purge-title"
      aria-describedby="memory-purge-description"
      onCancel={(event) => {
        event.preventDefault()
        if (!purging) onClose()
      }}
      className={`mx-auto mt-auto mb-0 max-h-[92dvh] w-full max-w-full overflow-y-auto rounded-t-2xl shadow-xl sm:my-auto sm:max-w-lg sm:rounded-2xl ${assistant ? 'a-card a-text p-5' : 'bg-white p-4 text-zinc-900 backdrop:bg-zinc-950/40'}`}
    >
      <h2 id="memory-purge-title" className="text-base font-semibold">彻底清除这条记忆？</h2>
      <p className={`mt-3 max-h-[32dvh] overflow-y-auto rounded-xl px-3 py-2 text-sm leading-relaxed [overflow-wrap:anywhere] ${assistant ? 'a-surface-2' : 'bg-zinc-50'}`}>
        {displayText(item.content)}
      </p>
      <p id="memory-purge-description" className={`mt-3 text-sm leading-relaxed ${assistant ? 'a-text-2' : 'text-zinc-600'}`}>
        彻底清除会从当前记忆库永久删掉这条记录与索引，无法撤销；下一轮起不再发给模型，但不会改动已有的聊天原话记录或历史备份快照。
      </p>
      {failed && (
        <p role="alert" className={`mt-3 rounded-xl px-3 py-2 text-xs ${assistant ? 'a-err-banner' : 'bg-rose-50 text-rose-900'}`}>
          彻底清除未成功，请稍后重试。
        </p>
      )}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button type="button" data-testid="personal-memory-purge-cancel" disabled={purging} onClick={onClose}
          className={`min-h-10 rounded-xl border px-4 text-xs font-medium disabled:opacity-50 ${assistant ? 'a-border a-text-2 a-hover' : 'border-zinc-200 text-zinc-600 hover:bg-zinc-50'}`}>
          取消
        </button>
        <button type="button" data-testid="personal-memory-purge-confirm" disabled={purging} onClick={() => void confirmPurge()}
          className="min-h-10 rounded-xl bg-rose-700 px-4 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50">
          {purging ? '清除中…' : '确认彻底清除'}
        </button>
      </div>
    </dialog>
  )
}

function MemoryCard(props: {
  item: PersonalMemoryItemView
  busy: string | null
  compact?: boolean
  assistant?: boolean
  onEdit: () => void
  onDelete: () => void
  onPurge: (item: PersonalMemoryItemView) => void
  onTogglePin: () => void
  onUndoMerge: () => void
}) {
  const item = props.item
  const assistant = props.assistant === true
  return (
    <div
      data-testid={props.compact === true ? 'personal-memory-item' : 'personal-memory-pinned-item'}
      data-id={item.id} data-locate-id={item.id}
      data-category={item.category}
      data-pinned={item.pinned ? 'true' : 'false'}
      className={`${assistant
        ? 'a-card min-w-0 rounded-2xl p-4'
        : `min-w-0 rounded-xl border px-3 py-2 ${item.pinned ? 'border-amber-200 bg-amber-50/60' : 'border-zinc-200 bg-zinc-50/60'}`}${item.timeState === 'expired' ? ' opacity-60' : ''}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px]">
        <span className={assistant ? 'a-surface-2 a-text-2 rounded-full px-2 py-0.5 font-medium' : `rounded px-1 py-0.5 font-medium ${categoryChip(item.category)}`}>
          {PERSONAL_MEMORY_CATEGORY_LABELS[item.category]}
        </span>
        <span className={`break-all ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>{item.scopeLabel}</span>
        {item.pinned ? (
          <span
            data-testid="personal-memory-pin-reason"
            data-reason={item.pinnedReason ?? 'user'}
            title={PIN_REASON_HINTS[item.pinnedReason ?? 'user']}
            className={item.pinnedReason === 'critical'
              ? (assistant ? 'a-primary rounded-full px-2 py-0.5 font-medium' : 'rounded bg-zinc-900 px-1.5 py-0.5 font-medium text-white')
              : assistant ? 'a-text a-border rounded-full border px-2 py-0.5 font-medium' : 'rounded bg-amber-200/70 px-1 py-0.5 text-amber-900'}
          >
            常驻 · {PIN_REASON_LABELS[item.pinnedReason ?? 'user']}
          </span>
        ) : null}
        {item.pinned && (item.carryMode === 'index' || item.carryMode === 'omitted') && (
          <span
            data-testid="personal-memory-carry-mode"
            data-carry-mode={item.carryMode}
            title={item.carryMode === 'index'
              ? '受开场字数预算限制，仅先带标题索引，需要时按编号查原文'
              : '受开场字数预算限制，需要时按关键词或编号查原文'}
            className={`rounded-full px-2 py-0.5 font-medium ${assistant ? 'a-surface-2 a-text-2' : 'bg-white text-zinc-600'}`}
          >
            {item.carryMode === 'index' ? '仅索引' : '按需查原文'}
          </span>
        )}
        {timeTagText(item) === null ? null : (
          <span
            data-testid="personal-memory-time-tag"
            data-state={item.timeState}
            className={item.timeState === 'expired'
              ? (assistant ? 'a-surface-2 a-text-3 rounded-full px-2 py-0.5 font-medium' : 'rounded bg-zinc-100 px-1.5 py-0.5 font-medium text-zinc-500')
              : item.timeState === 'current'
                ? (assistant ? 'a-text a-border rounded-full border px-2 py-0.5 font-medium' : 'rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 font-medium text-sky-800')
                : (assistant ? 'a-text-2 a-border rounded-full border border-dashed px-2 py-0.5 font-medium' : 'rounded border border-dashed border-zinc-300 px-1.5 py-0.5 font-medium text-zinc-600')}
          >
            {timeTagText(item)}
          </span>
        )}
        <span data-testid="personal-memory-item-date" className={`ml-auto ${assistant ? 'a-text-3' : 'text-zinc-400'}`}>{dayText(item.saidAt ?? item.createdAt)}</span>
      </div>
      <p data-testid="personal-memory-item-content" className={`mt-1.5 min-w-0 [overflow-wrap:anywhere] text-sm leading-relaxed ${assistant ? 'a-text' : 'text-[12.5px] text-zinc-800'}`}>{displayText(item.content)}</p>
      {item.mergedFrom !== undefined && item.mergedFrom >= 2 ? (
        <p data-testid="personal-memory-merged-note" className={`mt-1.5 min-w-0 [overflow-wrap:anywhere] text-xs ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>
          常驻满了，晓灵把 {item.mergedFrom} 条相近的记忆合成了这一条 ·{' '}
          <button
            type="button"
            data-testid="personal-memory-undo-merge"
            disabled={props.busy !== null}
            onClick={props.onUndoMerge}
            className={`font-medium underline underline-offset-2 disabled:opacity-40 ${assistant ? 'a-text' : 'text-zinc-800'}`}
          >
            撤销合并
          </button>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">
        {item.timeState === 'expired' && !item.pinned ? null : <button
          type="button"
          data-testid="personal-memory-pin"
          disabled={props.busy !== null}
          onClick={props.onTogglePin}
          className={assistant ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-3 text-xs font-medium disabled:opacity-40' : 'rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10px] font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-40'}
        >
          {item.pinned ? '取消常驻' : '设为常驻'}
        </button>}
        <button
          type="button"
          data-testid="personal-memory-edit"
          disabled={props.busy !== null}
          onClick={props.onEdit}
          className={assistant ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-3 text-xs font-medium disabled:opacity-40' : 'rounded-md border border-zinc-200 bg-white px-2 py-0.5 text-[10px] font-medium text-zinc-600 hover:bg-zinc-50 disabled:opacity-40'}
        >
          编辑
        </button>
        <button
          type="button"
          data-testid="personal-memory-delete"
          title="移出记忆（可撤销）；下一轮起不再发给模型"
          disabled={props.busy !== null}
          onClick={props.onDelete}
          className={assistant ? 'a-text-3 a-hover min-h-10 rounded-xl px-3 text-xs font-medium disabled:opacity-40' : 'rounded-md border border-rose-200 bg-white px-2 py-0.5 text-[10px] font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40'}
        >
          移出记忆
        </button>
        <button
          type="button"
          data-testid="personal-memory-purge"
          disabled={props.busy !== null}
          onClick={() => props.onPurge(item)}
          className={`min-h-10 rounded-xl px-2 font-medium disabled:opacity-40 ${assistant ? 'a-text-3 a-hover text-xs' : 'text-[10px] text-zinc-500 hover:bg-rose-50 hover:text-rose-700'}`}
        >
          彻底清除
        </button>
      </div>
    </div>
  )
}
