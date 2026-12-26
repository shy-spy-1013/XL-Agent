import { useEffect } from 'react'
import { AuthNotice } from './ui/AuthNotice.tsx'
import { AssistantShell } from './ui/AssistantShell.tsx'
import { useChatStore } from './store/chat-store.ts'
import { useFriendStore } from './store/friend-store.ts'

/**
 * 晓灵独立前端顶层入口（第 0d 步）：
 * 纯日常助手界面，只服务日常对话、记忆、定时任务、费用与设置。
 */
export function App() {
  const kind = useChatStore((state) => state.connection.kind)
  const loadFriendStatus = useFriendStore((state) => state.load)

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.title = '晓灵'
    }
    void loadFriendStatus()
  }, [loadFriendStatus])

  if (kind === 'auth-failed') return <AuthNotice />
  return <AssistantShell />
}
