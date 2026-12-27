import type { ModelPriceInfo } from './contract.ts'

export const DEEPSEEK_OFFICIAL_CNY_VERIFIED_AT = '2026-12-10'

interface CnyRates {
  readonly inputPerMtokCny: number
  readonly cachedPerMtokCny: number
  readonly outputPerMtokCny: number
}

const DEEPSEEK_TABLE: Record<'flash' | 'pro', { readonly peak: CnyRates; readonly offPeak: CnyRates }> = {
  flash: {
    peak: { inputPerMtokCny: 2, cachedPerMtokCny: 0.04, outputPerMtokCny: 8 },
    offPeak: { inputPerMtokCny: 1, cachedPerMtokCny: 0.02, outputPerMtokCny: 4 },
  },
  pro: {
    peak: { inputPerMtokCny: 9, cachedPerMtokCny: 0.3, outputPerMtokCny: 27 },
    offPeak: { inputPerMtokCny: 4.5, cachedPerMtokCny: 0.15, outputPerMtokCny: 13.5 },
  },
}

/** 用于界面说明的一句人话。 */
export const DEEPSEEK_PEAK_NOTE = '工作日 9–12 点、14–18 点为高峰价，其余时段（含周末、节假日）半价'

/**
 * 落在工作日（周一至周五）的法定节假日放假日（北京时间日期）。周末本来就是空闲时段，无需录入；
 * 周末调休上班日按官方口径（只写「周一至周五」）仍算空闲。
 *
 * 2027：国办发明电〔2026〕10 号。**每年 11 月国务院公布次年安排后补录下一年**；
 * 未录入的年份按普通工作日算（偏贵、保守）。
 */
const WEEKDAY_HOLIDAYS = new Set<string>([
  // 2027 元旦 1/1（周五）
  '2027-01-01',
  // 2027 春节 2/5–2/13 中的工作日
  '2027-02-05', '2027-02-08', '2027-02-09', '2027-02-10', '2027-02-11', '2027-02-12',
  // 2027 清明 4/5（周一）
  '2027-04-05',
  // 2027 劳动节 5/3–5/5
  '2027-05-03', '2027-05-04', '2027-05-05',
  // 2027 端午 6/9、中秋 9/15
  '2027-06-09', '2027-09-15',
  // 2027 国庆 10/1–10/7 中的工作日
  '2027-10-01', '2027-10-04', '2027-10-05', '2027-10-06', '2027-10-07',
])

/** 节假日表已录入的年份（测试守卫：每年 12 月起必须已录入次年，提醒补录）。 */
export function holidayYearsCovered(): number[] {
  return [...new Set([...WEEKDAY_HOLIDAYS].map((day) => Number(day.slice(0, 4))))].sort()
}

const BEIJING_OFFSET_MS = 8 * 3600_000

/** 北京时间 `YYYY-MM-DD` + 小时（0–23）是否 DeepSeek 高峰时段。高峰边界都是整点，所以按小时判即可。 */
export function isDeepseekPeak(beijingDay: string, beijingHour: number): boolean {
  if (WEEKDAY_HOLIDAYS.has(beijingDay)) return false
  const weekday = new Date(`${beijingDay}T00:00:00Z`).getUTCDay()
  if (weekday === 0 || weekday === 6 || Number.isNaN(weekday)) return false
  return (beijingHour >= 9 && beijingHour < 12) || (beijingHour >= 14 && beijingHour < 18)
}

export function isDeepseekPeakAt(epochMs: number): boolean {
  const local = new Date(epochMs + BEIJING_OFFSET_MS)
  return isDeepseekPeak(local.toISOString().slice(0, 10), local.getUTCHours())
}

/** 名字含 deepseek 的模型 → DeepSeek 官方价（高峰价放在主字段，空闲价放 `offPeak`）；否则 undefined。 */
export function deepseekOfficialPrice(providerId: string, modelId: string): ModelPriceInfo | undefined {
  if (!/deepseek/iu.test(modelId)) return undefined
  const tier = DEEPSEEK_TABLE[/pro/iu.test(modelId) ? 'pro' : 'flash']
  return {
    providerId,
    modelId,
    source: 'official',
    pricingBasis: providerId.trim().toLowerCase() === 'deepseek' ? 'official_api' : 'builtin_reference',
    referenceProvider: 'deepseek',
    priceVerifiedAt: DEEPSEEK_OFFICIAL_CNY_VERIFIED_AT,
    ...(providerId.trim().toLowerCase() === 'deepseek' ? {} : {
      priceNote: `按 DeepSeek 参考价估算（${DEEPSEEK_OFFICIAL_CNY_VERIFIED_AT} 核验），非渠道实际结算价。${DEEPSEEK_PEAK_NOTE}`,
    }),
    currency: 'CNY',
    inputPerMtokUsd: 0,
    outputPerMtokUsd: 0,
    cachedPerMtokUsd: 0,
    ...tier.peak,
    offPeak: tier.offPeak,
    peakSchedule: 'deepseek-cn',
  }
}

/** 有分时价时，按「是否高峰」取实际单价；没有分时价原样返回。 */
export function priceForPeriod(price: ModelPriceInfo, peak: boolean): ModelPriceInfo {
  if (price.offPeak === undefined || peak) return price
  return { ...price, ...price.offPeak }
}

/** 逐行：按调用发生时刻取价。 */
export function priceAt(price: ModelPriceInfo, epochMs: number | undefined): ModelPriceInfo {
  if (price.offPeak === undefined || epochMs === undefined) return price
  return priceForPeriod(price, isDeepseekPeakAt(epochMs))
}

/** 分组：按北京日期 + 小时取价（缺小时信息时按高峰，保守）。 */
export function priceAtBucket(price: ModelPriceInfo, beijingDay: string | undefined, beijingHour: number | undefined): ModelPriceInfo {
  if (price.offPeak === undefined || beijingDay === undefined || beijingHour === undefined) return price
  return priceForPeriod(price, isDeepseekPeak(beijingDay, beijingHour))
}
