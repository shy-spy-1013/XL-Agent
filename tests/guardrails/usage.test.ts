import { describe, expect, it } from 'vitest'
import {
  estimateCost,
  estimateCostMicroUsd,
  normalizeUsage,
  sumUsageByModel,
  sumUsageTotals,
  usageTotalTokens,
  type UsageRecordLike,
} from '../../packages/core-services/guardrails/src/index.ts'


describe('用量归一化', () => {
  it('OpenAI chat 方言：prompt/completion + details 的 cached/reasoning，扩展字段原样保留', () => {
    const normalized = normalizeUsage(
      {
        prompt_tokens: 100,
        completion_tokens: 50,
        total_tokens: 150,
        prompt_tokens_details: { cached_tokens: 20, audio_tokens: 3 },
        completion_tokens_details: { reasoning_tokens: 10, accepted_prediction_tokens: 2 },
      },
      'exact',
    )
    expect(normalized).toMatchObject({
      input_tokens: 100,
      output_tokens: 50,
      cached_tokens: 20,
      reasoning_tokens: 10,
      mark: 'exact',
    })
    // total_tokens 是派生字段，不是「未知扩展」；但本层不消费它——原样留着供审计。
    expect(normalized.provider_extras).toMatchObject({ total_tokens: 150 })
    // details 里被消费的桶不重复留在 extras，未被消费的仍在。
    expect(normalized.provider_extras.prompt_tokens_details).toEqual({ audio_tokens: 3 })
    expect(normalized.provider_extras.completion_tokens_details).toEqual({ accepted_prediction_tokens: 2 })
    // 口径钉死：四桶按报告口径直接记录（OpenAI 的 cached/reasoning 是 prompt/completion 的子集），
    // 合计是保守上界——不做「减掉子集」的二次加工（见 usage.ts 文件头）。
    expect(usageTotalTokens(normalized)).toBe(180)
  })

  it('OpenAI responses 方言：input/output + *_tokens_details', () => {
    const normalized = normalizeUsage(
      {
        input_tokens: 11,
        output_tokens: 22,
        input_tokens_details: { cached_tokens: 3 },
        output_tokens_details: { reasoning_tokens: 4 },
      },
      'exact',
    )
    expect(normalized).toMatchObject({
      input_tokens: 11,
      output_tokens: 22,
      cached_tokens: 3,
      reasoning_tokens: 4,
      mark: 'exact',
    })
  })

  it('Anthropic 方言：cache_read 计入 cached；cache_creation 只进扩展字段（计价不同不混桶）', () => {
    const normalized = normalizeUsage(
      {
        input_tokens: 30,
        output_tokens: 40,
        cache_read_input_tokens: 5,
        cache_creation_input_tokens: 7,
      },
      'exact',
    )
    expect(normalized).toMatchObject({ input_tokens: 30, output_tokens: 40, cached_tokens: 5, reasoning_tokens: 0, mark: 'exact' })
    expect(normalized.provider_extras).toEqual({ cache_creation_input_tokens: 7 })
  })

  it('裸四桶：直接给四桶也认（costReporting=exact 时保持精确）', () => {
    const normalized = normalizeUsage(
      { input_tokens: 1, output_tokens: 2, cached_tokens: 3, reasoning_tokens: 4 },
      'exact',
    )
    expect(normalized).toMatchObject({ input_tokens: 1, output_tokens: 2, cached_tokens: 3, reasoning_tokens: 4, mark: 'exact' })
    expect(usageTotalTokens(normalized)).toBe(10)
  })

  it('完全无从辨认：四桶 0 + mark=unavailable，原始形状完整留在 provider_extras（不丢证据）', () => {
    const raw = { mysterious_field: { a: 1 }, note: 'provider said nothing' }
    const normalized = normalizeUsage(raw, 'exact')
    expect(normalized).toMatchObject({ input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, mark: 'unavailable' })
    expect(normalized.provider_extras).toEqual(raw)
  })

  it('核心字段只缺一半 → mark 不高于 estimated（缺了就标，不假装精确）', () => {
    const normalized = normalizeUsage({ prompt_tokens: 12 }, 'exact')
    expect(normalized).toMatchObject({ input_tokens: 12, output_tokens: 0, mark: 'estimated' })
  })

  it('costReporting 一票否决：estimated 不高于 estimated，unavailable 直接 unavailable', () => {
    const full = { input_tokens: 1, output_tokens: 2 }
    expect(normalizeUsage(full, 'estimated').mark).toBe('estimated')
    expect(normalizeUsage(full, 'unavailable').mark).toBe('unavailable')
    // 词表外的值（JS 调用方 / 旧网关）保守当 unavailable。
    expect(normalizeUsage(full, 'bogus' as unknown as 'exact').mark).toBe('unavailable')
  })

  it('非法数字（负数 / 小数 / 字符串）按缺失处理，不会算出负数 token', () => {
    const normalized = normalizeUsage(
      { prompt_tokens: -5, completion_tokens: '12', cached_tokens: 1.5, reasoning_tokens: Number.NaN, extra: true },
      'exact',
    )
    expect(normalized).toMatchObject({ input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, mark: 'unavailable' })
    expect(normalized.provider_extras).toEqual({ extra: true })
  })
})

describe('汇总与费用估算', () => {
  const records: UsageRecordLike[] = [
    { provider_id: 'deepseek', model_id: 'chat', input_tokens: 100, output_tokens: 50, cached_tokens: 0, reasoning_tokens: 0, mark: 'exact' },
    { provider_id: 'deepseek', model_id: 'chat', input_tokens: 10, output_tokens: 5, cached_tokens: 2, reasoning_tokens: 0, mark: 'estimated' },
    { provider_id: 'anthropic', model_id: 'sonnet', input_tokens: 0, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, mark: 'unavailable' },
  ]

  it('任务级汇总：四桶求和 + 计数（exact / estimated / unavailable 各自可数）', () => {
    const totals = sumUsageTotals(records)
    expect(totals).toMatchObject({
      input_tokens: 110,
      output_tokens: 55,
      cached_tokens: 2,
      reasoning_tokens: 0,
      total_tokens: 167,
      entry_count: 3,
      exact_entries: 1,
      estimated_entries: 1,
      unavailable_entries: 1,
    })
  })

  it('全局按 provider+model 分组：顺序确定（provider / model 升序）', () => {
    const grouped = sumUsageByModel(records)
    expect(grouped.map((entry) => `${entry.provider_id}/${entry.model_id}`)).toEqual([
      'anthropic/sonnet',
      'deepseek/chat',
    ])
    const deepseek = grouped[1]
    expect(deepseek).toMatchObject({
      input_tokens: 110,
      output_tokens: 55,
      cached_tokens: 2,
      entry_count: 2,
      exact_entries: 1,
      estimated_entries: 1,
      unavailable_entries: 0,
    })
  })

  it('费用估算：全部有价目且精确 → coverage=exact（微美元精度四舍五入）', () => {
    const grouped = sumUsageByModel([
      { provider_id: 'p', model_id: 'm', input_tokens: 1_000_000, output_tokens: 500_000, cached_tokens: 0, reasoning_tokens: 0, mark: 'exact' },
    ])
    const estimate = estimateCost(grouped, {
      'p/m': { input_per_mtok_usd: 0.14, output_per_mtok_usd: 0.28, cached_per_mtok_usd: 0 },
    })
    // 1e6 × 0.14/Mtok = $0.14；0.5e6 × 0.28/Mtok = $0.14 → $0.28
    expect(estimate.usd).toBe(0.28)
    expect(estimate.coverage).toBe('exact')
  })

  it('费用估算：缺价目 / 估算用量 → coverage 降级（绝不编假精确值）', () => {
    const grouped = sumUsageByModel(records)
    const partial = estimateCost(grouped, {
      'deepseek/chat': { input_per_mtok_usd: 1, output_per_mtok_usd: 2, cached_per_mtok_usd: 0 },
    })
    // 只有 deepseek 有价目；它里面有 estimated 条目 → partial。
    expect(partial.coverage).toBe('partial')
    // 110×$1/Mtok + 55×$2/Mtok + 2×$0/Mtok = 220 微美元
    expect(partial.usd).toBe(0.00022)

    const none = estimateCost(grouped, {})
    expect(none).toEqual({ usd: 0, coverage: 'unavailable' })

    expect(estimateCost([], {})).toEqual({ usd: 0, coverage: 'exact' })
  })

  it('原始微美元（P2-1）：返回未舍入值，供账本 + 在途统一只舍入一次', () => {
    const grouped = sumUsageByModel([
      { provider_id: 'p', model_id: 'm', input_tokens: 9_999_994, output_tokens: 0, cached_tokens: 0, reasoning_tokens: 0, mark: 'exact' },
    ])
    const prices = {
      'p/m': { input_per_mtok_usd: 0.1, output_per_mtok_usd: 0, cached_per_mtok_usd: 0 },
    }
    // 9_999_994 × 0.1 = 999,999.4 微美元：原始值必须保留小数尾巴。
    expect(estimateCostMicroUsd(grouped, prices)).toBeCloseTo(999_999.4, 6)
    // 已舍入快照仍是 0.999999（单独看恰好不超 $1）。
    expect(estimateCost(grouped, prices)).toEqual({ usd: 0.999999, coverage: 'exact' })
  })
})
