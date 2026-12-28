import { ASSISTANT_SESSION_ORIGIN, SESSION_SETTING_KEYS } from '@personal/event-bus/session-contract'
import { REMOTE_METHOD_NAMES } from '@personal/event-bus/service'
import {
  FRIEND_MODE_ENV,
  FRIEND_NAME_ENV,
  FRIEND_OWNER_DEFAULT_MODEL_ID,
  FRIEND_OWNER_DEFAULT_ROUTE,
  FRIEND_OWNER_PROVIDER_ID,
  FRIENDS_ADMIN_URL_ENV,
  installFriendMode,
  isFriendAllowedBuiltinModel,
  type FriendModeBusPort,
  type FriendTurnReservation,
} from '@personal/friend-mode'
import { deepseekOfficialPrice, type ModelPriceInfo } from '@personal/cost-metering'
import { MODEL_SELECTION_SETTING_KEY, readModelSelection } from './policy-runtime.ts'
import { ENGINE_HOME, getSessionSettingRecord, type EngineStore } from '@personal/persistence'

function isAssistantSession(store: EngineStore, sessionId: string): boolean {
  return getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.origin)?.value === ASSISTANT_SESSION_ORIGIN
}

export function lastAssistantMessageTime(store: EngineStore): number | null {
  try {
    return store.lastHumanMessageTime((sid) => isAssistantSession(store, sid))
  } catch {
    return null
  }
}

export function wireFriendMode(input: {
  ctx: { on(event: 'llm/stream', handler: (options: unknown, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>): () => void }
  bus: FriendModeBusPort
  store: EngineStore
  getSpentCny(): number | null
  getLastActiveAt?(): number | null
  isOwnerModelSession?(sessionId: string): boolean
  isOwnerModelProvider?(providerId: string): boolean
  isAllowedModelTarget?(rawTarget: string): boolean
  allowPrivateBaseUrl?: boolean
  env?: NodeJS.ProcessEnv
  engineDir?: string
  log?(line: string): void
}): ((() => void) & { reserveTurn?(sessionId?: string): FriendTurnReservation }) | undefined {
  const env = input.env ?? process.env
  if (env[FRIEND_MODE_ENV] !== '1') {
    const adminUrl = (env[FRIENDS_ADMIN_URL_ENV] ?? '').trim()
    if (adminUrl.length === 0) return undefined
    input.bus.setFriendStatusProvider(() => ({ friendMode: false, displayName: null, quota: null, adminUrl }))
    return () => input.bus.setFriendStatusProvider(undefined)
  }
  const name = (env[FRIEND_NAME_ENV] ?? '').trim()
  return installFriendMode({
    bus: input.bus,
    remoteMethods: REMOTE_METHOD_NAMES,
    isAssistantSession: (sessionId) => isAssistantSession(input.store, sessionId),
    getLastActiveAt: input.getLastActiveAt ?? (() => lastAssistantMessageTime(input.store)),
    ...(input.isOwnerModelSession === undefined ? {} : { isOwnerModelSession: input.isOwnerModelSession }),
    ...(input.isOwnerModelProvider === undefined ? {} : { isOwnerModelProvider: input.isOwnerModelProvider }),
    ...(input.isAllowedModelTarget === undefined ? {} : { isAllowedModelTarget: input.isAllowedModelTarget }),
    ...(input.allowPrivateBaseUrl === undefined ? {} : { allowPrivateBaseUrl: input.allowPrivateBaseUrl }),
    getSpentCny: input.getSpentCny,
    engineDir: input.engineDir ?? ENGINE_HOME,
    displayName: name.length === 0 ? null : name,
    onLlmStream: (handler) => input.ctx.on('llm/stream', handler),
    ...(input.log === undefined ? {} : { log: input.log }),
  })
}

/** 费用核算的最小面（朋友额度折算用）。 */
export interface FriendCostPort {
  resolveModelPricing(providerId: string, modelId: string): ModelPriceInfo
  getMonthlyBudgetStatus(nowMs?: number, resolvePriceOverride?: (providerId: string, modelId: string) => ModelPriceInfo): { spentCny: number } | null
}

function hasPositivePrice(price: ModelPriceInfo): boolean {
  if (price.source === 'plan' || price.source === 'unpriced') return false
  if (price.source === 'per_image' && (price.perImageUsd ?? 0) > 0) return true
  return price.currency === 'CNY'
    ? (price.inputPerMtokCny ?? price.inputPerMtokUsd) > 0 || (price.outputPerMtokCny ?? price.outputPerMtokUsd) > 0
    : price.inputPerMtokUsd > 0 || price.outputPerMtokUsd > 0
}

/** 仅确认使用朋友专用凭证的渠道免扣，历史或未知渠道按自身单价或 DeepSeek 参考价折算。 */
export function friendReferenceSpentCny(cost: FriendCostPort, isFriendCustomProvider?: (providerId: string) => boolean): number | null {
  // 同一次月账聚合内，每个渠道只查一次配置。下一次重新判断，以反映新增和删除。
  const custom = new Map<string, boolean>()
  return cost.getMonthlyBudgetStatus(undefined, (providerId, modelId) => {
    if (!custom.has(providerId)) custom.set(providerId, isFriendCustomProvider?.(providerId) === true)
    if (custom.get(providerId)) {
      return {
        providerId,
        modelId,
        source: 'official',
        currency: 'CNY',
        inputPerMtokUsd: 0,
        outputPerMtokUsd: 0,
        cachedPerMtokUsd: 0,
        inputPerMtokCny: 0,
        outputPerMtokCny: 0,
        cachedPerMtokCny: 0,
      }
    }
    const own = cost.resolveModelPricing(providerId, modelId)
    if (hasPositivePrice(own)) return own
    const referenceId = /pro/iu.test(modelId) ? 'deepseek-v4-pro' : FRIEND_OWNER_DEFAULT_MODEL_ID
    const ref = cost.resolveModelPricing(FRIEND_OWNER_PROVIDER_ID, referenceId)
    // 参考模型自身也可能被配置为包月或零价，最后使用内置价。
    const price = hasPositivePrice(ref) ? ref : deepseekOfficialPrice(FRIEND_OWNER_PROVIDER_ID, referenceId) ?? ref
    return { ...price, providerId, modelId }
  })?.spentCny ?? null
}

export const FRIEND_DEFAULT_ROUTE_ENV = 'AGENT_FRIEND_DEFAULT_ROUTE'

/**
 * 旧调用保留已选模型。提供校验时，将失效的历史选择迁回默认 Flash。
 */
export function friendDefaultRouteToSeed(
  env: NodeJS.ProcessEnv,
  store: EngineStore,
  sessionId: string,
  isAllowedSelection?: (selection: { routeId: string; provider: string; model: string }) => boolean,
): string | null {
  if (env[FRIEND_MODE_ENV] !== '1') return null
  try {
    if (getSessionSettingRecord(store, sessionId, MODEL_SELECTION_SETTING_KEY) !== undefined) {
      if (!isAllowedSelection) return null
      const existing = readModelSelection(store, sessionId)
      return existing && isAllowedSelection(existing) ? null : FRIEND_OWNER_DEFAULT_ROUTE
    }
  } catch {
    return null
  }
  const route = env[FRIEND_DEFAULT_ROUTE_ENV]?.trim() ?? ''
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/u.test(route)) {
    const slash = route.indexOf('/')
    const provider = route.slice(0, slash)
    const model = route.slice(slash + 1)
    if (isFriendAllowedBuiltinModel(provider, model) && (!isAllowedSelection || isAllowedSelection({ routeId: route, provider, model }))) return route
  }
  return FRIEND_OWNER_DEFAULT_ROUTE
}
