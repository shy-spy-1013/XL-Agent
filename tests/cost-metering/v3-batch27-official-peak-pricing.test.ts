import { describe, expect, it } from 'vitest'
import {
  aggregateSessionUsage,
  deepseekOfficialPrice,
  isDeepseekPeak,
  isDeepseekPeakAt,
  resolveModelPricing,
  sumGroupedBucketsMicroCny,
} from '../../packages/core-services/cost-metering/src/index.ts'

/** 北京时间 → epoch 毫秒。 */
const bj = (iso: string): number => Date.parse(`${iso}+08:00`)

describe('DeepSeek 官方分时价', () => {
  it('高峰判定：工作日 9–12、14–18 点（整点边界）；周末、法定节假日、调休周日都算空闲', () => {
    // 2027-03-03 周三
    expect(isDeepseekPeakAt(bj('2027-03-03T08:59:59'))).toBe(false)
    expect(isDeepseekPeakAt(bj('2027-03-03T09:00:00'))).toBe(true)
    expect(isDeepseekPeakAt(bj('2027-03-03T11:59:59'))).toBe(true)
    expect(isDeepseekPeakAt(bj('2027-03-03T12:00:00'))).toBe(false)
    expect(isDeepseekPeakAt(bj('2027-03-03T13:59:59'))).toBe(false)
    expect(isDeepseekPeakAt(bj('2027-03-03T14:00:00'))).toBe(true)
    expect(isDeepseekPeakAt(bj('2027-03-03T17:59:59'))).toBe(true)
    expect(isDeepseekPeakAt(bj('2027-03-03T18:00:00'))).toBe(false)
    // 周六、周日
    expect(isDeepseekPeak('2027-03-06', 10)).toBe(false)
    expect(isDeepseekPeak('2027-03-07', 10)).toBe(false)
    // 2027 法定节假日落在工作日：元旦 1/1（周五）、春节 2/8（周一）、端午 6/9（周三）、国庆 10/4（周一）
    for (const day of ['2027-01-01', '2027-02-08', '2027-06-09', '2027-10-04']) expect(isDeepseekPeak(day, 10)).toBe(false)
    // 调休上班的周日（1/31）按官方口径仍算空闲
    expect(isDeepseekPeak('2027-01-31', 10)).toBe(false)
    // 节后第一个工作日恢复高峰
    expect(isDeepseekPeak('2027-02-15', 10)).toBe(true)
    // UTC 换算：北京周一 9:30 = UTC 周一 01:30；北京周六 01:30 = UTC 周五 17:30（UTC 看是工作日，北京看是周末）
    expect(isDeepseekPeakAt(Date.parse('2027-03-08T01:30:00Z'))).toBe(true)
    expect(isDeepseekPeakAt(Date.parse('2027-03-05T17:30:00Z'))).toBe(false)
  })

  it('名字含 deepseek 的模型（含方舟套餐）按官方人民币价：pro 归 V4 Pro，其余归 Flash；手填单价 / 包月仍优先', () => {
    const ark = resolveModelPricing('ark-plan', 'deepseek-v4.1-flash', {}, new Map())
    expect(ark).toMatchObject({ source: 'official', currency: 'CNY', inputPerMtokCny: 2, cachedPerMtokCny: 0.04, outputPerMtokCny: 8 })
    expect(ark.offPeak).toEqual({ inputPerMtokCny: 1, cachedPerMtokCny: 0.02, outputPerMtokCny: 4 })
    expect(deepseekOfficialPrice('deepseek', 'deepseek-v4-pro')).toMatchObject({ inputPerMtokCny: 9, outputPerMtokCny: 27, cachedPerMtokCny: 0.3 })
    expect(deepseekOfficialPrice('kimi', 'kimi-k2')).toBeUndefined()
    const custom = resolveModelPricing('ark-plan', 'deepseek-v4.1-flash', {
      'ark-plan/deepseek-v4.1-flash': { input_per_mtok_usd: 0, output_per_mtok_usd: 0, cached_per_mtok_usd: 0, currency: 'CNY', input_per_mtok_cny: 5, output_per_mtok_cny: 5, cached_per_mtok_cny: 5 },
    } as never, new Map())
    expect(custom).toMatchObject({ source: 'custom', inputPerMtokCny: 5 })
    expect(custom.offPeak).toBeUndefined()
    const plan = resolveModelPricing('ark-plan', 'deepseek-v4.1-flash', { 'ark-plan/deepseek-v4.1-flash': { input_per_mtok_usd: 0, output_per_mtok_usd: 0, cached_per_mtok_usd: 0, billing_mode: 'plan' } } as never, new Map())
    expect(plan.source).toBe('plan')
  })

  it('逐行（每条回复）与分组（费用页 / 预算）两条路径：同样的调用算出同样的钱，空闲恰好半价', () => {
    const resolvePrice = (p: string, m: string) => resolveModelPricing(p, m, {}, new Map())
    const base = { taskId: null, sessionId: 's1', turnId: 't', providerId: 'ark-plan', modelId: 'deepseek-v4.1-flash', reasoningTokens: 0, extras: null, mark: 'exact' }
    // 100 万未命中 + 100 万命中 + 100 万输出：高峰 2 + 0.04 + 8 = 10.04 元；空闲 5.02 元
    const tokens = { inputTokens: 1_000_000, cachedTokens: 1_000_000, outputTokens: 1_000_000 }
    const peakAt = bj('2027-03-03T10:00:00')
    const offAt = bj('2027-03-03T20:00:00')
    const rows = [
      { ...base, ...tokens, id: 1, createdAt: peakAt },
      { ...base, ...tokens, id: 2, turnId: 't2', createdAt: offAt },
    ]
    const perReply = aggregateSessionUsage({ rows, resolvePrice, usdToCnyRate: 7.2 } as never) as { sessionCost: { totalCostCny: number | null } }
    expect(perReply.sessionCost.totalCostCny).toBeCloseTo(15.06, 6)
    const bucket = (day: string, hour: number) => ({ beijingDay: day, beijingHour: hour, purposeKey: 'chat', providerId: 'ark-plan', modelId: 'deepseek-v4.1-flash', markBucket: 'billable' as const, ...tokens, reasoningTokens: 0, entryCount: 1, perImageUsdSum: 0, perImageEntryCount: 0 })
    const grouped = sumGroupedBucketsMicroCny([bucket('2027-03-03', 10), bucket('2027-03-03', 20)], resolvePrice, 7.2)
    expect(grouped / 1_000_000).toBeCloseTo(15.06, 6)
    // 缺小时信息（旧数据源）按高峰，保守
    const legacy = sumGroupedBucketsMicroCny([{ ...bucket('2027-03-03', 20), beijingHour: undefined }], resolvePrice, 7.2)
    expect(legacy / 1_000_000).toBeCloseTo(10.04, 6)
  })
})

describe('节假日表补录提醒', () => {
  it('每年 12 月起必须已录入次年法定节假日（国务院通常 11 月公布；未录入会按工作日高峰价算，偏贵）', async () => {
    const { holidayYearsCovered } = await import('../../packages/core-services/cost-metering/src/official-cny.ts')
    const now = new Date(Date.now() + 8 * 3600_000)
    const year = now.getUTCFullYear()
    const needed = now.getUTCMonth() === 11 ? year + 1 : year
    // 2026 年 8 月 16 日才开始分时价，2026 年本身不录入（历史账单按高峰算，保守）。
    if (needed <= 2026) return
    expect(holidayYearsCovered(), `请按国务院办公厅 ${String(needed)} 年节假日安排补录 official-cny.ts 的 WEEKDAY_HOLIDAYS`).toContain(needed)
  })
})

