import { DEEPSEEK_PEAK_NOTE, priceAtBucket } from './official-cny.ts'
import { formatShortDayLabel, type BeijingPeriodWindow } from './beijing-time.ts'
import {
  DEFAULT_USD_TO_CNY_RATE,
  type CostDashboardDailyPoint,
  type CostDashboardModelItem,
  type CostDashboardPurposeItem,
  type CostDashboardSnapshot,
  type CostDashboardTopSession,
  type CostPricingModelRow,
  type ModelPriceInfo,
  type MonthlyBudgetAlertTier,
  type MonthlyBudgetStatus,
  type PricingSource,
} from './contract.ts'
import { modelPriceKey, type ExtendedPriceTable, type OfficialPriceCatalog } from './pi-ai-catalog.ts'


export interface UsageGroupedDayPurposeModelLike {
  readonly beijingDay: string
  readonly beijingHour?: number
  readonly purposeKey: string
  readonly providerId: string
  readonly modelId: string
  readonly markBucket: 'billable' | 'unavailable'
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly entryCount: number
  readonly perImageUsdSum: number
  readonly perImageEntryCount: number
}

export interface UsageGroupedSessionModelLike {
  readonly sessionId: string
  readonly beijingDay?: string
  readonly beijingHour?: number
  readonly providerId: string
  readonly modelId: string
  readonly markBucket: 'billable' | 'unavailable'
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly entryCount: number
  readonly perImageUsdSum: number
  readonly perImageEntryCount: number
  readonly lastAt: number
}

export interface DistinctUsageModelLike {
  readonly providerId: string
  readonly modelId: string
  readonly entryCount: number
}

export interface ConfiguredModelLike {
  readonly providerId: string
  readonly modelId: string
  readonly modelName: string
  readonly isBuiltin: boolean
}

export interface SessionMetaLike {
  readonly title: string
  readonly origin: 'assistant' | 'workbench'
}

interface CanonicalPurposeMeta {
  readonly key: string
  readonly label: string
  readonly isBackground: boolean
  readonly colorToken: string
  readonly order: number
}

const CANONICAL_PURPOSES: Readonly<Record<string, CanonicalPurposeMeta>> = {
  assistant_chat: { key: 'assistant_chat', label: '晓灵聊天', isBackground: false, colorToken: 'var(--cost-s1)', order: 1 },
  workbench_task: { key: 'workbench_task', label: '工作台任务', isBackground: false, colorToken: 'var(--cost-s2)', order: 2 },
  memory: { key: 'memory', label: '记忆整理', isBackground: true, colorToken: 'var(--cost-s3)', order: 3 },
  compaction: { key: 'compaction', label: '自动整理上下文', isBackground: true, colorToken: 'var(--cost-s4)', order: 4 },
  vision_proxy: { key: 'vision_proxy', label: 'Flash 代看图', isBackground: true, colorToken: 'var(--cost-s5)', order: 5 },
  image_gen: { key: 'image_gen', label: '生图', isBackground: false, colorToken: 'var(--cost-s6)', order: 6 },
  watchdog: { key: 'watchdog', label: '看护', isBackground: true, colorToken: 'var(--cost-s3)', order: 7 },
  btw: { key: 'btw', label: '旁问', isBackground: true, colorToken: 'var(--cost-s5)', order: 8 },
  session_title: { key: 'session_title', label: '会话标题', isBackground: true, colorToken: 'var(--cost-s4)', order: 9 },
  other_bg: { key: 'other_bg', label: '其他后台', isBackground: true, colorToken: 'var(--cost-s5)', order: 10 },
  background_task: { key: 'background_task', label: '后台任务', isBackground: false, colorToken: 'var(--cost-s3)', order: 2.2 },
  scheduled_task: { key: 'scheduled_task', label: '定时任务', isBackground: false, colorToken: 'var(--cost-s6)', order: 2.5 },
}

const SERIES_COLORS = [
  'var(--cost-s1)',
  'var(--cost-s2)',
  'var(--cost-s3)',
  'var(--cost-s4)',
  'var(--cost-s5)',
  'var(--cost-s6)',
] as const

function canonicalPurposeOf(rawPurposeKey: string): CanonicalPurposeMeta {
  switch (rawPurposeKey) {
    case 'assistant_chat':
      return CANONICAL_PURPOSES.assistant_chat!
    case 'background_task':
      return CANONICAL_PURPOSES.background_task!
    case 'scheduled_task':
      return CANONICAL_PURPOSES.scheduled_task!
    case 'workbench_task':
    case 'workbench_chat':
    case 'delegate':
      return CANONICAL_PURPOSES.workbench_task!
    case 'memory_extract':
    case 'memory_consolidate':
      return CANONICAL_PURPOSES.memory!
    case 'compaction':
      return CANONICAL_PURPOSES.compaction!
    case 'vision_proxy':
      return CANONICAL_PURPOSES.vision_proxy!
    case 'image_gen':
      return CANONICAL_PURPOSES.image_gen!
    case 'watchdog':
      return CANONICAL_PURPOSES.watchdog!
    case 'btw':
      return CANONICAL_PURPOSES.btw!
    case 'session_title':
      return CANONICAL_PURPOSES.session_title!
    default:
      return CANONICAL_PURPOSES.other_bg!
  }
}

export function priceOrigin(price: ModelPriceInfo, source = price.source) {
  if (source === 'per_image') return { pricingBasis: 'per_image' as const }
  const { pricingBasis, referenceProvider, priceVerifiedAt, priceNote } = price
  return { pricingBasis, referenceProvider, priceVerifiedAt, priceNote }
}

interface BucketCostResult {
  readonly costMicroCny: number
  readonly cacheSavedMicroCny: number
  readonly pricingSource: PricingSource
  readonly billablePriced: boolean
}

function priceGroupedBucket(
  bucket: {
    readonly markBucket: 'billable' | 'unavailable'
    readonly inputTokens: number
    readonly outputTokens: number
    readonly cachedTokens: number
    readonly perImageUsdSum: number
    readonly perImageEntryCount: number
  },
  price: ModelPriceInfo,
  rate: number,
): BucketCostResult {
  let costMicroCny = 0
  let cacheSavedMicroCny = 0
  let billablePriced = false
  let pricingSource: PricingSource = price.source

  if (bucket.perImageEntryCount > 0 && bucket.perImageUsdSum > 0 && bucket.markBucket !== 'unavailable') {
    costMicroCny += bucket.perImageUsdSum * 1_000_000 * rate
    billablePriced = true
    pricingSource = 'per_image'
  }

  const hasTokenUsage = bucket.inputTokens > 0 || bucket.outputTokens > 0 || bucket.cachedTokens > 0
  if (hasTokenUsage && bucket.markBucket !== 'unavailable' && price.source !== 'plan' && price.source !== 'unpriced') {
    if (price.currency === 'CNY') {
      const inCny = price.inputPerMtokCny ?? price.inputPerMtokUsd
      const outCny = price.outputPerMtokCny ?? price.outputPerMtokUsd
      const cachedCny = price.cachedPerMtokCny ?? price.cachedPerMtokUsd
      costMicroCny +=
        Math.max(0, bucket.inputTokens) * inCny
        + Math.max(0, bucket.cachedTokens) * cachedCny
        + Math.max(0, bucket.outputTokens) * outCny
      cacheSavedMicroCny += Math.max(0, bucket.cachedTokens) * Math.max(0, inCny - cachedCny)
      billablePriced = true
    } else {
      const microUsd =
        Math.max(0, bucket.inputTokens) * price.inputPerMtokUsd
        + Math.max(0, bucket.cachedTokens) * price.cachedPerMtokUsd
        + Math.max(0, bucket.outputTokens) * price.outputPerMtokUsd
      const savedMicroUsd = Math.max(0, bucket.cachedTokens) * Math.max(0, price.inputPerMtokUsd - price.cachedPerMtokUsd)
      costMicroCny += microUsd * rate
      cacheSavedMicroCny += savedMicroUsd * rate
      billablePriced = true
    }
  }

  return { costMicroCny, cacheSavedMicroCny, pricingSource, billablePriced }
}

function roundMicroCny(microCny: number): number {
  return Math.round(microCny) / 1_000_000
}

/**
 * 汇总某个时间窗的总金额（微元，精确整数舍入），用于对比期与月预算计算。
 */
export function sumGroupedBucketsMicroCny(
  buckets: readonly UsageGroupedDayPurposeModelLike[],
  resolvePrice: (providerId: string, modelId: string) => ModelPriceInfo,
  rate: number,
): number {
  let totalMicro = 0
  for (const bucket of buckets) {
    const price = priceAtBucket(resolvePrice(bucket.providerId, bucket.modelId), bucket.beijingDay, bucket.beijingHour)
    const res = priceGroupedBucket(bucket, price, rate)
    if (res.billablePriced) totalMicro += res.costMicroCny
  }
  return totalMicro
}

export function buildMonthlyBudgetStatus(input: {
  readonly yearMonth: string
  readonly budgetCny: number | null
  readonly monthBuckets: readonly UsageGroupedDayPurposeModelLike[]
  readonly resolvePrice: (providerId: string, modelId: string) => ModelPriceInfo
  readonly usdToCnyRate: number
}): MonthlyBudgetStatus {
  const spentMicro = sumGroupedBucketsMicroCny(input.monthBuckets, input.resolvePrice, input.usdToCnyRate)
  const spentCny = roundMicroCny(spentMicro)
  const budgetCny = typeof input.budgetCny === 'number' && Number.isFinite(input.budgetCny) && input.budgetCny > 0
    ? input.budgetCny
    : null
  if (budgetCny === null) {
    return {
      yearMonth: input.yearMonth,
      budgetCny: null,
      spentCny,
      percent: null,
      alertTier: 'none',
    }
  }
  const ratio = spentCny / budgetCny
  const percent = Math.round(ratio * 100)
  const alertTier: MonthlyBudgetAlertTier = ratio >= 1 ? '100' : ratio >= 0.8 ? '80' : 'none'
  return {
    yearMonth: input.yearMonth,
    budgetCny,
    spentCny,
    percent,
    alertTier,
  }
}

export interface BuildCostDashboardInput {
  readonly window: BeijingPeriodWindow
  readonly periodBuckets: readonly UsageGroupedDayPurposeModelLike[]
  readonly compareBuckets: readonly UsageGroupedDayPurposeModelLike[]
  readonly currentMonthBuckets: readonly UsageGroupedDayPurposeModelLike[]
  readonly sessionBuckets: readonly UsageGroupedSessionModelLike[]
  readonly distinctUsageModels: readonly DistinctUsageModelLike[]
  readonly configuredModels: readonly ConfiguredModelLike[]
  readonly customPrices: ExtendedPriceTable
  readonly officialCatalog: OfficialPriceCatalog
  readonly resolvePrice: (providerId: string, modelId: string) => ModelPriceInfo
  readonly resolveModelName: (providerId: string, modelId: string) => string
  readonly resolveSessionMeta: (sessionId: string) => SessionMetaLike | undefined
  readonly guardrailConfigVersion: number
  readonly usdToCnyRate: number
  readonly monthlyBudgetCny: number | null
  readonly generatedAt: number
}

export function buildCostDashboardSnapshot(input: BuildCostDashboardInput): CostDashboardSnapshot {
  const rate = typeof input.usdToCnyRate === 'number' && Number.isFinite(input.usdToCnyRate) && input.usdToCnyRate > 0
    ? input.usdToCnyRate
    : DEFAULT_USD_TO_CNY_RATE

  const hasAnyRecords = input.periodBuckets.length > 0 || input.distinctUsageModels.length > 0

  let totalCostMicroCny = 0
  let totalCacheSavedMicroCny = 0
  let totalCalls = 0
  let backgroundCalls = 0
  let pricedCalls = 0
  let unpricedCalls = 0
  let unpricedTokens = 0
  let totalInputUnCached = 0
  let totalCached = 0

  interface PurposeAcc {
    meta: CanonicalPurposeMeta
    costMicroCny: number
    calls: number
    totalTokens: number
  }
  const purposeMap = new Map<string, PurposeAcc>()

  interface ModelAcc {
    key: string
    providerId: string
    modelId: string
    modelName: string
    pricingSource: PricingSource
    costMicroCny: number
    hasPricedCost: boolean
    inputTokens: number
    cachedTokens: number
    outputTokens: number
    calls: number
    perImageUsdSum: number
    perImageEntries: number
  }
  const modelMap = new Map<string, ModelAcc>()

  interface DayAcc {
    day: string
    totalMicroCny: number
    byPurposeMicro: Map<string, number>
    byModelMicro: Map<string, number>
  }
  const dayMap = new Map<string, DayAcc>()
  for (const day of input.window.days) {
    dayMap.set(day, { day, totalMicroCny: 0, byPurposeMicro: new Map(), byModelMicro: new Map() })
  }

  for (const bucket of input.periodBuckets) {
    const purposeMeta = canonicalPurposeOf(bucket.purposeKey)
    const price = priceAtBucket(input.resolvePrice(bucket.providerId, bucket.modelId), bucket.beijingDay, bucket.beijingHour)
    const billed = priceGroupedBucket(bucket, price, rate)
    const rowTokens = Math.max(0, bucket.inputTokens) + Math.max(0, bucket.cachedTokens) + Math.max(0, bucket.outputTokens)
    const mKey = `${bucket.providerId}/${bucket.modelId}`

    totalCalls += bucket.entryCount
    if (billed.billablePriced) pricedCalls += bucket.entryCount
    if (billed.pricingSource === 'unpriced') {
      unpricedCalls += bucket.entryCount
      unpricedTokens += rowTokens
    }
    if (purposeMeta.isBackground) backgroundCalls += bucket.entryCount
    totalInputUnCached += Math.max(0, bucket.inputTokens)
    totalCached += Math.max(0, bucket.cachedTokens)
    if (billed.billablePriced) {
      totalCostMicroCny += billed.costMicroCny
      totalCacheSavedMicroCny += billed.cacheSavedMicroCny
    }

    let pAcc = purposeMap.get(purposeMeta.key)
    if (pAcc === undefined) {
      pAcc = { meta: purposeMeta, costMicroCny: 0, calls: 0, totalTokens: 0 }
      purposeMap.set(purposeMeta.key, pAcc)
    }
    pAcc.calls += bucket.entryCount
    pAcc.totalTokens += rowTokens
    if (billed.billablePriced) pAcc.costMicroCny += billed.costMicroCny

    let mAcc = modelMap.get(mKey)
    if (mAcc === undefined) {
      mAcc = {
        key: mKey,
        providerId: bucket.providerId,
        modelId: bucket.modelId,
        modelName: input.resolveModelName(bucket.providerId, bucket.modelId),
        pricingSource: billed.pricingSource,
        costMicroCny: 0,
        hasPricedCost: false,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        calls: 0,
        perImageUsdSum: 0,
        perImageEntries: 0,
      }
      modelMap.set(mKey, mAcc)
    }
    mAcc.calls += bucket.entryCount
    mAcc.inputTokens += Math.max(0, bucket.inputTokens)
    mAcc.cachedTokens += Math.max(0, bucket.cachedTokens)
    mAcc.outputTokens += Math.max(0, bucket.outputTokens)
    mAcc.perImageUsdSum += Math.max(0, bucket.perImageUsdSum)
    mAcc.perImageEntries += Math.max(0, bucket.perImageEntryCount)
    if (billed.pricingSource === 'per_image') {
      mAcc.pricingSource = 'per_image'
    }
    if (billed.billablePriced) {
      mAcc.costMicroCny += billed.costMicroCny
      mAcc.hasPricedCost = true
    }

    let dAcc = dayMap.get(bucket.beijingDay)
    if (dAcc === undefined) {
      dAcc = { day: bucket.beijingDay, totalMicroCny: 0, byPurposeMicro: new Map(), byModelMicro: new Map() }
      dayMap.set(bucket.beijingDay, dAcc)
    }
    if (billed.billablePriced) {
      dAcc.totalMicroCny += billed.costMicroCny
      dAcc.byPurposeMicro.set(purposeMeta.key, (dAcc.byPurposeMicro.get(purposeMeta.key) ?? 0) + billed.costMicroCny)
      dAcc.byModelMicro.set(mKey, (dAcc.byModelMicro.get(mKey) ?? 0) + billed.costMicroCny)
    }
  }

  const totalCostCny = roundMicroCny(totalCostMicroCny)
  const cacheSavedCny = roundMicroCny(totalCacheSavedMicroCny)
  const totalInputAll = totalInputUnCached + totalCached
  const cacheHitPercent = totalInputAll > 0 ? Math.round((totalCached / totalInputAll) * 100) : null

  const compareMicro = sumGroupedBucketsMicroCny(input.compareBuckets, input.resolvePrice, rate)
  const previousPeriodCostCny = input.compareBuckets.length > 0 ? roundMicroCny(compareMicro) : null
  const deltaPercent = previousPeriodCostCny !== null && previousPeriodCostCny > 0
    ? Math.round(((totalCostCny - previousPeriodCostCny) / previousPeriodCostCny) * 100)
    : null

  // 按用途列表（保持原型顺序，只列出本时段有调用的用途，各项金额求和严格对齐总额）
  const byPurposeRaw = [...purposeMap.values()].sort(
    (a, b) => a.meta.order - b.meta.order || b.costMicroCny - a.costMicroCny,
  )
  const byPurpose: CostDashboardPurposeItem[] = byPurposeRaw.map((acc) => ({
    key: acc.meta.key,
    label: acc.meta.label,
    isBackground: acc.meta.isBackground,
    costCny: roundMicroCny(acc.costMicroCny),
    sharePercent: totalCostMicroCny > 0 ? Math.round((acc.costMicroCny / totalCostMicroCny) * 100) : 0,
    calls: acc.calls,
    totalTokens: acc.totalTokens,
    colorToken: acc.meta.colorToken,
  }))

  // 按模型列表（按金额降序，未定价/包月排在已定价之后，并统计未定价模型数）
  const byModelSorted = [...modelMap.values()].sort((a, b) => {
    const aPriced = a.hasPricedCost ? 1 : 0
    const bPriced = b.hasPricedCost ? 1 : 0
    if (aPriced !== bPriced) return bPriced - aPriced
    if (b.costMicroCny !== a.costMicroCny) return b.costMicroCny - a.costMicroCny
    return b.calls - a.calls || a.key.localeCompare(b.key)
  })
  const byModel: CostDashboardModelItem[] = byModelSorted.map((acc, idx) => {
    const totalInput = acc.inputTokens + acc.cachedTokens
    const isUnpricedOrPlan = acc.pricingSource === 'unpriced' || acc.pricingSource === 'plan'
    const costCny = isUnpricedOrPlan ? null : (acc.hasPricedCost ? roundMicroCny(acc.costMicroCny) : 0)
    return {
      providerId: acc.providerId,
      modelId: acc.modelId,
      modelName: acc.modelName,
      pricingSource: acc.pricingSource,
      ...priceOrigin(input.resolvePrice(acc.providerId, acc.modelId), acc.pricingSource),
      costCny,
      sharePercent: costCny !== null && totalCostMicroCny > 0 ? Math.round((acc.costMicroCny / totalCostMicroCny) * 100) : null,
      inputTokens: acc.inputTokens,
      cachedTokens: acc.cachedTokens,
      totalInputTokens: totalInput,
      outputTokens: acc.outputTokens,
      cacheHitPercent: totalInput > 0 ? Math.round((acc.cachedTokens / totalInput) * 100) : null,
      calls: acc.calls,
      perImageUsd: acc.perImageEntries > 0 ? acc.perImageUsdSum / acc.perImageEntries : null,
      colorToken: SERIES_COLORS[idx % SERIES_COLORS.length]!,
    }
  })
  const unpricedModelCount = byModel.filter((item) => item.pricingSource === 'unpriced').length

  // 按日堆叠序列（升序）
  const sortedDays = [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day))
  let maxDayCostCny = 0
  let maxDayLabel: string | null = null
  const daily: CostDashboardDailyPoint[] = sortedDays.map((d) => {
    const dayTotal = roundMicroCny(d.totalMicroCny)
    const label = formatShortDayLabel(d.day)
    if (dayTotal > maxDayCostCny) {
      maxDayCostCny = dayTotal
      maxDayLabel = label
    }
    const byPurposeObj: Record<string, number> = {}
    for (const [k, v] of d.byPurposeMicro.entries()) {
      if (v > 0) byPurposeObj[k] = roundMicroCny(v)
    }
    const byModelObj: Record<string, number> = {}
    for (const [k, v] of d.byModelMicro.entries()) {
      if (v > 0) byModelObj[k] = roundMicroCny(v)
    }
    return {
      day: d.day,
      label,
      totalCostCny: dayTotal,
      byPurpose: byPurposeObj,
      byModel: byModelObj,
    }
  })

  const dayCount = Math.max(1, daily.length)
  const dailyAverageCny = roundMicroCny(totalCostMicroCny / dayCount)

  // 最费钱的对话前 5 名（只含标题与金额，绝不碰消息正文）
  interface SessionAcc {
    sessionId: string
    costMicroCny: number
    totalTokens: number
    calls: number
    lastAt: number
  }
  const sessionMap = new Map<string, SessionAcc>()
  for (const bucket of input.sessionBuckets) {
    const price = priceAtBucket(input.resolvePrice(bucket.providerId, bucket.modelId), bucket.beijingDay, bucket.beijingHour)
    const billed = priceGroupedBucket(bucket, price, rate)
    const tokens = Math.max(0, bucket.inputTokens) + Math.max(0, bucket.cachedTokens) + Math.max(0, bucket.outputTokens)
    let acc = sessionMap.get(bucket.sessionId)
    if (acc === undefined) {
      acc = { sessionId: bucket.sessionId, costMicroCny: 0, totalTokens: 0, calls: 0, lastAt: bucket.lastAt }
      sessionMap.set(bucket.sessionId, acc)
    }
    if (billed.billablePriced) acc.costMicroCny += billed.costMicroCny
    acc.totalTokens += tokens
    acc.calls += bucket.entryCount
    if (bucket.lastAt > acc.lastAt) acc.lastAt = bucket.lastAt
  }
  const topSessions: CostDashboardTopSession[] = [...sessionMap.values()]
    .filter((item) => item.costMicroCny > 0)
    .sort((a, b) => b.costMicroCny - a.costMicroCny || b.totalTokens - a.totalTokens || b.lastAt - a.lastAt)
    .slice(0, 5)
    .map((item) => {
      const meta = input.resolveSessionMeta(item.sessionId)
      return {
        sessionId: item.sessionId,
        title: meta?.title && meta.title.trim().length > 0 ? meta.title.trim() : '未命名对话',
        origin: meta?.origin ?? 'workbench',
        costCny: roundMicroCny(item.costMicroCny),
        totalTokens: item.totalTokens,
        calls: item.calls,
      }
    })

  // 单价与汇率子页的模型列表（合并：已配置模型 + 账本出现过的模型 + guardrail_configs.prices 里的条目）
  const observedPerImageUsd = new Map<string, number>()
  for (const b of input.periodBuckets) {
    if (b.perImageEntryCount > 0 && b.perImageUsdSum > 0) {
      const k = modelPriceKey(b.providerId, b.modelId)
      if (!observedPerImageUsd.has(k)) {
        observedPerImageUsd.set(k, b.perImageUsdSum / b.perImageEntryCount)
      }
    }
  }
  const pricingRowMap = new Map<string, CostPricingModelRow>()
  const addPricingRow = (providerId: string, modelId: string, isBuiltinHint?: boolean) => {
    const exactKey = `${providerId}/${modelId}`
    const normKey = modelPriceKey(providerId, modelId)
    if (pricingRowMap.has(normKey)) return
    const official = input.officialCatalog.get(normKey)
    const custom = input.customPrices[exactKey] ?? input.customPrices[normKey]
    const resolved = input.resolvePrice(providerId, modelId)
    const perImageUsd = resolved.perImageUsd ?? observedPerImageUsd.get(normKey) ?? null
    const isCustomModel = isBuiltinHint !== undefined ? !isBuiltinHint : official === undefined
    const modelName = input.resolveModelName(providerId, modelId)

    let inputPerMtokCny: number | null = null
    let outputPerMtokCny: number | null = null
    let cachedPerMtokCny: number | null = null
    let inputPerMtokUsd: number | null = null
    let outputPerMtokUsd: number | null = null
    let cachedPerMtokUsd: number | null = null
    let currency: 'USD' | 'CNY' | null = null

    if (resolved.source === 'custom') {
      if (resolved.currency === 'CNY') {
        currency = 'CNY'
        inputPerMtokCny = resolved.inputPerMtokCny ?? resolved.inputPerMtokUsd
        outputPerMtokCny = resolved.outputPerMtokCny ?? resolved.outputPerMtokUsd
        cachedPerMtokCny = resolved.cachedPerMtokCny ?? resolved.cachedPerMtokUsd
      } else {
        currency = 'USD'
        inputPerMtokUsd = resolved.inputPerMtokUsd
        outputPerMtokUsd = resolved.outputPerMtokUsd
        cachedPerMtokUsd = resolved.cachedPerMtokUsd
        inputPerMtokCny = resolved.inputPerMtokUsd * rate
        outputPerMtokCny = resolved.outputPerMtokUsd * rate
        cachedPerMtokCny = resolved.cachedPerMtokUsd * rate
      }
    } else if (resolved.source === 'official' && resolved.currency === 'CNY') {
      currency = 'CNY'
      inputPerMtokCny = resolved.inputPerMtokCny ?? 0
      outputPerMtokCny = resolved.outputPerMtokCny ?? 0
      cachedPerMtokCny = resolved.cachedPerMtokCny ?? 0
    } else if (resolved.source === 'official') {
      currency = 'USD'
      inputPerMtokUsd = resolved.inputPerMtokUsd
      outputPerMtokUsd = resolved.outputPerMtokUsd
      cachedPerMtokUsd = resolved.cachedPerMtokUsd
      inputPerMtokCny = resolved.inputPerMtokUsd * rate
      outputPerMtokCny = resolved.outputPerMtokUsd * rate
      cachedPerMtokCny = resolved.cachedPerMtokUsd * rate
    }

    pricingRowMap.set(normKey, {
      providerId,
      modelId,
      modelName,
      isCustomModel,
      pricingSource: resolved.source,
      ...priceOrigin(resolved),
      currency,
      inputPerMtokCny,
      outputPerMtokCny,
      cachedPerMtokCny,
      inputPerMtokUsd,
      outputPerMtokUsd,
      cachedPerMtokUsd,
      perImageUsd,
      hasOverride: custom !== undefined,
      priceNote: resolved.priceNote ?? (resolved.offPeak !== undefined ? DEEPSEEK_PEAK_NOTE : null),
    })
  }

  for (const cfgModel of input.configuredModels) {
    addPricingRow(cfgModel.providerId, cfgModel.modelId, cfgModel.isBuiltin)
  }
  for (const seen of input.distinctUsageModels) {
    addPricingRow(seen.providerId, seen.modelId)
  }
  for (const key of Object.keys(input.customPrices)) {
    const slash = key.indexOf('/')
    if (slash > 0 && slash < key.length - 1) {
      addPricingRow(key.slice(0, slash), key.slice(slash + 1))
    }
  }

  const SOURCE_ORDER: Readonly<Record<PricingSource, number>> = {
    official: 1,
    custom: 2,
    per_image: 3,
    unpriced: 4,
    plan: 5,
  }
  const pricingRows = [...pricingRowMap.values()].sort(
    (a, b) => SOURCE_ORDER[a.pricingSource] - SOURCE_ORDER[b.pricingSource]
      || a.modelName.localeCompare(b.modelName, 'zh-CN'),
  )

  const budget = buildMonthlyBudgetStatus({
    yearMonth: input.window.currentMonthYearMonth,
    budgetCny: input.monthlyBudgetCny,
    monthBuckets: input.currentMonthBuckets,
    resolvePrice: input.resolvePrice,
    usdToCnyRate: rate,
  })

  return {
    period: input.window.period,
    timezone: 'Asia/Shanghai',
    generatedAt: input.generatedAt,
    guardrailConfigVersion: input.guardrailConfigVersion,
    usdToCnyRate: rate,
    hasAnyRecords,
    overview: {
      pricedCalls, unpricedCalls, unpricedTokens,
      pricedCoveragePercent: totalCalls ? Math.round(100 * pricedCalls / totalCalls) : 0,
      totalCostCny,
      previousPeriodCostCny,
      deltaPercent,
      compareLabel: input.window.compareLabel,
      dailyAverageCny,
      maxDayCostCny,
      maxDayLabel,
      totalCalls,
      backgroundCalls,
      cacheSavedCny,
      cacheHitPercent,
      dayCount,
    },
    budget,
    daily,
    byPurpose,
    byModel,
    topSessions,
    unpricedModelCount,
    pricingRows,
  }
}
