import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SessionId, createUserMessage, markAgentLoopRequest, type ImageBlock } from '@personal/runtime-core/chat-contract'
import type { Context } from '@personal/runtime-core/composition'
import type { ModelProviderTable } from '@personal/runtime-core/model-config'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { briefingWritingPrompt, collectBriefingData, defaultBriefing, finishBriefing } from '../../apps/xiaoling/src/briefing.ts'
import { ASSISTANT_VISION_FALLBACK_MODEL_KEY } from '../../packages/core-services/event-bus/src/session-contract.ts'
import { setSessionSettingRecord } from '../../packages/core-services/persistence/src/index.ts'
import { ScriptedAdapter } from '../runtime/helpers.ts'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
})

const main = { provider: 'local', model: 'writer' }
const text = (id: string) => ({ id, modalities: ['text' as const] })
const vision = (id: string) => ({ id, modalities: ['text' as const, 'image' as const] })
const catalog = {
  other: { id: 'other', models: [vision('reader-fast'), vision('org/reader')] },
  local: { id: 'local', models: [text('writer'), { id: 'unknown' }, vision('reader'), text('writer-mini'), vision('reader-lite')] },
}
const sourceLabel = '票据.png'
const attachment = {
  attachmentId: 'sha256:' + 'a'.repeat(64), name: sourceLabel, mediaType: 'image/png', bytes: 100, width: 10, height: 10,
} as ImageBlock['attachment']
const signal = new AbortController().signal

async function setup(table: ModelProviderTable = catalog, registered = ['local', 'other'], friendMode = false) {
  const home = mkdtempSync(join(tmpdir(), 'xl-utility-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const app = await composeXiaoling({ home, port: 0, browser: false, friendMode, defaultModel: () => main,
    connectors: { mailPollIntervalMs: 0 } })
  cleanup.push(() => app.dispose())
  const { sessionId } = await app.bus.sessionCreate('测试', { origin: 'assistant' })
  const adapter = new ScriptedAdapter()
  const { llm } = app.ctx as Context
  llm.registerAdapter(registered, adapter)
  vi.spyOn(llm, 'listProviders').mockReturnValue(registered.map(id => ({ id, name: id })))
  const { runtime } = app
  vi.spyOn(runtime.modelProviders, 'table').mockReturnValue(table)
  const ledger = vi.spyOn(app.domain, 'recordDirectSessionUsage')
  const configure = (value: unknown) => setSessionSettingRecord(app.store, {
    sessionId, key: ASSISTANT_VISION_FALLBACK_MODEL_KEY, value,
  })
  const transcribe = () => runtime['transcribeImage']({ sessionId, attachment, sourceLabel, signal })
  return { app, runtime, sessionId, adapter, ledger, configure, transcribe }
}

it('先直读或试读，确认读不了时由同供应商轻量视觉模型代看，按真实调用记账', async () => {
  const { runtime, adapter, sessionId, ledger } = await setup()
  const reader = { provider: 'local', model: 'reader' }
  const unknown = { provider: 'local', model: 'unknown' }
  expect(await runtime.resolveSessionVisionMode(sessionId, reader)).toBe('direct')
  expect(await runtime.resolveSessionVisionMode(sessionId, unknown)).toBe('try-direct')
  expect(adapter.calls).toHaveLength(0)
  runtime.visionFallback.markModelNoVision(unknown.provider, unknown.model)
  expect(await runtime.resolveSessionVisionMode(sessionId, unknown)).toBe('flash-proxy')
  expect(await runtime.resolveSessionVisionMode(sessionId)).toBe('flash-proxy')
  adapter.push({ kind: 'text', text: '合计 80 元' })
  const projected = await runtime.flashVisionProxy.projectMessagesForNonVisionModel({
    sessionId, turnKey: '1', messages: [{ role: 'user', content: [{ type: 'image', attachment }] }],
  })
  expect(JSON.stringify(projected.messages)).toContain('合计 80 元')
  expect(adapter.calls).toMatchObject([{ provider: 'local', model: 'reader-lite' }])
  expect(ledger.mock.calls.map(([row]) => row)).toMatchObject([{
    sessionId, providerId: 'local', modelId: 'reader-lite', costReporting: 'exact',
    usage: { input_tokens: 120, output_tokens: 30 }, extras: { purpose: 'vision_proxy' },
  }])
})

it('显式视觉模型优先，兼容对象和含斜杠的模型名，红灯或已知无法识图则继续选型', async () => {
  const { runtime, adapter, configure, transcribe } = await setup()
  for (const value of [{ provider: 'other', model: 'org/reader' }, 'other/org/reader']) {
    configure(value)
    adapter.push({ kind: 'text', text: '明细' })
    expect(await transcribe()).toBe('明细')
    expect(adapter.calls.at(-1)).toMatchObject({ provider: 'other', model: 'org/reader' })
  }
  vi.spyOn(runtime, 'modelHealth').mockResolvedValueOnce({ light: 'RED', reason: '不可用', latencyMs: 0 })
  runtime.visionFallback.markModelNoVision('local', 'reader-lite')
  adapter.push({ kind: 'text', text: '跨供应商' }, { kind: 'text', text: '普通视觉模型' })
  expect(await transcribe()).toBe('跨供应商')
  expect(adapter.calls.at(-1)).toMatchObject({ provider: 'other', model: 'reader-fast' })
  runtime.visionFallback.markModelNoVision('other', 'reader-fast')
  runtime.visionFallback.markModelNoVision('other', 'org/reader')
  expect(await transcribe()).toBe('普通视觉模型')
  expect(adapter.calls.at(-1)).toMatchObject({ provider: 'local', model: 'reader' })
})

it('仅注册自定义供应商时邮件初筛和流程卡共用轻量模型，分别准确记账', async () => {
  const { runtime, adapter, ledger } = await setup(catalog, ['local'])
  adapter.push({ kind: 'text', text: '{"useful":true,"summary":"会期调整"}' }, { kind: 'text', text: '{"match":true}' })
  expect(await runtime.classifyMail('会议改期', signal)).toEqual({ useful: true, summary: '会期调整' })
  expect(await runtime.screenSkillMail('会期', '会议改期', signal)).toMatchObject({ match: true })
  expect(adapter.calls).toHaveLength(2)
  expect(ledger).toHaveBeenCalledTimes(2)
  for (const call of adapter.calls) expect(call).toMatchObject({ provider: 'local', model: 'writer-mini' })
  for (const [row] of ledger.mock.calls) {
    expect(row).toMatchObject({ sessionId: '__mail_classifier__', providerId: 'local', modelId: 'writer-mini',
      costReporting: 'exact', usage: { input_tokens: 120, output_tokens: 30 }, extras: { purpose: 'mail_classifier' } })
  }
})

it('未注册、纯文字或模态未知的模型不能代看图，无轻量模型时邮件使用有效主模型', async () => {
  const { runtime, sessionId, configure, transcribe, adapter, ledger } = await setup({
    other: catalog.other, local: { id: 'local', models: [text('writer'), { id: 'unknown' }] },
  }, ['local'])
  configure('other/reader-fast')
  expect(await runtime.flashVisionProxy.isAvailable()).toBe(false)
  expect(await runtime.resolveSessionVisionMode(sessionId)).toBe('unavailable')
  await expect(transcribe()).rejects.toThrow('没有可用的识图兜底模型')
  expect(adapter.calls).toHaveLength(0)
  expect(ledger).not.toHaveBeenCalled()
  adapter.push({ kind: 'text', text: '{"useful":false}' })
  expect(await runtime.classifyMail('推广', signal)).toEqual({ useful: false })
  expect(adapter.calls).toMatchObject([main])
})

it('朋友模式仅限当前供应商代看图，邮件两入口均不调用模型', async () => {
  const { runtime, adapter, configure, transcribe } = await setup(catalog, ['local', 'other'], true)
  configure('other/reader-fast')
  adapter.push({ kind: 'text', text: '票据' })
  expect(await transcribe()).toBe('票据')
  expect(adapter.calls).toMatchObject([{ provider: 'local', model: 'reader-lite' }])
  runtime.visionFallback.markModelNoVision('local', 'reader')
  runtime.visionFallback.markModelNoVision('local', 'reader-lite')
  expect(await runtime.flashVisionProxy.isAvailable()).toBe(false)
  await expect(runtime.classifyMail('内容', signal)).rejects.toThrow('邮件分类暂不可用')
  await expect(runtime.screenSkillMail('条件', '内容', signal)).rejects.toThrow('邮件分类暂不可用')
  expect(adapter.calls).toHaveLength(1)
})

it('后台派发与主会话供应商不同时，朋友只在当次派发的供应商内代看图', async () => {
  const { app, adapter, sessionId, configure } = await setup({
    ...catalog, other: { id: 'other', models: [text('worker'), vision('reader-fast')] },
  }, ['local', 'other'], true)
  configure('local/reader-lite')
  adapter.push({ kind: 'text', text: '代看结果' }, { kind: 'text', text: '回答' })
  const request = markAgentLoopRequest({
    provider: 'other', model: 'worker', sessionId: SessionId(sessionId),
    messages: [createUserMessage({ content: [{ type: 'image', attachment }], source: { kind: 'user' } })],
  })
  const chunks = []
  for await (const chunk of (app.ctx as Context).llm.stream(request)) chunks.push(chunk)
  expect(chunks).toContainEqual(expect.objectContaining({ type: 'text-delta', text: '回答' }))
  expect(adapter.calls).toMatchObject([{ provider: 'other', model: 'reader-fast' }, { provider: 'other', model: 'worker' }])
  expect(JSON.stringify(adapter.calls[1]?.messages)).toContain('代看结果')
})

it('晨报写作不限制三条，筛选事实与原始事项两种兜底均保留五项、最多十二项', async () => {
  const { app, sessionId } = await setup()
  expect(briefingWritingPrompt).not.toContain('1～3 条')
  expect(briefingWritingPrompt).toContain('不漏掉当天重要事项')
  const now = Date.parse('2026-12-28T08:00:00+08:00')
  for (const count of [5, 13]) {
    const existing = app.assistantDaily.listTodos({ status: 'open' }).length
    for (let i = existing; i < count; i++) app.assistantDaily.createTodo({ title: '核对材料' + i, priority: 'high' })
    const data = await collectBriefingData(app, sessionId, defaultBriefing, now)
    const titles = data.payload.todos!.map(t => t.title)
    expect(titles).toHaveLength(count)
    const items = titles.map(fact => ({ topic: '待办', fact }))
    const fallback = (text: string) => finishBriefing(data, now, text, signal, async () => '')
    const expected = titles.slice(0, 12)
    expect((await fallback('{"hasNews":false}')).split('\n')).toEqual(['早安。', ...expected])
    expect((await fallback(JSON.stringify({ hasNews: true, items }))).split('\n'))
      .toEqual(['早安。', ...expected.map(title => '待办：' + title)])
  }
})
