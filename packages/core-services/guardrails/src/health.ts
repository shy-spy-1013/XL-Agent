import type { DegradationReason } from './degradation.ts'


export type HealthLight = 'GREEN' | 'YELLOW' | 'RED'

export interface ProviderErrorInput {
  /** HTTP 状态码（有就给）。 */
  status?: number
  /** Provider 的错误码 / 错误类型（例如 'insufficient_quota'、'ETIMEDOUT'）。 */
  errorCode?: string
  /** 响应体（任意形状；只用于抽取额度类文案）。 */
  body?: unknown
}

export interface ProviderErrorClassification {
  /** 错误分类下的健康灯：5xx 也是红（渠道此刻不健康），但**可再试**（退避计数）。 */
  light: 'YELLOW' | 'RED'
  kind: DegradationReason
  retryable: boolean
  retryStrategy: 'backoff' | 'skip-provider'
}

/** 额度耗尽信号词（小写匹配；中英都覆盖）。 */
const QUOTA_SIGNALS = [
  'quota_exhausted',
  'insufficient_quota',
  'quota exceeded',
  'exceeded your current quota',
  'out of credits',
  'credit balance',
  'billing hard limit',
  'billing',
  '额度',
  '余额不足',
]

const AUTH_SIGNALS = [
  'invalid_api_key',
  'invalid api key',
  'incorrect api key',
  'unauthorized',
  'authentication',
  'permission_denied',
  'permission denied',
]

/** 网络层失败的文案信号（没有 HTTP 状态时的兜底；有状态码的不走这里）。 */
const NETWORK_DOWN_SIGNALS = [
  'econnrefused',
  'econnreset',
  'enotfound',
  'econnaborted',
  'ehostunreach',
  'unreachable',
  'dns',
  'connection refused',
]

const MODEL_MISSING_SIGNALS = ['model_not_found', 'model not found', 'unknown_model', 'unknown model', 'no configured model']

const TIMEOUT_SIGNALS = ['timeout', 'timed out', 'etimedout', 'deadline_exceeded', 'deadline exceeded']

function textOf(input: ProviderErrorInput): string {
  const parts: string[] = []
  if (typeof input.errorCode === 'string') parts.push(input.errorCode)
  if (input.body !== undefined) {
    if (typeof input.body === 'string') parts.push(input.body)
    else {
      try {
        parts.push(JSON.stringify(input.body))
      } catch {
        // 不可序列化的响应体不参与信号匹配（不影响分类的主路径）。
      }
    }
  }
  return parts.join(' ').toLowerCase()
}

function includesAny(text: string, signals: readonly string[]): boolean {
  return signals.some((signal) => text.includes(signal))
}

/** 429 的二分：额度耗尽 → 红；其余 → 黄（退避）。 */
function classify429(text: string): ProviderErrorClassification {
  if (includesAny(text, QUOTA_SIGNALS)) {
    return { light: 'RED', kind: 'QUOTA_EXHAUSTED', retryable: false, retryStrategy: 'skip-provider' }
  }
  return { light: 'YELLOW', kind: 'RATE_LIMITED', retryable: true, retryStrategy: 'backoff' }
}

/**
 * 错误分类。判定顺序：状态码优先（429 二分 / 401 / 403 / 5xx），其次错误码信号（超时 / 鉴权），
 * 最后落到 OTHER（黄 + 退避：不确定的错误先退避一次，别立刻换模型）。
 *
 * 400 / 404 归 RED + OTHER + skip-provider：请求形状或端点错了，原地重试与换模型都救不了
 * （必须人看一眼）——这是「不粉饰」的一部分。
 */
export function classifyProviderError(input: ProviderErrorInput): ProviderErrorClassification {
  const text = textOf(input)
  const status = input.status

  if (status === 429) return classify429(text)

  if (status === 401 || status === 403) {
    return { light: 'RED', kind: 'AUTH_INVALID', retryable: false, retryStrategy: 'skip-provider' }
  }

  if (status !== undefined && status >= 500 && status <= 599) {
    // 5xx：渠道此刻不健康（红），但属于临时故障——纳入退避计数，穷尽 3 次再降级（§2.5）。
    return { light: 'RED', kind: 'SERVER_ERROR', retryable: true, retryStrategy: 'backoff' }
  }

  if (status !== undefined && status >= 400 && status <= 499) {
    if (includesAny(text, QUOTA_SIGNALS)) {
      return { light: 'RED', kind: 'QUOTA_EXHAUSTED', retryable: false, retryStrategy: 'skip-provider' }
    }
    if (includesAny(text, AUTH_SIGNALS)) {
      return { light: 'RED', kind: 'AUTH_INVALID', retryable: false, retryStrategy: 'skip-provider' }
    }
    return { light: 'RED', kind: 'OTHER', retryable: false, retryStrategy: 'skip-provider' }
  }

  // 没有状态码（网络层 / SDK 抛错）：靠错误码与文案。
  if (includesAny(text, TIMEOUT_SIGNALS)) {
    return { light: 'YELLOW', kind: 'TIMEOUT_STREAK', retryable: true, retryStrategy: 'backoff' }
  }
  if (includesAny(text, QUOTA_SIGNALS)) {
    return { light: 'RED', kind: 'QUOTA_EXHAUSTED', retryable: false, retryStrategy: 'skip-provider' }
  }
  if (includesAny(text, AUTH_SIGNALS)) {
    return { light: 'RED', kind: 'AUTH_INVALID', retryable: false, retryStrategy: 'skip-provider' }
  }

  return { light: 'YELLOW', kind: 'OTHER', retryable: true, retryStrategy: 'backoff' }
}

export interface ProbeHandshakeInput {
  /** 握手耗时（毫秒）。 */
  latencyMs?: number
  /** 握手 HTTP 状态码。 */
  status?: number
  /** 失败类型（例如 'timeout' / 'unreachable' / 'quota_exhausted'）。 */
  errorKind?: string
}

export interface ProbeClassification {
  light: HealthLight
  reason: string
}

export function classifyProbeHandshake(input: ProbeHandshakeInput): ProbeClassification {
  const status = input.status
  const errorKind = (input.errorKind ?? '').toLowerCase()

  if (status === 401 || status === 403) return { light: 'RED', reason: `凭证或权限错误（HTTP ${status}）` }
  if (errorKind === 'model_not_found' || errorKind === 'unknown_model' || errorKind === 'model not found') {
    return { light: 'RED', reason: '模型不存在（或不在该 provider 的清单里）' }
  }
  if (status === 404) return { light: 'RED', reason: '模型或端点不存在（HTTP 404）' }
  if (status === 429) {
    if (errorKind.includes('quota') || errorKind.includes('额度')) {
      return { light: 'RED', reason: '额度耗尽（429 quota_exhausted）' }
    }
    return { light: 'YELLOW', reason: '临时限流（429 rate_limited，按退避处理）' }
  }
  if (errorKind === 'unreachable' || errorKind === 'network' || errorKind === 'dns' || errorKind === 'refused') {
    return { light: 'RED', reason: `网络不可达（${errorKind}）` }
  }
  if (errorKind === 'quota_exhausted' || errorKind.includes('quota')) {
    return { light: 'RED', reason: '额度耗尽' }
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return { light: 'YELLOW', reason: `服务端错误（HTTP ${status}，仍可达）` }
  }
  if (errorKind === 'timeout' || errorKind === 'timed_out' || errorKind === 'etimedout') {
    return { light: 'YELLOW', reason: '偶发超时（仍可达）' }
  }
  if (typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)) {
    if (input.latencyMs < 1000) return { light: 'GREEN', reason: `握手正常（${Math.round(input.latencyMs)}ms）` }
    return { light: 'YELLOW', reason: `延迟偏高（${Math.round(input.latencyMs)}ms ≥ 1000ms）` }
  }
  if (status !== undefined && status >= 200 && status <= 299) return { light: 'GREEN', reason: '握手正常' }

  // 什么信息都没给：不知道就不敢说健康（保守标黄；「仍可达就不标红」）。
  return { light: 'YELLOW', reason: '探测信息不足（保守标黄）' }
}


export const PROVIDER_HEALTH_STATUSES = ['ok', 'degraded', 'down', 'unknown'] as const
export type ProviderHealthStatus = (typeof PROVIDER_HEALTH_STATUSES)[number]

/** 健康失败类别（UI / 事件只用这五个词；细节留在探测原因里）。 */
export const PROVIDER_HEALTH_ERROR_KINDS = ['auth', 'quota', 'rate_limit', 'network', 'other'] as const
export type ProviderHealthErrorKind = (typeof PROVIDER_HEALTH_ERROR_KINDS)[number]

/**
 * 归一化健康事实（契约 §4 的字段：`{providerId, modelId, status, checkedAt, latencyMs?, errorKind?}`）。
 * 秘密、请求头、响应体都不进这个结构。
 */
export interface ProviderHealthFact {
  providerId: string
  modelId: string
  status: ProviderHealthStatus
  /** 探测时刻（调用方时钟；**没有缓存**，值新鲜与否由使用方按 checkedAt 判断）。 */
  checkedAt: number
  latencyMs?: number
  errorKind?: ProviderHealthErrorKind
}

/** 状态 → 灯。`unknown` 保守标黄（与 `classifyProbeHandshake`「信息不足」同口径）。 */
export function healthLightOfStatus(status: ProviderHealthStatus): HealthLight {
  if (status === 'ok') return 'GREEN'
  if (status === 'down') return 'RED'
  return 'YELLOW'
}

/**
 * pi-ai / SDK 的错误码方言 → 引擎健康类别。
 *
 * dsh 的 pi-ai 适配器把上游失败归成 `AUTH` / `QUOTA_EXCEEDED` / `RATE_LIMIT` /
 * `INVALID_REQUEST` / `SERVER` / `TIMEOUT` / `TRANSPORT` / `PI_AI_ERROR`
 * （见 dsh-llm-pi-ai `classifyPiAiError`）；引擎降级链用 `QUOTA_EXHAUSTED` /
 * `RATE_LIMITED` 等另一套词。**两套词在健康边界归一**，不为健康判定去猜 HTTP 状态。
 */
export function normalizeProviderErrorKind(errorCode: string | undefined): ProviderHealthErrorKind | undefined {
  if (typeof errorCode !== 'string') return undefined
  const code = errorCode.trim().toLowerCase()
  if (code.length === 0) return undefined
  if (code.includes('quota') || code.includes('billing') || code.includes('insufficient_credit')) return 'quota'
  if (code.includes('429') || code.includes('rate_limit') || code.includes('rate-limit') || code.includes('rate limit')) {
    return 'rate_limit'
  }
  if (
    code.includes('auth')
    || code.includes('unauthorized')
    || code.includes('permission')
    || code === '401'
    || code === '403'
  ) {
    return 'auth'
  }
  if (code.includes('timeout') || code.includes('timed_out') || code.includes('timed out') || code.includes('etimedout')) {
    return 'network'
  }
  if (
    code.includes('transport')
    || code.includes('network')
    || code.includes('econn')
    || code.includes('unreachable')
    || code.includes('dns')
    || code.includes('refused')
  ) {
    return 'network'
  }
  if (code.includes('model_not_found') || code.includes('model not found') || code.includes('unknown_model')) {
    return 'other'
  }
  if (code.includes('server') || code.includes('invalid_request') || code.includes('pi_ai_error')) return 'other'
  return 'other'
}

/** 探测输入的失败事实（HTTP 层 / 网络层都能表达；不含秘密）。 */
export interface ProviderHealthProbeInput {
  providerId: string
  modelId: string
  checkedAt: number
  /** 真实 HTTP 状态码（握手或小真实请求）。 */
  status?: number
  /** Provider / SDK 错误码（pi-ai 方言也认，见 {@link normalizeProviderErrorKind}）。 */
  errorCode?: string
  /** 响应体（任意形状；只用于抽额度 / 鉴权信号，**不落库**）。 */
  body?: unknown
  /** 网络层失败（DNS / 连接拒绝 / 连接重置）。 */
  networkError?: boolean
  /** 超时（含 AbortError / TimeoutError）。 */
  timeout?: boolean
  /** 这一步的实测耗时（毫秒）。 */
  latencyMs?: number
}

function textOfProbe(input: Pick<ProviderHealthProbeInput, 'errorCode' | 'body'>): string {
  const parts: string[] = []
  if (typeof input.errorCode === 'string') parts.push(input.errorCode)
  if (input.body !== undefined) {
    if (typeof input.body === 'string') parts.push(input.body)
    else {
      try {
        parts.push(JSON.stringify(input.body))
      } catch {
        // 不可序列化的响应体不参与信号匹配。
      }
    }
  }
  return parts.join(' ').toLowerCase()
}

/**
 * 探测事实 → 归一化健康事实（契约 §4）。判定顺序与 `classifyProbeHandshake` 同源：
 * 1. 超时 → degraded/network（仍可达，可重试）；
 * 2. 网络失败 → down/network；
 * 3. 401/403 → down/auth；
 * 4. 429 二分：额度信号 → down/quota（不可重试），否则 degraded/rate_limit（可退避）；
 * 5. 402 → down/quota（明确的账单拒绝）；
 * 6. 5xx → degraded/other（**黄**：仍可达、可重试，与契约「5xx=黄」一致）；
 * 7. 其它 4xx → down/other（端点/模型不存在或请求被拒，需人看一眼）；
 * 8. 2xx → ok；
 * 9. 只有错误码没有状态码：按 {@link normalizeProviderErrorKind} 判；
 * 10. 什么都没有 → unknown（证据不足，保守黄）。
 *
 * 不返回 reason：渲染文案归 {@link describeProviderHealth}，事实与文案分开，避免两处漂移。
 */
export function probeHealthFact(input: ProviderHealthProbeInput): ProviderHealthFact {
  const base: ProviderHealthFact = {
    providerId: input.providerId,
    modelId: input.modelId,
    status: 'unknown',
    checkedAt: input.checkedAt,
  }
  const withLatency = (): Pick<ProviderHealthFact, 'latencyMs'> =>
    typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs) && input.latencyMs >= 0
      ? { latencyMs: Math.round(input.latencyMs) }
      : {}
  const fact = (status: ProviderHealthStatus, errorKind?: ProviderHealthErrorKind): ProviderHealthFact => ({
    ...base,
    status,
    ...withLatency(),
    ...(errorKind === undefined ? {} : { errorKind }),
  })

  const text = textOfProbe(input)
  const status = input.status

  if (input.timeout === true) return fact('degraded', 'network')
  if (input.networkError === true) return fact('down', 'network')

  if (status === 401 || status === 403) return fact('down', 'auth')

  if (status === 429) {
    return includesAny(text, QUOTA_SIGNALS) ? fact('down', 'quota') : fact('degraded', 'rate_limit')
  }
  if (status === 402) return fact('down', 'quota')

  if (status !== undefined && status >= 500 && status <= 599) return fact('degraded', 'other')

  if (status !== undefined && status >= 400 && status <= 499) {
    if (includesAny(text, QUOTA_SIGNALS)) return fact('down', 'quota')
    if (includesAny(text, AUTH_SIGNALS)) return fact('down', 'auth')
    return fact('down', 'other')
  }

  if (status !== undefined && status >= 200 && status <= 299) return fact('ok')

  // 没有 HTTP 状态：按错误码 / 文案方言判（pi-ai 的 QUOTA_EXCEEDED / RATE_LIMIT 等）。
  if (includesAny(text, TIMEOUT_SIGNALS)) return fact('degraded', 'network')
  if (includesAny(text, NETWORK_DOWN_SIGNALS)) return fact('down', 'network')
  if (includesAny(text, MODEL_MISSING_SIGNALS)) return fact('down', 'other')
  if (includesAny(text, QUOTA_SIGNALS)) return fact('down', 'quota')
  if (includesAny(text, AUTH_SIGNALS)) return fact('down', 'auth')
  const kind = normalizeProviderErrorKind(input.errorCode)
  if (kind === 'quota') return fact('down', 'quota')
  if (kind === 'auth') return fact('down', 'auth')
  if (kind === 'rate_limit') return fact('degraded', 'rate_limit')
  if (kind === 'network') return fact('degraded', 'network')
  if (kind === 'other' && typeof input.errorCode === 'string' && input.errorCode.trim().length > 0) {
    return fact('degraded', 'other')
  }
  return fact('unknown')
}

/**
 * 事实 → 渲染文案（灯 + 一句人话）。**不带秘密 / 响应体**：只描述类别与耗时。
 * UI 与 REPL 共用这一份文案，避免「终端说绿、网页说黄」。
 */
export function describeProviderHealth(fact: ProviderHealthFact): { light: HealthLight; reason: string } {
  const light = healthLightOfStatus(fact.status)
  const latency = fact.latencyMs === undefined ? '' : `（${Math.round(fact.latencyMs)}ms）`
  switch (fact.status) {
    case 'ok':
      return { light, reason: `真实调用正常${latency}` }
    case 'down':
      switch (fact.errorKind) {
        case 'auth':
          return { light, reason: '凭证或权限错误（401/403：不可重试，先修 key / 权限）' }
        case 'quota':
          return { light, reason: '额度耗尽（不可重试：充值 / 换渠道后再来）' }
        case 'network':
          return { light, reason: '网络不可达（端点 / DNS / 连接失败）' }
        default:
          return { light, reason: '端点或模型不存在 / 请求被拒（需检查配置）' }
      }
    case 'degraded':
      switch (fact.errorKind) {
        case 'rate_limit':
          return { light, reason: '临时限流（429 rate_limited：可退避重试）' }
        case 'network':
          return { light, reason: '超时（网络慢，仍可达：可重试）' }
        default:
          return { light, reason: '服务端错误（5xx：仍可达，可重试）' }
      }
    default:
      return { light, reason: '未探测 / 证据不足（保守标黄，不冒充健康）' }
  }
}

/** 默认退避表（§2.5：1s → 2s → 4s，3 次穷尽）。 */
export const RETRY_BACKOFF_MS = [1000, 2000, 4000] as const

/** 达到这个次数就交降级链，不再原地重试（D8）。 */
export const RETRY_GIVE_UP_AFTER = 3

/** 请求级重试策略的成组导出（§7.1 契约名 `RETRY_POLICY`；内部就是上面两个常量）。 */
export const RETRY_POLICY = {
  backoffMs: RETRY_BACKOFF_MS,
  giveUpAfter: RETRY_GIVE_UP_AFTER,
} as const

export interface RetryPlan {
  /** 下一次重试前等多久（0 = 不用等）。 */
  waitMs: number
  /** 是否放弃原地重试（交给降级链）。 */
  giveUp: boolean
}

/**
 * 请求级退避计划：1 → 1000ms、2 → 2000ms、3 → 4000ms 且 giveUp。
 * 0 次（还没失败）→ 立即重试；超过 3 次也封顶在 4000 + giveUp（**绝不无限退避**）。
 */
export function retryPlan(consecutiveFailures: number): RetryPlan {
  const failures = Number.isFinite(consecutiveFailures) ? Math.floor(consecutiveFailures) : 0
  if (failures <= 0) return { waitMs: 0, giveUp: false }
  if (failures >= RETRY_GIVE_UP_AFTER) return { waitMs: RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1], giveUp: true }
  return { waitMs: RETRY_BACKOFF_MS[failures - 1], giveUp: false }
}
