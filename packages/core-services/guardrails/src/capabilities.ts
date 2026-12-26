
export type TriState = boolean | 'unknown'

/** §2.7 原文九字段。 */
export interface ProviderCapability {
  streaming: TriState
  tool_calling: TriState
  reasoning_summary: 'supported' | 'unavailable' | 'unknown'
  /** 支持的视觉输入形态（file_upload / remote_url / base64 …）；'unknown' = 未声明。 */
  vision_input: string[] | 'unknown'
  /** Provider 会返回哪些用量字段（input / output / cached / reasoning …）；'unknown' = 未声明。 */
  usage_fields: string[] | 'unknown'
  cost_reporting: 'exact' | 'estimated' | 'unavailable' | 'unknown'
  cancellation: 'cooperative' | 'unsupported' | 'unknown'
  /** 上下文窗口（token）；'unknown' = 未声明（不得当成 0）。 */
  context_window: number | 'unknown'
  adapter_contract_version: string
}

export const CAPABILITY_FIELDS = [
  'streaming',
  'tool_calling',
  'reasoning_summary',
  'vision_input',
  'usage_fields',
  'cost_reporting',
  'cancellation',
  'context_window',
  'adapter_contract_version',
] as const

const REASONING_SUMMARY_VALUES = ['supported', 'unavailable', 'unknown'] as const
const COST_REPORTING_VALUES = ['exact', 'estimated', 'unavailable', 'unknown'] as const
const CANCELLATION_VALUES = ['cooperative', 'unsupported', 'unknown'] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTriState(value: unknown): value is TriState {
  return typeof value === 'boolean' || value === 'unknown'
}

function stringListErrors(value: unknown, what: string, errors: string[]): void {
  if (value === 'unknown') return
  if (!Array.isArray(value)) {
    errors.push(`${what} 必须是字符串数组或 'unknown'，收到 ${JSON.stringify(value)}`)
    return
  }
  for (const [index, item] of value.entries()) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      errors.push(`${what}[${index}] 必须是非空字符串`)
    }
  }
}

/**
 * 能力快照校验：返回**错误清单**（空 = 合法）。
 * 九个字段必须齐全（缺了就用 'unknown' 显式声明），未知字段也不放过（fail loud）。
 */
export function validateCapability(raw: unknown): string[] {
  const errors: string[] = []
  if (!isPlainObject(raw)) return ['能力快照必须是对象（§2.7 九字段）']

  for (const key of Object.keys(raw)) {
    if (!(CAPABILITY_FIELDS as readonly string[]).includes(key)) errors.push(`未知能力字段：${key}`)
  }
  for (const key of CAPABILITY_FIELDS) {
    if (!(key in raw)) errors.push(`缺少能力字段：${key}（未知也请显式写 'unknown'）`)
  }

  if ('streaming' in raw && !isTriState(raw.streaming)) {
    errors.push(`streaming 必须是 boolean 或 'unknown'，收到 ${JSON.stringify(raw.streaming)}`)
  }
  if ('tool_calling' in raw && !isTriState(raw.tool_calling)) {
    errors.push(`tool_calling 必须是 boolean 或 'unknown'，收到 ${JSON.stringify(raw.tool_calling)}`)
  }
  if ('reasoning_summary' in raw && !(REASONING_SUMMARY_VALUES as readonly unknown[]).includes(raw.reasoning_summary)) {
    errors.push(`reasoning_summary 必须是 ${REASONING_SUMMARY_VALUES.join(' / ')}，收到 ${JSON.stringify(raw.reasoning_summary)}`)
  }
  if ('cost_reporting' in raw && !(COST_REPORTING_VALUES as readonly unknown[]).includes(raw.cost_reporting)) {
    errors.push(`cost_reporting 必须是 ${COST_REPORTING_VALUES.join(' / ')}，收到 ${JSON.stringify(raw.cost_reporting)}`)
  }
  if ('cancellation' in raw && !(CANCELLATION_VALUES as readonly unknown[]).includes(raw.cancellation)) {
    errors.push(`cancellation 必须是 ${CANCELLATION_VALUES.join(' / ')}，收到 ${JSON.stringify(raw.cancellation)}`)
  }
  if ('vision_input' in raw) stringListErrors(raw.vision_input, 'vision_input', errors)
  if ('usage_fields' in raw) stringListErrors(raw.usage_fields, 'usage_fields', errors)

  if ('context_window' in raw) {
    const value = raw.context_window
    if (value !== 'unknown' && !(typeof value === 'number' && Number.isInteger(value) && value > 0)) {
      errors.push(`context_window 必须是正整数或 'unknown'，收到 ${JSON.stringify(value)}`)
    }
  }
  if ('adapter_contract_version' in raw) {
    const value = raw.adapter_contract_version
    if (typeof value !== 'string' || value.trim().length === 0) {
      errors.push(`adapter_contract_version 必须是非空字符串，收到 ${JSON.stringify(value)}`)
    }
  }

  return errors
}

/** 兼容检查的**要求**（当前步骤 / 契约真正需要的部分能力）。 */
export interface CapabilityRequirements {
  tool_calling?: boolean
  streaming?: boolean
  /** 需要的视觉输入形态（例如 'base64'）。 */
  vision?: string
  /** 需要的最小上下文窗口。 */
  context_window_min?: number
  /** 需要推理摘要（reasoning_summary 必须 supported）。 */
  reasoning_summary?: boolean
}

export interface CompatVerdict {
  ok: boolean
  reasons: string[]
}

/**
 * 兼容检查：任一项不满足 → ok=false 且**每项都给理由**（降级链的 skipped 直接用它）。
 * 未知一律按不满足处理，理由里明写「能力未知（保守判定）」——不判永久故障，只是这次跳过。
 */
export function compatCheck(requirements: CapabilityRequirements, capability: ProviderCapability): CompatVerdict {
  const reasons: string[] = []

  if (requirements.tool_calling === true) {
    if (capability.tool_calling === 'unknown') reasons.push('要求 tool_calling，但能力未知（保守视为不满足）')
    else if (capability.tool_calling !== true) reasons.push('要求 tool_calling，但声明不支持')
  }
  if (requirements.streaming === true) {
    if (capability.streaming === 'unknown') reasons.push('要求 streaming，但能力未知（保守视为不满足）')
    else if (capability.streaming !== true) reasons.push('要求 streaming，但声明不支持')
  }
  if (requirements.reasoning_summary === true) {
    if (capability.reasoning_summary === 'unknown') reasons.push('要求 reasoning_summary，但能力未知（保守视为不满足）')
    else if (capability.reasoning_summary !== 'supported') reasons.push('要求 reasoning_summary，但声明不可用')
  }
  if (requirements.vision !== undefined) {
    const vision = capability.vision_input
    if (vision === 'unknown') reasons.push(`要求视觉输入 ${requirements.vision}，但能力未知（保守视为不满足）`)
    else if (!vision.includes(requirements.vision)) reasons.push(`要求视觉输入 ${requirements.vision}，但声明只支持 ${vision.join(' / ') || '（无）'}`)
  }
  if (requirements.context_window_min !== undefined) {
    const window = capability.context_window
    if (window === 'unknown') {
      reasons.push(`要求上下文 ≥ ${requirements.context_window_min}，但上下文窗口未知（保守视为不满足）`)
    } else if (window < requirements.context_window_min) {
      reasons.push(`要求上下文 ≥ ${requirements.context_window_min}，但声明只有 ${window}`)
    }
  }

  return { ok: reasons.length === 0, reasons }
}
