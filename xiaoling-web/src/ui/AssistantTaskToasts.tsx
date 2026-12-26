import { shouldToastOnDevice } from '@personal/assistant-notifications/contract'
import type { AssistantTaskView } from '@personal/assistant-tasks/contract'
import { useState } from 'react'
import { getDeviceIdentity } from '../lib/device-identity.ts'
import { useAssistantTasksStore, type AssistantTaskUiError } from '../store/assistant-tasks-store.ts'
import { shellIcon } from './icons.ts'

/** 阶段 1a / 步骤 3：右下角站内完成/中断通知弹条（手动任务认发起设备，非发起端静默；最多叠 2 条）。 */
export function AssistantTaskToasts(props: {
  onOpenSession: (sessionId: string) => void
}) {
  const items = useAssistantTasksStore((state) => state.items)
  const currentDeviceId = getDeviceIdentity().deviceId
  const unread = items
    .filter((item) => (
      (item.status === 'done' || item.status === 'failed')
      && item.readAt === null
      && item.noticePending !== true
      && shouldToastOnDevice(item, currentDeviceId)
    ))
    .slice(0, 2)
  if (unread.length === 0) return null
  return (
    <div
      data-testid="bg-task-toasts"
      className="flex w-full flex-col gap-2"
    >
      {unread.map((task) => (
        <TaskToastCard key={task.id} task={task} onOpenSession={props.onOpenSession} />
      ))}
    </div>
  )
}

function TaskToastCard(props: { task: AssistantTaskView; onOpenSession: (sessionId: string) => void }) {
  const { task } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<AssistantTaskUiError | null>(null)
  const store = useAssistantTasksStore.getState()
  const isDone = task.status === 'done'
  const statusLabel = isDone ? '后台任务已完成' : '后台任务未完成'

  const dismiss = async () => {
    setBusy(true)
    setError(null)
    const err = await store.markRead(task.id)
    setBusy(false)
    if (err !== null) setError(err)
  }

  const viewResult = () => {
    void store.markRead(task.id)
    if (task.sourceSessionId.length > 0) {
      props.onOpenSession(task.sourceSessionId)
    }
    store.openDetail(task.id)
  }

  return (
    <div
      data-testid="bg-task-toast"
      data-task-id={task.id}
      data-status={task.status}
      role="status"
      style={{
        background: 'color-mix(in srgb, var(--a-surface) 90%, transparent)',
        backdropFilter: 'blur(12px)',
        borderColor: 'var(--a-border-strong)',
      }}
      className="pointer-events-auto flex w-full flex-col gap-1.5 rounded-[14px] border px-3.5 py-2.5 shadow-md"
    >
      <div className="flex items-center gap-2.5">
        <span
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
          style={{
            color: isDone ? 'var(--a-ok-text)' : 'var(--a-err-text)',
            background: isDone ? 'color-mix(in srgb, var(--a-ok-text) 10%, transparent)' : 'color-mix(in srgb, var(--a-err-text) 10%, transparent)',
          }}
          aria-hidden="true"
        >
          {shellIcon(isDone ? 'check' : 'alert', 'h-3.5 w-3.5')}
        </span>
        <div className="min-w-0 flex-1">
          <p data-testid="bg-task-toast-title" className="truncate text-[13px] font-medium a-text">
            {statusLabel}：{task.title}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="bg-task-toast-view"
            disabled={busy}
            onClick={viewResult}
            className="a-surface a-border a-text a-hover inline-flex min-h-8 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50"
          >
            {isDone ? '查看结果' : '查看详情'}
          </button>
          <button
            type="button"
            data-testid="bg-task-toast-ack"
            aria-label="知道了"
            title="知道了"
            disabled={busy}
            onClick={() => void dismiss()}
            className="a-text-2 a-hover inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors disabled:opacity-50"
          >
            {shellIcon('close', 'h-3.5 w-3.5')}
          </button>
        </div>
      </div>

      {error === null ? null : (
        <p role="alert" className="pl-7 text-xs" style={{ color: 'var(--a-err-text)' }}>{error.message}</p>
      )}
    </div>
  )
}
