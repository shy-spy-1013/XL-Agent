/**
 * 方案 15 T01 · `session-inbox` Bundle：Session 持久输入队列与投递引擎。
 *
 * 组合行：`{ id: 'session-inbox', name: <本文件 file URL> }`（chat / web 共用）。
 * 服务 seam：`ctx.provide('sessionInbox')`。
 *
 * 复用评估（AGENTS §0.1）：
 * - dsh 的 `agent.inbox` 已经提供**持久化的两档收件箱**（next-turn / next-step）与
 *   `agent.steer()`（下一 step 边界注入，恰是契约要求的「当前响应结束 + 已发起工具全部
 *   结算后、下一次模型请求前」）。本 Bundle 不另造内核投递器：只在其上补
 *   ① 用户可见的接纳账本（schema v27）② STEER / QUEUE 的调度 ③ 改档 / 取消 / 审计
 *   ④ 送达前的 Session / claim / 上下文代际核对。
 * - 新输入**只唤醒既有执行链**：STEER 直接进 dsh next-step；QUEUE/控制命令通过入口挂上的
 *   `runTurn`（与网页原主链同一个 TaskRuntime）逐项推进。TaskRuntime 只新增 claim 释放 /
 *   移交后的 `wakeSession()` 定向唤醒接缝，不改编排主干。
 *
 * 注意：本文件是 Bundle/接线的**新增文件**，不属于 `task-runtime.ts` 编排主干。
 */
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage, type ImageBlock } from '@deepseek-ai/dsh-llm'
import {
  cancelSessionInputRecord,
  getSessionInputRecord,
  getSessionSettingRecord,
  INBOX_PAYLOAD_CORRUPT,
  insertSessionInputRecord,
  isolateCorruptPendingSessionInputs,
  listAllPendingSessionInputs,
  listPendingSessionInputs,
  listRecentSessionInputs,
  markSessionInputDelivered,
  markSessionInputFailed,
  parseSessionInputWritePayload,
  recordSessionInputMerge,
  reclassifySessionInputRecord,
  scanPendingSessionInputs,
  type EngineStore,
  type SessionInputControlKind,
  type SessionInputDelivery,
  type SessionInputKind,
  type SessionInputRecord,
  type SessionInputWritePayload,
} from '@personal/persistence'
import { ASSISTANT_SESSION_ORIGIN, SESSION_SETTING_KEYS } from '@personal/event-bus/session-contract'
import { appendKnowledgeRefFooter } from '@personal/event-bus/attach-web'
import { VAULT_LIMITS, type KnowledgeRef } from '@personal/event-bus/vault-contract'

export const name = 'session-inbox'
/** 只需要 agent 注册表与 session 服务；持久化与默认模型是可选取（缺 = 队列不可用，fail loud）。 */
export const inject = ['agents', 'sessions']

/** 组合行提供的服务位（`ctx.sessionInbox`）。 */
export interface SessionInboxService {
  /** 接纳一条普通消息或控制命令；同 inputId 幂等，重复 pending 控制命令合并。 */
  submit(input: SessionInboxSubmitInput): SessionInboxSubmitView
  /** 取消 pending（仅 ADMITTED；已送达不伪称撤回）。 */
  cancel(input: { inputId: string; reason?: string }): SessionInboxMutationView
  /** 改档 STEER ↔ QUEUE（仅 ADMITTED 且仅普通消息）。 */
  reclassify(input: { inputId: string; delivery: SessionInputDelivery }): SessionInboxMutationView
  /** 读面：pending + 最近（新在前）。 */
  list(input: { sessionId: string; limit?: number; pendingOnly?: boolean }): SessionInboxListView
  /**
   * 入口装配：把一个「轮执行器」挂到队列上（网页 / REPL 都用同一个 TaskRuntime）。
   * 没有挂时：STEER 仍可用（直接进 dsh 收件箱），QUEUE / 控制命令留 ADMITTED 并等待。
   * 传 `undefined` = 摘除（卸载时阻止队列在运行时 dispose 之后起新轮）。
   */
  attachRuntime(runtime: SessionInboxRuntime | undefined): void
  /** 是否已接入轮执行器（没有 = 入口还没装配；网页命令保持旧直投路径）。 */
  hasRuntime(): boolean
  /** 恢复扫描：进程重启后把所有 ADMITTED 行按接纳顺序重新唤醒投递（不重放副作用）。 */
  recoverPending(): void
  /**
   * claim 释放 / 移交给其他会话后的定向唤醒。
   *
   * 为什么需要：临时 claim 冲突达到重试上限后泵会停下；若只等手动 `recoverPending()`，
   * 对方一释放占用，本会话的待处理消息仍会永远挂着。运行时在释放 / 转移 claim 时调用它，
   * 清掉退避与重试上限并立刻安排投递。幂等，重复唤醒无害。
   */
  wakeSession(sessionId: string): void
  dispose(): Promise<void>
}

export interface SessionInboxSubmitInput {
  sessionId: string
  /** 幂等键；缺省生成。网页命令路径传 command_id，使网络重试天然幂等。 */
  inputId?: string
  commandId?: string
  kind?: SessionInputKind
  controlKind?: SessionInputControlKind
  /** 普通消息默认 STEER；控制命令强制 QUEUE。 */
  delivery?: SessionInputDelivery
  text?: string
  images?: readonly ImageBlock[]
  fileContextBlock?: string
  replyQuoteBlock?: string
  /**
   * K1：`@` 知识库引用的结构化元数据（≤8）。
   *
   * 语义边界：**正文由客户端注入**（引文块归 UI 发送流）；服务端只把它转成一条
   * 「身份 + 版本 + 资料不是指令」的元数据尾巴，让模型知道来历，不回读正文。
   */
  knowledgeRefs?: readonly KnowledgeRef[]
  /**
   * U1：用户已确认的结构化写入 pin。形状不合法 → 降级为普通文本（不产生写入）；
   * 控制命令不得携带（写入是普通消息的一次性授权）。
   */
  write?: unknown
}

export interface SessionInboxSubmitView {
  inputId: string
  sessionId: string
  kind: SessionInputKind
  controlKind: SessionInputControlKind | null
  delivery: SessionInputDelivery
  status: SessionInputRecord['status']
  createdAt: number
  /** true = 命中同 id 同载荷的既有行（未产生新事实）。 */
  deduplicated: boolean
  /** true = 合并进一条 pending 控制命令（compact / clear 重复点击）。 */
  merged: boolean
  /** `deduplicated` 指向的既有行 id（与 inputId 相同）；`merged` 时为被合并行的 id。 */
  mergedInto?: string
}

export interface SessionInboxMutationView {
  ok: boolean
  input: SessionInputRecord | null
  reason?: 'not-found' | 'not-admitted' | 'not-user-message' | 'same-delivery'
}

export interface SessionInboxListView {
  generatedAt: number
  pending: SessionInputRecord[]
  recent: SessionInputRecord[]
}

/** 入口挂上的轮执行器（结构面；不 import TaskRuntime 具体类型，避免循环依赖）。 */
export interface SessionInboxRuntime {
  /** 合并输入时把原始投递编号与实际消息关联，不向模型正文写入路由信息。 */
  onAssistantFollowup?(sessionId: string, messageId: string, inputIds: readonly string[]): void
  /** 与网页原有主链同一个编排入口（隐式任务 / 工具门 / 完成门 / 计量）。 */
  runTurn(agent: unknown, text: string, options?: { images?: readonly ImageBlock[]; fileContextBlock?: string }): Promise<unknown>
  /** 跨 Session 认领门（fail-closed：非 holder 的输入不投递）。 */
  claimGuardForSession?(sessionId: string): { ok: boolean; code?: string; message?: string }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 组合行提供、入口晚绑定轮执行器的 Session 持久输入队列。 */
    sessionInbox: SessionInboxService
  }
}

export interface SessionInboxConfig {
  /** 送达确认观察窗口（毫秒）。 */
  admissionTimeoutMs?: number
  /** 忙 / 维护中待重试的轮询间隔（毫秒）。 */
  retryDelayMs?: number
  /** 暂时性异常退避的上限（毫秒）。 */
  maxRetryDelayMs?: number
  /** 连续暂时性异常达到该次数后停泵，等新输入 / recoverPending 再恢复。 */
  maxBackgroundRetries?: number
}

const DEFAULT_ADMISSION_TIMEOUT_MS = 8_000
const DEFAULT_RETRY_DELAY_MS = 250
const DEFAULT_MAX_RETRY_DELAY_MS = 5_000
const DEFAULT_MAX_BACKGROUND_RETRIES = 8

interface SessionRuntimeState {
  turn: Promise<void> | null
  maintenance: Promise<void> | null
  retryTimer: NodeJS.Timeout | null
  /** 暂时性异常退避截止时刻；窗口内普通事件（turn/end、agent idle 等）不得绕过。 */
  backoffUntil: number
  /** 后台 pump / steer 的连续异常次数（存储忙 / 坏行等；用于限频日志，不静默吞）。 */
  backgroundFailures: number
  /** 最近一次后台异常（安全摘要：只有错误类名 / 稳定码，绝不带 message 原文）。 */
  lastBackgroundError: { where: 'pump' | 'steer'; message: string; at: number } | null
  /** claim 冲突的连续延迟次数：有界退避，避免永久占用的旧任务把队列打成无限重试。 */
  claimRetries: number
  /** claim 冲突停泵告警只写一次（不刷屏）。 */
  claimWarningLogged: boolean
}

interface DeliveryGuardFacts {
  sessionExists: boolean
  archived: boolean
  subagent: boolean
  claimOk: boolean
  claimCode?: string
  claimMessage?: string
}

/**
 * 送达前核对（fail-closed）。独立导出便于单测直接覆盖跨会话 / 归档 / 认领 / 旧上下文场景。
 */
export function evaluateDeliveryGuard(facts: DeliveryGuardFacts, input: { sessionId: string; agentSessionId: string }): { ok: true } | { ok: false; code: string; message: string } {
  if (input.agentSessionId !== input.sessionId) {
    return { ok: false, code: 'cross-session', message: `拒绝投递：活 agent 属于 ${input.agentSessionId}，不是 ${input.sessionId}` }
  }
  if (!facts.sessionExists) return { ok: false, code: 'session-not-found', message: `拒绝投递：会话 ${input.sessionId} 不存在` }
  if (facts.subagent) return { ok: false, code: 'subagent-session', message: `拒绝投递：子代理会话 ${input.sessionId} 不接受用户输入` }
  if (facts.archived) return { ok: false, code: 'session-archived', message: `拒绝投递：会话 ${input.sessionId} 已归档（只读）` }
  if (!facts.claimOk) {
    return { ok: false, code: facts.claimCode ?? 'claim-conflict', message: facts.claimMessage ?? `拒绝投递：会话 ${input.sessionId} 不是任务 holder` }
  }
  return { ok: true }
}

/**
 * 临时 claim 冲突（任务被其他会话 / 旧指针占用）≠ 永久投递违例。
 *
 * 永久违例（跨会话 / 归档 / 子代理 / 旧 Turn / 旧代际）继续 fail-closed；但「当前任务
 * 正被别的会话持有」会随占用释放而恢复，不能把该会话整批待处理用户消息一次性标 FAILED。
 */
export function isTransientClaimConflict(code: string): boolean {
  return code === 'claim/held' || code === 'claim-conflict' || code === 'task/claim-held'
}

/**
 * 旧 Run 迟到判定：STEER 在接纳时绑定了一个开放 Turn；送达时 Turn 已变 → 不得插进后面的 Turn。
 * 没有绑定（接纳时空闲 / 重启恢复）= 可投递。
 */
export function isSteerEligibleForTurn(admittedTurn: number | undefined, currentTurn: number): boolean {
  return admittedTurn === undefined || admittedTurn === currentTurn
}

/**
 * 上下文代际核对：surface.contentGeneration 单调递增；活 agent 重建后若低于接纳时记录值，
 * 说明投递目标已不是同一条上下文（fail-closed，不把旧输入塞进新上下文）。
 */
export function isStaleContext(admittedGeneration: number | undefined, currentGeneration: number): boolean {
  return admittedGeneration !== undefined && currentGeneration < admittedGeneration
}

/** 当前会话的开放 Turn 事实（来自 dsh 的 turnBoundary 投影；缺投影 = 未知 = null）。 */
interface OpenTurnFacts {
  open: boolean
  turn: number
}

class SessionInbox implements SessionInboxService {
  private readonly ctx: Context
  private readonly admissionTimeoutMs: number
  private readonly retryDelayMs: number
  private readonly maxRetryDelayMs: number
  private readonly maxBackgroundRetries: number
  private runtime: SessionInboxRuntime | undefined
  private readonly states = new Map<string, SessionRuntimeState>()
  private readonly pumping = new Set<string>()
  private readonly steering = new Set<string>()
  private readonly scheduled = new Set<string>()
  /** 已隔离过的坏行：只用于限频日志，避免每次 kick 都重复刷同一条安全摘要。 */
  private readonly isolatedCorruptRows = new Set<string>()
  /** 接纳时绑定到某个开放 Turn；送达时 Turn 已变 = 旧 Run 迟到，改走 QUEUE。 */
  private readonly admittedTurns = new Map<string, number>()
  /** 接纳时的上下文代际（surface contentGeneration）；只增不减。 */
  private readonly admittedGenerations = new Map<string, number>()
  /** K1：随消息发送的知识库引用（送达时转成元数据尾巴；进程内易失，重启即丢——前端以草稿为准）。 */
  private readonly knowledgeRefs = new Map<string, readonly KnowledgeRef[]>()
  private readonly stops: Array<() => void> = []
  private disposed = false

  constructor(ctx: Context, config: SessionInboxConfig = {}) {
    this.ctx = ctx
    this.admissionTimeoutMs = Math.max(1, Math.trunc(config.admissionTimeoutMs ?? DEFAULT_ADMISSION_TIMEOUT_MS))
    this.retryDelayMs = Math.max(1, Math.trunc(config.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS))
    this.maxRetryDelayMs = Math.max(this.retryDelayMs, Math.trunc(config.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS))
    this.maxBackgroundRetries = Math.max(1, Math.trunc(config.maxBackgroundRetries ?? DEFAULT_MAX_BACKGROUND_RETRIES))
    // 轮末 / 新会话 / 状态回到 idle 都唤醒既有队列（单执行纤维，不并发第二条）。
    this.stops.push(ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      this.kick(String(session.id))
    }))
    this.stops.push(ctx.on('agent/created', ({ agent }) => {
      this.kick(String(agent.id))
      return undefined
    }))
    this.stops.push(ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.kick(String(agent.id))
    }))
    // 只唤醒**已有活 agent** 的会话；没有活 agent 的等 agent/created（不替用户提前 resume）。
    const store = this.requireStoreOrUndefined()
    if (store !== undefined) {
      try {
        /**
         * 启动扫描也要能容忍坏行：先隔离确定性坏数据，再只唤醒正常 pending。
         * 暂时性存储异常（如库锁）不能让引擎启动即崩，等新输入 / 恢复扫描再试。
         */
        const corrupt = isolateCorruptPendingSessionInputs(store)
        if (corrupt.length > 0) this.logIsolatedCorrupt(corrupt)
        for (const row of listAllPendingSessionInputs(store)) {
          if (this.agentsOf()?.get(SessionId(row.sessionId)) !== undefined) this.kick(row.sessionId)
        }
      } catch {
        // 暂时性存储异常：启动照常，队列在后续 kick 时重试。
      }
    }
  }

  submit(input: SessionInboxSubmitInput): SessionInboxSubmitView {
    const store = this.requireStore('sessionInbox.submit')
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
    if (sessionId.length === 0) throw new Error('sessionInbox.submit: sessionId 必须是非空字符串')
    if (!store.hasSession(sessionId)) throw new Error(`sessionInbox.submit: 会话 ${sessionId} 不存在`)
    const kind: SessionInputKind = input.kind ?? 'USER_MESSAGE'
    const controlKind = kind === 'CONTROL' ? input.controlKind : undefined
    if (kind === 'CONTROL' && controlKind === undefined) throw new Error('sessionInbox.submit: 控制命令必须声明 controlKind（CLEAR / COMPACT）')
    if (kind === 'CONTROL' && (input.text !== undefined || (input.images?.length ?? 0) > 0 || input.fileContextBlock !== undefined || input.replyQuoteBlock !== undefined || (input.knowledgeRefs?.length ?? 0) > 0)) {
      throw new Error('sessionInbox.submit: 控制命令不得携带消息正文 / 附件 / 知识库引用（绝不作为普通提示词发给模型）')
    }
    if ((input.knowledgeRefs?.length ?? 0) > VAULT_LIMITS.knowledgeRefsPerMessage) {
      throw new Error(`sessionInbox.submit: 一条消息最多 ${VAULT_LIMITS.knowledgeRefsPerMessage} 个知识库引用（收到 ${String(input.knowledgeRefs?.length)}）`)
    }
    const text = typeof input.text === 'string' ? input.text : ''
    const hasFileContext = typeof input.fileContextBlock === 'string' && input.fileContextBlock.length > 0
    if (kind === 'USER_MESSAGE' && text.trim().length === 0 && (input.images?.length ?? 0) === 0 && !hasFileContext) {
      throw new Error('sessionInbox.submit: 普通消息必须有正文或附件')
    }
    const delivery: SessionInputDelivery = kind === 'CONTROL' ? 'QUEUE' : (input.delivery ?? 'STEER')
    const inputId = normalizeId(input.inputId) ?? `input-${randomUUID()}`
    const now = Date.now()
    /**
     * U1：写入 pin 只随普通消息入队；控制命令带 write 是调用方错误（fail loud，不静默丢）。
     * 形状不合法 → `undefined`（降级为普通文本；不会产生任何写入）。
     */
    const write: SessionInputWritePayload | undefined = kind === 'CONTROL' ? undefined : parseSessionInputWritePayload(input.write)
    if (kind === 'CONTROL' && input.write !== undefined) {
      throw new Error('sessionInbox.submit: 控制命令不得携带写入 pin（写入是一次性的普通消息授权）')
    }
    const payload = kind === 'CONTROL'
      ? {}
      : {
          text,
          ...(input.images === undefined || input.images.length === 0 ? {} : { images: input.images }),
          ...(input.replyQuoteBlock ? { replyQuoteBlock: input.replyQuoteBlock } : {}),
          ...(hasFileContext ? { fileContextBlock: input.fileContextBlock } : {}),
          ...(write === undefined ? {} : { write }),
        }
    const result = insertSessionInputRecord(store, {
      inputId,
      ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
      sessionId,
      kind,
      ...(controlKind === undefined ? {} : { controlKind }),
      delivery,
      payload,
      now,
    })
    if (!result.inserted && result.conflict) {
      throw new Error(`sessionInbox.submit: inputId ${inputId} 已用于另一条载荷（同 id 不同内容）：拒绝静默复用`)
    }
    // 重复 pending 控制命令合并（compact / clear 重复点击不产生多重执行）。
    if (result.inserted && kind === 'CONTROL') {
      const merged = this.mergePendingControl(store, sessionId, result.record)
      if (merged !== undefined) return merged
    }
    if (result.inserted && input.knowledgeRefs !== undefined && input.knowledgeRefs.length > 0) {
      this.knowledgeRefs.set(inputId, input.knowledgeRefs)
    }
    if (result.inserted) {
      // 只在**新事实**上记录 Turn / 代际绑定；幂等命中沿用既有事实。
      const agent = this.agentsOf()?.get(SessionId(sessionId))
      if (agent !== undefined) {
        const open = this.openTurnOf(agent)
        if (open.open) this.admittedTurns.set(inputId, open.turn)
        this.admittedGenerations.set(inputId, agent.session.surface.contentGeneration)
      }
      // 新输入是「人工恢复」信号：清掉退避停泵计数，重新尝试投递。
      this.resetBackgroundFailures(sessionId)
      this.kick(sessionId)
      return { ...viewOf(result.record), deduplicated: false, merged: false }
    }
    return { ...viewOf(result.record), deduplicated: true, merged: false }
  }

  cancel(input: { inputId: string; reason?: string }): SessionInboxMutationView {
    const store = this.requireStore('sessionInbox.cancel')
    const result = cancelSessionInputRecord(store, {
      inputId: input.inputId,
      now: Date.now(),
      ...(input.reason === undefined ? {} : { reason: input.reason }),
    })
    if (result.ok) {
      this.admittedTurns.delete(input.inputId)
      this.admittedGenerations.delete(input.inputId)
      this.knowledgeRefs.delete(input.inputId)
    }
    return {
      ok: result.ok,
      input: result.record ?? getSessionInputRecord(store, input.inputId) ?? null,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    }
  }

  reclassify(input: { inputId: string; delivery: SessionInputDelivery }): SessionInboxMutationView {
    const store = this.requireStore('sessionInbox.reclassify')
    if (input.delivery !== 'STEER' && input.delivery !== 'QUEUE') throw new Error('sessionInbox.reclassify: delivery 必须是 STEER / QUEUE')
    const result = reclassifySessionInputRecord(store, { inputId: input.inputId, delivery: input.delivery, now: Date.now() })
    if (result.ok) {
      const row = result.record!
      this.resetBackgroundFailures(row.sessionId)
      // 改档后重新唤醒：改成 STEER 且正在忙 → 立即尝试安全点注入；改成 QUEUE → 轮末推进。
      this.kick(row.sessionId)
    }
    return {
      ok: result.ok,
      input: result.record ?? getSessionInputRecord(store, input.inputId) ?? null,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    }
  }

  list(input: { sessionId: string; limit?: number; pendingOnly?: boolean }): SessionInboxListView {
    const store = this.requireStore('sessionInbox.list')
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
    if (sessionId.length === 0) throw new Error('sessionInbox.list: sessionId 必须是非空字符串')
    const limit = input.limit === undefined ? 50 : Math.max(1, Math.trunc(input.limit))
    return {
      generatedAt: Date.now(),
      pending: scanPendingSessionInputs(store, sessionId, limit).records,
      recent: listRecentSessionInputs(store, sessionId, { limit, ...(input.pendingOnly === undefined ? {} : { pendingOnly: input.pendingOnly }) }),
    }
  }

  hasRuntime(): boolean {
    return this.runtime !== undefined
  }

  attachRuntime(runtime: SessionInboxRuntime | undefined): void {
    this.runtime = runtime
    if (runtime !== undefined) this.recoverPending()
  }

  recoverPending(): void {
    const store = this.requireStoreOrUndefined()
    if (store === undefined) return
    try {
      // 手动恢复（attachRuntime / 新输入触发）：清退避计数，先隔离坏行，再唤醒正常 pending。
      const corrupt = isolateCorruptPendingSessionInputs(store)
      if (corrupt.length > 0) this.logIsolatedCorrupt(corrupt)
      for (const row of listAllPendingSessionInputs(store)) {
        this.resetBackgroundFailures(row.sessionId)
        if (this.agentsOf()?.get(SessionId(row.sessionId)) !== undefined) this.kick(row.sessionId)
      }
    } catch {
      // 暂时性存储异常：等下一次新输入 / 手动 recoverPending。
    }
  }

  /**
   * claim 释放 / 移交后的定向唤醒：清退避、重试计数与上限，立即重新安排投递。
   * 与 `recoverPending()` 的「全库扫描」不同，它只碰一个会话，可由运行时高频安全调用。
   */
  wakeSession(sessionId: string): void {
    if (this.disposed) return
    this.resetBackgroundFailures(sessionId)
    this.kick(sessionId)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    for (const stop of this.stops.splice(0)) stop()
    for (const state of this.states.values()) {
      if (state.retryTimer !== null) clearTimeout(state.retryTimer)
      state.retryTimer = null
    }
    // 在途维护（clear / compact）等待其 abort 信号收尾；轮本身归 TaskRuntime，不在此 await。
    await Promise.allSettled([...this.states.values()].flatMap((state) => (state.maintenance === null ? [] : [state.maintenance])))
  }

  // ───────────────────────── 投递引擎 ─────────────────────────

  private kick(sessionId: string): void {
    if (this.disposed) return
    const state = this.stateOf(sessionId)
    /**
     * 暂时性异常达到上限后**真正停泵**：后续 turn/end、agent idle 等内部唤醒也不偷偷重试，
     * 只等新输入（submit 重置计数）、claim 释放后的 `wakeSession()` 或手动 `recoverPending()`。
     */
    if (state.backgroundFailures >= this.maxBackgroundRetries) return
    /**
     * 退避窗口内**普通事件不得绕过**：turn/end、agent/created、agent idle 等内部唤醒
     * 只说明「环境可能变了」，不能推翻存储忙 / 瞬时 IO 的退避节奏（否则 250ms 重试风暴）。
     * 只有显式恢复信号（新输入 / 改档 / recoverPending）会先清退避再 kick。
     */
    if (state.retryTimer !== null || state.backoffUntil > Date.now()) return
    // 已经有轮在跑：新输入若是 STEER，走安全点注入；否则等轮末。
    if (state.turn !== null) {
      this.background('steer', sessionId, () => this.deliverSteers(sessionId))
      return
    }
    if (this.scheduled.has(sessionId)) return
    this.scheduled.add(sessionId)
    queueMicrotask(() => {
      this.scheduled.delete(sessionId)
      this.background('pump', sessionId, () => this.pump(sessionId))
    })
  }

  /**
   * 后台投递入口（pump / steer）的统一异常兜底。
   *
   * 为什么必须有：这两个入口由 `void` / microtask 启动，没有调用方 await；SQLite busy 或
   * 库里坏行让 `listPendingSessionInputs` / `parsePayload` 抛错时，未处理的 Promise 拒绝会
   * 在 Node 24 上直接终止整个进程（整站闪退）。这里只收口**后台异步**错误：
   * - 行保持 ADMITTED（不静默丢消息），调度重试让存储恢复后继续投递；
   * - 记录安全摘要并限频写 stderr（只有错误类名 / 稳定码，不含消息正文 / 秘密）；
   * - 正常投递 / 幂等 / fail-closed 语义完全不变。
   *
   * `run` 返回「本次是否真正推进了记录」：**空跑（队列为空 / 全部因忙碌等下一轮）不清零
   * 连续失败计数**——否则一次空扫描就会把历史抖动洗掉，退避与停泵失去意义。
   */
  private background(where: 'pump' | 'steer', sessionId: string, run: () => Promise<boolean>): void {
    void run().then(
      (progressed) => {
        if (!progressed) return
        // 一次真实的存储扫描 / 投递成功完成 = 暂时性异常已过去；清计数，避免历史抖动把泵永久停掉。
        const state = this.stateOf(sessionId)
        if (state.backgroundFailures > 0) this.clearBackgroundFailures(sessionId)
      },
      (error: unknown) => this.backgroundFailure(where, sessionId, error),
    )
  }

  private backgroundFailure(where: 'pump' | 'steer', sessionId: string, error: unknown): void {
    const state = this.stateOf(sessionId)
    // 日志 / 审计只写安全错误类名或稳定 code：绝不透传 error.message（可能含 Key / 用户正文）。
    const message = errorTag(error)
    state.backgroundFailures += 1
    const failures = state.backgroundFailures
    state.lastBackgroundError = { where, message, at: Date.now() }
    // 限频：首次 + 每 20 次 + 停止时各一条，避免坏行 / 持续 busy 刷屏。
    const stopped = failures >= this.maxBackgroundRetries
    if (failures === 1 || failures % 20 === 0 || stopped) {
      process.stderr.write(
        stopped
          ? `[session-inbox] ${where} 后台投递连续 ${String(failures)} 次失败，已暂停自动重试（等新输入或 recoverPending 恢复）：${message}\n`
          : `[session-inbox] ${where} 后台投递异常（session=${sessionId}，连续 ${String(failures)} 次）：${message}\n`,
      )
    }
    if (stopped) return
    // 暂时性异常（存储忙 / 瞬时 IO）：指数退避，上限 maxRetryDelayMs；超限停泵等人工恢复。
    const delay = Math.min(this.retryDelayMs * 2 ** Math.min(failures - 1, 10), this.maxRetryDelayMs)
    this.scheduleRetry(sessionId, delay)
  }

  /** 投递成功（真实推进过记录）：清连续失败计数与退避窗口；在途重试定时器让它自然到期。 */
  private clearBackgroundFailures(sessionId: string): void {
    const state = this.stateOf(sessionId)
    state.backgroundFailures = 0
    state.lastBackgroundError = null
    state.backoffUntil = 0
    state.claimRetries = 0
    state.claimWarningLogged = false
  }

  /** 显式恢复（新输入 / 改档 / recoverPending）：清计数并**取消退避定时器**，立即重新尝试。 */
  private resetBackgroundFailures(sessionId: string): void {
    const state = this.stateOf(sessionId)
    this.clearBackgroundFailures(sessionId)
    if (state.retryTimer !== null) {
      clearTimeout(state.retryTimer)
      state.retryTimer = null
    }
  }

  /** 已隔离坏行的安全摘要：只含稳定错误码，不含原始 payload。 */
  private logIsolatedCorrupt(corrupt: ReadonlyArray<{ inputId: string; code: string }>): void {
    const fresh = corrupt.filter((item) => !this.isolatedCorruptRows.has(item.inputId))
    for (const item of fresh) this.isolatedCorruptRows.add(item.inputId)
    if (fresh.length === 0) return
    process.stderr.write(
      `[session-inbox] 已隔离 ${String(fresh.length)} 条坏 payload 输入为 FAILED（${INBOX_PAYLOAD_CORRUPT}；原始内容不记录）\n`,
    )
  }

  /** @returns 本次是否**真正推进了记录**（投递 / 隔离 / 标记失败）；空跑返回 false。 */
  private async pump(sessionId: string): Promise<boolean> {
    if (this.disposed || this.pumping.has(sessionId)) return false
    this.pumping.add(sessionId)
    try {
      const state = this.stateOf(sessionId)
      if (state.turn !== null || state.maintenance !== null) return false
      const store = this.requireStoreOrUndefined()
      if (store === undefined) return false
      /**
       * 先隔离**确定性坏 payload 行**：一行库内坏数据不能让整批 pending 永远抛错，
       * 更不能把紧跟其后的正常消息永久堵死。隔离是单行状态变化（FAILED + 审计），
       * 原始坏内容不进日志。
       */
      const corrupt = isolateCorruptPendingSessionInputs(store, { sessionId })
      if (corrupt.length > 0) this.logIsolatedCorrupt(corrupt)
      const isolated = corrupt.length > 0
      const rows = listPendingSessionInputs(store, sessionId)
      if (rows.length === 0) return isolated
      /**
       * 5A 保险丝：归档门禁已挡住正常路径，但毫秒级并发 / 历史残留仍可能让已归档会话
       * 留下待处理行。数据库显示已归档且本进程没有存活 Agent → 直接 fail-closed 结算，
       * 绝不再 `scheduleRetry` 空转（那会把只读会话的队列永久吊在 ADMITTED）。
       */
      if (this.settleArchivedColdSession(store, sessionId, rows)) return true
      const agent = await this.resolveAgent(sessionId)
      if (agent === undefined) {
        // 没有活 agent：等 agent/created 或退避重试；本次没有推进任何记录。
        this.scheduleRetry(sessionId)
        return isolated
      }
      /**
       * 先逐条判定**确定性永久违例**（旧代际等），不能被后面的临时 claim 占用掩盖。
       * 永久违例立即 fail-closed；只有仍然合法的待投递消息才进入 claim 检查。
       */
      const survivors = this.failPermanentRowViolations(rows, agent)
      const failedPermanent = survivors.length !== rows.length
      if (survivors.length === 0) {
        if (this.hasPending(sessionId)) this.kick(sessionId)
        return true
      }
      const guard = this.guardOf(store, sessionId, agent)
      if (!guard.ok) {
        if (isTransientClaimConflict(guard.code)) {
          // 旧任务指针指向他人占用的任务：只延迟投递，绝不把整批 pending 用户消息标 FAILED。
          this.deferClaimConflict('pump', sessionId, guard.code)
          return failedPermanent || isolated
        }
        for (const row of survivors) this.fail(row, guard.code, guard.message)
        return true
      }
      const open = this.openTurnOf(agent)
      const busy = open.open || agent.status === 'running'
      if (busy) {
        return (await this.deliverSteers(sessionId, agent, open)) || failedPermanent || isolated
      }
      const first = survivors[0]!
      if (first.kind === 'CONTROL') {
        const applied = await this.deliverControl(sessionId, agent, first)
        // 仅当控制命令真正终结（APPLIED / FAILED）才算推进；等待重试（仍 ADMITTED）不算。
        if (applied && this.hasPending(sessionId)) this.kick(sessionId)
        return applied
      }
      if (this.isAssistantSession(sessionId)) {
        const batchRows: SessionInputRecord[] = []
        for (const candidate of survivors) {
          if (candidate.kind !== 'USER_MESSAGE') break
          batchRows.push(candidate)
        }
        await this.startAssistantBatchTurn(sessionId, agent, batchRows)
        return true
      }
      await this.startTurn(sessionId, agent, first)
      /**
       * 启动新轮后补投其他 pending STEER。**必须重新读开放 Turn**：
       * 用启动前捕获的 Turn 号会把旧 Turn 的迟到输入误判为可插进新 Turn（旧 Run 误投）。
       */
      await this.deliverSteers(sessionId, agent, this.openTurnOf(agent))
      return true
    } finally {
      this.pumping.delete(sessionId)
    }
  }

  private failPermanentRowViolations(rows: readonly SessionInputRecord[], agent: Agent): SessionInputRecord[] {
    const generation = agent.session.surface.contentGeneration
    const failed = new Set<string>()
    for (const row of rows) {
      if (!isStaleContext(this.admittedGenerations.get(row.inputId), generation)) continue
      this.fail(row, 'stale-context', '接纳时的上下文代际已失效（agent 被重建），拒绝误投')
      failed.add(row.inputId)
    }
    return failed.size === 0 ? [...rows] : rows.filter((row) => !failed.has(row.inputId))
  }

  /**
   * 忙碌期只做安全点注入：STEER 按接纳顺序进 dsh next-step；绑定旧 Turn 的留到 QUEUE。
   *
   * @returns 本次是否投递 / 标记失败了至少一条记录（全部跳过 = false，不算推进）。
   */
  private async deliverSteers(sessionId: string, knownAgent?: Agent, knownOpen?: OpenTurnFacts): Promise<boolean> {
    if (this.disposed || this.steering.has(sessionId)) return false
    this.steering.add(sessionId)
    try {
      const store = this.requireStoreOrUndefined()
      if (store === undefined) return false
      // 忙碌期安全点注入同样先隔离坏行，避免 `listPendingSessionInputs` 被一行坏数据拖死。
      const corrupt = isolateCorruptPendingSessionInputs(store, { sessionId })
      if (corrupt.length > 0) this.logIsolatedCorrupt(corrupt)
      const isolated = corrupt.length > 0
      const rows = listPendingSessionInputs(store, sessionId).filter((row) => row.kind === 'USER_MESSAGE' && row.delivery === 'STEER')
      if (rows.length === 0) return isolated
      // 5A 保险丝：已归档且无存活 Agent → 直接 fail-closed，不空转重试。
      if (this.settleArchivedColdSession(store, sessionId, rows)) return true
      const agent = knownAgent ?? (await this.resolveAgent(sessionId))
      if (agent === undefined) return isolated
      // 永久行级违例（旧代际）先 fail-closed；临时 claim 占用不能掩盖它们。
      const survivors = this.failPermanentRowViolations(rows, agent)
      const failedPermanent = survivors.length !== rows.length
      if (survivors.length === 0) return true
      const guard = this.guardOf(store, sessionId, agent)
      if (!guard.ok) {
        if (isTransientClaimConflict(guard.code)) {
          // 忙碌期的 STEER 同样只延迟：等占用释放后再注入，不丢用户消息。
          this.deferClaimConflict('steer', sessionId, guard.code)
          return failedPermanent || isolated
        }
        for (const row of survivors) this.fail(row, guard.code, guard.message)
        return true
      }
      const open = knownOpen ?? this.openTurnOf(agent)
      if (!open.open && agent.status !== 'running') return failedPermanent || isolated
      let progressed = failedPermanent || isolated
      for (const row of survivors) {
        // 旧 Run 迟到：接纳时的 Turn 已收尾，绝不插进后面的 Turn（改走轮末 QUEUE）。
        if (!isSteerEligibleForTurn(this.admittedTurns.get(row.inputId), open.turn)) continue
        try {
          const message = createUserMessage({
            content: messageContent(row, this.knowledgeRefs.get(row.inputId)),
            source: { kind: 'user' },
          })
          agent.steer(message)
          this.admittedTurns.delete(row.inputId)
          this.knowledgeRefs.delete(row.inputId)
          this.markDelivered(row, { mode: 'steer', turn: open.turn })
          progressed = true
        } catch (error) {
          this.fail(row, 'steer-failed', errorTag(error))
          progressed = true
        }
      }
      return progressed
    } finally {
      this.steering.delete(sessionId)
    }
  }

  /** 晓灵步骤 2：当前句打完后，一次性取出队列中连续积压的用户消息合并为一轮交模型同时理解处理。 */
  private async startAssistantBatchTurn(sessionId: string, agent: Agent, rows: readonly SessionInputRecord[]): Promise<void> {
    if (rows.length === 0) return
    if (rows.length === 1) {
      await this.startTurn(sessionId, agent, rows[0]!)
      return
    }
    try {
      const textParts: string[] = []
      const images: ImageBlock[] = []
      const contextBlocks: string[] = []
      for (const row of rows) {
        const refs = this.knowledgeRefs.get(row.inputId)
        const blocks = messageContent(row, refs)
        for (const [index, block] of blocks.entries()) {
          if (block.type === 'text') {
            if (index > 0 && (block.text === row.payload.fileContextBlock || block.text === row.payload.replyQuoteBlock)) {
              contextBlocks.push(block.text)
            } else if (block.text.length > 0 && block.text !== '（发送了文件附件）') {
              textParts.push(block.text)
            }
          } else {
            images.push(block)
          }
        }
      }
      const leadText = textParts.length > 0
        ? textParts.join('\n\n')
        : contextBlocks.length > 0 ? '（发送了文件附件）' : ''
      const combinedContent: Array<{ type: 'text'; text: string } | ImageBlock> = [
        ...(leadText.length === 0 ? [] : [{ type: 'text' as const, text: leadText }]),
        ...images,
        ...contextBlocks.map((text) => ({ type: 'text' as const, text })),
      ]
      const message = createUserMessage({ content: combinedContent, source: { kind: 'user' } })
      this.runtime?.onAssistantFollowup?.(sessionId, String(message.id), rows.map(row => row.inputId))
      agent.followup(message)
      for (const row of rows) {
        this.knowledgeRefs.delete(row.inputId)
        this.admittedTurns.delete(row.inputId)
        this.markDelivered(row, { mode: 'followup', batchSize: rows.length })
      }
      const state = this.stateOf(sessionId)
      const promise = agent.whenIdle().then(() => undefined, () => undefined)
      state.turn = promise.finally(() => {
        state.turn = null
        this.kick(sessionId)
      })
    } catch (error) {
      for (const row of rows) {
        this.fail(row, 'turn-failed', errorTag(error))
      }
    }
  }

  /** 空闲 → 用入口挂上的同一编排链起一轮；纯对话组合或日常助手会话走裸 followup（不经过 TaskRuntime）。 */
  private async startTurn(sessionId: string, agent: Agent, row: SessionInputRecord): Promise<void> {
    if (this.runtime === undefined || this.isAssistantSession(sessionId)) {
      // 纯对话组合或日常助手独立轻量通道：直接 followup，不建 Task/Step/Run。
      try {
        const message = createUserMessage({ content: messageContent(row, this.knowledgeRefs.get(row.inputId)), source: { kind: 'user' } })
        this.runtime?.onAssistantFollowup?.(sessionId, String(message.id), [row.inputId])
        agent.followup(message)
        this.knowledgeRefs.delete(row.inputId)
        this.markDelivered(row, { mode: 'followup' })
        const state = this.stateOf(sessionId)
        // 轮本身归 dsh；这里只跟踪「何时可再推进」。拒绝也不能变成未处理 Promise 拒绝。
        const promise = agent.whenIdle().then(() => undefined, () => undefined)
        state.turn = promise.finally(() => {
          state.turn = null
          this.kick(sessionId)
        })
      } catch (error) {
        this.fail(row, 'turn-failed', errorTag(error))
      }
      return
    }
    const knowledgeRefs = this.knowledgeRefs.get(row.inputId)
    this.knowledgeRefs.delete(row.inputId)
    const text = appendKnowledgeRefFooter(row.payload.text ?? '', knowledgeRefs)
    const images = (row.payload.images ?? []) as readonly ImageBlock[]
    const fileContextBlock = typeof row.payload.fileContextBlock === 'string' && row.payload.fileContextBlock.length > 0
      ? row.payload.fileContextBlock
      : undefined
    const effectiveText = text.length > 0 || fileContextBlock === undefined ? text : '（发送了文件附件）'
    const admission = this.waitForUserMessage(sessionId, effectiveText)
    let running: Promise<unknown>
    try {
      const turnOptions = images.length > 0 || fileContextBlock !== undefined
        ? {
            ...(images.length === 0 ? {} : { images }),
            ...(fileContextBlock === undefined ? {} : { fileContextBlock }),
          }
        : undefined
      running = Promise.resolve(this.runtime.runTurn(agent, effectiveText, turnOptions))
    } catch (error) {
      admission.cancel()
      this.fail(row, 'turn-failed', errorTag(error))
      return
    }
    const outcome = await Promise.race([
      admission.promise.then((seq) => ({ kind: 'admitted' as const, seq })),
      running.then(
        () => ({ kind: 'finished' as const }),
        (error: unknown) => ({ kind: 'failed' as const, error }),
      ),
    ])
    const state = this.stateOf(sessionId)
    const tracked = running.then(() => undefined, () => undefined).finally(() => {
      if (state.turn === tracked) state.turn = null
      this.kick(sessionId)
    })
    state.turn = tracked
    if (outcome.kind === 'failed') {
      admission.cancel()
      // 轮执行器在消息进入上下文前就失败了：如实 FAILED，可重试（不是「已送达」）。
      this.fail(row, 'turn-failed', errorTag(outcome.error))
      return
    }
    this.admittedTurns.delete(row.inputId)
    this.markDelivered(row, {
      mode: 'turn',
      ...(outcome.kind === 'admitted' ? { userMessageSeq: outcome.seq } : { confirmed: false }),
    })
  }

  /** @returns 是否真正终结了记录（APPLIED / FAILED = true；仅 scheduleRetry 保持 ADMITTED = false）。 */
  private async deliverControl(sessionId: string, agent: Agent, row: SessionInputRecord): Promise<boolean> {
    const context = this.sessionContextOf()
    if (context === undefined) {
      // session-context 未挂载（组合缺行）：不伪造成功，留 ADMITTED 等重试。
      this.scheduleRetry(sessionId)
      return false
    }
    const state = this.stateOf(sessionId)
    const run = context.performControl({
      kind: row.controlKind === 'CLEAR' ? 'CLEAR' : 'COMPACT',
      agent,
      inputId: row.inputId,
    })
    state.maintenance = run.then(() => undefined, () => undefined).finally(() => {
      state.maintenance = null
      this.kick(sessionId)
    })
    let outcome: Awaited<typeof run>
    try {
      outcome = await run
    } catch (error) {
      this.fail(row, 'control-failed', errorTag(error))
      return true
    }
    if (outcome.ok) {
      this.markDelivered(row, { mode: 'control', controlKind: row.controlKind, ...outcome.detail })
      return true
    }
    if (outcome.retryable === true) {
      this.scheduleRetry(sessionId)
      return false
    }
    /**
     * #15：`outcome.error` 可能拼进上游异常原文 / 命令输出甚至密钥，绝不落进 `session_inputs.error`。
     * 只保留清洗后的稳定 code；详细原因留在受控服务日志里。
     */
    const safeCode = safeErrorToken(outcome.code) ?? 'UNKNOWN_ERROR'
    this.fail(row, safeCode, '控制命令失败（详细原因见服务日志；不回写原始异常文本）')
    return true
  }

  /**
   * 有界延迟 claim 冲突：消息保持 ADMITTED，退避重试；达到上限后停泵等新输入 /
   * claim 释放后的 `wakeSession()` / 手动 recoverPending。
   * 绝不批量 fail()（那会把用户消息伪装成「发送失败」且永久丢失）。
   */
  private deferClaimConflict(where: 'pump' | 'steer', sessionId: string, code: string): void {
    const state = this.stateOf(sessionId)
    state.claimRetries += 1
    if (state.claimRetries >= this.maxBackgroundRetries) {
      if (!state.claimWarningLogged) {
        state.claimWarningLogged = true
        process.stderr.write(
          `[session-inbox] ${where} 任务占用冲突（${safeErrorToken(code) ?? 'claim-conflict'}）连续 ${String(state.claimRetries)} 次：`
          + '暂停自动重试（待处理消息保持 ADMITTED；新输入 / claim 释放后的唤醒 / recoverPending 可恢复）\n',
        )
      }
      return
    }
    const delay = Math.min(this.retryDelayMs * 2 ** Math.min(state.claimRetries - 1, 10), this.maxRetryDelayMs)
    this.scheduleRetry(sessionId, delay)
  }

  private fail(row: SessionInputRecord, code: string, message: string): void {
    const store = this.requireStoreOrUndefined()
    if (store === undefined) return
    markSessionInputFailed(store, { inputId: row.inputId, now: Date.now(), error: `${code}: ${message}`, detail: { code } })
    this.admittedTurns.delete(row.inputId)
    this.admittedGenerations.delete(row.inputId)
  }

  private markDelivered(row: SessionInputRecord, detail: Record<string, unknown>): void {
    const store = this.requireStoreOrUndefined()
    if (store === undefined) return
    markSessionInputDelivered(store, { inputId: row.inputId, now: Date.now(), detail })
    this.admittedGenerations.delete(row.inputId)
  }

  /** 重复 pending 控制命令合并：同会话同 control_kind 的 ADMITTED 行只保留最早一条。 */
  private mergePendingControl(store: EngineStore, sessionId: string, row: SessionInputRecord): SessionInboxSubmitView | undefined {
    if (row.kind !== 'CONTROL') return undefined
    const pending = scanPendingSessionInputs(store, sessionId, 200).records.filter((candidate) => candidate.kind === 'CONTROL' && candidate.controlKind === row.controlKind)
    const keeper = pending[0]
    if (keeper === undefined || keeper.inputId === row.inputId) return undefined
    // 新行撤销，重复点击合并到既有 pending 行；审计留痕。
    cancelSessionInputRecord(store, { inputId: row.inputId, now: Date.now(), reason: 'merged-into-pending-control' })
    recordSessionInputMerge(store, { inputId: row.inputId, sessionId, mergedInto: keeper.inputId, now: Date.now() })
    this.admittedTurns.delete(row.inputId)
    this.admittedGenerations.delete(row.inputId)
    return { ...viewOf(keeper), deduplicated: false, merged: true, mergedInto: keeper.inputId }
  }

  private hasPending(sessionId: string): boolean {
    const store = this.requireStoreOrUndefined()
    return store !== undefined && scanPendingSessionInputs(store, sessionId, 1).records.length > 0
  }

  private isAssistantSession(sessionId: string): boolean {
    const store = this.requireStoreOrUndefined()
    if (store === undefined) return false
    return getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.origin)?.value === ASSISTANT_SESSION_ORIGIN
  }

  private isReadOnlyArchiveSession(store: EngineStore, sessionId: string): boolean {
    if (getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.archived)?.value === true) return true
    const legacy = getSessionSettingRecord(store, sessionId, SESSION_SETTING_KEYS.legacyArchive)?.value
    return legacy === true || legacy === '1'
  }

  private guardOf(store: EngineStore, sessionId: string, agent: Agent): { ok: true } | { ok: false; code: string; message: string } {
    const row = store.sessionRow(sessionId)
    const archived = this.isReadOnlyArchiveSession(store, sessionId)
    const claim = this.isAssistantSession(sessionId) ? undefined : this.runtime?.claimGuardForSession?.(sessionId)
    return evaluateDeliveryGuard(
      {
        sessionExists: row !== undefined,
        archived,
        subagent: row?.header.origin === 'subagent',
        claimOk: claim === undefined ? true : claim.ok,
        ...(claim?.code === undefined ? {} : { claimCode: claim.code }),
        ...(claim?.message === undefined ? {} : { claimMessage: claim.message }),
      },
      { sessionId, agentSessionId: String(agent.id) },
    )
  }

  /**
   * 5A 保险丝（`pump` / `deliverSteers` 共用）：库内显示会话已归档且本进程没有存活
   * Agent 时，把待处理行直接结算为 FAILED（稳定码 `session-archived`）并返回 true。
   *
   * 正常情况下归档门禁会先拒绝归档；这里只兜毫秒并发与历史残留，绝不空转重试。
   */
  private settleArchivedColdSession(
    store: EngineStore,
    sessionId: string,
    rows: readonly SessionInputRecord[],
  ): boolean {
    if (rows.length === 0) return false
    const live = this.agentsOf()?.get(SessionId(sessionId))
    if (live !== undefined) return false
    const archived = this.isReadOnlyArchiveSession(store, sessionId)
    if (!archived) return false
    for (const row of rows) {
      this.fail(row, 'session-archived', `拒绝投递：会话 ${sessionId} 已归档（只读）`)
    }
    return true
  }

  private async resolveAgent(sessionId: string): Promise<Agent | undefined> {
    const agents = this.agentsOf()
    if (agents === undefined) return undefined
    const existing = agents.get(SessionId(sessionId))
    if (existing !== undefined) return existing
    const store = this.requireStoreOrUndefined()
    if (store === undefined) return undefined
    const row = store.sessionRow(sessionId)
    if (row === undefined || row.header.origin === 'subagent') return undefined
    if (this.isReadOnlyArchiveSession(store, sessionId)) return undefined
    const selection = this.defaultSelectionOf()
    if (selection === undefined) return undefined
    try {
      const handle = await agents.resume({ resumeSessionId: SessionId(sessionId), agentOptions: selection })
      return handle.agent
    } catch {
      return undefined
    }
  }

  private openTurnOf(agent: Agent): OpenTurnFacts {
    const projections = this.getService('sessionProjections') as
      | { stateOf(session: unknown, key: 'turnBoundary'): { openTurnStartSeq: unknown; lastTurn?: unknown } | undefined }
      | undefined
    const state = projections?.stateOf(agent.session, 'turnBoundary')
    if (state === undefined) return { open: agent.status === 'running', turn: 0 }
    return {
      open: state.openTurnStartSeq !== null && state.openTurnStartSeq !== undefined,
      turn: typeof state.lastTurn === 'number' ? state.lastTurn : 0,
    }
  }

  /** 观察「这条消息真的进入会话日志」再记 DELIVERED（不把已提交伪报成已送达）。 */
  private waitForUserMessage(sessionId: string, text: string): { promise: Promise<number>; cancel: () => void } {
    let stop: (() => void) | undefined
    let timer: NodeJS.Timeout | undefined
    let settle!: (seq: number) => void
    const promise = new Promise<number>((resolve) => {
      settle = resolve
    })
    const finish = (seq: number | null): void => {
      if (seq === null) return
      stop?.()
      if (timer !== undefined) clearTimeout(timer)
      settle(seq)
    }
    stop = this.ctx.on('session/event', (session, event) => {
      if (String(session.id) !== sessionId || event.type !== 'user/message') return
      const message = event.data as unknown as { content?: Array<{ type?: string; text?: string }> }
      const first = message.content?.find((block) => block.type === 'text')
      if (first?.text !== text) return
      finish(Number(event.seq))
    })
    timer = setTimeout(() => {
      // 超时不是失败：轮执行器可能仍在队列里；只把观察器收掉，由轮结果决定状态。
      stop?.()
    }, this.admissionTimeoutMs)
    timer.unref?.()
    return {
      promise,
      cancel: () => {
        stop?.()
        if (timer !== undefined) clearTimeout(timer)
      },
    }
  }

  private scheduleRetry(sessionId: string, delayMs = this.retryDelayMs): void {
    if (this.disposed) return
    const state = this.stateOf(sessionId)
    if (state.retryTimer !== null) return
    const delay = Math.max(1, Math.trunc(delayMs))
    // 退避窗口：普通事件触发的 kick 在窗口内直接返回；到期定时器才重新尝试。
    state.backoffUntil = Date.now() + delay
    state.retryTimer = setTimeout(() => {
      state.retryTimer = null
      state.backoffUntil = 0
      this.kick(sessionId)
    }, delay)
    state.retryTimer.unref?.()
  }

  private stateOf(sessionId: string): SessionRuntimeState {
    let state = this.states.get(sessionId)
    if (state === undefined) {
      state = { turn: null, maintenance: null, retryTimer: null, backoffUntil: 0, backgroundFailures: 0, lastBackgroundError: null, claimRetries: 0, claimWarningLogged: false }
      this.states.set(sessionId, state)
    }
    return state
  }

  private requireStore(where: string): EngineStore {
    const store = this.requireStoreOrUndefined()
    if (store === undefined) throw new Error(`${where}: 组合里没有持久化真源（sessionPersistence.store）`)
    return store
  }

  private requireStoreOrUndefined(): EngineStore | undefined {
    const persistence = this.getService('sessionPersistence') as { store?: EngineStore } | undefined
    return persistence?.store
  }

  private agentsOf(): { get(id: SessionId): Agent | undefined; resume(input: { resumeSessionId: SessionId; agentOptions: { provider: string; model: string; reasoningEffort?: string } }): Promise<{ agent: Agent }> } | undefined {
    return this.getService('agents') as never
  }

  private defaultSelectionOf(): { provider: string; model: string; reasoningEffort?: string } | undefined {
    const seam = this.getService('agentDefaultModel') as
      | { currentSelection?: () => { provider?: unknown; model?: unknown; reasoningEffort?: unknown } }
      | undefined
    const selection = seam?.currentSelection?.()
    if (selection === undefined || typeof selection.provider !== 'string' || typeof selection.model !== 'string') return undefined
    if (selection.provider.length === 0 || selection.model.length === 0) return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.length > 0 ? { reasoningEffort: selection.reasoningEffort } : {}),
    }
  }

  private sessionContextOf(): { performControl(input: { kind: 'CLEAR' | 'COMPACT'; agent: Agent; inputId: string }): Promise<{ ok: boolean; code?: string; error?: string; retryable?: boolean; detail?: Record<string, unknown> }> } | undefined {
    return this.getService('sessionContext') as never
  }

  private getService(name: string): unknown {
    const ctx = this.ctx as unknown as { get?: (serviceName: string) => unknown }
    if (typeof ctx.get === 'function') {
      try {
        return ctx.get(name)
      } catch {
        return undefined
      }
    }
    return (this.ctx as unknown as Record<string, unknown>)[name]
  }
}

function normalizeId(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length === 0 ? undefined : trimmed
}

function viewOf(record: SessionInputRecord): SessionInboxSubmitView {
  return {
    inputId: record.inputId,
    sessionId: record.sessionId,
    kind: record.kind,
    controlKind: record.controlKind,
    delivery: record.delivery,
    status: record.status,
    createdAt: record.createdAt,
    deduplicated: false,
    merged: false,
  }
}

function messageContent(
  row: SessionInputRecord,
  knowledgeRefs?: readonly KnowledgeRef[],
): Array<{ type: 'text'; text: string } | ImageBlock> {
  const text = appendKnowledgeRefFooter(row.payload.text ?? '', knowledgeRefs)
  const images = (row.payload.images ?? []) as ImageBlock[]
  const fileContextBlock = typeof row.payload.fileContextBlock === 'string' && row.payload.fileContextBlock.length > 0
    ? row.payload.fileContextBlock
    : undefined
  const leadText = text.length > 0 || fileContextBlock === undefined ? text : '（发送了文件附件）'
  return [
    ...(leadText.length === 0 ? [] : [{ type: 'text' as const, text: leadText }]),
    ...images,
    ...(fileContextBlock === undefined ? [] : [{ type: 'text' as const, text: fileContextBlock }]),
    ...(row.payload.replyQuoteBlock ? [{ type: 'text' as const, text: row.payload.replyQuoteBlock }] : []),
  ]
}

const SAFE_ERROR_NAMES: ReadonlySet<string> = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'EvalError',
  'AbortError',
  'TimeoutError',
  'AggregateError',
  'DOMException',
])

const SAFE_ERROR_CODES: ReadonlyArray<RegExp> = [
  /^E[A-Z0-9_]{2,24}$/u,
  /^SQLITE_[A-Z0-9_]{1,32}$/u,
  /^EXIT_[A-Z0-9_]{1,36}$/u,
]

/** 项目命名空间显式集合；段内只允许小写字母 / 数字 / 连字符（收紧旧宽泛正则）。 */
const SAFE_PROJECT_NAMESPACES: ReadonlySet<string> = new Set([
  'bus',
  'task',
  'inbox',
  'keychain',
  'auth',
  'sandbox',
  'vault',
  'mcp',
  'web',
  'guardrail',
  'control',
])
const SAFE_PROJECT_CODE = /^([a-z]+)\/([a-z0-9]+(?:-[a-z0-9]+)*)$/u

function isSafeProjectCode(value: string): boolean {
  const match = SAFE_PROJECT_CODE.exec(value)
  if (match === null) return false
  const [, namespace, rest] = match
  return namespace !== undefined && rest !== undefined
    && SAFE_PROJECT_NAMESPACES.has(namespace)
    && rest.length <= 36
}

/** 把任意错误标签清洗成受控 token；不合规返回 `undefined`（调用方回退 UNKNOWN_ERROR）。 */
export function safeErrorToken(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0) return undefined
  if (SAFE_ERROR_NAMES.has(value)) return value
  const controlled = SAFE_ERROR_CODES.some((pattern) => pattern.test(value)) || isSafeProjectCode(value)
  return controlled ? value : undefined
}

/**
 * 错误的安全标签：只取**受控类名 / 稳定 code**，绝不携带 message 原文。
 *
 * 为什么：SQLite / 子进程 / Keychain 的异常 message 经常拼进命令输出、用户正文甚至密钥；
 * 本文件会把失败原因写进 `session_inputs.error` 与审计表，一旦原文落盘就无法撤回。
 * name / code 本身也可能被注入，或直接就是一个短伪密钥（例如 `sk-exampleSecret123`）；
 * 因此两者都只放行受控枚举 / 系统码 / 项目命名空间，不合规统一回退 `UNKNOWN_ERROR`。
 */
export function errorTag(error: unknown): string {
  if (error instanceof Error) {
    // 6A：`name` 只读一次——防止 getter 在校验时给安全类名、拼输出时变脸成密钥。
    const name: unknown = error.name
    if (typeof name !== 'string' || !SAFE_ERROR_NAMES.has(name)) return 'UNKNOWN_ERROR'
    const rawCode = (error as { code?: unknown }).code
    if (typeof rawCode !== 'string' || rawCode.length === 0) return name
    const code = safeErrorToken(rawCode)
    return code === undefined ? 'UNKNOWN_ERROR' : `${name}（code=${code}）`
  }
  return typeof error
}

export function apply(ctx: Context, config: SessionInboxConfig = {}): void {
  const service = new SessionInbox(ctx, config)
  ctx.provide('sessionInbox', service)
  ctx.effect(function* lifecycle() {
    yield async () => {
      await service.dispose()
    }
  }, 'session-inbox lifecycle')
}
