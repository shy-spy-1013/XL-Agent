import { formatBeijingDateTime, type AssistantScheduleInboxItem } from '@personal/assistant-schedule/contract'
import { useEffect, useState } from 'react'
import { INBOX_POLL_MS, useAssistantScheduleStore, type ScheduleUiError } from '../store/assistant-schedule-store.ts'
import { shellIcon } from './icons.ts'

export function useScheduleInboxPolling(enabled = true): void {
  useEffect(() => {
    if (!enabled) return
    const poll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void useAssistantScheduleStore.getState().pollInbox()
    }
    poll()
    const timer = setInterval(poll, INBOX_POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') poll()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled])
}

const BTN = 'inline-flex min-h-9 items-center rounded-xl px-3 text-xs font-medium transition-colors disabled:opacity-50'

function ReminderCard(props: {
  item: AssistantScheduleInboxItem
  variant: 'toast' | 'composer'
  onOpenSession?: (sessionId: string) => void
}) {
  const { item } = props
  const now = useAssistantScheduleStore((state) => state.now)
  const [error, setError] = useState<ScheduleUiError | null>(null)
  const [busy, setBusy] = useState(false)
  const act = async (run: () => Promise<ScheduleUiError | null>) => {
    setBusy(true)
    setError(null)
    const failure = await run()
    setBusy(false)
    if (failure !== null) setError(failure)
  }
  const store = useAssistantScheduleStore.getState()
  const detail = item.body.length > 0 && item.body !== item.title ? item.body : null
  const when = item.late
    ? `补发 · 原定 ${formatBeijingDateTime(item.occurrenceAt, now)}`
    : item.snoozeCount > 0
      ? '稍后提醒'
      : formatBeijingDateTime(item.occurrenceAt, now)
  return (
    <div
      data-testid={props.variant === 'toast' ? 'schedule-reminder-toast' : 'schedule-reminder-composer'}
      data-fire-id={item.fireId}
      role="status"
      className="a-card pointer-events-auto flex w-full flex-col gap-2 rounded-2xl px-4 py-3"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full a-primary">{shellIcon('automation', 'h-3.5 w-3.5')}</span>
        <div className="min-w-0 flex-1">
          <p className="text-xs a-text-3">到点提醒 · {when}</p>
          <p data-testid="schedule-reminder-title" className="min-w-0 [overflow-wrap:anywhere] text-sm font-medium a-text">{item.title}</p>
          {detail === null ? null : <p className={`mt-0.5 min-w-0 [overflow-wrap:anywhere] text-sm a-text-2 ${props.variant === 'toast' ? 'line-clamp-3' : ''}`}>{detail}</p>}
        </div>
      </div>
      {error === null ? null : (
        <div role="alert" className="text-xs" style={{ color: 'var(--a-err-text)' }}>
          <p className="min-w-0 [overflow-wrap:anywhere]">{error.message}</p>
          <details>
            <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2">技术细节</summary>
            <code className="block break-all">{error.detail}</code>
          </details>
        </div>
      )}
      <div className="flex flex-wrap gap-2 pl-10">
        <button type="button" data-testid="schedule-reminder-ack" disabled={busy} onClick={() => void act(() => store.markRead(item.fireId))} className={`${BTN} a-primary`}>知道了</button>
        <button type="button" data-testid="schedule-reminder-snooze-10" disabled={busy} onClick={() => void act(() => store.snooze(item.fireId, 10))} className={`${BTN} a-border border a-text-2 a-hover`}>10 分钟后再提醒</button>
        <button type="button" data-testid="schedule-reminder-snooze-60" disabled={busy} onClick={() => void act(() => store.snooze(item.fireId, 60))} className={`${BTN} a-border border a-text-2 a-hover`}>1 小时后</button>
        {props.variant === 'toast' && item.sourceSessionId !== null && props.onOpenSession !== undefined ? (
          <button type="button" onClick={() => props.onOpenSession!(item.sourceSessionId!)} className={`${BTN} a-text-2 a-hover`}>打开原对话</button>
        ) : null}
      </div>
    </div>
  )
}

/** 顶部弹条：来源对话不是当前对话的提醒。 */
export function ScheduleReminderToasts(props: { activeSessionId: string | null; inChat: boolean; onOpenSession: (sessionId: string) => void }) {
  const inbox = useAssistantScheduleStore((state) => state.inbox)
  const visible = inbox.filter((item) => !(props.inChat && item.sourceSessionId !== null && item.sourceSessionId === props.activeSessionId)).slice(0, 3)
  if (visible.length === 0) return null
  return (
    <div data-testid="schedule-reminder-toasts" className="flex w-full flex-col gap-2">
      {visible.map((item) => <ReminderCard key={item.fireId} item={item} variant="toast" onOpenSession={props.onOpenSession} />)}
    </div>
  )
}

/** 输入框上方：当前对话里建的提醒到点了。 */
export function ScheduleReminderComposerCards(props: { activeSessionId: string | null }) {
  const inbox = useAssistantScheduleStore((state) => state.inbox)
  const mine = props.activeSessionId === null ? [] : inbox.filter((item) => item.sourceSessionId === props.activeSessionId).slice(0, 2)
  if (mine.length === 0) return null
  return (
    <div className="flex w-full flex-col gap-2">
      {mine.map((item) => <ReminderCard key={item.fireId} item={item} variant="composer" />)}
    </div>
  )
}
