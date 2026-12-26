import type { CostCoverage, PriceTable, UsageMark } from './config.ts'

/**
 * 用量归一化（FR-2-06 / §2.6-1）：**四桶 + 标记，缺了就标，绝不伪造精确值。**
 *
 * 为什么归一化只做一次：Provider 方言（OpenAI / Anthropic / 裸四桶）与「字段名」是
 * 易漂移层；把方言识别钉在本文件，域层的 usage.record 与未来 AgentLoop 都走同一份，
 * 不会出现「网关一套数、账本另一套数」。
 *
 * 三条硬口径：
 * 1. **核心字段 = 输入 / 输出**（计费的两侧）。核心缺失 → mark 不高于 `estimated`；
 *    两个核心都没有 → `unavailable`（四桶全 0，原始形状完整留在 provider_extras）。
 * 2. 缓存 / 推理是**附属桶**：Provider 没报就按 0 记（零是下界事实），不因此降级标记；
 *    报了就给数——不把「没报」伪装成「报了 0 但精确」。
 * 3. `costReporting = unavailable` 一票否决：Provider 自己都说用量不可用，账本不许写成精确。
 *
 * **桶口径的已知差异（刻意保留，不吞掉）**：四桶按 **Provider 报告口径直接记录**
 * （「账本记事实」，审计时能直接对上 Provider 账单页）。OpenAI 系的
 * `prompt_tokens_details.cached_tokens` 与 `completion_tokens_details.reasoning_tokens`
 * 是 prompt/completion 的**子集**，Anthropic 的 `cache_read_input_tokens` 则是**独立**桶。
 * 因此本层不做「减掉子集」的二次加工：
 * - `usageTotalTokens`（T_task / T_global 的合计）对 OpenAI 系是**保守上界**——宁可早停，不会漏算；
 * - {@link estimateCost} 对 OpenAI 系缓存可能**偏高地估算**（同样偏安全的方向）。
 * 想按「互斥桶」重算的调用方，可用 provider_extras 里的原始字段自行还原。
 */

export interface NormalizedUsage {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
  /** 未被四桶消费的原始字段（供应商扩展、未知方言），原样保留以便审计。 */
  provider_extras: Record<string, unknown>
  mark: UsageMark
}

/** 读取一个「token 数」：只认非负整数，其余（字符串 / 负数 / 小数 / NaN）一律当缺失。 */
function readCount(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  if (!Number.isInteger(value) || value < 0) return undefined
  return value
}

function readPath(raw: Record<string, unknown>, path: readonly string[]): unknown {
  let current: unknown = raw
  for (const key of path) {
    if (typeof current !== 'object' || current === null || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[key]
  }
  return current
}

const MARK_RANK: Record<UsageMark, number> = { exact: 2, estimated: 1, unavailable: 0 }

/** 取两个标记里更保守的一个（永远不抬高可信度）。 */
export function conservativeMark(left: UsageMark, right: UsageMark): UsageMark {
  return MARK_RANK[left] <= MARK_RANK[right] ? left : right
}

/** 四桶合计（T_task / T_global 与费用估算都按它算）。 */
export function usageTotalTokens(usage: {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
}): number {
  // 按报告口径直接相加：对 OpenAI 系（cached/reasoning 是子集）是**保守上界**，见文件头说明。
  return usage.input_tokens + usage.output_tokens + usage.cached_tokens + usage.reasoning_tokens
}

/**
 * 方言识别：先取核心两桶（OpenAI chat / OpenAI responses / Anthropic / 裸四桶同一个键名），
 * 再取缓存（cached_tokens 直给 / `*_tokens_details.cached_tokens` / Anthropic cache_read），
 * 再取推理（reasoning_tokens 直给 / `*_tokens_details.reasoning_tokens`）。
 *
 * Anthropic 的 `cache_creation_input_tokens`（缓存**写入**）不并入 cached 桶：
 * 它的计价与「读缓存」不同，混进来会让费用估算失真——原样留在 provider_extras。
 */
export function normalizeUsage(raw: unknown, costReporting: UsageMark): NormalizedUsage {
  const empty: NormalizedUsage = {
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    reasoning_tokens: 0,
    provider_extras: {},
    mark: 'unavailable',
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return empty
  const record = raw as Record<string, unknown>
  // 防御：运行时可能传来词表外的值（JS 调用方 / 旧网关）。未知一律按「不可用」保守处理。
  const reporting: UsageMark =
    costReporting === 'exact' || costReporting === 'estimated' ? costReporting : 'unavailable'

  const prompt = readCount(record.prompt_tokens)
  const completion = readCount(record.completion_tokens)
  const input = readCount(record.input_tokens)
  const output = readCount(record.output_tokens)

  // OpenAI 系：prompt/completion 优先（chat completions）；否则 input/output（responses / 裸四桶）。
  const inputTokens = prompt ?? input
  const outputTokens = completion ?? output
  const coreInput = inputTokens !== undefined
  const coreOutput = outputTokens !== undefined

  const cachedTokens =
    readCount(record.cached_tokens)
    ?? readCount(readPath(record, ['prompt_tokens_details', 'cached_tokens']))
    ?? readCount(readPath(record, ['input_tokens_details', 'cached_tokens']))
    ?? readCount(record.cache_read_input_tokens)
    ?? 0

  const reasoningTokens =
    readCount(record.reasoning_tokens)
    ?? readCount(readPath(record, ['completion_tokens_details', 'reasoning_tokens']))
    ?? readCount(readPath(record, ['output_tokens_details', 'reasoning_tokens']))
    ?? 0

  const providerExtras = buildExtras(record)

  let mark: UsageMark = reporting
  if (!coreInput || !coreOutput) {
    // 核心缺失：至多估计值；两个都没有 = 无法辨认，直接 unavailable。
    mark = conservativeMark(mark, 'estimated')
    if (!coreInput && !coreOutput) mark = 'unavailable'
  }

  return {
    input_tokens: inputTokens ?? 0,
    output_tokens: outputTokens ?? 0,
    cached_tokens: cachedTokens,
    reasoning_tokens: reasoningTokens,
    provider_extras: providerExtras,
    mark,
  }
}

/** 被四桶消费掉的键（其余键 + details 里的剩余键都算扩展字段）。 */
const CONSUMED_KEYS = [
  'prompt_tokens',
  'completion_tokens',
  'input_tokens',
  'output_tokens',
  'cached_tokens',
  'reasoning_tokens',
  'cache_read_input_tokens',
] as const

const DETAIL_BUCKETS = ['prompt_tokens_details', 'completion_tokens_details', 'input_tokens_details', 'output_tokens_details'] as const

function buildExtras(record: Record<string, unknown>): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if ((CONSUMED_KEYS as readonly string[]).includes(key)) continue
    if ((DETAIL_BUCKETS as readonly string[]).includes(key) && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const rest: Record<string, unknown> = {}
      for (const [detailKey, detailValue] of Object.entries(value as Record<string, unknown>)) {
        if (detailKey === 'cached_tokens' || detailKey === 'reasoning_tokens') continue
        rest[detailKey] = detailValue
      }
      if (Object.keys(rest).length > 0) extras[key] = rest
      continue
    }
    extras[key] = value
  }
  return extras
}

// ───────────────────────── 汇总（任务级 / 全局级、按 provider+model） ─────────────────────────

/** 账本一条的读侧形状（与 usage_ledger 的列一致；guardrails 不依赖持久化包）。 */
export interface UsageRecordLike {
  provider_id: string
  model_id: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
  mark: string
}

/** 按 provider+model 分组的一行汇总（全局预算 / 费用估算的输入）。 */
export interface UsageSumByModel {
  provider_id: string
  model_id: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
  entry_count: number
  exact_entries: number
  estimated_entries: number
  unavailable_entries: number
}

export interface UsageTotals {
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
  total_tokens: number
  entry_count: number
  exact_entries: number
  estimated_entries: number
  unavailable_entries: number
}

function markOf(record: UsageRecordLike): UsageMark {
  const raw = String(record.mark ?? '').toLowerCase()
  return raw === 'exact' || raw === 'estimated' ? raw : 'unavailable'
}

/** 逐条累加（任务级汇总；不分组）。 */
export function sumUsageTotals(records: readonly UsageRecordLike[]): UsageTotals {
  const totals: UsageTotals = {
    input_tokens: 0,
    output_tokens: 0,
    cached_tokens: 0,
    reasoning_tokens: 0,
    total_tokens: 0,
    entry_count: 0,
    exact_entries: 0,
    estimated_entries: 0,
    unavailable_entries: 0,
  }
  for (const record of records) {
    totals.input_tokens += record.input_tokens
    totals.output_tokens += record.output_tokens
    totals.cached_tokens += record.cached_tokens
    totals.reasoning_tokens += record.reasoning_tokens
    totals.entry_count += 1
    const mark = markOf(record)
    if (mark === 'exact') totals.exact_entries += 1
    else if (mark === 'estimated') totals.estimated_entries += 1
    else totals.unavailable_entries += 1
  }
  totals.total_tokens =
    totals.input_tokens + totals.output_tokens + totals.cached_tokens + totals.reasoning_tokens
  return totals
}

/** 按 (provider_id, model_id) 分组汇总，输出按 provider/model 升序（确定性）。 */
export function sumUsageByModel(records: readonly UsageRecordLike[]): UsageSumByModel[] {
  const groups = new Map<string, UsageSumByModel>()
  for (const record of records) {
    const key = `${record.provider_id}/${record.model_id}`
    let group = groups.get(key)
    if (group === undefined) {
      group = {
        provider_id: record.provider_id,
        model_id: record.model_id,
        input_tokens: 0,
        output_tokens: 0,
        cached_tokens: 0,
        reasoning_tokens: 0,
        entry_count: 0,
        exact_entries: 0,
        estimated_entries: 0,
        unavailable_entries: 0,
      }
      groups.set(key, group)
    }
    group.input_tokens += record.input_tokens
    group.output_tokens += record.output_tokens
    group.cached_tokens += record.cached_tokens
    group.reasoning_tokens += record.reasoning_tokens
    group.entry_count += 1
    const mark = markOf(record)
    if (mark === 'exact') group.exact_entries += 1
    else if (mark === 'estimated') group.estimated_entries += 1
    else group.unavailable_entries += 1
  }
  return [...groups.values()].sort((left, right) =>
    left.provider_id === right.provider_id
      ? left.model_id.localeCompare(right.model_id)
      : left.provider_id.localeCompare(right.provider_id),
  )
}

// ───────────────────────── 费用估算（读时现算，不落库，A9） ─────────────────────────

export interface CostEstimate {
  /** 估算费用（美元，微美元精度：四舍五入到 6 位小数）。 */
  usd: number
  /** exact = 全部条目有价目且用量精确；partial = 有缺价目 / 估算用量；unavailable = 完全算不出。 */
  coverage: CostCoverage
}

function priceKey(providerId: string, modelId: string): string {
  return `${providerId}/${modelId}`
}

interface RawCostSummary {
  /** **未舍入**的原始微美元合计；跨账本 / 在途边界统一由调用方只舍入一次。 */
  microUsd: number
  coverage: CostCoverage
}

/**
 * 按当前价目表重算**原始微美元**（不四舍五入）。
 *
 * 为什么要暴露原始值：账本金额与在途预占若各自先舍入再相加，`999999.4` + `1.4` 微美元
 * 会被错放成 `$1.000000`（恰好等于上限、不拦截），而真实合计是 `$1.000001`。全局预算
 * 判定必须拿原始值相加、最后只舍入一次。
 */
export function estimateCostMicroUsd(entries: readonly UsageSumByModel[], prices: PriceTable): number {
  return rawCostSummary(entries, prices).microUsd
}

function rawCostSummary(entries: readonly UsageSumByModel[], prices: PriceTable): RawCostSummary {
  if (entries.length === 0) return { microUsd: 0, coverage: 'exact' }

  let microUsd = 0
  let priced = 0
  let degraded = false
  for (const entry of entries) {
    const price = prices[priceKey(entry.provider_id, entry.model_id)]
    if (price === undefined || price.billing_mode === 'plan') {
      degraded = true
      continue
    }
    priced += 1
    microUsd += entry.input_tokens * price.input_per_mtok_usd
    microUsd += entry.output_tokens * price.output_per_mtok_usd
    microUsd += entry.cached_tokens * price.cached_per_mtok_usd
    if (entry.estimated_entries > 0 || entry.unavailable_entries > 0) degraded = true
  }

  const coverage: CostCoverage = priced === 0 ? 'unavailable' : degraded ? 'partial' : 'exact'
  return { microUsd, coverage }
}

/**
 * 按当前价目表重算费用。**价目缺失绝不编价**：那条 usage 记 0 并把 coverage 降级，
 * 由调用方在 reasons 里说明「费用只对部分模型生效」。
 *
 * 精度口径：内部按「微美元」累加后四舍五入——`tokens × 每百万单价` 的单位正好是微美元，
 * 避免浮点多次累加的尾巴。需要与在途预占统一舍入时用 {@link estimateCostMicroUsd}。
 */
export function estimateCost(entries: readonly UsageSumByModel[], prices: PriceTable): CostEstimate {
  const summary = rawCostSummary(entries, prices)
  return { usd: Math.round(summary.microUsd) / 1_000_000, coverage: summary.coverage }
}
