import type { FollowFrame } from '@personal/event-bus/envelope'
import { create } from 'zustand'
import type { ConnectionStatus } from '../protocol/client.ts'
import { applyFrame, createEmptyChatState, repairTerminalText, type ChatState } from './apply-frame.ts'

/**
 * zustand 容器：`ChatState`（纯推导结果）+ 连接状态 + 一次性提示。
 *
 * 渲染调度采用 **rAF + 50ms 定时器双出口**：
 * - rAF 仍是主路径：帧先入队，下一个动画帧一次 commit，把一帧内到达的多条 delta
 *   合并成一次渲染（≤60 次/秒），也把「快照 + 紧随其后的历史帧」压成同一次提交；
 * - 定时器是兜底：后台标签、被遮挡窗口、内嵌 WebView 或省电模式会节流 / 暂停 rAF，
 *   旧实现只有 rAF 一条出口，已接收帧会永远滞留在队列（用户看到「消息不上屏」）。
 * - 两个出口共享**同一个在途调度**：先到者提交并取消另一个，迟到回调只 no-op；
 *   reset / dispose 同时清队列与两个出口，绝不把旧回调带到新会话。
 * 连接状态不进纯函数（它没有事件来源，是网络层事实）。
 */

export interface Notice {
  kind: 'error' | 'info'
  code: string
  message: string
  /**
   * R2：技术细节（原始码 / 服务端长句）。只作悬停 title 与排障出口，**不进正文**；
   * 空串 / 缺省时渲染侧不占位。
   */
  title?: string
}

export interface ChatStore {
  chat: ChatState
  connection: ConnectionStatus
  /** 提交失败 / 被拒的一次性提示（错误卡片）。 */
  notice: Notice | null
  /** 有命令在途（只影响按钮文案，不锁输入框）。 */
  submitting: boolean
  guardTopic: string | null
  setConnection(status: ConnectionStatus): void
  setNotice(notice: Notice | null): void
  /**
   * R2：关闭按钮**只清本条**——传入当前渲染的那一条；期间换了一条新提示则 no-op
   * （不误清别的动作 / 别的会话刚写的提示）。缺省参数 = 无条件关闭（兼容旧调用）。
   */
  dismissNotice(notice?: Notice): void
  setSubmitting(submitting: boolean): void
  /** 入队一帧（快照 / 持久事件 / 瞬态事件），下一个 rAF 或 50ms 定时兜底提交；topic 与守卫不符则丢。 */
  pushFrame(frame: FollowFrame, topic?: string): boolean
  /** 同步折叠一组帧（缺口补拉用：不经过 rAF，立刻可读补拉结果）。 */
  applyFramesNow(frames: FollowFrame[], topic?: string): void
  /** GAP 补拉成功：用磁盘原文替换该 callId 的终端视图。 */
  repairTerminal(callId: string, text: string): void
  /** 立即清空消息视图（换会话 / 重置时用）；传 topic 同时设置旧代守卫。 */
  resetChat(topic?: string | null): void
  /** 终端条「清屏」：只清本地视图数组（会话日志不动，下次快照会重建）。 */
  clearTools(): void
  clearHumanGate(taskId: string): void
}

/** 待提交队列：模块级，不进 store（它不参与渲染）。 */
let queue: FollowFrame[] = []
/**
 * 唯一在途调度。rAF 与定时器共用同一张令牌：
 * - 先到者提交 → 清掉令牌并取消另一个出口；
 * - 迟到回调发现 `flushToken !== token` → 直接 no-op，不会重复 flush，
 *   也不会误清掉后续新调度。
 */
let flushToken: { raf: number | null; timer: ReturnType<typeof setTimeout> | null } | null = null
/** 定时兜底：50ms（≤ rAF 正常 16.7ms 的 3 帧内必达，不放大既有节流频率）。 */
const FLUSH_FALLBACK_MS = 50
/** 最近一次帧到达时刻：只留在模块内，不进 store（避免流式帧触发外壳重渲染）。 */
let lastArrivalAt: number | null = null
let gapHandler: (() => void) | undefined

export function setGapHandler(handler: (() => void) | undefined): void {
  gapHandler = handler
}

/**
 * 最后一次收到帧的**本地**时刻（离线数据年龄的唯一来源）。
 *
 * 为什么不放进 store：帧到达每次 flush 写一次，写进 store 会让整个外壳跟着流式帧重渲染。
 * 外壳只在连接状态变化或离线时钟推进时读它，既不丢数据年龄，也不引入逐帧外壳刷新。
 */
export function getLastDataAt(): number | null {
  return lastArrivalAt
}

function commit(frames: FollowFrame[]): void {
  if (frames.length === 0) return
  useChatStore.setState((state) => ({ chat: frames.reduce(applyFrame, state.chat) }))
  // 持久 seq 出现缺口：不自行修补，交给网络层重连拿新快照。
  if (useChatStore.getState().chat.gap !== null) gapHandler?.()
}

function cancelScheduled(token: { raf: number | null; timer: ReturnType<typeof setTimeout> | null }): void {
  if (token.raf !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(token.raf)
  if (token.timer !== null) clearTimeout(token.timer)
}

/** 取消当前调度并清空队列（reset / dispose 共用；两个出口一起清）。 */
function clearScheduler(): void {
  if (flushToken !== null) {
    cancelScheduled(flushToken)
    flushToken = null
  }
  queue = []
}

function runScheduled(token: { raf: number | null; timer: ReturnType<typeof setTimeout> | null }): void {
  // 迟到 / 已取消的回调：只 no-op，不能 flush 新队列，也不能误清新调度。
  if (flushToken !== token) return
  flushToken = null
  cancelScheduled(token)
  const frames = queue
  queue = []
  commit(frames)
}

function scheduleFlush(): void {
  if (flushToken !== null) return
  const token: { raf: number | null; timer: ReturnType<typeof setTimeout> | null } = { raf: null, timer: null }
  flushToken = token
  // rAF 是主路径；不存在（Node / 极端 WebView）或调用即抛时只靠定时器，不报错。
  if (typeof requestAnimationFrame === 'function') {
    try {
      token.raf = requestAnimationFrame(() => runScheduled(token))
    } catch {
      token.raf = null
    }
  }
  token.timer = setTimeout(() => runScheduled(token), FLUSH_FALLBACK_MS)
}

/** 立即提交当前队列（只给内部 / 已由调度器触发的路径；不改变对外 API）。 */
function flushNow(): void {
  if (flushToken !== null) {
    cancelScheduled(flushToken)
    flushToken = null
  }
  const frames = queue
  queue = []
  commit(frames)
}

/**
 * 停用容器（页面卸载 / stopSession / 测试隔离）：取消 rAF 与定时器并清空待提交帧。
 * `resetChat` 只负责换会话，本函数负责整个调度器的生命周期收尾。
 */
export function disposeChatScheduler(): void {
  clearScheduler()
}

export const useChatStore = create<ChatStore>((set) => ({
  chat: createEmptyChatState(),
  connection: { kind: 'idle' },
  notice: null,
  submitting: false,
  guardTopic: null,
  setConnection: (connection) => {
    set({ connection })
  },
  setNotice: (notice) => {
    set({ notice })
  },
  dismissNotice: (notice) => {
    set((state) => (notice === undefined || state.notice === notice ? { notice: null } : state))
  },
  setSubmitting: (submitting) => {
    set({ submitting })
  },
  pushFrame: (frame, topic) => {
    const actual = frameTopic(frame, topic)
    const guard = useChatStore.getState().guardTopic
    if (guard === null) {
      // 初次连接由第一帧快照认领主题；之后旧主题的迟到帧才有东西可比。
      if (actual !== undefined) set({ guardTopic: actual })
    } else if (actual !== undefined && actual !== guard) {
      return false
    }
    lastArrivalAt = Date.now()
    queue.push(frame)
    /**
     * 首帧快照立即提交：切换 / 重连时用户最需要先看到「会话已就位」，
     * 不必再等一帧；后续增量仍走 rAF + 定时器攒批。
     * 队列非空时不插队（保持既有顺序：先到的旧帧 → 快照覆盖，结果仍是快照为准）。
     */
    if (frame.kind === 'snapshot' && queue.length === 1) {
      flushNow()
    } else {
      scheduleFlush()
    }
    return true
  },
  applyFramesNow: (frames, topic) => {
    if (frames.length === 0) return
    const actual = frames.map((frame) => frameTopic(frame, topic)).find((value) => value !== undefined)
    const guard = useChatStore.getState().guardTopic
    if (guard === null) {
      if (actual !== undefined) set({ guardTopic: actual })
    } else if (actual !== undefined && actual !== guard) {
      return
    }
    lastArrivalAt = Date.now()
    set((state) => ({ chat: frames.reduce(applyFrame, state.chat) }))
  },
  repairTerminal: (callId, text) => {
    set((state) => ({ chat: repairTerminalText(state.chat, callId, text) }))
  },
  resetChat: (topic) => {
    clearScheduler()
    lastArrivalAt = null
    set({ chat: createEmptyChatState(), notice: null, guardTopic: topic === undefined ? null : topic })
  },
  clearTools: () => {
    set((state) => ({
      chat: { ...state.chat, tools: [], toolsDropped: 0, terminals: [], terminalsDropped: 0 },
    }))
  },
  clearHumanGate: (taskId) => {
    set((state) => {
      if (state.chat.humanGates[taskId] === undefined) return state
      const next = { ...state.chat.humanGates }
      delete next[taskId]
      return { chat: { ...state.chat, humanGates: next } }
    })
  },
}))

/** 帧主题：调用方显式给的最优先；快照自身带 topic；其余帧只能靠调用方（无主题时返回 undefined）。 */
function frameTopic(frame: FollowFrame, topic?: string): string | undefined {
  if (topic !== undefined) return topic
  return frame.kind === 'snapshot' ? frame.topic : undefined
}
