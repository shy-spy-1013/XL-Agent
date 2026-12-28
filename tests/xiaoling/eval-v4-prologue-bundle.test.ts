import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { defaultBriefing } from '../../apps/xiaoling/src/briefing.ts'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { buildAssistantSystemPrompt, buildBackgroundTaskSystemPrompt } from '../../packages/bundles/assistant/src/prompt.ts'
import { createAssistantTools, WorkerResearch, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { createTurnApprovalGuardState } from '../../packages/core-services/assistant-connectors/src/index.ts'
import { ScriptedAdapter } from '../runtime/helpers.ts'

const url = 'https://example.org/report'
const blocked = { error: expect.stringContaining('安全拦截') }
const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

async function setup() {
  const home = mkdtempSync(join(tmpdir(), 'assistant-tools-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const app = await composeXiaoling({ home, connectors: { mailPollIntervalMs: 0 } })
  cleanup.push(() => app.dispose())
  return app
}

async function harness(mode: 'background' | 'foreground' | 'briefing' = 'background') {
  const app = await setup()
  const guard = createTurnApprovalGuardState()
  const send = vi.fn(async () => new Response('来源正文'))
    .mockResolvedValueOnce(new Response(`<a class="result__a" href="${url}">来源</a>`))
  const lookup = vi.fn(async () => [{ address: '93.184.216.34' }])
  const executeAction = vi.spyOn(app.assistantBrowser!, 'executeAction').mockRejectedValue(new Error('禁止浏览'))
  vi.spyOn(app.assistantBrowser!, 'fetchReadablePage').mockRejectedValue(new Error('禁止浏览'))
  const deps: AssistantToolsDeps = {
    agent: { id: 'test', session: { ownEvents: () => [] } } as unknown as AssistantToolsDeps['agent'],
    getTurnGuard: () => guard, markTurnTainted: () => { guard.taintedByExternalRead = true },
    getAssistantClippings: () => app.assistantClippings, getPersonalMemory: () => app.personalMemory,
    getAssistantSchedule: () => app.assistantSchedule,
    getAssistantBrowser: () => app.assistantBrowser,
    getSearchProvider: () => undefined, getFetch: () => send, getLookup: () => lookup, now: Date.now,
    backgroundWorker: mode === 'foreground' ? undefined : {
      taskId: 'task', attempt: 1, sourceSessionId: 'source', onFileCreated: () => {},
      signal: new AbortController().signal, briefing: mode === 'briefing', readOnlyFinish: false,
      research: new WorkerResearch({ startedAt: Date.now(), now: Date.now, timeoutMs: 60_000 }),
    },
  }
  const tools = createAssistantTools(deps)
  const run = (name: string, args: Record<string, unknown> = {}) =>
    tools.find(t => t.name === name)!.execute(args, {} as never)
  return { app, guard, send, lookup, executeAction, tools, run }
}

it('后台查记忆、搜网后剪藏为空，仅允许原样抓取本轮搜索链接', async () => {
  const { app, run, guard, send, lookup, executeAction } = await harness()
  app.personalMemory.save({ category: 'preference', content: '偏好静音设备' })
  expect(await run('search_memory', { query: '静音' })).toMatchObject({ text: expect.stringContaining('静音设备') })
  expect(await run('web_search', { query: '设备参数' })).toMatchObject({ results: [{ url }] })
  expect(await run('search_clippings')).toEqual({ text: '没有找到匹配的剪藏。' })
  expect(guard).toMatchObject({ taintedByPrivateRead: true, taintedByExternalRead: true, taintedByExternalPrivateRead: false })
  expect(guard.searchResultUrls?.has(url)).toBe(true)
  for (const other of [url + '?utm_source=private', url + '#private', 'https://example.org/other']) {
    expect(await run('web_fetch', { url: other })).toMatchObject(blocked)
  }
  expect(await run('browse_web', { action: 'open', url })).toMatchObject(blocked)
  for (const query of ['私'.repeat(61), 'https://example.org', 'user@example.org', '电话12345678']) {
    expect(await run('web_search', { query })).toMatchObject(blocked)
  }
  expect(executeAction).not.toHaveBeenCalled()
  expect(lookup).not.toHaveBeenCalled()
  expect(send).toHaveBeenCalledTimes(1)
  expect(await run('web_fetch', { url })).toMatchObject({ content: '来源正文' })
  expect(send).toHaveBeenCalledTimes(2)
})

it.each(['search_clippings', 'search_memory', 'list_schedules'])('后台 %s 后首次联网也要防外泄，可以用短词公开搜索', async name => {
  const { guard, run, send, lookup, executeAction } = await harness()
  await run(name, name === 'search_memory' ? { query: '偏好' } : {})
  expect(guard).toMatchObject({ taintedByPrivateRead: true, taintedByExternalRead: false, taintedByExternalPrivateRead: false })
  expect(await run('web_fetch', { url })).toMatchObject(blocked)
  expect(await run('browse_web', { action: 'open', url })).toMatchObject(blocked)
  expect(await run('web_search', { query: '私'.repeat(61) })).toMatchObject(blocked)
  expect(lookup).not.toHaveBeenCalled()
  expect(executeAction).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(await run('web_search', { query: '公开资料' })).toMatchObject({ results: [{ url }] })
})

it('后台剪藏命中后再空查也不解除对原样链接的拦截', async () => {
  const { app, run, guard, lookup } = await harness()
  app.assistantClippings.saveRecord({
    kind: 'web_clip', category: '攻略', title: '出游', topicSummary: '周末出游', summary: '提前预约',
    beijingDate: '2026-12-28', tags: [], keyPoints: [], excerpt: '出游指南', sourceUrl: url, sourceLabel: '指南',
  })
  expect(await run('search_clippings')).toMatchObject({ text: expect.stringContaining('提前预约') })
  expect(guard).toMatchObject({ taintedByPrivateRead: true, taintedByExternalRead: true, taintedByExternalPrivateRead: true })
  await run('web_search', { query: '出游指南' })
  expect(guard.searchResultUrls?.has(url)).toBe(true)
  expect(await run('search_clippings', { query: '海洋生物' })).toEqual({ text: '没有找到匹配的剪藏。' })
  expect(await run('web_fetch', { url })).toMatchObject(blocked)
  expect(lookup).not.toHaveBeenCalled()
})

it('前台在剪藏查询执行前已设置全部标记，即使结果为空', async () => {
  const { app, run, guard } = await harness('foreground')
  vi.spyOn(app.assistantClippings, 'search').mockImplementationOnce(() => {
    expect(guard).toMatchObject({ taintedByPrivateRead: true, taintedByExternalRead: true, taintedByExternalPrivateRead: true })
    return []
  })
  await run('search_clippings')
  await run('web_search', { query: '公开资料' })
  expect(await run('web_fetch', { url })).toMatchObject(blocked)
})

it('晨报即使未指定只读也仅可搜网和抓取，共用两次核查额度', async () => {
  const { tools, run, send } = await harness('briefing')
  expect(tools.map(t => t.name).sort()).toEqual(['web_fetch', 'web_search'])
  await run('web_search', { query: '天气' })
  expect(await run('web_fetch', { url })).toMatchObject({ content: '来源正文' })
  await expect(run('web_search', { query: '气温' })).rejects.toThrow('晨报核查次数已用完')
  expect(send).toHaveBeenCalledTimes(2)
})

it('定时晨报实际发送的筛选提示和工具均只读', async () => {
  const app = await setup()
  const { sessionId } = await app.bus.sessionCreate('晨报', { origin: 'assistant' })
  app.assistantDaily.createTodo({ title: '核对材料', priority: 'high' })
  const adapter = new ScriptedAdapter([{ kind: 'text', text: '早安，记得核对材料。' }])
  const ctx = app.ctx as { llm: { registerAdapter(ids: string[], adapter: ScriptedAdapter): void } }
  ctx.llm.registerAdapter(['stub'], adapter)
  vi.spyOn(app.runtime, 'effectiveSessionModel').mockReturnValue({ provider: 'stub', model: 'stub-model' })
  const task = app.assistantTasks.dispatch({ source: 'schedule', sourceSessionId: sessionId,
    sourceSessionTitle: '晨报', title: '定时 · 每日晨报', goal: defaultBriefing, sourceTurn: null })
  await vi.waitFor(() => expect(app.assistantTasks.get(task.id).status).toBe('done'), { timeout: 5000 })
  const filter = adapter.calls[0]!
  expect(filter.tools?.map(t => t.name).sort()).toEqual(['web_fetch', 'web_search'])
  const prompt = JSON.stringify(filter.messages.filter(m => m.role === 'system'))
  expect(prompt).toContain('只读探查与汇总')
  expect(prompt).toContain('合计最多 2 次')
  expect(prompt).toContain('严禁创建或修改任何提醒、待办或日程')
  expect(prompt).not.toMatch(/create_reminder|提议待批准提醒/)
}, 15_000)

it('公开调研不先查私密资料，缺一手来源如实标注，主对话克制联网', () => {
  const now = new Date()
  const background = buildBackgroundTaskSystemPrompt({ now, goal: '比较产品', maxSteps: 10 })
  expect(background).toMatch(/纯公开产品.*不要先调用 search_memory、search_clippings 或 list_schedules/)
  expect(background).toMatch(/40 字.*网址.*隐私/)
  expect(background).toMatch(/web_fetch.*真实来源链接/)
  expect(background).toMatch(/工具报错.*安全拦截.*一手来源.*严禁凭印象编造参数.*无法核实/)
  const main = buildAssistantSystemPrompt({ now })
  expect(main).toMatch(/常识.*通用概念.*常驻记忆.*直接作答.*无需联网/)
  expect(main).toMatch(/实时价格.*时刻表.*web_search.*1–2 次.*避免反复换词/)
})
