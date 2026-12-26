import { create } from 'zustand'

/**
 * 对话控制面的刷新信号（D3 原地切换）。
 *
 * 命令（`/mode`、`/autonomy`、`/model`、`/use`）与输入器的选择器写的是同一份服务端状态；
 * 命令执行后选择器必须重读服务端真实值，而不是靠乐观 UI 猜。这里只放一个单调版本号：
 * 写命令成功 → `bump()`；`useComposerExecution` / `useComposerScope` 把它放进刷新依赖。
 */
export interface ConversationControlsState {
  revision: number
  bump(): void
}

export const useConversationControls = create<ConversationControlsState>((set) => ({
  revision: 0,
  bump() {
    set((state) => ({ revision: state.revision + 1 }))
  },
}))
