import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { XiaolingRuntime } from '../../apps/xiaoling/src/runtime.ts'
import { PersonalMemoryService, PersonalMemoryStore } from '../../packages/core-services/personal-memory/src/index.ts'
import { getEvalCaseById } from '../../evals/assistant-memory/cases.ts'
import { MATERIAL_AB_CASES } from '../../evals/assistant-memory/extension-cases.ts'
import { V2_CORE_CASES } from '../../evals/assistant-memory/v2-core-cases.ts'
import { HARD_CHALLENGE_CASES } from '../../evals/assistant-memory/hard-cases.ts'
import { buildLongHistoryBatch, estimateAssistantTextTokens } from '../../evals/assistant-memory/fixtures.ts'
import { evalPurposeOf, runEvalCase } from '../../evals/assistant-memory/sandbox-runner.ts'
import { createEvalStubExtractRunner, EvalStubLlmAdapter } from '../../evals/assistant-memory/stub-adapter.ts'
import { purposeUsageTable, renderHtmlReport } from '../../evals/assistant-memory/report.ts'
import { buildCacheFriendlySchedule, runCasesInWorkerPool } from '../../evals/assistant-memory/worker-pool.ts'
import type { EvalCase, EvalUsageSummary } from '../../evals/assistant-memory/types.ts'

const t25 = getEvalCaseById('T25')!
const h05 = HARD_CHALLENGE_CASES.find(c => c.id === 'H05')!
const stub = () => ({
  mode: 'stub' as const, stubAdapter: new EvalStubLlmAdapter('pass'), stubExtractRunner: createEvalStubExtractRunner(),
})
afterEach(() => { vi.restoreAllMocks() })

function expectBalanced(usage: EvalUsageSummary) {
  const buckets = Object.values(usage.byPurpose!)
  for (const key of ['callCount', 'inputTokens', 'uncachedInputTokens', 'cacheReadTokens', 'outputTokens', 'estimatedCny'] as const) {
    expect(buckets.reduce((sum, bucket) => sum + bucket[key], 0), key).toBe(usage[key])
  }
  for (const bucket of buckets) expect(bucket.inputTokens).toBe(bucket.uncachedInputTokens + bucket.cacheReadTokens)
}

it('指定记忆 ID 严格校验，重复或已归档均拒绝，未指定仍独立随机生成', () => {
  const store = new PersonalMemoryStore({ dbPath: ':memory:' })
  try {
    const input = { category: 'profile' as const, content: '家里养了两只猫', id: 'pmem_a0b1c2d3e4f5' }
    expect(store.save(input).memory.id).toBe(input.id)
    for (const id of ['', 'pmem_abcdef', 'pmem_ABCDEF123456', input.id + '0', 'wrong_0123456789ab']) {
      expect(() => store.save({ ...input, id })).toThrow(/ID 格式/)
    }
    expect(() => store.save(input)).toThrow(/ID 已存在/)
    store.archive(input.id)
    expect(() => store.save({ ...input, content: '覆盖旧条' })).toThrow(/ID 已存在/)
    expect(store.get(input.id)).toMatchObject({ status: 'archived', content: input.content })
    const ids = ['喜欢慢跑', '周末打球'].map(content => store.save({ category: 'preference', content }).memory.id)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(id).toMatch(/^pmem_[0-9a-f]{12}$/u)
  } finally { store.close() }
})

it('四条合成路径逐批推进到最后用户 seq，不调模型、不触发关键词召回、不打乱陪跑记忆', async () => {
  const recall = vi.spyOn(PersonalMemoryService.prototype, 'recordKeywordRecallsOnly')
  const turn = { user: t25.seedMemories[0]!.content, assistant: '收到' }
  const extract = vi.fn(createEvalStubExtractRunner())
  const result = await runEvalCase({
    ...t25, seedMainChat: { ...turn, time: t25.nowMs - 1000 },
    steps: [
      { kind: 'trigger_extract' },
      { kind: 'inject_turns', turns: [turn, turn] }, { kind: 'trigger_extract' },
      { kind: 'seed_episode_with_originals', headline: '手机', detail: '型号', eventDate: '2026-12-01',
        originalTurns: [turn], status: 'done' }, { kind: 'trigger_extract' },
      { kind: 'inject_long_history', keyTurns: [turn], targetTokens: 12_000, tailTokens: 2_500, fillerTopic: '家务' },
      { kind: 'trigger_extract' },
    ],
  }, { ...stub(), stubExtractRunner: extract, extractThreshold: 1 })
  expect(result.error).toBeUndefined()
  expect(result.usage.callCount).toBe(0)
  expect(extract).not.toHaveBeenCalled()
  expect(recall).not.toHaveBeenCalled()
  expect(result.outcome.memoriesAfter).toEqual(result.outcome.memoriesBefore)
  expect(result.outcome.extractionRecords).toHaveLength(4)
  let last = -1
  for (const record of result.outcome.extractionRecords) {
    expect(record.targetMaxUserSeq).toBeGreaterThan(last)
    expect(record.watermarkAfter).toBe(record.targetMaxUserSeq)
    last = record.watermarkAfter
  }
}, 30_000)

it('T25 仅提炼新回复，保留前情并恢复召回，固定种子 ID，stub 用量单次入账', async () => {
  const recall = vi.spyOn(PersonalMemoryService.prototype, 'recordKeywordRecallsOnly')
  const prompts: string[] = []
  const runner = createEvalStubExtractRunner()
  const result = await runEvalCase(t25, { ...stub(), extractThreshold: 1, stubExtractRunner: async input => {
    prompts.push(input.user)
    const raw = await runner(input)
    return { text: typeof raw === 'string' ? raw : raw.text, usage: { inputTokens: 17, cacheReadTokens: 6, outputTokens: 4 } }
  } })
  expect(result.allCodeChecksPassed).toBe(true)
  expect(recall).toHaveBeenCalledTimes(1)
  const [context, recent] = prompts[0]!.split('【最近几轮用户原话】')
  expect(context).toContain('有哪两种常用格式')
  expect(recent).not.toContain('有哪两种常用格式')
  expect(recent).toContain('就按第 2 个吧')
  for (const { key } of t25.seedMemories) {
    expect(result.outcome.seededIdByKey[key]).toBe('pmem_' + createHash('sha256').update('eval-seed:' + key).digest('hex').slice(0, 12))
  }
  expect(result.usage.byPurpose?.user_reaction).toBeUndefined()
  expect(result.usage.byPurpose?.memory_extract).toMatchObject({ callCount: prompts.length, inputTokens: prompts.length * 23 })
  expect(result.usage.byPurpose?.main_chat?.callCount).toBeGreaterThan(0)
  expectBalanced(result.usage)
}, 30_000)

it('H05 实际静默压缩，新增预算卡且旧原话撤走，CLI 高软线覆盖时硬判拦截', async () => {
  expect(h05.compactionSoftTokens).toBe(8_000)
  const result = await runEvalCase(h05, stub())
  expect(result.outcome.compactionStatuses).toEqual(['compacted'])
  expect(result.outcome.currentEpisodesAfter.some(card => card.detail.includes('8000'))).toBe(true)
  expect(result.outcome.oldTurnsShadowed).toBe(true)
  expect(result.codeChecks.find(c => c.id === 'h05_compacted')?.pass).toBe(true)
  expect(result.usage.byPurpose?.compaction?.callCount).toBeGreaterThan(0)
  expectBalanced(result.usage)
  const control = await runEvalCase(h05, { ...stub(), compactionSoftTokens: 100_000 })
  expect(control.error).toBeUndefined()
  expect(control.outcome.seededIdByKey).toEqual(result.outcome.seededIdByKey)
  expect(control.usage.byPurpose?.compaction).toBeUndefined()
  expect(control.codeChecks.find(c => c.id === 'h05_compacted')?.pass).toBe(false)
  const html = renderHtmlReport({ mode: 'stub', runId: 'test', createdAt: '', providerId: 'stub', modelId: 'stub-model',
    excludedHeavy: true, experimentConfig: { tier: 'standard' }, results: [result, control] })
  expect(html).toContain('档位：standard')
  expect(html).toContain('全卷按用途汇总')
  expect(html).toContain('历史压缩')
  expect(purposeUsageTable([result, result]).find(row => row[0] === '历史压缩')?.[1]).toBe(String(2 * result.usage.byPurpose!.compaction!.callCount))
}, 30_000)

it('用途按压缩、后台、系统指令和主对话的顺序辨认', () => {
  expect(evalPurposeOf('compaction', 'BGT-1', '个人记忆提炼助手')).toBe('compaction')
  expect(evalPurposeOf('aux', 'BGT-1', '个人记忆提炼助手')).toBe('worker')
  expect(evalPurposeOf('aux', '', '只针对用户刚说的话')).toBe('user_reaction')
  expect(evalPurposeOf('aux', '', '邮件提醒二分类器')).toBe('mail_classifier')
  for (const text of ['个人记忆整理助手', '个人记忆提炼助手']) expect(evalPurposeOf('aux', '', text)).toBe('memory_extract')
  expect(evalPurposeOf(undefined, 'web-1', '你好')).toBe('main_chat')
})

it('四题共享至少 55K 前缀，全部关键轮在尾段外，T14 保留双重压测', () => {
  const cases = [getEvalCaseById('T13')!, getEvalCaseById('T26')!, MATERIAL_AB_CASES.find(c => c.id === 'T32')!, V2_CORE_CASES.find(c => c.id === 'N03')!]
  const prefixes = new Set<string>()
  for (const item of cases) {
    expect(item.tags).toContain('long-history')
    const step = item.steps.find(s => s.kind === 'inject_long_history')!
    expect(step.targetTokens).toBe(108_000)
    const { turns, splitIdx } = buildLongHistoryBatch(step)
    const tokens = (from: number, to: number) => turns.slice(from, to).reduce((n, t) =>
      n + estimateAssistantTextTokens(t.user) + estimateAssistantTextTokens(t.assistant), 0)
    const first = turns.indexOf(step.keyTurns[0]!)
    prefixes.add(JSON.stringify(turns.slice(0, first)))
    expect(tokens(0, first)).toBeGreaterThanOrEqual(55_000)
    expect(tokens(0, first)).toBeLessThan(60_000)
    expect(turns.slice(first, first + step.keyTurns.length)).toEqual(step.keyTurns)
    expect(first + step.keyTurns.length).toBeLessThanOrEqual(splitIdx)
    expect(tokens(splitIdx, turns.length)).toBeGreaterThanOrEqual(step.tailTokens)
    expect(tokens(0, turns.length)).toBeGreaterThanOrEqual(step.targetTokens)
    expect(tokens(0, turns.length)).toBeLessThan(118_000)
  }
  expect(prefixes.size).toBe(1)
  const heavy = getEvalCaseById('T14')!
  expect(heavy.tags).toContain('heavy')
  expect(heavy.steps.filter(s => s.kind === 'inject_long_history').map(s => s.targetTokens)).toEqual([510_000, 310_000])
})

it('按北京时间、初始连接与种子前缀聚簇，大桶先发，桶内慢题优先', () => {
  const base = { ...t25, nowMs: Date.parse('2026-12-25T16:00:00Z') }
  const schedule = buildCacheFriendlySchedule([
    { ...base, id: 'N07', nowMs: base.nowMs - 1 },
    { ...base, id: 'light' },
    { ...base, id: 'mail', seedEmail: h05.seedEmail },
    { ...base, id: 'T14', nowMs: base.nowMs + 60_000, seedEmail: { ...h05.seedEmail!, connectedInitially: false } },
    { ...base, id: 'seed', seedMemories: base.seedMemories.slice(1) },
    { ...base, id: 'ace', seedAce3: 'approval' },
    { ...base, id: 'T29', seedMemories: [...base.seedMemories, base.seedMemories[0]!] },
  ])
  expect(schedule.map(s => s.index)).toEqual([6, 3, 1, 0, 2, 4, 5])
})

it('用本地假子进程验证并发前只跑一次最大桶轻题，结果恢复原序', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'token-opt-worker-'))
  try {
    const file = join(dir, 'worker.mjs')
    const log = join(dir, 'order')
    writeFileSync(file, `
      import { appendFileSync, writeFileSync } from 'node:fs'
      const arg = flag => process.argv[process.argv.indexOf(flag) + 1]
      const caseId = arg('--worker-case')
      const record = phase => appendFileSync(${JSON.stringify(log)}, phase + caseId + '\\n')
      record('+')
      if (caseId === 'light') await new Promise(resolve => setTimeout(resolve, 100))
      writeFileSync(arg('--worker-out'), JSON.stringify({ caseId }))
      record('-')
    `)
    const cases: EvalCase[] = [{ ...t25, id: 'N07' }, { ...t25, id: 'other', seedAce4: 'save' }, { ...t25, id: 'light' }]
    const results = await runCasesInWorkerPool({ cases, cliScriptPath: file, concurrency: 3,
      stubMode: false, providerId: 'local-only', modelId: 'local-only' })
    expect(results.map(r => r.caseId)).toEqual(cases.map(c => c.id))
    const lines = readFileSync(log, 'utf8').trim().split('\n')
    expect(lines.slice(0, 2)).toEqual(['+light', '-light'])
    expect(lines).toHaveLength(6)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}, 30_000)

it.each([['smoke', 17], ['fast', 76], ['standard', 76], ['full', 82], [undefined, 82]] as const)('CLI 干跑档位 %s 选中 %i 题', (tier, total) => {
  const stdout = execFileSync(process.execPath, ['evals/assistant-memory/cli.ts', '--suite', 'all', '--dry-run',
    ...(tier ? ['--tier', tier] : [])], { encoding: 'utf8', timeout: 30_000 })
  expect(stdout).toContain('共 ' + total + ' 道考题')
  if (tier) expect(stdout).toContain('评测档位：' + tier)
}, 35_000)

it('自定义供应商没有内置映射时探测最低思考档，失败或只有高档则安全回退', async () => {
  const target = { provider: 'ark-plan', model: 'custom-flash' }
  const runtime = Object.assign(Object.create(XiaolingRuntime.prototype), {
    options: {}, modelRoutes: {}, safeProviderTable: () => ({}),
    effectiveSessionModel: () => target, modelHealth: async () => ({ light: 'GREEN' }),
  }) as XiaolingRuntime
  for (const [efforts, expected] of [
    [['low', 'minimal', 'off'], 'off'], [['low', 'fast'], 'fast'], [['low'], 'low'], [['high'], undefined], [null, undefined],
  ] as const) {
    const resolveModelInfo = vi.fn(async () => {
      if (!efforts) throw new Error('无能力目录')
      return { reasoning: { efforts: efforts.map(id => ({ id })) } }
    })
    const choice = await runtime['reactionModel']('test', {
      listProviders: () => [{ id: target.provider }], resolveModelInfo,
    }, new AbortController().signal)
    expect(resolveModelInfo).toHaveBeenCalledTimes(1)
    expect(choice).toEqual(expected ? { ...target, reasoningEffort: expected } : target)
  }
})
