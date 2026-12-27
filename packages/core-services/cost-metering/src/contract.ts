
/** 默认美元兑人民币汇率（未在配置里覆盖时生效）。 */
export const DEFAULT_USD_TO_CNY_RATE = 7.2

export type PricingSource = 'official' | 'custom' | 'plan' | 'per_image' | 'unpriced'

export interface PriceOrigin {
  readonly pricingBasis?: 'official_api' | 'builtin_reference' | 'custom_override' | 'plan' | 'per_image' | 'unpriced'
  readonly referenceProvider?: string
  readonly priceVerifiedAt?: string
  readonly priceNote?: string | null
}

interface PriceCoverage {
  readonly pricedCalls?: number
  readonly unpricedCalls?: number
  readonly unpricedTokens?: number
  readonly pricedCoveragePercent?: number
  readonly inFlightTokens?: number
  readonly inFlightMicroUsd?: number
  readonly inFlightUnpricedCount?: number
}

export interface ModelPriceInfo extends PriceOrigin {
  readonly providerId: string
  readonly modelId: string
  readonly source: PricingSource
  /** 计价币种（默认 USD；自填单价按人民币存时为 CNY，算钱不乘汇率）。 */
  readonly currency?: 'USD' | 'CNY'
  /** 未命中缓存读入单价（美元 / 百万 token）。 */
  readonly inputPerMtokUsd: number
  /** 写出单价（美元 / 百万 token）。 */
  readonly outputPerMtokUsd: number
  /** 缓存命中读入单价（美元 / 百万 token）。 */
  readonly cachedPerMtokUsd: number
  /** 缓存写入单价（美元 / 百万 token，若目录声明）。 */
  readonly cacheWritePerMtokUsd?: number
  /** 当 `currency === 'CNY'` 时生效的人民币单价（元 / 百万 token）。 */
  readonly inputPerMtokCny?: number
  readonly outputPerMtokCny?: number
  readonly cachedPerMtokCny?: number
  /** 生图按张计价（美元 / 张）。 */
  readonly perImageUsd?: number
  readonly offPeak?: {
    readonly inputPerMtokCny: number
    readonly outputPerMtokCny: number
    readonly cachedPerMtokCny: number
  }
  readonly peakSchedule?: 'deepseek-cn'
}

export type UsagePurposeKind =
  | 'assistant_chat'
  | 'background_task'
  | 'scheduled_task'
  | 'workbench_chat'
  | 'workbench_task'
  | 'memory_extract'
  | 'memory_consolidate'
  | 'compaction'
  | 'vision_proxy'
  | 'session_title'
  | 'btw'
  | 'watchdog'
  | 'delegate'
  | 'image_gen'
  | 'other'

export type ContextPartKey =
  | 'system_tools'
  | 'memory'
  | 'history'
  | 'files_images'
  | 'compaction_summary'

export interface ContextBreakdownPart {
  readonly key: ContextPartKey
  readonly label: string
  readonly tokens: number
}

export const CONTEXT_PART_LABELS: Readonly<Record<ContextPartKey, string>> = {
  system_tools: '系统设定与工具',
  memory: '记忆',
  history: '聊天记录',
  files_images: '文件与图片',
  compaction_summary: '较早内容的整理摘要',
}

export type ContextTier = 'ok' | 'mid' | 'hi'

export interface ContextThresholdInfo {
  readonly mode: 'assistant' | 'workbench'
  readonly softPercent: number | null
  readonly softTokens: number | null
  readonly softLabel: string | null
  readonly hardPercent: number
  readonly hardTokens: number
  readonly hardLabel: string
  /** 整理后保留的最近原话 token 数。 */
  readonly retainTokens: number
}

export interface ReplyCostDetail extends PriceOrigin {
  /** 会话内轮次序号（与前端 `MessageView.turn` 一一对应）。 */
  readonly turn: number
  readonly providerId: string
  readonly modelId: string
  readonly modelName: string
  readonly pricingSource: PricingSource
  /** 未命中缓存读入 token（与 cachedTokens 互斥）。 */
  readonly inputTokens: number
  /** 缓存命中读入 token。 */
  readonly cachedTokens: number
  /** 总读入 token = inputTokens + cachedTokens。 */
  readonly totalInputTokens: number
  /** 缓存命中占比（0–100 整数；无读入时为 null）。 */
  readonly cacheHitPercent: number | null
  /** 写出 token。 */
  readonly outputTokens: number
  /** 思考 token；`null` 表示服务商未上报（绝不当成 0）。 */
  readonly reasoningTokens: number | null
  /** 本条回复内主模型调用次数（含工具循环续写，不含后台调用）。 */
  readonly callCount: number
  /** 本条回复总 token（读入 + 缓存命中 + 写出）。 */
  readonly totalTokens: number
  /** 本条回复估算美元；未定价 / 包月 / 不可用时为 null。 */
  readonly costUsd: number | null
  /** 本条回复估算人民币；未定价 / 包月 / 不可用时为 null。 */
  readonly costCny: number | null
  /** 缓存命中省下（美元）；未定价 / 包月 / 无缓存时为 null 或 0。 */
  readonly cacheSavedUsd: number | null
  /** 缓存命中省下（人民币）。 */
  readonly cacheSavedCny: number | null
  readonly mark: 'exact' | 'estimated' | 'unavailable'
}

export interface SessionCostBackgroundBreakdown {
  readonly key: string
  readonly label: string
  readonly calls: number
}

export interface SessionCostSummary extends PriceCoverage {
  readonly unpricedCostLimitWarning?: string | null
  /** 当前展示主计费状态（单价 / 包月 / 未定价 / 混合部分可算）。 */
  readonly pricingSource: PricingSource
  /** 本对话累计美元（含后台调用）；无法计价时为 null。 */
  readonly totalCostUsd: number | null
  /** 本对话累计人民币（含后台调用）；无法计价时为 null。 */
  readonly totalCostCny: number | null
  /** 上一条 AI 回复估算人民币；无回复或无法计价时为 null。 */
  readonly lastReplyCostCny: number | null
  readonly lastReplyPricingSource: PricingSource | null
  readonly lastReplyTotalTokens: number | null
  /** 本对话缓存命中累计省下（人民币）。 */
  readonly cacheSavedCny: number | null
  /** 本对话累计 token（含后台调用）。 */
  readonly totalTokens: number
  /** 本对话总调用模型次数（含后台调用）。 */
  readonly totalCalls: number
  /** 本对话后台调用模型次数。 */
  readonly backgroundCalls: number
  readonly backgroundBreakdown: readonly SessionCostBackgroundBreakdown[]
  /** 本对话中属于「未定价」模型的调用次数。 */
  readonly unpricedCalls: number
  /** 本对话中属于「包月套餐」模型的调用次数。 */
  readonly planCalls: number
}

export interface SessionContextMeterSnapshot {
  readonly sessionId: string
  readonly mode: 'assistant' | 'workbench'
  readonly providerId: string | null
  readonly modelId: string | null
  readonly modelName: string
  readonly pricingSource: PricingSource
  /** 下一条发送时会带上的内容量（严格等于 `tokenMeter.measure(session).totalTokens`）。 */
  readonly usedTokens: number
  readonly contextWindow: number | null
  /** 展示用百分比（0–100 整数；无窗口时为 null）。 */
  readonly percent: number | null
  readonly tier: ContextTier
  readonly thresholds: ContextThresholdInfo | null
  /** 五类分项，严格满足 `sum(tokens) === usedTokens`。 */
  readonly breakdown: readonly ContextBreakdownPart[]
  readonly sessionCost: SessionCostSummary
  /** 按 `String(turn)` 索引的各条 AI 回复用量与金额明细。 */
  readonly repliesByTurn: Readonly<Record<string, ReplyCostDetail>>
  readonly repliesPartial?: boolean
  readonly monthlyBudget?: MonthlyBudgetStatus | null
  readonly usdToCnyRate: number
  readonly updatedAt: number
}

export interface SessionMeterResponse {
  readonly available: boolean
  readonly reason?: string
  readonly snapshot: SessionContextMeterSnapshot | null
}


export type CostDashboardPeriod = 'today' | '7d' | 'month' | 'last_month'

export type MonthlyBudgetAlertTier = 'none' | '80' | '100'

export interface MonthlyBudgetStatus {
  /** 北京时间自然月 `YYYY-MM`（例如 `2026-12`）。 */
  readonly yearMonth: string
  /** 用户设置的月预算（人民币）；null 表示未设置。 */
  readonly budgetCny: number | null
  /** 本月已花（人民币，含后台调用；未定价与包月不计入）。 */
  readonly spentCny: number
  /** 已花占预算百分比（整数，可超过 100；未设预算为 null）。 */
  readonly percent: number | null
  /** 提醒档位：80% / 100% / none（只提醒、不拦截）。 */
  readonly alertTier: MonthlyBudgetAlertTier
}

export interface CostDashboardOverview extends PriceCoverage {
  readonly totalCostCny: number
  readonly previousPeriodCostCny: number | null
  /** 相对对比期增减百分比（整数，如 -12 表示少 12%，+18 表示多 18%；对比期为 0 时为 null）。 */
  readonly deltaPercent: number | null
  readonly compareLabel: string
  readonly dailyAverageCny: number
  readonly maxDayCostCny: number
  readonly maxDayLabel: string | null
  readonly totalCalls: number
  readonly backgroundCalls: number
  readonly cacheSavedCny: number
  /** 读入内容缓存命中率（0–100 整数；无读入时为 null）。 */
  readonly cacheHitPercent: number | null
  readonly dayCount: number
}

export interface CostDashboardPurposeItem {
  readonly key: string
  readonly label: string
  readonly isBackground: boolean
  readonly costCny: number
  /** 占总金额百分比（0–100 整数）。 */
  readonly sharePercent: number
  readonly calls: number
  readonly totalTokens: number
  readonly colorToken: string
}

export interface CostDashboardModelItem extends PriceOrigin {
  readonly providerId: string
  readonly modelId: string
  readonly modelName: string
  readonly pricingSource: PricingSource
  /** 已定价模型返回人民币估算；未定价或包月套餐恒为 null。 */
  readonly costCny: number | null
  readonly sharePercent: number | null
  readonly inputTokens: number
  readonly cachedTokens: number
  readonly totalInputTokens: number
  readonly outputTokens: number
  readonly cacheHitPercent: number | null
  readonly calls: number
  readonly perImageUsd: number | null
  readonly colorToken: string
}

export interface CostDashboardDailyPoint {
  /** 北京时间自然日 `YYYY-MM-DD`。 */
  readonly day: string
  /** 简短日期标签（如 `12/9`）。 */
  readonly label: string
  readonly totalCostCny: number
  readonly byPurpose: Readonly<Record<string, number>>
  readonly byModel: Readonly<Record<string, number>>
}

export interface CostDashboardTopSession {
  readonly sessionId: string
  /** 对话标题（隐私红线：绝不返回任何消息正文）。 */
  readonly title: string
  readonly origin: 'assistant' | 'workbench'
  readonly costCny: number
  readonly totalTokens: number
  readonly calls: number
}

export interface CostPricingModelRow extends PriceOrigin {
  readonly providerId: string
  readonly modelId: string
  readonly modelName: string
  readonly isCustomModel: boolean
  readonly pricingSource: PricingSource
  readonly currency: 'USD' | 'CNY' | null
  readonly inputPerMtokCny: number | null
  readonly outputPerMtokCny: number | null
  readonly cachedPerMtokCny: number | null
  readonly inputPerMtokUsd: number | null
  readonly outputPerMtokUsd: number | null
  readonly cachedPerMtokUsd: number | null
  readonly perImageUsd: number | null
  readonly priceNote: string | null
  /** 是否存在用户在 guardrail_configs.prices 中的显式覆写（内置模型可恢复官方单价）。 */
  readonly hasOverride: boolean
}

export interface CostDashboardSnapshot {
  readonly unpricedModelCostPolicy?: 'warn' | 'block'
  readonly globalCostMaxUsd?: number | null
  readonly period: CostDashboardPeriod
  readonly timezone: 'Asia/Shanghai'
  readonly generatedAt: number
  readonly guardrailConfigVersion: number
  readonly usdToCnyRate: number
  readonly hasAnyRecords: boolean
  readonly overview: CostDashboardOverview
  readonly budget: MonthlyBudgetStatus
  readonly daily: readonly CostDashboardDailyPoint[]
  readonly byPurpose: readonly CostDashboardPurposeItem[]
  readonly byModel: readonly CostDashboardModelItem[]
  readonly topSessions: readonly CostDashboardTopSession[]
  readonly unpricedModelCount: number
  readonly pricingRows: readonly CostPricingModelRow[]
}

export interface CostDashboardResponse {
  readonly available: boolean
  readonly reason?: string
  readonly snapshot: CostDashboardSnapshot | null
}

export interface CostModelPriceMutation {
  readonly providerId: string
  readonly modelId: string
  /**
   * - `cny`: 保存自填人民币单价（存 `currency: 'CNY'`，算钱时不乘汇率）；
   * - `plan`: 标成包月套餐（只统计 token，不算钱）；
   * - `reset`: 删除用户覆写（内置模型恢复官方单价，自定义模型回到未定价）。
   */
  readonly mode: 'cny' | 'plan' | 'reset'
  readonly inputPerMtokCny?: number
  readonly outputPerMtokCny?: number
  readonly cachedPerMtokCny?: number
}

export interface CostSettingsPatch {
  readonly unpricedModelCostPolicy?: 'warn' | 'block'
  readonly usdToCnyRate?: number
  /** `null` 表示取消月预算；正数表示设置人民币月预算。 */
  readonly monthlyBudgetCny?: number | null
  readonly modelPrices?: readonly CostModelPriceMutation[]
}

export interface CostSettingsSaveResponse {
  readonly unpricedModelCostPolicy?: 'warn' | 'block'
  readonly version: number
  readonly previousVersion: number | null
  readonly usdToCnyRate: number
  readonly monthlyBudgetCny: number | null
  readonly note: string
}

/** 费用页人民币金额格式化：固定 2 位小数（用于总览卡、图例、排行榜、明细表）。 */
export function formatYuan2(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '¥0.00'
  return `¥${amount.toFixed(2)}`
}

/** 费用页 token 简写（如 `2,840 万`、`96 万`、`1,200`）。 */
export function formatCompactTokenCount(tokens: number): string {
  const safe = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0
  if (safe >= 10_000) {
    const wan = safe / 10_000
    if (wan >= 100) return `${Math.round(wan).toLocaleString('en-US')} 万`
    const fixed = Number.isInteger(wan) ? String(wan) : wan.toFixed(1).replace(/\.0$/u, '')
    return `${fixed} 万`
  }
  return safe.toLocaleString('en-US')
}

/** 单价表单元格格式化（元 / 百万 token，与原型一致：< 0.1 保留 3 位，其余 2 位）。 */
export function formatPricePerMtokCny(cny: number | null): string {
  if (cny === null || !Number.isFinite(cny)) return '—'
  if (cny === 0) return '0.00'
  return cny < 0.1 ? cny.toFixed(3) : cny.toFixed(2)
}

/** 整数千分位格式化（tabular-nums 展示）。 */
export function formatTokenInt(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return Math.max(0, Math.round(value)).toLocaleString('en-US')
}

/**
 * 上下文窗口简写：≥ 100 万写 M、≥ 1000 写 K（至多 1 位小数，去掉末尾 .0）。
 * 例：1,048,576 → 1M；256,000 → 256K；131,072 → 131.1K。
 */
export function formatContextWindowShort(tokens: number): string {
  const safe = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0
  const trim = (value: number): string => {
    const fixed = value.toFixed(1)
    return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed
  }
  if (safe >= 1_000_000) return `${trim(safe / 1_000_000)}M`
  if (safe >= 1_000) return `${trim(safe / 1_000)}K`
  return String(safe)
}

/** 上下文占比（向上取整：有内容至少 1%，空为 0%，封顶 100%；无窗口为 null）。 */
export function contextPercentCeil(usedTokens: number, contextWindow: number | null): number | null {
  if (contextWindow === null || !Number.isFinite(contextWindow) || contextWindow <= 0) return null
  const used = Number.isFinite(usedTokens) && usedTokens > 0 ? usedTokens : 0
  return Math.max(0, Math.min(100, Math.ceil((used / contextWindow) * 100)))
}

/** 紧凑 token 展示（包月套餐 / 未定价场景，与原型一致）。 */
export function formatCompactTokens(tokens: number): string {
  const safe = Number.isFinite(tokens) && tokens > 0 ? Math.round(tokens) : 0
  if (safe >= 10_000) {
    return `${(safe / 10_000).toFixed(1)} 万 token`
  }
  return `${formatTokenInt(safe)} token`
}

/** 人民币金额格式化：0 → ¥0，< 0.1 → 4 位小数（如 ¥0.0031），其余 2 位小数（如 ¥0.42）。 */
export function formatCny(amount: number, digits?: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '¥0'
  const resolvedDigits = digits ?? (amount < 0.1 ? 4 : 2)
  return `¥${amount.toFixed(resolvedDigits)}`
}

/** 单条回复操作栏小灰字标签（与原型对齐）。 */
export function formatReplyCostBadge(reply: ReplyCostDetail): string {
  if (reply.pricingSource === 'plan') return formatCompactTokens(reply.totalTokens)
  if (reply.pricingSource === 'unpriced') return '未定价'
  if (reply.costCny !== null) return formatCny(reply.costCny)
  if (reply.mark === 'unavailable') return '暂时算不出'
  return '未定价'
}

/** 按当前档位和真实压缩水位生成上下文面板人话提示。 */
export function contextHintForSnapshot(snapshot: Pick<SessionContextMeterSnapshot, 'tier' | 'thresholds' | 'mode'>): string {
  const thresholds = snapshot.thresholds
  if (thresholds === null) {
    return '空间充足，不需要整理。'
  }
  const retainLabel = thresholds.retainTokens >= 10_000
    ? `约 ${Math.round(thresholds.retainTokens / 10_000)} 万`
    : `约 ${formatTokenInt(thresholds.retainTokens)}`
  if (snapshot.mode === 'assistant') {
    if (snapshot.tier === 'hi') {
      return `快满了。下一条发出前，会先把较早的内容整理成摘要，最近${retainLabel} token 原样保留。`
    }
    if (snapshot.tier === 'mid') {
      const softText = thresholds.softPercent !== null ? `${thresholds.softPercent}%` : '软水位'
      return `超过 ${softText}。你闲置 10 分钟或切到别的对话时，会在后台悄悄整理较早的内容，不打断你。`
    }
    return '空间充足，不需要整理。'
  }
  if (snapshot.tier === 'hi') {
    return `已达工作台自动整理水位（${thresholds.hardPercent}%）。下一条发出前会先整理较早内容，保留最近${retainLabel} token。`
  }
  if (snapshot.tier === 'mid') {
    return `空间正在变紧，接近 ${thresholds.hardPercent}% 时会在发出前自动整理较早内容。`
  }
  return '空间充足，不需要整理。'
}

/** 构造空态快照（新对话尚未发消息时使用，保证显示 0% 与 ¥0）。 */
export function createEmptySessionMeterSnapshot(input: {
  sessionId: string
  mode: 'assistant' | 'workbench'
  providerId: string | null
  modelId: string | null
  modelName: string
  pricingSource: PricingSource
  contextWindow: number | null
  thresholds: ContextThresholdInfo | null
  usdToCnyRate?: number
  updatedAt?: number
}): SessionContextMeterSnapshot {
  return {
    sessionId: input.sessionId,
    mode: input.mode,
    providerId: input.providerId,
    modelId: input.modelId,
    modelName: input.modelName,
    pricingSource: input.pricingSource,
    usedTokens: 0,
    contextWindow: input.contextWindow,
    percent: input.contextWindow !== null && input.contextWindow > 0 ? 0 : null,
    tier: 'ok',
    thresholds: input.thresholds,
    breakdown: [
      { key: 'system_tools', label: CONTEXT_PART_LABELS.system_tools, tokens: 0 },
      { key: 'memory', label: CONTEXT_PART_LABELS.memory, tokens: 0 },
      { key: 'history', label: CONTEXT_PART_LABELS.history, tokens: 0 },
      { key: 'files_images', label: CONTEXT_PART_LABELS.files_images, tokens: 0 },
      { key: 'compaction_summary', label: CONTEXT_PART_LABELS.compaction_summary, tokens: 0 },
    ],
    sessionCost: {
      pricingSource: input.pricingSource,
      totalCostUsd: input.pricingSource === 'official' || input.pricingSource === 'custom' || input.pricingSource === 'per_image' ? 0 : null,
      totalCostCny: input.pricingSource === 'official' || input.pricingSource === 'custom' || input.pricingSource === 'per_image' ? 0 : null,
      lastReplyCostCny: null,
      lastReplyPricingSource: null,
      lastReplyTotalTokens: null,
      cacheSavedCny: null,
      totalTokens: 0,
      totalCalls: 0,
      backgroundCalls: 0,
      backgroundBreakdown: [],
      unpricedCalls: 0,
      planCalls: 0,
    },
    repliesByTurn: {},
    usdToCnyRate: input.usdToCnyRate ?? DEFAULT_USD_TO_CNY_RATE,
    updatedAt: input.updatedAt ?? Date.now(),
  }
}
