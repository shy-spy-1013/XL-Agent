import { ASSISTANT_SESSION_ORIGIN, SESSION_SETTING_KEYS } from '@personal/event-bus/session-contract'
import { REMOTE_METHOD_NAMES } from '@personal/event-bus/service'
import {
  FRIEND_MODE_ENV,
  FRIEND_NAME_ENV,
  FRIEND_OWNER_DEFAULT_ROUTE,
  FRIEND_OWNER_PROVIDER_ID,
  FRIENDS_ADMIN_URL_ENV,
  installFriendMode,
  isFriendAllowedBuiltinModel,
  type FriendModeBusPort,
  type FriendTurnReservation,
} from '@personal/friend-mode'
import type { ModelPriceInfo } from '@personal/cost-metering'
import { MODEL_SELECTION_SETTING_KEY } from './policy-runtime.ts'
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

/**
 * 朋友本月消耗主人的额度（元）：只计主人默认提供的 `deepseek` 官方通道；
 * 朋友自己新增的自定义 Provider（`providerId !== 'deepseek'`）按 0 折算、不消耗主人额度
 * （朋友的总账本与「费用」页仍按正常单价统计所有模型）。
 */
export function friendReferenceSpentCny(cost: FriendCostPort): number | null {
  const reference = (modelId: string): ModelPriceInfo => cost.resolveModelPricing(FRIEND_OWNER_PROVIDER_ID, /pro/iu.test(modelId) ? 'deepseek-v4-pro' : 'deepseek-flash')
  return cost.getMonthlyBudgetStatus(undefined, (providerId, modelId) => {
    if (providerId !== FRIEND_OWNER_PROVIDER_ID) {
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
    const ownPriced = own.inputPerMtokUsd > 0 || own.outputPerMtokUsd > 0 || (own.inputPerMtokCny ?? 0) > 0 || (own.outputPerMtokCny ?? 0) > 0
    if (own.source === 'per_image' || ((own.source === 'official' || own.source === 'custom') && ownPriced)) return own
    const ref = reference(modelId)
    return ref.source === 'official' ? { ...ref, providerId, modelId } : own
  })?.spentCny ?? null
}

export const FRIEND_DEFAULT_ROUTE_ENV = 'AGENT_FRIEND_DEFAULT_ROUTE'

/**
 * 朋友模式下、默认会话还没选过模型时要播种的路由：
 * 默认固定为 `deepseek/deepseek-flash`；若显式传了合法 `AGENT_FRIEND_DEFAULT_ROUTE`
 * 且不是被禁用的内置模型则沿用，否则回退 `deepseek/deepseek-flash`。
 */
export function friendDefaultRouteToSeed(env: NodeJS.ProcessEnv, store: EngineStore, defaultSessionId: string): string | null {
  if (env[FRIEND_MODE_ENV] !== '1') return null
  try {
    if (getSessionSettingRecord(store, defaultSessionId, MODEL_SELECTION_SETTING_KEY) !== undefined) return null
  } catch {
    return null
  }
  const route = env[FRIEND_DEFAULT_ROUTE_ENV]?.trim() ?? ''
  if (/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/u.test(route)) {
    const slash = route.indexOf('/')
    const provider = route.slice(0, slash)
    const model = route.slice(slash + 1)
    if (isFriendAllowedBuiltinModel(provider, model)) return route
  }
  return FRIEND_OWNER_DEFAULT_ROUTE
}
