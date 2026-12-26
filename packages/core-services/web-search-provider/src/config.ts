import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'


export type SearchProviderId = 'duckduckgo' | 'deepseek' | 'bocha' | 'tavily'

export const SEARCH_PROVIDER_IDS: readonly SearchProviderId[] = ['duckduckgo', 'deepseek', 'bocha', 'tavily']

export const DEEPSEEK_SEARCH_API_KEY_ENV = 'DEEPSEEK_SEARCH_API_KEY'
export const DEEPSEEK_API_KEY_ENV = 'DEEPSEEK_API_KEY'
export const BOCHA_API_KEY_ENV = 'BOCHA_API_KEY'
export const TAVILY_API_KEY_ENV = 'TAVILY_API_KEY'

export interface SearchProviderConfig {
  provider: SearchProviderId
  deepseekApiKey: string | null
  bochaApiKey: string | null
  tavilyApiKey: string | null
}

export type SearchKeySource = 'env' | 'file' | 'shared' | 'none'

export interface SearchKeyStatus {
  configured: boolean
  source: SearchKeySource
  /** 形如 `sk-****1234`；未配置 = null。 */
  maskedHint: string | null
}

/** 前端 / 日志可安全消费的只读视图（**没有任何明文字段**）。 */
export interface SearchProviderPublicView {
  provider: SearchProviderId
  /** 实际生效引擎：所选引擎缺 Key 时回退 `duckduckgo`。 */
  effectiveProvider: SearchProviderId
  deepseek: SearchKeyStatus
  bocha: SearchKeyStatus
  tavily: SearchKeyStatus
}

export interface SearchProviderSaveInput {
  provider: SearchProviderId
  /** 空字符串 = 保持原 Key 不变；非空 = 校验后持久化。 */
  deepseekApiKey?: string
  bochaApiKey?: string
  tavilyApiKey?: string
}

export interface SearchProviderStoreOptions {
  /**
   * 配置文件绝对路径。缺省 / `null` = 进程内存降级（测试与无持久化组合零磁盘副作用）。
   * 生产入口传 `join(dirname(engine.db), 'search-provider.json')`。
   */
  filePath?: string | null
  /** 环境变量读取面（测试注入；缺省 `process.env`）。 */
  env?: Record<string, string | undefined>
  /** 可选外部凭证回退解析（如共享 `DEEPSEEK_API_KEY` 模型凭证）。 */
  fallbackKeyResolver?: (provider: 'deepseek' | 'bocha' | 'tavily') => { apiKey: string; source: 'env' | 'shared' } | null
  now?: () => number
}

interface PersistedSearchProviderFile {
  version: 1
  provider: SearchProviderId
  deepseekApiKey?: string
  bochaApiKey?: string
  tavilyApiKey?: string
  updatedAt?: number
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u
const MAX_KEY_LENGTH = 4_096

function isProviderId(value: unknown): value is SearchProviderId {
  return typeof value === 'string' && (SEARCH_PROVIDER_IDS as readonly string[]).includes(value)
}

/** 脱敏：保留前 3 位与末 4 位（短 Key 更严格，绝不泄漏中间段）。 */
export function maskSecret(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) return ''
  if (trimmed.length <= 8) return '****'
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`
}

/** 非空、无控制符、长度有界；返回规范化后的 Key 或抛错（错误文本绝不包含 Key 本身）。 */
export function validateApiKey(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new Error('API Key 不能为空')
  if (trimmed.length > MAX_KEY_LENGTH) throw new Error(`API Key 过长（>${MAX_KEY_LENGTH} 字符）`)
  if (CONTROL_CHARS.test(trimmed)) throw new Error('API Key 不能包含换行或控制字符')
  return trimmed
}

function readFile(filePath: string): PersistedSearchProviderFile | null {
  if (!existsSync(filePath)) return null
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Record<string, unknown>
    return {
      version: 1,
      provider: isProviderId(parsed.provider) ? parsed.provider : 'duckduckgo',
      ...(typeof parsed.deepseekApiKey === 'string' && parsed.deepseekApiKey.trim().length > 0
        ? { deepseekApiKey: parsed.deepseekApiKey.trim() }
        : {}),
      ...(typeof parsed.bochaApiKey === 'string' && parsed.bochaApiKey.trim().length > 0
        ? { bochaApiKey: parsed.bochaApiKey.trim() }
        : {}),
      ...(typeof parsed.tavilyApiKey === 'string' && parsed.tavilyApiKey.trim().length > 0
        ? { tavilyApiKey: parsed.tavilyApiKey.trim() }
        : {}),
      ...(typeof parsed.updatedAt === 'number' ? { updatedAt: parsed.updatedAt } : {}),
    }
  } catch {
    // 损坏的配置文件按「未配置」处理：搜索回退 DDG，绝不因此拖垮启动。
    return null
  }
}

/**
 * 搜索源配置存储：内存态 + 可选 0600 原子文件。
 *
 * 读面永远重新解析环境变量（改环境变量后下一次请求即生效），
 * 文件读取在构造时一次完成；保存时同步更新内存并落盘。
 */
export class SearchProviderStore {
  private readonly filePath: string | null
  private readonly env: Record<string, string | undefined>
  private readonly fallbackKeyResolver: SearchProviderStoreOptions['fallbackKeyResolver']
  private readonly now: () => number
  private memory: PersistedSearchProviderFile

  constructor(options: SearchProviderStoreOptions = {}) {
    this.filePath = options.filePath ?? null
    this.env = options.env ?? process.env
    this.fallbackKeyResolver = options.fallbackKeyResolver
    this.now = options.now ?? Date.now
    const loaded = this.filePath === null ? null : readFile(this.filePath)
    this.memory = loaded ?? { version: 1, provider: 'duckduckgo' }
  }

  /** 当前选中的引擎（未考虑 Key 是否可用）。 */
  get selectedProvider(): SearchProviderId {
    return this.memory.provider
  }

  /** 原始配置（仅进程内使用；**不得**直接返回给前端）。 */
  getConfig(): SearchProviderConfig {
    return {
      provider: this.memory.provider,
      deepseekApiKey: this.memory.deepseekApiKey ?? null,
      bochaApiKey: this.memory.bochaApiKey ?? null,
      tavilyApiKey: this.memory.tavilyApiKey ?? null,
    }
  }

  private envValue(name: string): string | null {
    const raw = this.env[name]
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    return trimmed.length > 0 ? trimmed : null
  }

  /** 单个引擎的有效 Key（专属 env > 文件 > 共享模型凭证/通用 DEEPSEEK_API_KEY env）与其来源。 */
  resolveKey(provider: 'deepseek' | 'bocha' | 'tavily'): { apiKey: string | null; source: SearchKeySource } {
    if (provider === 'deepseek') {
      const fromDedicatedEnv = this.envValue(DEEPSEEK_SEARCH_API_KEY_ENV)
      if (fromDedicatedEnv !== null) return { apiKey: fromDedicatedEnv, source: 'env' }
      const fromFile = this.memory.deepseekApiKey
      if (typeof fromFile === 'string' && fromFile.trim().length > 0) {
        return { apiKey: fromFile.trim(), source: 'file' }
      }
      const fromFallback = this.fallbackKeyResolver?.('deepseek')
      if (fromFallback !== null && fromFallback !== undefined && fromFallback.apiKey.trim().length > 0) {
        return { apiKey: fromFallback.apiKey.trim(), source: fromFallback.source }
      }
      const fromModelEnv = this.envValue(DEEPSEEK_API_KEY_ENV)
      if (fromModelEnv !== null) return { apiKey: fromModelEnv, source: 'env' }
      return { apiKey: null, source: 'none' }
    }
    const fromEnv = this.envValue(provider === 'bocha' ? BOCHA_API_KEY_ENV : TAVILY_API_KEY_ENV)
    if (fromEnv !== null) return { apiKey: fromEnv, source: 'env' }
    const fromFile = provider === 'bocha' ? this.memory.bochaApiKey : this.memory.tavilyApiKey
    if (typeof fromFile === 'string' && fromFile.trim().length > 0) {
      return { apiKey: fromFile.trim(), source: 'file' }
    }
    const fromFallback = this.fallbackKeyResolver?.(provider)
    if (fromFallback !== null && fromFallback !== undefined && fromFallback.apiKey.trim().length > 0) {
      return { apiKey: fromFallback.apiKey.trim(), source: fromFallback.source }
    }
    return { apiKey: null, source: 'none' }
  }

  /** 当前真正会走外部 API 的引擎；缺 Key 一律回退 DDG（零变化）。 */
  resolveActive(): { provider: SearchProviderId; apiKey: string | null; source: SearchKeySource } {
    const selected = this.memory.provider
    if (selected === 'duckduckgo') return { provider: 'duckduckgo', apiKey: null, source: 'none' }
    const resolved = this.resolveKey(selected)
    if (resolved.apiKey === null) return { provider: 'duckduckgo', apiKey: null, source: 'none' }
    return { provider: selected, apiKey: resolved.apiKey, source: resolved.source }
  }

  private statusOf(provider: 'deepseek' | 'bocha' | 'tavily'): SearchKeyStatus {
    const resolved = this.resolveKey(provider)
    return {
      configured: resolved.apiKey !== null,
      source: resolved.source,
      maskedHint: resolved.apiKey === null ? null : maskSecret(resolved.apiKey),
    }
  }

  /** 安全只读视图：不含任何明文 Key。 */
  getPublicView(): SearchProviderPublicView {
    const active = this.resolveActive()
    return {
      provider: this.memory.provider,
      effectiveProvider: active.provider,
      deepseek: this.statusOf('deepseek'),
      bocha: this.statusOf('bocha'),
      tavily: this.statusOf('tavily'),
    }
  }

  /**
   * 保存配置：`provider` 必须是四选一；Key 传空字符串 = 保持原 Key 不变。
   * 返回保存后的安全视图；写入失败抛错（调用方转成中文错误）。
   */
  save(input: SearchProviderSaveInput): SearchProviderPublicView {
    if (!isProviderId(input.provider)) throw new Error('搜索引擎只能是 DeepSeek / 博查 / Tavily / 默认免费搜索引擎')
    const next: PersistedSearchProviderFile = {
      version: 1,
      provider: input.provider,
      ...(this.memory.deepseekApiKey === undefined ? {} : { deepseekApiKey: this.memory.deepseekApiKey }),
      ...(this.memory.bochaApiKey === undefined ? {} : { bochaApiKey: this.memory.bochaApiKey }),
      ...(this.memory.tavilyApiKey === undefined ? {} : { tavilyApiKey: this.memory.tavilyApiKey }),
    }
    const deepseekInput = typeof input.deepseekApiKey === 'string' ? input.deepseekApiKey : ''
    if (deepseekInput.trim().length > 0) next.deepseekApiKey = validateApiKey(deepseekInput)
    const bochaInput = typeof input.bochaApiKey === 'string' ? input.bochaApiKey : ''
    if (bochaInput.trim().length > 0) next.bochaApiKey = validateApiKey(bochaInput)
    const tavilyInput = typeof input.tavilyApiKey === 'string' ? input.tavilyApiKey : ''
    if (tavilyInput.trim().length > 0) next.tavilyApiKey = validateApiKey(tavilyInput)
    next.updatedAt = this.now()
    this.persist(next)
    this.memory = next
    return this.getPublicView()
  }

  private persist(next: PersistedSearchProviderFile): void {
    if (this.filePath === null) return
    const directory = dirname(this.filePath)
    /**
     * 只给「新建的父目录」传 `mode: 0o700`（`mode` 只对本次创建的目录生效）。
     * 绝不对已存在的目录再 `chmod 0700`：数据库父目录可能是用户自定义路径，
     * 改它的权限属于越界副作用。配置文件自身的 0600 才是本模块该管的边界。
     */
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const temp = `${this.filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
    writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    chmodSync(temp, 0o600)
    renameSync(temp, this.filePath)
    chmodSync(this.filePath, 0o600)
  }
}
