import type { HumanInputReplyTo } from '@personal/event-bus/reply-quote'
import type { PageResponse } from '@personal/event-bus/envelope'
import { ChatClient, setSharedChatClient } from './protocol/client.ts'
import { rpc, type RpcOutcome } from './protocol/rpc.ts'
import { setGapHandler, disposeChatScheduler, useChatStore } from './store/chat-store.ts'
import { useSessionStore } from './store/session-store.ts'
import { describeTaskWriteFailure, sessionActorArg } from './store/actor-session.ts'
import { busyRejectionNotice, describeTransportFailure } from './store/message-notice.ts'
import { isRetryUnjustified, type RetryBasisInput } from './store/retry-basis.ts'
import { repairSeqGap } from './store/gap-repair.ts'
import { conversationBusy } from './ui/conversation-projection.ts'
import type {
  InboxDelivery,
  InboxListResponse,
  InboxMutationResponse,
  InboxStatus,
  InboxSubmitResponse,
  SessionContextStatusResponse,
  SessionControlResponse,
  SessionRedoResponse,
  SessionSideQuestionResponse,
  SessionUndoResponse,
} from '@personal/event-bus/session-inbox-contract'
import type { KnowledgeRef } from '@personal/event-bus/vault-contract'

/**
 * 进程级单例：把网络层（ChatClient）与容器（zustand store）接起来。
 *
 * 为什么放在 React 之外：连接的生命周期比任何组件都长（严格模式的双挂载、
 * 页面内视图切换都不该重连），也让 E2E 的「重连」只有一个入口。
 */
let client: ChatClient | undefined
/** 缺口修复在途标记：同一时刻只跑一条补拉链（flush 可能在修复期间反复触发）。 */
let repairing = false

export function startSession(): void {
  if (client !== undefined) return
  const session = new ChatClient({
    onStatus: (status) => {
      useChatStore.getState().setConnection(status)
    },
    onSnapshot: (snapshot, topic) => {
      useChatStore.getState().pushFrame(snapshot, topic)
      useSessionStore.getState().noteSnapshot(topic)
    },
    onFollowFrame: (frame, topic) => {
      useChatStore.getState().pushFrame(frame, topic)
    },
    onStreamError: (error) => {
      useChatStore.getState().setNotice({ kind: 'error', code: error.code, message: error.message })
      useSessionStore.getState().noteStreamError(error.code, error.message)
    },
  })
  client = session
  setSharedChatClient(session)
  setGapHandler(() => {
    void runGapRepair(session)
  })
  session.start()
}

async function runGapRepair(session: ChatClient): Promise<void> {
  if (repairing) return
  repairing = true
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (useChatStore.getState().chat.gap === null) return
      const topic = session.getTopic()
      if (topic === undefined) break
      const repaired = await repairSeqGap({
        readState: () => useChatStore.getState().chat,
        fetchPage: async (afterSeq, limit) => {
          const outcome = await rpc<PageResponse>('bus/page', { topic, afterSeq, limit })
          if (!outcome.ok || outcome.value === undefined) return null
          return outcome.value
        },
        applyEvents: (events) => {
          // session.ts 捕获的是发起补拉时的主题；切走后 guard 已变，旧页结果会被丢弃。
          useChatStore.getState().applyFramesNow(events.map((envelope) => ({ kind: 'event', envelope })), topic)
        },
      })
      if (repaired && useChatStore.getState().chat.gap === null) return
    }
  } catch {
    // 网络 / 协议异常：交给既有重连路径（新代 = 新快照）。
  } finally {
    repairing = false
  }
  session.forceReconnect()
}

/** 状态条 / 鉴权提示页上的「重试」。 */
export function retryConnection(): void {
  client?.reconnectNow()
}

/**
 * 当前会话主题（`session:<id>`）；未连接 / 尚无主题时 undefined。
 *
 * 输入器草稿隔离需要「当前会话」这一事实（T02 的命令端口通过本函数取，而不是
 * 让组件直接读 chat-store / 主题字符串）。主题是 store 的既有投影，不新增第二来源。
 */
export function currentSessionTopic(): string | undefined {
  const topic = useChatStore.getState().chat.topic
  return typeof topic === 'string' && topic.length > 0 ? topic : undefined
}

export function stopSession(): void {
  client?.stop()
  client = undefined
  setSharedChatClient(undefined)
  repairing = false
  setGapHandler(undefined)
  // 调度器生命周期跟随会话进程：保留的 rAF / 定时器在停用后不得再写 store。
  disposeChatScheduler()
}

export async function submitText(
  text: string,
  attachments?: readonly { attachmentId: string }[],
  knowledgeRefs?: readonly KnowledgeRef[],
  replyTo?: HumanInputReplyTo,
): Promise<boolean> {
  const trimmed = text.trim()
  if (trimmed.length === 0) return false
  const store = useChatStore.getState()
  /** R2 · A2 同法：绑定提交发起时的会话；迟到回执按 resolution-time 归属核对。 */
  const owner = submissionOwner()
  if (client === undefined) {
    writeNoticeIfOwned({ kind: 'error', code: 'client/not-started', message: '连接还没有建立，消息没有发出' }, owner)
    return false
  }
  // 避免 T02 的视觉禁用尚未接线时把消息发进错误的会话）。
  if (useSessionStore.getState().switching) {
    writeNoticeIfOwned({ kind: 'error', code: 'session/switching', message: '正在切换会话：等新会话快照到达后再发送' }, owner)
    return false
  }
  if (client.isArchived()) {
    writeNoticeIfOwned({ kind: 'error', code: 'session/archived', message: '归档会话只读：先恢复会话再发送' }, owner)
    return false
  }
  if (store.connection.kind !== 'live') {
    // R2：预检即离线 → 请求没有进入网络，可以诚实说「没有发出」。
    writeNoticeIfOwned(describeTransportFailure({ phase: 'preflight', operation: 'message' }), owner)
    return false
  }
  store.setSubmitting(true)
  try {
    const outcome = await client.submit(trimmed, attachments, undefined, knowledgeRefs, replyTo)
    switch (outcome.kind) {
      case 'accepted':
        // R2：迟到成功只清发起会话的提示；切走后不重新会话的 notice。
        clearNoticeIfOwned(owner)
        return true
      case 'aborted':
        // 切会话主动中止：不是失败，也不该在旧会话上留错误提示。
        return false
      case 'rejected':
        writeNoticeIfOwned({ kind: 'error', code: outcome.code, message: outcome.message }, owner)
        return false
      case 'offline':
        // R2：预检已 live，这一支只可能是请求途中异常 → 结果未知，不能断言「没有发出」。
        writeNoticeIfOwned(describeTransportFailure({ phase: 'transport', operation: 'message' }), owner)
        return false
      default:
        writeNoticeIfOwned({ kind: 'error', code: outcome.code, message: outcome.message }, owner)
        return false
    }
  } finally {
    store.setSubmitting(false)
  }
}

/**
 * 方案 15 T02 · 输入队列（普通消息）的提交前置检查。
 *
 * 与 `submitText` 同一组事实（连接 / 切换 / 归档 / 会话归属），只是提交终点换成
 * `bus/inboxSubmit`：先持久接纳（ADMITTED），送达由后端在安全点完成。
 * 绝不在前端把「已接纳」说成「模型已看到」。
 */
function inboxGuard(sessionId: string): { ok: true } | { ok: false; code: string; message: string } {
  const store = useChatStore.getState()
  if (client === undefined) {
    return { ok: false, code: 'client/not-started', message: '连接还没有建立，消息没有发出' }
  }
  if (useSessionStore.getState().switching) {
    return { ok: false, code: 'session/switching', message: '正在切换会话：等新会话快照到达后再发送' }
  }
  if (client.isArchived()) {
    return { ok: false, code: 'session/archived', message: '归档会话只读：先恢复会话再发送' }
  }
  if (store.connection.kind !== 'live') {
    return { ok: false, code: 'client/offline', message: '未连接：消息没有发出，稍后重试' }
  }
  // 会话在提交瞬间被切走：不能写进新会话（旧请求的迟到响应由 store 代次丢弃）。
  const target = client.getSessionId()
    ?? useSessionStore.getState().currentSessionId
    ?? undefined
  if (target !== undefined && target !== sessionId) {
    return { ok: false, code: 'session/stale-target', message: '会话已切换：这条输入没有提交到新会话' }
  }
  return { ok: true }
}

/**
 * TODO-A · A2：拒收反馈的会话归属边界（resolution-time）。
 *
 * 迟到的拒收回执只属于**发起提交的会话**；用户已经切走时不把旧错误写进当前界面。
 * `currentSessionId === null`（启动窗口，尚未采纳任何会话）不压制——避免把真实失败静默掉。
 *
 * R2：绑定侧允许 `null`（提交那一刻既没有主题也没有当前会话）。这种「无主人」的回执
 * 在界面已经有会话之后同样按迟到处理——不能把旧请求的错误写进后来采纳的会话。
 */
export function rejectionBelongsToCurrentSession(currentSessionId: string | null, submittedSessionId: string | null): boolean {
  if (currentSessionId === null) return true
  if (submittedSessionId === null) return false
  return currentSessionId === submittedSessionId
}

/**
 * R2：提交发起时的会话（A2 归属核对的绑定值）。主题优先——切换会话时 `currentSessionId`
 * 先变、主题后变，主题才是「这条请求实际发去了哪个会话」。
 */
function submissionOwner(): string | null {
  return client?.getSessionId() ?? useSessionStore.getState().currentSessionId ?? null
}

/** 按 A2 归属边界写一次性提示（迟到回执不落当前界面）。 */
function writeNoticeIfOwned(
  notice: { kind: 'error' | 'info'; code: string; message: string; title?: string },
  submittedSessionId: string | null,
): void {
  const current = useSessionStore.getState().currentSessionId
  if (!rejectionBelongsToCurrentSession(current, submittedSessionId)) return
  useChatStore.getState().setNotice(notice)
}

/**
 * R2：迟到**成功**回执的清理边界——只有提交所属会话仍是当前会话才清提示。
 * 切走后到达的成功回执不得清掉新会话的提示（S4 同类旁路）。
 */
function clearNoticeIfOwned(submittedSessionId: string | null): void {
  const current = useSessionStore.getState().currentSessionId
  if (!rejectionBelongsToCurrentSession(current, submittedSessionId)) return
  useChatStore.getState().setNotice(null)
}

function rejectInbox(
  guard: { code: string; message: string },
  submittedSessionId: string,
  options: { busy?: boolean } = {},
): InboxSubmitOutcome {
  // R2：忙时插话的技术性拒收换成一句人话（技术码进 title）；其它路径逐字保持。
  const friendly = options.busy === true ? busyRejectionNotice(guard.code, guard.message) : null
  writeNoticeIfOwned(friendly ?? { kind: 'error', code: guard.code, message: guard.message }, submittedSessionId)
  return { accepted: false, code: guard.code, message: guard.message }
}

/** `bus/inboxSubmit` 的回执（接纳 ≠ 送达）。 */
export interface InboxSubmitOutcome {
  accepted: boolean
  inputId?: string
  status?: InboxStatus
  delivery?: InboxDelivery
  deduplicated?: boolean
  merged?: boolean
  code?: string
  message?: string
}

/** 提交一条普通消息到持久输入队列（默认 STEER；显式 QUEUE = 本轮结束后推进）。 */
export async function submitInboxText(
  sessionId: string,
  text: string,
  delivery?: InboxDelivery,
  knowledgeRefs?: readonly KnowledgeRef[],
  options: {
    /** U1：稳定幂等键（写入 pin 的编号与消息标记同源，网络重试不会重复入队）。 */
    inputId?: string
    /** U1：用户已确认的结构化写入 pin（形状由服务端把关；不可解析 → 普通文本）。 */
    write?: {
      path: string
      content: string
      intent: 'createIfAbsent' | 'replaceIfVersion'
      expectedSha256?: string
    }
  } = {},
): Promise<InboxSubmitOutcome> {
  const trimmed = text.trim()
  if (trimmed.length === 0) return { accepted: false, code: 'composer/empty', message: '消息为空' }
  /**
   * R2：绑定「发起那一刻这一轮是否在跑」——忙时插话被技术性拒收时给人话短句；
   * 回执在轮末到达不会把忙时路径误判成空闲（与 CHAT-SEND-REJECT 的 idleAtSend 同口径）。
   */
  const busyAtSubmit = conversationBusy(useChatStore.getState().chat)
  const guard = inboxGuard(sessionId)
  if (!guard.ok) return rejectInbox(guard, sessionId, { busy: busyAtSubmit })
  const store = useChatStore.getState()
  store.setSubmitting(true)
  try {
    const outcome = await rpc<InboxSubmitResponse>('bus/inboxSubmit', {
      sessionId,
      text: trimmed,
      ...(delivery === undefined ? {} : { delivery }),
      ...(knowledgeRefs === undefined || knowledgeRefs.length === 0 ? {} : { knowledgeRefs }),
      ...(options.inputId === undefined ? {} : { inputId: options.inputId }),
      ...(options.write === undefined ? {} : { write: options.write }),
    })
    if (!outcome.ok) {
      const failure = {
        code: outcome.error?.code ?? `bus/inboxSubmit-http-${outcome.status}`,
        message: outcome.error?.message ?? '输入没有被接纳',
      }
      return rejectInbox(failure, sessionId, { busy: busyAtSubmit })
    }
    if (outcome.value === undefined) {
      return rejectInbox({ code: 'bus/inboxSubmit-empty', message: '接纳回执为空' }, sessionId, { busy: busyAtSubmit })
    }
    // R2：迟到成功只清发起会话的提示。
    clearNoticeIfOwned(sessionId)
    return {
      accepted: true,
      inputId: outcome.value.inputId,
      status: outcome.value.status,
      delivery: outcome.value.delivery,
      deduplicated: outcome.value.deduplicated,
      merged: outcome.value.merged,
    }
  } catch {
    // R2：预检已 live，抛出 = 请求途中异常 → 送达未知（不冒充「没发出」）。
    return rejectInbox(describeTransportFailure({ phase: 'transport', operation: 'message' }), sessionId, { busy: busyAtSubmit })
  } finally {
    store.setSubmitting(false)
  }
}

export interface ContextControlOutcome {
  accepted: boolean
  inputId?: string
  controlKind?: 'CLEAR' | 'COMPACT'
  status?: InboxStatus
  deduplicated?: boolean
  merged?: boolean
  code?: string
  message?: string
}

async function submitControl(
  endpoint: 'bus/sessionClear' | 'bus/sessionCompact',
  sessionId: string,
): Promise<ContextControlOutcome> {
  const guard = inboxGuard(sessionId)
  if (!guard.ok) {
    const rejected = rejectInbox(guard, sessionId)
    return { accepted: false, code: rejected.code, message: rejected.message }
  }
  const store = useChatStore.getState()
  store.setSubmitting(true)
  try {
    const outcome = await rpc<SessionControlResponse>(endpoint, { sessionId })
    if (!outcome.ok) {
      const failure = {
        code: outcome.error?.code ?? `${endpoint}-http-${outcome.status}`,
        message: outcome.error?.message ?? '控制命令没有被接纳',
      }
      // R2 / A2 同法：拒收提示按提交会话归属，不直写全局 notice（迟到不串新会话）。
      const rejected = rejectInbox(failure, sessionId)
      return { accepted: false, code: rejected.code, message: rejected.message }
    }
    if (outcome.value === undefined) {
      const failure = { code: `${endpoint}-empty`, message: '控制命令回执为空' }
      const rejected = rejectInbox(failure, sessionId)
      return { accepted: false, code: rejected.code, message: rejected.message }
    }
    // R2：迟到成功只清发起会话的提示。
    clearNoticeIfOwned(sessionId)
    return {
      accepted: true,
      inputId: outcome.value.inputId,
      controlKind: outcome.value.controlKind,
      status: outcome.value.status,
      deduplicated: outcome.value.deduplicated,
      merged: outcome.value.merged,
    }
  } catch {
    // R2：预检已 live，抛出 = 请求途中异常 → 结果未知，不能断言「没有发出」。
    const rejected = rejectInbox(describeTransportFailure({ phase: 'transport', operation: 'control' }), sessionId)
    return { accepted: false, code: rejected.code, message: rejected.message }
  } finally {
    store.setSubmitting(false)
  }
}

/** `bus/sessionClear`：清空后续模型上下文（历史仍保留；Task/Run 零接触）。 */
export function clearSessionContext(sessionId: string): Promise<ContextControlOutcome> {
  return submitControl('bus/sessionClear', sessionId)
}

/** `bus/sessionCompact`：压缩上下文（默认排队到轮末；失败不替换旧上下文）。 */
export function compactSessionContext(sessionId: string): Promise<ContextControlOutcome> {
  return submitControl('bus/sessionCompact', sessionId)
}

/** D7 `bus/sessionSideQuestion`：独立只读旁问（不写会话历史）。 */
export function askSessionSideQuestion(sessionId: string, question: string): Promise<RpcOutcome<SessionSideQuestionResponse>> {
  return rpc<SessionSideQuestionResponse>('bus/sessionSideQuestion', { sessionId, question })
}

/** D7 `bus/sessionUndo`：撤销最近一次纯对话输入；prompt 回输入器。 */
export function undoSessionConversation(sessionId: string): Promise<RpcOutcome<SessionUndoResponse>> {
  return rpc<SessionUndoResponse>('bus/sessionUndo', { sessionId })
}

/** D7 `bus/sessionRedo`：恢复最近一次 undo（发送新输入后失效）。 */
export function redoSessionConversation(sessionId: string): Promise<RpcOutcome<SessionRedoResponse>> {
  return rpc<SessionRedoResponse>('bus/sessionRedo', { sessionId })
}

/** `bus/inboxList`：pending + 最近（只读；队列 UI 的唯一读面）。 */
export function loadInboxList(sessionId: string, limit?: number): Promise<RpcOutcome<InboxListResponse>> {
  return rpc<InboxListResponse>('bus/inboxList', {
    sessionId,
    ...(limit === undefined ? {} : { limit }),
  })
}

/** `bus/inboxCancel`：送达前取消（已送达会被结构化拒绝，不伪称撤回）。 */
export function cancelInboxInput(inputId: string, reason?: string): Promise<RpcOutcome<InboxMutationResponse>> {
  return rpc<InboxMutationResponse>('bus/inboxCancel', {
    inputId,
    ...(reason === undefined || reason.trim().length === 0 ? {} : { reason }),
  })
}

/** `bus/inboxReclassify`：STEER ↔ QUEUE（仅 ADMITTED 普通消息）。 */
export function reclassifyInboxInput(
  inputId: string,
  delivery: InboxDelivery,
): Promise<RpcOutcome<InboxMutationResponse>> {
  return rpc<InboxMutationResponse>('bus/inboxReclassify', { inputId, delivery })
}

/** `bus/sessionContextStatus`：clear 边界 / 压缩检查点 / 崩溃残留（诊断详情用）。 */
export function loadSessionContextStatus(sessionId: string): Promise<RpcOutcome<SessionContextStatusResponse>> {
  return rpc<SessionContextStatusResponse>('bus/sessionContextStatus', { sessionId })
}

export async function decideAuthorization(
  gate: {
    taskId: string
    authorization?: { tool: string; action: string; resource: string; paramDigest: string; argv?: string[] }
  },
  decision: 'approve' | 'deny',
): Promise<boolean> {
  const store = useChatStore.getState()
  const authorization = gate.authorization
  if (authorization === undefined) {
    store.setNotice({ kind: 'error', code: 'client/invalid-gate', message: '这张卡片没有授权参数，无法提交' })
    return false
  }
  try {
    const outcome = await rpc<{
      ok: boolean
      alreadyGranted?: boolean
      resumed?: boolean
      error?: { code: string; message: string }
    }>('bus/authorizationDecision', {
      taskId: gate.taskId,
      decision,
      tool: authorization.tool,
      action: authorization.action,
      resource: authorization.resource,
      paramDigest: authorization.paramDigest,
      ...sessionActorArg(),
    })
    if (!outcome.ok) {
      const code = outcome.error?.code ?? 'client/offline'
      store.setNotice({
        kind: 'error',
        code,
        message: outcome.error === undefined
          ? '服务不可达：授权决定没有送达'
          : describeTaskWriteFailure(code, outcome.error.message),
      })
      return false
    }
    if (outcome.value?.ok !== true) {
      store.setNotice({
        kind: 'error',
        code: outcome.value?.error?.code ?? 'bus/authorization-failed',
        message: outcome.value?.error?.message ?? '授权决定被拒绝',
      })
      return false
    }
    store.clearHumanGate(gate.taskId)
    store.setNotice({
      kind: 'info',
      code: decision === 'approve' ? 'client/authorization-approved' : 'client/authorization-denied',
      message: decision === 'approve'
        ? outcome.value.alreadyGranted === true
          ? outcome.value.resumed === true
            ? '这次授权已被处理（先到先得）：任务已恢复'
            : '这张卡已被处理过（授权已消费，或任务已在别的等待点）：没有重复授权'
          : outcome.value.resumed === true
            ? `已批准：${(authorization.argv ?? [authorization.tool]).join(' ')}（一次性授权，任务已恢复）`
            : `已批准：${(authorization.argv ?? [authorization.tool]).join(' ')}（一次性授权；任务未自动恢复，请按当前等待点处理）`
        : '已拒绝这次授权：没有执行；可换方案后点「继续任务」',
    })
    return true
  } catch {
    store.setNotice({ kind: 'error', code: 'client/offline', message: '服务不可达：授权决定没有送达' })
    return false
  }
}

export async function approveCompletion(taskId: string): Promise<boolean> {
  const store = useChatStore.getState()
  try {
    const outcome = await rpc<{ ok: boolean; completed?: boolean; reason?: string; error?: { code: string; message: string } }>(
      'bus/approveCompletion',
      { taskId, ...sessionActorArg() },
    )
    if (!outcome.ok) {
      const code = outcome.error?.code ?? 'client/offline'
      store.setNotice({
        kind: 'error',
        code,
        message: outcome.error === undefined
          ? '服务不可达：确认验收没有送达'
          : describeTaskWriteFailure(code, outcome.error.message),
      })
      return false
    }
    const value = outcome.value
    if (value?.ok !== true) {
      store.setNotice({
        kind: 'error',
        code: value?.error?.code ?? 'bus/approve-completion-failed',
        message: value?.error?.message ?? '确认验收失败（网络或服务不可用）',
      })
      return false
    }
    store.clearHumanGate(taskId)
    store.setNotice({
      kind: 'info',
      code: 'client/completion-approved',
      message: value.completed === true
        ? '已确认验收：任务完成'
        : `已确认验收：任务未收口${value.reason === undefined ? '' : `（${value.reason}）`}`,
    })
    return true
  } catch {
    store.setNotice({ kind: 'error', code: 'client/offline', message: '服务不可达：确认验收没有送达' })
    return false
  }
}

export async function resumeTask(
  taskId: string,
  retryBasis?: RetryBasisInput,
): Promise<{ ok: boolean; needsBasis: boolean }> {
  const store = useChatStore.getState()
  try {
    const outcome = await rpc<{ ok: boolean; resumed?: boolean; error?: { code: string; message: string } }>(
      'bus/resumeTask',
      {
        taskId,
        ...(retryBasis === undefined ? {} : { retryBasis }),
        ...sessionActorArg(),
      },
    )
    if (!outcome.ok) {
      const code = outcome.error?.code ?? 'client/offline'
      store.setNotice({
        kind: 'error',
        code,
        message: outcome.error === undefined
          ? '服务不可达：恢复请求没有送达'
          : describeTaskWriteFailure(code, outcome.error.message),
      })
      return { ok: false, needsBasis: false }
    }
    const value = outcome.value
    if (value?.ok !== true) {
      if (retryBasis === undefined && isRetryUnjustified(value?.error?.code)) {
        store.setNotice({
          kind: 'info',
          code: value.error?.code ?? 'EXIT_RETRY_UNJUSTIFIED',
          message: value.error?.message ?? '这个任务停在验证器收敛：继续重试必须说明这次相对上次改了什么。',
        })
        return { ok: false, needsBasis: true }
      }
      store.setNotice({
        kind: 'error',
        code: value?.error?.code ?? 'bus/resume-failed',
        message: value?.error?.message ?? '恢复任务失败',
      })
      return { ok: false, needsBasis: false }
    }
    store.clearHumanGate(taskId)
    // RESUME-FEEDBACK-01：回执只报已确认的动作事实——这里只把任务离开暂停（不建 Run、不驱动模型）。
    store.setNotice({ kind: 'info', code: 'client/task-resumed', message: '任务已恢复，正在自动继续执行。' })
    return { ok: true, needsBasis: false }
  } catch {
    store.setNotice({ kind: 'error', code: 'client/offline', message: '服务不可达：恢复请求没有送达' })
    return { ok: false, needsBasis: false }
  }
}

export async function interruptRun(): Promise<boolean> {
  const store = useChatStore.getState()
  if (client === undefined) {
    store.setNotice({ kind: 'error', code: 'client/not-started', message: '连接还没有建立，无法打断' })
    return false
  }
  if (store.connection.kind !== 'live') {
    store.setNotice({ kind: 'error', code: 'client/offline', message: '未连接：无法打断' })
    return false
  }
  try {
    const outcome = await client.interrupt()
    if (outcome.kind === 'accepted') {
      // P2 修单：按服务端真实结果分流——「没有运行中的任务」不是打断成功。
      store.setNotice({
        kind: 'info',
        code: outcome.interrupted ? 'client/interrupt' : 'client/no-active-run',
        message: outcome.interrupted
          ? '已请求打断当前一轮（安全点收尾；打断期间排队的消息会保留到下一轮）'
          : '当前没有运行中的任务',
      })
      return outcome.interrupted
    }
    if (outcome.kind === 'rejected') {
      store.setNotice({ kind: 'error', code: outcome.code, message: outcome.message })
      return false
    }
    store.setNotice({ kind: 'error', code: 'client/offline', message: '未连接：无法打断' })
    return false
  } catch {
    store.setNotice({ kind: 'error', code: 'client/offline', message: '未连接：无法打断' })
    return false
  }
}
