import { ASSISTANT_WORKER_TOOL_NAMES, createAssistantTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EngineStore, listAssistantScheduleFires, openEngineDatabase, SCHEMA_VERSION } from '../../packages/core-services/persistence/src/index.ts'
import {
  AssistantScheduleService,
  beijingToMs,
  describeAssistantRule,
  formatBeijingDateTime,
  nextAssistantOccurrence,
  parseBeijingDateTime,
} from '../../packages/core-services/assistant-schedule/src/index.ts'


const dirs: string[] = []
const stores: EngineStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function harness(start: number, options: { deliver?: (input: { sessionId: string; inputId: string; text: string }) => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'batch23-schedule-'))
  dirs.push(dir)
  const dbPath = join(dir, 'engine.db')
  const store = new EngineStore({ dbPath, artifactsDir: join(dir, 'artifacts') })
  stores.push(store)
  const clock = { now: start }
  const delivered: Array<{ sessionId: string; inputId: string; text: string }> = []
  const sessions: string[] = []
  const service = new AssistantScheduleService({
    store,
    now: () => clock.now,
    createResultSession: async ({ title }) => {
      sessions.push(title)
      return `sess-result-${sessions.length}`
    },
    deliverAiTask: options.deliver ?? ((input) => { delivered.push(input) }),
  })
  return { store, service, clock, delivered, sessions, dbPath, dir }
}

const BJ = (y: number, mo: number, d: number, h: number, mi: number) => beijingToMs(y, mo, d, h, mi)

describe('北京时间规则计算', () => {
  it('每天 / 工作日 / 每周 / 每月 的下一次，按北京时间（含 UTC 16:00 跨日边界）', () => {
    // 北京 2026-12-09 周三 23:59 = UTC 15:59
    const t = BJ(2026, 12, 9, 23, 59)
    expect(nextAssistantOccurrence({ repeat: 'daily', time: '08:00' }, t)).toBe(BJ(2026, 12, 10, 8, 0))
    // 北京 12-10 00:30（UTC 12-09 16:30）：今天 08:00 还没到
    expect(nextAssistantOccurrence({ repeat: 'daily', time: '08:00' }, BJ(2026, 12, 10, 0, 30))).toBe(BJ(2026, 12, 10, 8, 0))
    // 恰好等于不算（严格晚于）
    expect(nextAssistantOccurrence({ repeat: 'daily', time: '08:00' }, BJ(2026, 12, 10, 8, 0))).toBe(BJ(2026, 12, 11, 8, 0))
    // 周五 09:00 之后的工作日 → 下周一
    expect(nextAssistantOccurrence({ repeat: 'weekdays', time: '08:00' }, BJ(2026, 12, 11, 9, 0))).toBe(BJ(2026, 12, 14, 8, 0))
    // 每周日（7）
    expect(nextAssistantOccurrence({ repeat: 'weekly', time: '20:00', weekday: 7 }, t)).toBe(BJ(2026, 12, 13, 20, 0))
    // 每月 31 号遇小月取最后一天；跨年
    expect(nextAssistantOccurrence({ repeat: 'monthly', time: '09:00', monthDay: 31 }, BJ(2027, 1, 31, 10, 0))).toBe(BJ(2027, 2, 28, 9, 0))
    expect(nextAssistantOccurrence({ repeat: 'monthly', time: '09:00', monthDay: 15 }, BJ(2026, 12, 20, 0, 0))).toBe(BJ(2027, 1, 15, 9, 0))
    // 一次性：过去返回 null
    expect(nextAssistantOccurrence({ repeat: 'once', at: t - 1 }, t)).toBeNull()
  })

  it('人话格式与日期解析', () => {
    const now = BJ(2026, 12, 9, 15, 0)
    expect(formatBeijingDateTime(BJ(2026, 12, 10, 10, 0), now)).toBe('明天 10:00')
    expect(formatBeijingDateTime(BJ(2026, 12, 12, 10, 0), now)).toBe('12/12 周六 10:00')
    expect(formatBeijingDateTime(BJ(2027, 1, 3, 7, 5), now)).toBe('2027/1/3 周日 07:05')
    expect(describeAssistantRule({ repeat: 'weekly', time: '08:00', weekday: 1 }, now)).toBe('每周一 08:00')
    expect(describeAssistantRule({ repeat: 'monthly', time: '08:00', monthDay: 15 }, now)).toBe('每月 15 号 08:00')
    expect(parseBeijingDateTime('2026-12-10 10:00')).toBe(BJ(2026, 12, 10, 10, 0))
    expect(parseBeijingDateTime('2026-02-30 10:00')).toBeNull()
  })
})

describe('schema v32', () => {
  it('全新库含两张新表且 version=33', () => {
    const h = harness(BJ(2026, 12, 9, 10, 0))
    expect(SCHEMA_VERSION).toBe(33)
    const db = openEngineDatabase({ dbPath: h.dbPath })
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'assistant_schedule%'").all() as Array<{ name: string }>).map((r) => r.name).sort()
    expect(tables).toEqual(['assistant_schedule_fires', 'assistant_schedules'])
    db.close()
  })
})

describe('到点触发', () => {
  it('提醒到点只触发一次，进收件箱；一次性触发后结束', async () => {
    const h = harness(BJ(2026, 12, 9, 9, 0))
    const view = await h.service.create({ kind: 'reminder', title: '交材料', rule: { repeat: 'once', at: BJ(2026, 12, 9, 10, 0) }, sourceSessionId: 's1' })
    expect(view.status).toBe('active')
    expect(view.push).toBe(true)
    expect((await h.service.tick()).fired).toEqual([])
    h.clock.now = BJ(2026, 12, 9, 10, 0, ) + 5_000
    const [a, b] = await Promise.all([h.service.tick(), h.service.tick()])
    expect(a.fired).toEqual([view.id])
    expect(b).toBe(a)
    expect((await h.service.tick()).fired).toEqual([])
    expect(h.service.get(view.id).status).toBe('done')
    const inbox = h.service.inbox()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({ scheduleId: view.id, title: '交材料', late: false, sourceSessionId: 's1' })
    // 第二个服务实例（模拟重启 / 另一进程）同一时刻也不重复触发
    const twin = new AssistantScheduleService({ store: h.store, now: () => h.clock.now })
    expect((await twin.tick()).fired).toEqual([])
    expect(listAssistantScheduleFires(h.store, view.id)).toHaveLength(1)
  })

  it('错过多次只补发一次（默认补发，标记补发）；跳过策略记为跳过、不进收件箱', async () => {
    const h = harness(BJ(2026, 12, 9, 7, 0))
    const catchUp = await h.service.create({ kind: 'reminder', title: '喝水', rule: { repeat: 'daily', time: '08:00' } })
    const skip = await h.service.create({ kind: 'reminder', title: '站起来', rule: { repeat: 'daily', time: '08:00' }, missedPolicy: 'skip' })
    h.clock.now = BJ(2026, 12, 12, 9, 0) // 停机三天
    const report = await h.service.tick()
    expect(report.fired).toEqual([catchUp.id])
    expect(report.skipped).toEqual([skip.id])
    const inbox = h.service.inbox()
    expect(inbox).toHaveLength(1)
    expect(inbox[0]).toMatchObject({ scheduleId: catchUp.id, late: true, occurrenceAt: BJ(2026, 12, 12, 8, 0) })
    expect(h.service.get(catchUp.id).nextAt).toBe(BJ(2026, 12, 13, 8, 0))
    expect(h.service.get(skip.id).lastResult).toBe('skipped')
  })

  it('稍后提醒：标记已读后按新时间重新出现', async () => {
    const h = harness(BJ(2026, 12, 9, 9, 59))
    await h.service.create({ kind: 'reminder', title: '开会', rule: { repeat: 'once', at: BJ(2026, 12, 9, 10, 0) } })
    h.clock.now = BJ(2026, 12, 9, 10, 0)
    await h.service.tick()
    const [item] = h.service.inbox()
    h.service.snooze(item!.fireId, 10)
    expect(h.service.inbox()).toHaveLength(0)
    h.clock.now = BJ(2026, 12, 9, 10, 10)
    expect(h.service.inbox()[0]).toMatchObject({ fireId: item!.fireId, snoozeCount: 1 })
    h.service.markRead(item!.fireId)
    expect(h.service.inbox()).toHaveLength(0)
  })

  it('稍后提醒不受网页 20 条上限影响，同轮只回调一次，已读和删除不再触发', async () => {
    const h = harness(BJ(2026, 12, 9, 9, 0))
    const due: string[] = []
    const svc = new AssistantScheduleService({
      store: h.store, now: () => h.clock.now,
      onFired: ({ fire }) => { if (fire.snoozeCount > 0) due.push(fire.id) },
    })
    const rule = { repeat: 'daily', time: '11:00' } as const
    const reminder = await svc.create({ kind: 'reminder', title: '喝水', rule })
    const deleted = await svc.create({ kind: 'reminder', title: '取消', rule })
    const ids = []
    for (let i = 0; i < 22; i++) {
      const id = (await svc.runNow(reminder.id)).fireId!
      ids.push(id)
      svc.snooze(id, 10)
    }
    svc.markRead(ids.pop()!)
    svc.snooze((await svc.runNow(deleted.id)).fireId!, 10)
    svc.remove(deleted.id)
    h.clock.now += 600_000
    await svc.tick()
    await svc.tick()
    expect(due.sort()).toEqual(ids.sort())
  })

  it('AI 任务：待确认不执行；确认后建结果对话，到点投递到结果对话；投递失败如实记录', async () => {
    const h = harness(BJ(2026, 12, 9, 7, 0))
    const proposed = await h.service.create(
      { kind: 'ai_task', title: '每日 AI 新闻', body: '总结 AI 新闻', rule: { repeat: 'daily', time: '08:00' } },
      { pendingConfirm: true },
    )
    expect(proposed).toMatchObject({ status: 'pending_confirm', nextAt: null, resultSessionId: null })
    h.clock.now = BJ(2026, 12, 9, 8, 1)
    expect((await h.service.tick()).fired).toEqual([])
    const confirmed = await h.service.confirm(proposed.id)
    expect(confirmed).toMatchObject({ status: 'active', resultSessionId: 'sess-result-1', nextAt: BJ(2026, 12, 10, 8, 0) })
    expect(h.sessions).toEqual(['定时任务 · 每日 AI 新闻'])
    h.clock.now = BJ(2026, 12, 10, 8, 0)
    await h.service.tick()
    expect(h.delivered).toHaveLength(1)
    expect(h.delivered[0]).toMatchObject({ sessionId: 'sess-result-1' })
    expect(h.delivered[0]!.text).toContain('【定时任务 · 每日 AI 新闻】总结 AI 新闻')
    expect(h.service.inbox()).toHaveLength(0) // AI 任务不进提醒收件箱
    await h.service.runNow(proposed.id)
    expect(h.delivered).toHaveLength(2)
    expect(h.service.get(proposed.id).nextAt).toBe(BJ(2026, 12, 11, 8, 0))

    const failing = harness(BJ(2026, 12, 9, 7, 0), { deliver: () => { throw new Error('队列不可用') } })
    const task = await failing.service.create({ kind: 'ai_task', title: 'x', body: 'y', rule: { repeat: 'daily', time: '08:00' } })
    failing.clock.now = BJ(2026, 12, 9, 8, 0)
    const report = await failing.service.tick()
    expect(report.failed).toEqual([{ scheduleId: task.id, reason: '队列不可用' }])
    expect(failing.service.get(task.id)).toMatchObject({ lastResult: 'failed', lastError: '队列不可用' })
  })

  it('暂停 / 恢复 / 删除；过去的一次性时间拒绝', async () => {
    const h = harness(BJ(2026, 12, 9, 7, 0))
    const view = await h.service.create({ kind: 'reminder', title: 'a', rule: { repeat: 'daily', time: '08:00' } })
    expect(h.service.setEnabled(view.id, false)).toMatchObject({ status: 'paused', nextAt: null })
    h.clock.now = BJ(2026, 12, 9, 8, 30)
    expect((await h.service.tick()).fired).toEqual([])
    expect(h.service.setEnabled(view.id, true).nextAt).toBe(BJ(2026, 12, 10, 8, 0))
    h.service.remove(view.id)
    expect(h.service.list()).toHaveLength(0)
    await expect(h.service.create({ kind: 'reminder', title: 'b', rule: { repeat: 'once', at: BJ(2026, 12, 9, 8, 0) } })).rejects.toThrow('已经过去')
  })
})

describe('模型工具', () => {
  it('后台助手只读日程，实际可查询提醒，主对话保留写入和正确的结果去向', async () => {
    const { service, clock } = harness(BJ(2026, 12, 23, 8, 0))
    await service.create({ kind: 'reminder', title: '交材料', rule: { repeat: 'daily', time: '10:00' } })
    const deps: AssistantToolsDeps = {
      agent: { id: 'bgt-briefing', session: { ownEvents: () => [] } } as unknown as AssistantToolsDeps['agent'],
      getAssistantSchedule: () => service, getPersonalMemory: () => undefined,
      getSearchProvider: () => undefined, getFetch: () => fetch, now: () => clock.now,
    }
    const tools = createAssistantTools({
      ...deps,
      backgroundWorker: { taskId: 'briefing', attempt: 1, signal: new AbortController().signal, sourceSessionId: 'main', onFileCreated: () => {} },
    })
    const main = createAssistantTools(deps)
    const writes = ['create_reminder', 'propose_scheduled_task', 'update_schedule', 'cancel_schedule']
    for (const names of [ASSISTANT_WORKER_TOOL_NAMES, tools.map(tool => tool.name)]) {
      expect(names).toContain('list_schedules')
      for (const name of writes) expect(names).not.toContain(name)
    }
    expect(main.map(tool => tool.name)).toEqual(expect.arrayContaining(writes))
    expect(main.find(tool => tool.name === 'propose_scheduled_task')?.description).toContain('结果会发到主对话里')
    const list = tools.find(tool => tool.name === 'list_schedules')!.execute as (args: Record<string, never>) => Promise<{ text: string }>
    expect((await list({})).text).toContain('交材料')
  })

  it('create_reminder（相对 / 绝对）、propose、list、update、cancel', async () => {
    const h = harness(BJ(2026, 12, 9, 15, 0))
    const relative = await h.service.executeTool('create_reminder', { content: '喝水', inMinutes: 2 }, { sessionId: 's1' })
    expect(relative.notice?.kind).toBe('created')
    expect(relative.notice?.schedule.nextAt).toBe(BJ(2026, 12, 9, 15, 2))
    const absolute = await h.service.executeTool('create_reminder', { content: '交季度复盘材料', datetime: '2026-12-10 10:00' }, { sessionId: 's1' })
    expect(absolute.text).toContain('明天 10:00')
    const proposal = await h.service.executeTool('propose_scheduled_task', { title: '每日 AI 新闻', instruction: '总结', repeat: 'daily', time: '8:00' }, { sessionId: 's1' })
    expect(proposal.notice).toMatchObject({ kind: 'proposed', schedule: { status: 'pending_confirm', ruleText: '每天 08:00' } })
    expect(proposal.text).toContain('确认创建')
    const listed = await h.service.executeTool('list_schedules', {}, { sessionId: 's1' })
    expect(listed.text).toContain('现在北京时间 2026-12-09 15:00')
    expect(listed.text).toContain('待确认')
    const id = proposal.notice!.schedule.id
    const updated = await h.service.executeTool('update_schedule', { id, repeat: 'daily', time: '07:30' }, { sessionId: 's1' })
    expect(updated.notice?.schedule.ruleText).toBe('每天 07:30')
    const cancelled = await h.service.executeTool('cancel_schedule', { id: absolute.notice!.schedule.id }, { sessionId: 's1' })
    expect(cancelled.notice?.kind).toBe('cancelled')
    const bad = await h.service.executeTool('create_reminder', { content: 'x', datetime: '明天十点' }, { sessionId: 's1' })
    expect(bad.text).toContain('没有成功')
    expect(bad.notice).toBeUndefined()
  })
})

describe('复验加固', () => {
  it('快速连点两次「确认创建」只建一个结果对话', async () => {
    const h = harness(BJ(2026, 12, 9, 7, 0))
    const proposed = await h.service.create(
      { kind: 'ai_task', title: '晨报', body: '总结新闻', rule: { repeat: 'daily', time: '08:00' } },
      { pendingConfirm: true },
    )
    const [a, b] = await Promise.all([h.service.confirm(proposed.id), h.service.confirm(proposed.id)])
    expect(h.sessions).toEqual(['定时任务 · 晨报'])
    expect(a.resultSessionId).toBe('sess-result-1')
    expect(b.resultSessionId).toBe('sess-result-1')
    expect(h.service.get(proposed.id)).toMatchObject({ status: 'active' })
  })

  it('AI 任务的结果对话里只能查看，不能建 / 改 / 取消定时任务（防联网内容夹带指令）', async () => {
    const h = harness(BJ(2026, 12, 9, 7, 0))
    const task = await h.service.create({ kind: 'ai_task', title: '晨报', body: '总结新闻', rule: { repeat: 'daily', time: '08:00' } })
    const resultSid = task.resultSessionId!
    for (const [name, args] of [
      ['create_reminder', { content: '喝水', inMinutes: 30 }],
      ['propose_scheduled_task', { title: '多花钱', body: '每分钟搜一次', repeat: 'daily', time: '09:00' }],
      ['update_schedule', { id: task.id, body: '改掉指令' }],
      ['cancel_schedule', { id: task.id }],
    ] as const) {
      const result = await h.service.executeTool(name, args as Record<string, unknown>, { sessionId: resultSid })
      expect(result.text).toContain('结果对话里不能')
      expect(result.notice).toBeUndefined()
    }
    expect(h.service.get(task.id)).toMatchObject({ status: 'active', body: '总结新闻' })
    expect(h.service.list()).toHaveLength(1)
    expect((await h.service.executeTool('list_schedules', {}, { sessionId: resultSid })).text).toContain('晨报')
    // 普通对话照常可用
    expect((await h.service.executeTool('create_reminder', { content: '喝水', inMinutes: 30 }, { sessionId: 'normal' })).notice?.kind).toBe('created')
  })
})
