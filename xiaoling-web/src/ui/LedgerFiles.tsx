import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  LEDGER_IMPORT_MAX_BYTES, isValidYmd, formatYuanFromCents as yuan, type LedgerColumnMap, type LedgerExportFormat,
  type LedgerExportInput, type LedgerExportResult, type LedgerExportScope, type LedgerImportInput, type LedgerImportPreview,
} from '@personal/assistant-daily/contract'
import { failure, useAssistantDailyStore as useDaily } from '../store/assistant-daily-store.ts'
import { BTN, ErrorBox } from './AssistantScheduleView.tsx'
import { readAssistantTheme } from './assistant-theme.ts'
import { HtmlSandboxPreview } from './HtmlSandboxPreview.tsx'

export type LedgerPanel = 'import' | 'export' | 'report'
const field = 'a-surface-2 a-text min-h-10 min-w-0 max-w-full rounded-xl px-2 text-sm'
const secondary = BTN + ' a-surface-2 a-hover'
const primary = BTN + ' a-primary'
const labels = { import: '导入账单', export: '导出账单', report: '可视化报表' }

function decode(file: LedgerExportResult) {
  return Uint8Array.from(atob(file.dataBase64), ch => ch.charCodeAt(0))
}
function download(file: LedgerExportResult) {
  const url = URL.createObjectURL(new Blob([decode(file)], { type: file.mimeType }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.fileName
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30000)
}

export function LedgerFiles({ initial, close }: { initial: LedgerPanel; close(message?: string): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [panel, setPanel] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof failure>>()
  const [success, setSuccess] = useState('')
  const [scope, setScope] = useState<LedgerExportScope>('month')
  const [format, setFormat] = useState<LedgerExportFormat>('xlsx')
  const [file, setFile] = useState<LedgerExportResult>()
  const { month, exportLedger } = useDaily()
  const [fromDate, setFrom] = useState(month + '-01')
  const [toDate, setTo] = useState(() => {
    const d = new Date(month + '-01')
    d.setUTCMonth(d.getUTCMonth()+1,0)
    return d.toISOString().slice(0,10)
  })
  const report = panel === 'report'
  const input = useMemo<LedgerExportInput>(() => ({
    format: report ? 'html' : format, scope, month, year: month.slice(0,4), fromDate, toDate,
  }), [report,format,scope,month,fromDate,toDate])
  const [fromDraft, setFromDraft] = useState(fromDate)
  const [toDraft, setToDraft] = useState(toDate)
  const invalid = scope === 'range' && (!isValidYmd(fromDraft) || !isValidYmd(toDraft) || fromDraft > toDraft)
  const pending = scope === 'range' && (fromDraft !== fromDate || toDraft !== toDate)
  const commitDates = useCallback(() => {
    if (!pending || invalid) return
    setFrom(fromDraft)
    setTo(toDraft)
  }, [pending, invalid, fromDraft, toDraft])
  useEffect(() => {
    if (!pending || invalid) return
    const timer = window.setTimeout(commitDates, 600)
    return () => window.clearTimeout(timer)
  }, [pending, invalid, commitDates])
  const [retry, setRetry] = useState(0)
  const html = useMemo(() => {
    if (!file) return ''
    const source = new TextDecoder().decode(decode(file))
    // srcdoc 的系统颜色偏好可能与晓灵手选主题不同。下载仍保留自动适配。
    return source.replace('@media(prefers-color-scheme:dark)', readAssistantTheme() === 'dark' ? '@media screen' : '@media not all')
  }, [file])
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    let active = true
    setSuccess('')
    setError(undefined)
    setFile(undefined)
    if (!report) return
    setBusy(true)
    void exportLedger(input).then(result => { if (active) setFile(result) })
      .catch(err => { if (active) setError(failure(err,'报表生成失败，请重试。')) })
      .finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  },[input,report,retry,exportLedger])
  async function save() {
    setError(undefined)
    setSuccess('')
    setBusy(true)
    try {
      const result = file ?? await exportLedger(input)
      download(result)
      setSuccess(`已发起下载 · ${result.entryCount} 笔`)
    } catch (err) { setError(failure(err,'下载失败，请重试。')) }
    finally { setBusy(false) }
  }
  function cancel() { if (!busy || report) close() }
  return <dialog ref={dialog} data-testid={`ledger-${panel}-modal`} aria-labelledby="ledger-modal-title"
    onCancel={e => { e.preventDefault(); cancel() }} onClick={e => { if (e.target === e.currentTarget) cancel() }}
    className={`m-auto max-h-none w-full rounded-2xl bg-transparent p-0 backdrop:bg-black/35 ${report ? 'max-w-[1140px]' : 'max-w-[590px]'}`}>
    <div className={`a-card a-text flex min-w-0 flex-col gap-3 overflow-y-auto rounded-2xl p-4 text-sm sm:p-5 ${report ? 'h-[96dvh]' : 'max-h-[92dvh]'}`}>
      <header className="flex items-center justify-between gap-2">
        <h2 id="ledger-modal-title" className="text-lg font-semibold">{labels[panel]}</h2>
        <button className={secondary} disabled={!report && busy} onClick={cancel}>关闭</button>
      </header>
      {panel === 'import' ? <ImportForm busy={busy} setBusy={setBusy} close={close} /> : <>
        <fieldset className="flex min-w-0 flex-wrap items-center gap-2">
          {!report && <select aria-label="导出格式" className={field} value={format} onChange={e => setFormat(e.target.value as LedgerExportFormat)}>
            <option value="xlsx">Excel 工作簿</option><option value="html">HTML 可视化报表</option><option value="csv">CSV 明细</option>
          </select>}
          <select className={field} aria-label="账单范围" value={scope} onChange={e => setScope(e.target.value as LedgerExportScope)}>
            <option value="month">当前月 · {month}</option><option value="year">{month.slice(0,4)} 全年</option>
            <option value="all">全部</option><option value="range">自定义范围</option>
          </select>
          {scope === 'range' && <div className="xl-ledger-range flex w-full min-w-0 items-center gap-1 sm:w-auto"
            onBlur={commitDates} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitDates() } }}>
            <input type="date" aria-label="开始日期" className={field + ' flex-1'} value={fromDraft} onChange={e => setFromDraft(e.target.value)} />
            至<input type="date" aria-label="结束日期" className={field + ' flex-1'} value={toDraft} onChange={e => setToDraft(e.target.value)} />
          </div>}
          {!report && format === 'html' && <button className={secondary} disabled={busy || pending || invalid} onClick={() => setPanel('report')}>站内预览</button>}
          <button className={primary} disabled={busy || pending || invalid || (report && !file)} onClick={() => void save()}>{report ? '下载 HTML' : '下载文件'}</button>
        </fieldset>
        {invalid && <p role="alert">请选择有效起止日期，开始日期不能晚于结束日期。</p>}
        {!pending && error && <ErrorBox error={error} onRetry={() => report ? setRetry(r => r+1) : void save()} />}
        {busy && <p role="status">正在生成账单…</p>}
        {success && <p role="status">{success}</p>}
        {!pending && html && <HtmlSandboxPreview report html={html} title="账单报表" />}
      </>}
    </div>
  </dialog>
}

const names = {
  date:'日期',amount:'金额',kind:'收支方向',category:'分类',subcategory:'二级分类',note:'备注',
  product:'商品',counterparty:'交易对方',status:'交易状态',
}
function read(file: File): Promise<LedgerImportInput> {
  return new Promise((resolve,reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve({ fileName:file.name, dataBase64:String(reader.result).split(',')[1] })
    reader.readAsDataURL(file)
  })
}
function ImportForm({busy,setBusy,close}: { busy:boolean; setBusy(b:boolean):void; close(message:string):void }) {
  const { previewLedgerImport,commitLedgerImport } = useDaily()
  const [source,setSource] = useState<LedgerImportInput>()
  const [preview,setPreview] = useState<LedgerImportPreview>()
  const [error,setError] = useState<ReturnType<typeof failure>>()
  const [map,setMap] = useState<LedgerColumnMap>({})
  const [dirty,setDirty] = useState(false)
  const [skip,setSkip] = useState(true)
  const [mapping,setMapping] = useState(false)
  async function inspect(file?: File, skipDuplicates = skip) {
    setBusy(true)
    setError(undefined)
    setDirty(true)
    try {
      if (file) {
        setPreview(undefined)
        setSource(undefined)
        if (!file.size || file.size > LEDGER_IMPORT_MAX_BYTES) {
          setError({ message:'请选择非空且不超过 5 MB 的文件。', detail:`${file.size} 字节` })
          return
        }
      }
      const next = file ? await read(file) : source
      if (!next) return
      setSource(next)
      const result = await previewLedgerImport({ ...next, columnMap: file ? undefined : map, skipDuplicates })
      setPreview(result)
      setMap(result.columnMap)
      setMapping(result.needsColumnMapping)
      setDirty(false)
    } catch (err) { setError(failure(err,'无法读取账单，请检查文件或列对应关系。')) }
    finally { setBusy(false) }
  }
  async function commit() {
    if (!source || dirty || !preview || preview.needsColumnMapping) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await commitLedgerImport({ ...source,columnMap:map,skipDuplicates:skip })
      close(`已导入 ${result.importedCount} 笔，跳过重复 ${result.skippedDuplicateCount} 笔、无效 ${result.skippedInvalidCount} 行。`)
    } catch (err) {
      setDirty(true)
      setMapping(true)
      setError(failure(err,'未能确认导入结果，请重新预览核对。'))
    } finally { setBusy(false) }
  }
  const count = preview ? preview.validCount - (skip ? preview.duplicateCount : 0) : 0
  return <fieldset className="flex min-w-0 flex-col gap-3" disabled={busy}>
    <p>支持微信支付、支付宝或通用账单（CSV / XLSX，最多 5 MB）</p>
    <label className={secondary+' cursor-pointer break-all focus-within:ring-2'}>
      {source ? '更换文件 · ' + source.fileName : '选择账单文件'}
      <input className="sr-only" aria-label="选择账单文件" type="file" accept=".csv,.xlsx"
        onChange={e => { const file = e.target.files?.[0]; if (file) void inspect(file); e.target.value = '' }} />
    </label>
    {busy && <p role="status">正在处理，请稍候…</p>}
    {error && <ErrorBox error={error} onRetry={source ? () => void inspect() : undefined} />}
    {preview && <>
      <p>{preview.detectedSource} · 第 {preview.headerRowIndex+1} 行为表头 · 共 {preview.totalRows} 行</p>
      <details open={mapping} onToggle={e => setMapping(e.currentTarget.open)}>
        <summary className="cursor-pointer font-medium">手动匹配列</summary>
        <p className="a-text-2 my-2 text-xs">日期和金额必选，每列只用一次。未选收支方向时，负数记支出，正数记收入。</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {(Object.keys(names) as (keyof LedgerColumnMap)[]).map(k => <label key={k} className="min-w-0 text-xs">{names[k]}
            <select aria-label={names[k]} className={field+' mt-1 block w-full'} value={map[k] ?? ''} onChange={e => {
              setMap({ ...map,[k]:e.target.value === '' ? null : Number(e.target.value) }); setDirty(true)
            }}>
              <option value="">未选择</option>
              {preview.headers.map((h,i) => <option key={i} value={i}>{i+1} · {h}</option>)}
            </select></label>)}
        </div>
      </details>
      {(dirty || mapping || preview.needsColumnMapping) && <button className={secondary} onClick={() => void inspect()}>重新预览</button>}
      {!dirty && !preview.needsColumnMapping && <>
        <label className="flex items-center gap-2"><input type="checkbox" checked={skip}
          onChange={e => { setSkip(e.target.checked); void inspect(undefined,e.target.checked) }} />自动跳过重复账目</label>
        <div className="a-surface-2 rounded-xl p-3" data-testid="ledger-import-summary">
          <p>有效 {preview.validCount} 笔 · 重复 {preview.duplicateCount} 笔 · 无效 {preview.skippedCount} 行</p>
          <p>待导入 {count} 笔 · 支出 ¥{yuan(preview.totalExpenseCents)} · 收入 ¥{yuan(preview.totalIncomeCents)}</p>
          {Object.entries(preview.skipReasons).map(([reason,n]) => <p key={reason} className="a-text-2 text-xs">{reason} · {n} 行</p>)}
        </div>
        <div className="max-h-[28dvh] overflow-y-auto text-xs">
          {preview.previewRows.map((r,i) => <div key={i} className="a-border border-b py-2">
            {r.entryDate}　{r.category} · {r.kind === 'expense' ? '支出' : '收入'} ¥{yuan(r.amountCents)}
            {r.duplicate && <span className="a-warn ml-2 rounded px-1">重复</span>}
            <p className="a-text-2 break-all">{r.note}</p>
          </div>)}
        </div>
        <button disabled={!count} className={primary} onClick={() => void commit()}>确认导入 {count} 笔</button>
      </>}
    </>}
  </fieldset>
}
