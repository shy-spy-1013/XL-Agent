import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  AssistantDailyService, DailyInputError, formatLedgerTemplateText,
} from '../../packages/core-services/assistant-daily/src/index.ts'

const cleanup: (() => void)[] = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })
function path() {
  const home = mkdtempSync(join(tmpdir(), 'ledger-v3-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  return join(home, 'assistant-daily.db')
}
function service(dbPath = ':memory:') {
  const daily = new AssistantDailyService({ dbPath })
  cleanup.push(() => daily.close())
  return daily
}
const kind = 'expense'
const month = '2026-08'
const entry = { kind, amountCents: 8500, category: '餐饮', entryDate: month + '-08' } as const

it('老库自动补录、文件权限与重开不复活已迁出的默认分类', () => {
  const file = path()
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE ledger_entries(id TEXT PRIMARY KEY,kind TEXT,amount_cents INTEGER,category TEXT,
    entry_date TEXT,note TEXT,created_at INTEGER,updated_at INTEGER) STRICT;
    INSERT INTO ledger_entries VALUES('1','expense',500,'旧分类','2026-08-01','旧账',1,1),
    ('2','expense',100,'餐饮','2026-08-01','',1,1)`)
  db.close()
  const daily = service(file)
  expect(statSync(file).mode & 0o777).toBe(0o600)
  expect(daily.listCategories().filter(c => c.isDefault)).toHaveLength(15)
  expect(daily.listCategories('expense').at(-1)).toMatchObject({ name: '旧分类', entryCount: 1, isDefault: false })
  daily.renameCategory({ kind, name: '餐饮', newName: '吃饭' })
  daily.deleteCategory({ kind, name: '娱乐' })
  daily.close()
  const reopened = service(file)
  expect(reopened.listCategories().map(c => c.name)).not.toContain('餐饮')
  expect(reopened.listCategories().map(c => c.name)).not.toContain('娱乐')
  expect(reopened.summarizeLedger({ month }).totalExpenseCents).toBe(600)
  expect(reopened.listLedger({ month, category: '吃饭' })).toHaveLength(1)
})

it('其他保护、空白和长度、重名、方向分别限额，规则更新不占新位置', () => {
  const d = service()
  for (const k of ['expense','income'] as const) {
    const key = { kind: k, name: '其他' }
    expect(() => d.deleteCategory(key)).toThrow('兜底')
    expect(() => d.renameCategory({ ...key, newName: '默认' })).toThrow('兜底')
    expect(() => d.mergeCategory({ kind: k, fromName: '其他', toName: '人情' })).toThrow('兜底')
  }
  for (const name of ['  ', '餐饮 ', 'a\0', '字'.repeat(21)]) expect(() => d.createCategory({ kind, name })).toThrow(DailyInputError)
  for (let i = 9; i < 50; i++) d.createCategory({ kind, name: '分类' + i })
  expect(() => d.createCategory({ kind, name: '满' })).toThrow('50')
  expect(d.createCategory({ kind: 'income', name: '满' }).entryCount).toBe(0)
  const rule = { kind, category: '人情' } as const
  for (const keyword of ['', 'k\0', '长'.repeat(41)]) expect(() => d.upsertRule({ ...rule, keyword })).toThrow()
  for (let i = 0; i < 100; i++) d.upsertRule({ ...rule, keyword: String(i) })
  expect(() => d.upsertRule({ ...rule, keyword: '超限', kind: 'income' })).toThrow('100')
  const updated = d.upsertRule({ ...rule, keyword: '0', category: '其他' })
  expect(d.listRules()).toHaveLength(100)
  d.deleteRule(updated.id)
  expect(d.listRules()).toHaveLength(99)
})

it('预算写入失败回滚之前的分类、账目和规则，合并保留目标并迁入其余月份', () => {
  const file = path()
  const d = service(file)
  d.createLedger(entry)
  d.setBudget({ category: '餐饮', amountYuan: 30 })
  d.setBudget({ category: '餐饮', month, amountYuan: 60 })
  d.setBudget({ category: '交通', amountYuan: 70 })
  d.upsertRule({ kind, category: '餐饮', keyword: '小吃' })
  const rename = { kind, name: '餐饮', newName: '吃饭' } as const
  const inject = new DatabaseSync(file)
  try {
    inject.exec("CREATE TRIGGER stop BEFORE UPDATE ON ledger_budgets BEGIN SELECT RAISE(ABORT,'模拟错误'); END")
    expect(() => d.renameCategory(rename)).toThrow('模拟错误')
    inject.exec('DROP TRIGGER stop')
  } finally { inject.close() }
  expect(d.listCategories(kind)[0]).toMatchObject({ name: '餐饮', entryCount: 1 })
  expect(d.listRules()[0].category).toBe('餐饮')
  expect(d.listBudgets(month).configs).toHaveLength(3)
  expect(() => d.renameCategory({ ...rename, newName: '交通' })).toThrow('已存在')
  expect(d.renameCategory(rename).entryCount).toBe(1)
  expect(d.listRules()[0].category).toBe('吃饭')
  expect(d.listBudgets(month).configs.filter(b => b.category === '吃饭')).toHaveLength(2)
  expect(() => d.deleteCategory({ kind, name: '吃饭' })).toThrow('请先迁入其他分类')
  d.mergeCategory({ kind, fromName: '吃饭', toName: '交通' })
  expect(d.listBudgets(month).configs.map(b => [b.category,b.amountCents])).toEqual([['交通',7000],['交通',6000]])
  d.deleteCategory({ kind, name: '交通', moveTo: '其他' })
  expect(d.listLedger({ month })[0].category).toBe('其他')
  expect(d.listBudgets(month).categories[0]).toMatchObject({ category: '其他', spentCents: 8500 })
  expect(d.listRules()[0].category).toBe('其他')
  d.setBudget({ category: '人情', amountYuan: 1 })
  d.upsertRule({ kind, category: '人情', keyword: '礼物' })
  d.deleteCategory({ kind: 'income', name: '人情' })
  expect(d.listBudgets(month).configs).toHaveLength(3)
  d.deleteCategory({ kind, name: '人情' })
  expect(d.listBudgets(month).configs).toHaveLength(2)
  expect(d.listRules()).toHaveLength(1)
})

it('批改只允许有效条件，混合方向与超长追加整批回滚，编号与条件取交集', () => {
  const d = service()
  const a = d.createLedger({ ...entry, note: '早餐' })
  const b = d.createLedger({ ...entry, kind: 'income', category: '工资', note: '长'.repeat(200) })
  expect('batchDelete' in d).toBe(false)
  for (const input of [{}, { ids: [] }, { ids: Array(501).fill(a.id) }, { filter: {} }, { filter: { query: '  ' } },
    { filter: { category: '' } }, { filter: { month: '2026-13' } }]) {
    expect(() => d.batchUpdateLedger({ ...input, note: '误改' })).toThrow(DailyInputError)
  }
  expect(() => d.batchUpdateLedger({ ids: [a.id] })).toThrow()
  expect(() => d.batchUpdateLedger({ filter: { month }, category: '娱乐' })).toThrow('收入')
  expect(() => d.batchUpdateLedger({ ids: [a.id,b.id], noteMode: 'append', note: '出差', category: '其他' })).toThrow('200')
  expect(d.listLedger({ month })).toEqual([b,a])
  expect(d.batchUpdateLedger({ ids: [a.id,b.id], filter: { query: '早' }, noteMode: 'append', note: '出差', category: '购物' }))
    .toEqual({ updatedCount: 1, sampleIds: [a.id] })
  expect(d.listLedger({ month, kind })[0]).toMatchObject({ category: '购物', note: '早餐 · 出差' })
  expect(d.batchUpdateLedger({ filter: { month }, note: '', category: '人情' }).updatedCount).toBe(2)
  expect(d.listLedger({ month }).every(r => r.note === '' && r.category === '人情')).toBe(true)
})

it('每月常规与覆盖分开，85% 预警、超支、单月范围、模板和网页转义', async () => {
  const d = service()
  const category = '<img a="&">\''
  d.createCategory({ kind, name: category })
  d.createLedger({ ...entry, category })
  d.createLedger({ ...entry, kind: 'income', category: '工资' })
  expect(formatLedgerTemplateText(d.analyzeLedger({ month }))).not.toContain('月度预算')
  expect(() => d.setBudget({ category: '工资', amountYuan: 1 })).toThrow()
  expect(() => d.setBudget({ amountCents: 0 })).toThrow()
  expect(() => d.setBudget({ month: '2026-13', amountCents: 1 })).toThrow()
  d.setBudget({ amountYuan: '100.00' })
  d.setBudget({ category, amountYuan: 100 })
  d.setBudget({ category, month, amountCents: 8000 })
  const a = d.analyzeLedger({ scope: 'range', fromDate: month + '-01', toDate: month + '-10' })
  expect(a.budgets?.total).toMatchObject({ warning: true, overBudget: false, remainingCents: 1500, ratio: 0.85 })
  expect(a.budgets?.categories[0]).toMatchObject({ warning: true, overBudget: true, remainingCents: -500 })
  expect(a.insights.join('')).toContain('85%')
  expect(formatLedgerTemplateText(a)).toContain('超支 ¥5.00')
  const html = Buffer.from((await d.exportLedger({ scope: 'month', month, format: 'html' })).dataBase64,'base64').toString()
  const block = html.split('预算执行进度')[1].split('</section>')[0]
  expect(block).toContain('&lt;img a=&quot;&amp;&quot;&gt;&#39;')
  expect(block).toContain('<svg')
  expect(html).not.toContain('<img')
  expect(d.analyzeLedger({ scope: 'year', year: 2026 }).budgets).toBeUndefined()
  d.deleteBudget({ category, month })
  expect(d.listBudgets(month).categories[0].amountCents).toBe(10000)
})

it.each(['微信支付','支付宝','通用账单'])('%s 规则优先于原分类，同优先级最长优先，内置失效回退', async source => {
  const d = service()
  d.createCategory({ kind, name: '差旅' })
  d.deleteCategory({ kind, name: '娱乐' })
  d.upsertRule({ kind, keyword: '酒店', category: '交通' })
  d.upsertRule({ kind, keyword: '假日酒店', category: '差旅' })
  d.upsertRule({ kind, keyword: '团', category: '学习', priority: 2 })
  const text = [source, '日期,类型,分类,金额,备注', '2026-08-01,支出,餐饮,1,团假日酒店',
    '2026-08-02,支出,购物,1,假日酒店','2026-08-03,支出,差旅,1,车费','2026-08-04,支出,电影,1,'].join('\n')
  const input = { fileName: '测试.csv', dataBase64: Buffer.from(text).toString('base64') }
  const preview = await d.previewImport(input)
  expect(preview.detectedSource).toBe(source)
  const expected = ['学习','差旅','差旅','其他']
  expect(preview.previewRows.map(r => r.category)).toEqual(expected)
  await d.commitImport(input)
  expect(d.listLedger({ month }).reverse().map(r => r.category)).toEqual(expected)
})

it('不同 HOME 的分类、规则、预算和批改互不可见', () => {
  const owner = service(path()), friend = service(path())
  owner.createCategory({ kind, name: '差旅' })
  owner.upsertRule({ kind, keyword: '酒店', category: '差旅' })
  owner.setBudget({ category: '差旅', amountYuan: 10 })
  const row = owner.createLedger({ ...entry, category: '差旅' })
  expect(friend.listRules()).toEqual([])
  expect(friend.listBudgets(month).configs).toEqual([])
  expect(() => friend.createLedger({ ...entry, category: '差旅' })).toThrow('可用分类')
  expect(friend.batchUpdateLedger({ ids: [row.id], note: '跨账户' }).updatedCount).toBe(0)
  expect(owner.listLedger({ month })[0]).toEqual(row)
})
