import type { GuardrailConfig, PriceTable } from '@personal/guardrails'
import { resolveBeijingPeriodWindow } from './beijing-time.ts'
import {
  DEFAULT_USD_TO_CNY_RATE,
  contextPercentCeil,
  type CostDashboardPeriod,
  type CostDashboardSnapshot,
  type ModelPriceInfo,
  type MonthlyBudgetStatus,
  type SessionContextMeterSnapshot,
} from './contract.ts'
import {
  buildContextBreakdown,
  resolveContextTier,
  resolveEffectiveThresholds,
  type AssistantWatermarksLike,
  type SessionForContextMeter,
  type TokenMeterMeasurementLike,
  type WorkbenchCompactionPolicyLike,
} from './context-meter.ts'
import {
  buildCostDashboardSnapshot,
  buildMonthlyBudgetStatus,
  type ConfiguredModelLike,
  type DistinctUsageModelLike,
  type SessionMetaLike,
  type UsageGroupedDayPurposeModelLike,
  type UsageGroupedSessionModelLike,
} from './dashboard.ts'
import {
  buildEffectivePriceTable,
  loadPiAiPriceCatalog,
  resolveModelPricing,
  type ExtendedPriceTable,
  type OfficialPriceCatalog,
} from './pi-ai-catalog.ts'
import { aggregateSessionUsage, type UsageLedgerRowLike } from './pricing.ts'

export interface CostMeteringServiceDeps {
  /** 从 `usage_ledger` 按 `session_id` 索引查询该会话的全部用量行。 */
  readonly listSessionUsage: (sessionId: string) => readonly UsageLedgerRowLike[]
  /** 读取最新护栏配置（含 `prices` 与可选 `cost_display`）。 */
  readonly getGuardrailConfig: () => GuardrailConfig & {
    readonly cost_display?: {
      readonly usd_to_cny_rate?: number
      readonly monthly_budget_cny?: number | null
    }
  }
  /** 读取最新护栏配置版本号（供费用页展示与乐观锁保存）。 */
  readonly getGuardrailConfigVersion?: () => number
  readonly aggregateUsageByDayPurposeModel?: (range: { startMs: number; endMs: number }) => readonly UsageGroupedDayPurposeModelLike[]
  readonly aggregateUsageBySessionModel?: (range: { startMs: number; endMs: number }) => readonly UsageGroupedSessionModelLike[]
  readonly listDistinctUsageModels?: () => readonly DistinctUsageModelLike[]
  readonly listConfiguredModels?: () => readonly ConfiguredModelLike[]
  readonly resolveSessionMeta?: (sessionId: string) => SessionMetaLike | undefined
  /** 复用主链同一个 `dsh-token-meter` 的 `measure(session)`。 */
  readonly measureSession?: (session: SessionForContextMeter) => TokenMeterMeasurementLike | null
  /** 复用 `ctx.llm.resolveModelInfo` 解析模型上下文窗口与默认输出预留。 */
  readonly resolveModelInfo?: (
    providerId: string,
    modelId: string,
  ) => Promise<{
    readonly context?: { readonly contextWindow: number }
    readonly defaultMaxTokens?: number
  } | undefined>
  /** 读取模型展示名（可选）。 */
  readonly resolveModelName?: (providerId: string, modelId: string) => string | undefined
  /** 复用晓灵真实生效的双水位压缩配置（含真实 `headroomTokens`）。 */
  readonly getAssistantWatermarks?: (input: {
    readonly contextWindow: number
    readonly reservedCompletionTokens?: number
    readonly headroomTokens?: number
    readonly providerId?: string | null
    readonly modelId?: string | null
  }) => AssistantWatermarksLike
  readonly getWorkbenchCompactionPolicy?: (
    providerId: string,
    modelId: string,
  ) => Partial<WorkbenchCompactionPolicyLike> | undefined
  /** 官方单价目录（缺省动态读取 pi-ai 安装目录；测试可注入固定目录）。 */
  readonly officialCatalog?: OfficialPriceCatalog
  readonly now?: () => number
}

export interface SessionMeterInput {
  readonly sessionId: string
  readonly mode: 'assistant' | 'workbench'
  readonly session?: SessionForContextMeter | null
  readonly providerId: string | null
  readonly modelId: string | null
  readonly modelName?: string | null
  readonly contextWindowOverride?: number | null
  readonly reservedCompletionTokens?: number | null
  /** `all`（默认，供 bus/sessionMeter）返回全量回复；`latest`（供 COST_UPDATE 增量推送）仅带最后一条回复。 */
  readonly repliesMode?: 'all' | 'latest'
}

export class CostMeteringService {
  private readonly deps: CostMeteringServiceDeps
  private readonly officialCatalog: OfficialPriceCatalog
  private readonly now: () => number
  private readonly modelInfoCache = new Map<string, { readonly contextWindow: number | null; readonly defaultMaxTokens?: number }>()

  constructor(deps: CostMeteringServiceDeps) {
    this.deps = deps
    this.officialCatalog = deps.officialCatalog ?? loadPiAiPriceCatalog()
    this.now = deps.now ?? (() => Date.now())
  }

  getOfficialCatalog(): OfficialPriceCatalog {
    return this.officialCatalog
  }

  getUsdToCnyRate(): number {
    const cfg = this.deps.getGuardrailConfig()
    const rate = cfg.cost_display?.usd_to_cny_rate
    return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_USD_TO_CNY_RATE
  }

  getMonthlyBudgetCny(): number | null {
    const cfg = this.deps.getGuardrailConfig()
    const budget = cfg.cost_display?.monthly_budget_cny
    return typeof budget === 'number' && Number.isFinite(budget) && budget > 0 ? budget : null
  }

  resolveModelPricing(providerId: string, modelId: string): ModelPriceInfo {
    const cfg = this.deps.getGuardrailConfig()
    return resolveModelPricing(providerId, modelId, cfg.prices as ExtendedPriceTable, this.officialCatalog)
  }

  /** 仅在本次同步汇总中复用基础单价，分时价仍按每条用量的时间戳计算。 */
  private snapshotPriceLookup() {
    const prices = new Map<string, ModelPriceInfo>()
    return (provider: string, model: string) => {
      const key = JSON.stringify([provider, model])
      const cached = prices.get(key)
      if (cached) return cached
      const price = this.resolveModelPricing(provider, model)
      prices.set(key, price)
      return price
    }
  }

  buildEffectivePriceTable(customPrices?: ExtendedPriceTable): PriceTable {
    const prices = customPrices ?? (this.deps.getGuardrailConfig().prices as ExtendedPriceTable)
    return buildEffectivePriceTable(prices, this.officialCatalog, this.getUsdToCnyRate())
  }

  getMonthlyBudgetStatus(
    nowMs?: number,
    resolvePriceOverride?: (providerId: string, modelId: string) => ModelPriceInfo,
  ): MonthlyBudgetStatus | null {
    if (this.deps.aggregateUsageByDayPurposeModel === undefined) return null
    const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : this.now()
    const budgetCny = this.getMonthlyBudgetCny()
    const window = resolveBeijingPeriodWindow('month', now)
    const monthBuckets = this.deps.aggregateUsageByDayPurposeModel({
      startMs: window.currentMonthStartMs,
      endMs: window.currentMonthEndMs,
    })
    return buildMonthlyBudgetStatus({
      yearMonth: window.currentMonthYearMonth,
      budgetCny,
      monthBuckets,
      resolvePrice: resolvePriceOverride ?? this.snapshotPriceLookup(),
      usdToCnyRate: this.getUsdToCnyRate(),
    })
  }

  getCostDashboard(input: { period?: CostDashboardPeriod; nowMs?: number } = {}): CostDashboardSnapshot {
    const period: CostDashboardPeriod = input.period ?? 'month'
    const now = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : this.now()
    const window = resolveBeijingPeriodWindow(period, now)
    const aggregateRange = this.deps.aggregateUsageByDayPurposeModel
    const aggregateSession = this.deps.aggregateUsageBySessionModel

    const periodBuckets = aggregateRange !== undefined
      ? aggregateRange({ startMs: window.startMs, endMs: window.endMs })
      : []
    const compareBuckets = aggregateRange !== undefined
      ? aggregateRange({ startMs: window.compareStartMs, endMs: window.compareEndMs })
      : []
    const currentMonthBuckets = period === 'month'
      ? periodBuckets
      : (aggregateRange !== undefined
          ? aggregateRange({ startMs: window.currentMonthStartMs, endMs: window.currentMonthEndMs })
          : [])
    const sessionBuckets = aggregateSession !== undefined
      ? aggregateSession({ startMs: window.startMs, endMs: window.endMs })
      : []
    const distinctUsageModels = this.deps.listDistinctUsageModels?.() ?? []
    const configuredModels = this.deps.listConfiguredModels?.() ?? []
    const cfg = this.deps.getGuardrailConfig()

    return buildCostDashboardSnapshot({
      window,
      periodBuckets,
      compareBuckets,
      currentMonthBuckets,
      sessionBuckets,
      distinctUsageModels,
      configuredModels,
      customPrices: cfg.prices as ExtendedPriceTable,
      officialCatalog: this.officialCatalog,
      resolvePrice: this.snapshotPriceLookup(),
      resolveModelName: (p, m) =>
        this.deps.resolveModelName?.(p, m)
        ?? this.officialCatalog.get(`${p.toLowerCase()}/${m}`)?.name
        ?? m,
      resolveSessionMeta: (sid) => this.deps.resolveSessionMeta?.(sid),
      guardrailConfigVersion: this.deps.getGuardrailConfigVersion?.() ?? 0,
      usdToCnyRate: this.getUsdToCnyRate(),
      monthlyBudgetCny: this.getMonthlyBudgetCny(),
      generatedAt: now,
    })
  }

  /**
   * 同步生成某会话的完整上下文 + 费用快照（供 `COST_UPDATE` 同步推送使用，零异步竞态）。
   * 上下文窗口按 `contextWindowOverride` → `pi-ai 官方目录` 解析。
   */
  getSessionMeterSnapshotSync(input: SessionMeterInput): SessionContextMeterSnapshot {
    const providerId = input.providerId !== null && input.providerId.trim().length > 0 ? input.providerId.trim() : null
    const modelId = input.modelId !== null && input.modelId.trim().length > 0 ? input.modelId.trim() : null
    const cacheKey = providerId !== null && modelId !== null ? `${providerId.toLowerCase()}/${modelId}` : null
    const cached = cacheKey !== null ? this.modelInfoCache.get(cacheKey) : undefined
    const officialEntry = cacheKey !== null ? this.officialCatalog.get(cacheKey) : undefined
    const contextWindow =
      typeof input.contextWindowOverride === 'number' && input.contextWindowOverride > 0
        ? Math.trunc(input.contextWindowOverride)
        : (cached?.contextWindow ?? officialEntry?.contextWindow ?? null)
    const reservedCompletionTokens =
      typeof input.reservedCompletionTokens === 'number' && input.reservedCompletionTokens >= 0
        ? Math.trunc(input.reservedCompletionTokens)
        : cached?.defaultMaxTokens
    return this.assembleSnapshot(input, providerId, modelId, officialEntry, contextWindow, reservedCompletionTokens)
  }

  /**
   * 生成某会话的完整上下文 + 费用快照（含各条回复明细；优先经 `resolveModelInfo` 异步解析真实窗口）。
   */
  async getSessionMeterSnapshot(input: SessionMeterInput): Promise<SessionContextMeterSnapshot> {
    const providerId = input.providerId !== null && input.providerId.trim().length > 0 ? input.providerId.trim() : null
    const modelId = input.modelId !== null && input.modelId.trim().length > 0 ? input.modelId.trim() : null

    const officialEntry = providerId !== null && modelId !== null
      ? this.officialCatalog.get(`${providerId.toLowerCase()}/${modelId}`)
      : undefined

    // 解析上下文窗口与默认输出预留：优先 resolveModelInfo → 显式覆盖 → pi-ai 官方目录
    let contextWindow: number | null =
      typeof input.contextWindowOverride === 'number' && input.contextWindowOverride > 0
        ? Math.trunc(input.contextWindowOverride)
        : null
    let reservedCompletionTokens: number | undefined =
      typeof input.reservedCompletionTokens === 'number' && input.reservedCompletionTokens >= 0
        ? Math.trunc(input.reservedCompletionTokens)
        : undefined

    if (providerId !== null && modelId !== null && this.deps.resolveModelInfo !== undefined) {
      try {
        const info = await this.deps.resolveModelInfo(providerId, modelId)
        const resolvedWin = info?.context?.contextWindow !== undefined && info.context.contextWindow > 0
          ? Math.trunc(info.context.contextWindow)
          : null
        const resolvedMax = info?.defaultMaxTokens !== undefined && info.defaultMaxTokens > 0
          ? Math.trunc(info.defaultMaxTokens)
          : undefined
        this.modelInfoCache.set(`${providerId.toLowerCase()}/${modelId}`, {
          contextWindow: resolvedWin,
          ...(resolvedMax === undefined ? {} : { defaultMaxTokens: resolvedMax }),
        })
        if (contextWindow === null && resolvedWin !== null) {
          contextWindow = resolvedWin
        }
        if (reservedCompletionTokens === undefined && resolvedMax !== undefined) {
          reservedCompletionTokens = resolvedMax
        }
      } catch {
        // 解析失败时优雅回退到官方目录或空窗口，绝不阻断对话
      }
    }
    if (contextWindow === null && officialEntry?.contextWindow !== undefined && officialEntry.contextWindow !== null) {
      contextWindow = officialEntry.contextWindow
    }
    return this.assembleSnapshot(input, providerId, modelId, officialEntry, contextWindow, reservedCompletionTokens)
  }

  private assembleSnapshot(
    input: SessionMeterInput,
    providerId: string | null,
    modelId: string | null,
    officialEntry: ReturnType<OfficialPriceCatalog['get']>,
    contextWindow: number | null,
    reservedCompletionTokens: number | undefined,
  ): SessionContextMeterSnapshot {
    const resolvedName = (
      (typeof input.modelName === 'string' && input.modelName.trim().length > 0 ? input.modelName.trim() : undefined)
      ?? (providerId !== null && modelId !== null ? this.deps.resolveModelName?.(providerId, modelId) : undefined)
      ?? officialEntry?.name
      ?? modelId
      ?? '未选择模型'
    )

    const resolvePrice = this.snapshotPriceLookup()
    const activePricing = providerId !== null && modelId !== null
      ? resolvePrice(providerId, modelId)
      : {
          providerId: '',
          modelId: '',
          source: 'unpriced' as const,
          inputPerMtokUsd: 0,
          outputPerMtokUsd: 0,
          cachedPerMtokUsd: 0,
        }

    const assistantWatermarks = input.mode === 'assistant' && contextWindow !== null && this.deps.getAssistantWatermarks !== undefined
      ? this.deps.getAssistantWatermarks({
          contextWindow,
          ...(reservedCompletionTokens === undefined ? {} : { reservedCompletionTokens }),
          ...(providerId === null ? {} : { providerId }),
          ...(modelId === null ? {} : { modelId }),
        })
      : undefined

    const workbenchPolicy = input.mode === 'workbench' && providerId !== null && modelId !== null
      ? this.deps.getWorkbenchCompactionPolicy?.(providerId, modelId)
      : undefined

    const thresholds = resolveEffectiveThresholds({
      mode: input.mode,
      contextWindow,
      ...(reservedCompletionTokens === undefined ? {} : { reservedCompletionTokens }),
      ...(assistantWatermarks === undefined ? {} : { assistantWatermarks }),
      ...(workbenchPolicy === undefined ? {} : { workbenchPolicy }),
    })

    // 复用主链同一个 tokenMeter
    const session = input.session ?? null
    const measurement = session !== null && this.deps.measureSession !== undefined
      ? this.deps.measureSession(session)
      : null
    const usedTokens = measurement !== null ? Math.max(0, Math.round(measurement.totalTokens)) : 0
    const breakdown = session !== null && measurement !== null
      ? buildContextBreakdown(session, measurement)
      : buildContextBreakdown({ eventAt: () => undefined }, { totalTokens: 0, surfaceTokens: 0, nodes: [] })

    const percent = contextPercentCeil(usedTokens, contextWindow)
    const tier = resolveContextTier(usedTokens, thresholds)

    // 从 usage_ledger 单一真源汇总本会话费用与各条回复明细
    const rows = input.sessionId.length > 0 ? this.deps.listSessionUsage(input.sessionId) : []
    const rate = this.getUsdToCnyRate()
    const aggregated = aggregateSessionUsage({
      rows,
      resolvePrice,
      resolveModelName: (p, m) =>
        this.deps.resolveModelName?.(p, m)
        ?? this.officialCatalog.get(`${p.toLowerCase()}/${m}`)?.name
        ?? m,
      activeModelPricingSource: activePricing.source,
      usdToCnyRate: rate,
      ...(input.repliesMode === undefined ? {} : { repliesMode: input.repliesMode }),
    })

    // 仅在已设置月预算时附带本月预算消耗，避免未设预算时多跑一次全月聚合查询
    const monthlyBudget = this.getMonthlyBudgetCny() !== null ? this.getMonthlyBudgetStatus() : null

    return {
      sessionId: input.sessionId,
      mode: input.mode,
      providerId,
      modelId,
      modelName: resolvedName,
      pricingSource: activePricing.source,
      usedTokens,
      contextWindow,
      percent,
      tier,
      thresholds,
      breakdown,
      sessionCost: aggregated.sessionCost,
      repliesByTurn: aggregated.repliesByTurn,
      ...(aggregated.repliesPartial ? { repliesPartial: true } : {}),
      monthlyBudget,
      usdToCnyRate: rate,
      updatedAt: this.now(),
    }
  }
}
