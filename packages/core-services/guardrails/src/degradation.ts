import { compatCheck, type CapabilityRequirements, type ProviderCapability } from './capabilities.ts'
import type { HealthLight } from './health.ts'


/** 降级原因词表（与 health.classifyProviderError 共用，D7：防两套漂移）。 */
export const DEGRADATION_REASONS = [
  'RATE_LIMITED',
  'QUOTA_EXHAUSTED',
  'SERVER_ERROR',
  'TIMEOUT_STREAK',
  'AUTH_INVALID',
  'OTHER',
] as const

export type DegradationReason = (typeof DEGRADATION_REASONS)[number]

export const DEGRADATION_STEP_KINDS = [
  'RETRY_MAIN',
  'CROSS_PROVIDER_SAME_MODEL',
  'SAME_PROVIDER_ALTERNATE',
] as const

export type DegradationStepKind = (typeof DEGRADATION_STEP_KINDS)[number]

export interface DegradationBinding {
  provider_id: string
  model_id: string
}

/**
 * 候选目录一条。
 * - `capability` 缺省 = **能力未知**（保守：跨渠道候选会被跳过并留理由；主模型例外见下）；
 * - `health` 缺省 = 未探测（不红就允许，§2.4「仍可达就不标红」）。
 */
export interface DegradationCatalogEntry {
  provider_id: string
  model_id: string
  capability?: ProviderCapability | null
  health?: HealthLight
}

export interface DegradationStep {
  kind: DegradationStepKind
  provider_id: string
  model_id: string
}

export interface DegradationSkipped {
  provider_id: string
  model_id: string
  reason: string
}

export interface DegradationPlan {
  steps: DegradationStep[]
  skipped: DegradationSkipped[]
  /** 三段全空：只能如实报败（FAILED_HALT）。 */
  halt: boolean
}

export interface PlanDegradationInput {
  /** 当前绑定（正在跑的主模型）。 */
  binding: DegradationBinding
  /** 可尝试的候选目录（本地已声明的 Provider 能力 + 健康灯）。 */
  catalog: readonly DegradationCatalogEntry[]
  requirements?: CapabilityRequirements
}

function keyOf(entry: { provider_id: string; model_id: string }): string {
  return `${entry.provider_id}/${entry.model_id}`
}

/**
 * 候选过滤：返回 null 表示可用，否则返回跳过理由。
 *
 * 主模型的特殊口径：目录里**没有**主模型条目时仍允许重试——它正在跑，等于已知能跑；
 * 不能因为「没登记快照」把 §2.5 的第一步永远跳过（那会让降级链从第二步开始）。
 */
function filterCandidate(
  entry: DegradationCatalogEntry,
  requirements: CapabilityRequirements,
  options: { isMain: boolean; registered: boolean },
): string | null {
  if (entry.health === 'RED') return '健康红：该渠道当前不可用'
  if (entry.capability === undefined || entry.capability === null) {
    // 主模型**没登记快照**时允许重试（它正在跑 = 已知能跑，§2.5 第一步不能被快照缺失跳过）；
    // 登记了却说不出能力 = 能力未知 → 保守跳过（不把未知当支持）。
    if (options.isMain && !options.registered) return null
    return '能力快照未知（保守跳过：不把未知当支持）'
  }
  const verdict = compatCheck(requirements, entry.capability)
  return verdict.ok ? null : `能力不兼容：${verdict.reasons.join('；')}`
}

/**
 * 规划降级链。段内顺序 = 目录顺序（去掉重复键）；段间顺序严格不可调换。
 */
export function planDegradation(input: PlanDegradationInput): DegradationPlan {
  const { binding } = input
  const requirements = input.requirements ?? {}
  const steps: DegradationStep[] = []
  const skipped: DegradationSkipped[] = []
  const seen = new Set<string>()

  const mainKey = keyOf(binding)
  const mainEntry = input.catalog.find((entry) => keyOf(entry) === mainKey)

  // ① 主模型重试（健康红 / 能力不符时跳过）。
  const mainSkip = filterCandidate(
    mainEntry ?? { provider_id: binding.provider_id, model_id: binding.model_id },
    requirements,
    { isMain: true, registered: mainEntry !== undefined },
  )
  if (mainSkip === null) {
    steps.push({ kind: 'RETRY_MAIN', provider_id: binding.provider_id, model_id: binding.model_id })
    seen.add(mainKey)
  } else {
    skipped.push({ provider_id: binding.provider_id, model_id: binding.model_id, reason: mainSkip })
  }

  const segments: Array<{ kind: DegradationStepKind; predicate: (entry: DegradationCatalogEntry) => boolean }> = [
    {
      kind: 'CROSS_PROVIDER_SAME_MODEL',
      predicate: (entry) => entry.model_id === binding.model_id && entry.provider_id !== binding.provider_id,
    },
    {
      kind: 'SAME_PROVIDER_ALTERNATE',
      predicate: (entry) => entry.provider_id === binding.provider_id && entry.model_id !== binding.model_id,
    },
  ]

  for (const segment of segments) {
    for (const entry of input.catalog) {
      if (!segment.predicate(entry)) continue
      const key = keyOf(entry)
      if (seen.has(key)) continue
      const skip = filterCandidate(entry, requirements, { isMain: false, registered: true })
      if (skip === null) {
        steps.push({ kind: segment.kind, provider_id: entry.provider_id, model_id: entry.model_id })
        seen.add(key)
      } else {
        skipped.push({ provider_id: entry.provider_id, model_id: entry.model_id, reason: skip })
      }
    }
  }

  return { steps, skipped, halt: steps.length === 0 }
}

/** 降级留痕 / 事件里的一句话（人读）。 */
export function describeDegradationStep(step: DegradationStep): string {
  return `${step.kind}：${step.provider_id}/${step.model_id}`
}
