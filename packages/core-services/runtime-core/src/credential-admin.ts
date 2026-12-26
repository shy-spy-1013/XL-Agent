import { chmodSync, statSync } from 'node:fs'
import type { KeychainStore } from '@personal/sandbox'
import type { CredentialAdminPort } from '@personal/event-bus/credential-command'
import { CredentialAdminError } from '@personal/event-bus/credential-command'
import type {
  CredentialStatusView,
  CredentialWriteInput,
  ProviderAdminView,
  ProviderInput,
  ProviderModelView,
} from '@personal/event-bus/credential-contract'
import { BUILTIN_PROVIDERS, normalizeModelProviderConfig } from './model-config.ts'
import type { CredentialChain, WritableCredentialSeam } from './credential-chain.ts'


export interface ProviderEntryLike {
  id: string
  displayName?: string
  apiKeyEnv?: string
  baseURL?: string
  api?: string
  protocol?: string
  models: unknown[]
}

/** `ProviderRegistry` 的结构面（测试可用同形状的内存实现）。 */
export interface ProviderRegistryLike {
  table(): Readonly<Record<string, ProviderEntryLike>>
  add(raw: unknown): unknown
  update(id: string, patch: {
    displayName?: string
    apiKeyEnv?: string
    baseURL?: string
    api?: string
    models?: unknown
    protocol?: string
  }): unknown
  remove(id: string): unknown
}

export interface CredentialAdminDeps {
  registry: ProviderRegistryLike
  chain: CredentialChain
  keychain: KeychainStore
  /** 旧凭证文件的写面（dsh credentials seam 的 set；文件由它按 0600 原子写）。 */
  seam: WritableCredentialSeam
  /** 旧凭证文件路径（写入后复核权限；缺省不复核）。 */
  credentialsPath?: string
  /**
   * 能力字段持久化探测（默认用 model-config 的归一化函数只读探测）。
   * 测试 / 未来 T01 扩展后可注入；返回 false 时带能力字段的写入在落盘前被拒。
   */
  capabilityPersistence?: () => boolean | { supported: boolean; note?: string }
}

function nonEmpty(value: string | undefined): value is string {
  return value !== undefined && value.length > 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function entryOf(result: unknown): ProviderEntryLike | undefined {
  if (!isRecord(result)) return undefined
  const entry = result.entry
  return isRecord(entry) ? (entry as unknown as ProviderEntryLike) : undefined
}

function hasCapabilityFields(input: ProviderInput): boolean {
  return input.protocol !== undefined
    || input.models.some((model) => model.modalities !== undefined
      || model.contextWindow !== undefined
      || model.reasoningEfforts !== undefined)
}

function modelView(raw: unknown): ProviderModelView | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.length === 0) return null
  const name = typeof raw.name === 'string' && raw.name.length > 0 ? raw.name : undefined
  const reasoning = isRecord(raw.reasoning)
    ? Object.fromEntries(Object.entries(raw.reasoning).filter(([, effort]) => typeof effort === 'string' && effort.length > 0)) as ProviderModelView['reasoning']
    : undefined
  const modalities = Array.isArray(raw.modalities)
    ? raw.modalities.filter((value): value is 'text' | 'image' => value === 'text' || value === 'image')
    : undefined
  const contextWindow = typeof raw.contextWindow === 'number' && Number.isInteger(raw.contextWindow) && raw.contextWindow > 0
    ? raw.contextWindow
    : undefined
  const reasoningEfforts = Array.isArray(raw.reasoningEfforts)
    ? raw.reasoningEfforts.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : undefined
  return {
    id: raw.id,
    ...(name === undefined ? {} : { name }),
    ...(reasoning === undefined || Object.keys(reasoning).length === 0 ? {} : { reasoning }),
    ...(modalities === undefined || modalities.length === 0 ? {} : { modalities }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(reasoningEfforts === undefined || reasoningEfforts.length === 0 ? {} : { reasoningEfforts }),
  }
}

function viewOf(entry: ProviderEntryLike, builtin: boolean): ProviderAdminView {
  return {
    id: entry.id,
    ...(nonEmpty(entry.displayName) ? { displayName: entry.displayName } : {}),
    ...(nonEmpty(entry.apiKeyEnv) ? { apiKeyEnv: entry.apiKeyEnv } : {}),
    ...(nonEmpty(entry.baseURL) ? { baseURL: entry.baseURL } : {}),
    ...(nonEmpty(entry.api) ? { api: entry.api } : {}),
    ...(nonEmpty(entry.protocol) ? { protocol: entry.protocol } : {}),
    source: builtin ? 'builtin' : 'custom',
    models: entry.models.map(modelView).filter((model): model is ProviderModelView => model !== null),
  }
}

/** 只读探测：底层归一化是否保留能力字段（不写文件、不抛）。 */
export function detectCapabilityPersistence(): boolean {
  try {
    const normalized = normalizeModelProviderConfig({
      id: 'capability-probe',
      protocol: 'openai-completions',
      models: [{
        id: 'probe',
        modalities: ['text'],
        contextWindow: 1,
        reasoningEfforts: ['low'],
      }],
    }) as unknown as { protocol?: string; models: Array<Record<string, unknown>> }
    const model = normalized.models[0] ?? {}
    return normalized.protocol !== undefined
      && model.modalities !== undefined
      && model.contextWindow !== undefined
      && model.reasoningEfforts !== undefined
  } catch {
    return false
  }
}

/**
 * 写入前探测：底层归一化会丢字段时**不要先写再发现**——直接拒绝，providers.json 保持原样。
 * 这样「本次未保存」的提示才是真的。
 */
function assertCapabilitiesSupported(input: ProviderInput, supported: boolean): void {
  if (!hasCapabilityFields(input) || supported) return
  throw new CredentialAdminError(
    'provider/capability-unsupported',
    '当前 Provider 配置层还不能持久化能力字段（modalities / contextWindow / reasoningEfforts / protocol）：需要 model-config 数据契约扩展（T01/集成者），本次未保存',
  )
}

function assertCapabilitiesPreserved(input: ProviderInput, entry: ProviderEntryLike | undefined): void {
  if (entry === undefined || !hasCapabilityFields(input)) return
  const lost: string[] = []
  if (input.protocol !== undefined && entry.protocol === undefined) lost.push('provider.protocol')
  for (const model of input.models) {
    const stored = entry.models.find((candidate) => isRecord(candidate) && candidate.id === model.id)
    if (!isRecord(stored)) {
      lost.push(`models.${model.id}（条目缺失）`)
      continue
    }
    if (model.modalities !== undefined && stored.modalities === undefined) lost.push(`models.${model.id}.modalities`)
    if (model.contextWindow !== undefined && stored.contextWindow === undefined) lost.push(`models.${model.id}.contextWindow`)
    if (model.reasoningEfforts !== undefined && stored.reasoningEfforts === undefined) lost.push(`models.${model.id}.reasoningEfforts`)
  }
  if (lost.length > 0) {
    throw new CredentialAdminError(
      'provider/capability-unsupported',
      `当前 Provider 配置层还不能持久化能力字段（${lost.join('、')}）：需要 model-config 数据契约扩展（T01/集成者），本次未保存`,
    )
  }
}

function rawInputOf(input: ProviderInput): {
  id: string
  displayName?: string
  apiKeyEnv?: string
  baseURL?: string
  api?: string
  protocol?: string
  models: unknown[]
} {
  return {
    id: input.id,
    ...(input.displayName === undefined ? {} : { displayName: input.displayName }),
    ...(input.apiKeyEnv === undefined ? {} : { apiKeyEnv: input.apiKeyEnv }),
    ...(input.baseURL === undefined ? {} : { baseURL: input.baseURL }),
    ...(input.api === undefined ? {} : { api: input.api }),
    ...(input.protocol === undefined ? {} : { protocol: input.protocol }),
    models: input.models.map((model) => ({
      id: model.id,
      ...(model.name === undefined ? {} : { name: model.name }),
      ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
      ...(model.modalities === undefined ? {} : { modalities: model.modalities }),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.reasoningEfforts === undefined ? {} : { reasoningEfforts: model.reasoningEfforts }),
    })),
  }
}

export function createCredentialAdminPort(deps: CredentialAdminDeps): CredentialAdminPort {
  const capabilityOf = (): { supported: boolean; note?: string } => {
    const result = deps.capabilityPersistence?.() ?? detectCapabilityPersistence()
    return typeof result === 'boolean' ? { supported: result } : result
  }

  const credentialOf = async (ref: string | undefined): Promise<CredentialStatusView | undefined> => {
    if (!nonEmpty(ref)) return undefined
    const described = await deps.chain.describe(ref)
    return {
      ref,
      configured: described.configured,
      ...(described.source === undefined ? {} : { source: described.source }),
      ...(described.masked === undefined ? {} : { masked: described.masked }),
    }
  }

  const withCredential = async (entry: ProviderEntryLike, builtin: boolean): Promise<ProviderAdminView> => {
    const view = viewOf(entry, builtin)
    const credential = await credentialOf(entry.apiKeyEnv)
    return credential === undefined ? view : { ...view, credential }
  }

  const storedEntry = (id: string): ProviderEntryLike | undefined => {
    const entry = deps.registry.table()[id]
    return entry === undefined ? undefined : entry
  }

  const assertWritable = (id: string): void => {
    if (BUILTIN_PROVIDERS[id] !== undefined) {
      throw new CredentialAdminError('provider/builtin-readonly', `内置 provider ${id} 只读（不能编辑 / 删除）`)
    }
  }

  /** 判断是否为 Keychain 底层命令缺失（如 Linux 服务器无 /usr/bin/security）；不吞掉锁屏/鉴权等真实错误。 */
  const isKeychainUnavailableError = (error: unknown): boolean => {
    if (!(error instanceof Error)) return false
    const err = error as NodeJS.ErrnoException
    if (err.code === 'ENOENT') return true
    return /\bENOENT\b/u.test(error.message) && /security/u.test(error.message)
  }

  const writeToCredentialsFile = async (ref: string, secret: string): Promise<void> => {
    if (deps.seam.set === undefined) {
      throw new CredentialAdminError('credential/file-unwritable', '当前组合的凭证文件不可写（seam 未提供 set）')
    }
    await deps.seam.set(ref, secret)
    if (deps.credentialsPath !== undefined) {
      // 写后复核：凭证文件必须是属主可读写（0600），不允许只靠写入方自觉。
      try {
        const mode = statSync(deps.credentialsPath).mode & 0o777
        if (mode !== 0o600) chmodSync(deps.credentialsPath, 0o600)
        if ((statSync(deps.credentialsPath).mode & 0o077) !== 0) {
          throw new CredentialAdminError('credential/insecure-file', `凭证文件权限不是 0600（${deps.credentialsPath}）`)
        }
      } catch (error) {
        if (error instanceof CredentialAdminError) throw error
        throw new CredentialAdminError(
          'credential/insecure-file',
          `凭证文件写入后无法确认 0600 权限（${deps.credentialsPath}）：${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }

  return {
    async listProviders() {
      const table = deps.registry.table()
      const entries = Object.values(table).sort((left, right) => {
        const leftBuiltin = BUILTIN_PROVIDERS[left.id] === undefined ? 1 : 0
        const rightBuiltin = BUILTIN_PROVIDERS[right.id] === undefined ? 1 : 0
        return leftBuiltin - rightBuiltin || left.id.localeCompare(right.id)
      })
      return await Promise.all(entries.map((entry) => withCredential(entry, BUILTIN_PROVIDERS[entry.id] !== undefined)))
    },

    async createProvider(input) {
      if (BUILTIN_PROVIDERS[input.id] !== undefined) {
        throw new CredentialAdminError('provider/builtin-readonly', `内置 provider ${input.id} 已存在，不能新增`)
      }
      if (storedEntry(input.id) !== undefined) {
        throw new CredentialAdminError('provider/duplicate', `provider ${input.id} 已存在（改它用更新）`)
      }
      assertCapabilitiesSupported(input, capabilityOf().supported)
      deps.registry.add(rawInputOf(input))
      const entry = storedEntry(input.id)
      if (entry === undefined) throw new CredentialAdminError('provider/write-failed', `provider ${input.id} 写入后不可读`)
      assertCapabilitiesPreserved(input, entry)
      return await withCredential(entry, false)
    },

    async updateProvider(id, input) {
      assertWritable(id)
      assertCapabilitiesSupported(input, capabilityOf().supported)
      try {
        deps.registry.update(id, rawInputOf(input))
      } catch (error) {
        if (error instanceof Error && /不存在/u.test(error.message)) {
          throw new CredentialAdminError('provider/not-found', error.message)
        }
        throw error
      }
      const entry = storedEntry(id)
      if (entry === undefined) throw new CredentialAdminError('provider/write-failed', `provider ${id} 更新后不可读`)
      assertCapabilitiesPreserved(input, entry)
      return await withCredential(entry, false)
    },

    async removeProvider(id) {
      assertWritable(id)
      try {
        deps.registry.remove(id)
      } catch (error) {
        if (error instanceof Error && /不存在/u.test(error.message)) {
          throw new CredentialAdminError('provider/not-found', error.message)
        }
        throw error
      }
    },

    async describeCredential(ref) {
      const described = await deps.chain.describe(ref)
      return {
        ref,
        configured: described.configured,
        ...(described.source === undefined ? {} : { source: described.source }),
        ...(described.masked === undefined ? {} : { masked: described.masked }),
      }
    },

    async writeCredential(input: CredentialWriteInput) {
      let effectiveTarget: CredentialWriteInput['target'] = input.target
      let fellBackToFile = false

      if (input.target === 'keychain') {
        try {
          await deps.keychain.set(input.ref, input.secret)
        } catch (error) {
          if (!isKeychainUnavailableError(error)) throw error
          if (deps.seam.set === undefined) {
            throw new CredentialAdminError(
              'credential/file-unwritable',
              '当前系统未检测到 macOS Keychain，且凭证文件不可写（seam 未提供 set）',
            )
          }
          await writeToCredentialsFile(input.ref, input.secret)
          effectiveTarget = 'file'
          fellBackToFile = true
        }
      } else {
        await writeToCredentialsFile(input.ref, input.secret)
      }

      const described = await deps.chain.describe(input.ref)
      const credential: CredentialStatusView = {
        ref: input.ref,
        configured: described.configured,
        ...(described.source === undefined ? {} : { source: described.source }),
        ...(described.masked === undefined ? {} : { masked: described.masked }),
      }
      const note = fellBackToFile
        ? (described.source === 'env'
            ? '当前系统未检测到 macOS Keychain，已自动写入本机凭证文件（0600）；进程环境已有同名值，env 覆盖优先，当前来源仍是 env'
            : described.configured && described.source !== 'file'
              ? `当前系统未检测到 macOS Keychain，已自动写入本机凭证文件（0600），但当前来源是 ${described.source ?? '未知'}（env > Keychain > 文件），该值不会生效`
              : '当前系统未检测到 macOS Keychain，已自动保存至本机受限凭证文件（0600）')
        : effectiveTarget === 'file'
          ? (described.configured && described.source !== 'file'
              ? `写入的是旧凭证文件，但当前来源是 ${described.source ?? '未知'}（env > Keychain > 文件），该值不会生效`
              : undefined)
          : (described.source === 'env'
              ? '进程环境已有同名值：env 覆盖优先，当前来源仍是 env'
              : described.source === 'keychain'
                ? undefined
                : `已写入 Keychain，但当前来源是 ${described.source ?? '未配置'}`)
      return { credential, target: effectiveTarget, ...(note === undefined ? {} : { note }) }
    },

    capabilityPersistence() {
      const result = capabilityOf()
      if (result.supported) return { supported: true }
      return {
        supported: false,
        note: result.note ?? '当前 model-config 尚未扩展能力字段：modalities / contextWindow / reasoningEfforts / protocol 保存会被拒绝（不做静默丢弃）',
      }
    },
  }
}
