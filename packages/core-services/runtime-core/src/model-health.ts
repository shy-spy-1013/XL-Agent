import {
  describeProviderHealth,
  probeHealthFact,
  type HealthLight,
  type ProviderHealthErrorKind,
  type ProviderHealthFact,
  type ProviderHealthStatus,
} from '@personal/guardrails'
import { providerProtocolOf, type ModelProviderConfig, type ProviderProtocol } from './model-config.ts'


/** 探测用的最小 HTTP 面（`fetch` 的结构子集；测试可注入假实现）。 */
export interface HealthHttpResponseLike {
  status: number
  text(): Promise<string>
}

export type HealthFetch = (
  url: string,
  init: {
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
    signal?: AbortSignal
  },
) => Promise<HealthHttpResponseLike>

export interface ProviderHealthStage {
  stage: 'handshake' | 'real-call'
  /** 真实 HTTP 状态（网络层失败时缺省）。 */
  status?: number
  latencyMs: number
  /** 这一步自己的归一化判定。 */
  outcome: ProviderHealthStatus
  errorKind?: ProviderHealthErrorKind
  /** 人话（已脱敏；不含请求头 / 响应体原文）。 */
  note: string
}

export interface ProviderHealthProbeResult {
  /** 契约 §4 的归一化事实（`{providerId, modelId, status, checkedAt, latencyMs?, errorKind?}`）。 */
  fact: ProviderHealthFact
  light: HealthLight
  reason: string
  /** 分步证据（渲染 / 审计用；不缓存）。 */
  stages: ProviderHealthStage[]
}

export interface ProviderHealthProbeOptions {
  provider: ModelProviderConfig
  modelId: string
  /**
   * 解析 `provider.apiKeyEnv` 的凭证值（缺省 = provider 不需要凭证）。
   * 返回 undefined / 空串 = 未配置。**探测不缓存值**，每次调用都现取。
   */
  resolveApiKey?: (ref: string) => Promise<string | undefined>
  /** HTTP 实现；缺省 = 全局 fetch。测试必须注入假实现（零网络）。 */
  fetch?: HealthFetch
  /** 时钟（`checkedAt` 与耗时；测试注入固定时钟）。 */
  now?: () => number
  /** 单步超时（毫秒；缺省 8000）。 */
  timeoutMs?: number
  /** 只握手、不发小真实请求（调试 / 成本控制；默认 false = 两步都做）。 */
  skipRealCall?: boolean
}

const DEFAULT_TIMEOUT_MS = 8_000
const MAX_BODY_CHARS = 8_192
const ANTHROPIC_VERSION = '2023-06-01'

/** 去掉尾部 `/`，避免 `//models`。 */
function trimBase(baseURL: string): string {
  return baseURL.replace(/\/+$/u, '')
}

/** baseURL 是否已经带 `/v1`（Anthropic 兼容网关常见两种写法）。 */
function hasV1Suffix(baseURL: string): boolean {
  return /\/v1$/u.test(trimBase(baseURL))
}

/** 握手地址：OpenAI 兼容 `{base}/models`；Anthropic `{base}/v1/models`（已带 /v1 则不重复）。 */
export function healthHandshakeUrl(protocol: ProviderProtocol, baseURL: string): string {
  const base = trimBase(baseURL)
  if (protocol === 'anthropic-messages') return hasV1Suffix(base) ? `${base}/models` : `${base}/v1/models`
  return `${base}/models`
}

/** 小真实调用地址。 */
export function healthRealCallUrl(protocol: ProviderProtocol, baseURL: string): string {
  const base = trimBase(baseURL)
  if (protocol === 'anthropic-messages') return hasV1Suffix(base) ? `${base}/messages` : `${base}/v1/messages`
  if (protocol === 'openai-responses') return `${base}/responses`
  return `${base}/chat/completions`
}

/** 小真实调用的请求体（最小 token；不写会话 / 工具，纯连通性验证）。 */
export function healthRealCallBody(protocol: ProviderProtocol, modelId: string): Record<string, unknown> {
  if (protocol === 'anthropic-messages') {
    return { model: modelId, max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] }
  }
  if (protocol === 'openai-responses') {
    return { model: modelId, input: 'ping', max_output_tokens: 16, store: false }
  }
  return { model: modelId, messages: [{ role: 'user', content: 'ping' }], max_tokens: 16, stream: false }
}

/** 鉴权头（key 只在这里出现；返回的对象绝不进结果 / 日志）。 */
function authHeaders(protocol: ProviderProtocol, apiKey: string | undefined): Record<string, string> {
  if (protocol === 'anthropic-messages') {
    return {
      'content-type': 'application/json',
      'anthropic-version': ANTHROPIC_VERSION,
      ...(apiKey === undefined ? {} : { 'x-api-key': apiKey }),
    }
  }
  return {
    'content-type': 'application/json',
    ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
  }
}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  return undefined
}

function parseJson(text: string): unknown {
  if (text.trim().length === 0) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** 上游错误码（OpenAI `error.code/type`、Anthropic `error.type`、裸 `code/type`）。 */
export function providerErrorCodeOf(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined
  const record = body as Record<string, unknown>
  const error = record.error
  if (typeof error === 'object' && error !== null && !Array.isArray(error)) {
    const errorRecord = error as Record<string, unknown>
    return textOf(errorRecord.code) ?? textOf(errorRecord.type) ?? textOf(errorRecord.message) ?? textOf(errorRecord.status)
  }
  if (typeof error === 'string') return textOf(error)
  return textOf(record.code) ?? textOf(record.type) ?? textOf(record.message)
}

/** 上游错误文案（已脱敏，最多 240 字；**不**进 provider_extras / 事件 payload）。 */
export function sanitizeHealthMessage(message: string | undefined, secret: string | undefined): string {
  if (message === undefined) return ''
  let text = message.replace(/\s+/gu, ' ').trim()
  if (secret !== undefined && secret.length >= 4) text = text.split(secret).join('***')
  // 常见 Bearer / x-api-key 形态也一并抹掉（上游偶尔回显请求头）。
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gu, 'Bearer ***')
  text = text.replace(/(?:x-api-key|api[_-]?key)["']?\s*[:=]\s*["']?[A-Za-z0-9._~+/=-]{8,}/giu, 'api-key ***')
  return text.length > 240 ? `${text.slice(0, 237)}...` : text
}

/** `/models` 响应里的模型 id 集合（OpenAI `data[]` 与部分网关的 `models{}` 两种形态）。 */
export function modelIdsOf(body: unknown): string[] {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return []
  const record = body as Record<string, unknown>
  const data = record.data
  if (Array.isArray(data)) {
    return data
      .map((entry) => (typeof entry === 'object' && entry !== null ? textOf((entry as { id?: unknown }).id) : undefined))
      .filter((id): id is string => id !== undefined)
  }
  const models = record.models
  if (typeof models === 'object' && models !== null && !Array.isArray(models)) {
    return Object.keys(models as Record<string, unknown>)
  }
  return []
}

type HttpOutcome =
  | { kind: 'response'; status: number; text: string }
  | { kind: 'network'; message: string }
  | { kind: 'timeout' }

/**
 * 单次 HTTP（带**竞速超时**：不依赖 fetch 实现是否尊重 AbortSignal，探测绝不无限等）。
 * 返回只含状态 / 脱敏消息，绝不含请求头。
 */
async function callHttp(
  fetchImpl: HealthFetch,
  url: string,
  init: Parameters<HealthFetch>[1],
  options: { timeoutMs: number; now: () => number; secret?: string },
): Promise<{ outcome: HttpOutcome; latencyMs: number }> {
  const started = options.now()
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<HttpOutcome>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve({ kind: 'timeout' })
    }, options.timeoutMs)
    // 探测不应把进程挂住（Node 的 timer 有 unref）。
    ;(timer as unknown as { unref?: () => void }).unref?.()
  })
  const run = (async (): Promise<HttpOutcome> => {
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal })
      const raw = await response.text()
      return { kind: 'response', status: response.status, text: raw.slice(0, MAX_BODY_CHARS) }
    } catch (error) {
      const facts = error as { name?: unknown; message?: unknown; code?: unknown }
      const name = String(facts?.name ?? '')
      const code = String(facts?.code ?? '')
      const message = String(facts?.message ?? error)
      if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || /timeout|timed out/iu.test(message)) {
        return { kind: 'timeout' }
      }
      return { kind: 'network', message: sanitizeHealthMessage(message, options.secret) }
    }
  })()
  const outcome = await Promise.race([run, timeout])
  if (timer !== undefined) clearTimeout(timer)
  return { outcome, latencyMs: Math.max(0, options.now() - started) }
}

/**
 * 真实探测一个 provider × model 的健康（契约 §4）。
 *
 * 返回的 `fact` 是**候选事实**：调用方可以据 `status` 决定要不要请求；`reason` 只给人看。
 * 探测失败绝不抛错（探测本身不该把 UI / 命令打挂），所有失败都变成事实。
 */
export async function probeProviderHealth(options: ProviderHealthProbeOptions): Promise<ProviderHealthProbeResult> {
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const fetchImpl = options.fetch ?? (globalThis.fetch as unknown as HealthFetch | undefined)
  const provider = options.provider
  const modelId = options.modelId
  const checkedAt = now()
  const stages: ProviderHealthStage[] = []

  const finish = (
    fact: ProviderHealthFact,
    note?: string,
  ): ProviderHealthProbeResult => {
    const described = describeProviderHealth(fact)
    return {
      fact,
      light: described.light,
      reason: note === undefined || note.length === 0 ? described.reason : `${described.reason}：${note}`,
      stages,
    }
  }

  const protocol = providerProtocolOf(provider)
  if (protocol === undefined) {
    // 协议未知 = 接不了线（不是「探测不到」）：红 + other，并说清缺什么。
    return finish(
      { providerId: provider.id, modelId, status: 'down', checkedAt, errorKind: 'other' },
      provider.protocol === undefined && provider.api === undefined
        ? 'provider 未声明协议（protocol）'
        : `provider 协议 ${JSON.stringify(provider.protocol ?? provider.api)} 不受支持`,
    )
  }
  if (provider.baseURL === undefined || provider.baseURL.trim().length === 0) {
    return finish(
      { providerId: provider.id, modelId, status: 'down', checkedAt, errorKind: 'other' },
      'provider 未声明 baseURL（无端点可探测）',
    )
  }
  if (fetchImpl === undefined) {
    return finish(
      { providerId: provider.id, modelId, status: 'unknown', checkedAt },
      '当前运行环境没有 fetch 实现，无法真实探测',
    )
  }

  const baseURL = provider.baseURL.trim()
  let apiKey: string | undefined
  if (provider.apiKeyEnv !== undefined) {
    if (options.resolveApiKey === undefined) {
      return finish(
        probeHealthFact({ providerId: provider.id, modelId, checkedAt, status: 401 }),
        `凭证 ${provider.apiKeyEnv} 无法解析（未注入凭证链）`,
      )
    }
    try {
      const resolved = await options.resolveApiKey(provider.apiKeyEnv)
      if (typeof resolved === 'string' && resolved.length > 0) apiKey = resolved
    } catch {
      return finish(
        probeHealthFact({ providerId: provider.id, modelId, checkedAt, status: 401 }),
        `凭证 ${provider.apiKeyEnv} 读取失败`,
      )
    }
    if (apiKey === undefined) {
      return finish(
        probeHealthFact({ providerId: provider.id, modelId, checkedAt, status: 401 }),
        `凭证 ${provider.apiKeyEnv} 未配置`,
      )
    }
  }

  // ── 1. 握手 ──
  const handshake = await callHttp(
    fetchImpl,
    healthHandshakeUrl(protocol, baseURL),
    { method: 'GET', headers: authHeaders(protocol, apiKey) },
    { timeoutMs, now, ...(apiKey === undefined ? {} : { secret: apiKey }) },
  )
  const handshakeBody = handshake.outcome.kind === 'response' ? parseJson(handshake.outcome.text) : undefined
  const handshakeErrorCode = providerErrorCodeOf(handshakeBody)
  const handshakeFact = probeHealthFact({
    providerId: provider.id,
    modelId,
    checkedAt,
    ...(handshake.outcome.kind === 'response' ? { status: handshake.outcome.status } : {}),
    ...(handshake.outcome.kind === 'timeout' ? { timeout: true } : {}),
    ...(handshake.outcome.kind === 'network' ? { networkError: true } : {}),
    ...(handshakeErrorCode === undefined ? {} : { errorCode: handshakeErrorCode }),
    ...(handshakeBody === undefined ? {} : { body: handshakeBody }),
    latencyMs: handshake.latencyMs,
  })
  const handshakeStatus = handshake.outcome.kind === 'response' ? handshake.outcome.status : undefined
  const handshakeNote = handshake.outcome.kind === 'response'
    ? `HTTP ${handshake.outcome.status}`
    : handshake.outcome.kind === 'timeout'
      ? '握手超时'
      : `握手网络失败：${handshake.outcome.message}`
  stages.push({
    stage: 'handshake',
    ...(handshakeStatus === undefined ? {} : { status: handshakeStatus }),
    latencyMs: handshake.latencyMs,
    outcome: handshakeFact.status,
    ...(handshakeFact.errorKind === undefined ? {} : { errorKind: handshakeFact.errorKind }),
    note: handshakeNote,
  })

  // 红（凭证 / 额度 / 网络）、限流、5xx：端点此刻不可用——没有第二次请求的意义
  // （再试只是浪费配额 / 时间；探测只报告，不在这里退避重试）。
  // 例外：404 / 其它 4xx 继续做真实调用——有些网关不实现 `/models`，真实调用才是权威。
  const fatalHandshake = handshakeFact.errorKind === 'auth'
    || handshakeFact.errorKind === 'quota'
    || handshakeFact.errorKind === 'network'
    || handshakeFact.errorKind === 'rate_limit'
    || (handshakeStatus !== undefined && handshakeStatus >= 500 && handshakeStatus <= 599)
  if (fatalHandshake) return finish(handshakeFact, handshakeNote)

  const listed = modelIdsOf(handshakeBody)
  if (listed.length > 0 && !listed.includes(modelId)) {
    stages[0]!.note = `${handshakeNote}（清单里没有 ${modelId}）`
  }

  if (options.skipRealCall === true) {
    if (handshakeStatus !== undefined && handshakeStatus >= 200 && handshakeStatus <= 299) {
      // 只握手只证明端点可达，**没有**证明 key 能用：按 unknown（保守黄）报，不冒充绿。
      return finish(
        { providerId: provider.id, modelId, status: 'unknown', checkedAt, latencyMs: handshake.latencyMs },
        '只做了握手（未做小真实请求，key 未验证）',
      )
    }
    return finish(handshakeFact, `${handshakeNote}（只做了握手，key 未验证）`)
  }

  // ── 2. 小真实请求 ──
  const realCall = await callHttp(
    fetchImpl,
    healthRealCallUrl(protocol, baseURL),
    {
      method: 'POST',
      headers: authHeaders(protocol, apiKey),
      body: JSON.stringify(healthRealCallBody(protocol, modelId)),
    },
    { timeoutMs, now, ...(apiKey === undefined ? {} : { secret: apiKey }) },
  )
  const realBody = realCall.outcome.kind === 'response' ? parseJson(realCall.outcome.text) : undefined
  const realErrorCode = providerErrorCodeOf(realBody)
  const realFact = probeHealthFact({
    providerId: provider.id,
    modelId,
    checkedAt,
    ...(realCall.outcome.kind === 'response' ? { status: realCall.outcome.status } : {}),
    ...(realCall.outcome.kind === 'timeout' ? { timeout: true } : {}),
    ...(realCall.outcome.kind === 'network' ? { networkError: true } : {}),
    ...(realErrorCode === undefined ? {} : { errorCode: realErrorCode }),
    ...(realBody === undefined ? {} : { body: realBody }),
    latencyMs: realCall.latencyMs,
  })
  // 2xx 且响应体没有 error 对象 = 真实响应正常（有 error 的 200 是网关的假成功）。
  const bodySaysError = typeof realBody === 'object'
    && realBody !== null
    && !Array.isArray(realBody)
    && (realBody as Record<string, unknown>).error !== undefined
    && (realBody as Record<string, unknown>).error !== null
  const finalFact: ProviderHealthFact = bodySaysError && realFact.status === 'ok'
    ? { ...realFact, status: 'down', errorKind: 'other' }
    : realFact
  const realStatus = realCall.outcome.kind === 'response' ? realCall.outcome.status : undefined
  const realNote = realCall.outcome.kind === 'response'
    ? `真实调用 HTTP ${realCall.outcome.status}`
    : realCall.outcome.kind === 'timeout'
      ? '真实调用超时'
      : `真实调用网络失败：${realCall.outcome.message}`
  const message = sanitizeHealthMessage(
    typeof realBody === 'object' && realBody !== null
      ? textOf((realBody as Record<string, unknown>).message)
        ?? textOf(((realBody as Record<string, unknown>).error as Record<string, unknown> | undefined)?.message)
      : undefined,
    apiKey,
  )
  stages.push({
    stage: 'real-call',
    ...(realStatus === undefined ? {} : { status: realStatus }),
    latencyMs: realCall.latencyMs,
    outcome: finalFact.status,
    ...(finalFact.errorKind === undefined ? {} : { errorKind: finalFact.errorKind }),
    note: message.length === 0 ? realNote : `${realNote}：${message}`,
  })

  return finish(finalFact, message.length === 0 ? undefined : `${realNote}：${message}`)
}
