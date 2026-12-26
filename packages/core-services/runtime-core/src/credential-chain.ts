import { KEYCHAIN_SERVICE, createSecurityRunner, keychainStore, type KeychainStore } from '@personal/sandbox'
import { maskSecret } from './chat-io.ts'


/**
 * 来源层：
 * - `env`：真进程环境；
 * - `keychain`：启动时从 Keychain 注入 env 的值，或 Keychain 直读命中；
 * - `file`：旧凭证文件（`credentials.yaml`，最后来源）；
 * - `seam`：只有 `.env` 层（project-env / user-env）提供值。
 */
export type CredentialSource = 'file' | 'env' | 'keychain' | 'seam'

export interface ResolvedCredential {
  value: string
  source: CredentialSource
}

/** dsh credentials seam 的结构面（只取本模块需要的读方法；写方法可选）。 */
export interface CredentialSeamLike {
  resolve(ref: string): Promise<{ value: string; source: string } | undefined>
  describe(ref: string): Promise<{ configured: boolean; source?: string; writable: boolean }>
}

/** 写面：旧凭证文件（seam 管理的 0600 文件）与记录空间。 */
export interface WritableCredentialSeam extends CredentialSeamLike {
  set?(ref: string, value: string): Promise<void>
  unset?(ref: string): Promise<void>
  readRecord?(key: string): Promise<unknown>
  describeRecord?(key: string): Promise<unknown>
  listRecords?(): Promise<readonly unknown[]>
  modifyRecord?(key: string, mutate: (current: unknown) => Promise<unknown>): Promise<unknown>
  deleteRecord?(key: string): Promise<void>
}

export interface CredentialChainOptions {
  seam: CredentialSeamLike
  /** Keychain 读门面（默认不直读；测试 / 引擎入口注入真实实现）。 */
  keychain?: KeychainStore
  /** 环境来源（默认 process.env；测试传固定对象）。 */
  env?: NodeJS.ProcessEnv
  /** 已被 {@link hydrateCredentialFromKeychain} 注入的引用：来源标注为 keychain 而不是 env。 */
  hydrated?: Readonly<Record<string, CredentialSource>>
  /** 降级告警出口（默认写 stderr；测试可收集）。 */
  warn?: (message: string) => void
}

export interface CredentialChain {
  resolve(ref: string): Promise<ResolvedCredential | undefined>
  describe(ref: string): Promise<{ configured: boolean; source?: CredentialSource; masked?: string }>
}

function nonEmpty(value: string | null | undefined): value is string {
  return value !== undefined && value !== null && value.length > 0
}

/**
 * Keychain 读取结果。必须区分「读成功但没有值」与「读取失败」：
 * 前者说明网页侧已经清掉 / 换掉了引用，启动注入的 env 副本**不能再当权威值**；
 * 后者（锁定 / CLI 故障）只是暂时读不到，启动缓存仍可作为降级值继续服务。
 */
type KeychainRead = { ok: true; value: string | null } | { ok: false }

/** 受控的已知 JS 错误类名；不在这里的名字一律视为不可信标签。 */
const SAFE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'EvalError',
  'AbortError',
  'TimeoutError',
  'AggregateError',
  'DOMException',
])

/** 受控的系统 / 项目稳定码：Node/SQLite 系统码 + 项目命名空间。 */
const SAFE_ERROR_CODES: ReadonlyArray<RegExp> = [
  /^E[A-Z0-9_]{2,24}$/u,
  /^SQLITE_[A-Z0-9_]{1,32}$/u,
  /^EXIT_[A-Z0-9_]{1,36}$/u,
]

/**
 * 项目命名空间是**显式集合**（不再用宽泛正则放行任意 `xxx/yyy`）。
 * 段内也只允许小写字母 / 数字 / 连字符（点号 / 下划线 / 前导连字符一律视为不可信）。
 */
const SAFE_PROJECT_NAMESPACES: ReadonlySet<string> = new Set([
  'bus',
  'task',
  'inbox',
  'keychain',
  'auth',
  'sandbox',
  'vault',
  'mcp',
  'web',
  'guardrail',
  'control',
])
const SAFE_PROJECT_CODE = /^([a-z]+)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/u

function isSafeProjectCode(value: string): boolean {
  const match = SAFE_PROJECT_CODE.exec(value)
  if (match === null) return false
  const [, namespace, rest] = match
  return namespace !== undefined && rest !== undefined
    && SAFE_PROJECT_NAMESPACES.has(namespace)
    && rest.length <= 36
}

/** 是否是受控错误码；短伪密钥（如 `sk-exampleSecret123`）不属于任何受控形态。 */
function isSafeErrorCode(value: string): boolean {
  return SAFE_ERROR_CODES.some((pattern) => pattern.test(value)) || isSafeProjectCode(value)
}

/**
 * 错误的安全标签：只取**受控类名 / 稳定 code**。
 *
 * 为什么连 `error.message` 都不拼：Keychain CLI 的异常 message 常把命令输出整段带上，
 * 里面可能有密钥或用户正文；告警一旦写进 stderr / 诊断面板就无法撤回。固定文案 +
 * 引用名 + 错误类型已足够定位「读的是哪个 key、失败在哪类错误」。
 * name / code 也可能被注入，或本身就是一个短伪密钥（`sk-exampleSecret123`）；
 * 因此只放行受控枚举 / 系统码 / 项目命名空间，不合规统一回退 `UNKNOWN_ERROR`。
 */
export function safeErrorTag(error: unknown): string {
  if (error instanceof Error) {
    /**
     * 一次读取 `name` 并保存：恶意 / 伪装对象可以用 getter 让每次读取返回不同值，
     * 校验时拿到安全类名、拼输出时又变脸成密钥。读取一次后全程使用同一个局部值。
     */
    const name: unknown = error.name
    if (typeof name !== 'string' || !SAFE_ERROR_NAMES.has(name)) return 'UNKNOWN_ERROR'
    const rawCode = (error as { code?: unknown }).code
    // 非字符串 code（数字 / 对象）没有「泄漏字符串秘密」的风险，忽略它只保留类名。
    if (typeof rawCode !== 'string' || rawCode.length === 0) return name
    if (!isSafeErrorCode(rawCode)) return 'UNKNOWN_ERROR'
    return `${name}（code=${rawCode}）`
  }
  return typeof error
}

/** Keychain 读取失败的告警：固定安全文案 + 引用名 + 错误名/安全码，绝不拼异常原文。 */
function keychainWarning(ref: string, error: unknown): string {
  return `warning: Keychain 读取失败（${ref}），降级继续（错误类型：${safeErrorTag(error)}；不记录原始异常文本）`
}

function warnToStderr(message: string): void {
  process.stderr.write(`${message}\n`)
}

/** 真实 Keychain 门面（service 固定；测试用 `…test` 前缀另建）。 */
export function createEngineKeychain(service: string = KEYCHAIN_SERVICE): KeychainStore {
  return keychainStore(createSecurityRunner(), { service })
}

/**
 * 启动时把 Keychain 里的凭证注入进程环境（只补空缺，不覆盖已有 env）。
 *
 * 新优先级下 Keychain 高于旧文件，但请求路径（dsh seam）仍先读文件；注入 env 的作用是：
 * - 让后续 `createCredentialChain` 能按 **env > Keychain > 文件** 如实标注来源；
 * - 在集成者接入 {@link createEnvFirstCredentialsProvider} 之前，让 Keychain 值仍能通过
 *   env 层进入 dsh 的解析链（文件存在时属于降级期的已知边界，见模块头注释）。
 *
 * 返回来源：`env`（本来就有）/ `keychain`（已注入）/ `absent`（都没有或 Keychain 故障）。
 * Keychain 故障只 warn：引擎照常启动，后续请求按「未配置」失败，而不是启动即崩。
 */
export async function hydrateCredentialFromKeychain(
  ref: string,
  options: {
    keychain?: KeychainStore | null
    env?: NodeJS.ProcessEnv
    warn?: (message: string) => void
  } = {},
): Promise<'env' | 'keychain' | 'absent'> {
  const env = options.env ?? process.env
  const warn = options.warn ?? warnToStderr
  if (nonEmpty(env[ref])) return 'env'
  if (options.keychain === undefined || options.keychain === null) return 'absent'
  try {
    const value = await options.keychain.get(ref)
    if (value === null || value.length === 0) return 'absent'
    env[ref] = value
    return 'keychain'
  } catch (error) {
    warn(keychainWarning(ref, error))
    return 'absent'
  }
}

/** 一个已配置 Provider 的最小结构面（只取凭证引用名）。 */
export interface ConfiguredProviderRef {
  id: string
  apiKeyEnv?: string
}

export interface HydrateConfiguredProvidersResult {
  /** 去重后的引用名（按首次出现顺序）。 */
  refs: string[]
  /** 每个引用名的启动注入结果（env 已有 / 从 Keychain 注入 / 都没有）。 */
  sources: Record<string, 'env' | 'keychain' | 'absent'>
  /** 只保留实际从 Keychain 注入的引用（可直接给 `createCredentialChain({ hydrated })`）。 */
  hydrated: Record<string, CredentialSource>
}

export async function hydrateConfiguredProviderCredentials(
  providers: Iterable<ConfiguredProviderRef>,
  options: {
    keychain?: KeychainStore | null
    env?: NodeJS.ProcessEnv
    warn?: (message: string) => void
  } = {},
): Promise<HydrateConfiguredProvidersResult> {
  const env = options.env ?? process.env
  const warn = options.warn ?? warnToStderr
  const refs: string[] = []
  const seen = new Set<string>()
  for (const provider of providers) {
    const ref = provider.apiKeyEnv
    if (ref === undefined || ref.length === 0 || seen.has(ref)) continue
    seen.add(ref)
    refs.push(ref)
  }

  const sources: HydrateConfiguredProvidersResult['sources'] = {}
  const hydrated: Record<string, CredentialSource> = {}
  for (const ref of refs) {
    const source = await hydrateCredentialFromKeychain(ref, {
      ...(options.keychain === undefined ? {} : { keychain: options.keychain }),
      env,
      warn,
    })
    sources[ref] = source
    if (source === 'keychain') hydrated[ref] = 'keychain'
  }
  return { refs, sources, hydrated }
}

/**
 * 任意引用名的统一解析入口（`resolveCredential(apiKeyEnv)`）。
 *
 * 所有 Provider 的 `apiKeyEnv` 都走同一条链（env → Keychain → 文件 → `.env` 兜底）；
 * 不存在「DeepSeek 特殊路径」。每次调用都现读（Keychain / env 变更无需重启展示层）。
 */
export async function resolveCredential(
  apiKeyEnv: string,
  options: CredentialChainOptions,
): Promise<ResolvedCredential | undefined> {
  return await createCredentialChain(options).resolve(apiKeyEnv)
}

/** 把 dsh seam 的来源名映射到本模块的值域（文件与 `.env` 要分开，便于如实提示）。 */
function mapSeamSource(source: string): CredentialSource {
  if (source === 'file') return 'file'
  if (source === 'env') return 'env'
  return 'seam'
}

/**
 * 来源解析器：**返回的 value 与 source 都按 env > Keychain > 文件 > `.env` 的顺序**。
 * 任何一层抛错都不影响后续层；`describe` 只给来源与掩码。
 */
export function createCredentialChain(options: CredentialChainOptions): CredentialChain {
  const env = options.env ?? process.env
  const warn = options.warn ?? warnToStderr
  const hydrated = options.hydrated ?? {}

  const fromKeychain = async (ref: string): Promise<KeychainRead> => {
    if (options.keychain === undefined) return { ok: true, value: null }
    try {
      return { ok: true, value: await options.keychain.get(ref) }
    } catch (error) {
      warn(keychainWarning(ref, error))
      return { ok: false }
    }
  }

  /**
   * 启动注入的 env 只是 Keychain 的**缓存副本**：网页写入新 Key 后必须同步，
   * 否则 dsh 里仍按 env 读到的旧值会继续压住新 Key（同进程换 Key 不生效的病根）。
   * 只对 `hydrated` 标记的引用生效；用户进程启动前显式设置的 env 永不改写 / 删除。
   */
  const syncHydratedEnv = (ref: string, value: string | null): void => {
    if (hydrated[ref] !== 'keychain') return
    if (value === null) {
      delete env[ref]
      return
    }
    if (env[ref] !== value) env[ref] = value
  }

  const resolve = async (ref: string): Promise<ResolvedCredential | undefined> => {
    // 1. 进程环境：真 env 直接返回；启动注入的 Keychain 缓存则每次优先重读 Keychain。
    const envValue = env[ref]
    const hydratedCache = hydrated[ref] === 'keychain'
    let keychainRead: KeychainRead | undefined

    if (hydratedCache) {
      keychainRead = await fromKeychain(ref)
      if (keychainRead.ok && nonEmpty(keychainRead.value)) {
        // 网页改 Key 后同一次进程内立即生效，并把 env 副本同步成新值。
        syncHydratedEnv(ref, keychainRead.value)
        return { value: keychainRead.value, source: 'keychain' }
      }
      if (keychainRead.ok) {
        // Keychain 已无值：删掉旧缓存，继续按 Keychain > 文件 的真实来源解析。
        syncHydratedEnv(ref, null)
      } else if (nonEmpty(envValue)) {
        // Keychain 暂时不可读（锁定 / 故障）：启动缓存仍可降级使用，来源如实标 keychain。
        return { value: envValue, source: 'keychain' }
      }
    } else if (nonEmpty(envValue)) {
      // 用户进程启动前显式设置的 env：最高优先级，且不白读 Keychain。
      return { value: envValue, source: 'env' }
    }

    // 2. Keychain 直读（env 没有时的第二来源；旧文件不得再压住它）。
    if (keychainRead === undefined) keychainRead = await fromKeychain(ref)
    if (keychainRead.ok && nonEmpty(keychainRead.value)) {
      syncHydratedEnv(ref, keychainRead.value)
      return { value: keychainRead.value, source: 'keychain' }
    }

    // 3. 旧凭证文件 / `.env` 兜底（dsh seam 的读面）。文件存在时如实标 file（最后来源）。
    const seamHit = await options.seam.resolve(ref)
    if (seamHit !== undefined && seamHit.value.length > 0) {
      return { value: seamHit.value, source: mapSeamSource(seamHit.source) }
    }
    return undefined
  }

  return {
    resolve,

    async describe(ref) {
      const resolved = await resolve(ref)
      if (resolved === undefined) return { configured: false }
      return { configured: true, source: resolved.source, masked: maskSecret(resolved.value) }
    },
  }
}

/**
 * env 覆盖优先的 credentials seam（集成者用它在组合层替换 `dsh-credentials-local` 的读面）。
 *
 * 为什么需要它：`llm-pi-ai` 通过 `ctx.credentials.resolve(ref)` 取请求用 key；只改展示层
 * 会出现「页面说 env、请求用旧文件」的假象。本对象把读面按 `env > Keychain > 文件` 实现，
 * 写面（set / unset / record）原样委托给旧 seam，因此文件格式、锁、热重载语义都不变。
 *
 * 接入方式（集成者）：在 credentials 行所在的隔离作用域里 `ctx.provide('credentials', provider)`
 * 或由组合层替换读面；本 Lane 不修改 service.ts / chat-layers 主组合。
 * 可选方法缺失时调用会 fail loud（而不是静默假装成功）。
 */
export interface EnvFirstCredentialsProvider {
  resolve(ref: string): Promise<ResolvedCredential | undefined>
  describe(ref: string): Promise<{ configured: boolean; source?: CredentialSource; writable: boolean }>
  set(ref: string, value: string): Promise<void>
  unset(ref: string): Promise<void>
  readRecord(key: string): Promise<unknown>
  describeRecord(key: string): Promise<unknown>
  listRecords(): Promise<readonly unknown[]>
  modifyRecord(key: string, mutate: (current: unknown) => Promise<unknown>): Promise<unknown>
  deleteRecord(key: string): Promise<void>
}

export function createEnvFirstCredentialsProvider(
  options: CredentialChainOptions & { seam: WritableCredentialSeam },
): EnvFirstCredentialsProvider {
  const chain = createCredentialChain(options)
  const seam = options.seam
  const missing = (method: string): never => {
    throw new Error(`credentials seam 不支持 ${method}（旧凭证文件为只读组合）`)
  }
  return {
    resolve: (ref) => chain.resolve(ref),
    async describe(ref) {
      const resolved = await chain.resolve(ref)
      let writable = true
      try {
        writable = (await seam.describe(ref)).writable
      } catch {
        // describe 失败不影响读面；写面由 set 自己报错。
      }
      return resolved === undefined
        ? { configured: false, writable }
        : { configured: true, source: resolved.source, writable }
    },
    async set(ref, value) {
      if (seam.set === undefined) return missing('set')
      await seam.set(ref, value)
    },
    async unset(ref) {
      if (seam.unset === undefined) return missing('unset')
      await seam.unset(ref)
    },
    async readRecord(key) {
      if (seam.readRecord === undefined) return missing('readRecord')
      return await seam.readRecord(key)
    },
    async describeRecord(key) {
      if (seam.describeRecord === undefined) return missing('describeRecord')
      return await seam.describeRecord(key)
    },
    async listRecords() {
      if (seam.listRecords === undefined) return missing('listRecords')
      return await seam.listRecords()
    },
    async modifyRecord(key, mutate) {
      if (seam.modifyRecord === undefined) return missing('modifyRecord')
      return await seam.modifyRecord(key, mutate)
    },
    async deleteRecord(key) {
      if (seam.deleteRecord === undefined) return missing('deleteRecord')
      await seam.deleteRecord(key)
    },
  }
}
