import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'


/** 明文口令最短长度（trim 之后）。低于它的配置直接中止启动。 */
export const MIN_PASSCODE_LENGTH = 8

/** 明文口令最长长度：配置与提交统一限制，避免「配得出却登不进」。 */
export const MAX_PASSCODE_LENGTH = 256

/** 提交口令的最大长度：超过直接判失败，避免超长输入拖垮 scrypt。 */
export const MAX_PASSCODE_INPUT_LENGTH = MAX_PASSCODE_LENGTH

/** scrypt 派生密钥默认字节数（与 `hashPasscodeScrypt()` 对称）。 */
const DEFAULT_KEY_LENGTH = 32
/** 盐默认字节数。 */
const DEFAULT_SALT_BYTES = 16

/** 异步 scrypt（请求路径专用；不阻塞事件循环）。 */
const scryptAsync = promisify(scrypt)

/** 解析后的口令形态（只活在内存里，不序列化、不落盘）。 */
export type ResolvedPasscode =
  | { kind: 'plain'; passcode: string }
  | { kind: 'hash'; salt: Buffer; key: Buffer }

/** 口令校验器：`verify` 只返回布尔，不泄露任何配置细节。 */
export interface PasscodeVerifier {
  /** 提交的口令是否匹配（恒定时间比较；哈希模式异步派生）。 */
  verify(passcode: string): Promise<boolean>
}

function hexToBuffer(hex: string): Buffer | undefined {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/u.test(hex)) return undefined
  return Buffer.from(hex, 'hex')
}

/**
 * 解析 `scrypt$<hexSalt>$<hexKey>`。格式不合法时抛出可读中文错误（启动 fail-closed）。
 */
export function parsePasscodeHash(raw: string): ResolvedPasscode {
  const parts = raw.trim().split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    throw new Error('WEB_ACCESS_PASSCODE_HASH 格式无效：应为 scrypt$<hexSalt>$<hexKey>（可用 hashPasscodeScrypt 生成）')
  }
  const salt = hexToBuffer(parts[1] ?? '')
  const key = hexToBuffer(parts[2] ?? '')
  if (salt === undefined || salt.byteLength < 8 || key === undefined || key.byteLength < 16) {
    throw new Error('WEB_ACCESS_PASSCODE_HASH 内容无效：盐至少 8 字节、密钥至少 16 字节，且必须是十六进制')
  }
  return { kind: 'hash', salt, key }
}

function passcodeTooLongError(length: number): Error {
  return new Error(
    `WEB_ACCESS_PASSCODE 太长：最多 ${String(MAX_PASSCODE_LENGTH)} 个字符（当前 ${String(length)} 个）。`
    + '超过上限会导致「配置能写、登录却永远失败」，启动已中止；请缩短口令或改用哈希配置。',
  )
}

function passcodeTooShortError(length: number): Error {
  return new Error(
    `WEB_ACCESS_PASSCODE 太短：至少需要 ${String(MIN_PASSCODE_LENGTH)} 个字符（当前 ${String(length)} 个）。`
    + '为避免误把空口令当成已保护，启动已中止；请设置足够长的口令，或移除该变量以关闭登录页。',
  )
}

/**
 * 从环境配置解析访问口令；未配置返回 `undefined`（= 登录页整体不启用）。
 *
 * **关键区分**：变量不存在（`undefined`）＝未启用；变量存在但显式为空 / 纯空白
 * ＝用户明确想启用却配错了，必须 fail-closed 报错，绝不静默降级为「无口令」。
 *
 * 非法配置（空值 / 过短 / 过长 / 格式错 / 两者同时配置）直接抛错：由入口转成非零退出。
 */
export function resolvePasscodeConfig(env: NodeJS.ProcessEnv = process.env): ResolvedPasscode | undefined {
  const plainRaw = env.WEB_ACCESS_PASSCODE
  const hashRaw = env.WEB_ACCESS_PASSCODE_HASH
  const hasPlain = typeof plainRaw === 'string'
  const hasHash = typeof hashRaw === 'string'
  if (hasPlain && hasHash) {
    throw new Error('WEB_ACCESS_PASSCODE 与 WEB_ACCESS_PASSCODE_HASH 只能配置一个：请二选一后重启')
  }
  if (hasHash) {
    const trimmed = hashRaw.trim()
    if (trimmed.length === 0) {
      throw new Error(
        'WEB_ACCESS_PASSCODE_HASH 是空值：已配置该变量但内容为空，启动已中止；'
        + '请填入 scrypt$<hexSalt>$<hexKey>，或移除该变量以关闭登录页。',
      )
    }
    return parsePasscodeHash(trimmed)
  }
  if (!hasPlain) return undefined
  const trimmed = plainRaw.trim()
  if (trimmed.length === 0) {
    throw new Error(
      'WEB_ACCESS_PASSCODE 是空值：已配置该变量但口令为空（或只有空白），'
      + '为避免误把空口令当成已保护，启动已中止；请设置 8~256 个字符的口令，或移除该变量以关闭登录页。',
    )
  }
  if (trimmed.length < MIN_PASSCODE_LENGTH) throw passcodeTooShortError(trimmed.length)
  if (trimmed.length > MAX_PASSCODE_LENGTH) throw passcodeTooLongError(trimmed.length)
  return { kind: 'plain', passcode: trimmed }
}

/**
 * 生成 `scrypt$<hexSalt>$<hexKey>`，供脚本 / 测试把明文换成哈希后写入环境变量。
 *
 * `salt` 可注入以便测试可复现；生产缺省每次随机 16 字节。
 * 明文长度与登录校验保持同一口径（8~256），避免生成一个永远登不进的哈希。
 */
export function hashPasscodeScrypt(
  passcode: string,
  options: { salt?: Buffer; keyLength?: number } = {},
): string {
  if (typeof passcode !== 'string' || passcode.length === 0) {
    throw new Error('hashPasscodeScrypt 需要非空口令')
  }
  const normalized = passcode.trim()
  if (normalized.length < MIN_PASSCODE_LENGTH || normalized.length > MAX_PASSCODE_LENGTH) {
    throw new Error(`hashPasscodeScrypt 口令长度必须为 ${String(MIN_PASSCODE_LENGTH)}~${String(MAX_PASSCODE_LENGTH)} 个字符`)
  }
  const salt = options.salt ?? randomBytes(DEFAULT_SALT_BYTES)
  const keyLength = options.keyLength ?? DEFAULT_KEY_LENGTH
  if (salt.byteLength === 0 || !Number.isInteger(keyLength) || keyLength < 16) {
    throw new Error('hashPasscodeScrypt 参数无效：盐不能为空、密钥长度至少 16 字节')
  }
  const key = scryptSync(normalized, salt, keyLength)
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`
}

function submittedPasscodeInvalid(passcode: string): boolean {
  return typeof passcode !== 'string' || passcode.length === 0 || passcode.length > MAX_PASSCODE_INPUT_LENGTH
}

/**
 * 生成恒定时间校验器。
 *
 * - 明文：先做 SHA-256 成等长摘要，再 `timingSafeEqual`（不会因长度差异提前返回）。
 * - 哈希：异步 `scrypt` 派生同长密钥后 `timingSafeEqual`（不阻塞事件循环）。
 */
export function createPasscodeVerifier(resolved: ResolvedPasscode): PasscodeVerifier {
  if (resolved.kind === 'plain') {
    const expected = createHash('sha256').update(resolved.passcode, 'utf8').digest()
    return {
      async verify(passcode: string): Promise<boolean> {
        if (submittedPasscodeInvalid(passcode)) return false
        const actual = createHash('sha256').update(passcode, 'utf8').digest()
        return timingSafeEqual(actual, expected)
      },
    }
  }
  const { salt, key } = resolved
  return {
    async verify(passcode: string): Promise<boolean> {
      if (submittedPasscodeInvalid(passcode)) return false
      const actual = (await scryptAsync(passcode, salt, key.byteLength)) as Buffer
      return actual.byteLength === key.byteLength && timingSafeEqual(actual, key)
    },
  }
}
