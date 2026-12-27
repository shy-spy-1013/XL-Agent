/**
 * 护栏配置：默认值 + **全量**校验（fail loud）。
 *
 * 两条纪律：
 * 1. 阈值只有一个真源（库里的 `guardrail_configs`，追加式版本）；本文件只提供
 *    「默认配置」（迁移种子的字面源之一，与 schema.ts 的种子 SQL 由测试互证）
 *    与「配置是否合法」的判定；
 * 2. 校验**不遇错即停**：一次列出全部问题——用户改错三个字段就该一次看到三条，
 *    而不是修一个再跑一次。
 */

/** 用量标记（FR-2-06）：拿不到精确用量时必须如实降级，不伪造。 */
export type UsageMark = 'exact' | 'estimated' | 'unavailable'

/** 费用估算覆盖度：价目缺失 / 估算用量都让覆盖率降级。 */
export type CostCoverage = 'exact' | 'partial' | 'unavailable'

export const GLOBAL_SUSPEND_STRATEGIES = ['offender', 'all_active', 'none'] as const
export type GlobalSuspendStrategy = (typeof GLOBAL_SUSPEND_STRATEGIES)[number]

/**
 * 价目表一条：三档单价（默认美元 / 百万 token）；
 * - `billing_mode: 'plan'` 表示包月套餐（只计 token 不算钱）；
 * - `currency: 'CNY'` 表示自填人民币单价（`*_per_mtok_cny` 元 / 百万 token，算人民币时不乘汇率）。
 */
export interface PriceEntry {
  input_per_mtok_usd: number
  output_per_mtok_usd: number
  cached_per_mtok_usd: number
  billing_mode?: 'per_token' | 'plan'
  currency?: 'USD' | 'CNY'
  input_per_mtok_cny?: number
  output_per_mtok_cny?: number
  cached_per_mtok_cny?: number
}

export interface CostDisplayConfig {
  /** 美元兑人民币汇率（默认 7.20）。 */
  usd_to_cny_rate?: number
  /** 月预算上限（人民币；null = 不设月预算提醒）。 */
  monthly_budget_cny?: number | null
}

/** 价目表键 = `provider/model`（与 usage_ledger 的 (provider_id, model_id) 对齐）。 */
export type PriceTable = Record<string, PriceEntry>

export const UNPRICED_MODEL_COST_POLICIES = ['warn', 'block'] as const
export type UnpricedModelCostPolicy = (typeof UNPRICED_MODEL_COST_POLICIES)[number]

export interface GuardrailThresholds {
  /** 单任务累计 token 上限 T_task（默认 50 万）。 */
  task_token_max: number
  /** 全局累计 token 上限 T_global（null = 不设限，默认关闭，A2）。 */
  global_token_max: number | null
  /** 全局估算费用上限（美元，null = 不设限，默认关闭，A2）。 */
  global_cost_max_usd: number | null
  unpriced_model_cost_policy?: UnpricedModelCostPolicy
  /**
   * 请求速率上限（**真实模型 API 请求**次数 / 60s 滑动窗，默认 60）。
   * 本地命令 / 文件读写不计入——限流对象必须是真正花钱的模型调用。
   */
  rate_per_minute: number
  /** 同一工具调用连续失败上限（默认 5）。 */
  tool_failure_streak: number
  single_request_output_max_tokens: number
  /** usage 拿不到时每个不可用条目**保守计入**的 token（默认 1000）。 */
  unavailable_usage_assumed_tokens: number
  /** 全局超线策略：offender = 只挂当前任务；all_active = 挂全部活跃任务；none = 只记事件。 */
  global_suspend_strategy: GlobalSuspendStrategy
  /** 并发栅栏（铁律 3：Max_Active_Workers = 3）。 */
  max_concurrent_requests: number
}

export interface GuardrailConfig {
  thresholds: GuardrailThresholds
  prices: PriceTable
  cost_display?: CostDisplayConfig
}

/**
 * 默认护栏配置（§10-A1）。**这份对象是活源码**：迁移种子里的 JSON 必须与它等同
 * （v20 迁移用例断言 `toEqual`），任何一侧改动都会让测试先红。
 */
export const DEFAULT_GUARDRAIL_CONFIG: GuardrailConfig = {
  thresholds: {
    task_token_max: 500_000,
    global_token_max: null,
    global_cost_max_usd: null,
    rate_per_minute: 60,
    tool_failure_streak: 5,
    single_request_output_max_tokens: 32_768,
    unavailable_usage_assumed_tokens: 1_000,
    global_suspend_strategy: 'offender',
    max_concurrent_requests: 3,
  },
  prices: {},
}

const THRESHOLD_KEYS = [
  'task_token_max',
  'global_token_max',
  'global_cost_max_usd',
  'rate_per_minute',
  'tool_failure_streak',
  'single_request_output_max_tokens',
  'unavailable_usage_assumed_tokens',
  'global_suspend_strategy',
  'max_concurrent_requests',
] as const

const PRICE_KEYS = ['input_per_mtok_usd', 'output_per_mtok_usd', 'cached_per_mtok_usd'] as const
const OPTIONAL_CNY_PRICE_KEYS = ['input_per_mtok_cny', 'output_per_mtok_cny', 'cached_per_mtok_cny'] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * 配置校验：返回**错误清单**（空数组 = 合法）。
 *
 * 域外值 fail loud（§7.1）：未知字段、类型错、阈值 ≤ 0、策略枚举外、价目键不是
 * `provider/model`、价目负数——全部列出来，调用方一次看全。
 */
export function validateGuardrailConfig(raw: unknown): string[] {
  const errors: string[] = []
  if (!isPlainObject(raw)) {
    return ['配置必须是对象（{ thresholds, prices }）']
  }

  for (const key of Object.keys(raw)) {
    if (key !== 'thresholds' && key !== 'prices' && key !== 'cost_display') {
      errors.push(`未知配置字段：${key}（只允许 thresholds / prices / cost_display）`)
    }
  }

  const thresholds = raw.thresholds
  if (!isPlainObject(thresholds)) {
    errors.push('thresholds 必须是对象')
  } else {
    for (const key of Object.keys(thresholds)) {
      if (key !== 'unpriced_model_cost_policy' && !(THRESHOLD_KEYS as readonly string[]).includes(key)) errors.push(`未知阈值字段：${key}`)
    }
    const policy = thresholds.unpriced_model_cost_policy
    if (policy !== undefined && !UNPRICED_MODEL_COST_POLICIES.some(value => value === policy)) {
      errors.push('thresholds.unpriced_model_cost_policy 必须为 warn 或 block')
    }
    for (const key of THRESHOLD_KEYS) {
      if (!(key in thresholds)) errors.push(`缺少阈值字段：${key}`)
    }

    const positiveFields = [
      'task_token_max',
      'rate_per_minute',
      'tool_failure_streak',
      'single_request_output_max_tokens',
      'max_concurrent_requests',
    ] as const
    for (const key of positiveFields) {
      if (!(key in thresholds)) continue
      if (!isPositiveInteger(thresholds[key])) errors.push(`thresholds.${key} 必须是正整数，收到 ${JSON.stringify(thresholds[key])}`)
    }

    if ('unavailable_usage_assumed_tokens' in thresholds && !isNonNegativeInteger(thresholds.unavailable_usage_assumed_tokens)) {
      errors.push(
        `thresholds.unavailable_usage_assumed_tokens 必须是非负整数，收到 ${JSON.stringify(thresholds.unavailable_usage_assumed_tokens)}`,
      )
    }

    // 两个全局阈值：null（关闭）或正数；**只有这两项允许 null**（A2）。
    if ('global_token_max' in thresholds) {
      const value = thresholds.global_token_max
      if (value !== null && !isPositiveInteger(value)) {
        errors.push(`thresholds.global_token_max 必须是正整数或 null，收到 ${JSON.stringify(value)}`)
      }
    }
    if ('global_cost_max_usd' in thresholds) {
      const value = thresholds.global_cost_max_usd
      if (value !== null && !(isFiniteNonNegative(value) && value > 0)) {
        errors.push(`thresholds.global_cost_max_usd 必须是正数（美元）或 null，收到 ${JSON.stringify(value)}`)
      }
    }

    if ('global_suspend_strategy' in thresholds) {
      const value = thresholds.global_suspend_strategy
      if (!(GLOBAL_SUSPEND_STRATEGIES as readonly unknown[]).includes(value)) {
        errors.push(
          `thresholds.global_suspend_strategy 必须是 ${GLOBAL_SUSPEND_STRATEGIES.join(' / ')}，收到 ${JSON.stringify(value)}`,
        )
      }
    }
  }

  const prices = raw.prices
  if (!isPlainObject(prices)) {
    errors.push('prices 必须是对象（键 = provider/model）')
  } else {
    for (const [key, value] of Object.entries(prices)) {
      const slash = key.indexOf('/')
      if (slash <= 0 || slash === key.length - 1) {
        errors.push(`价目键必须是 provider/model 形状，收到 ${JSON.stringify(key)}`)
      }
      if (!isPlainObject(value)) {
        errors.push(`价目 ${key} 必须是对象（三个 per_mtok 单价）`)
        continue
      }
      for (const priceKey of PRICE_KEYS) {
        if (!(priceKey in value)) {
          errors.push(`价目 ${key} 缺少 ${priceKey}`)
          continue
        }
        if (!isFiniteNonNegative(value[priceKey])) {
          errors.push(`价目 ${key}.${priceKey} 必须是非负数，收到 ${JSON.stringify(value[priceKey])}`)
        }
      }
      for (const priceKey of Object.keys(value)) {
        if (
          !(PRICE_KEYS as readonly string[]).includes(priceKey)
          && !(OPTIONAL_CNY_PRICE_KEYS as readonly string[]).includes(priceKey)
          && priceKey !== 'billing_mode'
          && priceKey !== 'currency'
        ) {
          errors.push(`价目 ${key} 有未知字段：${priceKey}`)
        }
      }
      if ('billing_mode' in value && value.billing_mode !== 'per_token' && value.billing_mode !== 'plan') {
        errors.push(`价目 ${key}.billing_mode 必须是 per_token / plan，收到 ${JSON.stringify(value.billing_mode)}`)
      }
      if ('currency' in value && value.currency !== 'USD' && value.currency !== 'CNY') {
        errors.push(`价目 ${key}.currency 必须是 USD / CNY，收到 ${JSON.stringify(value.currency)}`)
      }
      for (const cnyKey of OPTIONAL_CNY_PRICE_KEYS) {
        if (cnyKey in value && value[cnyKey] !== undefined && !isFiniteNonNegative(value[cnyKey])) {
          errors.push(`价目 ${key}.${cnyKey} 必须是非负数，收到 ${JSON.stringify(value[cnyKey])}`)
        }
      }
    }
  }

  if ('cost_display' in raw && raw.cost_display !== undefined) {
    const cd = raw.cost_display
    if (!isPlainObject(cd)) {
      errors.push('cost_display 必须是对象')
    } else {
      for (const key of Object.keys(cd)) {
        if (key !== 'usd_to_cny_rate' && key !== 'monthly_budget_cny') {
          errors.push(`cost_display 有未知字段：${key}`)
        }
      }
      if ('usd_to_cny_rate' in cd && cd.usd_to_cny_rate !== undefined) {
        if (typeof cd.usd_to_cny_rate !== 'number' || !Number.isFinite(cd.usd_to_cny_rate) || cd.usd_to_cny_rate <= 0) {
          errors.push(`cost_display.usd_to_cny_rate 必须是正数，收到 ${JSON.stringify(cd.usd_to_cny_rate)}`)
        }
      }
      if ('monthly_budget_cny' in cd && cd.monthly_budget_cny !== undefined && cd.monthly_budget_cny !== null) {
        if (typeof cd.monthly_budget_cny !== 'number' || !Number.isFinite(cd.monthly_budget_cny) || cd.monthly_budget_cny <= 0) {
          errors.push(`cost_display.monthly_budget_cny 必须是正数或 null，收到 ${JSON.stringify(cd.monthly_budget_cny)}`)
        }
      }
    }
  }

  return errors
}

/** 类型收窄断言：调用方已用 {@link validateGuardrailConfig} 判过合法性。 */
export function asGuardrailConfig(raw: unknown): GuardrailConfig {
  return raw as GuardrailConfig
}
