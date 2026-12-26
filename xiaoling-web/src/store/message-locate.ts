import { create } from 'zustand'

/**
 * 搜索结果 → 对话内消息定位（D3：`sessionId + messageSeq` 深链）。
 *
 * 为什么需要独立的一小块状态：搜索页先切会话（异步快照），消息列表在快照到达后才
 * 知道目标行是否存在。目标只放一次，消息列表消费后清掉；不复制消息、不改 chat-store，
 * 也不伪造「已定位」。
 */
export interface MessageLocateTarget {
  sessionId: string
  /** 消息的持久 seq（不是数组下标）。 */
  seq: number
  /** 搜索关键词（只用于提示，不参与定位）。 */
  query?: string
  requestedAt: number
}

export interface MessageLocateState {
  target: MessageLocateTarget | null
  /** 请求定位到某条消息（重复请求以最后一次为准）。 */
  request(input: { sessionId: string; seq: number; query?: string }): void
  /** 消费 / 放弃当前目标（幂等）。 */
  clear(): void
}

export const useMessageLocate = create<MessageLocateState>((set) => ({
  target: null,
  request({ sessionId, seq, query }) {
    set({
      target: {
        sessionId,
        seq,
        requestedAt: Date.now(),
        ...(query === undefined || query.trim().length === 0 ? {} : { query: query.trim() }),
      },
    })
  },
  clear() {
    set({ target: null })
  },
}))
