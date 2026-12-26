
export const ASSISTANT_SOFT_COMPACT_RATIO = 0.3
export const ASSISTANT_SOFT_COMPACT_CAP_TOKENS = 100_000
export const ASSISTANT_HARD_COMPACT_RATIO = 0.7
export const ASSISTANT_MAX_OUTPUT_TOKENS = 65_536
export const ASSISTANT_COMPACT_HEADROOM_TOKENS = 65_536
export const ASSISTANT_SILENT_RETAIN_TOKENS = 20_000
export const ASSISTANT_SILENT_IDLE_MS = 10 * 60 * 1_000
export const ASSISTANT_SILENT_COOLDOWN_MS = 10 * 60 * 1_000

export interface AssistantWatermarkInput {
  readonly contextWindow: number
  readonly reservedCompletionTokens?: number
  readonly headroomTokens?: number
  readonly softCapTokens?: number
  readonly retainTokens?: number
}

export interface AssistantWatermarks {
  readonly contextWindow: number
  readonly effectiveReservedTokens: number
  readonly effectiveHeadroomTokens: number
  readonly softThresholdTokens: number
  readonly hardThresholdTokens: number
  readonly retainTokens: number
}

/**
 * 将助手通道过大的默认输出预留（如 384K）收紧至 64K，绝不放大模型自身更小的上限。
 */
export function clampAssistantMaxTokens(requestedMaxTokens: number | undefined): number | undefined {
  if (typeof requestedMaxTokens !== 'number' || !Number.isFinite(requestedMaxTokens) || requestedMaxTokens <= 0) {
    return requestedMaxTokens
  }
  return Math.min(Math.trunc(requestedMaxTokens), ASSISTANT_MAX_OUTPUT_TOKENS)
}

export function resolveAssistantWatermarks(input: AssistantWatermarkInput): AssistantWatermarks {
  const contextWindow = Math.max(256, Math.trunc(input.contextWindow))
  const softCap = Math.max(64, Math.trunc(input.softCapTokens ?? ASSISTANT_SOFT_COMPACT_CAP_TOKENS))
  const softThresholdTokens = Math.max(
    1,
    Math.floor(Math.min(contextWindow * ASSISTANT_SOFT_COMPACT_RATIO, softCap)),
  )

  const rawReserved = Math.max(0, Math.trunc(input.reservedCompletionTokens ?? ASSISTANT_MAX_OUTPUT_TOKENS))
  const effectiveReservedTokens = Math.min(
    rawReserved,
    ASSISTANT_MAX_OUTPUT_TOKENS,
    Math.floor(contextWindow * 0.2),
  )

  const rawHeadroom = Math.max(0, Math.trunc(input.headroomTokens ?? ASSISTANT_COMPACT_HEADROOM_TOKENS))
  const effectiveHeadroomTokens = Math.min(
    rawHeadroom,
    Math.floor(contextWindow * 0.1),
  )

  const pressureBudget = Math.max(1, contextWindow - effectiveReservedTokens - effectiveHeadroomTokens)
  const hardThresholdTokens = Math.max(
    softThresholdTokens + 1,
    Math.floor(Math.min(contextWindow * ASSISTANT_HARD_COMPACT_RATIO, pressureBudget)),
  )

  const desiredRetain = Math.max(0, Math.trunc(input.retainTokens ?? ASSISTANT_SILENT_RETAIN_TOKENS))
  const retainTokens = Math.min(desiredRetain, Math.max(0, Math.floor(softThresholdTokens * 0.5)))

  return {
    contextWindow,
    effectiveReservedTokens,
    effectiveHeadroomTokens,
    softThresholdTokens,
    hardThresholdTokens,
    retainTokens,
  }
}
