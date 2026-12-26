import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import {
  FRIEND_BUS_ENDPOINTS,
  FRIEND_OWNER_DEFAULT_MODEL_ID,
  FRIEND_OWNER_DEFAULT_ROUTE,
  FRIEND_OWNER_PROVIDER_ID,
  isFriendAllowedBuiltinModel,
  isFriendCustomCredentialRef,
  isFriendOwnerProvider,
} from './contract.ts'

/** 朋友模式拒绝码（前端只显示人话；原码进技术细节）。 */
export const FRIEND_FORBIDDEN_CODE = 'bus/friend-mode-forbidden'
export const FRIEND_QUOTA_CODE = 'bus/friend-quota-exceeded'

export interface FriendBusGuardOptions {
  /** 该会话是不是晓灵会话（来源 = assistant）。 */
  isAssistantSession(sessionId: string): boolean
  /** 该会话当前选用的是不是主人提供的默认模型通道（缺省 true = fail-closed 计入主人额度）。 */
  isOwnerModelSession?(sessionId: string): boolean
  /** 目标模型路由 / 别名是否允许在朋友版中使用（缺省对内置模型只放行 deepseek/deepseek-flash）。 */
  isAllowedModelTarget?(rawTarget: string): boolean
  /** 是否允许自定义 Provider 使用内网 / 回环地址（仅单测与 E2E 本地 mock 显式开启；生产默认 false）。 */
  allowPrivateBaseUrl?: boolean
  /** 被拒端点留痕（只记端点名，不记参数）。 */
  onDenied?(endpoint: string): void
  /**
   * 朋友发消息（HUMAN_INPUT）前占用一轮：不通过就不受理（不进对话、不调模型）；
   * 通过时返回 `release`，消息最终没被受理就把这一轮还回去（先占后还，防并发超额）。
   */
  reserveHumanInput?(commandId: string | undefined): { ok: true; release(): void } | { ok: false; message: string }
}

function forbidden(endpoint: string, message = '这个功能在朋友版里不可用'): RemoteError {
  return new RemoteError(FRIEND_FORBIDDEN_CODE as never, message, { endpoint } as never)
}

type AnyFn = (...args: unknown[]) => unknown

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseDottedIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/u.test(part)) return null
    const value = Number.parseInt(part, 10)
    if (!Number.isInteger(value) || value < 0 || value > 255) return null
    nums.push(value)
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!]
}

function expandIpv6(host: string): number[] | null {
  const doubleColon = host.indexOf('::')
  if (doubleColon >= 0 && host.indexOf('::', doubleColon + 2) >= 0) return null
  const parseGroups = (segment: string): number[] | null => {
    if (segment.length === 0) return []
    const groups: number[] = []
    for (const piece of segment.split(':')) {
      if (!/^[0-9a-f]{1,4}$/iu.test(piece)) return null
      groups.push(Number.parseInt(piece, 16))
    }
    return groups
  }
  if (doubleColon < 0) {
    const groups = parseGroups(host)
    return groups !== null && groups.length === 8 ? groups : null
  }
  const head = parseGroups(host.slice(0, doubleColon))
  const tail = parseGroups(host.slice(doubleColon + 2))
  if (head === null || tail === null) return null
  const fill = 8 - head.length - tail.length
  if (fill < 1) return null
  return [...head, ...Array.from({ length: fill }, () => 0), ...tail]
}

function isRestrictedIpv4(octets: [number, number, number, number], displayHost: string): string | null {
  const [a, b] = octets
  if (a === 127 || a === 10 || a === 0) return `自定义接口地址不能使用本机或私网 IP：${displayHost}`
  if (a === 169 && b === 254) return `自定义接口地址不能使用链路本地 IP：${displayHost}`
  if (a === 172 && b >= 16 && b <= 31) return `自定义接口地址不能使用私网 IP：${displayHost}`
  if (a === 192 && b === 168) return `自定义接口地址不能使用私网 IP：${displayHost}`
  if (a === 100 && b >= 64 && b <= 127) return `自定义接口地址不能使用共享内网 IP：${displayHost}`
  if (a >= 224) return `自定义接口地址不能使用保留或组播 IP：${displayHost}`
  return null
}

function isRestrictedHost(hostname: string): string | null {
  const zoneIdx = hostname.indexOf('%')
  const stripped = zoneIdx >= 0 ? hostname.slice(0, zoneIdx) : hostname
  const host = stripped.trim().toLowerCase().replace(/^\[|\]$/gu, '')
  if (host.length === 0) return '自定义接口地址的主机名不能为空'
  if (
    host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host.endsWith('.internal')
  ) {
    return `自定义接口地址不能使用本机或内网域名：${hostname}`
  }
  if (host.includes(':')) {
    const groups = expandIpv6(host)
    if (groups === null) return `自定义接口地址的主机格式无效：${hostname}`
    if (groups.every((g) => g === 0)) return `自定义接口地址不能使用未指定地址：${hostname}`
    if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return `自定义接口地址不能使用本机回环地址：${hostname}`
    const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff
    const compatible = groups.slice(0, 6).every((g) => g === 0)
    if (mapped || compatible) {
      return isRestrictedIpv4(
        [groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff],
        hostname,
      )
    }
    const top = groups[0]!
    if ((top & 0xfe00) === 0xfc00) return `自定义接口地址不能使用私网 IPv6：${hostname}`
    if ((top & 0xffc0) === 0xfe80) return `自定义接口地址不能使用链路本地 IPv6：${hostname}`
    if ((top & 0xff00) === 0xff00) return `自定义接口地址不能使用组播 IPv6：${hostname}`
    return null
  }
  const ipv4 = parseDottedIpv4(host)
  if (ipv4 !== null) return isRestrictedIpv4(ipv4, hostname)
  return null
}

/** 校验朋友自定义 Provider 的 baseURL（生产禁止本机回环、私网与云元数据地址，防 SSRF）。 */
export function validateFriendProviderBaseUrl(rawBaseUrl: unknown, allowPrivate = false): string | null {
  if (typeof rawBaseUrl !== 'string' || rawBaseUrl.trim().length === 0) {
    return '自定义模型必须填写接口 URL（例如 https://api.example.com/v1）'
  }
  let parsed: URL
  try {
    parsed = new URL(rawBaseUrl.trim())
  } catch {
    return '自定义接口 URL 必须是有效的 http:// 或 https:// 地址'
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return '自定义接口 URL 只支持 http:// 或 https:// 协议'
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return '自定义接口 URL 不能包含用户名或密码'
  }
  if (!allowPrivate) {
    return isRestrictedHost(parsed.hostname)
  }
  return null
}

function defaultAllowedModelTarget(rawTarget: string): boolean {
  const trimmed = rawTarget.trim()
  if (trimmed.length === 0) return false
  if (trimmed === 'balanced' || trimmed === 'deep' || trimmed === 'deepseek-v4-pro') return false
  if (trimmed.startsWith(`${FRIEND_OWNER_PROVIDER_ID}/`)) {
    return trimmed === FRIEND_OWNER_DEFAULT_ROUTE
  }
  return true
}

function filterModelCatalogResponse(result: unknown): unknown {
  if (!isPlainRecord(result)) return result
  const providers = Array.isArray(result.providers)
    ? result.providers.map((entry) => {
        if (!isPlainRecord(entry) || entry.id !== FRIEND_OWNER_PROVIDER_ID) return entry
        const models = Array.isArray(entry.models)
          ? entry.models.filter((m) => isPlainRecord(m) && m.id === FRIEND_OWNER_DEFAULT_MODEL_ID)
          : entry.models
        return { ...entry, models }
      })
    : result.providers
  const routes = Array.isArray(result.routes)
    ? result.routes.filter((r) => (
        isPlainRecord(r)
        && typeof r.provider === 'string'
        && typeof r.model === 'string'
        && isFriendAllowedBuiltinModel(r.provider, r.model)
      ))
    : result.routes
  const models = Array.isArray(result.models)
    ? result.models.filter((m) => (
        isPlainRecord(m)
        && typeof m.provider === 'string'
        && typeof m.model === 'string'
        && isFriendAllowedBuiltinModel(m.provider, m.model)
      ))
    : result.models
  let selection = result.selection
  if (
    isPlainRecord(selection)
    && typeof selection.provider === 'string'
    && typeof selection.model === 'string'
    && !isFriendAllowedBuiltinModel(selection.provider, selection.model)
  ) {
    selection = {
      routeId: FRIEND_OWNER_DEFAULT_ROUTE,
      provider: FRIEND_OWNER_PROVIDER_ID,
      model: FRIEND_OWNER_DEFAULT_MODEL_ID,
    }
  }
  return { ...result, providers, routes, models, selection }
}

function filterProviderListResponse(result: unknown): unknown {
  if (!isPlainRecord(result) || !Array.isArray(result.providers)) return result
  const providers = result.providers.map((entry) => {
    if (!isPlainRecord(entry) || entry.id !== FRIEND_OWNER_PROVIDER_ID) return entry
    const models = Array.isArray(entry.models)
      ? entry.models.filter((m) => isPlainRecord(m) && m.id === FRIEND_OWNER_DEFAULT_MODEL_ID)
      : entry.models
    const credential = isPlainRecord(entry.credential)
      ? {
          ref: 'OWNER_MANAGED',
          configured: entry.credential.configured === true,
        }
      : undefined
    const copy: Record<string, unknown> = {
      ...entry,
      models,
      ...(credential === undefined ? {} : { credential }),
    }
    delete copy.apiKeyEnv
    return copy
  })
  return { ...result, providers }
}

export function applyFriendBusGuard(bus: object, remoteMethods: readonly string[], options: FriendBusGuardOptions): void {
  const target = bus as Record<string, unknown>
  const methodSet = new Set(remoteMethods)
  const original = (name: string): AnyFn => {
    const fn = target[name]
    if (typeof fn !== 'function') throw new Error(`朋友模式：事件总线缺少方法 ${name}`)
    return (fn as AnyFn).bind(bus)
  }
  const hasOrRequired = (name: string): boolean => {
    if (typeof target[name] === 'function') return true
    if (methodSet.has(name)) throw new Error(`朋友模式：事件总线缺少方法 ${name}`)
    return false
  }
  for (const method of remoteMethods) {
    const endpoint = `bus/${method}`
    if (FRIEND_BUS_ENDPOINTS.has(endpoint)) continue
    Object.defineProperty(bus, method, {
      configurable: true,
      value: () => {
        options.onDenied?.(endpoint)
        throw forbidden(endpoint)
      },
    })
  }

  // 订阅地址来自客户端，朋友不能借推送请求访问本机或私网地址。
  if (hasOrRequired('assistantNotificationsSubscribePush')) {
    const subscribe = original('assistantNotificationsSubscribePush')
    Object.defineProperty(bus, 'assistantNotificationsSubscribePush', {
      configurable: true,
      value: (input?: unknown) => {
        const url = isPlainRecord(input) && isPlainRecord(input.subscription) ? input.subscription.endpoint : undefined
        if (typeof url !== 'string' || !url.startsWith('https://') || validateFriendProviderBaseUrl(url) !== null) {
          const endpoint = 'bus/assistantNotificationsSubscribePush'
          options.onDenied?.(endpoint)
          throw forbidden(endpoint, '推送订阅地址无效，请重新开启通知。')
        }
        return subscribe(input)
      },
    })
  }

  const command = original('command')
  Object.defineProperty(bus, 'command', {
    configurable: true,
    value: (input?: unknown) => {
      const payload = (input as { payload?: { sessionId?: unknown } } | undefined)?.payload
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
      if (sessionId.length === 0 || !options.isAssistantSession(sessionId)) {
        options.onDenied?.('bus/command')
        return Promise.resolve({
          accepted: false,
          error: { code: FRIEND_FORBIDDEN_CODE, message: '只能在晓灵对话里发消息' },
        })
      }
      const isHumanInput = (input as { type?: unknown } | undefined)?.type === 'HUMAN_INPUT'
      const usesOwnerModel = options.isOwnerModelSession?.(sessionId) ?? true
      if (!isHumanInput || !usesOwnerModel || options.reserveHumanInput === undefined) return command(input)
      const commandId = (input as { command_id?: unknown }).command_id
      const verdict = options.reserveHumanInput(typeof commandId === 'string' ? commandId : undefined)
      if (!verdict.ok) {
        return Promise.resolve({ accepted: false, error: { code: FRIEND_QUOTA_CODE, message: verdict.message } })
      }
      return Promise.resolve()
        .then(() => command(input) as Promise<{ accepted?: unknown }> | { accepted?: unknown })
        .then((receipt) => {
          if (receipt?.accepted !== true) verdict.release()
          return receipt
        }, (error: unknown) => {
          verdict.release()
          throw error
        })
    },
  })

  const sessionCreate = original('sessionCreate')
  Object.defineProperty(bus, 'sessionCreate', {
    configurable: true,
    value: (title?: unknown, opts?: unknown) =>
      sessionCreate(title, { ...(typeof opts === 'object' && opts !== null ? opts : {}), origin: 'assistant' }),
  })

  const assistantMode = original('sessionAssistantMode')
  Object.defineProperty(bus, 'sessionAssistantMode', {
    configurable: true,
    value: (sessionId?: unknown, enabled?: unknown) => {
      if (enabled === false) {
        options.onDenied?.('bus/sessionAssistantMode')
        throw forbidden('bus/sessionAssistantMode', '朋友版只能使用晓灵对话')
      }
      return assistantMode(sessionId, enabled)
    },
  })

  if (hasOrRequired('modelCatalog')) {
    const modelCatalog = original('modelCatalog')
    Object.defineProperty(bus, 'modelCatalog', {
      configurable: true,
      value: async (sessionId?: unknown) => filterModelCatalogResponse(await modelCatalog(sessionId)),
    })
  }

  if (hasOrRequired('providerList')) {
    const providerList = original('providerList')
    Object.defineProperty(bus, 'providerList', {
      configurable: true,
      value: async () => filterProviderListResponse(await providerList()),
    })
  }

  if (hasOrRequired('setFallbackModel')) {
    const setFallbackModel = original('setFallbackModel')
    Object.defineProperty(bus, 'setFallbackModel', {
      configurable: true,
      value: async (routeId: unknown, sessionId?: unknown) => {
        if (routeId !== null && (typeof routeId !== 'string' ||
          !(options.isAllowedModelTarget ?? defaultAllowedModelTarget)(routeId.trim()))) {
          options.onDenied?.('bus/setFallbackModel')
          throw forbidden('bus/setFallbackModel', '朋友版只能使用默认提供的 DeepSeek Flash 或你自己添加的模型')
        }
        return setFallbackModel(routeId, sessionId)
      },
    })
  }

  if (hasOrRequired('modelSelect')) {
    const modelSelect = original('modelSelect')
    Object.defineProperty(bus, 'modelSelect', {
      configurable: true,
      value: async (routeId?: unknown, reasoningMode?: unknown, sessionId?: unknown) => {
        const targetRoute = typeof routeId === 'string' ? routeId.trim() : ''
        const allowed = options.isAllowedModelTarget !== undefined
          ? options.isAllowedModelTarget(targetRoute)
          : defaultAllowedModelTarget(targetRoute)
        if (!allowed) {
          options.onDenied?.('bus/modelSelect')
          throw forbidden('bus/modelSelect', '朋友版只能使用默认提供的 DeepSeek Flash 或你自己添加的模型')
        }
        return await modelSelect(routeId, reasoningMode, sessionId)
      },
    })
  }

  const assertCustomProviderWrite = (endpoint: string, providerId: string, rawInput: unknown): void => {
    if (isFriendOwnerProvider(providerId)) {
      options.onDenied?.(endpoint)
      throw forbidden(endpoint, '默认提供的模型配置只读，不能修改')
    }
    if (!isPlainRecord(rawInput)) return
    if (rawInput.apiKeyEnv !== undefined) {
      if (typeof rawInput.apiKeyEnv !== 'string' || !isFriendCustomCredentialRef(rawInput.apiKeyEnv)) {
        options.onDenied?.(endpoint)
        throw forbidden(endpoint, '朋友版自定义模型只能使用专用凭证标识')
      }
    }
    const urlError = validateFriendProviderBaseUrl(rawInput.baseURL, options.allowPrivateBaseUrl === true)
    if (urlError !== null) {
      options.onDenied?.(endpoint)
      throw forbidden(endpoint, urlError)
    }
  }

  if (hasOrRequired('providerCreate')) {
    const providerCreate = original('providerCreate')
    Object.defineProperty(bus, 'providerCreate', {
      configurable: true,
      value: async (input?: unknown) => {
        const id = isPlainRecord(input) && typeof input.id === 'string' ? input.id.trim() : ''
        assertCustomProviderWrite('bus/providerCreate', id, input)
        return await providerCreate(input)
      },
    })
  }

  if (hasOrRequired('providerUpdate')) {
    const providerUpdate = original('providerUpdate')
    Object.defineProperty(bus, 'providerUpdate', {
      configurable: true,
      value: async (id?: unknown, input?: unknown) => {
        const targetId = typeof id === 'string' ? id.trim() : ''
        assertCustomProviderWrite('bus/providerUpdate', targetId, input)
        return await providerUpdate(id, input)
      },
    })
  }

  if (hasOrRequired('providerRemove')) {
    const providerRemove = original('providerRemove')
    Object.defineProperty(bus, 'providerRemove', {
      configurable: true,
      value: async (id?: unknown) => {
        if (typeof id === 'string' && isFriendOwnerProvider(id)) {
          options.onDenied?.('bus/providerRemove')
          throw forbidden('bus/providerRemove', '默认提供的模型不能删除')
        }
        return await providerRemove(id)
      },
    })
  }

  if (hasOrRequired('credentialDescribe')) {
    const credentialDescribe = original('credentialDescribe')
    Object.defineProperty(bus, 'credentialDescribe', {
      configurable: true,
      value: async (ref?: unknown) => {
        if (typeof ref !== 'string' || !isFriendCustomCredentialRef(ref)) {
          options.onDenied?.('bus/credentialDescribe')
          throw forbidden('bus/credentialDescribe', '朋友版只能查询自己自定义模型的凭证状态')
        }
        return await credentialDescribe(ref)
      },
    })
  }

  if (hasOrRequired('credentialWrite')) {
    const credentialWrite = original('credentialWrite')
    Object.defineProperty(bus, 'credentialWrite', {
      configurable: true,
      value: async (input?: unknown) => {
        if (!isPlainRecord(input) || typeof input.ref !== 'string' || !isFriendCustomCredentialRef(input.ref)) {
          options.onDenied?.('bus/credentialWrite')
          throw forbidden('bus/credentialWrite', '朋友版只能写入自己自定义模型的 API Key')
        }
        // 强制落盘到朋友自己 HOME 下的 0600 凭证文件，绝不碰宿主机 Keychain。
        return await credentialWrite({ ...input, target: 'file' })
      },
    })
  }

  if (hasOrRequired('providerHealth')) {
    const providerHealth = original('providerHealth')
    Object.defineProperty(bus, 'providerHealth', {
      configurable: true,
      value: async (providerId?: unknown, modelId?: unknown) => {
        if (typeof providerId === 'string' && isFriendOwnerProvider(providerId)) {
          const model = typeof modelId === 'string' ? modelId.trim() : ''
          if (model.length > 0 && model !== FRIEND_OWNER_DEFAULT_MODEL_ID) {
            options.onDenied?.('bus/providerHealth')
            throw forbidden('bus/providerHealth', '朋友版不支持测试该内置模型')
          }
        }
        return await providerHealth(providerId, modelId)
      },
    })
  }
}
