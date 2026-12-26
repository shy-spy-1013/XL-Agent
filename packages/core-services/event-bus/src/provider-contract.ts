
/** 与 guardrails `ProviderHealthStatus` 同值域。 */
export type ProviderHealthStatus = 'ok' | 'degraded' | 'down' | 'unknown'

/** 与 guardrails `ProviderHealthErrorKind` 同值域。 */
export type ProviderHealthErrorKind = 'auth' | 'quota' | 'rate_limit' | 'network' | 'other'

/** 与 guardrails `HealthLight` 同值域（红黄绿；渲染层只认这三个）。 */
export type ProviderHealthLight = 'GREEN' | 'YELLOW' | 'RED'

/** Provider 线协议（与 `model-config.ts` 的 `PROVIDER_PROTOCOLS` 同值域）。 */
export type ProviderProtocolView = 'openai-completions' | 'openai-responses' | 'anthropic-messages'

/** 输入模态（与 `model-config.ts` 的 `MODEL_MODALITIES` 同值域）。 */
export type ProviderModalityView = 'text' | 'image'

/**
 * 归一化健康事实的**线上形状**：字段与 guardrails `ProviderHealthFact` 一一对应，
 * 加渲染用的 `light` / `reason`（reason 已脱敏，不含 key / 请求头 / 响应体原文）。
 */
export interface ProviderHealthView {
  providerId: string
  modelId: string
  status: ProviderHealthStatus
  /** 探测时刻；UI 必须显示「多久前」，不得把旧事实当新鲜。 */
  checkedAt: number
  latencyMs?: number
  errorKind?: ProviderHealthErrorKind
  light: ProviderHealthLight
  reason: string
}

/** 模型能力（配置面 / 目录用；缺省 = 未知，不硬塞）。 */
export interface ProviderModelCapabilityView {
  modalities?: ProviderModalityView[]
  contextWindow?: number
  /** 该模型真实支持的 dsh 推理档位（含 `off`）。 */
  reasoningEfforts?: string[]
}

/** Provider 条目的能力面（协议是 provider 级；其余在模型级）。 */
export interface ProviderCapabilityView extends ProviderModelCapabilityView {
  protocol?: ProviderProtocolView
}

/** 状态 → 灯（unknown 保守黄；与 guardrails 同口径）。 */
export function providerHealthLightOf(status: ProviderHealthStatus): ProviderHealthLight {
  if (status === 'ok') return 'GREEN'
  if (status === 'down') return 'RED'
  return 'YELLOW'
}

/** 运行时校验：进程内外的边界（HTTP / 事件反序列化）用，不信任任何外部输入。 */
export function isProviderHealthStatus(value: unknown): value is ProviderHealthStatus {
  return value === 'ok' || value === 'degraded' || value === 'down' || value === 'unknown'
}

export function isProviderHealthErrorKind(value: unknown): value is ProviderHealthErrorKind {
  return value === 'auth' || value === 'quota' || value === 'rate_limit' || value === 'network' || value === 'other'
}

/** 健康事实（引擎形状）→ 线上视图；`reason` 由调用方给（一般来自 `describeProviderHealth`）。 */
export function toProviderHealthView(input: {
  providerId: string
  modelId: string
  status: ProviderHealthStatus
  checkedAt: number
  latencyMs?: number
  errorKind?: ProviderHealthErrorKind
  reason: string
}): ProviderHealthView {
  return {
    providerId: input.providerId,
    modelId: input.modelId,
    status: input.status,
    checkedAt: input.checkedAt,
    ...(input.latencyMs === undefined ? {} : { latencyMs: input.latencyMs }),
    ...(input.errorKind === undefined ? {} : { errorKind: input.errorKind }),
    light: providerHealthLightOf(input.status),
    reason: input.reason,
  }
}
