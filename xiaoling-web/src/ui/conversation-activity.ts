import { create } from 'zustand'

/**
 * 本页「已发起、尚未收到服务端回执」的消息（D1 的 SUBMITTING 事实）。
 *
 * 为什么单独一个小 store，而不是复用 chat-store 的 `submitting`：
 * - `submitting` 也覆盖 clear / compact 等控制命令，拿它显示「正在提交消息」会说谎；
 * - 这里只由输入器的消息发送路径写入，接纳 / 拒绝回执一到就清空；
 * - 绑定发起时的 Session：提交途中切走会话，旧提交不会显示在新会话里；
 * - 它**不是**持久事实：不表示已送达、不参与重连快照，刷新即失。
 */
interface ConversationActivityState {
  sessionId: string | null
  submittingText: string | null
  begin(sessionId: string, text: string): void
  end(sessionId: string): void
  clear(): void
}

export const useConversationActivity = create<ConversationActivityState>((set) => ({
  sessionId: null,
  submittingText: null,
  begin(sessionId, text) {
    set({ sessionId, submittingText: text })
  },
  end(sessionId) {
    set((state) => (state.sessionId === sessionId ? { sessionId: null, submittingText: null } : state))
  },
  clear() {
    set({ sessionId: null, submittingText: null })
  },
}))
