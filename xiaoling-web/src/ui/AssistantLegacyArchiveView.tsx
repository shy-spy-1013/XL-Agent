import type { SessionSummaryView } from '@personal/event-bus/session-contract'
import { useEffect, useState } from 'react'
import { useSessionStore } from '../store/session-store.ts'
import { MessageList } from './MessageList.tsx'
import { shellIcon } from './icons.ts'

function formatLegacyDate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/**
 * 晓灵步骤 1 · 只读「往期聊天」视图：
 * 仅当存在升级前历史多会话时作为次级入口显示；底栏绝不渲染输入框，所有历史记录零删除只读回看。
 */
export function AssistantLegacyArchiveView(props: {
  legacySessions: readonly SessionSummaryView[]
  jump: { sessionId: string } | null
  onBackToChat: () => void
  onOpenSettings?: () => void
}) {
  const currentSessionId = useSessionStore((state) => state.currentSessionId)
  const [mobileShowThread, setMobileShowThread] = useState(props.jump !== null)
  const selectedSession = props.legacySessions.find(s => s.sessionId === currentSessionId) ?? props.legacySessions[0]
  const selectedId = selectedSession?.sessionId

  useEffect(() => {
    if (props.jump) setMobileShowThread(true)
  }, [props.jump])
  useEffect(() => {
    if (selectedId && selectedId !== currentSessionId) void useSessionStore.getState().selectSession(selectedId)
  }, [selectedId, currentSessionId])

  const openSession = (sessionId: string) => {
    setMobileShowThread(true)
    if (sessionId !== useSessionStore.getState().currentSessionId) {
      void useSessionStore.getState().selectSession(sessionId)
    }
  }

  return (
    <div data-testid="assistant-legacy-view" className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="a-border flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <h1 className="truncate text-base font-semibold tracking-tight a-text">往期聊天</h1>
          <span
            data-testid="legacy-readonly-badge"
            className="a-surface-2 a-border inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium a-text-2"
          >
            只读历史记录
          </span>
        </div>
        <button
          type="button"
          data-testid="legacy-back-to-chat"
          onClick={props.onBackToChat}
          className="a-surface a-border a-text a-hover inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors"
        >
          {shellIcon('chevron-left', 'h-3.5 w-3.5')}
          <span>回到对话</span>
        </button>
      </div>

      {props.legacySessions.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 py-10 text-center">
          <p className="text-sm a-text-2">没有更早的历史对话记录。</p>
          <button
            type="button"
            onClick={props.onBackToChat}
            className="a-primary inline-flex min-h-10 items-center rounded-xl px-4 text-xs font-medium"
          >
            回到对话
          </button>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <aside
            aria-label="往期聊天列表"
            className={`a-border min-h-0 w-full shrink-0 flex-col overflow-y-auto border-r p-2.5 md:flex md:w-[260px] ${mobileShowThread ? 'hidden' : 'flex'}`}
          >
            <div className="space-y-1">
              {props.legacySessions.map((session) => {
                const active = session.sessionId === selectedId
                return (
                  <button
                    key={session.sessionId}
                    type="button"
                    data-testid="legacy-session-item"
                    data-session-id={session.sessionId}
                    data-active={active ? 'true' : 'false'}
                    onClick={() => openSession(session.sessionId)}
                    className={`flex min-h-12 w-full flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left transition-colors ${active ? 'a-active a-text' : 'a-text-2 a-hover'}`}
                  >
                    <span className={`w-full truncate text-[13px] ${active ? 'font-medium a-text' : ''}`}>{session.title}</span>
                    <span className="flex w-full items-center justify-between text-[11px] a-text-3">
                      <span>{session.messageCount} 条消息</span>
                      <span title={'创建于 ' + formatLegacyDate(session.createdAt) + ' · 最后更新 ' + formatLegacyDate(session.lastActiveAt)}>
                        更新于 {formatLegacyDate(session.lastActiveAt)}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </aside>

          <section
            aria-label="往期聊天内容（只读）"
            className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${mobileShowThread ? 'flex' : 'hidden md:flex'}`}
          >
            {!selectedSession ? null : (
              <>
                <div className="a-border flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2 md:hidden">
                  <button
                    type="button"
                    data-testid="legacy-mobile-list-back"
                    onClick={() => setMobileShowThread(false)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs a-text-2 a-hover"
                  >
                    {shellIcon('chevron-left', 'h-3.5 w-3.5')}
                    <span>往期列表</span>
                  </button>
                  <span className="truncate text-xs font-medium a-text">{selectedSession.title}</span>
                </div>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {currentSessionId === selectedSession.sessionId ? (
                    <MessageList
                      variant="assistant"
                      bottomClearancePx={24}
                      {...(props.onOpenSettings === undefined ? {} : { onOpenSettings: props.onOpenSettings })}
                    />
                  ) : (
                    <p className="p-6 text-center text-xs a-text-3">正在打开往期记录…</p>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
