import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { engineHome } from './chat-layers.ts'
import {
  BUILTIN_PROVIDERS,
  mergeProviderTables,
  normalizeModelProviderConfig,
  validateModelProviderConfig,
  type ModelProviderConfig,
  type ModelProviderTable,
} from './model-config.ts'


export const PROVIDERS_FILE_VERSION = 1

/** 引擎私有目录下的 provider 配置文件（与凭证 / MCP / delegate 同目录）。 */
export function defaultProvidersPath(): string {
  return join(engineHome(), 'providers.json')
}

interface ProvidersFile {
  version: number
  providers: Record<string, ModelProviderConfig>
}

function emptyFile(): ProvidersFile {
  return { version: PROVIDERS_FILE_VERSION, providers: {} }
}

export class ProviderRegistry {
  readonly path: string

  private readonly now: () => number

  constructor(options: { path?: string; now?: () => number } = {}) {
    this.path = options.path ?? defaultProvidersPath()
    this.now = options.now ?? Date.now
  }

  /** 自定义 provider（未合并内置；文件不存在 = 空表）。形状非法 fail loud。 */
  readCustom(): ModelProviderTable {
    if (!existsSync(this.path)) return {}
    // 权限纠正（修单 P3-7）：用户手建 / 旧版本留下的 0644 文件在读取时就收紧到 0600
    // （文件里是 provider 端点与凭证引用名，不是 key，但仍按引擎私有配置对待）。
    try {
      if ((statSync(this.path).mode & 0o777) !== 0o600) chmodSync(this.path, 0o600)
    } catch {
      // 只读文件系统 / 非属主：保持现状，不阻断读取。
    }
    let text: string
    try {
      text = readFileSync(this.path, 'utf8')
    } catch (error) {
      throw new Error(`provider 配置读取失败（${this.path}）：${error instanceof Error ? error.message : String(error)}`)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      throw new Error(`provider 配置不是合法 JSON（${this.path}）：${error instanceof Error ? error.message : String(error)}`)
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error(`provider 配置必须是对象（${this.path}）`)
    }
    const version = (parsed as { version?: unknown }).version
    if (version !== undefined && version !== PROVIDERS_FILE_VERSION) {
      throw new Error(
        `provider 配置版本 ${JSON.stringify(version)} 不受支持（本引擎支持 ${PROVIDERS_FILE_VERSION}；${this.path}）`,
      )
    }
    const providers = (parsed as { providers?: unknown }).providers
    if (providers === undefined) return {}
    if (typeof providers !== 'object' || providers === null || Array.isArray(providers)) {
      throw new Error(`provider 配置的 providers 必须是对象（${this.path}）`)
    }
    const table: Record<string, ModelProviderConfig> = {}
    for (const [id, entry] of Object.entries(providers as Record<string, unknown>)) {
      const errors: string[] = []
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        errors.push(`providers.${id} 必须是对象`)
      } else if ((entry as { id?: unknown }).id !== id) {
        errors.push(`providers.${id}.id 必须与键名一致`)
      } else {
        errors.push(...validateModelProviderConfig(entry, `providers.${id}`))
      }
      if (errors.length > 0) throw new Error(`provider 配置不合法（${this.path}）：${errors.join('；')}`)
      table[id] = normalizeModelProviderConfig(entry)
    }
    return Object.freeze(table)
  }

  /** 一次筛除不再允许的自定义渠道，内容不变时不重写文件。 */
  pruneCustom(keep: (id: string, entry: ModelProviderConfig) => boolean): string[] {
    const custom = { ...this.readCustom() }
    const removed: string[] = []
    for (const [id, entry] of Object.entries(custom)) {
      if (keep(id, entry)) continue
      delete custom[id]
      removed.push(id)
    }
    if (removed.length > 0) this.write(custom)
    return removed
  }

  /** 内置 + 自定义（自定义不得覆盖内置 id）。 */
  table(): ModelProviderTable {
    const custom = this.readCustom()
    for (const id of Object.keys(custom)) {
      if (BUILTIN_PROVIDERS[id] !== undefined) {
        throw new Error(`provider 配置不能覆盖内置 provider ${JSON.stringify(id)}（${this.path}）`)
      }
    }
    return mergeProviderTables(BUILTIN_PROVIDERS, custom)
  }

  /** 全量清单（内置在前，自定义按 id 排序）。 */
  list(): ModelProviderConfig[] {
    const table = this.table()
    const custom = Object.keys(table).filter((id) => BUILTIN_PROVIDERS[id] === undefined).sort()
    return [...Object.keys(BUILTIN_PROVIDERS).map((id) => table[id]!), ...custom.map((id) => table[id]!)]
  }

  /** 新增（重复 id → fail loud，不静默覆盖）。 */
  add(raw: unknown): { created: true; entry: ModelProviderConfig } {
    const errors = validateModelProviderConfig(raw)
    if (errors.length > 0) throw new Error(`provider 条目不合法（${errors.length} 处）：${errors.join('；')}`)
    const entry = normalizeModelProviderConfig(raw)
    if (BUILTIN_PROVIDERS[entry.id] !== undefined) {
      throw new Error(`内置 provider ${entry.id} 已存在，不能新增（要改模型清单请编辑 provider 配置文件的 build 版本）`)
    }
    const custom = { ...this.readCustom() }
    if (custom[entry.id] !== undefined) throw new Error(`provider ${entry.id} 已存在（改它用 /provider update）`)
    custom[entry.id] = entry
    this.write(custom)
    return { created: true, entry }
  }

  /** 更新（只允许改非身份字段；未知 provider → fail loud）。 */
  update(id: string, patch: {
    displayName?: string
    apiKeyEnv?: string
    baseURL?: string
    api?: string
    protocol?: string
    models?: unknown
  }): { entry: ModelProviderConfig } {
    if (BUILTIN_PROVIDERS[id] !== undefined) throw new Error(`内置 provider ${id} 只读（不通过 /provider 改）`)
    const custom = { ...this.readCustom() }
    const existing = custom[id]
    if (existing === undefined) throw new Error(`provider ${id} 不存在（新增用 /provider add）`)
    // 协议两写法（api 旧别名 / protocol 规范名）在更新时保持同步：
    // 只传一个就把两个都改成同一个值，避免「改了 api 但旧 protocol 还在」被判不一致；
    // 两个都传且不一致 → 原样交给校验 fail loud（不替用户选）。
    const protocolPatch = patch.protocol ?? patch.api
    const protocolFields = patch.api !== undefined && patch.protocol !== undefined
      ? { api: patch.api, protocol: patch.protocol }
      : protocolPatch === undefined
        ? {}
        : { api: protocolPatch, protocol: protocolPatch }
    const merged = {
      ...existing,
      ...(patch.displayName === undefined ? {} : { displayName: patch.displayName }),
      ...(patch.apiKeyEnv === undefined ? {} : { apiKeyEnv: patch.apiKeyEnv }),
      ...(patch.baseURL === undefined ? {} : { baseURL: patch.baseURL }),
      ...protocolFields,
      ...(patch.models === undefined ? {} : { models: patch.models }),
    }
    const errors = validateModelProviderConfig(merged)
    if (errors.length > 0) throw new Error(`provider 条目不合法（${errors.length} 处）：${errors.join('；')}`)
    const entry = normalizeModelProviderConfig(merged)
    custom[id] = entry
    this.write(custom)
    return { entry }
  }

  /** 删除（内置只读；不存在 → 明确报错，不假装删了）。 */
  remove(id: string): { removed: true; id: string } {
    if (BUILTIN_PROVIDERS[id] !== undefined) throw new Error(`内置 provider ${id} 只读（不能删除）`)
    const custom = { ...this.readCustom() }
    if (custom[id] === undefined) throw new Error(`provider ${id} 不存在`)
    delete custom[id]
    this.write(custom)
    return { removed: true, id }
  }

  private write(providers: Record<string, ModelProviderConfig>): void {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 })
    const payload: ProvidersFile = { version: PROVIDERS_FILE_VERSION, providers }
    const text = `${JSON.stringify(payload, null, 2)}\n`
    const tmp = `${this.path}.tmp-${process.pid}-${this.now()}`
    writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 })
    // 已存在的 tmp 文件不会被 writeFileSync 改权限，显式收紧后再换入。
    chmodSync(tmp, 0o600)
    renameSync(tmp, this.path)
    try {
      chmodSync(this.path, 0o600)
    } catch {
      // 非属主 / 只读文件系统：写入已成功，权限收紧失败不把成功报成失败。
    }
  }
}
