import type { DatabaseSync } from 'node:sqlite'
import type ExcelJS from 'exceljs'
import {
  DailyInputError, type LedgerSettingsPort, type LedgerRule, isValidYmd, LEDGER_IMPORT_MAX_BYTES, parseAmountToCents,
  type LedgerColumnMap, type LedgerImportInput, type LedgerImportPreview, type LedgerImportRow, type LedgerKind,
} from './contract.ts'

const aliases = {
  date: ['日期','时间','交易时间','消费日期','记账日期','创建时间','交易日期','date','time'],
  kind: ['收/支','收支','收支类型','账单类型','方向','类型','type'],
  category: ['分类','一级分类','类别','交易分类','交易类型','大类','category'],
  subcategory: ['二级分类','子分类','小类','subcategory'],
  amount: ['金额','金额(元)','交易金额','交易金额(元)','amount'],
  note: ['备注','说明','描述','摘要','note','remark'],
  status: ['交易状态','当前状态','状态','status'],
  counterparty: ['交易对方','对方','商户名称'],
  product: ['商品说明','商品','商品名称'],
}
type Key = keyof LedgerColumnMap
const keys = Object.keys(aliases) as Key[]
const normalized = (s: string) => s.normalize('NFKC').replace(/\s/g,'').toLowerCase()

function csv(bytes: Buffer) {
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { text = new TextDecoder('gb18030', { fatal: true }).decode(bytes) }
  const lines: string[][] = []
  let row: string[] = [], field = '', quoted = false
  function push() {
    row.push(field.trim())
    if (row.length > 1024 || lines.length > 150000) throw new DailyInputError('行列过多，请拆分后导入。')
    field = ''
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') field += ch
      else if (text[i+1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && !field.trim()) quoted = true
    else if (ch === ',') push()
    else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i+1] === '\n') i++
      push()
      lines.push(row)
      row = []
    } else field += ch
  }
  if (quoted) throw new DailyInputError('CSV 引号没有闭合。')
  if (row.length || field || text.endsWith('"')) { push(); lines.push(row) }
  return lines
}

function valueOf(v: ExcelJS.CellValue | undefined): string {
  if (v instanceof Date) return v.toISOString().slice(0,10)
  if (v && typeof v === 'object') {
    if ('richText' in v) return v.richText.map(part => part.text).join('').trim()
    if ('result' in v) return valueOf(v.result)
    if ('text' in v) return v.text.trim()
    return ''
  }
  return String(v ?? '').trim()
}

// 在交给 ExcelJS 展开之前限制压缩包声明的总解压体积。
function checkWorkbook(bytes: Buffer) {
  const end = bytes.lastIndexOf(Buffer.from([80,75,5,6]))
  if (end < 0) throw new DailyInputError('无法读取工作簿，请确认文件是未加密的 .xlsx。')
  let size = 0, pos = bytes.readUInt32LE(end + 16)
  for (let n = bytes.readUInt16LE(end + 10); n > 0; n--) {
    if (bytes.readUInt32LE(pos) !== 0x02014b50) throw new DailyInputError('工作簿结构异常。')
    size += bytes.readUInt32LE(pos + 24)
    if (size > 96 * 1024 * 1024) throw new DailyInputError('工作簿展开后过大，请拆分后导入。')
    pos += 46 + bytes.readUInt16LE(pos+28) + bytes.readUInt16LE(pos+30) + bytes.readUInt16LE(pos+32)
  }
}
async function xlsx(bytes: Buffer) {
  checkWorkbook(bytes)
  const { default: Excel } = await import('exceljs')
  const book = new Excel.Workbook()
  await book.xlsx.load(Uint8Array.from(bytes).buffer)
  // 本产品三表导出的前两张是汇总，回读时直接选明细。
  const sheets = book.worksheets
  const own = sheets[0]?.name === '账单总览' && sheets[1]?.name === '分类汇总' && sheets[2]?.name === '收支明细'
  for (const sheet of own ? [sheets[2]] : sheets) {
    if (!sheet.actualRowCount) continue
    if (sheet.rowCount > 150000 || sheet.columnCount > 1024) throw new DailyInputError('行列过多，请拆分后导入。')
    const lines: string[][] = []
    sheet.eachRow({ includeEmpty: true }, row => {
      const cells: string[] = []
      row.eachCell((cell,i) => { cells[i-1] = valueOf(cell.value) })
      lines.push(Array.from(cells, v => v ?? ''))
    })
    if (lines.some(line => line.some(Boolean))) return lines
  }
  return []
}

function parseDate(s: string) {
  const match = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:$|[T\s])/.exec(s)
  if (match) return match[1] + '-' + match[2].padStart(2,'0') + '-' + match[3].padStart(2,'0')
  if (/^\d{8}$/.test(s)) return s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6)
  if (/^\d{1,7}(\.\d+)?$/.test(s) && +s > 0 && +s < 2958466) {
    return new Date((Math.floor(+s) - 25569) * 86400000).toISOString().slice(0,10)
  }
  return ''
}
const rules: Record<LedgerKind, [string, RegExp][]> = {
  expense: [
    ['餐饮', /餐|外卖|饮|食品|零食|咖啡|奶茶|水果|生鲜|早餐|午饭|晚饭|美食|超市买菜|粮油/],
    ['交通', /交通|公交|地铁|打车|出行|车费|加油|停车|铁路|机票|滴滴|骑行|汽车|高速/],
    ['居家', /家居|住房|房租|物业|水电|燃气|通讯|通信|话费|宽带|生活缴费|装修|家电/],
    ['医疗', /药|医疗|医院|健康|门诊/], ['娱乐', /娱乐|休闲|游戏|电影|旅游|旅行|运动|健身|酒店/],
    ['人情', /红包|人情|礼物|礼金|亲友|捐赠/], ['学习', /教育|培训|学习|书|课程|文具|学费/],
    ['购物', /购物|百货|服饰|衣|鞋|日用|数码|超市|电商|美妆|淘宝|京东|网购/],
  ],
  income: [['奖金',/奖金|年终|绩效/],['工资',/工资|薪|劳务/],['报销',/报销/],['理财',/理财|收益|利息|分红|投资/],['人情',/人情|红包|礼金|亲友/]],
}

type ImportConfig = { categories: Record<LedgerKind, Set<string>>; custom: LedgerRule[] }
function parseRow(line: string[], map: LedgerColumnMap, ownCsv: boolean, config: ImportConfig): Required<LedgerImportRow> | string {
  const get = (key: Key) => line[map[key] ?? -1]?.trim() ?? ''
  if (!line.some(Boolean)) return '空行'
  if (/^(?:合计|总计|小计|共计)/.test(line.find(Boolean) ?? '')) return '合计行'
  const direction = normalized(get('kind'))
  if (/交易关闭|已全额退款|全额退款|已退款|交易失败|已撤销|支付失败|不计收支|中性交易/.test(get('status') + direction + get('category'))) return '非收支或已关闭'
  if (/^(?:账户)?转账/.test(get('category')) || /^转账/.test(direction)) return '转账'
  const entryDate = parseDate(get('date'))
  if (!isValidYmd(entryDate)) return '日期无效'
  const raw = get('amount').normalize('NFKC').replace(/[¥,\s]/g,'')
  let kind: LedgerKind
  if (map.kind == null) kind = raw.startsWith('-') ? 'expense' : 'income'
  else if (['支出','支','expense','out','付款','消费'].includes(direction)) kind = 'expense'
  else if (['收入','收','income','in','收款'].includes(direction)) kind = 'income'
  else return '非收支或方向不明'
  let amountCents: number
  try { amountCents = parseAmountToCents(raw.replace(/^[+-]/,'')) }
  catch { return '金额无效' }
  const unique = (items: string[]) => [...new Set(items.filter(t => t && t !== '/'))]
  const restore = (value: string) => ownCsv ? value.replace(/^'(?='*[=+\-@])/, '') : value
  const labels = unique([restore(get('category')), get('subcategory')])
  const details = map.counterparty != null || map.product != null
    ? unique([get('counterparty'),get('product'),get('note')]) : [get('note')]
  const allowed = config.categories[kind]
  const fields = [...labels, ...details]
  const match = config.custom.find(rule => rule.kind === kind && fields.some(field => field.includes(rule.keyword)))
  const candidate = match?.category ?? labels.find(label => allowed.has(label)) ??
    rules[kind].find(([, pattern]) => pattern.test(labels.join(' ')))?.[0] ??
    (map.product != null || map.counterparty != null ? rules[kind].find(([,pattern]) => pattern.test(details.join(' ')))?.[0] : undefined) ?? '其他'
  const category = allowed.has(candidate) ? candidate : '其他'
  let note = restore(details.join(' · '))
  const prefix = labels.filter(label => label !== category && !note.includes('[' + label + ']')).map(label => '[' + label + ']').join(' ')
  if (prefix) note = (prefix + ' ' + note).trim()
  if (note.includes('\0') || [...note].length > 200) return '备注含异常字符或超过 200 字'
  return { kind, category, amountCents, entryDate, note, duplicate: false }
}

export async function readImport(input: LedgerImportInput) {
  if (!input || typeof input.fileName !== 'string' || !/\.(csv|xlsx)$/i.test(input.fileName)) throw new DailyInputError('请选择 CSV 或 XLSX 文件。')
  const { dataBase64, columnMap, skipDuplicates } = input
  if (typeof dataBase64 !== 'string' || !dataBase64 || dataBase64.length > Math.ceil(LEDGER_IMPORT_MAX_BYTES/3)*4)
    throw new DailyInputError('文件不能为空或超过 5 MB。')
  const bytes = Buffer.from(dataBase64,'base64')
  if (bytes.length > LEDGER_IMPORT_MAX_BYTES || bytes.toString('base64') !== dataBase64) throw new DailyInputError('文件超过 5 MB 或编码无效。')
  if (skipDuplicates !== undefined && typeof skipDuplicates !== 'boolean') throw new DailyInputError('请选择去重方式。')
  let lines: string[][]
  try { lines = /\.csv$/i.test(input.fileName) ? csv(bytes) : await xlsx(bytes) }
  catch (err) { if (err instanceof DailyInputError) throw err; throw new DailyInputError('无法读取文件，请检查格式、编码或加密设置。') }
  let headerRowIndex = -1, score = -1, map: LedgerColumnMap = {}
  lines.slice(0,30).forEach((line,i) => {
    if (!line.some(Boolean)) return
    const heads = line.map(normalized)
    const candidate: LedgerColumnMap = {}
    for (const k of keys) {
      const col = aliases[k].map(alias => heads.indexOf(alias)).find(n => n >= 0)
      if (col !== undefined) candidate[k] = col
    }
    const weight = Object.keys(candidate).length + (candidate.date != null ? 5 : 0) + (candidate.amount != null ? 5 : 0) + (line.length > 1 ? 1 : 0)
    if (weight > score) { score = weight; headerRowIndex = i; map = candidate }
  })
  if (headerRowIndex < 0) throw new DailyInputError('没有读到表头。')
  const headers = lines[headerRowIndex].map((h,i) => h || `第 ${i+1} 列`)
  if (columnMap !== undefined) {
    if (!columnMap || typeof columnMap !== 'object' || Array.isArray(columnMap)) throw new DailyInputError('列映射无效。')
    for (const [name, index] of Object.entries(columnMap)) {
      if (!keys.includes(name as Key) || (index !== null && (!Number.isInteger(index) || index < 0 || index >= headers.length))) throw new DailyInputError('列映射无效。')
      map[name as Key] = index
    }
  }
  const cols = Object.values(map).filter(index => index != null)
  const needsColumnMapping = map.amount == null || map.date == null || new Set(cols).size !== cols.length
  const title = lines.slice(0,headerRowIndex+1).flat().join('|')
  const data = lines.slice(headerRowIndex+1)
  const preview: LedgerImportPreview = {
    headers, headerRowIndex, detectedSource: /微信支付|微信账单|当前状态.*交易单号/.test(title) ? '微信支付' : /支付宝|交易分类.*交易对方/.test(title) ? '支付宝' : '通用账单',
    columnMap: map, needsColumnMapping, totalRows: data.length, validCount: 0, skippedCount: 0, duplicateCount: 0,
    totalExpenseCents: 0, totalIncomeCents: 0, skipReasons: {}, previewRows: [],
  }
  return (port: LedgerSettingsPort) => {
    const config: ImportConfig = { categories: { income: new Set(), expense: new Set() }, custom: port.listRules() }
    for (const c of port.listCategories()) config.categories[c.kind].add(c.name)
    const rows: LedgerImportRow[] = []
    const ownCsv = /^晓灵账单_.*\.csv$/i.test(input.fileName) && headers.join(',') === '日期,类型,分类,金额,备注'
    if (!needsColumnMapping) for (const line of data) {
      const item = parseRow(line,map,ownCsv,config)
      if (typeof item === 'string') {
        preview.skippedCount++
        preview.skipReasons[item] = (preview.skipReasons[item] ?? 0) + 1
      } else rows.push(item)
    }
    preview.validCount = rows.length
    return { rows, preview, skip: skipDuplicates !== false }
  }
}

export function markDuplicates(db: DatabaseSync, parsed: ReturnType<Awaited<ReturnType<typeof readImport>>>) {
  const { rows, preview, skip } = parsed
  const key = (row: Pick<LedgerImportRow, 'entryDate'|'kind'|'amountCents'|'category'|'note'>) =>
    JSON.stringify([row.entryDate,row.kind,row.amountCents,row.category,row.note])
  const seen = new Set<string>()
  if (rows.length) {
    let low = rows[0].entryDate, high = low
    for (const {entryDate} of rows) {
      if (entryDate < low) low = entryDate
      if (entryDate > high) high = entryDate
    }
    for (const old of db.prepare('SELECT entry_date AS entryDate, kind, amount_cents AS amountCents, category, note FROM ledger_entries WHERE entry_date BETWEEN ? AND ?').iterate(low,high)) {
      seen.add(key(old as unknown as LedgerImportRow))
    }
  }
  for (const item of rows) {
    const id = key(item)
    item.duplicate = seen.has(id)
    seen.add(id)
    if (item.duplicate) preview.duplicateCount++
    if (!skip || !item.duplicate) preview[item.kind === 'expense' ? 'totalExpenseCents' : 'totalIncomeCents'] += item.amountCents
  }
  preview.previewRows = rows.slice(0,15)
  return preview
}
