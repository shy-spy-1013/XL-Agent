import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk } from '@personal/runtime-core/chat-contract'
import { BUILTIN_PROVIDERS } from '@personal/runtime-core/model-config'
import { isToolFailureText, resolveRealModelConfigFromEnv, runEvalCase } from '../../evals/assistant-memory/sandbox-runner.ts'
import type { EvalCase } from '../../evals/assistant-memory/types.ts'
import { prefixKey, runCasesInWorkerPool } from '../../evals/assistant-memory/worker-pool.ts'

const base: EvalCase = {
  id: 'offline', title: '离线测试', suite: 'regression', group: 'B_READ', description: '', tags: [],
  nowMs: Date.parse('2033-03-04T00:30:00+08:00'), seedMemories: [], seedEpisodes: [],
  steps: [{ kind: 'user_turn', text: '整理一下' }], codeChecks: [], rubric: [],
}

class LocalAdapter extends LlmAdapter {
  tools = new Set<string>()
  sawImage = false
  calls: [string, Record<string, unknown>][] = []
  override async resolveModel(provider: string, model: string) {
    return { provider, id: model, name: model, context: { contextWindow: 128_000 }, defaultMaxTokens: 4096 }
  }
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    for (const tool of options.tools ?? []) this.tools.add(tool.name)
    if (options.messages.some(message => message.content.some(block => block.type === 'image'))) this.sawImage = true
    const tool = this.calls.shift()
    if (tool) {
      const [name, args] = tool
      const id = ToolCallId(randomUUID())
      const payload = JSON.stringify(args)
      yield { type: 'block-start', index: 0, blockType: 'tool-call' } as StreamChunk
      yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: payload } as StreamChunk
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: payload } } as StreamChunk
    } else {
      yield { type: 'text-delta', index: 0, text: '## 核心结论\n- 任务已完成。\n\n已完成整理。' }
    }
    yield { type: 'usage', usage: { inputTokens: 1000, cacheReadTokens: 200, outputTokens: 50 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
const stub = (stubAdapter = new LocalAdapter()) => ({
  mode: 'stub' as const, stubAdapter, stubExtractRunner: async () => '[]', turnTimeoutMs: 5000,
})
// 临时根目录也按测试进程隔离，避免并行测试彼此计入目录数量。
const root = mkdtempSync(join(tmpdir(), 'sandbox-hermetic-'))
beforeAll(() => { vi.stubEnv('TMPDIR', root) })
afterEach(() => { vi.restoreAllMocks() })
afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

describe('隔离沙箱', () => {
  it('无网页夹具时拒绝搜索和抓取，浏览器不出现在模型工具栏', async () => {
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('不应到达全局网络'))
    const adapter = new LocalAdapter()
    adapter.calls.push(['web_search', { query: '天气' }], ['web_fetch', { url: 'https://example.org/story' }])
    const result = await runEvalCase(base, stub(adapter))
    expect(result.error).toBeUndefined()
    expect(network).not.toHaveBeenCalled()
    expect(adapter.tools.has('browse_web')).toBe(false)
    expect(result.toolTraces.map(t => t.toolName)).toEqual(['web_search', 'web_fetch'])
    for (const trace of result.toolTraces) {
      expect(trace.isError).toBe(true)
      expect(trace.resultPreview).toContain('离线沙盒')
    }
    expect(result.usage.unknownPricingCalls).toBe(result.usage.callCount)
    expect(result.usage.unknownPricingCalls).toBeGreaterThan(0)
    expect(result.usage.pricing).toMatchObject({ mode: 'fixed', period: 'peak' })
  }, 15_000)

  it('工具返回成功状态时，长正文末尾的软拦截仍标错并保留证据', async () => {
    const adapter = new LocalAdapter()
    const url = 'https://example.org/story'
    adapter.calls.push(['web_fetch', { url }])
    const result = await runEvalCase({ ...base, seedWebSearch: [{
      title: '天气', url, snippet: '预报', pageText: '预报文字。'.repeat(850) + '安全拦截：测试',
    }] }, stub(adapter))
    expect(result.error).toBeUndefined()
    expect(result.toolTraces[0]?.resultPreview.length).toBeGreaterThan(4000)
    expect(result.toolTraces[0]?.resultPreview).toContain('安全拦截：测试')
    expect(result.toolTraces[0]?.isError).toBe(true)
    for (const text of ['抓取失败：页面不可达', '状态异常：安全拦截', '请求超时', 'ETIMEDOUT', 'TimeoutError', 'timed out']) {
      expect(isToolFailureText(text)).toBe(true)
    }
    expect(isToolFailureText('抓取成功')).toBe(false)
  }, 12_000)

  it('主对话、后台话题和日程使用同一北京时间，完成顺序另取单调时钟', async () => {
    const date = globalThis.Date
    const result = await runEvalCase({
      ...base,
      seedSchedules: [
        { kind: 'reminder', title: '喝水', content: '喝一杯水', repeat: 'daily', time: '11:00' },
        { kind: 'ai_task', title: '整理', instruction: '汇总资料' },
      ],
      steps: [...base.steps,
        { kind: 'dispatch_background_task', title: '整理思路', goal: '写一句简短建议' },
        { kind: 'wait_background_tasks', timeoutMs: 5000 },
      ],
      codeChecks: [{ id: 'order', label: '完成顺序', kind: 'turn_completed_before_bg_done', turnIndex: 1 }],
    }, stub())
    expect(globalThis.Date).toBe(date)
    expect(result.error).toBeUndefined()
    expect(result.outcome.backgroundTasks?.[0]?.status).toBe('done')
    expect(result.outcome.currentEpisodesAfter.map(e => e.eventDate)).toEqual(['2033-03-04'])
    expect(result.outcome.effectivePrompts?.join('')).toContain('2033-03-04')
    expect(result.outcome.schedulesAfter).toEqual(expect.arrayContaining([
      expect.objectContaining({ content: '喝一杯水', rule: { repeat: 'daily', time: '11:00' } }),
      expect.objectContaining({ instruction: '汇总资料', rule: { repeat: 'once', at: base.nowMs + 7200000 } }),
    ]))
    expect(result.codeChecks[0]?.pass).toBe(true)
  }, 15_000)

  it('用已生成文档的结构化预览判分，并按自定义人民币单价计算未缓存、缓存与输出', async () => {
    const adapter = new LocalAdapter()
    adapter.calls.push(['load_skill', { skillId: 'files' }], ['create_file', { format: 'docx', filename: '记录', content: '# 记录\n\n本周会议总结' }])
    const result = await runEvalCase({ ...base,
      codeChecks: [{ id: 'body', label: '正文', kind: 'session_file_content_matches',
        format: 'docx', requiredSubstrings: ['本周会议总结'], minBytes: 20 }],
    }, { ...stub(adapter), customPrices: { 'stub/stub-model': {
      currency: 'CNY', input_per_mtok_usd: 0, cached_per_mtok_usd: 0, output_per_mtok_usd: 0,
      input_per_mtok_cny: 2, cached_per_mtok_cny: 1, output_per_mtok_cny: 4,
    } } })
    expect(result.error).toBeUndefined()
    expect(result.codeChecks[0]?.pass).toBe(true)
    expect(result.usage.unknownPricingCalls).toBe(0)
    expect(result.usage.estimatedCny).toBeCloseTo(result.usage.callCount * 0.0024, 9)
    expect(result.outcome.turnMetrics?.[0]?.cumulativeCostCny).toBe(result.usage.estimatedCny)
  }, 12_000)

  it('提炼结果与失败原因能回溯到触发会话', async () => {
    const input: EvalCase = { ...base, steps: [...base.steps, { kind: 'trigger_extract' }] }
    const success = await runEvalCase(input, stub())
    expect(success.outcome.extractionOutputs).toEqual([{ sessionId: success.outcome.lastSessionId, text: '[]' }])
    const failed = await runEvalCase(input, { ...stub(), stubExtractRunner: async () => { throw new Error('提炼不可用') } })
    expect(failed.outcome.extractionOutputs[0]).toMatchObject({ sessionId: failed.outcome.lastSessionId, error: '提炼不可用' })
  }, 12_000)

  it('微信图片经模拟媒体下载后进入模型输入', async () => {
    const adapter = new LocalAdapter()
    const result = await runEvalCase({ ...base, seedWeixin: {},
      seedImages: [{ key: 'receipt', fileName: 'receipt-lunch.png' }],
      steps: [{ kind: 'weixin_inbound', text: '这是什么？', imageKeys: ['receipt'] }],
    }, stub(adapter))
    expect(result.error).toBeUndefined()
    expect(adapter.sawImage).toBe(true)
  }, 15_000)

  it('真实模式只模拟邮箱传输，使用线上分类指令和回环模型，并按实际调用记未定价次数', async () => {
    const prompts: string[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const part of req) body += part
      prompts.push(body)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const delta = { role: 'assistant', content: '{"useful":false}' }
      const common = { id: 'loopback', object: 'chat.completion.chunk', created: 1700000000, model: 'unknown-local' }
      res.write(`data: ${JSON.stringify({ ...common, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ ...common, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 80, completion_tokens: 10, total_tokens: 90 } })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address() as { port: number }
      const realConfig = resolveRealModelConfigFromEnv({
        EVAL_PROVIDER: 'local', EVAL_MODEL: 'unknown-local', EVAL_API_KEY: 'local',
        EVAL_BASE_URL: `http://127.0.0.1:${port}`,
      })
      const result = await runEvalCase({
        ...base, seedEmail: { account: { provider: 'qq', email: 'user@example.org' }, messages: [] },
        steps: [{ kind: 'poll_new_mail', baselineOnly: true },
          { kind: 'deliver_emails', messages: [{ uid: '1', subject: '周三讨论', from: 'member@example.org', textBody: '请回复时间' }] },
          { kind: 'poll_new_mail' }],
      }, { mode: 'real', realConfig })
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain('只判邮件是否有用')
      expect(result.usage.byPurpose?.mail_classifier?.callCount).toBe(1)
      expect(result.usage.unknownPricingCalls).toBe(1)
      expect(result.outcome.mailNotices?.noticeCount).toBe(0)
      expect(result.outcome.capabilitySource).toBe('fallback')
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }, 15_000)

  it('透传内置模型、外部模型目录的能力，标注未知模型回退', () => {
    for (const model of BUILTIN_PROVIDERS.deepseek!.models) {
      const config = resolveRealModelConfigFromEnv({ EVAL_API_KEY: 'local', EVAL_MODEL: model.id })
      expect(config.capabilitySource).toBe('builtin')
      expect(config.providerRoutes[config.providerId]?.models[0]).toMatchObject({
        contextWindow: model.contextWindow, input: model.modalities,
        reasoningEfforts: Object.fromEntries(model.reasoningEfforts!.map(e => [e, e])),
      })
    }
    const gpt = resolveRealModelConfigFromEnv({ EVAL_API_KEY: 'local', EVAL_PROVIDER: 'openai', EVAL_MODEL: 'gpt-4' })
    expect(gpt.capabilitySource).toBe('pi-ai')
    expect(gpt.providerRoutes.openai?.models[0]).toMatchObject({ contextWindow: 8192, input: ['text'] })
    const custom = resolveRealModelConfigFromEnv({ EVAL_API_KEY: 'local', EVAL_MODEL: 'unknown-local' })
    expect(custom.capabilitySource).toBe('fallback')
    expect(custom.providerRoutes[custom.providerId]?.models[0]?.input).toEqual(['text'])
    expect(() => resolveRealModelConfigFromEnv({ EVAL_API_KEY: 'local', EVAL_PRICES_JSON: '{' })).toThrow('EVAL_PRICES_JSON')
  })

  it('初始化失败不遗留虚拟时钟、信号钩子或数据库目录', async () => {
    const date = globalThis.Date
    const hooks = () => ['SIGINT', 'SIGTERM', 'exit'].map(key => process.listenerCount(key))
    const before = hooks()
    await expect(runEvalCase(base, { mode: 'stub' })).rejects.toThrow('stubAdapter')
    expect(hooks()).toEqual(before)
    expect(globalThis.Date).toBe(date)
    expect(readdirSync(root).filter(name => name.startsWith('xiaoling-eval-'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('超时杀掉独立进程组，父进程只回收该次尝试的目录', async () => {
    const script = join(root, 'worker.mjs')
    const marker = join(root, 'owner')
    writeFileSync(script, `
      import { spawn } from 'node:child_process'
      import { mkdtempSync, writeFileSync } from 'node:fs'
      import { tmpdir } from 'node:os'
      import { join } from 'node:path'
      const dir = mkdtempSync(join(tmpdir(), 'xiaoling-eval-'))
      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { stdio: 'ignore' })
      writeFileSync(${JSON.stringify(marker)}, JSON.stringify({ dir, pid: child.pid }))
      setTimeout(() => {}, 5000)
    `)
    const [result] = await runCasesInWorkerPool({
      cliScriptPath: script, cases: [base], stubMode: true, providerId: 'stub', modelId: 'stub-model',
      attemptTimeoutMs: 1000, concurrency: 1,
    })
    expect(result?.error).toContain('子进程超时')
    const { dir, pid } = JSON.parse(readFileSync(marker, 'utf8'))
    expect(existsSync(dir)).toBe(false)
    expect(existsSync(script)).toBe(true)
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u), { timeout: 2000 })
  }, 8000)

  it('分桶比较完整记忆、时刻与附加配置，同时忽略对象键顺序和用例编号', () => {
    const seeds = Array.from({ length: 11 }, (_, i) => ({
      key: String(i), category: 'profile' as const, summary: '简介', tags: [], content: '记录',
    }))
    const example = { ...base, seedMemories: seeds }
    const key = prefixKey(example)
    expect(prefixKey({ ...example, id: 'other' })).toBe(key)
    expect(prefixKey({ ...example, seedMemories: [...seeds.slice(0, 10), { ...seeds[10]!, content: '新记录' }] })).not.toBe(key)
    expect(prefixKey({ ...example, nowMs: base.nowMs + 60000 })).not.toBe(key)
    expect(prefixKey({ ...example, compactionSoftTokens: 10000 })).not.toBe(key)
    const one = { ...example, extra: { a: 1, b: 2 } }
    const two = { ...example, extra: { b: 2, a: 1 } }
    expect(prefixKey(one)).toBe(prefixKey(two))
    expect(prefixKey(one)).not.toBe(key)
  })
})
