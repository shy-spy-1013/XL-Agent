import { sanitizeCredentialStatus, sanitizeProviderView } from '@personal/event-bus/credential-command'
import {
  PROVIDER_ADMIN_ENDPOINTS,
  type CredentialDescribeResponse,
  type CredentialStatusView,
  type CredentialWriteInput,
  type CredentialWriteResponse,
  type ProviderAdminView,
  type ProviderInput,
  type ProviderListResponse,
  type ProviderMutationResponse,
  type ProviderRemoveResponse,
} from '@personal/event-bus/credential-contract'
import type { ProviderHealthView } from '@personal/event-bus/provider-contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'
import { redactSecretText, registerSecretDigests } from '../ui/secret-redaction.ts'


export interface ProviderAdminPort {
  list(): Promise<ProviderListResponse>
  create(input: ProviderInput): Promise<ProviderMutationResponse>
  update(id: string, input: ProviderInput): Promise<ProviderMutationResponse>
  remove(id: string): Promise<ProviderRemoveResponse>
  describeCredential(ref: string): Promise<CredentialDescribeResponse>
  writeCredential(input: CredentialWriteInput): Promise<CredentialWriteResponse>
  /** 真实健康事实（T01 探测；可选——老端口 / 单测端口没有它时页面回退模型目录灯）。 */
  health?(providerId: string, modelId?: string): Promise<ProviderHealthView>
}

function failure(error: unknown, fallback: string): Error {
  if (error instanceof Error) return error
  return new Error(`${fallback}：${String(error)}`)
}

/** 生产端口：一条 RPC 一个端点（端点名由契约文件固定）。 */
export function createRpcProviderAdminPort(): ProviderAdminPort {
  const call = async <T>(endpoint: string, args: Record<string, unknown> = {}): Promise<T> => {
    const outcome = await rpc<T>(endpoint, args)
    if (!outcome.ok) {
      const code = outcome.error?.code ?? `provider/http-${outcome.status}`
      const message = outcome.error?.message ?? `${endpoint} 失败（HTTP ${outcome.status}）`
      throw new Error(`${code}：${message}`)
    }
    return outcome.value
  }
  return {
    list: () => call<ProviderListResponse>(PROVIDER_ADMIN_ENDPOINTS.list),
    create: (input) => call<ProviderMutationResponse>(PROVIDER_ADMIN_ENDPOINTS.create, { input }),
    update: (id, input) => call<ProviderMutationResponse>(PROVIDER_ADMIN_ENDPOINTS.update, { id, input }),
    remove: (id) => call<ProviderRemoveResponse>(PROVIDER_ADMIN_ENDPOINTS.remove, { id }),
    describeCredential: (ref) => call<CredentialDescribeResponse>(PROVIDER_ADMIN_ENDPOINTS.credentialDescribe, { ref }),
    writeCredential: (input) => call<CredentialWriteResponse>(PROVIDER_ADMIN_ENDPOINTS.credentialWrite, {
      // 端点参数名是 `input`（typert gateway 按 descriptor 校验字段名）；明文只在这里出现一次。
      input: { ref: input.ref, secret: input.secret, target: input.target },
    }),
    health: (providerId, modelId) => call<ProviderHealthView>(PROVIDER_ADMIN_ENDPOINTS.health, {
      providerId,
      ...(modelId === undefined ? {} : { modelId }),
    }),
  }
}

let port: ProviderAdminPort = createRpcProviderAdminPort()

/** 测试 / 模块宿主注入端口；传 null 恢复默认 RPC 端口。 */
export function attachProviderAdminPort(next: ProviderAdminPort | null): void {
  port = next ?? createRpcProviderAdminPort()
}

export type ProviderNotice = { kind: 'ok' | 'error'; text: string }
export type ProviderBusy = 'list' | 'create' | 'update' | 'remove' | 'credential' | 'health' | null

export interface ProviderStore {
  providers: ProviderAdminView[] | null
  /** 引用名 → 凭证状态（只含 masked / source，不含值）。 */
  credentials: Record<string, CredentialStatusView>
  /**
   * providerId → **真实健康事实**（T01 探测：握手 + 小真实请求，带 checkedAt）。
   * 只有用户显式探测过的才有条目；页面没探测时回退模型目录灯（`providerHealthOf(catalog)`）。
   */
  health: Record<string, ProviderHealthView>
  capabilityPersistence: boolean
  capabilityNote: string | null
  loading: boolean
  error: { code: string; message: string } | null
  notice: ProviderNotice | null
  busy: ProviderBusy
  fetchProviders(): Promise<void>
  createProvider(input: ProviderInput): Promise<boolean>
  updateProvider(id: string, input: ProviderInput): Promise<boolean>
  removeProvider(id: string): Promise<boolean>
  describeCredential(ref: string): Promise<CredentialStatusView | null>
  writeCredential(input: CredentialWriteInput): Promise<boolean>
  /** 真实探测一个 Provider（可选 modelId；缺省 = 该 Provider 的第一个模型）。 */
  probeProviderHealth(providerId: string, modelId?: string): Promise<ProviderHealthView | null>
  setNotice(notice: ProviderNotice | null): void
  reset(): void
}

function statusesOf(providers: readonly ProviderAdminView[], current: Record<string, CredentialStatusView>): Record<string, CredentialStatusView> {
  const next = { ...current }
  for (const provider of providers) {
    if (provider.credential === undefined) continue
    next[provider.credential.ref] = sanitizeCredentialStatus(provider.credential, provider.credential.ref)
  }
  return next
}

function credentialsOfProviders(providers: readonly ProviderAdminView[]): Record<string, CredentialStatusView> {
  return statusesOf(providers, {})
}

export const useProviderStore = create<ProviderStore>((set, get) => ({
  providers: null,
  credentials: {},
  health: {},
  capabilityPersistence: true,
  capabilityNote: null,
  loading: false,
  error: null,
  notice: null,
  busy: null,

  async fetchProviders() {
    set({ loading: true })
    try {
      const value = await port.list()
      const providers = value.providers.map(sanitizeProviderView)
      set({
        providers,
        credentials: credentialsOfProviders(providers),
        capabilityPersistence: value.capabilityPersistence,
        capabilityNote: value.capabilityNote ?? null,
        error: null,
        loading: false,
      })
    } catch (error) {
      set({ loading: false, error: { code: 'provider/list-failed', message: failure(error, 'Provider 列表读取失败').message } })
    }
  },

  async createProvider(input) {
    if (get().busy !== null) return false
    set({ busy: 'create' })
    try {
      const result = await port.create(input)
      if (!result.ok) {
        set({ notice: { kind: 'error', text: `${result.error.code}：${result.error.message}` } })
        return false
      }
      const provider = sanitizeProviderView(result.provider)
      set({ notice: { kind: 'ok', text: `已新增 Provider ${provider.id}。新配置只影响之后启动的 Run。` } })
      await get().fetchProviders()
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: failure(error, 'Provider 新增失败').message } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async updateProvider(id, input) {
    if (get().busy !== null) return false
    set({ busy: 'update' })
    try {
      const result = await port.update(id, input)
      if (!result.ok) {
        set({ notice: { kind: 'error', text: `${result.error.code}：${result.error.message}` } })
        return false
      }
      const provider = sanitizeProviderView(result.provider)
      set({ notice: { kind: 'ok', text: `已保存 Provider ${provider.id}。活跃 Run 的 endpoint / 凭证引用不变。` } })
      await get().fetchProviders()
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: failure(error, 'Provider 更新失败').message } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async removeProvider(id) {
    if (get().busy !== null) return false
    set({ busy: 'remove' })
    try {
      const result = await port.remove(id)
      if (!result.ok) {
        set({ notice: { kind: 'error', text: `${result.error.code}：${result.error.message}` } })
        return false
      }
      set({ notice: { kind: 'ok', text: `已删除 Provider ${result.id}。删除只影响之后的 Run。` } })
      await get().fetchProviders()
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: failure(error, 'Provider 删除失败').message } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async describeCredential(ref) {
    try {
      const result = await port.describeCredential(ref)
      const credential = sanitizeCredentialStatus(result.credential, ref)
      set((state) => ({ credentials: { ...state.credentials, [ref]: credential } }))
      return credential
    } catch (error) {
      set({ notice: { kind: 'error', text: failure(error, '凭证状态读取失败').message } })
      return null
    }
  },

  async writeCredential(input) {
    if (get().busy !== null) return false
    set({ busy: 'credential' })
    registerSecretDigests([input.secret])
    try {
      // 明文只作为本次调用入参；返回后不再持有（notice / state 只有 masked）。
      const result = await port.writeCredential(input)
      if (!result.ok) {
        set({ notice: { kind: 'error', text: redactSecretText(`${result.error.code}：${result.error.message}`, [input.secret]) } })
        return false
      }
      const credential = sanitizeCredentialStatus(result.credential, input.ref)
      set((state) => ({
        credentials: { ...state.credentials, [credential.ref]: credential },
        notice: {
          kind: 'ok',
          text: `${credential.ref} 已写入${result.target === 'keychain' ? ' Keychain' : '旧凭证文件'}：`
            + `${credential.masked ?? '（已配置）'}（来源 ${credential.source ?? '未知'}）`
            + (result.note === undefined ? '' : `。${redactSecretText(result.note, [input.secret])}`),
        },
      }))
      return true
    } catch (error) {
      set({
        notice: {
          kind: 'error',
          text: redactSecretText(`凭证写入失败：${error instanceof Error ? error.message : String(error)}`, [input.secret]),
        },
      })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async probeProviderHealth(providerId, modelId) {
    if (port.health === undefined) {
      set({ notice: { kind: 'error', text: '当前服务端还没有真实健康探测端点（bus/providerHealth）' } })
      return null
    }
    if (get().busy !== null) return null
    set({ busy: 'health' })
    try {
      const health = await port.health(providerId, modelId)
      set((state) => ({
        health: { ...state.health, [providerId]: health },
        notice: {
          kind: health.status === 'ok' ? 'ok' : 'error',
          text: `${providerId}/${health.modelId}：${health.light === 'GREEN' ? '绿' : health.light === 'YELLOW' ? '黄' : '红'}`
            + `（${health.status}）${health.reason}`
            + ` · ${new Date(health.checkedAt).toLocaleTimeString()}`,
        },
      }))
      return health
    } catch (error) {
      set({ notice: { kind: 'error', text: failure(error, '健康探测失败').message } })
      return null
    } finally {
      set({ busy: null })
    }
  },

  setNotice(notice) {
    set({ notice })
  },

  reset() {
    set({
      providers: null,
      credentials: {},
      health: {},
      capabilityPersistence: true,
      capabilityNote: null,
      loading: false,
      error: null,
      notice: null,
      busy: null,
    })
  },
}))

/** 便捷选择器：某个引用名的凭证状态（只读，不含值）。 */
export function credentialStatusOf(state: ProviderStore, ref: string): CredentialStatusView | null {
  return state.credentials[ref] ?? null
}
