import { describeBudgetReasons, evaluateGlobalBudget } from './budget.ts'
import type { GuardrailConfig, PriceTable } from './config.ts'
import { RateWindow } from './counters.ts'
import { estimateCostMicroUsd, type UsageSumByModel } from './usage.ts'


export type ModelGuardrailErrorCode = 'EXIT_GLOBAL_BUDGET_EXCEEDED' | 'EXIT_RATE_WINDOW_EXCEEDED'

export class ModelGuardrailError extends Error {
  readonly code: ModelGuardrailErrorCode
  readonly kind: 'GLOBAL_BUDGET' | 'RATE_WINDOW'

  constructor(message: string, code: ModelGuardrailErrorCode, kind: 'GLOBAL_BUDGET' | 'RATE_WINDOW') {
    super(message)
    this.name = 'ModelGuardrailError'
    this.code = code
    this.kind = kind
  }
}

export interface DirectUsageHold {
  readonly sessionId: string | null
  readonly providerId: string
  readonly modelId: string
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  released: boolean
  rateSlotPending: boolean
}

export interface AdmissionPreflightInput {
  isUnpricedModel?: boolean
  config: GuardrailConfig
  ledger: readonly UsageSumByModel[]
  providerId: string
  modelId: string
  estimateInputTokens: number
  estimateOutputTokens: number
}

export interface AdmissionPreflightResult {
  unpricedCostWarning?: string
}

function clampToken(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0
}

function holdTokens(hold: DirectUsageHold): number {
  return hold.inputTokens + hold.outputTokens + hold.cachedTokens + hold.reasoningTokens
}

function holdCostMicroUsd(hold: DirectUsageHold, prices: PriceTable): number {
  const price = prices[`${hold.providerId}/${hold.modelId}`]
  if (price === undefined) return 0
  return hold.inputTokens * price.input_per_mtok_usd
    + hold.outputTokens * price.output_per_mtok_usd
    + hold.cachedTokens * price.cached_per_mtok_usd
}

export class GlobalModelAdmissionGuard {
  readonly rateWindow: RateWindow
  private readonly holds = new Set<DirectUsageHold>()
  private pendingRateAdmits = 0

  constructor(options: { rateWindow?: RateWindow; now?: () => number } = {}) {
    this.rateWindow = options.rateWindow ?? new RateWindow(options.now === undefined ? {} : { now: options.now })
  }

  inFlightTokens(): number {
    let total = 0
    for (const hold of this.holds) total += holdTokens(hold)
    return total
  }

  inFlightMicroUsd(prices: PriceTable): number {
    let total = 0
    for (const hold of this.holds) total += holdCostMicroUsd(hold, prices)
    return total
  }

  preflight(input: AdmissionPreflightInput): AdmissionPreflightResult {
    const inTokens = clampToken(input.estimateInputTokens)
    const outTokens = clampToken(input.estimateOutputTokens)
    const requestTokens = inTokens + outTokens
    const inFlightTokens = this.inFlightTokens()
    const inFlightMicroUsd = this.inFlightMicroUsd(input.config.prices)
    const ledgerMicroUsd = estimateCostMicroUsd(input.ledger, input.config.prices)
    const price = input.config.prices[`${input.providerId}/${input.modelId}`]
    const policy = input.config.thresholds.unpriced_model_cost_policy ?? 'warn'
    const isUnpriced = input.isUnpricedModel ?? (price === undefined)
    const uncovered = input.config.thresholds.global_cost_max_usd !== null && isUnpriced
    if (uncovered && policy === 'block') {
      throw new ModelGuardrailError(
        '全局费用上限已开启，当前模型未填写单价（严格模式已拦截）：请先在「费用 → 单价与汇率」填写单价，或改回提醒放行模式。',
        'EXIT_GLOBAL_BUDGET_EXCEEDED', 'GLOBAL_BUDGET',
      )
    }
    const requestMicroUsd = price === undefined
      ? 0
      : inTokens * price.input_per_mtok_usd + outTokens * price.output_per_mtok_usd
    const admissionMicroUsd = inFlightMicroUsd + requestMicroUsd
    const verdict = evaluateGlobalBudget({
      tokensByModel: input.ledger,
      inFlightTokens: inFlightTokens + requestTokens,
      inFlightCostUsd: Math.round(admissionMicroUsd) / 1_000_000,
      ledgerRawMicroUsd: ledgerMicroUsd,
      inFlightRawMicroUsd: admissionMicroUsd,
      config: input.config,
    })
    if (verdict.exceeded) {
      throw new ModelGuardrailError(
        `全局预算已超限：本次没有发起模型请求，避免继续产生费用。${describeBudgetReasons(verdict.reasons)}`,
        'EXIT_GLOBAL_BUDGET_EXCEEDED',
        'GLOBAL_BUDGET',
      )
    }
    const currentCount = this.rateWindow.count() + this.pendingRateAdmits
    if (currentCount >= input.config.thresholds.rate_per_minute) {
      throw new ModelGuardrailError(
        `模型请求速率已达每分钟上限（${String(input.config.thresholds.rate_per_minute)} 次/分钟）：本次没有发起模型请求，请稍后再试。`,
        'EXIT_RATE_WINDOW_EXCEEDED',
        'RATE_WINDOW',
      )
    }
    return uncovered
      ? { unpricedCostWarning: '已开启全局费用上限，但当前模型未填写单价，本次按提醒放行且未计入金额上限估算。' }
      : {}
  }

  reserve(input: {
    sessionId: string | null
    providerId: string
    modelId: string
    estimateInputTokens: number
    estimateOutputTokens: number
  }): DirectUsageHold {
    const hold: DirectUsageHold = {
      sessionId: input.sessionId,
      providerId: input.providerId,
      modelId: input.modelId,
      inputTokens: clampToken(input.estimateInputTokens),
      outputTokens: clampToken(input.estimateOutputTokens),
      cachedTokens: 0,
      reasoningTokens: 0,
      released: false,
      rateSlotPending: true,
    }
    this.holds.add(hold)
    this.pendingRateAdmits += 1
    return hold
  }

  commitRateSlot(hold: DirectUsageHold): void {
    if (!hold.rateSlotPending) return
    hold.rateSlotPending = false
    this.pendingRateAdmits = Math.max(0, this.pendingRateAdmits - 1)
    this.rateWindow.tap()
  }

  release(hold: DirectUsageHold): void {
    if (hold.rateSlotPending) {
      hold.rateSlotPending = false
      this.pendingRateAdmits = Math.max(0, this.pendingRateAdmits - 1)
    }
    if (hold.released) return
    hold.released = true
    this.holds.delete(hold)
  }
}
