import { spawn } from 'node:child_process'

/**
 * macOS Keychain 包装（任务卡 §7.8 / A6 / D11）：`security` CLI + runner 注入。
 *
 * 为什么用 CLI 而不是 keytar 之类原生模块：本工程零第三方依赖优先，
 * `security` 是系统自带（/usr/bin/security），`add/find/delete-generic-password` 三件套
 * 足以覆盖「存 / 取 / 删 / 探活」；runner 注入让单测零 Keychain 依赖。
 *
 * 安全口径：
 * - service 固定 `com.personal.agent-engine`，account = 凭证引用名；
 * - 明文只出现在 `get()` 的返回值；`describe()` 只回掩码（复用 chat-io 的语义）；
 * - CLI 非零退出**结构化上抛**（code + stderr），由消费侧决定是否降级（D12）。
 */

export interface SecurityCommandResult {
  code: number
  stdout: string
  stderr: string
}

/** 注入点：跑一条 security 子命令（单测用假实现，生产用 {@link createSecurityRunner}）。 */
export type SecurityRunner = (args: readonly string[]) => Promise<SecurityCommandResult>

/** 引擎的 Keychain 命名空间（测试用独立 service，避免污染真实条目）。 */
export const KEYCHAIN_SERVICE = 'com.personal.agent-engine'

/** `security` 找不到条目时的退出码（errSecItemNotFound = 44）。 */
const SECURITY_ITEM_NOT_FOUND = 44

/** Keychain 操作失败：带上操作名、退出码与 stderr，消费侧据此决定降级。 */
export class KeychainError extends Error {
  readonly operation: string
  readonly code: number
  readonly stderr: string

  constructor(operation: string, code: number, stderr: string) {
    super(`Keychain ${operation} 失败（security 退出码 ${code}）：${stderr.trim() || '（无 stderr）'}`)
    this.name = 'KeychainError'
    this.operation = operation
    this.code = code
    this.stderr = stderr
  }
}

export interface KeychainStore {
  set(ref: string, secret: string): Promise<void>
  get(ref: string): Promise<string | null>
  delete(ref: string): Promise<void>
  describe(ref: string): Promise<{ exists: boolean; masked: string }>
}

export function maskSecret(value: string): string {
  if (value.length === 0) return ''
  if (value.length <= 8) return '****'
  const prefix = /^[a-z]{2}-/u.test(value) ? value.slice(0, 3) : ''
  return `${prefix}****${value.slice(-4)}`
}

/**
 * 生产 runner：/usr/bin/security，收集 stdout/stderr。
 * 用 spawn（argv 数组）而不是 exec：没有 shell 解析面。
 *
 * 默认 5 秒超时：Keychain 锁定 / 弹授权框时 `security` 可能一直等，
 * 超时后杀掉并返回失败，让消费侧走降级 warn——「不阻断引擎启动」（D12）必须是硬保证。
 */
export function createSecurityRunner(binary = '/usr/bin/security', options: { timeoutMs?: number } = {}): SecurityRunner {
  const timeoutMs = options.timeoutMs ?? 5000
  return async (args) =>
    await new Promise<SecurityCommandResult>((resolve, reject) => {
      const child = spawn(binary, [...args], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      let stderr = ''
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolve(
          timedOut
            ? { code: code ?? -1, stdout, stderr: `${stderr}\nsecurity 超时（${timeoutMs}ms）已被终止` }
            : { code: code ?? -1, stdout, stderr },
        )
      })
    })
}

export interface KeychainStoreOptions {
  /** Keychain service 名（默认 {@link KEYCHAIN_SERVICE}；测试传 `…test`）。 */
  service?: string
}

/**
 * Keychain 读写门面。所有方法只与注入的 runner 交互，不读环境、不读文件。
 */
export function keychainStore(runner: SecurityRunner, options: KeychainStoreOptions = {}): KeychainStore {
  const service = options.service ?? KEYCHAIN_SERVICE

  const find = async (ref: string): Promise<{ found: boolean; value: string | null }> => {
    const result = await runner(['find-generic-password', '-a', ref, '-s', service, '-w'])
    if (result.code === 0) return { found: true, value: result.stdout.replace(/\r?\n$/u, '') }
    if (result.code === SECURITY_ITEM_NOT_FOUND) return { found: false, value: null }
    throw new KeychainError('find', result.code, result.stderr)
  }

  return {
    async set(ref, secret) {
      // -U = 已存在则更新（幂等写入；否则第二次保存会撞 duplicate item）。
      const result = await runner(['add-generic-password', '-U', '-a', ref, '-s', service, '-w', secret])
      if (result.code !== 0) throw new KeychainError('set', result.code, result.stderr)
    },

    async get(ref) {
      return (await find(ref)).value
    },

    async delete(ref) {
      const result = await runner(['delete-generic-password', '-a', ref, '-s', service])
      if (result.code === 0 || result.code === SECURITY_ITEM_NOT_FOUND) return
      throw new KeychainError('delete', result.code, result.stderr)
    },

    async describe(ref) {
      const hit = await find(ref)
      return { exists: hit.found, masked: hit.value === null ? '' : maskSecret(hit.value) }
    },
  }
}
