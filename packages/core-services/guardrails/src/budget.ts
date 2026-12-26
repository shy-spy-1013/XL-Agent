import type { CostCoverage, GuardrailConfig, UsageMark } from './config.ts'
import { usageTotalTokens, type UsageSumByModel } from './usage.ts'


/** 预算拒绝 / 熔断的单条原因（结构化，便于写进 circuit_events.evidence 与错误消息）。 */
export interface BudgetReason {
  code: 'GLOBAL_TOKENS' | 'GLOBAL_COST' | 'TASK_TOKENS'
  /** 实际值（token 数 / 美元）。 */
  actual: number
  /** 阈值（null = 该维度未启用）。 */
  limit: number
  /** 人话说明（错误消息直接拼接它）。 */
  message: string
}

export interface BudgetVerdict {
  exceeded: boolean
  reasons: BudgetReason[]
}

/**
 * 全局账本快照（域层从 usage_ledger 汇总出来交给纯函数；guardrails 自己不读库）。
 * `costUsd` / `costCoverage` 由 {@link estimateCost} 现算（价目随配置版本走，A9）。
 */
export interface GlobalBudgetInput {
  /** 按 provider+model 分组的账本汇总。 */
  tokensByModel: readonly UsageSumByModel[]
  /** 估算费用（美元）；null = 账本费用没算（在途费用仍会单独参与判定）。 */
  costUsd?: number | null
  costCoverage?: CostCoverage
  /** 运行时喂的进行中预估 token（usage 延迟返回的口子，FR-2-09）。 */
  inFlightTokens: number
  /**
   * 运行时喂的进行中预估费用（美元；与 `inFlightTokens` 同生命周期）。
   *
   * 为什么费用侧也要预占：只启用 `global_cost_max_usd` 时，若在途费用不参与判定，
   * 两个并发会话会按同一笔「已落账」费用双双获批，直到落账后才看见超支。
   * 缺省 0：既有调用方（域层 run.start / watchdog）不传即保持原口径。
   */
  inFlightCostUsd?: number
  /**
   * P2-1：账本费用的**原始未舍入微美元**（`estimateCostMicroUsd`）。
   *
   * 与 `inFlightRawMicroUsd` 同时传入时，判定统一按 `账本原始 + 在途原始` 相加后再做
   * **唯一一次**舍入；不再拿各自已经舍入的美元相加（见 {@link estimateCostMicroUsd}）。
   * 缺省不传 = 完全回退既有 `costUsd + inFlightCostUsd` 口径（100% 向后兼容）。
   */
  ledgerRawMicroUsd?: number | null
  /** P2-1：在途预估费用的原始未舍入微美元；缺省不传 = 回退 `inFlightCostUsd`。 */
  inFlightRawMicroUsd?: number
  config: GuardrailConfig
}

export function committedTokenTotal(entries: readonly UsageSumByModel[], config: GuardrailConfig): number {
  let total = 0
  for (const entry of entries) {
    total += usageTotalTokens(entry)
    const unavailable = entry.unavailable_entries ?? 0
    if (unavailable > 0) {
      total += unavailable * config.thresholds.unavailable_usage_assumed_tokens
    }
  }
  return total
}

export function evaluateGlobalBudget(input: GlobalBudgetInput): BudgetVerdict {
  const { thresholds } = input.config
  const reasons: BudgetReason[] = []
  const committed = committedTokenTotal(input.tokensByModel, input.config)
  const inFlight = Number.isFinite(input.inFlightTokens) && input.inFlightTokens > 0 ? input.inFlightTokens : 0
  const tokens = committed + inFlight

  if (thresholds.global_token_max !== null && tokens > thresholds.global_token_max) {
    reasons.push({
      code: 'GLOBAL_TOKENS',
      actual: tokens,
      limit: thresholds.global_token_max,
      message:
        `全局 token 累计 ${tokens}（账本 ${committed}${inFlight > 0 ? ` + 进行中预估 ${inFlight}` : ''}）`
        + ` 超过阈值 ${thresholds.global_token_max}`,
    })
  }

  /**
   * 费用侧：已观测费用 = 账本已知可计价费用 + 进行中预估。
   *
   * P1-2：`costUsd` 为 null 只表示「账本费用没算 / 算不出」，**不代表在途费用不存在**。
   * 只要在途预占 > 0，就必须按 `(costUsd ?? 0) + inFlightCostUsd` 比较——否则费用上限
   * $1、`costUsd: null`、在途 $2 的明确超线会被整段跳过。两者都为 0 时保持旧口径不检查。
   *
   * P2-1：调用方传原始微美元（`ledgerRawMicroUsd` / `inFlightRawMicroUsd`）时，必须先把
   * 两个原始值相加，再只舍入一次。先各自舍入再相加会把 `999999.4 + 1.4` 微美元的明确
   * 超线错放成 `$1.000000`。旧调用方不传原始字段时逐字保持原口径。
   */
  const rawMicroMode = input.ledgerRawMicroUsd !== undefined || input.inFlightRawMicroUsd !== undefined
  const ledgerRawMicroUsd = typeof input.ledgerRawMicroUsd === 'number' && Number.isFinite(input.ledgerRawMicroUsd)
    ? input.ledgerRawMicroUsd
    : 0
  const inFlightRawMicroUsd =
    typeof input.inFlightRawMicroUsd === 'number' && Number.isFinite(input.inFlightRawMicroUsd) && input.inFlightRawMicroUsd > 0
      ? input.inFlightRawMicroUsd
      : 0
  const committedCost = input.costUsd ?? (rawMicroMode ? ledgerRawMicroUsd / 1_000_000 : 0)
  const inFlightCost = Number.isFinite(input.inFlightCostUsd) && (input.inFlightCostUsd ?? 0) > 0
    ? (input.inFlightCostUsd as number)
    : rawMicroMode
      ? inFlightRawMicroUsd / 1_000_000
      : 0
  const costCheckNeeded = rawMicroMode
    // 原始模式下：账本原始值已算（含 0）或在途原始值 > 0 才检查；两者都没有时保持旧口径跳过。
    ? (input.ledgerRawMicroUsd != null || inFlightRawMicroUsd > 0)
    : (input.costUsd != null || inFlightCost > 0)
  if (thresholds.global_cost_max_usd !== null && costCheckNeeded) {
    const totalCost = rawMicroMode
      // 唯一一次舍入发生在「账本原始 + 在途原始」汇总之后。
      ? Math.round(ledgerRawMicroUsd + inFlightRawMicroUsd) / 1_000_000
      : Math.round((committedCost + inFlightCost) * 1_000_000) / 1_000_000
    if (totalCost > thresholds.global_cost_max_usd) {
      const coverage = input.costCoverage ?? 'partial'
      reasons.push({
        code: 'GLOBAL_COST',
        actual: totalCost,
        limit: thresholds.global_cost_max_usd,
        message:
          `全局估算费用 $${totalCost}（账本 $${committedCost}`
          + (inFlightCost > 0 ? ` + 进行中预估 $${inFlightCost}` : '')
          + `）超过阈值 $${thresholds.global_cost_max_usd}`
          + (coverage === 'exact'
            ? ''
            : `（费用覆盖度 ${coverage}：缺价目 / 估算用量的部分未计入，实际只会更高）`),
      })
    }
  }

  return { exceeded: reasons.length > 0, reasons }
}

/** 单任务断路：累计 token 超过 T_task 即断（域层随后把 RUNNING 任务转 WAITING_HUMAN）。 */
export function evaluateTaskCircuit(input: { taskTokens: number; config: GuardrailConfig }): {
  break: boolean
  reason: BudgetReason | null
} {
  const limit = input.config.thresholds.task_token_max
  const tokens = Number.isFinite(input.taskTokens) && input.taskTokens > 0 ? input.taskTokens : 0
  if (tokens > limit) {
    return {
      break: true,
      reason: {
        code: 'TASK_TOKENS',
        actual: tokens,
        limit,
        message: `单任务 token 累计 ${tokens} 超过阈值 ${limit}`,
      },
    }
  }
  return { break: false, reason: null }
}

/** 单请求输出上限：超过就**不派发**（而不是截断后假装成功）；cappedTo 给调用方可选的降级值。 */
export function checkRequestPlan(input: {
  requestedOutputTokens?: number | null
  config: GuardrailConfig
}): { allowed: boolean; cappedTo?: number } {
  const limit = input.config.thresholds.single_request_output_max_tokens
  const requested = input.requestedOutputTokens
  if (requested === undefined || requested === null) return { allowed: true }
  if (!Number.isFinite(requested) || requested < 0) return { allowed: false, cappedTo: limit }
  if (requested > limit) return { allowed: false, cappedTo: limit }
  return { allowed: true }
}

/** 供调用方拼错误消息 / 事件证据。 */
export function describeBudgetReasons(reasons: readonly BudgetReason[]): string {
  return reasons.map((reason) => reason.message).join('；')
}

/** 标记名（读侧校验用）：账本里的 mark 只认三个词。 */
export function isUsageMark(value: unknown): value is UsageMark {
  return value === 'exact' || value === 'estimated' || value === 'unavailable'
}
