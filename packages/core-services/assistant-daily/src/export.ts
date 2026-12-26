import type ExcelJS from 'exceljs'
import {
  budgetRows, comparisonText, DailyInputError, formatYuanFromCents as yuan, type LedgerAnalyticsView, type LedgerEntryView,
  type LedgerExportInput, type LedgerExportResult, type LedgerKind, type LedgerSheet,
} from './contract.ts'

const columns = ['日期','类型','分类','金额','备注']
const direction = (kind: LedgerKind) => kind === 'expense' ? '支出' : '收入'
const money = (n: number) => (n < 0 ? '−¥' : '¥') + yuan(Math.abs(n))
const delta = (n: number | null) => n === null ? '—' : (n > 0 ? '+' : '') + money(n)
const detail = (r: LedgerEntryView) => [r.entryDate,direction(r.kind),r.category,r.amountCents/100,r.note]
const MIME = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv; charset=utf-8',
  html: 'text/html; charset=utf-8',
}
function csvCell(s: string) {
  const safe = /^[\s\uFEFF]*'*[=+\-@]/.test(s) ? "'" + s : s
  return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"','""') + '"' : safe
}
function csv(rows: LedgerEntryView[]) {
  return '\uFEFF' + columns.join(',') + '\r\n' + rows.map(r =>
    [r.entryDate,direction(r.kind),r.category,yuan(r.amountCents),r.note].map(csvCell).join(',') + '\r\n').join('')
}

function overview(a: LedgerAnalyticsView): LedgerSheet {
  return { name: '账单总览', columns: ['统计项目', a.periodLabel, '较上期变化'], rows: [
    ['记录笔数', a.expenseCount + a.incomeCount],
    ['总支出',a.totalExpenseCents/100,comparisonText(a,'expense')],
    ['总收入',a.totalIncomeCents/100,comparisonText(a,'income')],
    ['结余',a.balanceCents/100],['日均支出',a.dailyAverageCents/100,`共 ${a.effectiveDays} 天`],
    ...a.insights.map(s => ['花费诊断',s]), ...a.suggestions.map(s => ['后续建议',s]),
    ...(a.monthlySeries.length ? [['月份','支出','收入','结余'],...a.monthlySeries.map(p =>
      [p.period,p.expenseCents/100,p.incomeCents/100,(p.incomeCents-p.expenseCents)/100])] : []),
  ] }
}
function categories(a: LedgerAnalyticsView): LedgerSheet {
  return { name: '分类汇总', columns: ['类型','分类','金额','笔数','占比','较上期增减额'],
    rows: a.byCategory.map(c => [direction(c.kind),c.category,c.amountCents/100,c.count,c.ratio,c.deltaCents === null ? '—' : c.deltaCents/100]) }
}

function highlight(row: ExcelJS.Row, fill = 'FFD8EFEA') {
  row.height = 27
  row.eachCell({ includeEmpty: true }, cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }
    cell.font = { bold: true, color: { argb: 'FF11554F' } }
    cell.alignment = { vertical: 'middle', horizontal: 'center' }
  })
}
async function workbook(sheets: LedgerSheet[], a: LedgerAnalyticsView) {
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  book.creator = '晓灵'
  book.created = book.modified = new Date('2000-01-01T00:00:00Z')
  const currency = '¥#,##0.00'
  sheets.forEach((source,i) => {
    const sheet = book.addWorksheet(source.name, { views: [{ state: 'frozen', ySplit: 1 }], properties: { defaultRowHeight: 21 } })
    sheet.addRow(source.columns)
    sheet.addRows(source.rows)
    if (i > 0) sheet.autoFilter = { from: { row: 1,column: 1 }, to: { row: sheet.rowCount,column: source.columns.length } }
    if (i === 2) {
      const total = sheet.addRow(['合计',`${source.rows.length} 笔`,'收支合计',(a.totalExpenseCents+a.totalIncomeCents)/100,
        `支出 ${money(a.totalExpenseCents)} · 收入 ${money(a.totalIncomeCents)} · 结余 ${money(a.balanceCents)}`])
      highlight(total, 'FFE3EDF9')
    }
    sheet.eachRow((row,n) => {
      if (n === 1) { highlight(row); return }
      if (i === 0 && row.getCell(1).value === '月份') { highlight(row); return }
      if (i === 0 && ['花费诊断','后续建议'].includes(String(row.getCell(1).value))) {
        sheet.mergeCells(n,2,n,4)
        row.getCell(2).alignment = { wrapText:true, vertical:'middle' }
        row.height = 38
      }
      row.eachCell((cell,j) => {
        if (typeof cell.value === 'number' && !(i === 0 && n === 2 || i === 1 && j === 4)) {
          cell.numFmt = i === 2 ? '0.00' : i === 1 && j === 5 ? '0.0%' : currency
        }
      })
    })
    sheet.columns.forEach((col,j) => {
      let width = i === 0 ? [18,22,40,20][j] : 14
      if (i !== 0) col.eachCell?.(cell => {
        width = Math.max(width, Math.min(64, String(cell.value ?? '').replace(/[^\x00-\xff]/g,'xx').length+5))
      })
      col.width = width
    })
  })
  return Buffer.from(await book.xlsx.writeBuffer())
}

function escapeHtml(raw: string | number) {
  return String(raw).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
}
const style = `
*{box-sizing:border-box}body{margin:0;background:#f2f5f6;color:#173239;font:15px/1.65 system-ui,sans-serif;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
main{max-width:1000px;margin:auto;padding:24px}section{background:white;border:1px solid #dfe8ea;border-radius:20px;padding:24px;margin-bottom:16px}
h1,h2,h3,p{margin:0 0 10px}h1{font-size:24px}h2{font-size:18px}h3{font-size:14px;color:#087467;margin-top:16px}
.hero{background:#123f43;color:white;border:none}.hero small{color:#bfe6dd}.hero h1{margin:6px 0 20px}
.grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.box{padding:12px;background:#ffffff10;border-radius:12px}
strong{display:block;font-size:clamp(17px,2vw,23px)}small,.dim{font-size:12px;color:#537078}
.badge{display:inline-block;border-radius:8px;background:#ffffff14;padding:4px 9px;margin:12px 6px 0 0;font-size:12px}
ul,ol{margin:0;padding-left:20px}li{margin:6px 0}.warn{color:#a34819}.tag{border-left:3px solid #df8955;background:#fff4e9;padding:7px 12px;border-radius:5px;margin:6px 0}
.split{display:grid;grid-template-columns:1fr 1fr;gap:18px}.split h3{margin-top:0}
.line{display:flex;justify-content:space-between;gap:8px;align-items:center;margin:9px 0}.line b{flex-shrink:0}
.budget{break-inside:avoid;margin:14px 0}.budget svg{display:block;width:100%;height:9px}.track{flex:1;min-width:32px;height:9px}.cat{font-size:13px}.cat span{min-width:78px}.cat small{text-align:right;min-width:94px}
.chart{display:block;width:100%;height:154px;border-bottom:1px solid #bed3d4}.rank{padding:10px 12px;background:#f3f7f7;border-radius:10px}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}button{color:inherit;background:transparent;border:1px solid #c8d9dd;border-radius:24px;padding:7px 14px;cursor:pointer}
button[aria-pressed=true]{background:#11685e;border-color:#11685e;color:white}
table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:14px}td,th{text-align:left;border-bottom:1px solid #dfe8ea;padding:10px 4px;white-space:pre-wrap}
th{color:#537078}td:nth-child(4){font-weight:600}th:last-child{width:32%}th:nth-child(2),th:nth-child(3){width:12%}
@media(max-width:680px){main{padding:10px}section{padding:15px;border-radius:15px}.grid{grid-template-columns:1fr 1fr;gap:6px}.split{grid-template-columns:1fr;gap:12px}.box{padding:9px}h1{font-size:20px}
table,tbody{display:block}thead{display:none}tr:not([hidden]){display:grid;grid-template-columns:1fr auto auto;gap:2px 8px;border-bottom:1px solid #dfe8ea;padding:8px 0}td{padding:0;border:none}td:first-child{grid-column:1/-1;font-size:12px;color:#537078}td:last-child{grid-column:1/-1}}
@media(prefers-color-scheme:dark){body{color:#def0ef;background:#112127}section,.rank{background:#1b3137;border-color:#365157}.tag{background:#493427}.warn{color:#ffc599}small,.dim,th,h3,td:first-child{color:#aed6cd}}
@media print{body,section,.hero,.rank{background:white;color:#142b30}.hero small,.warn{color:#173239}section{break-inside:avoid}section:last-child{break-inside:auto}tr{break-inside:avoid}.filters,#count{display:none}tr[hidden]{display:table-row}main{padding:0}*{print-color-adjust:exact}}`
const script = `
const filters = {kind:'',category:''};
const rows = document.querySelectorAll('tbody tr');
document.querySelectorAll('.filters').forEach(group => group.addEventListener('click', e => {
  if(e.target.tagName!=='BUTTON')return;
  filters[group.dataset.group]=e.target.value;
  group.querySelectorAll('button').forEach(b=>b.setAttribute('aria-pressed',String(b===e.target)));
  let count=0;
  rows.forEach(row=>{
    row.hidden=Object.keys(filters).some(key=>filters[key] && filters[key]!==row.dataset[key]);
    if(!row.hidden)count++;
  });
  document.getElementById('count').textContent='已显示 '+count+' 笔';
}));`

function trend(a: LedgerAnalyticsView) {
  const data = a.dailySeries.length ? a.dailySeries : a.monthlySeries
  const max = data.reduce((n,d) => Math.max(n,d.expenseCents,d.incomeCents),1)
  const bars = data.map((d,i) => [d.expenseCents,d.incomeCents].map((n,j) => {
    const h = n/max*94
    return `<rect x="${i*10+1+j*4}" y="${100-h}" height="${h}" width="3.6" fill="${j ? '#21a795':'#e58a53'}"><title>${escapeHtml(d.period)} ${j ? '收入':'支出'} ${money(n)}</title></rect>`
  }).join('')).join('')
  return `<p class="dim">橙色为支出 · 绿色为收入</p><svg class="chart" role="img" aria-label="收支走势" viewBox="0 0 ${data.length*10} 100" preserveAspectRatio="none">${bars}</svg>
  <div class="line dim"><span>${escapeHtml(data[0].period)}</span><span>${escapeHtml(data.at(-1)!.period)}</span></div>`
}
function budgetHtml(a: LedgerAnalyticsView) {
  const rows = budgetRows(a.budgets)
  if (!rows.length) return ''
  return `<section><h2>预算执行进度 · ${escapeHtml(a.budgets!.month)} 全月</h2>${rows.map(b => {
    const percent = Math.round(b.ratio * 1000) / 10
    const status = (b.overBudget ? '超支 ' : b.warning ? '预警 · 剩余 ' : '剩余 ') + money(Math.abs(b.remainingCents))
    const color = b.overBudget ? '#d44d48' : b.warning ? '#df8955' : '#21a795'
    return `<div class="budget"><div class="line"><span>${escapeHtml(b.category || '总支出')} · ${escapeHtml(percent)}%<br>
      ${escapeHtml(money(b.spentCents))} / ${escapeHtml(money(b.amountCents))}</span><span>${escapeHtml(status)}</span></div>
      <svg aria-hidden="true"><rect width="100%" height="9" rx="4" fill="#e1ecee"/>
      <rect width="${escapeHtml(Math.min(100, percent))}%" height="9" rx="4" fill="${escapeHtml(color)}"/></svg></div>`
  }).join('')}</section>`
}

function html(a: LedgerAnalyticsView, rows: LedgerEntryView[], advice: readonly string[]) {
  const esc = escapeHtml
  const list = (items: readonly string[]) => items.map(s => `<li>${esc(s)}</li>`).join('')
  const filter = (key: string, labels: string[]) => `<div class="filters" data-group="${key}"><button value="" aria-pressed="true">全部${key === 'kind' ? '收支' : '分类'}</button>${labels.map(s => `<button value="${esc(s)}" aria-pressed="false">${esc(s)}</button>`).join('')}</div>`
  const title = `晓灵账单 · ${esc(a.periodLabel)}`
  const empty = '<p class="dim">所选范围暂无记录</p>'
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'">
<title>${title}</title><style>${style}</style></head><body><main>
<section class="hero"><small>收支总览　/　${rows.length} 笔 · ${a.effectiveDays} 天</small><h1>${title}</h1>
<div class="grid">${['总支出','总收入','结余','日均支出'].map((label,i) => `<div class="box"><small>${label}</small><strong>${money([a.totalExpenseCents,a.totalIncomeCents,a.balanceCents,a.dailyAverageCents][i])}</strong></div>`).join('')}</div>
<span class="badge">支出 · ${esc(comparisonText(a,'expense'))}</span>${a.previous ? `<span class="badge">收入 · ${esc(comparisonText(a,'income'))}</span>` : ''}</section>
${budgetHtml(a)}
<section><h2>花费诊断与后续建议</h2><div class="split"><div><h3 class="warn">哪些地方花多了</h3>
${a.insights.map(s => `<p class="tag">${esc(s)}</p>`).join('') || empty}</div><div><h3>下期花费建议</h3><ul>${list(a.suggestions)}</ul>${a.suggestions.length ? '' : empty}</div></div>
${advice.length ? `<h3>晓灵补充建议</h3><ol>${list(advice)}</ol>` : ''}</section>
<section><h2>分类占比</h2><p class="dim">按支出、收入分别计算 · 右侧为较上期增减</p>
${a.byCategory.map(c => `<div class="line cat"><span>${direction(c.kind)} · ${esc(c.category)}<br>${money(c.amountCents)}</span><svg class="track"><rect width="100%" height="9" rx="4" fill="#e1ecee"/><rect width="${100*c.ratio}%" height="9" rx="4" fill="${c.kind === 'income' ? '#21a795':'#e58a53'}"/></svg><small>${(c.ratio*100).toFixed(1)}% · ${c.count} 笔<br>${delta(c.deltaCents)}</small></div>`).join('') || empty}</section>
<section><h2>消费走势 · ${a.dailySeries.length ? '每日':'每月'}</h2>${rows.length ? trend(a) : empty}
${a.highestDay ? `<p>支出最高日　${esc(a.highestDay.period)} · ${money(a.highestDay.expenseCents)}</p>` : ''}
${a.frequentCategory ? `<p>最常花在　${esc(a.frequentCategory.category)} · ${a.frequentCategory.count} 笔</p>` : ''}</section>
<section><h2>大额消费 Top 5</h2>${a.topExpenses.map((r,i) => `<div class="line rank"><span>${i+1}　${esc(r.category)} · ${esc(r.note)}<br><small>${esc(r.entryDate)}</small></span><b>${money(r.amountCents)}</b></div>`).join('') || '暂无支出'}</section>
<section><h2>收支明细</h2>${filter('kind',['支出','收入'])}${filter('category',[...new Set(rows.map(r=>r.category))])}
<small id="count" aria-live="polite">已显示 ${rows.length} 笔</small><table><thead><tr>${columns.map(s=>`<th>${s}</th>`).join('')}</tr></thead><tbody>
${rows.map(r=>`<tr data-kind="${direction(r.kind)}" data-category="${esc(r.category)}"><td>${esc(r.entryDate)}</td><td>${direction(r.kind)}</td><td>${esc(r.category)}</td><td>${money(r.amountCents)}</td><td>${esc(r.note)}</td></tr>`).join('')}
</tbody></table></section></main><script>${script}</script></body></html>`
}

export async function renderLedger(input: LedgerExportInput, a: LedgerAnalyticsView, rows: LedgerEntryView[], onSheets?: (sheets: LedgerSheet[]) => void): Promise<LedgerExportResult> {
  const { format, advice = [] } = input
  if (!Array.isArray(advice) || advice.length > 6 || advice.some(s => typeof s !== 'string' || [...s].length > 200)) throw new DailyInputError('补充建议最多 6 条，每条最多 200 字。')
  let bytes: Buffer
  if (format === 'html') bytes = Buffer.from(html(a,rows,advice))
  else if (format === 'xlsx' || format === 'csv') {
    const sheets = format === 'xlsx' ? [overview(a), categories(a)] : []
    if (onSheets || format === 'xlsx') sheets.push({ name:'收支明细', columns, rows: rows.map(detail) })
    onSheets?.(sheets)
    bytes = format === 'xlsx' ? await workbook(sheets,a) : Buffer.from(csv(rows))
  } else throw new DailyInputError('请选择导出格式。')
  return { fileName: `晓灵账单_${a.periodLabel}.${format}`, mimeType: MIME[format], format, entryCount: rows.length,
    ...(a.previous && { expenseComparison: '支出' + comparisonText(a, 'expense') + '。' }),
    totalExpenseCents: a.totalExpenseCents, totalIncomeCents: a.totalIncomeCents, balanceCents: a.balanceCents, dataBase64: bytes.toString('base64') }
}
