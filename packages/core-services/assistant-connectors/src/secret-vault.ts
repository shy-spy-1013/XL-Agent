import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

function parseMasterKey(value: string | Buffer | null | undefined): Buffer | undefined {
  if (value == null || value === '') return undefined
  const key = Buffer.isBuffer(value) ? value
    : /^[\da-f]{64}$/iu.test(value) ? Buffer.from(value, 'hex')
    : /^[a-zA-Z0-9+/]{43}=$/u.test(value) ? Buffer.from(value, 'base64')
    : Buffer.from(value, 'utf8')
  if (key.length !== 32) throw new Error('邮箱凭证箱主密钥必须是 32 字节（可用 64 位十六进制或标准 Base64）。')
  return key
}

function secretMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.values(value).some(item => typeof item !== 'string')) {
    throw new Error('凭证格式错误')
  }
  return Object.assign(Object.create(null), value)
}

/** 主密钥从进程环境或账号装配层取得，不写入凭证 JSON。 */
export class ConnectorSecretVault {
  private readonly filePath: string
  readonly mode: 'encrypted' | 'protected_file'
  readonly #key: Buffer | undefined

  constructor(filePath: string, options: { masterKey?: string | Buffer | null } = {}) {
    this.filePath = filePath
    this.#key = parseMasterKey(options.masterKey === undefined ? process.env.XIAOLING_CONNECTOR_VAULT_KEY : options.masterKey)
    this.mode = this.#key ? 'encrypted' : 'protected_file'
    // 生产装配显式传入密钥，启动时也升级暂未使用的旧明文凭证。
    if (options.masterKey && this.#key && existsSync(filePath)) this.readAll()
  }

  private ensureSafeParent(): void {
    const parent = dirname(this.filePath)
    if (!existsSync(parent)) mkdirSync(parent, { recursive: true, mode: 0o700 })
    const stat = lstatSync(parent)
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('凭证箱目录异常（拒绝软链或非目录）')
    const file = lstatSync(this.filePath, { throwIfNoEntry: false })
    if (file && !file.isFile()) throw new Error('凭证文件异常（拒绝软链）')
  }

  private readAll(): Record<string, string> {
    this.ensureSafeParent()
    if (!existsSync(this.filePath)) return Object.create(null)
    let map: Record<string, string>
    let upgrade = false
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (raw && typeof raw === 'object' && ('version' in raw || 'authTag' in raw || 'ciphertext' in raw)) {
        if (raw.version !== 1 || !this.#key) throw new Error()
        const iv = Buffer.from(raw.iv, 'base64')
        const tag = Buffer.from(raw.authTag, 'base64')
        if (iv.length !== 12 || tag.length !== 16) throw new Error()
        const decipher = createDecipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 })
        decipher.setAuthTag(tag)
        const bytes = Buffer.concat([decipher.update(Buffer.from(raw.ciphertext, 'base64')), decipher.final()])
        map = secretMap(JSON.parse(bytes.toString('utf8')))
      } else {
        map = secretMap(raw)
        upgrade = Boolean(this.#key)
      }
    } catch {
      throw new Error('无法读取或解密邮箱凭证箱，请检查主密钥与文件完整性。原文件已保留。')
    }
    if (upgrade) this.writeAll(map)
    return map
  }

  private writeAll(map: Record<string, string>): void {
    this.ensureSafeParent()
    let json = JSON.stringify(map)
    if (this.#key) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
      const ciphertext = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()])
      json = JSON.stringify({ version: 1, iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') })
    }
    // 临时文件也用备份服务排除的 .key 后缀，避免崩溃残留被打包。
    const temp = `${this.filePath}.tmp-${randomUUID()}.key`
    try {
      writeFileSync(temp, json + '\n', { flag: 'wx', mode: 0o600, flush: true })
      renameSync(temp, this.filePath)
    } finally {
      if (existsSync(temp)) unlinkSync(temp)
    }
  }

  get(refKey: string): string | undefined {
    return this.readAll()[refKey] || undefined
  }

  has(refKey: string): boolean {
    return this.get(refKey) !== undefined
  }

  set(refKey: string, secretValue: string): void {
    const value = secretValue.trim()
    if (!value) throw new Error('授权码不能为空')
    const map = this.readAll()
    map[refKey] = value
    this.writeAll(map)
  }

  delete(refKey: string): void {
    const map = this.readAll()
    if (!(refKey in map)) return
    delete map[refKey]
    this.writeAll(map)
  }
}
