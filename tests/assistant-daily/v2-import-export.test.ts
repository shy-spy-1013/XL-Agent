import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { createAssistantTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { buildAssistantSystemPrompt, buildBackgroundTaskSystemPrompt } from '../../packages/bundles/assistant/src/prompt.ts'
import { AssistantDailyService, formatLedgerTemplateText, LEDGER_IMPORT_MAX_BYTES } from '../../packages/core-services/assistant-daily/src/index.ts'
import { FRIEND_BUS_ENDPOINTS } from '../../packages/core-services/friend-mode/src/contract.ts'
import type { EventBusService } from '../../packages/core-services/event-bus/src/service.ts'

interface TestSheet {
  name: string
  views: { state:string }[]
  autoFilter?: unknown
  addRow(values: unknown[]): void
  getCell(address:string): { value:unknown; numFmt:string }
  lastRow?: { getCell(index:number): { value:unknown } }
}
const Excel = createRequire(new URL('../../packages/core-services/assistant-daily/package.json',import.meta.url))('exceljs') as {
  Workbook: new () => {
    worksheets: TestSheet[]
    addWorksheet(name: string): TestSheet
    xlsx: {load(data: ArrayBuffer): Promise<unknown>; writeBuffer(): Promise<ArrayBuffer>}
  }
}
const cleanup: (()=>unknown)[] = []
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn() })
function temp() {
  const home = mkdtempSync(join(tmpdir(),'ledger-v2-'))
  cleanup.push(()=>rmSync(home,{recursive:true,force:true}))
  return home
}
function service(dbPath = ':memory:') {
  const daily = new AssistantDailyService({dbPath})
  cleanup.push(()=>daily.close())
  return daily
}
const period = { scope:'month',month:'2024-02' } as const
const csv = (text:string) => ({fileName:'明细.csv',dataBase64:Buffer.from(text).toString('base64')})
function fixture() {
  const daily = service()
  const add = (entryDate:string,amountCents:number,category='餐饮',note='') =>
    daily.createLedger({entryDate,amountCents,category,note,kind:category==='工资'?'income':'expense'})
  add('2023-12-31',10000)
  add('2024-01-01',10000)
  add('2024-01-31',50000,'工资')
  add('2024-02-18',100000,'工资')
  for (let i=1;i<=8;i++) add('2024-02-0'+i,2500)
  add('2024-02-09',9000,'交通','<script>alert(1)</script>')
  return daily
}

it('闰月日均、当期与上期、亮点、无数据、全年和逐日补零；诊断均有数字',()=>{
  const daily = fixture()
  const a = daily.analyzeLedger(period)
  expect(a).toMatchObject({effectiveDays:29,dailyAverageCents:1000,totalExpenseCents:29000,expenseCount:9,incomeCount:1,
    previous:{label:'2024-01',totalExpenseCents:10000,expenseDeltaCents:19000,expenseChangePercent:190,incomeChangePercent:100},
    highestDay:{period:'2024-02-09',expenseCents:9000},frequentCategory:{category:'餐饮',count:8}})
  expect(a.dailySeries).toHaveLength(29)
  expect(a.dailySeries[28].expenseCents).toBe(0)
  expect(a.topExpenses.map(r=>r.amountCents)).toEqual([9000,2500,2500,2500,2500])
  expect(a.byCategory.find(c=>c.category==='餐饮')?.deltaCents).toBe(10000)
  for (const s of [...a.insights,...a.suggestions]) expect(s).toMatch(/\d/)
  for (const label of ['支出集中','多花 ¥100.00','大额单笔','高频','结余率 71%']) expect(a.insights.join('')).toContain(label)
  const text = formatLedgerTemplateText(a)
  for (const label of ['晓灵账单','日均支出 ¥10.00','较上月','支出分类 Top 3','单笔支出 Top 3','花费诊断与建议']) expect(text).toContain(label)
  expect(text).not.toContain('<script>')
  const year = daily.analyzeLedger({scope:'year',year:2024})
  expect(year).toMatchObject({effectiveDays:366,previous:{totalExpenseCents:10000,expenseChangePercent:290,incomeChangePercent:null}})
  expect(year.monthlySeries).toHaveLength(12)
  expect(year.monthlySeries[1].incomeCents).toBe(100000)
  expect(daily.analyzeLedger({month:'2023-12'}).previous).toBeNull()
  expect(daily.analyzeLedger({month:'2022-12'}).highestDay).toBeNull()
  expect(daily.analyzeLedger({scope:'range',fromDate:'2024-01-31',toDate:'2024-02-01'}).monthlySeries).toHaveLength(2)
  expect(daily.analyzeLedger({...period,kind:'expense'}).suggestions.join('')).toContain('日均')
})

it('ExcelJS 读回三表、环比、冻结、金额、明细合计、全年小计，原样回导',async()=>{
  const daily=fixture()
  const file=await daily.exportLedger({...period,format:'xlsx'})
  expect(file.fileName).toBe('晓灵账单_2024-02.xlsx')
  const book=new Excel.Workbook()
  await book.xlsx.load(Uint8Array.from(Buffer.from(file.dataBase64,'base64')).buffer)
  expect(book.worksheets.map(s=>s.name)).toEqual(['账单总览','分类汇总','收支明细'])
  const [summary,group,detail]=book.worksheets
  expect(summary.getCell('C3').value).toContain('较上月 +190.00')
  expect(group.getCell('F2').value).toBe(500)
  expect(group.getCell('E2').numFmt).toBe('0.0%')
  expect(detail.getCell('D2').value).toBe(1000)
  expect(detail.getCell('D2').numFmt).toBe('0.00')
  expect(detail.views[0].state).toBe('frozen')
  expect(detail.autoFilter).toBeTruthy()
  expect(detail.getCell('A12').value).toBe('合计')
  expect(detail.getCell('D12').value).toBe(1290)
  expect(await daily.previewImport(file)).toMatchObject({duplicateCount:10,skippedCount:1})
  const yearly=await daily.exportLedger({scope:'year',year:2024,format:'xlsx'})
  const report = new Excel.Workbook()
  await report.xlsx.load(Uint8Array.from(Buffer.from(yearly.dataBase64,'base64')).buffer)
  expect(report.worksheets[0].lastRow?.getCell(1).value).toBe('2024-12')
})

it('HTML 六板块、筛选和双重转义，建议限长、筛选范围校验',async()=>{
  const daily=fixture()
  const file=await daily.exportLedger({...period,format:'html',advice:['</script><img src=x onerror="attack()"> &']})
  const html=Buffer.from(file.dataBase64,'base64').toString()
  expect(html.match(/<section\b/g)).toHaveLength(6)
  for (const s of ['花费诊断','晓灵补充建议','<svg','data-group','addEventListener','@media print','&lt;script&gt;alert','&lt;/script&gt;&lt;img','&quot;attack()&quot;','&amp;']) expect(html).toContain(s)
  expect(html).not.toMatch(/<img|<script>alert|https?:\/\//)
  await expect(daily.exportLedger({...period,format:'html',advice:Array(7).fill('a')})).rejects.toThrow('6 条')
  await expect(daily.exportLedger({...period,format:'html',advice:['a'.repeat(201)]})).rejects.toThrow('200')
  await expect(daily.exportLedger({scope:'range',format:'html'})).rejects.toThrow('日期')
})

it('CSV 含 BOM、换行引号、金额精度和公式防护',async()=>{
  const daily=service()
  for(const note of ['=cmd','-cmd','@cmd','+cmd','含,"引号"\n换行']) daily.createLedger({category:'购物',kind:'expense',note,amountCents:120})
  const file=await daily.exportLedger({scope:'all',format:'csv'})
  const text=Buffer.from(file.dataBase64,'base64').toString()
  expect(text.startsWith('\uFEFF日期,类型,分类,金额,备注\r\n')).toBe(true)
  expect(text).toContain('1.20,"含,""引号""\n换行"')
  for (const c of '=+-@') expect(text).toContain(",'"+c+"cmd")
  expect((await daily.previewImport(file)).duplicateCount).toBe(5)
  expect((await daily.previewImport(file)).previewRows[0].note).toBe('含,"引号"\n换行')
})
it('微信支付跳 16 行说明、合并商家与商品，过滤转账、退款、空行与汇总',async()=>{
  const input=csv('微信支付账单\n'.repeat(16)+'交易时间,交易类型,交易对方,商品,收/支,金额(元),当前状态,备注\n'+
    '2024/2/1 10:02:00,商户消费,地铁,车票,支出,"¥1,234.50",支付成功,/\n'+
    ['转账,甲,乙,支出,8,成功','消费,甲,乙,/,3,完成','消费,甲,乙,不计收支,4,成功','消费,甲,乙,收入,1,已全额退款','消费,甲,乙,支出,1,交易关闭']
    .map(t=>'2024-02-01,'+t).join('\n')+'\n\n合计,7')
  const p=await service().previewImport(input)
  expect(p).toMatchObject({headerRowIndex:16,detectedSource:'微信支付',validCount:1,skippedCount:7,totalExpenseCents:123450})
  expect(p.previewRows[0]).toMatchObject({entryDate:'2024-02-01',category:'交通',note:'[商户消费] 地铁 · 车票'})
})
it('支付宝 GB18030 回退，前导说明和细分类',async()=>{
  const raw=Buffer.from('1qe4trGmvbvS18P3z7gKvbvS18qxvOQsvbvS17fWwOAsvbvS17bUt70syczGt8u1w/csytUv1qcsvfC27qOo1KqjqSy9u9LX17TMrAoyMDI0LTAyLTIwIDExOjU1OjAwLLLN0vvDwMqzLNChteoszueyzSzWp7P2LDEyLjMwLL270tezybmm','base64')
  const p=await service().previewImport({fileName:'支付宝.csv',dataBase64:Buffer.concat([Buffer.from('intro\n'.repeat(23)),raw]).toString('base64')})
  expect(p).toMatchObject({headerRowIndex:24,detectedSource:'支付宝',totalExpenseCents:1230})
  expect(p.previewRows[0]).toMatchObject({category:'餐饮',note:'[餐饮美食] 小店 · 午餐'})
})
it('XLSX 空表、日期、公式结果与富文本，保留原词，重复前缀不再追加',async()=>{
  const book=new Excel.Workbook()
  book.addWorksheet('空')
  const sheet=book.addWorksheet('账单')
  sheet.addRow(['date','amount','category','subcategory','note'])
  sheet.addRow([new Date('2024-03-01'),{formula:'-1-2',result:-3},'餐饮',{richText:[{text:'奶茶'}]},'[奶茶] 好喝'])
  const p=await service().previewImport({fileName:'测试.xlsx',dataBase64:Buffer.from(await book.xlsx.writeBuffer()).toString('base64')})
  expect(p.previewRows[0]).toMatchObject({entryDate:'2024-03-01',amountCents:300,category:'餐饮',note:'[奶茶] 好喝'})
})
it('手动选列、批内查重、提交重新查重、并发重放、允许重复与预览上限',async()=>{
  const daily=service()
  const input=csv('时间戳,净额,细项\n'+ '2024-02-01,-1.23,图书\n'.repeat(17)+'2024-02-02,9.99,年终奖\n2024-02-30,-1,坏日期')
  expect((await daily.previewImport(input)).needsColumnMapping).toBe(true)
  await expect(daily.commitImport(input)).rejects.toThrow('选择')
  const mapped={...input,columnMap:{date:0,amount:1,category:2}}
  const p=await daily.previewImport(mapped)
  expect(p).toMatchObject({validCount:18,duplicateCount:16,totalExpenseCents:123,totalIncomeCents:999,skippedCount:1})
  expect(p.previewRows).toHaveLength(15)
  expect(p.previewRows[1].duplicate).toBe(true)
  expect(daily.listLedger(period)).toHaveLength(0)
  const results=await Promise.all([daily.commitImport(mapped),daily.commitImport(mapped)])
  expect(results.map(r=>r.importedCount).sort()).toEqual([0,2])
  expect((await daily.previewImport(mapped)).duplicateCount).toBe(18)
  expect(await daily.commitImport({...mapped,skipDuplicates:false})).toMatchObject({importedCount:18,skippedDuplicateCount:0,skippedInvalidCount:1})
  await expect(daily.previewImport({...input,dataBase64:Buffer.alloc(LEDGER_IMPORT_MAX_BYTES+1).toString('base64')})).rejects.toThrow('5 MB')
})
it('触发器让第二行写失败，第一行也回滚，随后可正常提交',async()=>{
  const path=join(temp(),'isolated.db')
  const daily=service(path)
  const other=new DatabaseSync(path)
  cleanup.push(()=>other.close())
  const input=csv('日期,金额\n2024-02-01,-12\n2024-02-02,15')
  other.exec("CREATE TRIGGER reject_second BEFORE INSERT ON ledger_entries WHEN NEW.amount_cents=1500 BEGIN SELECT RAISE(ABORT,'second'); END;")
  await expect(daily.commitImport(input)).rejects.toThrow('second')
  expect(daily.listLedger(period)).toHaveLength(0)
  other.exec('DROP TRIGGER reject_second')
  expect((await daily.commitImport(input)).importedCount).toBe(2)
})

it('前后台均引导账单走内置导出并报告环比，未挂账本保留通用生成', () => {
  const daily = service()
  const input = { now: new Date(), fileToolsEnabled: true, backgroundTaskToolsEnabled: true, dailyToolsEnabled: true }
  const front = buildAssistantSystemPrompt(input)
  const back = buildBackgroundTaskSystemPrompt({ ...input, goal: '导出账单', maxSteps: 40 })
  for (const prompt of [front, back]) expect(prompt).toMatch(/manage_ledger.*export.*环比.*支出变化/)
  expect(front).toContain('账单导出除外')
  const deps: AssistantToolsDeps = { agent: { id: 'stub' } as AssistantToolsDeps['agent'], getPersonalMemory: () => undefined,
    getSearchProvider: () => undefined, getFetch: () => fetch, now: Date.now,
    getSessionFiles: () => ({ executeTool: async () => ({ text: '' }) }) }
  const generic = createAssistantTools(deps).find(t => t.name === 'create_file')!
  expect(generic.description).not.toContain('manage_ledger')
  const tools = createAssistantTools({ ...deps, getAssistantDaily: () => daily })
  expect(tools.find(t => t.name === 'create_file')?.description).toMatch(/账单报表.*manage_ledger.*export/)
  expect(tools.find(t => t.name === 'manage_ledger')?.description).toMatch(/summary.*较上月.*export.*html.*advice.*勿手写HTML/)
})

it('导出回执沿用同份统计的上月变化，缺基期或自定范围不虚构环比', async () => {
  const daily = fixture()
  const report = await daily.exportLedger({ ...period, format: 'html' })
  expect(report.expenseComparison).toBe('支出较上月 +190.00 元（+190%）。')
  expect(formatLedgerTemplateText(daily.analyzeLedger(period))).toContain(report.expenseComparison!.slice(0, -1))
  const range = await daily.exportLedger({ scope: 'range', fromDate: '2024-02-02', toDate: '2024-02-06', format: 'html' })
  expect(range.entryCount).toBe(5)
  expect(range.expenseComparison).toBeUndefined()
  expect((await daily.exportLedger({ ...period, month: '2023-12', format: 'html' })).expenseComparison).toBeUndefined()
})

it('朋友与主人通过实际总线导入导出互不可见，后台只读导出归属原会话',async()=>{
  for (const suffix of ['Export','ImportPreview','ImportCommit']) expect(FRIEND_BUS_ENDPOINTS.has('bus/assistantDailyLedger'+suffix)).toBe(true)
  async function boot(friendMode:boolean) {
    const app=await composeXiaoling({home:temp(),friendMode,defaultModel:()=>({provider:'stub',model:'stub-model'})})
    cleanup.push(()=>app.dispose())
    return {app,bus:app.bus as unknown as EventBusService}
  }
  const owner=await boot(false), friend=await boot(true)
  const input=csv('日期,金额\n2024-02-01,-12')
  await friend.bus.assistantDailyLedgerImportCommit(input)
  expect(friend.bus.assistantDailyLedgerList(period).analytics.totalExpenseCents).toBe(1200)
  expect((await owner.bus.assistantDailyLedgerImportPreview(input)).duplicateCount).toBe(0)
  expect((await owner.bus.assistantDailyLedgerExport({...period,format:'html'})).entryCount).toBe(0)
  const {sessionId}=await friend.bus.sessionCreate(undefined,{origin:'assistant'})
  const ids:string[]=[]
  const tools=createAssistantTools({ agent:{id:'worker'} as AssistantToolsDeps['agent'],getAssistantDaily:()=>friend.app.assistantDaily,
    getSessionFiles:()=>friend.app.sessionFiles,getPersonalMemory:()=>undefined,getSearchProvider:()=>undefined,getFetch:()=>fetch,now:Date.now,
    backgroundWorker:{taskId:'job',attempt:1,sourceSessionId:sessionId,readOnlyFinish:true,signal:new AbortController().signal,onFileCreated:file=>ids.push(file.id)} })
  const invoke=(args:object)=>tools.find(t=>t.name==='manage_ledger')!.execute({...period,...args},{callId:'test'} as never)
  expect(await invoke({action:'summary'})).toEqual({text:formatLedgerTemplateText(friend.app.assistantDaily.analyzeLedger(period))})
  await friend.bus.assistantDailyLedgerImportCommit(csv('日期,金额\n2024-01-02,-24'))
  const receipt=await invoke({action:'export',format:'html',advice:['复查12元']})
  expect(receipt).toMatchObject({text:expect.stringContaining('支出较上月 -12.00 元（-50%）')})
  expect(ids).toHaveLength(1)
  const result=await friend.bus.sessionFilePreview(ids[0])
  expect(result.file.sessionId).toBe(sessionId)
  expect(result.preview).toMatchObject({kind:'html',html:expect.stringContaining('复查12元')})
  await expect(owner.bus.sessionFilePreview(ids[0])).rejects.toThrow('找不到')
},20000)

