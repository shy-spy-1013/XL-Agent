import { create } from 'zustand'
import { composerCommandPort } from './ComposerRuntime.ts'

/**
 * 纯对话失败后的显式重试（D1）。
 *
 * 纪律：
 * - **保留原输入与错误事实**：重试只是把同一段文本重新提交，不删除错误行；
 * - **重复点击只产生一个有效轮次**：同一错误行在 `sending` / `accepted` 状态下的再次点击
 *   一律 no-op（不是靠按钮视觉，状态本身守住）；
 * - **工具型 Turn 不在这里重放**：`blockedByTools` 由投影给出，调用方不渲染重试按钮；
 * - 提交走输入器同一个命令端口（`bus/inboxSubmit`），不新开通道、不伪造送达。
 */

type RetryStatus = 'sending' | 'accepted' | 'failed'

export interface RetryEntry {
  status: RetryStatus
  /** 失败时的真实原因（展示用；不覆盖错误卡原文）。 */
  message?: string
}

interface ConversationRetryState {
  byKey: Record<string, RetryEntry>
  retry(input: {
    errorKey: string
    sessionId: string
    text: string
    submit?: (input: { sessionId: string; text: string }) => Promise<{ accepted: boolean; code?: string; message?: string }>
  }): Promise<RetryEntry>
  clear(errorKey?: string): void
}

/** 重试状态的隔离键：错误行 key 只在同一会话内有意义，不跨 Session 复用。 */
export function retryKeyOf(sessionId: string | undefined, errorKey: string): string {
  return sessionId === undefined || sessionId.length === 0 ? errorKey : `${sessionId}:${errorKey}`
}

export const useConversationRetry = create<ConversationRetryState>((set, get) => ({
  byKey: {},
  async retry(input) {
    const key = retryKeyOf(input.sessionId, input.errorKey)
    const current = get().byKey[key]
    if (current?.status === 'sending' || current?.status === 'accepted') return current
    set((state) => ({
      byKey: { ...state.byKey, [key]: { status: 'sending' } },
    }))
    try {
      const submitFn = input.submit ?? ((payload: { sessionId: string; text: string }) => composerCommandPort().submitInbox(payload))
      const result = await submitFn({
        sessionId: input.sessionId,
        text: input.text,
      })
      const entry: RetryEntry = result.accepted
        ? { status: 'accepted' }
        : {
            status: 'failed',
            message: result.message ?? result.code ?? '重试没有发出',
          }
      set((state) => ({ byKey: { ...state.byKey, [key]: entry } }))
      return entry
    } catch {
      const entry: RetryEntry = { status: 'failed', message: '未连接：重试没有发出，稍后再试' }
      set((state) => ({ byKey: { ...state.byKey, [key]: entry } }))
      return entry
    }
  },
  clear(errorKey) {
    if (errorKey === undefined) {
      set({ byKey: {} })
      return
    }
    set((state) => {
      if (state.byKey[errorKey] === undefined) return state
      const next = { ...state.byKey }
      delete next[errorKey]
      return { byKey: next }
    })
  },
}))
