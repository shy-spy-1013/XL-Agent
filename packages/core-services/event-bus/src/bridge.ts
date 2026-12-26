import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AssistantStreamFrame } from '@deepseek-ai/dsh-agent'
import { SessionId, appendPluginRecord, pluginRecordOf, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import {
  BUS_EVENT_RECORD_TYPE,
  BUSINESS_EVENT_TYPES,
  SCHEMA_VERSION,
  buildEnvelope,
  toWireJson,
  topicOf,
  validateEventPayload,
  type FollowFrame,
  type ServerEvent,
  type ServerEventType,
  type SnapshotFrame,
  type TurnFinishReason,
} from './envelope.ts'

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:personal/bus-event': { type: string; payload: Record<string, unknown> }
  }
}


interface AttemptState {
  turn: number
  /** 本轮已下发的文本（快照的 inFlight 用它做「正在生成的回复」）。 */
  text: string
  /**
   * 本轮**因果根**（触发本轮的那条 `user/message`）的 seq。
   * 所有瞬态帧（CONTENT_DELTA / TURN_DONE / ERROR）都带它——
   * user 消息在流开始前就已落库，seq 现成，所以增量不需要等 assistant 落库就能发。
   */
  rootSeq: number
  /** 已落日志、但押后到流结束再下发的 assistant 消息信封。 */
  deferred?: ServerEvent
  /** 流是否还在进行（false 表示结束帧已处理）。 */
  open: boolean
}

/** 终端日志帧（队列元素）：展平后只保留广播需要的字段。 */
interface QueuedTerminalFrame {
  envelope: ServerEvent
  callId: string
  stream: 'stdout' | 'stderr'
  chunkSeq: number
  rawLogPath: string | null
}

interface TopicState {
  topic: string
  sessionId: string
  /** 已下发的最大持久 seq；只有拿不到因果根时才用它兜底。 */
  lastSeq: number
  followers: Set<FrameQueue>
  attempt?: AttemptState
  /** 当前这一轮的因果来源（触发它的 command_id）。 */
  currentCause: string | null
  /** 当前这一轮因果根的 seq（那条 user/message 的 seq）；随 currentCause 一起清空。 */
  causeSeq: number | null
  /** 已受理但还没看到 user/message 的命令 id，先进先出配对。 */
  pendingCauses: string[]
  errorTurn: number | null
  circuitBreakPending: boolean
  terminalQueue: QueuedTerminalFrame[]
  /** 因队列水位被丢弃的帧（下一次 flush 时合并成 TERMINAL_GAP）。 */
  terminalDropped: QueuedTerminalFrame[]
  /** 本主题是否已经排了一次 microtask flush（避免每帧一个 microtask）。 */
  terminalFlushScheduled: boolean
}

/** follower 的下行队列：push 进来，异步迭代取走，close 结束。 */
export class FrameQueue implements AsyncIterable<FollowFrame> {
  private readonly items: FollowFrame[] = []
  private waiter: (() => void) | undefined
  private closed = false

  push(frame: FollowFrame): void {
    if (this.closed) return
    this.items.push(frame)
    this.wake()
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.wake()
  }

  async *[Symbol.asyncIterator](): AsyncIterableIterator<FollowFrame> {
    while (true) {
      while (this.items.length > 0) {
        const frame = this.items.shift()
        if (frame !== undefined) yield frame
      }
      if (this.closed) return
      await new Promise<void>((resolve) => {
        this.waiter = resolve
      })
      this.waiter = undefined
    }
  }

  private wake(): void {
    this.waiter?.()
  }
}

export interface EventBridgeOptions {
  /** 诊断输出；默认丢弃（测试与入口都不依赖它）。 */
  verbose?: boolean
  terminalQueueMax?: number
}

/** 终端帧入队输入（service 已按 chunkChars 切好，bridge 只负责排队 / 广播）。 */
export interface TerminalFrameInput {
  callId: string
  taskId: string | null
  stream: 'stdout' | 'stderr'
  chunkSeq: number
  text: string
  truncated: boolean
  rawLogPath: string | null
  /** 事件时间（毫秒）；默认取现在。 */
  time?: number
}

export class EventBridge {
  private readonly topics = new Map<string, TopicState>()
  private readonly ctx: Context
  private readonly verbose: boolean
  private readonly terminalQueueMax: number
  private readonly counters = {
    published: 0,
    invalidPayload: 0,
    noSession: 0,
    appendFailed: 0,
  }

  constructor(ctx: Context, options: EventBridgeOptions = {}) {
    this.ctx = ctx
    this.verbose = options.verbose ?? false
    this.terminalQueueMax = Math.max(1, Math.trunc(options.terminalQueueMax ?? 256))
  }

  /** 业务事件广播计数（诊断 / 测试断言用；不做持久化）。 */
  businessStats(): Readonly<{ published: number; invalidPayload: number; noSession: number; appendFailed: number }> {
    return { ...this.counters }
  }

  listen(): void {
    this.ctx.on('session/event', (session, event) => {
      this.onSessionEvent(session, event)
    })
    this.ctx.on('agent/assistant-stream', (payload) => {
      this.onAssistantStream(payload.agent, payload.frame)
    })
    this.ctx.on('agent/error', (payload) => {
      this.onAgentError(payload.agent, payload)
    })
  }

  /** 注册一个可订阅的主题；返回主题名。重复注册幂等。 */
  expose(sessionId: string): string {
    const topic = topicOf(sessionId)
    if (!this.topics.has(topic)) {
      this.topics.set(topic, {
        topic,
        sessionId,
        lastSeq: 0,
        followers: new Set(),
        currentCause: null,
        causeSeq: null,
        pendingCauses: [],
        errorTurn: null,
        circuitBreakPending: false,
        terminalQueue: [],
        terminalDropped: [],
        terminalFlushScheduled: false,
      })
    }
    return topic
  }

  /** 当前已暴露的主题（按注册顺序）。 */
  list(): string[] {
    return [...this.topics.keys()]
  }

  /** 默认主题：本期只有单会话入口，取第一个暴露的主题。 */
  defaultTopic(): string | undefined {
    return this.topics.keys().next().value
  }

  has(topic: string): boolean {
    return this.topics.has(topic)
  }

  /** 记一笔「这条命令由谁触发」，等对应的 user/message 落日志时配对成 causation_id。 */
  expectCause(topic: string, commandId: string): void {
    const state = this.require(topic)
    state.pendingCauses.push(commandId)
  }

  publishBusiness(topic: string, type: string, payload: Record<string, unknown>): boolean {
    const state = this.topics.get(topic)
    if (state === undefined) {
      this.counters.noSession += 1
      return false
    }
    if (!(BUSINESS_EVENT_TYPES as readonly string[]).includes(type)) {
      this.counters.invalidPayload += 1
      this.warn(`未知业务事件类型 ${JSON.stringify(type)}：已丢弃`)
      return false
    }
    const validation = validateEventPayload(type, payload)
    if (!validation.ok) {
      this.counters.invalidPayload += 1
      this.warn(`业务事件 ${type} 的 payload 不合规（已丢弃，不阻断执行）：${validation.errors.join('；')}`)
      return false
    }
    const session = this.sessionOf(topic)
    if (session === undefined) {
      this.counters.noSession += 1
      return false
    }
    try {
      appendPluginRecord(session, BUS_EVENT_RECORD_TYPE, { type, payload: toWireJson(payload) as Record<string, unknown> })
      this.counters.published += 1
      return true
    } catch (error) {
      this.counters.appendFailed += 1
      this.warn(`业务事件 ${type} 追加会话日志失败（已丢弃，不阻断执行）：${error instanceof Error ? error.message : String(error)}`)
      return false
    }
  }

  noteCircuitBreak(topic: string): void {
    const state = this.topics.get(topic)
    if (state === undefined) return
    state.circuitBreakPending = true
  }

  private warn(message: string): void {
    if (this.verbose) process.stderr.write(`[event-bus] ${message}\n`)
  }

  forgetCause(topic: string, commandId: string): void {
    const state = this.topics.get(topic)
    if (state === undefined) return
    const index = state.pendingCauses.indexOf(commandId)
    if (index !== -1) state.pendingCauses.splice(index, 1)
  }

  /** 把 session 对象交回给调用方（命令提交需要 agent；快照需要 session）。 */
  sessionOf(topic: string): Session | undefined {
    const state = this.topics.get(topic)
    if (state === undefined) return undefined
    const session = this.ctx.sessions?.get(SessionId(state.sessionId))
    if (session !== undefined) return session
    return this.ctx.agents?.get(SessionId(state.sessionId))?.session
  }

  agentOf(topic: string): Agent | undefined {
    const state = this.topics.get(topic)
    if (state === undefined) return undefined
    return this.ctx.agents?.get(SessionId(state.sessionId))
  }

  snapshot(topic: string): SnapshotFrame {
    const state = this.require(topic)
    const events = this.historyOf(state).map((event) => this.envelopeFor(state, event))
    const cursor = events.at(-1)?.event_seq ?? 0
    const frame: SnapshotFrame = {
      kind: 'snapshot',
      topic,
      schemaVersion: SCHEMA_VERSION,
      cursor,
      events,
    }
    if (state.attempt !== undefined) {
      frame.inFlight = { turn: state.attempt.turn, text: state.attempt.text }
    }
    return frame
  }

  /** 快照的事件来源：持久库优先；无持久化组合退回 session 内存日志。 */
  private historyOf(state: TopicState): readonly SessionEvent[] {
    const store = this.storeOf()
    if (store !== undefined && (store.hasSession?.(state.sessionId) ?? true)) {
      try {
        return store.readEvents(state.sessionId)
      } catch {
        // 读库失败不能把「有持久化」谎报成「无历史」：退回内存日志（可能缺尾，由 page 修复兜底）。
      }
    }
    return this.sessionOf(state.topic)?.snapshotEvents() ?? []
  }

  /** 懒取持久化真源（与 service.requireStore 同一口径，不把持久化变成硬依赖）。 */
  private storeOf(): HistoryStore | undefined {
    const context = this.ctx as unknown as {
      get?(name: string): { store?: HistoryStore } | undefined
    }
    return context.get?.('sessionPersistence')?.store
  }

  open(topic: string): FrameQueue {
    const state = this.require(topic)
    const queue = new FrameQueue()
    state.followers.add(queue)
    return queue
  }

  close(topic: string, queue: FrameQueue): void {
    const state = this.topics.get(topic)
    state?.followers.delete(queue)
    queue.close()
  }

  /** 主题不存在：抛结构化错误（gateway 会把它编码成 error 帧 / RPC 失败）。 */
  require(topic: string): TopicState {
    const state = this.topics.get(topic)
    if (state === undefined) throw new BridgeTopicError(topic)
    return state
  }

  private onSessionEvent(session: Session, event: SessionEvent): void {
    const state = this.topics.get(topicOf(session.id))
    if (state === undefined) return
    // 任何其他持久事件都要先落掉押后的 assistant 消息，避免 seq 在 wire 上倒序。
    this.flushDeferred(state)
    if (event.type === 'turn/start') {
      // 新一轮：清掉可能残留的「上一轮 ERROR 没等到 turn/end」标记与陈旧因果根。
      if (state.errorTurn !== null) {
        state.errorTurn = null
        this.clearCause(state)
      }
      // 熔断标记只对「引发它的那一轮」有效，不许跨轮误标。
      state.circuitBreakPending = false
    }
    const cause = event.type === 'user/message'
      ? state.pendingCauses.shift() ?? null
      : state.currentCause
    if (event.type === 'user/message') {
      state.currentCause = cause
      // 本轮的因果根就是这条 user/message：它的 seq 立刻成为瞬态帧的 seq。
      state.causeSeq = event.seq
    }
    const envelope = this.envelopeFor(state, event, cause)
    if (event.type === 'assistant/message' && state.attempt?.open === true) {
      // 押后：等流结束帧到达再发，保证 wire 顺序是「增量* → 持久消息 → TURN_DONE」。
      state.attempt.deferred = envelope
      return
    }
    this.publishPersistent(state, envelope)
    if (event.type === 'turn/end') this.finishTurn(state, event)
  }

  private finishTurn(state: TopicState, event: SessionEvent): void {
    const data = event.data as { turn?: unknown; reason?: { kind?: unknown; error?: unknown } }
    const turn = typeof data.turn === 'number' ? data.turn : 0
    const kind = typeof data.reason?.kind === 'string' ? data.reason.kind : 'completed'
    const eventSeq = state.causeSeq ?? state.lastSeq
    if (kind === 'error') {
      if (state.errorTurn !== turn) {
        const facts = errorFacts(data.reason?.error)
        this.publishTransient(state, buildEnvelope({
          type: 'ERROR',
          event_seq: eventSeq,
          causation_id: state.currentCause,
          payload: { turn, step: 0, code: facts.code, message: facts.message },
        }))
      }
      state.errorTurn = null
      state.circuitBreakPending = false
      this.clearCause(state)
      return
    }
    this.publishTransient(state, buildEnvelope({
      type: 'TURN_DONE',
      event_seq: eventSeq,
      causation_id: state.currentCause,
      payload: {
        turn,
        finish_reason: finishReasonOf(kind, state.circuitBreakPending),
        settlement: 'turn/end',
        reason: kind,
      },
    }))
    state.circuitBreakPending = false
    state.errorTurn = null
    this.clearCause(state)
  }

  private onAssistantStream(agent: Agent, frame: AssistantStreamFrame): void {
    const state = this.topics.get(topicOf(agent.id))
    if (state === undefined) return
    if (frame.type === 'start') {
      this.flushDeferred(state)
      state.attempt = {
        turn: frame.turn,
        text: '',
        // 因果根兜底：没有 user/message 的轮（例如系统自发）退化成「已下发的最大持久 seq」。
        rootSeq: state.causeSeq ?? state.lastSeq,
        open: true,
      }
      return
    }
    const attempt = state.attempt
    if (attempt === undefined) return
    if (frame.type === 'chunk') {
      if (frame.chunk.type === 'reasoning-delta') {
        // 不累加进 attempt.text：inFlight 只承诺「正文半截」，重连时思考尾部由后续增量继续。
        this.publishTransient(state, buildEnvelope({
          type: 'REASONING_DELTA',
          event_seq: attempt.rootSeq,
          causation_id: state.currentCause,
          timestamp: frame.time,
          payload: {
            turn: attempt.turn,
            attempt_id: frame.attemptId,
            index: frame.index,
            text: frame.chunk.text,
          },
        }))
        return
      }
      if (frame.chunk.type !== 'text-delta') return
      const text = frame.chunk.text
      attempt.text += text
      // 即收即发：seq 用因果根，不需要等任何东西确定。
      this.publishTransient(state, buildEnvelope({
        type: 'CONTENT_DELTA',
        event_seq: attempt.rootSeq,
        causation_id: state.currentCause,
        timestamp: frame.time,
        payload: {
          turn: attempt.turn,
          attempt_id: frame.attemptId,
          index: frame.index,
          text,
        },
      }))
      return
    }
    // end：增量已经在路上发完了，这里只剩「落掉押后的持久消息」一步。
    // 收尾统一由 onSessionEvent 的 turn/end 分支处理。
    attempt.open = false
    state.attempt = undefined
    if (attempt.deferred !== undefined) this.publishPersistent(state, attempt.deferred)
  }

  private onAgentError(agent: Agent, payload: { turn: number; step: number; error: unknown }): void {
    const state = this.topics.get(topicOf(agent.id))
    if (state === undefined) return
    const facts = errorFacts(payload.error)
    const attempt = state.attempt
    // 标记「这一轮已发 ERROR」：紧随其后的 turn/end 不再补 TURN_DONE（收尾互斥）。
    state.errorTurn = payload.turn
    this.publishTransient(state, buildEnvelope({
      type: 'ERROR',
      // 同样是因果根：失败轮也能指回「是哪句话引起的」。
      event_seq: attempt?.rootSeq ?? state.causeSeq ?? state.lastSeq,
      causation_id: state.currentCause,
      payload: {
        turn: payload.turn,
        step: payload.step,
        code: facts.code,
        message: facts.message,
      },
    }))
    if (state.attempt !== undefined || state.currentCause !== null) {
      // 失败轮收尾：流本身继续活着（下一轮还能收）。因果根保留到 turn/end，
      // 让那条持久事件仍能带上 causation_id；若没有 turn/end，下一轮 turn/start 会清掉。
      this.flushDeferred(state)
      state.attempt = undefined
    }
  }

  /** 一轮结束（成功或失败）：因果链闭合，下一轮重新配对。 */
  private clearCause(state: TopicState): void {
    state.currentCause = null
    state.causeSeq = null
  }

  /** 押后的 assistant 消息：一旦确定不会再有同批增量，就按原 seq 补齐。 */
  private flushDeferred(state: TopicState): void {
    const attempt = state.attempt
    if (attempt === undefined) return
    const deferred = attempt.deferred
    if (deferred === undefined) return
    attempt.deferred = undefined
    this.publishPersistent(state, deferred)
  }

  private publishPersistent(state: TopicState, envelope: ServerEvent): void {
    if (envelope.event_seq > state.lastSeq) state.lastSeq = envelope.event_seq
    this.broadcast(state, { kind: 'event', envelope })
  }

  private publishTransient(state: TopicState, envelope: ServerEvent): void {
    this.broadcast(state, { kind: 'delta', envelope })
  }

  /** 主题当前是否有 follower（没有就不构造终端帧，避免无意义的分配）。 */
  hasFollowers(topic: string): boolean {
    const state = this.topics.get(topic)
    return state !== undefined && state.followers.size > 0
  }

  publishTaskState(topic: string, payload: { task_id: string; from: string; to: string; reason: string; task_version: number }): void {
    this.publishTransientEvent(topic, 'TASK_STATE_CHANGED', payload)
  }

  publishTransientEvent(topic: string, type: ServerEventType, payload: Record<string, unknown>): void {
    const state = this.topics.get(topic)
    if (state === undefined || state.followers.size === 0) return
    this.publishTransientValidated(state, type, payload)
  }

  /**
   * 广播到所有已暴露主题（通知是全局的：任一已连接会话都该 refetch 通知列表）。
   * 只向有 follower 的主题发帧；没有任何 follower 时是 no-op（不影响持久投递）。
   */
  publishTransientToAll(type: ServerEventType, payload: Record<string, unknown>): void {
    for (const state of this.topics.values()) {
      if (state.followers.size === 0) continue
      this.publishTransientValidated(state, type, payload)
    }
  }

  private publishTransientValidated(state: TopicState, type: ServerEventType, payload: Record<string, unknown>): void {
    const validation = validateEventPayload(type, payload)
    if (!validation.ok) {
      this.counters.invalidPayload += 1
      this.warn(`${type} payload 不合规（已丢弃）：${validation.errors.join('；')}`)
      return
    }
    this.publishTransient(state, buildEnvelope({
      type,
      event_seq: state.lastSeq,
      payload,
    }))
  }

  enqueueTerminal(topic: string, frames: readonly TerminalFrameInput[]): void {
    const state = this.topics.get(topic)
    if (state === undefined || state.followers.size === 0 || frames.length === 0) return
    for (const frame of frames) {
      const queued: QueuedTerminalFrame = {
        envelope: buildEnvelope({
          type: 'TERMINAL_STDOUT',
          event_seq: state.lastSeq,
          timestamp: frame.time,
          payload: {
            callId: frame.callId,
            taskId: frame.taskId,
            stream: frame.stream,
            chunkSeq: frame.chunkSeq,
            text: frame.text,
            truncated: frame.truncated,
          },
        }),
        callId: frame.callId,
        stream: frame.stream,
        chunkSeq: frame.chunkSeq,
        rawLogPath: frame.rawLogPath,
      }
      state.terminalQueue.push(queued)
      if (state.terminalQueue.length > this.terminalQueueMax) {
        const dropped = state.terminalQueue.shift()
        if (dropped !== undefined) state.terminalDropped.push(dropped)
      }
    }
    if (!state.terminalFlushScheduled) {
      state.terminalFlushScheduled = true
      queueMicrotask(() => {
        this.flushTerminal(state)
      })
    }
  }

  private flushTerminal(state: TopicState): void {
    state.terminalFlushScheduled = false
    const dropped = state.terminalDropped
    const queued = state.terminalQueue
    state.terminalDropped = []
    state.terminalQueue = []
    if (state.followers.size === 0) return

    // 被丢弃的 chunk 合并成 GAP：按 callId + stream 分组（两条流的 chunkSeq 各自从 1 起）；
    // 同一组内取 min/max，rawLogPath 取该组里第一个非空指针。
    let group: QueuedTerminalFrame[] = []
    const flushGroup = (): void => {
      if (group.length === 0) return
      const first = group[0]!
      let fromSeq = first.chunkSeq
      let toSeq = first.chunkSeq
      let rawLogPath = first.rawLogPath
      for (const frame of group) {
        fromSeq = Math.min(fromSeq, frame.chunkSeq)
        toSeq = Math.max(toSeq, frame.chunkSeq)
        rawLogPath ??= frame.rawLogPath
      }
      this.publishTransient(state, buildEnvelope({
        type: 'TERMINAL_GAP',
        event_seq: state.lastSeq,
        payload: { callId: first.callId, fromSeq, toSeq, rawLogPath },
      }))
    }
    for (const frame of dropped) {
      const previous = group[0]
      if (previous !== undefined && (previous.callId !== frame.callId || previous.stream !== frame.stream)) {
        flushGroup()
        group = []
      }
      group.push(frame)
    }
    flushGroup()

    for (const frame of queued) this.broadcast(state, { kind: 'delta', envelope: frame.envelope })
  }

  private broadcast(state: TopicState, frame: FollowFrame): void {
    for (const follower of state.followers) follower.push(frame)
    if (this.verbose) {
      const envelope = frame.kind === 'snapshot' ? undefined : frame.envelope
      process.stderr.write(`[event-bus] ${state.topic} ${frame.kind}${envelope === undefined ? '' : ` #${envelope.event_seq} ${envelope.type}`}\n`)
    }
  }

  /** session 事件 → 统一信封。快照与实时走同一函数，字段不可能分叉。 */
  envelopeOf(topic: string, event: SessionEvent): ServerEvent {
    return this.envelopeFor(this.require(topic), event)
  }

  /** session 事件 → 统一信封。快照与实时走同一函数，字段不可能分叉。 */
  private envelopeFor(state: TopicState, event: SessionEvent, cause: string | null = null): ServerEvent {
    const business = businessEnvelopeOf(event, cause)
    if (business !== undefined) return business
    return buildEnvelope({
      type: 'SESSION_UPDATED',
      event_seq: event.seq,
      causation_id: cause,
      timestamp: event.time,
      payload: {
        session_id: state.sessionId,
        event_type: event.type,
        seq: event.seq,
        time: event.time,
        data: toWireJson(event.data),
      },
    })
  }
}

/** 快照所需的持久库最小面（避免把 EngineStore 的类型硬绑进桥接层）。 */
interface HistoryStore {
  hasSession?(sessionId: string): boolean
  readEvents(sessionId: string, offset?: number, length?: number): readonly SessionEvent[]
}

/** 主题未暴露：结构化失败，别让调用方去猜。 */
export class BridgeTopicError extends Error {
  readonly code = 'bus/topic-unknown'

  constructor(topic: string) {
    super(`topic ${JSON.stringify(topic)} is not exposed by this event bus`)
    this.name = 'BridgeTopicError'
  }
}

/** 错误对象 → 可上线的 code/message（dsh 的错误有两层：外层 Error、内层 failure）。 */
export function errorFacts(error: unknown): { code: string; message: string } {
  const failure = (error as { failure?: { code?: unknown; message?: unknown } }).failure
  const innerCode = typeof failure?.code === 'string' ? failure.code : undefined
  const innerMessage = typeof failure?.message === 'string' ? failure.message : undefined
  const outerCode = (error as { code?: unknown }).code
  const code = innerCode ?? (typeof outerCode === 'string' ? outerCode : 'agent/error')
  const message = innerMessage ?? (error instanceof Error ? error.message : String(error))
  return { code, message }
}

export function finishReasonOf(kind: string, circuitBreak: boolean): TurnFinishReason {
  if (circuitBreak) return 'circuit_break'
  switch (kind) {
    case 'completed':
    case 'max-tokens':
      return 'stop'
    case 'aborted':
    case 'interrupted':
      return 'interrupt'
    case 'error':
    case 'blocked':
      // blocked：执行门 / 策略拒绝导致本轮停住；错误轮另有 ERROR 收尾（互斥）。
      return 'failed_halt'
    default:
      // 未知 kind（含 fork / 未来新增原因）不允许被乐观归成 stop——
      // 那会把「没跑完」粉饰成成功；保守归 failed_halt，原始原因仍保留在 payload.reason。
      return 'failed_halt'
  }
}

/** 业务事件记录 → 信封；不是业务事件返回 undefined（调用方退回 SESSION_UPDATED）。 */
export function businessEnvelopeOf(event: SessionEvent, cause: string | null): ServerEvent | undefined {
  const record = pluginRecordOf(event)
  if (record === undefined || record.type !== BUS_EVENT_RECORD_TYPE) return undefined
  const data = record.data
  if (!isPlainRecord(data)) return undefined
  const type = typeof data.type === 'string' ? data.type : ''
  if (!(BUSINESS_EVENT_TYPES as readonly string[]).includes(type)) return undefined
  if (!isPlainRecord(data.payload)) return undefined
  return buildEnvelope({
    type: type as (typeof BUSINESS_EVENT_TYPES)[number],
    event_seq: record.seq,
    causation_id: cause,
    timestamp: record.time,
    payload: data.payload,
  })
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
