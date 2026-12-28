import {
  FRIEND_QUOTA_EXCEEDED_MESSAGE,
  FRIEND_TURNS_EXCEEDED_MESSAGE,
  isFriendAllowedBuiltinModel,
  isFriendOwnerProvider,
  type FriendStatusResponse,
} from './contract.ts'
import { applyFriendBusGuard, FRIEND_FORBIDDEN_CODE } from './guard.ts'
import { adjustFriendTurns, buildQuotaView, readFriendLimits, readFriendTurns } from './quota.ts'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

/** 事件总线需要的最小面（结构接缝，不依赖 event-bus 包的实现）。 */
export interface FriendModeBusPort {
  setFriendStatusProvider(provider: (() => FriendStatusResponse) | undefined): void
}

export interface InstallFriendModeDeps {
  bus: FriendModeBusPort
  remoteMethods: readonly string[]
  isAssistantSession(sessionId: string): boolean
  /** 该会话当前是否由主人付费（缺省 true）。 */
  isOwnerModelSession?(sessionId: string): boolean
  /** 流式请求实际使用的渠道是否由主人付费，兼容未提供判定的旧调用。 */
  isOwnerModelProvider?(providerId: string): boolean
  /** 目标模型路由 / 别名是否允许在朋友版中使用。 */
  isAllowedModelTarget?(rawTarget: string): boolean
  /** 是否允许自定义 Provider 使用内网 / 回环地址（测试 mock 用，生产默认 false）。 */
  allowPrivateBaseUrl?: boolean
  /** 本月（北京时间）已花金额（元）；读不到返回 null（按 0 计，但额度文件缺失仍 fail-closed）。 */
  getSpentCny(): number | null
  getLastActiveAt?(): number | null
  /** 引擎数据目录（`<HOME>/.agent_engine`），额度文件在这里。 */
  engineDir: string
  displayName: string | null
  /** 注册 `llm/stream` 中间件，返回注销函数。 */
  onLlmStream(handler: (options: unknown, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>): () => void
  now?(): number
  log?(line: string): void
}

/** 朋友模式的模型调用被额度闸门拦下时抛出的错误（消息即人话）。 */
export class FriendQuotaExceededError extends Error {
  constructor() {
    super(FRIEND_QUOTA_EXCEEDED_MESSAGE)
    this.name = 'FriendQuotaExceededError'
  }
}

/**
 * 装配朋友模式：端点默认拒绝 + 晓灵会话强制 + 月额度闸门（按模型通道分流）+ `bus/friendStatus`。
 * 返回卸载函数。只在朋友网关启动的引擎里调用（`AGENT_FRIEND_MODE=1`）。
 */
export type FriendTurnReservation = { ok: true; release(): void } | { ok: false; message: string }

/** 卸载函数 + 给 AI 任务用的「占一轮」入口。 */
export type FriendModeHandle = (() => void) & { reserveTurn(sessionId?: string): FriendTurnReservation }

export function installFriendMode(deps: InstallFriendModeDeps): FriendModeHandle {
  const now = deps.now ?? (() => Date.now())
  const quota = () => buildQuotaView(deps.getSpentCny() ?? 0, readFriendLimits(deps.engineDir), readFriendTurns(deps.engineDir, now()), now())
  /** 已占过轮数的 command_id（同 id 重发是幂等重放，不重复计）。 */
  const counted = new Set<string>()
  /**
   * 占用一轮：轮数或金额已用完 → 拒绝；否则立刻记一轮（同步读改写，同一进程内不会交错），
   * 返回把这一轮还回去的函数。朋友发消息、AI 任务（手动「现在执行」与到点执行）都走这里；
   * 若传入 `sessionId` 且该会话选用朋友自己的模型，则不占主人轮次与金额。
   */
  const reserveTurn = (sessionId?: string): FriendTurnReservation => {
    if (typeof sessionId === 'string' && sessionId.trim().length > 0 && deps.isOwnerModelSession?.(sessionId.trim()) === false) {
      return { ok: true, release: () => undefined }
    }
    const view = quota()
    if (view.capTurns !== null && view.usedTurns >= view.capTurns) return { ok: false, message: FRIEND_TURNS_EXCEEDED_MESSAGE }
    if (view.capCny !== null && view.spentCny >= view.capCny) return { ok: false, message: FRIEND_QUOTA_EXCEEDED_MESSAGE }
    try {
      adjustFriendTurns(deps.engineDir, now(), 1)
    } catch (error) {
      deps.log?.(`friend-mode: turn record failed: ${error instanceof Error ? error.message : String(error)}`)
      return { ok: false, message: '额度记录失败，请稍后再试' }
    }
    let released = false
    return {
      ok: true,
      release: () => {
        if (released) return
        released = true
        try {
          adjustFriendTurns(deps.engineDir, now(), -1)
        } catch {
          // 还不回去 = 多记一轮，对主人无害。
        }
      },
    }
  }
  applyFriendBusGuard(deps.bus, deps.remoteMethods, {
    isAssistantSession: deps.isAssistantSession,
    ...(deps.isOwnerModelSession === undefined ? {} : { isOwnerModelSession: deps.isOwnerModelSession }),
    ...(deps.isAllowedModelTarget === undefined ? {} : { isAllowedModelTarget: deps.isAllowedModelTarget }),
    ...(deps.allowPrivateBaseUrl === undefined ? {} : { allowPrivateBaseUrl: deps.allowPrivateBaseUrl }),
    onDenied: (endpoint) => deps.log?.(`friend-mode: denied ${endpoint}`),
    reserveHumanInput: (commandId) => {
      if (commandId !== undefined && counted.has(commandId)) return { ok: true, release: () => undefined }
      const reservation = reserveTurn()
      if (!reservation.ok || commandId === undefined) return reservation
      counted.add(commandId)
      if (counted.size > 500) counted.delete(counted.values().next().value as string)
      return {
        ok: true,
        release: () => {
          counted.delete(commandId)
          reservation.release()
        },
      }
    },
  })
  deps.bus.setFriendStatusProvider(() => {
    const status: FriendStatusResponse = {
      friendMode: true,
      displayName: deps.displayName,
      quota: quota(),
      adminUrl: null,
    }
    if (deps.getLastActiveAt) {
      const value = deps.getLastActiveAt()
      status.lastActiveAt = value !== null && Number.isFinite(value) && value > 0 ? Math.floor(value) : null
    }
    return status
  })
  /**
   * 拦截全部模型调用：
   * 1. 内置通道只允许 `deepseek/deepseek-flash`，禁止绕过前端偷调 `deepseek-v4-pro`；
   * 2. 主人付费渠道过月金额闸门（用完即停）；
   * 3. 朋友自己添加的自定义 Provider 直接放行，不占用主人金额额度。
   */
  const off = deps.onLlmStream((options, next) => {
    const opts = typeof options === 'object' && options !== null ? (options as { provider?: unknown; model?: unknown }) : undefined
    const provider = typeof opts?.provider === 'string' ? opts.provider.trim() : ''
    const model = typeof opts?.model === 'string' ? opts.model.trim() : ''
    if (isFriendOwnerProvider(provider) && model.length > 0 && !isFriendAllowedBuiltinModel(provider, model)) {
      deps.log?.(`friend-mode: denied model ${provider}/${model}`)
      throw new RemoteError(FRIEND_FORBIDDEN_CODE as never, '朋友版只能使用默认提供的 DeepSeek Flash 或你自己添加的模型', { endpoint: 'llm/stream' } as never)
    }
    const usesOwnerChannel = provider.length === 0 ||
      (deps.isOwnerModelProvider ? deps.isOwnerModelProvider(provider) : isFriendOwnerProvider(provider))
    if (usesOwnerChannel) {
      const view = quota()
      if (view.capCny !== null && view.spentCny >= view.capCny) {
        deps.log?.('friend-mode: quota exceeded, model call blocked')
        throw new FriendQuotaExceededError()
      }
    }
    return next()
  })
  return Object.assign(() => {
    off()
    deps.bus.setFriendStatusProvider(undefined)
  }, { reserveTurn })
}
