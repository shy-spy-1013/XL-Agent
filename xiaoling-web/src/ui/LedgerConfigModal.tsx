import { useEffect, useRef, useState } from 'react'
import {
  formatYuanFromCents, type LedgerConfigInput, type LedgerKind, type LedgerCategory,
} from '@personal/assistant-daily/contract'
import { useAssistantDailyStore as useDaily } from '../store/assistant-daily-store.ts'
import { BTN, ErrorBox, Segmented } from './AssistantScheduleView.tsx'
import { shellIcon } from './icons.ts'

const field = 'a-border a-text min-h-10 min-w-0 rounded-xl border bg-transparent px-2.5 text-sm'
const action = 'a-hover a-text-2 min-h-10 shrink-0 rounded-lg px-2 text-sm disabled:opacity-40'
const primary = BTN + ' a-primary shrink-0'
const directions = [{ value: 'expense', label: '支出' }, { value: 'income', label: '收入' }] as const
const tabs = ['分类管理', '月度预算', '归类规则'] as const
type Save = (input: LedgerConfigInput, message: string) => Promise<boolean>

function Categories({ save }: { save: Save }) {
  const [kind, setKind] = useState<LedgerKind>('expense')
  const [name, setName] = useState('')
  const [edit, setEdit] = useState<{ row: LedgerCategory; mode: '改名' | '合并' | '删除' }>()
  const [target, setTarget] = useState('')
  const clearError = useDaily(s => s.clearError)
  const rows = useDaily(s => s.categories).filter(row => row.kind === kind)
  const full = rows.length >= 50
  async function add() {
    if (await save({ op: 'add_category', kind, category: name }, '已新增分类「' + name.trim() + '」')) setName('')
  }
  async function apply() {
    if (!edit) return
    const { row, mode } = edit
    const op = mode === '改名' ? 'rename_category' : mode === '合并' ? 'merge_category' : 'delete_category'
    if (await save({ op, kind, category: row.name, toCategory: target || undefined }, mode === '改名' ? '已改名为「' + target.trim() + '」' : '已' + mode + '「' + row.name + '」')) setEdit(undefined)
  }
  return <>
    <div className="flex items-center justify-between">
      <Segmented<LedgerKind> options={directions} value={kind} onChange={v => { clearError(); setKind(v); setEdit(undefined); setName('') }} />
      <span className="a-text-2 text-xs">{rows.length} / 50 个分类</span>
    </div>
    <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void add() }}>
      <input className={field + ' flex-1'} aria-label="新分类名称" placeholder={full ? '已达上限，请先合并分类' : '新分类名称，最多 20 字'}
        disabled={full} value={name} onChange={e => { clearError(); setName(e.target.value) }} />
      <button className={primary} disabled={full || !name.trim()}>新增分类</button>
    </form>
    <div>{rows.map(row => {
      const active = edit?.row.id === row.id
      const fallback = row.name === '其他'
      const move = edit?.mode === '合并' || (edit?.mode === '删除' && row.entryCount > 0)
      return <div key={row.id} className="a-border border-t py-1">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1 break-all font-medium">{row.name}
            <span className="a-text-2 ml-2 inline-block text-xs font-normal">{row.entryCount} 笔{fallback && ' · 兜底'}</span>
          </div>
          {(['改名','合并','删除'] as const).map(mode => <button key={mode} aria-label={mode + row.name}
            className={action} disabled={fallback} onClick={() => {
              clearError()
              setTarget(mode === '改名' ? row.name : '')
              setEdit({ row, mode })
            }}>{mode}</button>)}
        </div>
        {active && <form className="a-surface-2 my-1 space-y-2 rounded-xl p-3" onSubmit={e => { e.preventDefault(); void apply() }}>
          {edit.mode === '改名' ? <input aria-label="新的分类名称" className={field + ' w-full'} value={target}
            onChange={e => { clearError(); setTarget(e.target.value) }} /> : move ? <>
            <p className="a-text-2 text-xs">请选择迁入分类。{row.entryCount} 笔账目与规则会一同迁入，同月预算冲突时保留目标预算。</p>
            <select aria-label="迁入分类" className={field + ' w-full'} value={target} onChange={e => { clearError(); setTarget(e.target.value) }}>
              <option value="">选择迁入分类</option>
              {rows.filter(c => c.id !== row.id).map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
            </select>
          </> : <p className="a-warn rounded-xl p-2 text-xs">删除空分类将同时清除它的预算和规则。</p>}
          <div className="flex justify-end gap-2">
            <button className={action} type="button" onClick={() => { clearError(); setEdit(undefined) }}>取消</button>
            <button className={primary} disabled={(move || edit.mode === '改名') && (!target.trim() || target.trim() === row.name)}>
              {edit.mode === '删除' && move ? '迁入并删除分类' : '确认' + edit.mode}
            </button>
          </div>
        </form>}
      </div>
    })}</div>
  </>
}

function Budgets({ save }: { save: Save }) {
  const { budgets, month, categories } = useDaily()
  const [scope, setScope] = useState<'default'|'month'>('default')
  const period = scope === 'default' ? 'default' : month
  return <>
    <Segmented<'default'|'month'> value={scope} onChange={setScope}
      options={[{ value: 'default', label: '常规每月' }, { value: 'month', label: month + ' 覆盖' }]} />
    <p className="a-text-2 text-xs">{scope === 'default' ? '按月设置支出上限，单月设置优先。' : '只调整这个月，清除后恢复常规预算。'}金额单位为元。</p>
    <div>{['', ...categories.filter(c => c.kind === 'expense').map(c => c.name)].map(category => {
      const label = category || '总预算'
      const item = budgets?.configs.find(c => c.month === period && c.category === category)
      const base = scope === 'month' && budgets?.configs.find(c => c.month === 'default' && c.category === category)
      return <form key={JSON.stringify([period,category,item?.updatedAt])} className="a-border flex items-center gap-1 border-t py-0.5"
        onSubmit={e => {
          e.preventDefault()
          const amountYuan = String(new FormData(e.currentTarget).get('amount'))
          void save({ op: 'set_budget', category, month: period, amountYuan }, '已保存' + label + '设置')
        }}>
        <span className="min-w-0 flex-1 break-all font-medium">{label}</span>
        <input name="amount" inputMode="decimal" aria-label={label + '金额'} className={field + ' w-[34%] text-right tabular-nums'}
          defaultValue={item && formatYuanFromCents(item.amountCents)} placeholder={base ? formatYuanFromCents(base.amountCents) : '未设置'} />
        <button className={action + ' font-medium'} aria-label={'保存' + label}>保存</button>
        <button className={action} type="button" aria-label={'清除' + label} disabled={!item}
          onClick={() => void save({ op: 'delete_budget', category, month: period }, '已清除' + label + '设置')}>清除</button>
      </form>
    })}</div>
  </>
}

function Rules({ save }: { save: Save }) {
  const { categories, rules } = useDaily()
  const [kind, setKind] = useState<LedgerKind>('expense')
  const [keyword, setKeyword] = useState('')
  const [target, setTarget] = useState('')
  const rows = categories.filter(c => c.kind === kind)
  const category = target || rows[0]?.name
  const exists = rules.some(r => r.kind === kind && r.keyword === keyword.trim())
  async function submit() {
    if (await save({ op: 'add_rule', kind, category, keyword }, '已保存归类规则')) setKeyword('')
  }
  return <>
    <Segmented<LedgerKind> value={kind} options={directions} onChange={v => { setKind(v); setTarget('') }} />
    <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void submit() }}>
      <input aria-label="关键词" className={field + ' w-full sm:w-auto sm:flex-1'} placeholder="关键词，如酒店" value={keyword}
        onChange={e => setKeyword(e.target.value)} />
      <select aria-label="目标分类" className={field + ' flex-1'} value={category} onChange={e => setTarget(e.target.value)}>
        {rows.map(c => <option key={c.id} value={c.name}>{c.name}</option>)}
      </select>
      <button className={primary} disabled={!keyword.trim() || !category || (!exists && rules.length >= 100)}>{exists ? '更新规则' : '添加规则'}</button>
    </form>
    {rules.length >= 100 && <p className="a-warn rounded-xl p-3">已达 100 条上限，可更新或删除已有规则。</p>}
    {!rules.length && <p className="a-surface-2 a-text-2 rounded-xl p-5 text-center leading-6">暂无规则。导入微信、支付宝、西柚等账单时，会优先按关键词自动归类。</p>}
    <div>{rules.map(rule => <div key={rule.id} className="a-border flex items-center gap-2 border-t py-2">
      <span className="a-text-2 text-xs">{rule.kind === 'income' ? '收入' : '支出'}</span>
      <span className="min-w-0 flex-1 break-all">{rule.keyword} → {rule.category}</span>
      <button className={action} aria-label={'删除规则' + rule.keyword}
        onClick={() => void save({ op: 'delete_rule', id: rule.id }, '已删除规则')}>删除</button>
    </div>)}</div>
  </>
}

export function LedgerConfigModal({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { busy, loading, configureLedger, error, clearError, load } = useDaily()
  const [tab, setTab] = useState<typeof tabs[number]>(tabs[0])
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function cancel() {
    if (busy || loading) return
    clearError()
    close()
  }
  const save: Save = async (input, message) => {
    setNotice('')
    const ok = await configureLedger(input)
    if (ok) setNotice(message)
    return ok
  }
  return <dialog aria-label="分类与预算" ref={dialog} onCancel={e => { e.preventDefault(); cancel() }}
    onClick={e => { if (e.target === e.currentTarget) cancel() }}
    className="m-auto mb-0 max-h-none w-full max-w-[560px] rounded-t-3xl bg-transparent p-0 backdrop:bg-black/35 sm:mb-auto sm:rounded-3xl">
    <div className="a-card a-text flex max-h-[93dvh] flex-col rounded-t-3xl px-4 pt-3 text-sm sm:rounded-3xl sm:px-6">
      <div className="flex items-center justify-between py-1">
        <h2 className="text-lg font-semibold">分类与预算</h2>
        <button aria-label="关闭" disabled={busy || loading} className={action} onClick={cancel}>{shellIcon('close','size-5')}</button>
      </div>
      <Segmented value={tab} disabled={busy || loading} options={tabs.map(value => ({ value, label: value }))}
        onChange={v => { setTab(v); setNotice(''); clearError() }} />
      {error ? <div className="mt-2 max-h-32 overflow-y-auto"><ErrorBox error={error} onRetry={() => void load()} /></div>
        : <p role="status" className="min-h-7 break-all py-1.5 text-xs" style={{ color: 'var(--a-ok-text)' }}>
          {busy ? '正在保存…' : loading ? '正在读取…' : notice}
        </p>}
      <div key={tab} onChangeCapture={clearError} className="min-h-0 overflow-y-auto overscroll-contain pb-3">
        <fieldset className="flex min-w-0 flex-col gap-3" disabled={busy || loading}>
          {tab === '分类管理' ? <Categories save={save} /> : tab === '月度预算' ? <Budgets save={save} /> : <Rules save={save} />}
        </fieldset>
      </div>
    </div>
  </dialog>
}
