import { maskSecret } from './chat-io.ts'


const SECRET_KEY_PATTERN = /^(?:api[-_]?key|apikey|secret|secret[-_]?key|secret[-_]?id|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|password|passwd|authorization|cookie|set-cookie|private[-_]?key|access[-_]?key)$/iu
/** 引用名 / 路径 / 服务名不是秘密值：保留原文（诊断需要知道「引用哪个 key」）。 */
const REFERENCE_KEY_PATTERN = /(?:env|ref|path|name|service|account|file|url|endpoint)$/iu

const REDACTED = '[REDACTED]'
const MAX_DEPTH = 8

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function maskValue(value: string): string {
  return value.length === 0 ? '' : maskSecret(value)
}

/** 文本级脱敏：按已知秘密形态打码（不改变非秘密文本）。 */
export function redactText(text: string): string {
  if (text.length === 0) return text
  let result = text
  // PEM 私钥块（可能跨行）。
  result = result.replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gu, '[REDACTED PRIVATE KEY]')
  // OpenAI / DeepSeek 风格的 sk- token。
  result = result.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, (match) => maskValue(match))
  // Authorization: Bearer <token>。
  result = result.replace(/(Bearer\s+)([A-Za-z0-9._~+/-]{8,}=*)/giu, (_match, prefix: string) => `${prefix}${REDACTED}`)
  // x-api-key: <token>（JSON 或 header 形态）。
  result = result.replace(/(x-api-key["']?\s*[:=]\s*["']?)([^\s"',}]{8,})/giu, (_match, prefix: string) => `${prefix}${REDACTED}`)
  // "apiKey": "value" / "secret": "value" 之类的 JSON 文本。
  result = result.replace(/("(?:api[-_]?key|apikey|secret|token|password|authorization)"\s*:\s*")([^"]{4,})(")/giu, (_match, prefix: string, _value: string, suffix: string) => `${prefix}${REDACTED}${suffix}`)
  // NAME=value（键名以 API_KEY / SECRET / TOKEN / PASSWORD 结尾；保留名字）。
  result = result.replace(/\b([A-Za-z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD))\s*=\s*([^\s"']{8,})/gu, (_match, name: string) => `${name}=${REDACTED}`)
  // AWS access key id / GitHub token。
  result = result.replace(/\bAKIA[0-9A-Z]{16}\b/gu, REDACTED)
  result = result.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu, REDACTED)
  return result
}

/**
 * 对象级脱敏：返回**新对象**（不修改入参），秘密字段整值替换，其余字段深拷贝。
 * 循环引用用 WeakSet 截断；超过深度上限的子树替换为 `[TRUNCATED]`。
 */
export function redactSecrets(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return redactText(value)
  if (typeof value !== 'object') return value
  if (depth >= MAX_DEPTH) return '[TRUNCATED]'
  if (seen.has(value)) return '[CYCLE]'
  seen.add(value)
  if (Array.isArray(value)) return value.map((entry) => redactSecrets(entry, depth + 1, seen))
  if (!isPlainObject(value)) return value
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY_PATTERN.test(key) && !REFERENCE_KEY_PATTERN.test(key)) {
      result[key] = REDACTED
      continue
    }
    result[key] = redactSecrets(entry, depth + 1, seen)
  }
  return result
}

/** 测试 / 诊断用：文本里是否出现了某个确切秘密值（不含空串）。 */
export function containsSecretValue(text: string, secret: string): boolean {
  return secret.length > 0 && text.includes(secret)
}
