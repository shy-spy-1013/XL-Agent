import type { ConnectionStatus } from '../protocol/client.ts'
import type { ChatState } from '../store/apply-frame.ts'

/**
 * 对话区「诚实状态」推导（纯函数，方案 13）。
 *
 * 旧实现只有 `rows.length === 0 → 还没有消息` 一条判断：连接失败 / 快照未到时
 * 也会显示成「这个会话是空的」，用户无法区分「真的没有历史」「还在加载」
 * 「加载失败但旧数据还在」。这里把四种事实显式分开：
 *
 * - `loading`：会话切换 / 首连 / 等首份快照，历史尚未就位；
 * - `empty`：快照已到达且确实没有消息（真实空会话）；
 * - `failed-empty`：加载失败且没有可展示的旧数据；
 * - `failed-stale`：加载失败但保留上次成功加载的数据（消息不消失）。
 *
 * 输入只来自两个既有事实源：chat-store（消息投影 + 主题）和连接状态；
 * 不新增第二份「会话是否加载」状态，也不读时间 / 随机数。
 */

export type ConversationPhase = 'loading' | 'empty' | 'ready' | 'failed-empty' | 'failed-stale'

export interface ConversationLoadError {
  code: string
  message: string
}

export interface ConversationStatusInput {
  chat: ChatState
  connection: ConnectionStatus
  /** session-store 的切换中标记（切换期间旧视图已清空，不能显示成空会话）。 */
  switching: boolean
  /** 会话内容加载失败（快照超时 / 流级错误）；列表 / 重命名等命令错误不传进来。 */
  loadError: ConversationLoadError | null
  /** 当前渲染行数（含流式行）；由调用方从 rowsOf 得到，避免这里重复推导。 */
  rowCount: number
  /** 离线旧数据年龄文案（可选；来自 getLastDataAt，不在这里读时钟）。 */
  dataAgeText?: string | null
}

export interface ConversationStatusView {
  phase: ConversationPhase
  title: string | null
  detail: string | null
  /** 异常时可见的重试入口；loading / empty / ready 不显示。 */
  canRetry: boolean
  errorCode: string | null
}

export function describeConversationStatus(input: ConversationStatusInput): ConversationStatusView {
  const hasData =
    input.chat.topic !== null
    || input.chat.messages.length > 0
    || input.chat.streaming !== null
    || input.rowCount > 0

  if (input.switching) {
    return {
      phase: 'loading',
      title: '正在切换会话…',
      detail: '等新会话快照到达；到达前不能发送消息。',
      canRetry: false,
      errorCode: null,
    }
  }

  if (!hasData) {
    if (input.loadError !== null) {
      return failedEmpty(input.loadError.message, input.loadError.code, true)
    }
    switch (input.connection.kind) {
      case 'idle':
        return loading('正在准备连接…', '连接建立后会加载这个会话的历史消息。')
      case 'connecting':
        return loading('正在加载会话…', `正在连接（第 ${input.connection.attempt} 次），历史消息还没有加载。`)
      case 'live':
        return loading('正在加载历史消息…', '连接已建立，等第一份快照到达。')
      case 'reconnecting':
        return failedEmpty(`连接中断（第 ${input.connection.attempt} 次重试）：历史消息还没有加载。`, 'client/reconnecting', true)
      case 'offline':
        return failedEmpty('当前离线：历史消息还没有加载。恢复网络后会自动重试。', 'client/offline', true)
      case 'auth-failed':
        return failedEmpty('鉴权失败：需要重新打开带 token 的 URL。', 'client/auth-failed', true)
      case 'incompatible':
        return failedEmpty(`协议不兼容：${input.connection.detail}`, 'bus/schema-incompatible', true)
      case 'stopped':
        return failedEmpty('连接已停止：历史消息没有加载。', 'client/stopped', false)
      default:
        return loading('正在加载会话…', '历史消息还没有到达。')
    }
  }

  if (input.loadError !== null) {
    return failedStale(input.loadError.message, input.loadError.code, input.dataAgeText ?? null)
  }
  if (input.connection.kind === 'live') {
    if (input.rowCount === 0) {
      return {
        phase: 'empty',
        title: '还没有消息',
        detail: '在下面输入一句话开始对话。',
        canRetry: false,
        errorCode: null,
      }
    }
    return { phase: 'ready', title: null, detail: null, canRetry: false, errorCode: null }
  }
  // 有旧数据但连接不健康：保留消息，明确标注「这是上次的数据」。
  return failedStale(connectionFailureText(input.connection), connectionFailureCode(input.connection), input.dataAgeText ?? null)
}

function loading(title: string, detail: string): ConversationStatusView {
  return { phase: 'loading', title, detail, canRetry: false, errorCode: null }
}

function failedEmpty(detail: string, code: string, canRetry: boolean): ConversationStatusView {
  return {
    phase: 'failed-empty',
    title: '会话加载失败',
    detail,
    canRetry,
    errorCode: code,
  }
}

function failedStale(detail: string, code: string, dataAgeText: string | null): ConversationStatusView {
  const age = dataAgeText === null ? '' : `（数据年龄：${dataAgeText}）`
  return {
    phase: 'failed-stale',
    title: '加载失败，正在显示上次的数据',
    detail: `${detail}${age} 恢复后会继续补齐；也可以手动重试。`,
    canRetry: true,
    errorCode: code,
  }
}

function connectionFailureText(connection: ConnectionStatus): string {
  switch (connection.kind) {
    case 'reconnecting':
      return `连接中断，正在第 ${connection.attempt} 次重试。`
    case 'offline':
      return '当前离线。'
    case 'connecting':
      return `正在重新连接（第 ${connection.attempt} 次）。`
    case 'auth-failed':
      return '鉴权失败：需要重新打开带 token 的 URL。'
    case 'incompatible':
      return `协议不兼容：${connection.detail}`
    case 'stopped':
      return '连接已停止。'
    default:
      return '连接状态异常。'
  }
}

function connectionFailureCode(connection: ConnectionStatus): string {
  switch (connection.kind) {
    case 'reconnecting':
      return 'client/reconnecting'
    case 'offline':
      return 'client/offline'
    case 'connecting':
      return 'client/connecting'
    case 'auth-failed':
      return 'client/auth-failed'
    case 'incompatible':
      return 'bus/schema-incompatible'
    case 'stopped':
      return 'client/stopped'
    default:
      return 'client/unknown'
  }
}
