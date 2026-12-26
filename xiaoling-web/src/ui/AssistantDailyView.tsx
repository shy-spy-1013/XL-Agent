import { useEffect, useRef, useState } from 'react'
import {
  comparisonText, beijingTodayYmd, budgetRows, formatYuanFromCents, parseAmountToCents,
  type LedgerEntryView, type LedgerKind, type TodoItemView,
} from '@personal/assistant-daily/contract'
import { useAssistantDailyStore as useDaily } from '../store/assistant-daily-store.ts'
import { BTN, ErrorBox, Segmented } from './AssistantScheduleView.tsx'
import { LedgerConfigModal } from './LedgerConfigModal.tsx'
import { LedgerFiles, type LedgerPanel } from './LedgerFiles.tsx'
import { shellIcon } from './icons.ts'

const field = 'a-border a-text min-h-10 min-w-0 rounded-xl border bg-transparent px-3 text-sm'
const icon = 'a-text-2 a-hover inline-flex size-10 shrink-0 items-center justify-center rounded-xl'
const card = 'a-card rounded-2xl'
const money = (cents: number) => (cents < 0 ? '−¥' : '¥') + formatYuanFromCents(Math.abs(cents))
type Editor = { type: 'todo'; row: TodoItemView } | { type: 'ledger'; row?: LedgerEntryView }

function Priority({ high, change }: { high: boolean; change: (value: boolean) => void }) {
  return <button type="button" aria-pressed={high} onClick={() => change(!high)}
    className={BTN + (high ? ' a-warn' : ' a-surface-2 a-text-2 a-hover')}>
    <span aria-hidden="true">{high ? '★' : '☆'}</span>重要
  </button>
}

function Todos({ edit }: { edit: (value: Editor) => void }) {
  const { todos, busy, loading, createTodo, updateTodo, error } = useDaily()
  const [title, setTitle] = useState('')
  const [high, setHigh] = useState(false)
  const [dueDate, setDate] = useState('')
  const today = beijingTodayYmd()
  async function add() {
    if (await createTodo({ title, priority: high ? 'high' : 'normal', dueDate: dueDate || null })) {
      setTitle('')
      setHigh(false)
      setDate('')
    }
  }
  return <>
    <form onSubmit={event => { event.preventDefault(); void add() }}>
      <fieldset disabled={busy || loading} className={card + ' flex min-w-0 flex-wrap items-center gap-2 p-3'}>
        <input className={field + ' basis-full'} aria-label="新待办" maxLength={120}
          placeholder="接下来要做什么？" value={title} onChange={e => setTitle(e.target.value)} />
        <input className={field + ' flex-1'} type="date" aria-label="截止日期" value={dueDate}
          onChange={e => setDate(e.target.value)} />
        <Priority high={high} change={setHigh} />
        <button className={BTN + ' a-primary'} disabled={!title.trim()}>添加</button>
      </fieldset>
    </form>
    {!todos.length && !loading && !error && <div className={card + ' a-text-2 p-10 text-center text-sm'} data-testid="todo-empty">
      暂无待办，在上方写下第一件事吧。
    </div>}
    {(['open', 'done'] as const).map(status => {
      const rows = todos.filter(row => row.status === status)
      const done = status === 'done'
      if (!rows.length) return null
      return <section key={status} data-testid={'todo-' + status}>
        <h2 className="mb-2 text-sm font-medium">{done ? '已完成' : '待完成'} <span className="a-text-3 ml-1">{rows.length}</span></h2>
        <div className={card}>
          {rows.map(row => {
            const due = row.dueDate
            const overdue = !done && due && due < today
            const dueToday = !done && due === today
            return <div key={row.id} className="a-border flex items-center gap-1 border-b px-2 py-2 last:border-0" data-locate-id={row.id} data-testid="todo-row">
              <button className={icon} aria-label={(done ? '恢复' : '完成') + row.title} disabled={busy || loading}
                onClick={() => void updateTodo(row.id, { status: done ? 'open' : 'done' })}>
                <span className={'grid size-5 place-items-center rounded-full border ' + (done ? 'a-primary border-transparent' : 'border-current')}>
                  {done && shellIcon('check', 'size-3.5')}
                </span>
              </button>
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere] text-sm">
                <span className={done ? 'a-text-3 line-through' : 'font-medium'}>{row.title}</span>
                {row.notes && <p className="a-text-2 mt-1 whitespace-pre-wrap text-xs">{row.notes}</p>}
                <div className="flex flex-wrap gap-2 text-xs empty:hidden">
                  {row.priority === 'high' && <span className="a-warn mt-1 rounded-md px-1.5 py-0.5">重要</span>}
                  {due && <span className={'mt-1 rounded-md px-1.5 py-0.5 ' + (overdue ? 'a-err-banner' : dueToday ? 'a-warn' : 'a-text-2 a-surface-2')}>
                    {overdue ? '已逾期 · ' + due : dueToday ? '今日到期' : due}
                  </span>}
                </div>
              </div>
              <button className={icon} disabled={busy || loading} aria-label={'编辑' + row.title}
                onClick={() => edit({ type: 'todo', row })}>{shellIcon('edit', 'size-4')}</button>
            </div>
          })}
        </div>
      </section>
    })}
  </>
}

function moveMonth(month: string, offset: number) {
  const date = new Date(month + '-01T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 7)
}

function BudgetCard() {
  const rows = budgetRows(useDaily(s => s.budgets))
  if (!rows.length) return null
  return <section className={card + ' space-y-3 p-4 text-sm'} data-testid="ledger-budgets">
    <h2 className="font-semibold">预算进度</h2>
    {rows.map(b => {
      const name = b.category || '总支出'
      const color = b.overBudget ? 'var(--a-err-text)' : b.warning ? 'var(--a-warn-text)' : 'var(--a-ok-text)'
      return <div key={b.id} className="space-y-1.5 tabular-nums">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="break-all">{name} <span className="a-text-2 ml-1 text-xs">{money(b.spentCents)} / {money(b.amountCents)}</span></span>
          <span className="text-xs font-medium" style={{ color }}>{b.overBudget ? '超支' : b.warning ? '预警 · 剩余' : '剩余'} {money(Math.abs(b.remainingCents))}</span>
        </div>
        <div role="progressbar" aria-label={name} aria-valuenow={Math.min(100, Math.round(b.ratio * 100))}
          aria-valuetext={Math.round(b.ratio * 100) + '%'} className="a-surface-2 h-1.5 overflow-hidden rounded-full">
          <div className="h-full rounded-full" style={{ background: color, width: Math.min(100, b.ratio * 100) + '%' }} />
        </div>
      </div>
    })}
  </section>
}

function Ledger({ edit }: { edit: (value: Editor) => void }) {
  const [config, setConfig] = useState(false)
  const [panel,setPanel] = useState<LedgerPanel>()
  const [notice,setNotice] = useState('')
  const { entries, month, analytics, summary, loading, busy, load, error } = useDaily()
  const [filter, setFilter] = useState('')
  const visible = entries.filter(row => !filter || row.kind + row.category === filter)
  function open(row?: LedgerEntryView) {
    setFilter('')
    edit({ type: 'ledger', row })
  }
  return <>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1">
        <button className={icon} aria-label="上个月" disabled={loading || busy || month === '0001-01'}
          onClick={() => void load(moveMonth(month, -1))}>{shellIcon('chevron-left','size-4')}</button>
        <h2 className="text-sm font-medium tabular-nums">{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</h2>
        <button className={icon} aria-label="下个月" disabled={loading || busy || month === '9999-12'}
          onClick={() => void load(moveMonth(month, 1))}>{shellIcon('chevron-right','size-4')}</button>
      </div>
      <button className={BTN + ' a-primary sm:hidden'} disabled={busy || loading || !summary} onClick={() => open()}>{shellIcon('plus','size-4')}记一笔</button>
      <fieldset className="flex min-w-0 flex-wrap gap-1.5 max-sm:w-full max-sm:[&>button]:flex-1 max-sm:[&>button]:whitespace-nowrap" disabled={busy || loading || !summary}>
        <button className="a-surface-2 a-hover min-h-10 rounded-xl px-2 text-sm font-medium sm:px-3"
          onClick={() => { setConfig(true); setNotice(''); setFilter('') }}>分类与预算</button>
        {(['report','import','export'] as const).map((p,i) =>
          <button className="a-surface-2 a-hover min-h-10 rounded-xl px-2.5 text-sm font-medium sm:px-3" key={p}
            data-testid={`ledger-${p}-btn`} onClick={() => { setPanel(p); setNotice('') }}>{['可视化报表','导入','导出'][i]}</button>)}
        <button className={BTN + ' max-sm:hidden a-primary'} onClick={() => open()}>{shellIcon('plus','size-4')}记一笔</button>
      </fieldset>
      {config && <LedgerConfigModal close={() => setConfig(false)} />}
      {panel && <LedgerFiles initial={panel} close={message => {
        setPanel(undefined)
        if (message) { setNotice(message); setFilter('') }
      }} />}
    </div>
    {notice && <p role="status" className="a-surface-2 rounded-xl p-3 text-sm">{notice}</p>}
    {summary && <div className="grid grid-cols-3 gap-2 sm:gap-3" data-testid="ledger-summary">
      {([['本月支出', summary.totalExpenseCents], ['本月收入', summary.totalIncomeCents], ['本月结余', summary.balanceCents]] as const)
        .map(([label, cents]) => <div key={label} className={card + ' min-w-0 px-2.5 py-4 '}>
          <div className="a-text-2 text-xs">{label}</div>
          <div className="mt-1.5 break-all text-sm font-semibold tabular-nums ">{money(cents)}</div>
        </div>)}
    </div>}
    {analytics && <div className="a-text-2 -mt-3 grid grid-cols-3 gap-2 min-w-0 [overflow-wrap:anywhere] px-1 text-xs tabular-nums" data-testid="ledger-metrics">
      <span className="min-w-0">{comparisonText(analytics,'expense')}</span><span className="min-w-0">{comparisonText(analytics,'income')}</span>
      <span className="min-w-0">日均支出 {money(analytics.dailyAverageCents)}</span>
    </div>}
    <BudgetCard />
    {summary && entries.length > 0 && <>
      {analytics && <section data-testid="ledger-insight" className="a-surface-2 rounded-2xl p-4 text-sm">
        <h2 className="font-semibold">本月消费观察</h2>
        <p className="a-text-2 my-1 min-w-0 [overflow-wrap:anywhere]">{analytics.insights[0]}</p>
        <button disabled={busy || loading} className="py-1 text-xs font-medium underline underline-offset-4" onClick={() => setPanel('report')}>查看完整可视化报表与建议 →</button>
      </section>}
      <section className={card + ' p-4 text-sm'} data-testid="ledger-categories">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-medium">分类汇总</h2>
          <button className="a-hover a-text-2 rounded-lg px-3 py-2 text-xs" aria-pressed={!filter} onClick={() => setFilter('')}>全部</button>
        </div>
        {summary.byCategory.map(item => {
          const key = item.kind + item.category
          const income = item.kind === 'income'
          return <button key={key} aria-pressed={key === filter} onClick={() => setFilter(key)}
            className={'a-hover flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-xs sm:gap-4 ' + (key === filter ? 'a-surface-2' : '')}>
            <span className="max-w-[40%] break-all">{income ? '收入' : '支出'} · {item.category}</span>
            <span className="a-surface-2 h-1.5 flex-1 overflow-hidden rounded-full">
              <span className="block h-full rounded-full" style={{ width: item.ratio * 100 + '%', background: income ? 'var(--a-ok-text)' : 'var(--a-warn-text)' }} />
            </span>
            <span className="a-text-2 w-12 text-right tabular-nums">{Number((item.ratio * 100).toFixed(1))}%</span>
            <span className="min-w-16 text-right font-medium tabular-nums">{money(item.amountCents)}</span>
          </button>
        })}
      </section>
      {analytics && analytics.topExpenses.length > 0 && <section data-testid="ledger-top" className={card+' p-4 text-sm'}>
        <h2 className="mb-2 font-medium">单笔支出 Top 3</h2>
        {analytics.topExpenses.slice(0,3).map((r,i) => <div key={r.id} className="flex items-center gap-3 py-1.5 text-xs">
          <span className="a-text-2 max-w-[50%] break-all">{i+1}　{r.entryDate.slice(5)} · {r.category}</span>
          <span className="a-text-2 min-w-0 flex-1 truncate">{r.note}</span><b className="tabular-nums">{money(r.amountCents)}</b>
        </div>)}
      </section>}
      <section>
        <h2 className="mb-2 text-sm font-medium">收支明细 <span className="a-text-3 ml-1">{visible.length} 笔</span></h2>
        <div className={card}>
          {visible.map(row => <button key={row.id} data-locate-id={row.id} data-testid="ledger-row" disabled={busy || loading}
            className="a-hover a-border flex min-h-16 w-full items-center gap-2 border-b px-3 py-2 text-left text-sm first:rounded-t-2xl last:rounded-b-2xl last:border-0 sm:gap-4"
            onClick={() => open(row)}>
            <span className="a-surface-2 max-w-[38%] shrink-0 break-all rounded-lg px-2 py-1 text-xs">{row.category}</span>
            <span className="min-w-0 flex-1 break-all">{row.note}
              <span className="a-text-2 block text-xs">{row.entryDate}</span>
            </span>
            <span className="shrink-0 font-medium tabular-nums" style={row.kind === 'income' ? { color: 'var(--a-ok-text)' } : undefined}>
              {row.kind === 'income' ? '+' : '−'}{money(row.amountCents)}
            </span>
            {shellIcon('edit','a-text-3 size-4 shrink-0')}
          </button>)}
        </div>
      </section>
    </>}
    {!entries.length && !loading && !error && <div data-testid="ledger-empty" className={card + ' a-text-2 p-10 text-center text-sm'}>这个月还没有收支记录。</div>}
  </>
}

function DailyEditor({ editor, close }: { editor: Editor; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const daily = useDaily()
  const { busy, error } = daily
  const todo = editor.type === 'todo' ? editor.row : undefined
  const entry = editor.type === 'ledger' ? editor.row : undefined
  const [title, setTitle] = useState(todo?.title ?? '')
  const [date, setDate] = useState(todo ? todo.dueDate ?? '' : entry?.entryDate ?? beijingTodayYmd())
  const [high, setHigh] = useState(todo?.priority === 'high')
  const [note, setNote] = useState(todo?.notes ?? entry?.note ?? '')
  const [kind, setKind] = useState<LedgerKind>(entry?.kind ?? 'expense')
  const first = (direction: LedgerKind) => daily.categories.find(c => c.kind === direction)?.name ?? ''
  const [category, setCategory] = useState(entry?.category ?? first(kind))
  const [amount, setAmount] = useState(entry ? formatYuanFromCents(entry.amountCents) : '')
  const [invalid, setInvalid] = useState('')
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  async function save() {
    if (confirm) return
    if (todo) {
      if (await daily.updateTodo(todo.id, { title, priority: high ? 'high' : 'normal', dueDate: date || null, notes: note })) close()
      return
    }
    let amountCents: number
    try { amountCents = parseAmountToCents(amount) }
    catch (err) { setInvalid((err as Error).message); return }
    const input = { kind, category, amountCents, entryDate: date, note }
    if (await (entry ? daily.updateLedger(entry.id, input) : daily.createLedger(input))) close()
  }
  async function remove() {
    if (await (todo ? daily.deleteTodo(todo.id) : daily.deleteLedger(entry!.id))) close()
  }
  function cancel() {
    if (!busy) { daily.clearError(); close() }
  }
  return <dialog ref={dialog} aria-labelledby="daily-editor-title" onCancel={e => { e.preventDefault(); cancel() }}
    onClick={e => { if (e.target === e.currentTarget) cancel() }}
    className="m-auto mb-0 max-h-none w-full max-w-[480px] rounded-t-3xl bg-transparent p-0 backdrop:bg-black/35 sm:mb-auto sm:rounded-3xl">
    <form className="a-card a-text max-h-[94dvh] overflow-y-auto rounded-t-3xl p-5 text-sm sm:rounded-3xl"
      onSubmit={e => { e.preventDefault(); void save() }}>
      <fieldset className="flex min-w-0 flex-col gap-4" disabled={busy}>
        <div className="flex items-center justify-between">
          <h2 id="daily-editor-title" className="text-lg font-semibold">{todo ? '编辑待办' : entry ? '编辑账目' : '记一笔'}</h2>
          <button className={icon} aria-label="关闭" type="button" onClick={cancel}>{shellIcon('close','size-4')}</button>
        </div>
        {todo ? <>
          <label>标题<input className={field + ' mt-1 block w-full'} maxLength={120} value={title} onChange={e => setTitle(e.target.value)} /></label>
          <div><Priority high={high} change={setHigh} /></div>
        </> : <>
          <Segmented<LedgerKind> value={kind} options={[{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }]}
            onChange={next => { if (kind !== next) { setKind(next); setCategory(first(next)) } }} />
          <label>金额（元）<input inputMode="decimal" placeholder="0.00" value={amount} className={field + ' mt-1 block w-full tabular-nums'}
            onChange={e => { setAmount(e.target.value); setInvalid('') }} /></label>
          <div className="flex flex-wrap gap-2" role="group" aria-label="分类">
            {daily.categories.filter(c => c.kind === kind).map(({ name: item }) =>
              <button type="button" key={item} aria-pressed={item === category} onClick={() => setCategory(item)}
                className={'min-h-10 max-w-full break-all rounded-full px-4 ' + (item === category ? 'a-primary' : 'a-surface-2 a-hover')}>{item}</button>)}
          </div>
        </>}
        <label>{todo ? '截止日期（可选）' : '记账日期'}<input type="date" className={field + ' mt-1 block w-full'} value={date} onChange={e => setDate(e.target.value)} /></label>
        <label>备注<textarea rows={2} maxLength={todo ? 500 : 200} className={field + ' mt-1 block w-full py-2'} value={note} onChange={e => setNote(e.target.value)} /></label>
        {invalid && <p role="alert" className="a-err-banner rounded-xl p-3">{invalid}</p>}
        {error && <ErrorBox error={error} />}
        <div className="flex items-center gap-2">
          {editor.row && <button type="button" className={BTN + (confirm ? ' a-err-banner' : ' a-hover')}
            style={{ color: 'var(--a-err-text)' }} onClick={() => confirm ? void remove() : setConfirm(true)}>{confirm ? '确定删除？' : '删除'}</button>}
          <span className="flex-1" />
          <button type="button" className={BTN + ' a-border border'} onClick={() => confirm ? setConfirm(false) : cancel()}>取消</button>
          {!confirm && <button className={BTN + ' a-primary'} disabled={todo ? !title.trim() : !amount.trim() || !date}>{busy ? '正在保存…' : '保存'}</button>}
        </div>
      </fieldset>
    </form>
  </dialog>
}

export function AssistantDailyView({ tab, initialMonth }: { tab: 'todo' | 'ledger'; initialMonth?: string }) {
  const { load, loading, busy, error, clearError, month } = useDaily()
  const [editor, setEditor] = useState<Editor>()
  useEffect(() => { void load(initialMonth) }, [load, initialMonth])
  function edit(value: Editor) {
    clearError()
    setEditor(value)
  }
  return <div data-testid="assistant-daily-view" className="a-text flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto px-4 py-6">
    <div className="mx-auto flex w-full max-w-[680px] flex-col gap-5">
      {error && !editor && <ErrorBox error={error} onRetry={() => void load()} />}
      {loading && !busy && <p role="status" className="a-text-2 text-sm">正在读取…</p>}
      {tab === 'todo' ? <Todos edit={edit} /> : <Ledger key={month} edit={edit} />}
      {editor && <DailyEditor editor={editor} close={() => setEditor(undefined)} />}
    </div>
  </div>
}
