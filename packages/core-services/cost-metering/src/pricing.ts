import { priceAt } from './official-cny.ts'
import {
  DEFAULT_USD_TO_CNY_RATE,
  type ModelPriceInfo,
  type PricingSource,
  type ReplyCostDetail,
  type SessionCostBackgroundBreakdown,
  type SessionCostSummary,
  type UsagePurposeKind,
} from './contract.ts'

/**
 * 账本单行读侧形状（与 `usage_ledger` 对齐；不直接依赖 persistence 避免循环依赖）。
 */
export interface UsageLedgerRowLike {
  readonly id?: number
  readonly taskId: string | null
  readonly sessionId: string | null
  readonly runId?: string | null
  readonly turnId: string | null
  readonly toolCallId?: string | null
  readonly watchdogCallId?: string | null
  readonly memoryCheckId?: string | null
  readonly providerId: string
  readonly modelId: string
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
  readonly extras: unknown | null
  readonly mark: string
  readonly createdAt: number
}

export interface UsagePurposeClassification {
  readonly purpose: UsagePurposeKind
  readonly label: string
  readonly isBackground: boolean
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readNonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

function readPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/**
 * 读取一行账本的用途分类（优先认 `extras.purpose` / 专用关联列，不改表结构）。
 */
export function classifyUsagePurpose(row: UsageLedgerRowLike): UsagePurposeClassification {
  const extras = asRecord(row.extras)
  const rawPurpose = typeof extras?.purpose === 'string' ? extras.purpose.trim().toLowerCase() : ''

  if (rawPurpose === 'compaction') {
    return { purpose: 'compaction', label: '自动整理', isBackground: true }
  }
  if (rawPurpose === 'vision_proxy' || rawPurpose === 'vision-proxy') {
    return { purpose: 'vision_proxy', label: 'Flash 代看图', isBackground: true }
  }
  if (rawPurpose === 'session_title' || rawPurpose === 'session-title') {
    return { purpose: 'session_title', label: '会话标题', isBackground: true }
  }
  if (rawPurpose === 'memory_extract' || rawPurpose === 'memory_consolidate') {
    return { purpose: rawPurpose, label: '记忆整理', isBackground: true }
  }
  if (rawPurpose === 'image_gen') {
    return { purpose: 'image_gen', label: '生图', isBackground: false }
  }
  if (rawPurpose === 'assistant_chat') {
    return { purpose: 'assistant_chat', label: '晓灵聊天', isBackground: false }
  }
  if (rawPurpose === 'background_task') {
    return { purpose: 'background_task', label: '后台任务', isBackground: false }
  }
  if (rawPurpose === 'scheduled_task') {
    return { purpose: 'scheduled_task', label: '定时任务', isBackground: false }
  }
  if (rawPurpose === 'workbench_task') {
    return { purpose: 'workbench_task', label: '工作台任务', isBackground: false }
  }
  if (rawPurpose === 'workbench_chat') {
    return { purpose: 'workbench_chat', label: '工作台聊天', isBackground: false }
  }

  // 回退识别既有专用归因列与约定字段
  if (row.watchdogCallId !== undefined && row.watchdogCallId !== null && row.watchdogCallId.length > 0) {
    return { purpose: 'watchdog', label: '看护', isBackground: true }
  }
  if (row.memoryCheckId !== undefined && row.memoryCheckId !== null && row.memoryCheckId.length > 0) {
    return { purpose: 'memory_extract', label: '记忆整理', isBackground: true }
  }
  if (typeof extras?.source === 'string' && extras.source.toUpperCase() === 'BTW') {
    return { purpose: 'btw', label: '旁问', isBackground: true }
  }
  if (row.providerId === 'delegate') {
    return { purpose: 'delegate', label: '委派', isBackground: false }
  }
  if (
    extras?.kind === 'image'
    || readPositiveNumber(extras?.per_image_usd) !== null
    || readPositiveNumber(extras?.cost_estimated) !== null
    || (readPositiveNumber(extras?.cost_usd) !== null && readNonNegativeInt(extras?.image_count) !== null)
  ) {
    return { purpose: 'image_gen', label: '生图', isBackground: false }
  }
  if (extras?.background === true) {
    return { purpose: 'other', label: '后台调用', isBackground: true }
  }
  if (row.taskId !== null) {
    return { purpose: 'workbench_task', label: '工作台任务', isBackground: false }
  }
  return { purpose: 'assistant_chat', label: '对话', isBackground: false }
}

/**
 * 判断该行是否由服务商显式上报了思考 token：
 * - `reasoningTokens > 0` 必然已上报；
 * - 或 `extras` 里留有上游推理字段（含 `reasoning_reported: true`、`reasoning_upstream`、`reasoningTokens`、`reasoning`）。
 * 否则视为「服务商未上报」（绝不当成 0）。
 */
export function isReasoningReported(row: UsageLedgerRowLike): boolean {
  if (row.reasoningTokens > 0) return true
  const extras = asRecord(row.extras)
  if (extras === null) return false
  if (extras.reasoning_reported === true) return true
  if (extras.reasoning_upstream !== undefined && extras.reasoning_upstream !== null) return true
  if (readNonNegativeInt(extras.reasoningTokens) !== null) return true
  if (readNonNegativeInt(extras.reasoning) !== null) return true
  return false
}

/**
 * 读取一行账本的会话内轮次号（用于与 UI 中每条 AI 回复的 `turn` 精确关联）。
 */
export function readSessionTurnFromRow(row: UsageLedgerRowLike): number | null {
  const extras = asRecord(row.extras)
  if (extras !== null) {
    const turn = readNonNegativeInt(extras.session_turn)
    if (turn !== null) return turn
  }
  return null
}

/**
 * 生图按张计价提取（优先读账本 extras 里的 `cost_usd` 或 `image_count * per_image_usd`）。
 */
function readPerImageCostMicroUsd(row: UsageLedgerRowLike): number | null {
  const extras = asRecord(row.extras)
  if (extras === null) return null
  const directUsd = readPositiveNumber(extras.cost_usd)
    ?? readPositiveNumber(extras.estimated_cost_usd)
    ?? (extras.kind === 'image' || readNonNegativeInt(extras.count) !== null
      ? readPositiveNumber(extras.cost_estimated)
      : null)
  if (directUsd !== null) return directUsd * 1_000_000
  const perImageUsd = readPositiveNumber(extras.per_image_usd) ?? readPositiveNumber(extras.unit_price_usd)
  if (perImageUsd !== null) {
    const count = readNonNegativeInt(extras.image_count) ?? readNonNegativeInt(extras.count) ?? readNonNegativeInt(extras.images) ?? 1
    return perImageUsd * Math.max(1, count) * 1_000_000
  }
  return null
}

export function computeRowCostMicroUsd(
  row: Pick<UsageLedgerRowLike, 'inputTokens' | 'outputTokens' | 'cachedTokens' | 'extras'>,
  price: ModelPriceInfo,
  usdToCnyRate: number = DEFAULT_USD_TO_CNY_RATE,
): {
  costMicroUsd: number | null
  cacheSavedMicroUsd: number | null
  costMicroCny: number | null
  cacheSavedMicroCny: number | null
  pricingSource: PricingSource
} {
  const safeRate = typeof usdToCnyRate === 'number' && Number.isFinite(usdToCnyRate) && usdToCnyRate > 0
    ? usdToCnyRate
    : DEFAULT_USD_TO_CNY_RATE
  const perImg = readPerImageCostMicroUsd(row as UsageLedgerRowLike)
  if (perImg !== null) {
    return {
      costMicroUsd: perImg,
      cacheSavedMicroUsd: 0,
      costMicroCny: perImg * safeRate,
      cacheSavedMicroCny: 0,
      pricingSource: 'per_image',
    }
  }
  if (price.source === 'plan' || price.source === 'unpriced') {
    return {
      costMicroUsd: null,
      cacheSavedMicroUsd: null,
      costMicroCny: null,
      cacheSavedMicroCny: null,
      pricingSource: price.source,
    }
  }
  // 22b 开工补充 #1：自填人民币单价（currency='CNY'）直接按元/百万 token 算钱，绝不乘汇率。
  if (price.currency === 'CNY') {
    const inCny = price.inputPerMtokCny ?? price.inputPerMtokUsd
    const outCny = price.outputPerMtokCny ?? price.outputPerMtokUsd
    const cachedCny = price.cachedPerMtokCny ?? price.cachedPerMtokUsd
    const costMicroCny =
      Math.max(0, row.inputTokens) * inCny
      + Math.max(0, row.cachedTokens) * cachedCny
      + Math.max(0, row.outputTokens) * outCny
    const cacheSavedMicroCny = Math.max(0, row.cachedTokens) * Math.max(0, inCny - cachedCny)
    return {
      costMicroUsd: costMicroCny / safeRate,
      cacheSavedMicroUsd: cacheSavedMicroCny / safeRate,
      costMicroCny,
      cacheSavedMicroCny,
      pricingSource: price.source,
    }
  }
  const inputMicro = Math.max(0, row.inputTokens) * price.inputPerMtokUsd
  const cachedMicro = Math.max(0, row.cachedTokens) * price.cachedPerMtokUsd
  const outputMicro = Math.max(0, row.outputTokens) * price.outputPerMtokUsd
  const savedPerMtok = Math.max(0, price.inputPerMtokUsd - price.cachedPerMtokUsd)
  const cacheSavedMicro = Math.max(0, row.cachedTokens) * savedPerMtok
  const costMicroUsd = inputMicro + cachedMicro + outputMicro
  return {
    costMicroUsd,
    cacheSavedMicroUsd: cacheSavedMicro,
    costMicroCny: costMicroUsd * safeRate,
    cacheSavedMicroCny: cacheSavedMicro * safeRate,
    pricingSource: price.source,
  }
}

function roundUsdFromMicro(microUsd: number): number {
  return Math.round(microUsd) / 1_000_000
}

function roundCnyFromMicro(microCny: number): number {
  return Math.round(microCny) / 1_000_000
}

function normalizeMark(mark: string): 'exact' | 'estimated' | 'unavailable' {
  const lower = mark.trim().toLowerCase()
  if (lower === 'exact' || lower === 'estimated') return lower
  return 'unavailable'
}

export interface AggregateSessionUsageOptions {
  readonly rows: readonly UsageLedgerRowLike[]
  readonly resolvePrice: (providerId: string, modelId: string) => ModelPriceInfo
  readonly resolveModelName?: (providerId: string, modelId: string) => string
  readonly activeModelPricingSource: PricingSource
  readonly usdToCnyRate?: number
  /** `all`（默认，供 bus/sessionMeter）返回全部回复；`latest`（供 COST_UPDATE 增量推送）仅返回最后一条回复。 */
  readonly repliesMode?: 'all' | 'latest'
}

export interface AggregatedSessionUsage {
  readonly sessionCost: SessionCostSummary
  readonly repliesByTurn: Record<string, ReplyCostDetail>
  readonly repliesPartial: boolean
}

interface TurnAccumulator {
  turn: number
  providerId: string
  modelId: string
  modelName: string
  inputTokens: number
  cachedTokens: number
  outputTokens: number
  reasoningTokens: number
  reasoningReported: boolean
  callCount: number
  pricedCalls: number
  unavailablePricedCalls: number
  planCalls: number
  unpricedCalls: number
  costMicroUsd: number
  cacheSavedMicroUsd: number
  costMicroCny: number
  cacheSavedMicroCny: number
  hasUnavailable: boolean
  hasEstimated: boolean
  primaryPricingSource: PricingSource
}

/**
 * 汇总单个会话的累计费用（含后台调用、后台单独计次）及各条 AI 回复的金额明细（不含后台调用，含工具循环续写）。
 */
export function aggregateSessionUsage(options: AggregateSessionUsageOptions): AggregatedSessionUsage {
  const rate = typeof options.usdToCnyRate === 'number' && Number.isFinite(options.usdToCnyRate) && options.usdToCnyRate > 0
    ? options.usdToCnyRate
    : DEFAULT_USD_TO_CNY_RATE
  const nameOf = options.resolveModelName ?? ((_p: string, m: string) => m)

  let totalCostMicroUsd = 0
  let totalCostMicroCny = 0
  let totalCacheSavedMicroCny = 0
  let totalTokens = 0
  let totalCalls = 0
  let pricedCalls = 0
  let unavailablePricedCalls = 0
  let unpricedCalls = 0
  let planCalls = 0
  let lastPricedSource: PricingSource | null = null
  let backgroundCalls = 0
  const backgroundCounts = new Map<string, { key: string; label: string; calls: number }>()
  const turnMap = new Map<number, TurnAccumulator>()

  for (const row of options.rows) {
    const classification = classifyUsagePurpose(row)
    const price = priceAt(options.resolvePrice(row.providerId, row.modelId), row.createdAt)
    const billed = computeRowCostMicroUsd(row, price, rate)
    const rowTokens = Math.max(0, row.inputTokens) + Math.max(0, row.cachedTokens) + Math.max(0, row.outputTokens)
    const mark = normalizeMark(row.mark)

    totalCalls += 1
    totalTokens += rowTokens

    if (billed.pricingSource === 'plan') {
      planCalls += 1
    } else if (billed.pricingSource === 'unpriced') {
      unpricedCalls += 1
    } else {
      lastPricedSource = billed.pricingSource
      if (billed.costMicroUsd !== null && billed.costMicroCny !== null && mark !== 'unavailable') {
        pricedCalls += 1
        totalCostMicroUsd += billed.costMicroUsd
        totalCostMicroCny += billed.costMicroCny
        totalCacheSavedMicroCny += billed.cacheSavedMicroCny ?? 0
      } else {
        // 模型本身有官方/自填/按张单价，只是服务商本次未返回用量（mark=unavailable），不能错归为「未定价」。
        unavailablePricedCalls += 1
      }
    }

    if (classification.isBackground) {
      backgroundCalls += 1
      const bgKey = classification.purpose
      const prev = backgroundCounts.get(bgKey)
      if (prev === undefined) {
        backgroundCounts.set(bgKey, { key: bgKey, label: classification.label, calls: 1 })
      } else {
        prev.calls += 1
      }
      continue
    }

    // 主回复归因（仅非后台调用，同一 turn 内多次工具循环续写自动累加）
    const sessionTurn = readSessionTurnFromRow(row)
    if (sessionTurn === null) continue
    let acc = turnMap.get(sessionTurn)
    if (acc === undefined) {
      acc = {
        turn: sessionTurn,
        providerId: row.providerId,
        modelId: row.modelId,
        modelName: nameOf(row.providerId, row.modelId),
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        reasoningReported: false,
        callCount: 0,
        pricedCalls: 0,
        unavailablePricedCalls: 0,
        planCalls: 0,
        unpricedCalls: 0,
        costMicroUsd: 0,
        cacheSavedMicroUsd: 0,
        costMicroCny: 0,
        cacheSavedMicroCny: 0,
        hasUnavailable: false,
        hasEstimated: false,
        primaryPricingSource: billed.pricingSource,
      }
      turnMap.set(sessionTurn, acc)
    }
    acc.providerId = row.providerId
    acc.modelId = row.modelId
    acc.modelName = nameOf(row.providerId, row.modelId)
    acc.inputTokens += Math.max(0, row.inputTokens)
    acc.cachedTokens += Math.max(0, row.cachedTokens)
    acc.outputTokens += Math.max(0, row.outputTokens)
    if (isReasoningReported(row)) {
      acc.reasoningReported = true
      acc.reasoningTokens += Math.max(0, row.reasoningTokens)
    }
    acc.callCount += 1
    if (mark === 'unavailable') acc.hasUnavailable = true
    else if (mark === 'estimated') acc.hasEstimated = true

    if (billed.pricingSource === 'plan') {
      acc.planCalls += 1
    } else if (billed.pricingSource === 'unpriced') {
      acc.unpricedCalls += 1
    } else {
      acc.primaryPricingSource = billed.pricingSource
      if (billed.costMicroUsd !== null && billed.costMicroCny !== null && mark !== 'unavailable') {
        acc.pricedCalls += 1
        acc.costMicroUsd += billed.costMicroUsd
        acc.cacheSavedMicroUsd += billed.cacheSavedMicroUsd ?? 0
        acc.costMicroCny += billed.costMicroCny
        acc.cacheSavedMicroCny += billed.cacheSavedMicroCny ?? 0
      } else {
        acc.unavailablePricedCalls += 1
      }
    }
  }

  const allRepliesByTurn: Record<string, ReplyCostDetail> = {}
  const sortedTurns = [...turnMap.keys()].sort((a, b) => a - b)
  let lastReply: ReplyCostDetail | null = null

  for (const turn of sortedTurns) {
    const acc = turnMap.get(turn)!
    const totalInput = acc.inputTokens + acc.cachedTokens
    const cacheHitPercent = totalInput > 0 ? Math.round((acc.cachedTokens / totalInput) * 100) : null
    const pricingSource: PricingSource = acc.pricedCalls > 0
      ? acc.primaryPricingSource
      : acc.unavailablePricedCalls > 0
        ? acc.primaryPricingSource
        : acc.planCalls > 0
          ? 'plan'
          : 'unpriced'
    const canPrice = acc.pricedCalls > 0
    const detail: ReplyCostDetail = {
      turn,
      providerId: acc.providerId,
      modelId: acc.modelId,
      modelName: acc.modelName,
      pricingSource,
      inputTokens: acc.inputTokens,
      cachedTokens: acc.cachedTokens,
      totalInputTokens: totalInput,
      cacheHitPercent,
      outputTokens: acc.outputTokens,
      reasoningTokens: acc.reasoningReported ? acc.reasoningTokens : null,
      callCount: acc.callCount,
      totalTokens: totalInput + acc.outputTokens,
      costUsd: canPrice ? roundUsdFromMicro(acc.costMicroUsd) : null,
      costCny: canPrice ? roundCnyFromMicro(acc.costMicroCny) : null,
      cacheSavedUsd: canPrice ? roundUsdFromMicro(acc.cacheSavedMicroUsd) : null,
      cacheSavedCny: canPrice ? roundCnyFromMicro(acc.cacheSavedMicroCny) : null,
      mark: acc.hasUnavailable && acc.pricedCalls === 0
        ? 'unavailable'
        : acc.hasUnavailable || acc.hasEstimated
          ? 'estimated'
          : 'exact',
    }
    allRepliesByTurn[String(turn)] = detail
    lastReply = detail
  }

  const latestOnly = options.repliesMode === 'latest'
  const repliesPartial = latestOnly && sortedTurns.length > 1
  const repliesByTurn: Record<string, ReplyCostDetail> = latestOnly
    ? (lastReply === null ? {} : { [String(lastReply.turn)]: lastReply })
    : allRepliesByTurn

  // 会话级主计费状态：区分「真未定价」与「模型已定价但本次上游未返回用量（暂时算不出）」。
  const sessionPricingSource: PricingSource = totalCalls === 0
    ? options.activeModelPricingSource
    : pricedCalls > 0
      ? (options.activeModelPricingSource === 'plan' || options.activeModelPricingSource === 'unpriced'
          ? options.activeModelPricingSource
          : (lastPricedSource ?? options.activeModelPricingSource))
      : unavailablePricedCalls > 0 && unpricedCalls === 0
        ? (lastPricedSource ?? options.activeModelPricingSource)
        : planCalls > 0 && unpricedCalls === 0
          ? 'plan'
          : 'unpriced'

  const hasPricedSessionCost = totalCalls === 0
    ? (options.activeModelPricingSource === 'official' || options.activeModelPricingSource === 'custom' || options.activeModelPricingSource === 'per_image')
    : pricedCalls > 0

  const backgroundBreakdown: SessionCostBackgroundBreakdown[] = [...backgroundCounts.values()].sort(
    (a, b) => b.calls - a.calls || a.label.localeCompare(b.label, 'zh-CN'),
  )

  return {
    sessionCost: {
      pricingSource: sessionPricingSource,
      totalCostUsd: hasPricedSessionCost ? roundUsdFromMicro(totalCostMicroUsd) : null,
      totalCostCny: hasPricedSessionCost ? roundCnyFromMicro(totalCostMicroCny) : null,
      lastReplyCostCny: lastReply?.costCny ?? null,
      lastReplyPricingSource: lastReply?.pricingSource ?? null,
      lastReplyTotalTokens: lastReply?.totalTokens ?? null,
      cacheSavedCny: hasPricedSessionCost && totalCacheSavedMicroCny > 0
        ? roundCnyFromMicro(totalCacheSavedMicroCny)
        : (hasPricedSessionCost ? 0 : null),
      totalTokens,
      totalCalls,
      backgroundCalls,
      backgroundBreakdown,
      unpricedCalls,
      planCalls,
    },
    repliesByTurn,
    repliesPartial,
  }
}
