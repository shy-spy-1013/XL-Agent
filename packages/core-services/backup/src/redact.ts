import { closeSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs'


export interface RedactionPattern {
  name: string
  pattern: RegExp
}

/**
 * 顺序有意义：先处理 PEM 私钥整块（多行），再处理单行键值形态。
 * 所有模式都带 `g`（全局替换）；`lastIndex` 由 `replace` 自身重置。
 */
export const DEFAULT_REDACTION_PATTERNS: readonly RedactionPattern[] = [
  {
    name: 'private-key-block',
    pattern: /-----BEGIN[^-]*PRIVATE KEY-----[\s\S]*?-----END[^-]*PRIVATE KEY-----/gu,
  },
  {
    name: 'bearer-token',
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/giu,
  },
  {
    name: 'deepseek-openai-key',
    pattern: /\bsk-[A-Za-z0-9_-]{12,}\b/gu,
  },
  {
    name: 'aws-access-key',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/gu,
  },
  {
    name: 'github-token',
    pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu,
  },
  {
    name: 'google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/gu,
  },
  {
    name: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/gu,
  },
  {
    name: 'cookie-header',
    pattern: /((?:set-cookie|cookie)\s*[:=]\s*)([^\r\n]+)/giu,
    // 用捕获组保留键名，只红值（由 redactWithPatterns 特判）。
  } as RedactionPattern,
  {
    name: 'credential-assignment',
    pattern:
      /\b(?:api[_-]?key|apikey|secret|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|password|passwd|pwd)(["']?\s*[:=]\s*)(["']?)([A-Za-z0-9_\-./+]{8,})/giu,
  },
  {
    name: 'env-file-secret',
    pattern: /^([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|COOKIE)[A-Z0-9_]*\s*=\s*)(.+)$/gmu,
  },
]

export const REDACTED = '[REDACTED]'

/** 需要连同**下一个参数值**一起脱敏的开关（`--token <val>` / `-p <val>` 等）。 */
const SECRET_ARG_FLAGS = new Set([
  '--token', '--password', '--passwd', '--pwd', '--api-key', '--apikey',
  '--secret', '--client-secret', '--auth-token', '--access-token',
  '--refresh-token', '--session-token', '--cookie', '-p',
])
const ENV_SECRET_KEY = /^([A-Za-z_][A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|COOKIE)[A-Za-z0-9_]*)=/iu

/**
 * argv 脱敏（日志 / 授权卡 / 服务列表展示共用）。
 *
 * 单值规则之外必须结合相邻参数上下文：`--token abc` 里的 `abc` 单独看并不像秘密，
 * 但它是 token 的值，必须一起替换；`KEY=VALUE` 只保留键名。
 */
export function redactArgv(argv: readonly string[]): string[] {
  const out = argv.map((item) => redactText(item).text)
  for (let index = 0; index < out.length; index += 1) {
    const item = out[index] as string
    const equals = ENV_SECRET_KEY.exec(item)
    if (equals !== null) {
      out[index] = `${equals[1]}=${REDACTED}`
      continue
    }
    const flag = item.includes('=') ? item.slice(0, item.indexOf('=')).toLowerCase() : item.toLowerCase()
    if (!SECRET_ARG_FLAGS.has(flag)) continue
    if (item.includes('=')) {
      out[index] = `${item.slice(0, item.indexOf('=') + 1)}${REDACTED}`
      continue
    }
    const next = out[index + 1]
    if (next !== undefined && next.length > 0 && !next.startsWith('-')) {
      out[index + 1] = REDACTED
      index += 1
    }
  }
  return out
}

export interface RedactionReport {
  /** 该文件是否为文本（二进制不入包，由调用方决定）。 */
  text: boolean
  /** 总替换次数。 */
  redactions: number
  /** 各模式命中次数（只列 >0 的）。 */
  patterns: Record<string, number>
}

/** 整段文本去敏；用于组合快照 / JSON 摘要 / 内存中的日志行。 */
export function redactText(text: string, patterns: readonly RedactionPattern[] = DEFAULT_REDACTION_PATTERNS): {
  text: string
  report: RedactionReport
} {
  let output = text
  const counts: Record<string, number> = {}
  for (const entry of patterns) {
    const regex = new RegExp(entry.pattern.source, entry.pattern.flags)
    if (entry.name === 'cookie-header') {
      output = output.replace(regex, (whole, prefix: string, value: string) => {
        if (typeof value !== 'string') return REDACTED
        counts[entry.name] = (counts[entry.name] ?? 0) + 1
        return `${prefix}${REDACTED}`
      })
      continue
    }
    if (entry.name === 'env-file-secret') {
      /**
       * `KEY=secret`：只保留键名 + 等号，值整体替换。
       * 注意：`replace` 回调的第 2 个参数是**第一个捕获组**（prefix），
       * 秘密值在这里根本不能参与拼接——旧实现误把捕获组尾部拼回去，导致明文泄漏。
       */
      output = output.replace(regex, (whole, prefix: string) => {
        if (typeof prefix !== 'string' || !/[A-Za-z0-9_]/u.test(prefix)) return whole
        counts[entry.name] = (counts[entry.name] ?? 0) + 1
        return `${prefix}${REDACTED}`
      })
      continue
    }
    if (entry.name === 'credential-assignment') {
      // 捕获组只覆盖「分隔符 / 引号 / 值」；键名在匹配串开头，必须原样保留。
      // 值总在匹配串末尾，按长度截断最稳妥（不依赖键名是否被捕获）。
      output = output.replace(regex, (whole, _separator: string, _quote: string, value: string) => {
        if (typeof value !== 'string') return whole
        if (!/[A-Za-z0-9]/u.test(value)) return whole
        counts[entry.name] = (counts[entry.name] ?? 0) + 1
        return `${whole.slice(0, whole.length - value.length)}${REDACTED}`
      })
      continue
    }
    output = output.replace(regex, () => {
      counts[entry.name] = (counts[entry.name] ?? 0) + 1
      return REDACTED
    })
  }
  const redactions = Object.values(counts).reduce((sum, value) => sum + value, 0)
  return { text: output, report: { text: true, redactions, patterns: counts } }
}

const SNIFF_BYTES = 8192

/** 文件是否可当文本处理：头部含 NUL 即判二进制（只读头部，不整份载入）。 */
export function isTextFile(path: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    const buffer = Buffer.allocUnsafe(SNIFF_BYTES)
    const read = readSync(fd, buffer, 0, SNIFF_BYTES, 0)
    if (read <= 0) return true
    return !buffer.subarray(0, read).includes(0)
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

export interface RedactedFileResult extends RedactionReport {
  /** 写入目标的路径。 */
  target: string
}

/**
 * 读源文件 → 去敏 → 写目标（0600）。二进制文件直接拒绝（`text:false`，不复制）。
 *
 * 为什么不在原文件上改：诊断包只能改**副本**，用户原始日志 / 证据永远不被动。
 */
export function redactFileTo(
  source: string,
  target: string,
  patterns: readonly RedactionPattern[] = DEFAULT_REDACTION_PATTERNS,
): RedactedFileResult {
  if (!isTextFile(source)) {
    return { target, text: false, redactions: 0, patterns: {} }
  }
  const raw = readFileSync(source, 'utf8')
  const result = redactText(raw, patterns)
  writeFileSync(target, result.text, { encoding: 'utf8', mode: 0o600 })
  return { target, ...result.report }
}
