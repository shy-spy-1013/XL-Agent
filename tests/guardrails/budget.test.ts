import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GUARDRAIL_CONFIG,
  checkRequestPlan,
  committedTokenTotal,
  evaluateGlobalBudget,
  evaluateTaskCircuit,
  type GuardrailConfig,
  type UsageSumByModel,
} from '../../packages/core-services/guardrails/src/index.ts'


function configWith(patch: Partial<GuardrailConfig['thresholds']>): GuardrailConfig {
  return {
    thresholds: { ...DEFAULT_GUARDRAIL_CONFIG.thresholds, ...patch },
    prices: {},
  }
}

function group(patch: Partial<UsageSumByModel> = {}): UsageSumByModel {
  return {
    provider_id: 'p',
    model_id: 'm',
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    reasoning_tokens: 0,
    entry_count: 1,
    exact_entries: 1,
    estimated_entries: 0,
    unavailable_entries: 0,
    ...patch,
  }
}

describe('单任务断路（T_task）', () => {
  it('等于阈值不熔断；超过 1 个 token 就断（到线必断，但不抢跑）', () => {
    const config = configWith({ task_token_max: 100 })
    expect(evaluateTaskCircuit({ taskTokens: 100, config })).toEqual({ break: false, reason: null })

    const over = evaluateTaskCircuit({ taskTokens: 101, config })
    expect(over.break).toBe(true)
    expect(over.reason).toMatchObject({ code: 'TASK_TOKENS', actual: 101, limit: 100 })
    expect(over.reason?.message).toContain('101')
  })

  it('四桶都算进 T_task（缓存与推理也是消耗）', () => {
    const tokens = committedTokenTotal(
      [group({ input_tokens: 1, output_tokens: 2, cached_tokens: 3, reasoning_tokens: 4 })],
      configWith({ global_token_max: null }),
    )
    expect(tokens).toBe(10)
  })
})

describe('全局预算（T_global，含进行中预估）', () => {
  it('默认两个全局阈值关闭：账本再大也不拦（A2）', () => {
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group({ input_tokens: 10_000_000 })],
      costUsd: 999,
      costCoverage: 'exact',
      inFlightTokens: 1_000_000,
      config: DEFAULT_GUARDRAIL_CONFIG,
    })
    expect(verdict).toEqual({ exceeded: false, reasons: [] })
  })

  it('token 超线：committed 未超、committed + inFlight 超 → 拒（usage 延迟返回的口子被补上）', () => {
    const config = configWith({ global_token_max: 1_000 })
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group({ input_tokens: 400, output_tokens: 100 })],
      inFlightTokens: 600,
      config,
    })
    expect(verdict.exceeded).toBe(true)
    expect(verdict.reasons).toHaveLength(1)
    expect(verdict.reasons[0]).toMatchObject({ code: 'GLOBAL_TOKENS', actual: 1_100, limit: 1_000 })
    expect(verdict.reasons[0]?.message).toContain('进行中预估 600')
  })

  it('unavailable 条目按 unavailable_usage_assumed_tokens 保守计入（缺字段不当 0）', () => {
    const config = configWith({ global_token_max: 1_500, unavailable_usage_assumed_tokens: 1_000 })
    const entries = [
      group({ input_tokens: 0, output_tokens: 0, exact_entries: 0, unavailable_entries: 2 }),
      group({ model_id: 'other', input_tokens: 100 }),
    ]
    expect(committedTokenTotal(entries, config)).toBe(2_100)
    const verdict = evaluateGlobalBudget({ tokensByModel: entries, inFlightTokens: 0, config })
    expect(verdict.exceeded).toBe(true)
    expect(verdict.reasons[0]?.actual).toBe(2_100)
  })

  it('费用超线：只对有价目部分生效，reasons 里说明覆盖度（实际只会更高）', () => {
    const config = configWith({ global_cost_max_usd: 1 })
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group({ input_tokens: 1 })],
      costUsd: 1.5,
      costCoverage: 'partial',
      inFlightTokens: 0,
      config,
    })
    expect(verdict.exceeded).toBe(true)
    expect(verdict.reasons[0]).toMatchObject({ code: 'GLOBAL_COST', actual: 1.5, limit: 1 })
    expect(verdict.reasons[0]?.message).toContain('partial')
  })

  it('费用进行中预占（P1-1）：costUsd + inFlightCostUsd 超线才拒；缺省 0 兼容旧调用方', () => {
    const config = configWith({ global_cost_max_usd: 1 })
    // 只按已落账 0.9：单独不超线（旧调用方不传在途费用，行为不变）。
    expect(evaluateGlobalBudget({
      tokensByModel: [group()],
      costUsd: 0.9,
      costCoverage: 'exact',
      inFlightTokens: 0,
      config,
    }).exceeded).toBe(false)
    // 已落账 0.9 + 在途 0.2 = 1.1，超过上限：并发请求不能再按同一笔旧账放行。
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group()],
      costUsd: 0.9,
      costCoverage: 'exact',
      inFlightTokens: 0,
      inFlightCostUsd: 0.2,
      config,
    })
    expect(verdict.exceeded).toBe(true)
    expect(verdict.reasons[0]).toMatchObject({ code: 'GLOBAL_COST', actual: 1.1, limit: 1 })
    expect(verdict.reasons[0]?.message).toContain('进行中预估 $0.2')
  })

  it('费用进行中预占（P1-2）：costUsd 为 null 不放过已超线的 inFlightCostUsd；两者都为 0 仍不误触发', () => {
    const config = configWith({ global_cost_max_usd: 1 })
    // 账本费用算不出（null），但在途费用 $2 已明确超过上限：不能整段跳过费用检查。
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group()],
      costUsd: null,
      costCoverage: 'unavailable',
      inFlightTokens: 0,
      inFlightCostUsd: 2,
      config,
    })
    expect(verdict.exceeded).toBe(true)
    expect(verdict.reasons[0]).toMatchObject({ code: 'GLOBAL_COST', actual: 2, limit: 1 })
    expect(verdict.reasons[0]?.message).toContain('进行中预估 $2')
    // 旧口径兼容：没有账本费用、也没有在途费用 → 不检查、不误触发。
    expect(evaluateGlobalBudget({
      tokensByModel: [group()],
      costUsd: null,
      inFlightTokens: 0,
      inFlightCostUsd: 0,
      config,
    }).exceeded).toBe(false)
  })

  it('原始微美元（P2-1）：账本 999999.4 + 在途 1.4 只舍入一次 → 1.000001 拦截；不传原始字段完全兼容', () => {
    const config = configWith({ global_cost_max_usd: 1 })
    // 旧路径（不传原始字段）：各自先舍入成 0.999999 + 0.000001 = 1.000000，恰好不超线。
    const legacy = evaluateGlobalBudget({
      tokensByModel: [group()],
      costUsd: 0.999999,
      costCoverage: 'exact',
      inFlightTokens: 0,
      inFlightCostUsd: 0.000001,
      config,
    })
    expect(legacy.exceeded).toBe(false)
    // 新路径：原始值相加 1000000.8 → 唯一一次舍入 = 1.000001 → 必须拦。
    const raw = evaluateGlobalBudget({
      tokensByModel: [group()],
      costUsd: 0.999999,
      costCoverage: 'exact',
      inFlightTokens: 0,
      inFlightCostUsd: 0.000001,
      ledgerRawMicroUsd: 999_999.4,
      inFlightRawMicroUsd: 1.4,
      config,
    })
    expect(raw.exceeded).toBe(true)
    expect(raw.reasons[0]).toMatchObject({ code: 'GLOBAL_COST', actual: 1.000001, limit: 1 })
  })

  it('token 与费用同时超线 → 两条理由都给（不吞掉任何一条）', () => {
    const config = configWith({ global_token_max: 10, global_cost_max_usd: 1 })
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group({ input_tokens: 11 })],
      costUsd: 2,
      costCoverage: 'exact',
      inFlightTokens: 0,
      config,
    })
    expect(verdict.reasons.map((reason) => reason.code)).toEqual(['GLOBAL_TOKENS', 'GLOBAL_COST'])
  })

  it('「3 × T_task」不是支出硬顶：单个任务远超 T_task 但全局阈值关闭时，全局不拒', () => {
    const config = configWith({ task_token_max: 100 })
    const verdict = evaluateGlobalBudget({
      tokensByModel: [group({ input_tokens: 1_000 })],
      inFlightTokens: 0,
      config,
    })
    expect(verdict.exceeded).toBe(false)
  })
})

describe('单请求输出上限', () => {
  it('超过上限不派发（给 cappedTo 供调用方决策）；等于上限放行；未声明放行', () => {
    const config = configWith({ single_request_output_max_tokens: 1_000 })
    expect(checkRequestPlan({ requestedOutputTokens: 1_000, config })).toEqual({ allowed: true })
    expect(checkRequestPlan({ requestedOutputTokens: 1_001, config })).toEqual({ allowed: false, cappedTo: 1_000 })
    expect(checkRequestPlan({ config })).toEqual({ allowed: true })
    expect(checkRequestPlan({ requestedOutputTokens: -5, config })).toEqual({ allowed: false, cappedTo: 1_000 })
  })
})
