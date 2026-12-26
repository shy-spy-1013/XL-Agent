const SECRET_SHAPE_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9][A-Za-z0-9._-]{2,}/gu,
  /Bearer\s+[A-Za-z0-9._~+/=-]{3,}/giu,
]

const MASK_TOKEN = '[已脱敏]'
const MAX_DIGEST_ENTRIES = 16

function randomSeed(fallback: number): number {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.getRandomValues === 'function') {
    const buffer = new Uint32Array(1)
    cryptoApi.getRandomValues(buffer)
    return (buffer[0]! ^ fallback) >>> 0
  }
  return (Math.floor(Math.random() * 0xffff_ffff) ^ fallback) >>> 0
}

const SALT_A = randomSeed(0x9e37_79b9) || 0x9e37_79b9
const SALT_B = randomSeed(0x85eb_ca6b) || 0x85eb_ca6b

function fnv1a32(input: string, seed: number): number {
  let hash = (0x811c_9dc5 ^ seed) >>> 0
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x0100_0193) >>> 0
  }
  return hash
}

interface SecretDigestEntry {
  len: number
  h1: number
  h2: number
}

const registeredDigests: SecretDigestEntry[] = []

/** 仅记录当前会话提交过密钥的单向加盐摘要与长度，内存不保存任何明文字符。 */
export function registerSecretDigests(secrets: readonly (string | null | undefined)[] = []): void {
  for (const secret of secrets) {
    const trimmed = (secret ?? '').trim()
    if (trimmed.length === 0) continue
    const len = trimmed.length
    const h1 = fnv1a32(trimmed, SALT_A)
    const h2 = fnv1a32(trimmed, SALT_B)
    const existing = registeredDigests.findIndex((entry) => entry.len === len && entry.h1 === h1 && entry.h2 === h2)
    if (existing >= 0) {
      const [item] = registeredDigests.splice(existing, 1)
      registeredDigests.push(item!)
      continue
    }
    registeredDigests.push({ len, h1, h2 })
    while (registeredDigests.length > MAX_DIGEST_ENTRIES) registeredDigests.shift()
  }
}

/** 仅供单测清理进程级摘要环，避免跨用例污染。 */
export function clearSecretDigests(): void {
  registeredDigests.length = 0
}

function redactRegisteredDigests(input: string): string {
  if (registeredDigests.length === 0 || input.length === 0) return input
  let text = input
  const lengthsDesc = [...new Set(registeredDigests.map((entry) => entry.len))].sort((a, b) => b - a)
  for (const len of lengthsDesc) {
    if (text.length < len) continue
    const candidates = registeredDigests.filter((entry) => entry.len === len)
    let index = 0
    while (index <= text.length - len) {
      const slice = text.slice(index, index + len)
      const h1 = fnv1a32(slice, SALT_A)
      const h2 = fnv1a32(slice, SALT_B)
      if (candidates.some((entry) => entry.h1 === h1 && entry.h2 === h2)) {
        text = `${text.slice(0, index)}${MASK_TOKEN}${text.slice(index + len)}`
        index += MASK_TOKEN.length
      } else {
        index += 1
      }
    }
  }
  return text
}

export function redactSecretText(
  value: string | null | undefined,
  submittedSecrets: readonly (string | null | undefined)[] = [],
): string {
  let text = value ?? ''
  const uniqueSecrets = [...new Set(submittedSecrets.map((s) => (s ?? '').trim()).filter((s) => s.length > 0))]
    .sort((a, b) => b.length - a.length)
  for (const trimmed of uniqueSecrets) {
    text = text.split(trimmed).join(MASK_TOKEN)
  }
  text = redactRegisteredDigests(text)
  for (const pattern of SECRET_SHAPE_PATTERNS) {
    text = text.replace(pattern, MASK_TOKEN)
  }
  return text
}
