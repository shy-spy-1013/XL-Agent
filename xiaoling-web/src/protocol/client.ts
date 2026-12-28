import type { AssistantChannelsRpcPort } from '@personal/assistant-channels/contract'
import type { HumanInputReplyTo } from '@personal/event-bus/reply-quote'
import {
  newCommandId,
  SCHEMA_VERSION,
  sessionIdOf,
  type CommandReceipt,
  type FollowFrame,
  type ProtocolInfo,
  type SnapshotFrame,
} from '@personal/event-bus/envelope'
import { decodeServerFrame, encodeClientFrame, type MuxError } from './mux.ts'
import { getDeviceIdentity } from '../lib/device-identity.ts'
import { probeAuth, rpc } from './rpc.ts'
import type { KnowledgeRef } from '@personal/event-bus/vault-contract'


export type ConnectionStatus =
  | { kind: 'idle' }
  | { kind: 'connecting'; attempt: number }
  | { kind: 'live' }
  | { kind: 'reconnecting'; attempt: number; delayMs: number }
  | { kind: 'offline'; attempt: number }
  | { kind: 'auth-failed' }
  /**
   * `bus/protocol` 声明的 schema 版本与本前端不一致：拒绝渲染未知数据。
   * 与 `auth-failed` 一样是「需要人介入」的终止态；手动重试可以重新探测（服务端升级后）。
   */
  | { kind: 'incompatible'; detail: string }
  | { kind: 'stopped' }

/**
 * 协议兼容判定（纯函数，单独可测）：只认 `bus/protocol` 公告的 `schemaVersion`。
 * 缺失/不一致都拒绝——宁可显示「协议不兼容」，也不把未知形状灌进消息视图。
 */
export function checkProtocolCompatibility(
  protocol: { schemaVersion?: unknown },
): { ok: true } | { ok: false; detail: string } {
  if (typeof protocol.schemaVersion !== 'string' || protocol.schemaVersion.length === 0) {
    return { ok: false, detail: `bus/protocol 没有给出有效的 schemaVersion（前端支持 ${SCHEMA_VERSION}）` }
  }
  if (protocol.schemaVersion !== SCHEMA_VERSION) {
    return {
      ok: false,
      detail: `服务端 schemaVersion=${protocol.schemaVersion}，前端支持 ${SCHEMA_VERSION}：请刷新/升级后再用`,
    }
  }
  return { ok: true }
}

export interface ChatClientHandlers {
  onStatus(status: ConnectionStatus): void
  /** 快照：容器整体重置消息视图。`topic` 是这一帧所属主题（旧主题的迟到帧据此丢弃）。 */
  onSnapshot(frame: SnapshotFrame, topic: string): void
  /** 持久事件帧 / 瞬态帧。`topic` 语义同 onSnapshot。 */
  onFollowFrame(frame: FollowFrame, topic: string): void
  /** mux 层的 error 帧（流级失败，如主题不存在）。 */
  onStreamError(error: MuxError): void
}

export type SubmitOutcome =
  | { kind: 'accepted' }
  | { kind: 'rejected'; code: string; message: string }
  | { kind: 'offline' }
  | { kind: 'aborted' }
  | { kind: 'failed'; code: string; message: string }

/**
 * USER_INTERRUPT 的回执（P2 修单）：必须区分「真的打断了」与「本来就没有活跃轮」——
 * 两种情况都是 accepted，但给用户的提示不同（旧实现一律说「已请求打断」）。
 */
export type InterruptOutcome =
  | { kind: 'accepted'; interrupted: boolean; message: string }
  | { kind: 'rejected'; code: string; message: string }
  | { kind: 'offline' }

export type StatusListener = (status: ConnectionStatus) => void

/** 退避基数与上限（任务卡：0.5s 起 ×2 上限 8s）。 */
const BACKOFF_BASE_MS = 500
const BACKOFF_MAX_MS = 8000

export class ChatClient {
  private readonly handlers: ChatClientHandlers
  private readonly statusListeners = new Set<StatusListener>()
  private socket: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private status: ConnectionStatus = { kind: 'idle' }
  private attempt = 0
  private everLive = false
  private stopped = false
  private topic: string | undefined
  private streamCounter = 0
  /** 当前活跃的 follow 流；切主题时先 cancel 它，旧流后续帧按 streamId 丢弃。 */
  private activeStreamId: string | undefined
  /** streamId → topic（帧定向校验的依据；服务端不新造协议版本）。 */
  private readonly streamTopics = new Map<string, string>()
  /** 在途命令 / 拉取：切会话时全部 abort（契约 §2.2 第 2 步）。 */
  private readonly inFlight = new Set<AbortController>()
  /** 归档会话只读：提交被拒，避免向只读会话写消息。 */
  private archived = false
  /** 每次 tryConnect 自增；异步结果回来时比对，丢弃过期分支。 */
  private generation = 0
  /** 连接建立流程在途（鉴权探针 / 协议发现 / 建 socket）：重试点击不得叠加。 */
  private connecting = false

  constructor(handlers: ChatClientHandlers) {
    this.handlers = handlers
    window.addEventListener('offline', this.onOffline)
    window.addEventListener('online', this.onOnline)
  }

  getStatus(): ConnectionStatus {
    return this.status
  }

  getTopic(): string | undefined {
    return this.topic
  }

  /** 当前主题对应的会话 id（提交 / 打断载荷的定向字段）。 */
  getSessionId(): string | undefined {
    return this.topic === undefined ? undefined : sessionIdOf(this.topic)
  }

  /** 切到另一个会话主题：停旧流 → abort 在途 → 新 follow（快照 + 增量）。返回是否受理。 */
  switchTopic(topic: string): boolean {
    if (this.stopped) return false
    if (sessionIdOf(topic) === undefined) return false
    if (this.topic === topic && this.activeStreamId !== undefined && this.socket !== null) return true
    this.abortInFlight()
    this.topic = topic
    const socket = this.socket
    if (socket !== null && socket.readyState === 1) {
      this.openFollowStream(socket, topic)
    }
    // 未连接 / 重连中：记录目标主题，重连拿到新快照时自然是该会话。
    return true
  }

  /** 归档会话只读标记（切换会话时由 session-store 设置）。 */
  setArchived(archived: boolean): void {
    this.archived = archived
  }

  isArchived(): boolean {
    return this.archived
  }

  /** 中止所有在途命令（切会话 / 停用时调用；不改变连接状态）。 */
  abortInFlight(): void {
    for (const controller of this.inFlight) {
      try {
        controller.abort()
      } catch {
        // 已经中止过。
      }
    }
    this.inFlight.clear()
  }

  /** 只停当前 follow 流（切会话第 2 步），不改变目标主题；下一条 switchTopic 再开新流。 */
  stopFollow(): void {
    const socket = this.socket
    const streamId = this.activeStreamId
    if (socket !== null && streamId !== undefined && socket.readyState === 1) {
      try {
        socket.send(encodeClientFrame({ type: 'cancel', streamId }))
      } catch {
        // socket 即将关闭：旧流由连接关闭统一收尾。
      }
    }
    if (streamId !== undefined) this.streamTopics.delete(streamId)
    this.activeStreamId = undefined
  }

  onStatusChange(listener: StatusListener): () => void {
    this.statusListeners.add(listener)
    listener(this.status)
    return () => {
      this.statusListeners.delete(listener)
    }
  }

  /** 首次连接（鉴权探针 → 协议发现 → 开 WS → open bus/follow）。 */
  start(): void {
    void this.tryConnect()
  }

  /** 手动重试（鉴权提示页 / 状态条上的「重试」按钮）。 */
  reconnectNow(): void {
    if (this.stopped) return
    // 在途重试幂等：鉴权探针 / 协议发现 / 建 socket 未结束时，重复点击直接忽略，
    // 不叠加第二条探测链（按钮可见 ≠ 允许多条连接并存）。
    if (this.connecting) return
    this.attempt = 0
    this.clearTimer()
    this.dropSocket()
    // 鉴权失败 / 协议不兼容是终止态：手动重试必须能真正重新探测（否则按钮是假的）。
    if (this.status.kind === 'auth-failed' || this.status.kind === 'incompatible') {
      this.status = { kind: 'idle' }
    }
    void this.tryConnect()
  }

  /** 缺口 / 流错误时的强制重连：同样走一次干净的 close → 新快照。 */
  forceReconnect(): void {
    this.reconnectNow()
  }

  /** 提交 HUMAN_INPUT；回执只作 UI 反馈，真正的语义结果走事件流。 */
  async submit(
    text: string,
    attachments?: readonly Record<string, unknown>[],
    signal?: AbortSignal,
    knowledgeRefs?: readonly KnowledgeRef[],
    replyTo?: HumanInputReplyTo,
  ): Promise<SubmitOutcome> {
    if (this.status.kind !== 'live') return { kind: 'offline' }
    if (this.archived) {
      return { kind: 'rejected', code: 'session/archived', message: '归档会话只读：先恢复会话再发送' }
    }
    const sessionId = this.getSessionId()
    const identity = getDeviceIdentity()
    const command = {
      command_id: newCommandId(),
      type: 'HUMAN_INPUT' as const,
      payload: {
        text,
        ...(replyTo ? { replyTo } : {}),
        ...(attachments === undefined || attachments.length === 0 ? {} : { attachments }),
        ...(knowledgeRefs === undefined || knowledgeRefs.length === 0 ? {} : { knowledgeRefs }),
        ...(sessionId === undefined ? {} : { sessionId }),
        originDeviceId: identity.deviceId,
        originChannel: identity.channel,
      },
    }
    return this.dispatch(command, signal)
  }

  async interrupt(signal?: AbortSignal): Promise<InterruptOutcome> {
    if (this.status.kind !== 'live') return { kind: 'offline' }
    const sessionId = this.getSessionId()
    return this.sendInterrupt(sessionId === undefined ? {} : { sessionId }, signal)
  }

  private async sendInterrupt(payload: Record<string, unknown>, signal?: AbortSignal): Promise<InterruptOutcome> {
    const command = { command_id: newCommandId(), type: 'USER_INTERRUPT' as const, payload }
    try {
      const outcome = await this.callWithSignal<CommandReceipt>('bus/command', { command }, signal)
      if (!outcome.ok) {
        return {
          kind: 'rejected',
          code: outcome.error?.code ?? `bus/command-http-${outcome.status}`,
          message: outcome.error?.message ?? `命令请求失败（HTTP ${outcome.status}）`,
        }
      }
      const receipt = outcome.value
      if (receipt === undefined) return { kind: 'rejected', code: 'bus/command-empty', message: '命令回执为空' }
      if (!receipt.accepted) return { kind: 'rejected', code: receipt.error.code, message: receipt.error.message }
      const result = (receipt.result ?? {}) as { interrupted?: unknown; message?: unknown }
      return {
        kind: 'accepted',
        interrupted: result.interrupted === true,
        message: typeof result.message === 'string' && result.message.length > 0
          ? result.message
          : result.interrupted === true ? '已请求打断当前一轮' : '当前没有运行中的任务',
      }
    } catch {
      return { kind: 'offline' }
    }
  }

  private async dispatch(
    command: {
      command_id: string
      type: 'HUMAN_INPUT'
      payload: Record<string, unknown>
    },
    signal?: AbortSignal,
  ): Promise<SubmitOutcome> {
    try {
      const outcome = await this.callWithSignal<CommandReceipt>('bus/command', { command }, signal)
      if (!outcome.ok) {
        return {
          kind: 'failed',
          code: outcome.error?.code ?? `bus/command-http-${outcome.status}`,
          message: outcome.error?.message ?? `命令请求失败（HTTP ${outcome.status}）`,
        }
      }
      const receipt = outcome.value
      if (receipt === undefined) return { kind: 'failed', code: 'bus/command-empty', message: '命令回执为空' }
      if (receipt.accepted) return { kind: 'accepted' }
      return { kind: 'rejected', code: receipt.error.code, message: receipt.error.message }
    } catch (error) {
      if (isAbortError(error) || signal?.aborted === true) return { kind: 'aborted' }
      return { kind: 'offline' }
    }
  }

  /** rpc + 在途登记：切会话时 `abortInFlight()` 能真正取消这条请求。 */
  private async callWithSignal<T>(
    endpoint: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<typeof rpc<T>>>> {
    signal?.throwIfAborted()
    const controller = new AbortController()
    const abort = (): void => {
      controller.abort()
    }
    signal?.addEventListener('abort', abort, { once: true })
    this.inFlight.add(controller)
    try {
      return await rpc<T>(endpoint, args, { signal: controller.signal })
    } finally {
      signal?.removeEventListener('abort', abort)
      this.inFlight.delete(controller)
    }
  }

  stop(): void {
    this.stopped = true
    this.abortInFlight()
    this.clearTimer()
    this.dropSocket()
    window.removeEventListener('offline', this.onOffline)
    window.removeEventListener('online', this.onOnline)
    this.setStatus({ kind: 'stopped' })
  }

  private readonly onOffline = (): void => {
    if (this.stopped) return
    this.dropSocket()
    this.setStatus({ kind: 'offline', attempt: this.attempt })
  }

  private readonly onOnline = (): void => {
    const kind = this.status.kind
    if (this.stopped || kind === 'live' || kind === 'auth-failed') return
    this.attempt = 0
    this.clearTimer()
    void this.tryConnect()
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status
    this.handlers.onStatus(status)
    for (const listener of this.statusListeners) listener(status)
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  /** 丢弃当前 socket 且不让它的 close 触发重连（由调用方决定下一步）。 */
  private dropSocket(): void {
    const socket = this.socket
    if (socket === null) return
    this.socket = null
    this.activeStreamId = undefined
    this.streamTopics.clear()
    socket.onopen = null
    socket.onmessage = null
    socket.onerror = null
    socket.onclose = null
    try {
      socket.close()
    } catch {
      // 已经关掉就无所谓。
    }
  }

  private async tryConnect(): Promise<void> {
    if (this.stopped || this.status.kind === 'auth-failed') return
    // 同一时刻只允许一条连接建立流程（start / 重试 / online 事件可能重叠）。
    if (this.connecting) return
    this.connecting = true
    try {
      const generation = ++this.generation
      this.attempt += 1
      this.setStatus(this.everLive
        ? { kind: 'reconnecting', attempt: this.attempt, delayMs: 0 }
        : { kind: 'connecting', attempt: this.attempt })

      const auth = await probeAuth()
      if (generation !== this.generation || this.stopped) return
      if (auth === 'unauthorized') {
        this.setStatus({ kind: 'auth-failed' })
        return
      }
      if (auth === 'unreachable') {
        this.scheduleRetry()
        return
      }

      if (this.topic === undefined) {
        const discovered = await this.discoverProtocol(generation)
        if (!discovered) return
      }
      if (generation !== this.generation || this.stopped) return
      this.openSocket()
    } finally {
      this.connecting = false
    }
  }

  private async discoverProtocol(generation: number): Promise<boolean> {
    try {
      const outcome = await rpc<ProtocolInfo>('bus/protocol')
      if (generation !== this.generation) return false
      if (!outcome.ok) {
        if (outcome.status === 401 || outcome.status === 403) {
          this.setStatus({ kind: 'auth-failed' })
          return false
        }
        this.scheduleRetry()
        return false
      }
      const protocol = outcome.value
      if (protocol === undefined || typeof protocol.defaultTopic !== 'string') {
        this.handlers.onStreamError({ code: 'bus/protocol-invalid', message: 'bus/protocol 没有给出 defaultTopic' })
        this.scheduleRetry()
        return false
      }
      const compatibility = checkProtocolCompatibility(protocol)
      if (!compatibility.ok) {
        this.setStatus({ kind: 'incompatible', detail: compatibility.detail })
        this.handlers.onStreamError({ code: 'bus/schema-incompatible', message: compatibility.detail })
        return false
      }
      // 等待 `bus/protocol` 返回期间，上层可能已通过 switchTopic 选定目标会话，不可覆盖。
      if (this.topic === undefined) this.topic = protocol.defaultTopic
      return true
    } catch {
      if (generation === this.generation) this.scheduleRetry()
      return false
    }
  }

  private scheduleRetry(): void {
    if (this.stopped) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setStatus({ kind: 'offline', attempt: this.attempt })
      return
    }
    const delayMs = Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, this.attempt - 1), BACKOFF_MAX_MS)
    this.setStatus({ kind: 'reconnecting', attempt: this.attempt, delayMs })
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.tryConnect()
    }, delayMs)
  }

  private openSocket(): void {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
    let socket: WebSocket
    try {
      socket = new WebSocket(`${scheme}://${window.location.host}/api/remote.mux`)
    } catch {
      this.scheduleRetry()
      return
    }
    this.socket = socket

    socket.onopen = () => {
      this.attempt = 0
      this.everLive = true
      this.setStatus({ kind: 'live' })
      if (this.topic === undefined) return
      this.openFollowStream(socket, this.topic)
    }

    socket.onmessage = (event: MessageEvent) => {
      const frame = decodeServerFrame(typeof event.data === 'string' ? event.data : '')
      if (frame === null) return
      // 旧流（切换前 / 上一代连接）的任何帧都不进 store：streamId 是代次凭证。
      if (frame.streamId !== this.activeStreamId) return
      const topic = this.streamTopics.get(frame.streamId) ?? this.topic
      if (frame.type === 'error') {
        this.handlers.onStreamError(frame.error)
        return
      }
      if (frame.type !== 'item' || frame.value === undefined || topic === undefined) return
      // 服务端既有字段（SESSION_UPDATED.payload.session_id）可校验时必须一致；
      // 业务事件没有该字段，代次由 streamId + 主题守卫保证。
      if (!frameBelongsToTopic(frame.value, topic)) return
      if (frame.value.kind === 'snapshot') {
        // 快照也要过 schema 门：服务端升级后旧前端不能把未知形状灌进消息视图。
        if (frame.value.schemaVersion !== SCHEMA_VERSION) {
          const detail = `快照 schemaVersion=${frame.value.schemaVersion}，前端支持 ${SCHEMA_VERSION}`
          this.setStatus({ kind: 'incompatible', detail })
          this.handlers.onStreamError({ code: 'bus/schema-incompatible', message: detail })
          this.dropSocket()
          return
        }
        this.handlers.onSnapshot(frame.value, topic)
        return
      }
      this.handlers.onFollowFrame(frame.value, topic)
    }

    socket.onclose = () => {
      if (this.socket !== socket) return
      this.socket = null
      this.activeStreamId = undefined
      this.streamTopics.clear()
      if (this.stopped) return
      this.scheduleRetry()
    }
  }

  /** 在一条已打开的 socket 上开一代 follow：先 cancel 旧流，再 open 新流。 */
  private openFollowStream(socket: WebSocket, topic: string): void {
    const previous = this.activeStreamId
    if (previous !== undefined) {
      try {
        socket.send(encodeClientFrame({ type: 'cancel', streamId: previous }))
      } catch {
        // socket 即将关闭：旧流由连接关闭统一收尾。
      }
      this.streamTopics.delete(previous)
    }
    const streamId = `web-follow-${++this.streamCounter}`
    this.activeStreamId = streamId
    this.streamTopics.set(streamId, topic)
    socket.send(encodeClientFrame({ type: 'open', streamId, endpoint: 'bus/follow', payload: { args: { topic } } }))
  }
}

/** 当前浏览器是否在线（状态条用它区分「重连中」与「离线」文案）。 */
export function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine
}

/** 进程级单例的登记位（session.ts 仍是唯一创建者；session-store 只借用，不自己 new）。 */
let sharedClient: ChatClient | undefined

export function setSharedChatClient(client: ChatClient | undefined): void {
  sharedClient = client
}

export function getSharedChatClient(): ChatClient | undefined {
  return sharedClient
}

/** session-store 的切主题入口：没有客户端（未启动 / 已停）时返回 false，不静默假装成功。 */
export function selectSessionTopic(topic: string): boolean {
  return sharedClient?.switchTopic(topic) ?? false
}

/** 归档只读标记（切会话时同步给客户端，提交入口据此拒绝）。 */
export function setSessionArchived(archived: boolean): void {
  sharedClient?.setArchived(archived)
}

/** 切会话第 2 步：停旧 follow 流（不等新主题）。 */
export function stopSessionStream(): void {
  sharedClient?.stopFollow()
}

/** 切会话第 2 步：中止在途命令 / 拉取。 */
export function abortSessionInFlight(): void {
  sharedClient?.abortInFlight()
}

function isAbortError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ((error as { name?: unknown }).name === 'AbortError') return true
  const cause = (error as { cause?: unknown }).cause
  return typeof cause === 'object' && cause !== null && (cause as { name?: unknown }).name === 'AbortError'
}

/** 帧主题校验：快照必须自报当前主题；SESSION_UPDATED 的 session_id 必须对得上。 */
function frameBelongsToTopic(frame: FollowFrame, topic: string): boolean {
  if (frame.kind === 'snapshot') return frame.topic === topic
  const expected = sessionIdOf(topic)
  const payload = frame.envelope.payload as { session_id?: unknown }
  if (expected === undefined || typeof payload.session_id !== 'string') return true
  return payload.session_id === expected
}


async function channelRpc<T>(name: string, args: Record<string, unknown>) {
  const result = await rpc<T>('bus/assistantChannels' + name, args)
  if (!result.ok) throw new Error('微信助手暂时不可用，请稍后再试。')
  return result.value
}

export function assistantChannelsBootstrap() {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['bootstrap']>>>('Bootstrap', {})
}
export function assistantChannelsStartWeixinQr() {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['startWeixinQr']>>>('StartWeixinQr', {})
}
export function assistantChannelsPollWeixinQr(qrSessionId: string) {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['pollWeixinQr']>>>('PollWeixinQr', { qrSessionId })
}
export function assistantChannelsSubmitWeixinVerifyCode(qrSessionId: string, code: string) {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['submitWeixinVerifyCode']>>>('SubmitWeixinVerifyCode', { qrSessionId, code })
}
export function assistantChannelsCancelWeixinQr(qrSessionId: string) {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['cancelWeixinQr']>>>('CancelWeixinQr', { qrSessionId })
}
export function assistantChannelsSetWeixinPush(enabled: boolean) {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['setWeixinPush']>>>('SetWeixinPush', { enabled })
}
export function assistantChannelsSendWeixinTest() {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['sendWeixinTest']>>>('SendWeixinTest', {})
}
export function assistantChannelsDisconnectWeixin() {
  return channelRpc<Awaited<ReturnType<AssistantChannelsRpcPort['disconnectWeixin']>>>('DisconnectWeixin', {})
}
