
import { redactText } from '@personal/backup'

export type SearchFreshness = 'noLimit' | 'oneDay' | 'oneWeek' | 'oneMonth' | 'oneYear'

export const SEARCH_FRESHNESS_VALUES: readonly SearchFreshness[] = ['noLimit', 'oneDay', 'oneWeek', 'oneMonth', 'oneYear']

export const BOCHA_SEARCH_ENDPOINT = 'https://api.bochaai.com/v1/web-search'
export const TAVILY_SEARCH_ENDPOINT = 'https://api.tavily.com/search'
export const DEEPSEEK_SEARCH_ENDPOINT = 'https://api.deepseek.com/v1/tools/search'
export const DEFAULT_EXTERNAL_SEARCH_TIMEOUT_MS = 15_000
export const MAX_SNIPPET_CHARS = 600
/** 响应体上限（字节）：超过立即中止读取，避免慢流挂死或超大 JSON 把进程内存打爆。 */
export const MAX_EXTERNAL_RESPONSE_BYTES = 1024 * 1024

/** 只允许 http / https 结果链接（`javascript:` / `data:` / `file:` 等一律丢弃）。 */
const SAFE_RESULT_PROTOCOLS = new Set(['http:', 'https:'])

/** URL / 文本里的换行（含 Unicode 行分隔符）——拼进不可信围栏前先压成空格。 */
const LINE_BREAKS = /[\r\n\u2028\u2029]+/gu

export interface ExternalSearchItem {
  title: string
  url: string
  snippet: string
  publishedAt?: string
  siteName?: string
}

export type ExternalProviderId = 'deepseek' | 'bocha' | 'tavily'

export interface ExternalSearchInput {
  provider: ExternalProviderId
  apiKey: string
  query: string
  freshness?: SearchFreshness
  count?: number
  signal?: AbortSignal
  fetchImpl?: typeof fetch
  timeoutMs?: number
  /** 响应体字节上限（默认 {@link MAX_EXTERNAL_RESPONSE_BYTES}）。 */
  maxResponseBytes?: number
  now?: () => number
}

export interface ExternalSearchOutcome {
  provider: ExternalProviderId
  endpoint: string
  httpStatus: number | null
  results: ExternalSearchItem[]
  durationMs: number
}

export class SearchProviderError extends Error {
  readonly code: string
  readonly httpStatus: number | null

  constructor(code: string, message: string, httpStatus: number | null = null) {
    super(message)
    this.name = 'SearchProviderError'
    this.code = code
    this.httpStatus = httpStatus
  }
}

/** 把明文 Key 从任何文本里抹掉（错误 / 日志统一走它）。 */
export function redactSecret(text: string, apiKey: string): string {
  if (apiKey.length === 0) return text
  return text.split(apiKey).join('****')
}

/** 上游错误详情进入审计 / 界面前的字符上限。 */
export const MAX_ERROR_DETAIL_CHARS = 200

/**
 * 上游错误详情清洗（P1-2）：**先全量脱敏、再截断**。
 *
 * 顺序不能反：先截断可能把 Key 切成半截碎片，后续 `split(apiKey)` 再也匹配不到，
 * 明文碎片就会漏进审计 / 界面。这里先抹本次 Key，再走通用凭证规则，最后才压行 + 截断。
 */
export function redactErrorDetail(value: unknown, apiKey: string, maxChars: number = MAX_ERROR_DETAIL_CHARS): string {
  const raw = typeof value === 'string' ? value : String(value)
  const withoutKey = redactSecret(raw, apiKey)
  let redacted = withoutKey
  try {
    redacted = redactText(withoutKey).text
  } catch {
    // 脱敏规则异常时至少保留「本次 Key 已抹除」的结果，绝不回退到原文。
    redacted = withoutKey
  }
  const flattened = redacted.replace(LINE_BREAKS, ' ').replace(/\s+/gu, ' ').trim()
  if (flattened.length <= maxChars) return flattened
  return `${flattened.slice(0, maxChars)}…`
}

/**
 * 上游文本清洗（title / snippet / siteName / publishedAt 共用）：
 * 1. 换行 / 制表压成空格（防破坏 `[UNTRUSTED_TOOL_OUTPUT]` 行围栏）；
 * 2. 先显式抹除本次传入的 Key（防上游回显），再走通用凭证脱敏规则；
 * 3. 空串归一成 `undefined`，调用方据此跳过脏条目。
 */
export function sanitizeExternalText(value: unknown, apiKey: string): string | undefined {
  if (typeof value !== 'string') return undefined
  const flattened = value.replace(LINE_BREAKS, ' ').replace(/\s+/gu, ' ').trim()
  if (flattened.length === 0) return undefined
  const withoutKey = apiKey.length === 0 ? flattened : flattened.split(apiKey).join('[REDACTED]')
  let redacted = withoutKey
  try {
    redacted = redactText(withoutKey).text
  } catch {
    // 脱敏规则异常时退回「只抹当前 Key」——绝不能因此把原文（可能含凭证）放出去。
    redacted = withoutKey
  }
  const cleaned = redacted.replace(/\s+/gu, ' ').trim()
  return cleaned.length === 0 ? undefined : cleaned
}

/** 结果链接白名单：只保留可安全点击的 http / https，其余协议整条丢弃。 */
export function sanitizeExternalUrl(value: unknown, apiKey: string): string | undefined {
  const text = sanitizeExternalText(value, apiKey)
  if (text === undefined) return undefined
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return undefined
  }
  if (!SAFE_RESULT_PROTOCOLS.has(url.protocol)) return undefined
  /**
   * P1-2：`https://user:pass@host/path` 会把账号密码带进审计 / 界面链接。
   * 显式剥离后再返回（不拒绝整条结果，保留正常内容）。
   */
  if (url.username.length > 0 || url.password.length > 0) {
    url.username = ''
    url.password = ''
    return url.toString()
  }
  return text
}

function clampCount(count: number | undefined): number {
  const value = Number.isFinite(count) ? Math.trunc(count as number) : 5
  return Math.min(10, Math.max(1, value))
}

function normalizeEndpoint(endpoint: string): URL {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new SearchProviderError('search/invalid-endpoint', '搜索端点不是合法 URL')
  }
  if (url.protocol !== 'https:') {
    throw new SearchProviderError('search/insecure-endpoint', '搜索端点必须使用 HTTPS（已拒绝明文 HTTP）')
  }
  return url
}

function truncateSnippet(value: string): string {
  const trimmed = value.trim()
  return trimmed.length > MAX_SNIPPET_CHARS ? `${trimmed.slice(0, MAX_SNIPPET_CHARS)}…` : trimmed
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

/** 合并外部 signal 与超时；返回 `{ signal, dispose, timedOut }`。 */
function timeoutSignal(signal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal
  dispose: () => void
  timedOut: () => boolean
} {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = (): void => controller.abort()
  if (signal !== undefined) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
    timedOut: () => timedOut,
  }
}

// 中止信号已交给传输层。本地等待也必须能退出，避免适配器忽略中止时占住整个队列。
async function untilAbort<T>(signal: AbortSignal, start: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const request = start()
  let onAbort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([stopped, request])
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

function fetchUntilAbort(fetchImpl: typeof fetch, url: string, init: RequestInit & { signal: AbortSignal }) {
  const { signal } = init
  return untilAbort(signal, async () => {
    const response = await fetchImpl(url, init)
    if (signal.aborted) {
      void response.body?.cancel().catch(() => undefined)
      signal.throwIfAborted()
    }
    return response
  })
}

/** 把分块字节拼回一个 buffer（响应体已受 `maxBytes` 约束）。 */
function concatChunks(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

/**
 * 流式读取响应体并强制字节上限。
 *
 * 为什么不直接 `response.text()`：`text()` 会无限读到 EOF，慢流 / 超大包都能把进程拖死；
 * 这里逐块累计，超限立即 `cancel()` 并报错（错误文本不带响应体内容）。
 */
async function readBodyText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
  const limit = Math.max(1, Math.trunc(maxBytes))
  const body = response.body
  if (body === null) {
    const text = await untilAbort(signal, () => response.text())
    if (new TextEncoder().encode(text).byteLength > limit) {
      throw new SearchProviderError('search/response-too-large', `搜索响应超过 ${limit} 字节上限，已中止读取（防止大包拖垮进程）`, response.status)
    }
    return text
  }
  const reader = body.getReader()
  const cancel = () => { void reader.cancel().catch(() => undefined) }
  signal.addEventListener('abort', cancel, { once: true })
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    if (signal.aborted) cancel()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      if (value === undefined) continue
      total += value.byteLength
      if (total > limit) {
        cancel()
        throw new SearchProviderError('search/response-too-large', `搜索响应超过 ${limit} 字节上限，已中止读取（防止大包拖垮进程）`, response.status)
      }
      chunks.push(value)
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
  return new TextDecoder('utf-8').decode(concatChunks(chunks, total))
}

/** 读 JSON：所有中止 / 超限 / 解析失败统一归一成脱敏后的中文错误。 */
async function readJson(
  response: Response,
  apiKey: string,
  guard: { signal: AbortSignal; timedOut: () => boolean },
  timeoutMs: number,
  maxBytes: number,
): Promise<unknown> {
  let text: string
  try {
    text = await readBodyText(response, maxBytes, guard.signal)
  } catch (error) {
    if (error instanceof SearchProviderError) throw error
    if (guard.timedOut()) {
      throw new SearchProviderError('search/timeout', `搜索请求超时（${timeoutMs}ms 内没有读完响应），请稍后重试`)
    }
    const message = error instanceof Error ? error.message : String(error)
    throw new SearchProviderError('search/body-error', `读取搜索响应失败：${redactErrorDetail(message, apiKey)}`, response.status)
  }
  try {
    const payload: unknown = JSON.parse(text)
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      throw new SearchProviderError('search/invalid-json', '搜索服务返回的数据格式无效，请稍后重试', response.status)
    }
    return payload
  } catch (error) {
    if (error instanceof SearchProviderError) throw error
    throw new SearchProviderError(
      'search/invalid-json',
      `搜索服务返回了非 JSON 内容（HTTP ${response.status}）：${redactErrorDetail(text, apiKey)}`,
      response.status,
    )
  }
}

function fetchFailure(error: unknown, apiKey: string, timedOut: boolean, timeoutMs: number): SearchProviderError {
  if (timedOut) {
    return new SearchProviderError('search/timeout', `搜索请求超时（${timeoutMs}ms 内没有响应），请稍后重试`)
  }
  const message = error instanceof Error ? error.message : String(error)
  return new SearchProviderError('search/network-error', `搜索请求失败：${redactErrorDetail(message, apiKey)}`)
}

/** 3xx 一律拦截：不跟随、不转发任何头 / 请求体。 */
async function assertNoRedirect(response: Response): Promise<void> {
  if (response.status >= 300 && response.status < 400) {
    // P1-1：拦截前安全取消响应体，释放底层连接句柄（取消失败不影响拦截结论）。
    const cancellation = response.body?.cancel?.()
    if (cancellation !== undefined) void cancellation.catch(() => undefined)
    throw new SearchProviderError(
      'search/unexpected-redirect',
      `外部搜索端点发生非预期重定向（HTTP ${response.status}），已基于安全原则拦截（不跟随、不转发密钥）`,
      response.status,
    )
  }
}

/** 博查 Bocha：`POST /v1/web-search`，解析 `data.webPages.value[]`。 */
async function searchBocha(
  input: ExternalSearchInput,
  endpoint: string,
  timeoutMs: number,
  maxBytes: number,
  fetchImpl: typeof fetch,
): Promise<ExternalSearchOutcome> {
  const url = normalizeEndpoint(endpoint)
  const startedAt = (input.now ?? Date.now)()
  const guard = timeoutSignal(input.signal, timeoutMs)
  try {
    let response: Response
    try {
      response = await fetchUntilAbort(fetchImpl, url.toString(), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${input.apiKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          query: input.query,
          freshness: input.freshness ?? 'noLimit',
          summary: true,
          count: clampCount(input.count),
        }),
        // 安全红线：绝不自动跟随重定向（Authorization 头不能落到第三方域名）。
        redirect: 'manual',
        signal: guard.signal,
      })
    } catch (error) {
      throw fetchFailure(error, input.apiKey, guard.timedOut(), timeoutMs)
    }
    await assertNoRedirect(response)
    // 超时定时器必须覆盖到响应体读完之后（finally 才清）。
    const payload = await readJson(response, input.apiKey, guard, timeoutMs, maxBytes)
    if (!response.ok) {
      const detail = typeof (payload as { message?: unknown })?.message === 'string'
        ? `：${redactErrorDetail((payload as { message: string }).message, input.apiKey)}`
        : ''
      throw new SearchProviderError(
        response.status === 401 || response.status === 403 ? 'search/invalid-key' : 'search/http-error',
        response.status === 401 || response.status === 403
          ? `博查搜索拒绝了这次请求（HTTP ${response.status}）：API Key 无效或没有权限`
          : `博查搜索返回错误（HTTP ${response.status}）${detail}`,
        response.status,
      )
    }
    const root = payload as { code?: unknown; message?: unknown; data?: { webPages?: { value?: unknown } } }
    if (typeof root.code === 'number' && root.code !== 200) {
      throw new SearchProviderError(
        root.code === 401 || root.code === 403 ? 'search/invalid-key' : 'search/api-error',
        root.code === 401 || root.code === 403
          ? '博查搜索拒绝了这次请求：API Key 无效或没有权限'
          : `博查搜索返回错误（code=${root.code}）：${redactErrorDetail(root.message ?? '未知原因', input.apiKey)}`,
        response.status,
      )
    }
    const raw = root.data?.webPages?.value
    const list = Array.isArray(raw) ? raw : []
    const results: ExternalSearchItem[] = []
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      const title = sanitizeExternalText(record.name ?? record.title, input.apiKey)
      const link = sanitizeExternalUrl(record.url, input.apiKey)
      if (title === undefined || link === undefined) continue
      const snippetText = sanitizeExternalText(record.summary ?? record.snippet, input.apiKey)
      const publishedAt = sanitizeExternalText(record.datePublished, input.apiKey)
      const siteName = sanitizeExternalText(record.siteName, input.apiKey)
      results.push({
        title,
        url: link,
        snippet: snippetText === undefined ? '' : truncateSnippet(snippetText),
        ...(publishedAt === undefined ? {} : { publishedAt }),
        ...(siteName === undefined ? {} : { siteName }),
      })
      if (results.length >= clampCount(input.count)) break
    }
    return {
      provider: 'bocha',
      endpoint: url.toString(),
      httpStatus: response.status,
      results,
      durationMs: Math.max(0, (input.now ?? Date.now)() - startedAt),
    }
  } finally {
    guard.dispose()
  }
}

/** Tavily 时效 → 请求体字段（`freshness` 必须真正落到时间范围，不能只改 topic）。 */
export function tavilyFreshnessFields(freshness: SearchFreshness): Record<string, unknown> {
  switch (freshness) {
    case 'oneDay':
      return { topic: 'news', time_range: 'day', days: 1 }
    case 'oneWeek':
      return { topic: 'news', time_range: 'week', days: 7 }
    case 'oneMonth':
      return { topic: 'news', time_range: 'month' }
    case 'oneYear':
      return { topic: 'news', time_range: 'year' }
    case 'noLimit':
    default:
      return { topic: 'general' }
  }
}

/** Tavily：`POST /search`，解析 `results[]`（content 作为 snippet）。 */
async function searchTavily(
  input: ExternalSearchInput,
  endpoint: string,
  timeoutMs: number,
  maxBytes: number,
  fetchImpl: typeof fetch,
): Promise<ExternalSearchOutcome> {
  const url = normalizeEndpoint(endpoint)
  const startedAt = (input.now ?? Date.now)()
  const freshness = input.freshness ?? 'noLimit'
  const guard = timeoutSignal(input.signal, timeoutMs)
  try {
    let response: Response
    try {
      response = await fetchUntilAbort(fetchImpl, url.toString(), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          api_key: input.apiKey,
          query: input.query,
          max_results: clampCount(input.count),
          search_depth: 'basic',
          ...tavilyFreshnessFields(freshness),
        }),
        // 安全红线：请求体里带 api_key，重定向必须由我们自己拒绝（不跟随）。
        redirect: 'manual',
        signal: guard.signal,
      })
    } catch (error) {
      throw fetchFailure(error, input.apiKey, guard.timedOut(), timeoutMs)
    }
    await assertNoRedirect(response)
    const payload = await readJson(response, input.apiKey, guard, timeoutMs, maxBytes)
    if (!response.ok) {
      const detail = typeof (payload as { detail?: unknown })?.detail === 'string'
        ? `：${redactErrorDetail((payload as { detail: string }).detail, input.apiKey)}`
        : ''
      throw new SearchProviderError(
        response.status === 401 || response.status === 403 ? 'search/invalid-key' : 'search/http-error',
        response.status === 401 || response.status === 403
          ? `Tavily 搜索拒绝了这次请求（HTTP ${response.status}）：API Key 无效或没有权限`
          : `Tavily 搜索返回错误（HTTP ${response.status}）${detail}`,
        response.status,
      )
    }
    const raw = (payload as { results?: unknown }).results
    const list = Array.isArray(raw) ? raw : []
    const results: ExternalSearchItem[] = []
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      const title = sanitizeExternalText(record.title, input.apiKey)
      const link = sanitizeExternalUrl(record.url, input.apiKey)
      if (title === undefined || link === undefined) continue
      const snippetText = sanitizeExternalText(record.content ?? record.snippet, input.apiKey)
      const publishedAt = sanitizeExternalText(record.published_date, input.apiKey)
      const siteName = sanitizeExternalText(record.site_name ?? record.siteName, input.apiKey)
      results.push({
        title,
        url: link,
        snippet: snippetText === undefined ? '' : truncateSnippet(snippetText),
        ...(publishedAt === undefined ? {} : { publishedAt }),
        ...(siteName === undefined ? {} : { siteName }),
      })
      if (results.length >= clampCount(input.count)) break
    }
    return {
      provider: 'tavily',
      endpoint: url.toString(),
      httpStatus: response.status,
      results,
      durationMs: Math.max(0, (input.now ?? Date.now)() - startedAt),
    }
  } finally {
    guard.dispose()
  }
}

/** DeepSeek Search API：`POST /v1/tools/search`，解析 `results[]`（agent `summary` 优先，其次 `snippet`）。 */
async function searchDeepSeek(
  input: ExternalSearchInput,
  endpoint: string,
  timeoutMs: number,
  maxBytes: number,
  fetchImpl: typeof fetch,
): Promise<ExternalSearchOutcome> {
  const url = normalizeEndpoint(endpoint)
  const startedAt = (input.now ?? Date.now)()
  const boundedQuery = Array.from(input.query).slice(0, 128).join('')
  const guard = timeoutSignal(input.signal, timeoutMs)
  try {
    let response: Response
    try {
      response = await fetchUntilAbort(fetchImpl, url.toString(), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${input.apiKey}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          query: boundedQuery,
          count: clampCount(input.count),
          need_content: false,
        }),
        redirect: 'manual',
        signal: guard.signal,
      })
    } catch (error) {
      throw fetchFailure(error, input.apiKey, guard.timedOut(), timeoutMs)
    }
    await assertNoRedirect(response)
    const payload = await readJson(response, input.apiKey, guard, timeoutMs, maxBytes)
    if (!response.ok) {
      const root = payload as { error?: { message?: unknown }; message?: unknown }
      const rawMessage = typeof root?.error?.message === 'string'
        ? root.error.message
        : typeof root?.message === 'string'
          ? root.message
          : undefined
      const detail = rawMessage !== undefined && rawMessage.trim().length > 0
        ? `：${redactErrorDetail(rawMessage, input.apiKey)}`
        : ''
      throw new SearchProviderError(
        response.status === 401 || response.status === 403 ? 'search/invalid-key' : 'search/http-error',
        response.status === 401 || response.status === 403
          ? `DeepSeek 搜索拒绝了这次请求（HTTP ${response.status}）：API Key 无效或没有权限`
          : `DeepSeek 搜索返回错误（HTTP ${response.status}）${detail}`,
        response.status,
      )
    }
    const raw = (payload as { results?: unknown }).results
    const list = Array.isArray(raw) ? raw : []
    const results: ExternalSearchItem[] = []
    for (const item of list) {
      if (typeof item !== 'object' || item === null) continue
      const record = item as Record<string, unknown>
      const title = sanitizeExternalText(record.title, input.apiKey)
      const link = sanitizeExternalUrl(record.url, input.apiKey)
      if (title === undefined || link === undefined) continue
      const snippetText = sanitizeExternalText(record.summary ?? record.snippet, input.apiKey)
      const publishedAt = sanitizeExternalText(record.published_at ?? record.publishedAt, input.apiKey)
      const siteName = sanitizeExternalText(record.site_name ?? record.siteName, input.apiKey)
      results.push({
        title,
        url: link,
        snippet: snippetText === undefined ? '' : truncateSnippet(snippetText),
        ...(publishedAt === undefined ? {} : { publishedAt }),
        ...(siteName === undefined ? {} : { siteName }),
      })
      if (results.length >= clampCount(input.count)) break
    }
    return {
      provider: 'deepseek',
      endpoint: url.toString(),
      httpStatus: response.status,
      results,
      durationMs: Math.max(0, (input.now ?? Date.now)() - startedAt),
    }
  } finally {
    guard.dispose()
  }
}

/**
 * 统一外部搜索入口：`provider` 必须是 `deepseek` / `bocha` / `tavily`（DDG 由 WebResearchService 负责）。
 * 抛出的 `SearchProviderError` 文本已脱敏，可直接作为中文错误原因。
 */
export async function executeExternalWebSearch(input: ExternalSearchInput): Promise<ExternalSearchOutcome> {
  const query = input.query.trim()
  if (query.length === 0) throw new SearchProviderError('search/empty-query', '搜索词不能为空')
  if (input.apiKey.trim().length === 0) {
    throw new SearchProviderError('search/missing-key', '没有可用的搜索 API Key：请先在设置里配置')
  }
  const timeoutMs = Math.max(1, Math.trunc(input.timeoutMs ?? DEFAULT_EXTERNAL_SEARCH_TIMEOUT_MS))
  const maxBytes = Math.max(1, Math.trunc(input.maxResponseBytes ?? MAX_EXTERNAL_RESPONSE_BYTES))
  const fetchImpl = input.fetchImpl ?? globalThis.fetch
  if (input.provider === 'deepseek') {
    return searchDeepSeek({ ...input, query }, DEEPSEEK_SEARCH_ENDPOINT, timeoutMs, maxBytes, fetchImpl)
  }
  if (input.provider === 'bocha') {
    return searchBocha({ ...input, query }, BOCHA_SEARCH_ENDPOINT, timeoutMs, maxBytes, fetchImpl)
  }
  if (input.provider === 'tavily') {
    return searchTavily({ ...input, query }, TAVILY_SEARCH_ENDPOINT, timeoutMs, maxBytes, fetchImpl)
  }
  throw new SearchProviderError('search/unsupported-provider', '不支持的外部搜索引擎')
}

export interface SearchProviderTestResult {
  ok: boolean
  provider: ExternalProviderId
  message: string
  durationMs: number
  resultCount: number
}

/** 「测试连接」：发一次极简 `count: 1` 查询校验 Key 是否有效（只在用户显式点击时调用）。 */
export async function testExternalSearchProvider(input: {
  provider: ExternalProviderId
  apiKey: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
  now?: () => number
}): Promise<SearchProviderTestResult> {
  const startedAt = (input.now ?? Date.now)()
  try {
    const outcome = await executeExternalWebSearch({
      provider: input.provider,
      apiKey: input.apiKey,
      query: 'AI 新闻',
      count: 1,
      freshness: 'oneDay',
      ...(input.fetchImpl === undefined ? {} : { fetchImpl: input.fetchImpl }),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
      ...(input.now === undefined ? {} : { now: input.now }),
    })
    const label = input.provider === 'deepseek'
      ? 'DeepSeek 搜索'
      : input.provider === 'bocha'
        ? '博查搜索'
        : 'Tavily 搜索'
    return {
      ok: true,
      provider: input.provider,
      message: `${label}连接成功（${outcome.results.length} 条结果，用时 ${outcome.durationMs}ms）`,
      durationMs: Math.max(0, (input.now ?? Date.now)() - startedAt),
      resultCount: outcome.results.length,
    }
  } catch (error) {
    const message = error instanceof SearchProviderError
      ? error.message
      : `连接失败：${redactErrorDetail(error instanceof Error ? error.message : String(error), input.apiKey)}`
    return {
      ok: false,
      provider: input.provider,
      message,
      durationMs: Math.max(0, (input.now ?? Date.now)() - startedAt),
      resultCount: 0,
    }
  }
}
