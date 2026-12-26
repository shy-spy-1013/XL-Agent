import { classifyProviderError, ModelGuardrailError } from '@personal/guardrails'
import type { DegradationReason } from '@personal/guardrails'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'

export interface FailoverStep {
  kind: 'RETRY_MAIN' | 'CROSS_PROVIDER_SAME_MODEL' | 'USER_FALLBACK'
  provider_id: string
  model_id: string
}

export interface FailoverNotice {
  turn: number
  fromProvider: string
  fromModel: string
  toProvider: string
  toModel: string
  stepKind: Exclude<FailoverStep['kind'], 'RETRY_MAIN'>
  reason: DegradationReason
  detail: string
}

/** 同时覆盖 SDK 的错误终帧和中间件异常。未知错误即使标记为可重试，也不自动切线。 */
export function transientFailure(error: unknown): DegradationReason | null {
  if (error instanceof ModelGuardrailError) return null
  const outer = error as { name?: string; failure?: unknown; cause?: { code?: string } } | null
  const failure = (outer?.failure ?? error) as {
    status?: number; statusCode?: number; code?: string; message?: string; body?: unknown
  } | null
  const text = [outer?.name, failure?.code, outer?.cause?.code, failure?.message ?? String(error),
    typeof failure?.body === 'string' ? failure.body : ''].join(' ')
  if (/abort|cancel|auth_invalid|unauthori[sz]ed|invalid[_ ](?:api[_ ]?key|credential)|forbidden|quota|budget|rate_window|额度|余额|预算|取消|熔断|鉴权/iu.test(text)) return null
  const status = Number(failure?.status ?? failure?.statusCode ?? text.match(/\b([45]\d\d)\b/u)?.[1]) || undefined
  const facts = { body: failure?.body ?? text, errorCode: text }
  // 状态码可能遮住响应体内的鉴权、余额错误，先按无状态码的信号排除。
  if (!classifyProviderError(facts).retryable) return null
  const classified = classifyProviderError({ ...facts, status })
  if (!classified.retryable) return null
  if (status !== undefined) return [429, 502, 503, 504].includes(status) ? classified.kind : null
  if (classified.kind === 'TIMEOUT_STREAK') return classified.kind
  if (/rate[_ -]?limit|too many requests/iu.test(text)) return 'RATE_LIMITED'
  if (/ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_SOCKET|socket hang up|fetch failed|network[_ -]?(?:error|failure)|connection (?:lost|reset)|网络瞬断/iu.test(text)) return 'OTHER'
  return null
}

/** 工具的块头已经承诺了本次调用，不能等参数拼完才锁定。 */
export function commitsOutput(chunk: StreamChunk): boolean {
  return chunk.type === 'text-delta' || chunk.type.startsWith('tool-call')
    || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')
    || (chunk.type === 'block-end' && (chunk.block.type === 'text' || chunk.block.type === 'tool-call'))
}
