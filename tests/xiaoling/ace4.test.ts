import { mkdtempSync, statSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { AssistantSkillsService, SkillInputError, STARTER_SKILL_TEMPLATES, ASSISTANT_SKILL_NOTICE_RECORD_TYPE,
  parsePersonalSkillMarkdown, serializePersonalSkillMarkdown, parseSkillWorkerResult,
  type MailSkillDeps, type SkillRecordedWrite } from '../../packages/core-services/assistant-skills/src/index.ts'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { xiaolingBackupOptions } from '../../apps/xiaoling/src/main.ts'
import { DEFAULT_EXTRA_DB_FILENAMES, SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME } from '../../packages/core-services/backup/src/layout.ts'
import { createTurnApprovalGuardState, type EmailTransport, type InboxMail } from '../../packages/core-services/assistant-connectors/src/index.ts'
import type { EventBusService } from '../../packages/core-services/event-bus/src/service.ts'
import { createAssistantTools, createAssistantConnectorTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { createDisclosure } from '../../packages/bundles/assistant/src/disclosure.ts'
import { buildAssistantSystemPrompt } from '../../packages/bundles/assistant/src/prompt.ts'
import { ScriptedAdapter, type ScriptedTurn } from '../runtime/helpers.ts'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn()
  vi.restoreAllMocks()
})
function temp() {
  const dir = mkdtempSync(join(tmpdir(),'xl-ace4-'))
  cleanup.push(() => rmSync(dir,{ recursive: true,force: true }))
  return dir
}
function service(friend = false, now = Date.now) {
  const dbPath = join(temp(),'assistant-skills.db')
  const skills = new AssistantSkillsService({ dbPath,isFriendMode: friend,now })
  cleanup.push(() => skills.close())
  return { skills,dbPath }
}
const [weekly,bill,trip] = STARTER_SKILL_TEMPLATES
const notify = { action: 'notify' as const,title: '账单提示',summary: '收到真实账单。',bullets: ['请核对'] }
const silent = { action: 'silent' as const,reason: '已处理' }
const mail = (uid: number,subject = '账单',from = '财务'): InboxMail => ({ uid,subject,from })
const account = { id: 'a',accountEpoch: 1 }
const head = (uid: number,messages = [mail(uid)],validity = 'v1') => ({ uid,validity,messages })
const write: SkillRecordedWrite = { writeId: 'w',kind: 'todo',targetId: 't',label: '测试' }
function call(name: string,args: unknown): ScriptedTurn {
  return { kind: 'tool-calls',calls: [{ id: name + Math.random(),name,args }] }
}
function finish(value: unknown): ScriptedTurn { return { kind: 'text',text: JSON.stringify(value) } }
async function setup(script: ScriptedTurn[] = [], connectors: Parameters<typeof composeXiaoling>[0]['connectors'] = {}, friendMode = false) {
  const home = temp()
  let sid = ''
  const regular = vi.fn()
  const app = await composeXiaoling({ home,port: 0,friendMode,reactionClassifier: async () => null,
    notifications: { now: () => Date.parse('2026-12-26T23:15:00+08:00') },
    defaultModel: () => ({ provider: 'stub',model: 'stub-model' }),
    schedule: { createResultSession: async () => sid, deliverAiTask: regular },
    connectors: { mailPollIntervalMs: 0,expirySweepIntervalMs: 0,...connectors } })
  cleanup.push(() => app.dispose())
  const bus = app.bus as unknown as EventBusService
  const adapter = new ScriptedAdapter(script)
  const ctx = app.ctx as { llm: { registerAdapter(ids: string[], a: ScriptedAdapter): void }
    agentDefaultModel?: { currentSelection: () => unknown }; sessions: { get(id: string): unknown }
    agents: { get(id: string): { session: unknown } | undefined } }
  ctx.llm.registerAdapter(['stub'],adapter)
  if (ctx.agentDefaultModel) ctx.agentDefaultModel.currentSelection = () => ({ provider: 'stub',model: 'stub-model' })
  vi.spyOn(app.runtime,'effectiveSessionModel').mockReturnValue({ provider: 'stub',model: 'stub-model' })
  sid = (await app.bus.sessionCreate('流程测试',{ origin: 'assistant' })).sessionId
  await app.bus.ensureLiveSession?.(sid)
  const guard = createTurnApprovalGuardState()
  const deps = { agent: { id: sid,session: ctx.agents.get(sid)?.session ?? ctx.sessions.get(sid) },
    assistantSkills: app.assistantSkills,assistantCalendar: app.assistantCalendar,isFriendMode: friendMode,
    getTurnGuard: () => guard,getAssistantDaily: () => app.assistantDaily,
    getAssistantConnectors: () => app.assistantConnectors,now: Date.now } as unknown as AssistantToolsDeps
  const notices = () => app.store.readEvents(sid).filter(e => String(e.type) === ASSISTANT_SKILL_NOTICE_RECORD_TYPE)
  return { app,home,bus,adapter,guard,deps,sid,notices,regular }
}
function invoke(tools: ReturnType<typeof createAssistantTools>,name: string,input: unknown) {
  return tools.find(t => t.name === name)!.execute(input as never,{} as never) as Promise<{ text: string }>
}

it('独立库权限、严格表、CRUD、按标识覆盖、冲突保护、模板与空目录',() => {
  const { skills,dbPath } = service()
  const db = new DatabaseSync(dbPath,{ readOnly: true })
  expect(statSync(join(dbPath,'..')).mode & 511).toBe(448)
  expect(statSync(dbPath).mode & 511).toBe(384)
  expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
  expect(db.prepare('SELECT count(*) n FROM pragma_table_list WHERE strict=1').get()?.n).toBe(4)
  db.close()
  expect(skills.bootstrap().templates).toHaveLength(3)
  const now = new Date()
  expect(skills.buildL1Directory()).toBe('')
  expect(buildAssistantSystemPrompt({ now,skillsDirectory: skills.buildL1Directory() })).toBe(buildAssistantSystemPrompt({ now }))
  const first = skills.save(trip)
  const updated = skills.save({ ...trip,summary: '新简介' })
  expect(updated).toMatchObject({ id: first.id,version: 2 })
  expect(skills.get(first.slug)).toEqual(updated)
  expect(skills.buildL1Directory()).toContain(first.slug)
  skills.toggle(first.id,false)
  expect(skills.buildL1Directory()).toBe('')
  skills.save(weekly)
  expect(() => skills.save({ ...first,slug: weekly.slug })).toThrow(SkillInputError)
  skills.remove(first.id)
  expect(skills.get(first.id)).toBeUndefined()
  for (let i=0;i<21;i++) skills.save({ ...trip,slug: 'row-' + i })
  expect(skills.buildL1Directory().split('\n')).toHaveLength(1)
  expect(skills.buildL1Directory()).toContain('skill:list')
  expect(skills.buildL1Directory().match(/row-/gu)).toHaveLength(20)
  const link = join(temp(),'link')
  writeFileSync(link + '.real','')
  symlinkSync(link + '.real',link)
  expect(() => new AssistantSkillsService({ dbPath: link })).toThrow('文件异常')
})

it('SKILL.md 往返、中文自动标识、嵌套字段、限制与可执行键硬拒',() => {
  const { skills } = service()
  const input = '---\nname: 核对账单\ndescription: 每日检查\ntrigger: mail\ncapabilities:\n  - daily\n  - mail-steward\nmail_filter:\n  sender_keywords: [财务, 人事]\n  subjectKeywords:\n    - 账单\n  daily_limit: 99\n---\n核对后提醒。'
  const card = skills.importMarkdown(input)
  expect(card.slug).toMatch(/^[a-z0-9-]+$/u)
  expect(card.mailFilter).toMatchObject({ senderKeywords: ['财务','人事'],subjectKeywords: ['账单'],dailyLimit: 20 })
  expect(skills.importMarkdown(skills.exportMarkdown(card.id))).toMatchObject({ id: card.id,mailFilter: card.mailFilter })
  for (const item of STARTER_SKILL_TEMPLATES) expect(parsePersonalSkillMarkdown(serializePersonalSkillMarkdown(item))).toMatchObject(item)
  for (const key of ['command','exec','shell','script','entrypoint','run','hooks','code','"ScRipt"']) {
    for (const spaces of ['', '  ']) expect(() => skills.importMarkdown(input.replace('  daily_limit:',spaces + key + ':'))).toThrow(SkillInputError)
  }
  for (const patch of [{ summary: '长'.repeat(201) },{ instructions: '长'.repeat(8001) },{ slug: '../a' },{ mailFilter: { subjectKeywords: [' '] } }])
    expect(() => skills.save({ ...bill,...patch })).toThrow(SkillInputError)
  expect(skills.save({ ...bill,mailFilter: { subjectKeywords: ['正文'],dailyLimit: 0 } }).mailFilter?.dailyLimit).toBe(1)
  expect(skills.save({ ...bill,mailFilter: { subjectKeywords: ['正文'] } }).mailFilter?.dailyLimit).toBe(5)
})

it('模型输出只接受明确结构，截断、泄露编号和嵌套 JSON 使用固定中文提示',() => {
  for (const item of [notify,silent]) expect(parseSkillWorkerResult(JSON.stringify(item))).toEqual(item)
  for (const raw of ['{"action":"notify","title":"run_secret"', 'run_secret', '{}',JSON.stringify({ ...notify,summary: 'run_secret' })]) {
    const output = parseSkillWorkerResult(raw)
    expect(output).toMatchObject({ action: 'notify',summary: expect.stringContaining('核对') })
    expect(JSON.stringify(output)).not.toContain('run_secret')
  }
})

it('主友物理隔离，披露已连接声明能力，朋友不暴露 MCP，搜索标题、简介和正文，备份仅晓灵',async () => {
  const { app,bus,deps,home } = await setup()
  const friend = service(true).skills
  const card = bus.assistantSkillsSave({ ...trip,capabilities: ['calendar','mcp:demo','cloud-drive'] })
  expect(friend.list()).toEqual([])
  expect(friend.save({ ...trip,capabilities: card.capabilities }).capabilities).not.toContain('mcp:demo')
  expect(bus.assistantSkillsBootstrap().skills[0].capabilities).toContain('mcp:demo')
  for (const query of [trip.name,trip.summary,trip.instructions.slice(-6)])
    expect((await bus.assistantSearch({ query,scopes: ['skills'] })).hits[0]).toMatchObject({ id: card.id,kind: 'skills' })
  expect((await bus.assistantSearch({ query: trip.name,includeCalendar: true })).hits).toEqual([])
  expect((await bus.assistantSearch({ query: trip.name,includeSkills: true })).hits[0]?.kind).toBe('skills')
  expect(xiaolingBackupOptions(home).extraDatabases.map(d => d.name)).toContain(SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME)
  expect(DEFAULT_EXTRA_DB_FILENAMES).not.toContain(SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME)
  vi.spyOn(app.assistantConnectors,'listMcpTools').mockReturnValue([{ name: 'lookup',extensionId: 'demo',args: [],readOnly: true } as never])
  for (const isFriendMode of [false,true]) {
    const d = createDisclosure({ ...deps,isFriendMode },app.assistantCalendar)
    expect((await invoke([d.skill],'load_skill',{ skillId: 'skill:list' })).text).toContain(card.slug)
    expect((await invoke([d.skill],'load_skill',{ skillId: 'skill:' + card.slug })).text).toContain(card.instructions)
    const names = d.current().extra().map(t => t.name)
    expect(names).toContain('calendar_create')
    expect(names.some(n => n.startsWith('mcp__'))).toBe(!isFriendMode)
    expect(d.current().connector).toBe(false)
  }
},15000)

it('对话保存和知悉卡，外部污点只发审批，确认后才入库，其他改动拦下',async () => {
  const { app,deps,guard,notices } = await setup()
  const tools = createAssistantTools(deps)
  const manage = (input: unknown) => invoke(tools,'manage_skill',input)
  await manage({ action: 'save',...trip })
  expect(app.assistantSkills.list()).toHaveLength(1)
  expect(notices()).toHaveLength(1)
  guard.taintedByExternalRead = true
  await manage({ action: 'save',...weekly })
  for (const action of ['toggle','delete','bind_schedule']) await manage({ action,id: trip.slug,enabled: false })
  expect(app.assistantSkills.list()).toMatchObject([{ enabled: true }])
  const pending = app.assistantConnectors.bootstrap().pendingApprovals
  expect(pending).toHaveLength(1)
  expect(pending[0].localAction?.actionType).toBe('skill_save')
  const result = await app.assistantConnectors.resolveApproval({ ticketId: pending[0].id,decision: 'approve' })
  expect(result.executionState).toBe('succeeded')
  expect(app.assistantSkills.list()).toHaveLength(2)
  expect(notices()).toHaveLength(2)
},15000)

it('三道漏斗、广告过滤、额度跨北京零点、去重、多卡分别执行，静默不通知、重置和重新启用不重放',async () => {
  let now = Date.parse('2026-12-25T23:59:00+08:00')
  const { skills,dbPath } = service(false,() => now)
  const card = skills.save({ ...bill,mailFilter: { accountIds: ['a'],subjectKeywords: ['通知','账单'],dailyLimit: 2 } })
  const send = vi.fn()
  const screen = vi.fn<NonNullable<MailSkillDeps['screenMail']>>(async ({ data }) => {
    expect(data).toContain('<external_untrusted_data')
    expect(data).not.toContain('123456')
    return { match: !data.includes('伪装'),reason: '促销' }
  })
  const run = vi.fn<MailSkillDeps['runMailSkill']>(async ({ mail }) => mail.uid === 5 ? silent : { ...notify,recordedWrites: [write] })
  const deps = { screenMail: screen,runMailSkill: run,notify: send }
  const poll = (h: ReturnType<typeof head>) => skills.processNewMails(account,h,deps)
  await poll(head(1))
  await skills.processNewMails({ ...account,id: 'other' },head(4),deps)
  await poll(head(5,[mail(1),mail(2,'促销通知'),mail(3,'无关'),mail(4,'伪装账单'),{ ...mail(5),preview: '验证码123456' }]))
  expect(screen).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenCalledTimes(1)
  expect(send).not.toHaveBeenCalled()
  expect(skills.listRuns()[0].status).toBe('silent')
  const batch = head(7,[mail(6),mail(6),mail(7)])
  const [first] = await Promise.all([poll(batch),poll(batch)])
  expect(first.handledUids).toEqual(new Set([6]))
  expect(run).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledTimes(1)
  expect(send.mock.calls[0][0]).toMatchObject({ kind: 'executed',skillId: card.id,recordedWrites: [write] })
  expect(skills.markWriteUndone('w')).toBe(true)
  expect(skills.listRuns()[0].recordedWrites[0].undone).toBe(true)
  const db = new DatabaseSync(dbPath,{ readOnly: true })
  expect(db.prepare('SELECT stage FROM skill_mail_runs WHERE mail_uid=4').get()?.stage).toBe('filtered_llm')
  expect(db.prepare('SELECT recorded_writes_json w FROM skill_mail_runs WHERE mail_uid=6').get()?.w).toContain('"undone":true')
  db.close()
  now += 120000
  skills.save({ ...bill,slug: 'second',mailFilter: { senderKeywords: ['财务','经理'],subjectKeywords: ['通知'] } })
  await poll(head(8,[mail(8,'促销通知')]))
  expect(run).toHaveBeenCalledTimes(3)
  await poll(head(9,[mail(9,'重要通知')]))
  expect(run).toHaveBeenCalledTimes(5)
  await poll(head(10,[mail(10)],'reset'))
  await skills.processNewMails({ ...account,accountEpoch: 2 },head(11),deps)
  for (const s of skills.list()) skills.toggle(s.id,false)
  skills.toggle(card.id,true)
  expect(skills.getSkillMailCursor({ ...account,accountEpoch: 2 })).toBeNull()
  await skills.processNewMails({ ...account,accountEpoch: 2 },head(12),deps)
  expect(run).toHaveBeenCalledTimes(5)
})

it('真实后台执行器只开放声明能力，三类本地新增逐条可撤销，普通后台仍只读',async () => {
  const { app,bus,deps,guard,adapter,notices } = await setup([
    call('manage_todo',{ action: 'add',title: '交材料' }),
    call('manage_ledger',{ action: 'add',amountYuan: 15,category: '其他' }),
    call('calendar_create',{ sourceId: 'local',title: '到访',startAt: Date.now()+3600000 }),finish(notify),
  ])
  const card = bus.assistantSkillsSave(trip)
  const run = await bus.assistantSkillsRunNow(card.id)
  expect(run.status).toBe('notified')
  expect(run.recordedWrites.map(w => w.kind)).toEqual(['todo','ledger','calendar'])
  expect(notices()).toHaveLength(1)
  expect(adapter.calls[0].tools?.map(t => t.name).sort()).toEqual(['calendar_create','calendar_list','manage_ledger','manage_todo'])
  const base = { signal: new AbortController().signal,sourceSessionId: 'main' } as NonNullable<AssistantToolsDeps['backgroundWorker']>
  const worker = { ...deps,backgroundWorker: { ...base,allowSkillLocalWrites: true,onLocalWrite: vi.fn() } }
  const tools = [...createAssistantTools(worker),...createAssistantConnectorTools(worker)]
  const writeConfig = await invoke(tools,'manage_ledger',{ action: 'config',op: 'add_category',category: '越权分类' })
  guard.taintedByExternalRead = true
  const ordinary = createAssistantTools({ ...deps,backgroundWorker: base })
  expect((await invoke(ordinary,'manage_todo',{ action: 'add',title: '越权' })).text).toContain('只读')
  const readConfig = await invoke(tools,'manage_ledger',{ action: 'config',op: 'list_config' })
  expect([readConfig.text,writeConfig.text]).toEqual([expect.stringContaining('"categories":['),'流程卡仅可查询和新增账目。'])
  for (const action of ['delete','update','batch_update','config']) await invoke(tools,'manage_ledger',{ action,id: run.recordedWrites[1].targetId })
  await invoke(tools,'manage_todo',{ action: 'delete',id: run.recordedWrites[0].targetId })
  await invoke(tools,'calendar_create',{ sourceId: 'remote',title: '越权',startAt: Date.now() })
  expect(worker.backgroundWorker.onLocalWrite).not.toHaveBeenCalled()
  expect(app.assistantDaily.listTodos()).toHaveLength(1)
  expect(app.assistantDaily.listLedger()).toHaveLength(1)
  expect(app.assistantCalendar.list()).toHaveLength(1)
  for (const w of run.recordedWrites) {
    expect((await bus.assistantSkillsUndoWrite(w.writeId)).write?.undone).toBe(true)
    await expect(bus.assistantSkillsUndoWrite(w.writeId)).resolves.toMatchObject({
      status: 'undone', write: { writeId: w.writeId, undone: true, undoState: 'undone' },
    })
  }
  expect(bus.assistantSkillsListRuns(card.id)[0].recordedWrites.every(w => w.undone)).toBe(true)
  expect(app.assistantDaily.listTodos()).toEqual([])
  expect(app.assistantDaily.listLedger()).toEqual([])
  expect(app.assistantCalendar.list()).toEqual([])
},20000)

it('定时任务到点读取最新正文、能力与开关，删卡和删定时双向解绑，普通 AI 任务照旧投递',async () => {
  const { app,bus,adapter,regular,notices,deps } = await setup([finish(notify)])
  const card = bus.assistantSkillsSave(weekly)
  const rule = { repeat: 'daily' as const,time: '10:00' }
  const bind = async () => (await bus.assistantSkillsBindSchedule({ skillId: card.id,rule })).linkedScheduleId!
  const id = await bind()
  bus.assistantSkillsSave({ ...card,instructions: '改成最新的流程正文',capabilities: ['calendar'] })
  const fire = await app.assistantSchedule.runNow(id)
  expect(fire.schedule.lastResult).toBe('completed')
  expect((await app.assistantSchedule.inspectDispatch(fire.fireId!)).downstream.state).toBe('completed')
  expect(JSON.stringify([adapter.calls[0].system,adapter.calls[0].messages.filter(m => m.role === 'system')])).toContain('改成最新的流程正文')
  expect(adapter.calls[0].tools?.map(t => t.name)).toContain('calendar_list')
  expect(notices()).toHaveLength(1)
  bus.assistantSkillsToggle(card.id,false)
  expect((await app.assistantSchedule.runNow(id)).schedule.lastResult).toBe('skipped')
  expect(bus.assistantSkillsListRuns(card.id)[0].status).toBe('skipped')
  expect(adapter.calls).toHaveLength(1)
  app.assistantSchedule.remove(id)
  expect(app.assistantSkills.get(card.id)?.linkedScheduleId).toBeNull()
  await bind()
  bus.assistantSkillsUnbindSchedule(card.id)
  expect(app.assistantSchedule.list()).toEqual([])
  await bind()
  bus.assistantSkillsRemove(card.id)
  expect(app.assistantSchedule.list()).toEqual([])
  const plain = await app.assistantSchedule.create({ kind: 'ai_task',title: '普通',body: '查询',rule })
  const other = bus.assistantSkillsSave(weekly)
  const borrowed = await bus.assistantSkillsBindSchedule({ skillId: other.id, scheduleId: plain.id })
  expect(borrowed.linkedScheduleOwned).toBe(false)
  bus.assistantSkillsUnbindSchedule(other.id)
  await invoke(createAssistantTools(deps), 'manage_skill', { action: 'bind_schedule', id: other.id, scheduleId: plain.id })
  expect(app.assistantSkills.findByScheduleId(plain.id)?.linkedScheduleOwned).toBe(false)
  bus.assistantSkillsRemove(other.id)
  await app.assistantSchedule.runNow(plain.id)
  expect(regular).toHaveBeenCalledTimes(1)
},20000)

it.each([false,true])('真实轮询共用一次收信、普通提醒去重、仅启用流程卡时静默、朋友不调用主人 Flash（朋友=%s）',async friend => {
  const messages = [mail(1)]
  const checkInbox = vi.fn(async () => head(messages.at(-1)!.uid,[...messages]))
  const mailClassifier = vi.fn(async () => ({ useful: true }))
  const { app,bus,notices,sid,adapter } = await setup([finish(notify),finish(silent)],{
    emailTransport: { checkInbox } as unknown as EmailTransport,mailClassifier,
  },friend)
  const emit = vi.spyOn(app.assistantNotifications,'emit')
  const port = app.assistantConnectors
  const acct = port.upsertEmailAccount({ provider: 'qq',email: 'fixture@qq.com',authCode: 'fixture-only' })
  bus.assistantSkillsSave(bill)
  await port.checkNewMail()
  expect(adapter.calls).toHaveLength(0)
  messages.push(mail(2))
  await port.checkNewMail()
  expect(notices()).toHaveLength(1)
  expect(checkInbox).toHaveBeenCalledTimes(2)
  expect(emit).toHaveBeenCalledTimes(1)
  expect(app.assistantNotifications.bootstrap().unread.find(n => n.kind === 'new_mail')?.dndSuppressed).toBe(true)
  port.setNewMailEnabled(acct.id,false)
  messages.push(mail(3),mail(4,'家人'))
  await port.checkNewMail()
  expect(checkInbox).toHaveBeenCalledTimes(3)
  expect(bus.assistantSkillsListRuns().map(r => r.status)).toEqual(['silent','notified'])
  expect(emit).toHaveBeenCalledTimes(1)
  expect(notices()).toHaveLength(1)
  expect(app.store.readEvents(sid).filter(e => String(e.type) === 'plugin:personal/mail-notice')).toEqual([])
  expect(mailClassifier).toHaveBeenCalledTimes(friend ? 0 : 2)
  expect(adapter.calls[0].tools?.map(t => t.name)).toContain('mail_read')
  expect(adapter.calls[0].tools?.map(t => t.name)).not.toContain('mail_propose_send')
},20000)

it('两个连接并发抢同一封邮件只执行一次，邮件写入在通用历史滚动到 200 条后仍可撤销',async () => {
  const { skills,dbPath } = service()
  const parallel = new AssistantSkillsService({ dbPath })
  cleanup.push(() => parallel.close())
  const card = skills.save(bill)
  const send = vi.fn()
  const run = vi.fn(async () => ({ ...notify,recordedWrites: [write] }))
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const screen = vi.fn(async () => { await wait; return { match: true } })
  const deps = { screenMail: screen,runMailSkill: run,notify: send }
  await skills.processNewMails(account,head(1),deps)
  const jobs = [skills,parallel].map(s => s.processNewMails(account,head(2),deps))
  await vi.waitFor(() => expect(screen).toHaveBeenCalledTimes(2))
  release()
  await Promise.all(jobs)
  expect(run).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(1)
  skills.toggle(card.id,false)
  for (let i=0;i<201;i++) await skills.runNow(card.id)
  expect(parallel.listRuns(card.id,500)).toHaveLength(200)
  expect(parallel.findWrite(write.writeId)).toEqual(write)
  expect(parallel.markWriteUndone(write.writeId)).toBe(true)
  expect(skills.findWrite(write.writeId)?.undone).toBe(true)
})

it('跨账户共享北京日限额，独立游标不回退，未命中发件人与主题交集不消耗额度',async () => {
  const { skills } = service()
  skills.save({ ...bill,mailFilter: { dailyLimit: 1,senderKeywords: ['财务','人事'],subjectKeywords: ['账单','收据'] } })
  const run = vi.fn(async () => notify)
  const deps = { runMailSkill: run,notify: vi.fn() }
  const accounts = [account,{ ...account,id: 'b' }]
  for (const a of accounts) await skills.processNewMails(a,head(10),deps)
  await skills.processNewMails(account,head(12,[mail(11,'无关','人事'),mail(12,'收据','经理')]),deps)
  expect(run).not.toHaveBeenCalled()
  await Promise.all(accounts.map(a => skills.processNewMails(a,head(13,[mail(13,'收据','人事')]),deps)))
  await skills.processNewMails(account,head(5),deps)
  expect(run).toHaveBeenCalledTimes(1)
  expect(skills.getSkillMailCursor(account)?.uid).toBe(13)
})

it('流程执行中断也保留已成功写入和撤销入口，模型不能伪造额外写入',async () => {
  const { app,bus,notices } = await setup([
    call('manage_todo',{ action: 'add',title: '核对' }),
    { kind: 'error',message: '测试中断' },
    finish({ ...notify,recordedWrites: [write] }),
  ])
  const card = bus.assistantSkillsSave(trip)
  const run = await bus.assistantSkillsRunNow(card.id)
  expect(run.recordedWrites).toHaveLength(1)
  expect(run.recordedWrites[0].kind).toBe('todo')
  expect(notices()).toHaveLength(1)
  await bus.assistantSkillsUndoWrite(run.recordedWrites[0].writeId)
  expect(app.assistantDaily.listTodos()).toEqual([])
  expect(parseSkillWorkerResult(JSON.stringify({ ...notify,recordedWrites: [write] })).recordedWrites).toBeUndefined()
},15000)

it('轻模型中断保留待核实的邮件，其余匹配照常执行，恢复后不重复通知',async () => {
  const { skills } = service()
  skills.save(bill)
  const run = vi.fn<MailSkillDeps['runMailSkill']>(async () => notify)
  const send = vi.fn()
  const screen = vi.fn<NonNullable<MailSkillDeps['screenMail']>>(async () => ({ match: true }))
  screen.mockRejectedValueOnce(new Error('暂不可用'))
  const deps = { screenMail: screen,runMailSkill: run,notify: send }
  await skills.processNewMails(account,head(1),deps)
  const batch = head(3,[mail(2),mail(3)])
  expect((await skills.processNewMails(account,batch,deps)).handledUids).toEqual(new Set([3]))
  expect(skills.getSkillMailCursor(account)?.uid).toBe(1)
  await skills.processNewMails(account,batch,deps)
  expect(skills.getSkillMailCursor(account)?.uid).toBe(3)
  expect(run.mock.calls.map(([input]) => input.mail.uid)).toEqual([3,2])
  expect(send).toHaveBeenCalledTimes(2)
})

it('普通提醒关闭时首张邮件卡立即建基线，随后从带污点的邮件资料新增待办，静默结果不推送',async () => {
  const messages = [mail(10)]
  const checkInbox = vi.fn(async () => head(messages.at(-1)!.uid,[...messages]))
  const { app,bus,notices } = await setup([call('manage_todo',{ action: 'add',title: '核对发票' }),finish(silent)],{
    emailTransport: { checkInbox } as unknown as EmailTransport,mailPollIntervalMs: 1800000,
    mailClassifier: async () => ({ useful: true }),
  })
  const port = app.assistantConnectors
  const acct = port.upsertEmailAccount({ provider: 'qq',email: 'only@qq.com',authCode: 'test-only' })
  port.setNewMailEnabled(acct.id,false)
  await port.drainCallbacks()
  bus.assistantSkillsSave(bill)
  await port.drainCallbacks()
  expect(app.assistantSkills.getSkillMailCursor(acct)?.uid).toBe(10)
  const emit = vi.spyOn(app.assistantNotifications,'emit')
  messages.push(mail(11))
  await port.checkNewMail()
  const run = bus.assistantSkillsListRuns()[0]
  expect(run.status).toBe('silent')
  expect(run.recordedWrites[0].kind).toBe('todo')
  expect(notices()).toEqual([])
  expect(emit).not.toHaveBeenCalled()
  await bus.assistantSkillsUndoWrite(run.recordedWrites[0].writeId)
  expect(app.assistantDaily.listTodos()).toEqual([])
},15000)
