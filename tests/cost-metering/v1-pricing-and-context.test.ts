import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GUARDRAIL_CONFIG,
  estimateCost,
  validateGuardrailConfig,
  type GuardrailConfig,
} from '../../packages/core-services/guardrails/src/index.ts'
import {
  CostMeteringService,
  DEFAULT_USD_TO_CNY_RATE,
  aggregateSessionUsage,
  buildContextBreakdown,
  buildEffectivePriceTable,
  classifyUsagePurpose,
  computeRowCostMicroUsd,
  contextHintForSnapshot,
  contextPercentCeil,
  formatCny,
  formatContextWindowShort,
  formatReplyCostBadge,
  isReasoningReported,
  loadPiAiPriceCatalog,
  resolveContextTier,
  resolveEffectiveThresholds,
  resolveModelPricing,
  type SessionForContextMeter,
  type TokenMeterMeasurementLike,
  type UsageLedgerRowLike,
} from '../../packages/core-services/cost-metering/src/index.ts'

function makeRow(overrides: Partial<UsageLedgerRowLike> = {}): UsageLedgerRowLike {
  return {
    id: 1,
    taskId: null,
    sessionId: 'sess-1',
    runId: null,
    turnId: null,
    toolCallId: null,
    watchdogCallId: null,
    memoryCheckId: null,
    providerId: 'deepseek',
    modelId: 'deepseek-flash',
    inputTokens: 1_000,
    outputTokens: 500,
    cachedTokens: 0,
    reasoningTokens: 0,
    extras: { purpose: 'assistant_chat', session_turn: 1 },
    mark: 'exact',
    createdAt: 1_700_000_000_000,
    ...overrides,
  }
}

const USD_TEST_PRICE = { source: 'official' as const, currency: 'USD' as const, inputPerMtokUsd: 0.3, outputPerMtokUsd: 1.2, cachedPerMtokUsd: 0.006 }
const usdTestPrice = (providerId: string, modelId: string) => ({ providerId, modelId, ...USD_TEST_PRICE })

describe('@personal/cost-metering 单价、缓存口径、归因与上下文占比契约', () => {
  it('⑧ 内置模型从 pi-ai 官方目录读取单价；自建 Provider 同名模型绝不猜价', () => {
    const catalog = loadPiAiPriceCatalog()
    expect(catalog.size).toBeGreaterThan(20)

    const flash = resolveModelPricing('deepseek', 'deepseek-flash', {}, catalog)
    expect(flash).toMatchObject({ source: 'official', currency: 'CNY', inputPerMtokCny: 2, outputPerMtokCny: 8, cachedPerMtokCny: 0.04 })
    const pro = resolveModelPricing('deepseek', 'deepseek-v4-pro', {}, catalog)
    expect(pro).toMatchObject({ source: 'official', currency: 'CNY', inputPerMtokCny: 9, outputPerMtokCny: 27, cachedPerMtokCny: 0.3 })

    const customSameName = resolveModelPricing('my-proxy', 'deepseek-flash', {}, catalog)
    expect(customSameName.source).toBe('official')
    // 名字不含 deepseek 的自建模型仍不猜价
    expect(resolveModelPricing('my-proxy', 'my-model', {}, catalog).source).toBe('unpriced')

    const effective = buildEffectivePriceTable({}, catalog)
    const est = estimateCost(
      [{
        provider_id: 'deepseek',
        model_id: 'deepseek-flash',
        input_tokens: 1_000_000,
        output_tokens: 1_000_000,
        cached_tokens: 1_000_000,
        reasoning_tokens: 0,
        entry_count: 1,
        exact_entries: 1,
        estimated_entries: 0,
        unavailable_entries: 0,
      }],
      effective,
    )
    expect(est.coverage).toBe('exact')
    expect(est.usd).toBeCloseTo((2 + 8 + 0.04) / 7.2, 6)
  })

  it('⑥ 读入与缓存命中互斥计费（不重复按读入单价算缓存命中）且精确算出缓存节省', () => {
    const price = usdTestPrice('deepseek', 'deepseek-flash')
    // inputTokens=2000（未命中缓存读入），cachedTokens=10000（缓存命中），outputTokens=500
    const row = makeRow({ inputTokens: 2_000, cachedTokens: 10_000, outputTokens: 500 })
    const billed = computeRowCostMicroUsd(row, price)
    expect(billed.pricingSource).toBe('official')
    // 2000*0.3 + 10000*0.006 + 500*1.2 = 600 + 60 + 600 = 1260 微美元 = $0.00126
    expect(billed.costMicroUsd).toBeCloseTo(1_260, 6)
    // 缓存省下 = 10000 * (0.3 - 0.006) = 2940 微美元 = $0.00294
    expect(billed.cacheSavedMicroUsd).toBeCloseTo(2_940, 6)

    const agg = aggregateSessionUsage({
      rows: [row],
      resolvePrice: usdTestPrice,
      activeModelPricingSource: 'official',
      usdToCnyRate: 7.2,
    })
    const reply = agg.repliesByTurn['1']!
    expect(reply.inputTokens).toBe(2_000)
    expect(reply.cachedTokens).toBe(10_000)
    // 展示「读入」= 未缓存 + 缓存命中 = 12,000，命中率 = round(10000/12000*100) = 83%
    expect(reply.totalInputTokens).toBe(12_000)
    expect(reply.cacheHitPercent).toBe(83)
    expect(reply.costUsd).toBeCloseTo(0.00126, 6)
    expect(reply.costCny).toBeCloseTo(0.00126 * 7.2, 6)
    expect(reply.cacheSavedCny).toBeCloseTo(0.00294 * 7.2, 6)
  })

  it('④⑤ 单条回复汇总 3 次工具循环调用且排除后台调用；本对话累计包含后台调用并单独计次', () => {
    const rows: UsageLedgerRowLike[] = [
      // 回复 1：工具循环 3 次调用（共享 session_turn=1）
      makeRow({ id: 1, inputTokens: 1_000, cachedTokens: 4_000, outputTokens: 200, extras: { purpose: 'assistant_chat', session_turn: 1 } }),
      makeRow({ id: 2, inputTokens: 1_500, cachedTokens: 5_000, outputTokens: 300, extras: { purpose: 'assistant_chat', session_turn: 1 } }),
      makeRow({ id: 3, inputTokens: 2_000, cachedTokens: 6_000, outputTokens: 400, extras: { purpose: 'assistant_chat', session_turn: 1 } }),
      // 3 类后台调用：记忆提炼、自动压缩、Flash 代看图
      makeRow({ id: 4, memoryCheckId: 'mcheck:1', inputTokens: 5_000, cachedTokens: 0, outputTokens: 300, extras: { purpose: 'memory_extract', background: true } }),
      makeRow({ id: 5, inputTokens: 8_000, cachedTokens: 0, outputTokens: 600, extras: { purpose: 'compaction', background: true } }),
      makeRow({ id: 6, inputTokens: 3_000, cachedTokens: 0, outputTokens: 200, extras: { purpose: 'vision_proxy', background: true } }),
    ]

    expect(classifyUsagePurpose(rows[3]!).isBackground).toBe(true)
    expect(classifyUsagePurpose(rows[4]!).label).toBe('自动整理')
    expect(classifyUsagePurpose(rows[5]!).label).toBe('Flash 代看图')

    const agg = aggregateSessionUsage({
      rows,
      resolvePrice: usdTestPrice,
      activeModelPricingSource: 'official',
      usdToCnyRate: 7.2,
    })

    const reply1 = agg.repliesByTurn['1']!
    expect(reply1.callCount).toBe(3)
    expect(reply1.inputTokens).toBe(4_500)
    expect(reply1.cachedTokens).toBe(15_000)
    expect(reply1.totalInputTokens).toBe(19_500)
    expect(reply1.outputTokens).toBe(900)
    // 回复 1 不含后台：4500*0.3 + 15000*0.006 + 900*1.2 = 1350 + 90 + 1080 = 2520 microUsd
    expect(reply1.costUsd).toBeCloseTo(0.00252, 6)
    expect(reply1.costCny).toBeCloseTo(0.00252 * 7.2, 6)

    // 本对话累计包含全部 6 次调用（其中后台 3 次）
    expect(agg.sessionCost.totalCalls).toBe(6)
    expect(agg.sessionCost.backgroundCalls).toBe(3)
    expect(agg.sessionCost.backgroundBreakdown.map((b) => `${b.label} ${b.calls}`).sort()).toEqual([
      'Flash 代看图 1',
      '自动整理 1',
      '记忆整理 1',
    ].sort())
    // 后台成本：(5000+8000+3000)*0.3 + (300+600+200)*1.2 = 4800 + 1320 = 6120 microUsd
    expect(agg.sessionCost.totalCostUsd).toBeCloseTo((2_520 + 6_120) / 1_000_000, 6)
    expect(agg.sessionCost.totalCostCny).toBeCloseTo(((2_520 + 6_120) / 1_000_000) * 7.2, 6)
  })

  it('⑦ 未定价 / 包月套餐 / 思考未上报三种边界绝不编造金额与零值', () => {
    const customPrices = {
      'ark-plan/doubao-pro': {
        input_per_mtok_usd: 0,
        output_per_mtok_usd: 0,
        cached_per_mtok_usd: 0,
        billing_mode: 'plan' as const,
      },
    }
    // 验证 guardrails 配置校验接受 billing_mode 与 cost_display，同时不改 DEFAULT_GUARDRAIL_CONFIG
    const cfg: GuardrailConfig = {
      ...DEFAULT_GUARDRAIL_CONFIG,
      prices: customPrices,
      cost_display: { usd_to_cny_rate: 7.25, monthly_budget_cny: 100 },
    }
    expect(validateGuardrailConfig(cfg)).toEqual([])

    // 1) 未定价模型
    const unpricedRow = makeRow({
      providerId: 'custom-kimi',
      modelId: 'kimi-k2',
      inputTokens: 12_000,
      cachedTokens: 0,
      outputTokens: 2_000,
      reasoningTokens: 0,
      extras: { purpose: 'assistant_chat', session_turn: 1 },
    })
    const unpricedAgg = aggregateSessionUsage({
      rows: [unpricedRow],
      resolvePrice: (p, m) => resolveModelPricing(p, m, customPrices),
      activeModelPricingSource: 'unpriced',
    })
    expect(unpricedAgg.repliesByTurn['1']!.pricingSource).toBe('unpriced')
    expect(unpricedAgg.repliesByTurn['1']!.costUsd).toBeNull()
    expect(unpricedAgg.repliesByTurn['1']!.costCny).toBeNull()
    expect(unpricedAgg.repliesByTurn['1']!.reasoningTokens).toBeNull()
    expect(formatReplyCostBadge(unpricedAgg.repliesByTurn['1']!)).toBe('未定价')
    expect(unpricedAgg.sessionCost.totalCostCny).toBeNull()

    // 2) 包月套餐模型
    const planRow = makeRow({
      providerId: 'ark-plan',
      modelId: 'doubao-pro',
      inputTokens: 12_000,
      cachedTokens: 0,
      outputTokens: 2_000,
      reasoningTokens: 0,
      extras: { purpose: 'assistant_chat', session_turn: 1, reasoning_reported: true },
    })
    const planAgg = aggregateSessionUsage({
      rows: [planRow],
      resolvePrice: (p, m) => resolveModelPricing(p, m, customPrices),
      activeModelPricingSource: 'plan',
    })
    expect(planAgg.repliesByTurn['1']!.pricingSource).toBe('plan')
    expect(planAgg.repliesByTurn['1']!.costUsd).toBeNull()
    expect(planAgg.repliesByTurn['1']!.costCny).toBeNull()
    expect(planAgg.repliesByTurn['1']!.reasoningTokens).toBe(0) // 显式上报 0 才为 0
    expect(formatReplyCostBadge(planAgg.repliesByTurn['1']!)).toBe('1.4 万 token')
    expect(planAgg.sessionCost.totalCostCny).toBeNull()

    // 3) 思考未上报 vs 上报判定
    expect(isReasoningReported(unpricedRow)).toBe(false)
    expect(isReasoningReported(planRow)).toBe(true)
    expect(isReasoningReported(makeRow({ reasoningTokens: 320 }))).toBe(true)
  })

  it('②③ 三档阈值读取晓灵/工作台真实水位；五类分项之和严格等于 tokenMeter 总数', () => {
    // 晓灵 256K 窗口：软线 min(0.3*256K, 200K)=76,800 (30%)，硬线 70%
    const assistant256 = resolveEffectiveThresholds({ mode: 'assistant', contextWindow: 256_000 })!
    expect(assistant256.softPercent).toBe(30)
    expect(assistant256.hardPercent).toBe(70)
    expect(resolveContextTier(30_000, assistant256)).toBe('ok')
    expect(resolveContextTier(assistant256.softTokens!, assistant256)).toBe('mid')
    expect(resolveContextTier(assistant256.hardTokens, assistant256)).toBe('hi')

    const assistant1M = resolveEffectiveThresholds({ mode: 'assistant', contextWindow: 1_000_000 })!
    expect(assistant1M.softTokens).toBe(100_000)
    expect(assistant1M.softPercent).toBe(10)
    expect(assistant1M.hardPercent).toBe(70)
    expect(contextHintForSnapshot({ mode: 'assistant', tier: 'mid', thresholds: assistant1M })).toContain('超过 10%')

    const workbench1M = resolveEffectiveThresholds({
      mode: 'workbench',
      contextWindow: 1_000_000,
      reservedCompletionTokens: 32_768,
      workbenchPolicy: { thresholdRatio: 0.8, headroomTokens: 65_536, retainRatio: 0.2 },
    })!
    expect(workbench1M.softPercent).toBeNull()
    expect(workbench1M.hardPercent).toBe(80)
    expect(resolveContextTier(100_000, workbench1M)).toBe('ok')
    expect(resolveContextTier(600_000, workbench1M)).toBe('mid')
    expect(resolveContextTier(800_000, workbench1M)).toBe('hi')

    // 分项之和严格等于 measurement.totalTokens（含 header 工具差额 >0 与缩减 <0 两种情况）
    const events: Record<number, { seq: number; type: string; surfaceOp?: unknown; data?: unknown }> = {
      0: { seq: 0, type: 'system/message', data: { content: [{ type: 'text', text: '系统提示词\n<personal_memory>用户喜欢清淡</personal_memory>' }] } },
      1: { seq: 1, type: 'user/message', surfaceOp: { startSeq: 1, endSeq: 2 }, data: { content: [{ type: 'text', text: '<assistant_episode_data>旧摘要</assistant_episode_data>' }] } },
      2: { seq: 2, type: 'user/message', data: { content: [{ type: 'text', text: '请帮我看这份报告\n<uploaded_files_context>长文档</uploaded_files_context>' }] } },
      3: { seq: 3, type: 'assistant/message', data: { content: [{ type: 'text', text: '好的，这是总结。' }] } },
    }
    const fakeSession: SessionForContextMeter = { eventAt: (seq) => events[seq] }
    const mPlus: TokenMeterMeasurementLike = {
      totalTokens: 15_432,
      surfaceTokens: 12_000,
      nodes: [
        { seq: 0, tokens: 3_000, heuristicTokens: 3_000 },
        { seq: 1, tokens: 2_000, heuristicTokens: 2_000 },
        { seq: 2, tokens: 4_000, heuristicTokens: 4_000 },
        { seq: 3, tokens: 3_000, heuristicTokens: 3_000 },
      ],
    }
    const partsPlus = buildContextBreakdown(fakeSession, mPlus)
    expect(partsPlus.reduce((sum, p) => sum + p.tokens, 0)).toBe(15_432)
    expect(partsPlus.find((p) => p.key === 'memory')!.tokens).toBeGreaterThan(0)
    expect(partsPlus.find((p) => p.key === 'compaction_summary')!.tokens).toBe(2_000)
    expect(partsPlus.find((p) => p.key === 'files_images')!.tokens).toBeGreaterThan(0)

    const mMinus: TokenMeterMeasurementLike = {
      totalTokens: 9_999,
      surfaceTokens: 12_000,
      nodes: mPlus.nodes,
    }
    const partsMinus = buildContextBreakdown(fakeSession, mMinus)
    expect(partsMinus.reduce((sum, p) => sum + p.tokens, 0)).toBe(9_999)
  })

  it('CostMeteringService 端到端装配快照与汇率换算', async () => {
    const svc = new CostMeteringService({
      listSessionUsage: () => [
        makeRow({ inputTokens: 10_000, cachedTokens: 50_000, outputTokens: 2_000, extras: { purpose: 'assistant_chat', session_turn: 2 } }),
      ],
      getGuardrailConfig: () => ({
        ...DEFAULT_GUARDRAIL_CONFIG,
        cost_display: { usd_to_cny_rate: 7.5 },
      }),
      measureSession: () => ({
        totalTokens: 120_000,
        surfaceTokens: 100_000,
        nodes: [{ seq: 0, tokens: 100_000, heuristicTokens: 100_000 }],
      }),
      resolveModelInfo: async () => ({ context: { contextWindow: 1_000_000 }, defaultMaxTokens: 65_536 }),
      now: () => 1_700_000_000_000,
    })
    const snap = await svc.getSessionMeterSnapshot({
      sessionId: 's-1',
      mode: 'assistant',
      session: { eventAt: () => ({ seq: 0, type: 'user/message', data: { text: '你好' } }) },
      providerId: 'deepseek',
      modelId: 'deepseek-flash',
    })
    expect(snap.usdToCnyRate).toBe(7.5)
    expect(snap.usedTokens).toBe(120_000)
    expect(snap.percent).toBe(12)
    expect(snap.tier).toBe('mid')
    expect(snap.breakdown.reduce((s, p) => s + p.tokens, 0)).toBe(120_000)
    expect(snap.repliesByTurn['2']?.costCny).toBeGreaterThan(0)
    expect(formatCny(0)).toBe('¥0')
    expect(DEFAULT_USD_TO_CNY_RATE).toBe(7.2)
  })

  it('⑦ P1-2/P2：官方模型遇 mark=unavailable 显示「暂时算不出」（绝不误报未定价）；生图按 extras.kind/cost_estimated 计价且不误伤 ark 文本模型', () => {
    const catalog = loadPiAiPriceCatalog()
    const unavailableRow = makeRow({
      providerId: 'deepseek',
      modelId: 'deepseek-flash',
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      mark: 'unavailable',
      extras: { purpose: 'workbench_chat', session_turn: 1 },
    })
    const aggUnavailable = aggregateSessionUsage({
      rows: [unavailableRow],
      resolvePrice: (p, m) => resolveModelPricing(p, m, DEFAULT_GUARDRAIL_CONFIG.prices, catalog),
      activeModelPricingSource: 'official',
    })
    expect(aggUnavailable.sessionCost.pricingSource).toBe('official')
    expect(aggUnavailable.sessionCost.totalCostCny).toBeNull()
    expect(aggUnavailable.sessionCost.unpricedCalls).toBe(0)
    expect(aggUnavailable.repliesByTurn['1']!.pricingSource).toBe('official')
    expect(aggUnavailable.repliesByTurn['1']!.mark).toBe('unavailable')
    expect(formatReplyCostBadge(aggUnavailable.repliesByTurn['1']!)).toBe('暂时算不出')

    const imgRow = makeRow({
      providerId: 'ark',
      modelId: 'seedream-4',
      inputTokens: 0,
      outputTokens: 0,
      extras: { kind: 'image', count: 1, provider: 'ark', cost_estimated: 0.04, session_turn: 2 },
    })
    const arkTextRow = makeRow({
      providerId: 'ark-coding-plan',
      modelId: 'deepseek-v4.1-flash',
      inputTokens: 2_000,
      outputTokens: 500,
      extras: { session_turn: 3 },
    })
    const aggMixed = aggregateSessionUsage({
      rows: [imgRow, arkTextRow],
      resolvePrice: (p, m) => resolveModelPricing(p, m, DEFAULT_GUARDRAIL_CONFIG.prices, catalog),
      activeModelPricingSource: 'official',
      usdToCnyRate: 7.2,
    })
    expect(aggMixed.repliesByTurn['2']!.pricingSource).toBe('per_image')
    expect(aggMixed.repliesByTurn['2']!.costUsd).toBeCloseTo(0.04, 6)
    expect(aggMixed.repliesByTurn['3']!.pricingSource).toBe('official')
    expect(aggMixed.sessionCost.unpricedCalls).toBe(0)
  })
})

describe('轻改 · 上下文百分比向上取整与窗口简写', () => {
  it('有内容至少 1%，空为 0%，正好满为 100%，超出封顶 100%，无窗口为 null', () => {
    expect(contextPercentCeil(5_242, 1_048_576)).toBe(1)
    expect(contextPercentCeil(0, 1_048_576)).toBe(0)
    expect(contextPercentCeil(1_048_576, 1_048_576)).toBe(100)
    expect(contextPercentCeil(2_000_000, 1_048_576)).toBe(100)
    expect(contextPercentCeil(120_000, 1_000_000)).toBe(12)
    expect(contextPercentCeil(120_001, 1_000_000)).toBe(13)
    expect(contextPercentCeil(100, null)).toBeNull()
    expect(contextPercentCeil(100, 0)).toBeNull()
  })

  it('窗口 ≥100 万写 M、≥1000 写 K，至多 1 位小数并去掉 .0', () => {
    expect(formatContextWindowShort(1_048_576)).toBe('1M')
    expect(formatContextWindowShort(1_000_000)).toBe('1M')
    expect(formatContextWindowShort(2_000_000)).toBe('2M')
    expect(formatContextWindowShort(1_500_000)).toBe('1.5M')
    expect(formatContextWindowShort(256_000)).toBe('256K')
    expect(formatContextWindowShort(131_072)).toBe('131.1K')
    expect(formatContextWindowShort(800)).toBe('800')
  })
})
