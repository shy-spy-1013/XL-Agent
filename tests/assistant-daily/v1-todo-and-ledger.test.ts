import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { Server } from 'node:http'
import { afterEach, expect, it, vi } from 'vitest'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { xiaolingBackupOptions } from '../../apps/xiaoling/src/main.ts'
import { createTurnApprovalGuardState } from '../../packages/core-services/assistant-connectors/src/index.ts'
import { createAssistantTools, createAssistantConnectorTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { buildAssistantSystemPrompt } from '../../packages/bundles/assistant/src/prompt.ts'
import {
  AssistantDailyService, beijingTodayYmd, beijingCurrentYm, parseAmountToCents,
  formatYuanFromCents, isValidYm, isValidYmd,
} from '../../packages/core-services/assistant-daily/src/index.ts'
import { FRIEND_BUS_ENDPOINTS } from '../../packages/core-services/friend-mode/src/contract.ts'
import type { EventBusService } from '../../packages/core-services/event-bus/src/service.ts'
import { ScriptedAdapter } from '../runtime/helpers.ts'
import { encodeRawPdfImageToPng } from '../../packages/core-services/document-reader/src/image-utils.ts'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  try { for (const fn of cleanup.splice(0).reverse()) await fn() }
  finally { vi.restoreAllMocks() }
})
function temp() {
  const home = mkdtempSync(join(tmpdir(), 'xl-daily-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  return home
}
function service(dbPath = join(temp(), 'assistant-daily.db')) {
  const daily = new AssistantDailyService({ dbPath })
  cleanup.push(() => daily.close())
  return daily
}

it('北京时间跨年、闰年和金额的有效边界', () => {
  const midnight = Date.parse('2026-12-31T16:00:00Z')
  expect(beijingTodayYmd(midnight - 1)).toBe('2026-12-31')
  expect(beijingCurrentYm(midnight)).toBe('2027-01')
  expect(isValidYmd('2024-02-29')).toBe(true)
  for (const s of ['2026-02-29', '2026-04-31', '2026-1-1', '2026-13-01', '0000-01-01']) expect(isValidYmd(s)).toBe(false)
  expect(isValidYm('2026-00')).toBe(false)
  expect(parseAmountToCents('9999999.99')).toBe(999999999)
  expect(parseAmountToCents(1.15)).toBe(115)
  expect(formatYuanFromCents(-1)).toBe('-0.01')
  for (const value of [0, -1, '', '0.00', '0.001', '1.230', '1e2', true, null, NaN, Infinity, 10000000]) {
    expect(() => parseAmountToCents(value)).toThrow()
  }
})

it('独立库 WAL、0600、重开持久化和备份清单', () => {
  const home = temp()
  const path = join(home, 'assistant-daily.db')
  const daily = service(path)
  daily.createTodo({ title: '回家' })
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const db = new DatabaseSync(path, { readOnly: true })
  try { expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal') }
  finally { db.close() }
  expect(xiaolingBackupOptions(home).extraDatabases).toContainEqual({ name: 'assistant-daily.db', path })
  daily.close()
  expect(service(path).listTodos()[0]?.title).toBe('回家')
})

it('重要优先、逾期在前、无截止日放后，完成时间倒序，恢复、改名、清日期和删除', () => {
  const daily = service()
  const later = daily.createTodo({ title: '写信', dueDate: '2099-09-09' })
  daily.createTodo({ title: '买菜' })
  daily.createTodo({ title: '还书', dueDate: '2001-01-01', notes: '图书馆' })
  const urgent = daily.createTodo({ title: '寄件', priority: 'high' })
  expect(daily.listTodos().map(t => t.title)).toEqual(['寄件', '还书', '写信', '买菜'])
  expect(daily.listTodos({ query: '图书' })[0]?.title).toBe('还书')
  const now = vi.spyOn(Date, 'now').mockReturnValue(100)
  daily.updateTodo(urgent.id, { status: 'done' })
  now.mockReturnValue(200)
  daily.updateTodo(later.id, { status: 'done' })
  expect(daily.listTodos({ status: 'done' }).map(t => t.completedAt)).toEqual([200, 100])
  expect(daily.updateTodo(later.id, { title: '寄信', status: 'open', dueDate: '' })).toMatchObject({ title: '寄信', completedAt: null, dueDate: null })
  daily.deleteTodo(urgent.id)
  expect(daily.listTodos({ status: 'done' })).toEqual([])
  for (const patch of [{ title: '  ' }, { title: '长'.repeat(121) }, { dueDate: '2025-02-29' }, { notes: '长'.repeat(501) }]) {
    expect(() => daily.updateTodo(later.id, patch)).toThrow()
  }
})

it('整数分精确汇总、类别占比、同名收支分开、日期范围和关键词与明细一致', () => {
  const daily = service()
  const add = (amount: number, category: string, entryDate = '2026-12-01', note = '') =>
    daily.createLedger({ kind: 'expense', amountCents: parseAmountToCents(amount), category, entryDate, note })
  const a = add(45.2, '餐饮', '2026-12-05', '午餐')
  add(12.8, '交通')
  add(0.1, '人情', '2026-11-01')
  add(0.2, '人情', '2026-11-30')
  const dec = { month: '2026-12' }
  const income = daily.createLedger({ kind: 'income', category: '人情', amountCents: 6000, entryDate: '2026-12-04' })
  expect(daily.summarizeLedger({ month: '2026-11' }).totalExpenseCents).toBe(30)
  const summary = daily.summarizeLedger(dec)
  expect(summary).toMatchObject({ totalExpenseCents: 5800, totalIncomeCents: 6000, balanceCents: 200, expenseCount: 2, incomeCount: 1 })
  expect(summary.byCategory.map(i => i.amountCents)).toEqual([6000, 4520, 1280])
  expect(summary.byCategory[1]).toMatchObject({ ratio: 4520 / 5800, count: 1 })
  const range = { fromDate: '2026-11-30', toDate: '2026-12-04', category: '人情' }
  expect(daily.summarizeLedger(range).byCategory.map(i => i.kind)).toEqual(['income', 'expense'])
  expect(daily.listLedger(range).map(i => i.amountCents)).toEqual([6000, 20])
  expect(daily.summarizeLedger({ ...range, kind: 'expense' }).totalIncomeCents).toBe(0)
  expect(daily.listLedger({ ...dec, query: '午餐' })).toEqual([a])
  expect(daily.summarizeLedger({ ...dec, query: '午餐' }).totalExpenseCents).toBe(4520)
  daily.updateLedger(a.id, { amountCents: 1200 })
  daily.deleteLedger(income.id)
  expect(daily.summarizeLedger(dec).balanceCents).toBe(-2480)
  for (const patch of [{ entryDate: '2026-02-31' }, { amountCents: 0.2 }, { amountCents: 0 }, { category: '工资' }, { note: '长'.repeat(201) }]) {
    expect(() => daily.updateLedger(a.id, patch)).toThrow()
  }
  for (const filter of [{ month: '2026-99' }, { fromDate: 'foo' }, { fromDate: '2026-01-02', toDate: '2026-01-01' }]) {
    expect(() => daily.summarizeLedger(filter)).toThrow()
  }
})

function tools(daily: AssistantDailyService, options: Partial<AssistantToolsDeps> = {}) {
  const all = createAssistantTools({
    agent: { id: 'stub' } as AssistantToolsDeps['agent'], getPersonalMemory: () => undefined,
    getSearchProvider: () => undefined, getFetch: () => fetch, now: Date.now, getAssistantDaily: () => daily, ...options,
  })
  expect(all.filter(t => t.name.startsWith('manage_')).map(t => t.name)).toEqual(['manage_todo', 'manage_ledger'])
  const invoke = (name: string) => async (action: string, args: Record<string, unknown> = {}) => {
    const result = await all.find(t => t.name === name)!.execute({ action, ...args }, {} as never)
    return (result as { text: string }).text
  }
  return { todo: invoke('manage_todo'), ledger: invoke('manage_ledger') }
}

it('前台工具增查改删，纯发图和微信引用不能触发记录，明确要求才放行', async () => {
  const daily = service()
  let text = ''
  const { todo, ledger } = tools(daily, { hasTurnImage: () => true, getDriveRequest: () => text })
  for (const query of ['', '识别一下', '【微信引用，仅作参考】记账', '[微信引用]加入清单']) {
    text = query
    expect(await ledger('add', { amountYuan: 1 })).toContain('请先识别内容')
    expect(await todo('add', { title: '取件' })).toContain('请先识别内容')
  }
  expect(daily.listTodos()).toEqual([])
  expect(daily.listLedger()).toEqual([])
  text = '帮我记一笔'
  await ledger('add', { amountYuan: 45.2, category: '餐饮' })
  expect(await ledger('list')).toContain('45.20')
  const id = daily.listLedger()[0]!.id
  await ledger('update', { id, amountYuan: 12.8 })
  expect(await ledger('summary')).toContain('12.80')
  await ledger('delete', { id })
  expect(daily.listLedger()).toEqual([])
  text = '加入清单'
  await todo('add', { title: '取件' })
  const item = daily.listTodos()[0]!
  await todo('done', { id: item.id })
  expect(daily.listTodos()[0]?.status).toBe('done')
  await todo('reopen', { id: item.id })
  await todo('update', { id: item.id, title: '寄件' })
  expect(await todo('list', { status: 'open' })).toContain('寄件')
  await todo('delete', { id: item.id })
  expect(daily.listTodos()).toEqual([])
})

const addLunch = { name: 'manage_ledger', args: { action: 'add', amountYuan: 25, category: '餐饮' } }

// 走真实消息入口，覆盖 user/message 和 turn/start 之间的审批状态重置。
async function photoTurn(text: string, ...steps: { name: string; args: object }[]) {
  const model = () => ({ provider: 'stub', model: 'stub-model' })
  const app = await composeXiaoling({
    home: temp(), defaultModel: model, reactionClassifier: async () => null,
    assistantConfig: { fetch: async () => new Response('<a class="result__a" href="https://example.com/">午餐</a>') },
  })
  cleanup.push(() => app.dispose())
  const ctx = app.ctx as {
    llm: { registerAdapter(names: string[], adapter: ScriptedAdapter): void }
    agentDefaultModel?: { currentSelection?: typeof model }
    attachments: { saveImage(input: object): Promise<{ attachmentId: string }> }
    sessionInbox: { submit(input: object): void }
  }
  const adapter = new ScriptedAdapter(steps.map(step => ({
    kind: 'tool-calls', calls: [{ id: crypto.randomUUID(), ...step }],
  })))
  ctx.llm.registerAdapter(['stub'], adapter)
  if (ctx.agentDefaultModel) ctx.agentDefaultModel.currentSelection = model
  const { sessionId } = await app.bus.sessionCreate(undefined, { origin: 'assistant' })
  const data = Buffer.from(encodeRawPdfImageToPng({ width: 8, height: 8, kind: 2, data: Buffer.alloc(8 * 8 * 3) }))
  const attachment = await ctx.attachments.saveImage({ mediaType: 'image/png', data, name: '小票.png' })
  ctx.sessionInbox.submit({ sessionId, text, delivery: 'QUEUE', images: [{ type: 'image', attachment }] })
  await vi.waitFor(() => expect(app.store.readEvents(sessionId, 0, 500).some(e => e.type === 'turn/end')).toBe(true), { timeout: 6000 })
  return {
    ledger: app.assistantDaily.listLedger(), pending: app.assistantConnectors.bootstrap().pendingApprovals,
    messages: JSON.stringify(adapter.calls.at(-1)?.messages),
  }
}

it('拍图明说记账直接落账，不弹确认卡', async () => {
  const result = await photoTurn('把这顿午饭帮我记一笔账', addLunch)
  expect(result.ledger).toMatchObject([{ amountCents: 2500, category: '餐饮' }])
  expect(result.pending).toHaveLength(0)
})

it('拍图询价不落账，也不弹确认卡', async () => {
  const result = await photoTurn('这双鞋值不值得买', addLunch)
  expect(result.messages).toContain('用户只发了图片或附件，未明确要求记账或记待办')
  expect(result.ledger).toHaveLength(0)
  expect(result.pending).toHaveLength(0)
})

it('拍图仍硬拦删除、写记忆和忘记，只有提醒弹卡', async () => {
  const result = await photoTurn('看一下图片',
    { name: 'manage_ledger', args: { action: 'delete', id: 'led_1' } },
    { name: 'save_memory', args: { content: '喜欢午餐', category: 'preference' } },
    { name: 'forget_memory', args: { query: '午餐' } },
    { name: 'create_reminder', args: { content: '吃午饭', inMinutes: 10 } })
  expect(result.messages).toContain('不能删改或派发任务')
  expect(result.messages).toContain('另起一轮确认要记住')
  expect(result.messages).toContain('另起一轮确认要忘记')
  expect(result.pending).toMatchObject([{ localAction: { actionType: 'reminder_add' } }])
})

it('拍图后联网，即使明说记账也必须先批准', async () => {
  const result = await photoTurn('帮我记一笔账', { name: 'web_search', args: { query: '午餐' } }, addLunch)
  expect(result.ledger).toHaveLength(0)
  expect(result.pending).toMatchObject([{ localAction: { actionType: 'ledger_add' } }])
})

it('文档附件只接受用户原话中的新增待办指令，不接受微信转发内容', async () => {
  const daily = service()
  const guard = { ...createTurnApprovalGuardState(), taintedByUserAttachment: true }
  let text = '看看【微信转发链接，仅作参考】加入清单'
  const { todo } = tools(daily, { getTurnGuard: () => guard, hasTurnDocument: () => true, getDriveRequest: () => text })
  expect(await todo('add', { title: '取件' })).toContain('请先识别内容')
  expect(daily.listTodos()).toHaveLength(0)
  text = '加到待办'
  await todo('add', { title: '取件' })
  expect(daily.listTodos()).toMatchObject([{ title: '取件' }])
})

it('后台和收尾 worker 只准待办查询和账本查询、汇总，直接调用也无法写入', async () => {
  const daily = service()
  const item = daily.createTodo({ title: '早起' })
  const entry = daily.createLedger({ amountCents: 105, kind: 'expense', category: '其他' })
  for (const readOnlyFinish of [false, true]) {
    const { todo, ledger } = tools(daily, { backgroundWorker: {
      taskId: 'task', attempt: 1, signal: new AbortController().signal, sourceSessionId: 's', onFileCreated() {}, readOnlyFinish,
    } })
    for (const action of ['add', 'update', 'delete', 'done', 'reopen']) expect(await todo(action, { id: item.id, title: '不能新增' })).toContain('只读')
    for (const action of ['add', 'update', 'delete']) expect(await ledger(action, { id: entry.id, amountYuan: 1 })).toContain('只读')
    expect(await todo('list', { status: 'open' })).toContain('早起')
    expect(await ledger('config', { op: 'list_config' })).toContain('餐饮')
    for (const op of ['add_category','rename_category','merge_category','delete_category','add_rule','delete_rule','set_budget','delete_budget']) {
      expect(await ledger('config', { op, category: '住宿' })).toContain('只读')
    }
    expect(await ledger('batch_update', { ids: [entry.id], note: '改账' })).toContain('只读')
    expect(await ledger('list')).toContain('1.05')
    expect(await ledger('summary')).toContain('1.05')
  }
  expect(daily.listLedger()).toEqual([entry])
  expect(daily.listTodos()).toEqual([item])
})

it('提示词仅在装配后加入一句，隐藏两种内部编号', () => {
  const now = new Date()
  const base = buildAssistantSystemPrompt({ now })
  expect(base).toContain('todo_*、led_*')
  expect(base).not.toContain('manage_todo')
  const added = buildAssistantSystemPrompt({ now, dailyToolsEnabled: true }).split('\n').filter(line => !base.includes(line))
  expect(added).toHaveLength(1)
  expect(added[0]?.match(/\p{Script=Han}/gu)!.length).toBeLessThanOrEqual(36)
})

it('八个朋友端点、双 HOME 真实装配、脚本模型经过工具写入后总线可读，互不可见', async () => {
  for (const type of ['Todo', 'Ledger']) for (const verb of ['List', 'Create', 'Update', 'Delete']) {
    expect(FRIEND_BUS_ENDPOINTS.has('bus/assistantDaily' + type + verb)).toBe(true)
  }
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
    this.address = () => ({ address: '127.0.0.1', family: 'IPv4', port: 12345 })
    queueMicrotask(args.at(-1) as () => void)
    return this
  } as Server['listen'])
  const model = () => ({ provider: 'stub', model: 'stub-model' })
  async function boot(friendMode: boolean) {
    const home = temp()
    const app = await composeXiaoling({ home, friendMode, defaultModel: model })
    cleanup.push(() => app.dispose())
    const ctx = app.ctx as { eventBus: EventBusService; llm: { registerAdapter(names: string[], adapter: ScriptedAdapter): void }
      agentDefaultModel?: { currentSelection?: typeof model } }
    expect(statSync(join(home, 'assistant-daily.db')).isFile()).toBe(true)
    return { app, ctx, bus: ctx.eventBus }
  }
  const owner = await boot(false)
  const friend = await boot(true)
  const adapter = new ScriptedAdapter()
  owner.ctx.llm.registerAdapter(['stub'], adapter)
  if (owner.ctx.agentDefaultModel) owner.ctx.agentDefaultModel.currentSelection = model
  const { sessionId } = await owner.bus.sessionCreate(undefined, { origin: 'assistant' })
  adapter.setScript([{ kind: 'tool-calls', calls: [{ id: crypto.randomUUID(), name: 'manage_todo', args: { action: 'add', title: '交报告' } }] }])
  await owner.bus.command({ command_id: crypto.randomUUID(), type: 'HUMAN_INPUT', payload: { sessionId, text: '加到待办：交报告' } } as never)
  await vi.waitFor(() => expect(owner.app.store.readEvents(sessionId, 0, 500).some(e => e.type === 'turn/end')).toBe(true), { timeout: 6000 })
  expect(owner.bus.assistantDailyTodoList().todos[0]?.title).toBe('交报告')
  expect(friend.bus.assistantDailyTodoList().todos).toEqual([])
  const item = friend.bus.assistantDailyTodoCreate({ title: '朋友的待办' })
  expect(() => owner.bus.assistantDailyTodoDelete(item.id)).toThrow('不存在')
  friend.bus.assistantDailyLedgerCreate({ kind: 'income', amountCents: 100, category: '奖金' })
  expect(owner.bus.assistantDailyLedgerList().entries).toEqual([])
  expect(friend.bus.assistantDailyLedgerList().summary.balanceCents).toBe(100)
  friend.bus.assistantDailyLedgerConfig({ op: 'add_category', category: '住宿' })
  friend.bus.assistantDailyLedgerConfig({ op: 'set_budget', category: '住宿', amountYuan: 90 })
  friend.bus.assistantDailyLedgerConfig({ op: 'add_rule', category: '住宿', keyword: '酒店' })
  const row = friend.bus.assistantDailyLedgerCreate({ kind: 'expense', category: '其他', amountCents: 300 })
  expect(owner.bus.assistantDailyLedgerBatchUpdate({ ids: [row.id], note: '跨账号' }).updatedCount).toBe(0)
  expect(friend.bus.assistantDailyLedgerBatchUpdate({ ids: [row.id], category: '住宿' }).updatedCount).toBe(1)
  expect(friend.bus.assistantDailyLedgerList().budgets.categories[0].spentCents).toBe(300)
  expect(owner.bus.assistantDailyLedgerList()).toMatchObject({ rules: [], budgets: { configs: [] } })
  expect(owner.bus.assistantDailyLedgerList().categories.some(c => c.name === '住宿')).toBe(false)
}, 20000)

it('对话配置与批改共用原工具，未知分类先报错，拒绝未指定范围的批改', async () => {
  const daily = service()
  const { ledger } = tools(daily)
  const category = '住宿'
  expect(await ledger('add', { category, amountYuan: 90 })).toContain('config(add_category)')
  expect(daily.listCategories('expense')).toHaveLength(9)
  await ledger('config', { op: 'add_category', category })
  await ledger('add', { category, amountYuan: 90, note: '出差' })
  const id = daily.listLedger()[0].id
  expect(await ledger('update', { id, category: '差旅' })).toContain('config(add_category)')
  await ledger('config', { op: 'rename_category', category, toCategory: '差旅' })
  await ledger('config', { op: 'set_budget', category: '差旅', amountYuan: 80 })
  expect(await ledger('summary')).toContain('超支')
  await ledger('config', { op: 'add_rule', category: '差旅', keyword: '酒店' })
  expect(await ledger('config', { op: 'list_config' })).toContain('酒店')
  expect(await ledger('batch_update', { note: '禁止' })).toContain('筛选')
  expect(await ledger('batch_update', { ids: [id], note: '发票', noteAppend: true })).toContain('updatedCount')
  const other = daily.createLedger({ kind: 'expense', amountCents: 50, category: '餐饮', note: '早餐' })
  await ledger('batch_update', { month: beijingCurrentYm(), category: '差旅', note: '已核', noteAppend: true })
  expect(daily.listLedger({ category: '餐饮' })).toEqual([other])
  await ledger('batch_update', { category: '差旅', toCategory: '其他', query: '发票' })
  expect(daily.listLedger({ category: '其他' })[0]).toMatchObject({ category: '其他', note: '出差 · 发票 · 已核' })
})

it.each(['search_memory', 'mail_read'])('双污点 web_fetch：%s 后搜索，仅本地记忆允许读取原样结果', async source => {
  const guard = createTurnApprovalGuardState()
  const url = 'https://example.org/report'
  const send = vi.fn(async () => new Response('报告正文'))
    .mockResolvedValueOnce(new Response(`<a class="result__a" href="${url}">报告</a>`))
  const lookup = vi.fn(async () => [{ address: '93.184.216.34' }])
  const app = await composeXiaoling({ home: temp(), connectors: { mailPollIntervalMs: 0 } })
  cleanup.push(() => app.dispose())
  const { sessionId } = await app.bus.sessionCreate('链接边界', { origin: 'assistant' })
  const connectors = app.assistantConnectors
  const account = connectors.upsertEmailAccount({ provider: 'qq', email: 'fixture@qq.com', authCode: 'test-only' })
  vi.spyOn(connectors, 'readEmail').mockResolvedValue({
    accountId: account.id, account, message: {
      uid: '1', folder: 'INBOX', from: 'sender@example.org', to: [], subject: '报告', dateMs: 0,
      snippet: '', textBody: '邮件正文', hasAttachments: false, attachmentCount: 0, attachments: [],
    },
  })
  const deps: AssistantToolsDeps = {
    agent: { id: sessionId, session: { ownEvents: () => [] } } as unknown as AssistantToolsDeps['agent'],
    getPersonalMemory: () => app.personalMemory, getSessionFiles: () => app.sessionFiles,
    getTurnGuard: () => guard, getAssistantConnectors: () => connectors, now: Date.now,
    getSearchProvider: () => undefined, getFetch: () => send, getLookup: () => lookup,
  }
  const all = [...createAssistantTools(deps), ...createAssistantConnectorTools(deps)]
  const run = (name: string, args: Record<string, unknown>) => all.find(t => t.name === name)!.execute(args, {} as never)
  const mail = source === 'mail_read'
  expect(await run(source, mail ? { uid: '1' } : { query: '偏好' }))
    .toMatchObject({ text: expect.stringContaining(mail ? '邮件正文' : '偏好') })
  expect(await run('web_search', { query: '报告' })).toMatchObject({ results: [{ url }] })
  expect(guard).toMatchObject({ taintedByPrivateRead: true, taintedByExternalRead: true, taintedByExternalPrivateRead: mail })
  expect(guard.searchResultUrls?.has(url)).toBe(true)
  const blocked = { error: expect.stringContaining('安全拦截') }
  for (const other of [url + '?leak=1', url + '?utm_source=1', 'https://example.org/other', '非法地址']) {
    expect(await run('web_fetch', { url: other })).toMatchObject(blocked)
  }
  expect(lookup).not.toHaveBeenCalled()
  expect(await run('web_fetch', { url })).toMatchObject(mail ? blocked : { content: '报告正文' })
  expect(lookup).toHaveBeenCalledTimes(mail ? 0 : 1)
  expect(send).toHaveBeenCalledTimes(mail ? 1 : 2)
  await run('create_file', { format: 'csv', filename: '清单', content: '名称\n甲' })
  expect(connectors.bootstrap().pendingApprovals).toMatchObject([{ localAction: { actionType: 'file_create' } }])
  expect(app.sessionFiles.list(sessionId)).toHaveLength(0)
}, 15000)

it('同一轮读取内外资料后阻止外泄、删改与派活，添加账目按票据落地', async () => {
  const home = temp()
  const app = await composeXiaoling({ home, schedule: { unifiedMainSession: true }, connectors: { mailPollIntervalMs: 0 } })
  cleanup.push(() => app.dispose())
  const { sessionId } = await app.bus.sessionCreate('安全测试', { origin: 'assistant' })
  const svc = app.assistantConnectors
  svc.upsertEmailAccount({ provider: 'qq', email: 'fixture@qq.com', authCode: 'test-only' })
  svc.upsertDriveAccount({ email: 'fixture@example.org', appPassword: 'test-only' })
  vi.spyOn(svc, 'searchEmails').mockRejectedValue(new Error('offline'))
  vi.spyOn(svc, 'readEmail').mockRejectedValue(new Error('offline'))
  vi.spyOn(svc, 'listDriveDirectory').mockResolvedValue([])
  vi.spyOn(svc, 'readDriveFile').mockRejectedValue(new Error('offline'))
  let guard = createTurnApprovalGuardState()
  const send = vi.fn(async () => new Response(''))
  const deps: AssistantToolsDeps = {
    agent: { id: sessionId } as AssistantToolsDeps['agent'], getPersonalMemory: () => undefined,
    getSearchProvider: () => undefined, getFetch: () => send, now: Date.now, getAssistantDaily: () => app.assistantDaily,
    getTurnGuard: () => guard, getAssistantConnectors: () => svc, getAssistantSchedule: () => app.assistantSchedule,
    getAssistantTasks: () => app.assistantTasks, getAssistantBrowser: () => app.assistantBrowser,
    getAssistantClippings: () => app.assistantClippings, getSessionFiles: () => app.sessionFiles,
  }
  const tools = [...createAssistantTools(deps), ...createAssistantConnectorTools(deps)]
  const run = async (name: string, args: Record<string, unknown> = {}) =>
    JSON.stringify(await tools.find(t => t.name === name)!.execute(args, {} as never))
  for (const name of ['mail_search','mail_read','drive_list','drive_read','search_clippings']) {
    guard = createTurnApprovalGuardState()
    await run(name, { uid: '1', path: '/a.txt' })
    expect(guard, name).toMatchObject({ taintedByPrivateRead: true, taintedByExternalRead: true, taintedByExternalPrivateRead: true })
  }
  for (const name of ['web_fetch','browse_web']) expect(await run(name)).toContain('安全拦截')
  for (const query of ['问'.repeat(61), 'https://example.org','127.0.0.1','a@b.cn','号码12345678', 'ab34'.repeat(6), 'AA/+aa'.repeat(4)]) {
    expect(await run('web_search', { query })).toContain('安全拦截')
  }
  expect(send).not.toHaveBeenCalled()
  await run('web_search', { query: '问'.repeat(60) })
  expect(send).toHaveBeenCalledTimes(1)
  for (const name of ['update_schedule','cancel_schedule','start_background_task','steer_background_task','cancel_background_task']) {
    expect(await run(name)).toContain('安全拦截')
  }
  for (const name of ['manage_todo','manage_ledger']) {
    for (const action of ['delete','update','config','batch_update','done']) expect(await run(name,{ action })).toContain('安全拦截')
  }
  expect(await run('manage_ledger', { action: 'add', amountYuan: 1.25, category: '餐饮' })).toContain('确认卡')
  expect(app.assistantDaily.listLedger()).toHaveLength(0)
  const ticket = svc.bootstrap().pendingApprovals[0]!
  expect(ticket.summary).toContain('1.25')
  const result = await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })
  expect(result.executionState).toBe('succeeded')
  expect(app.assistantDaily.listLedger()[0]?.amountCents).toBe(125)
  const forged = await svc.proposeLocalAction({ sessionId, plan: { ...ticket.localAction!, payload: { action: 'delete', amountYuan: 3 } } })
  expect((await svc.resolveApproval({ ticketId: forged.id, decision: 'approve' })).executionState).toBe('failed')
  expect(app.assistantDaily.listLedger()).toHaveLength(1)
  for (const name of ['search_memory','manage_todo','manage_ledger','list_schedules','read_attachment']) {
    guard = createTurnApprovalGuardState()
    await run(name, { action: 'list', attachmentId: 'no-file' })
    expect(guard.taintedByPrivateRead, name).toBe(true)
  }
  guard = createTurnApprovalGuardState()
  await run('web_search', { query: '杭州' })
  expect(guard).toMatchObject({ taintedByPrivateRead: false, taintedByExternalRead: true })
  const noApproval = createAssistantTools({ ...deps, getAssistantConnectors: () => undefined })
  expect(await noApproval.find(t => t.name === 'manage_todo')!.execute({ action: 'add', title: '禁止' }, {} as never))
    .toMatchObject({ text: expect.stringContaining('下一轮单独确认') })
  expect(app.assistantDaily.listTodos()).toHaveLength(0)
}, 15000)
