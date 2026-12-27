import { formatTaskDuration, type AssistantTaskStatus, type AssistantTaskView } from '@personal/assistant-tasks/contract'
import { taskQuoteText } from '@personal/event-bus/reply-quote'
import { sessionFileUrl, type SessionFileView } from '@personal/session-files/contract'
import { useEffect, useState } from 'react'
import type { BackgroundTaskNoticeView } from '../store/apply-frame.ts'
import { useChatStore } from '../store/chat-store.ts'
import { useAssistantTasksStore, type AssistantTaskUiError } from '../store/assistant-tasks-store.ts'
import { splitMarkdownBlocks } from '../store/markdown.ts'
import { useSessionFilesStore } from '../store/session-files-store.ts'
import { ReplyQuoteLine, type ComposerQuoteTarget, type ReplyCardProps } from './ReplyQuoteLine.tsx'
import { BlockView } from './BlockView.tsx'
import { FileFormatBadge, fileMetaText, icon as fileIcon, versionLabel } from './SessionFileCard.tsx'
import { shellIcon } from './icons.ts'

const BTN_SM = 'inline-flex min-h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-medium transition-colors disabled:opacity-50'

export function TaskStatusChip(props: { status: AssistantTaskStatus }) {
  if (props.status === 'queued' || props.status === 'running') {
    return (
      <span
        data-testid="bg-task-status-chip"
        data-status={props.status}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
        style={{
          background: 'color-mix(in srgb, #2563EB 10%, transparent)',
          borderColor: 'color-mix(in srgb, #2563EB 28%, transparent)',
          color: 'var(--cost-s1)',
        }}
      >
        <span className="h-1.5 w-1.5 rounded-full animate-pulse" style={{ background: 'var(--cost-s1)' }} />
        <span>{props.status === 'queued' ? '排队中' : '进行中'}</span>
      </span>
    )
  }
  if (props.status === 'waiting_approval') {
    return (
      <span
        data-testid="bg-task-status-chip"
        data-status="waiting_approval"
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
        style={{
          background: 'var(--a-warn-bg)',
          borderColor: 'var(--a-warn-border)',
          color: 'var(--a-warn-text)',
        }}
      >
        <span>等待你确认</span>
      </span>
    )
  }
  if (props.status === 'done') {
    return (
      <span
        data-testid="bg-task-status-chip"
        data-status="done"
        className="a-ok-banner inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
      >
        {shellIcon('check', 'h-3 w-3')}
        <span>已完成</span>
      </span>
    )
  }
  if (props.status === 'failed') {
    return (
      <span
        data-testid="bg-task-status-chip"
        data-status="failed"
        className="a-err-banner inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium"
      >
        {shellIcon('alert', 'h-3 w-3')}
        <span>未完成</span>
      </span>
    )
  }
  return (
    <span
      data-testid="bg-task-status-chip"
      data-status="cancelled"
      className="a-surface-2 a-border a-text-2 inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
    >
      已取消
    </span>
  )
}

export function TaskUiErrorLine(props: { error: AssistantTaskUiError; testId?: string }) {
  return (
    <div data-testid={props.testId ?? 'bg-task-error'} role="alert" className="mt-1 text-xs" style={{ color: 'var(--a-err-text)' }}>
      <p className="min-w-0 [overflow-wrap:anywhere]">{props.error.message}</p>
      <details className="mt-0.5">
        <summary className="w-fit cursor-pointer select-none text-[11px] underline decoration-dotted underline-offset-2">技术细节</summary>
        <code className="mt-1 block break-all text-[11px]">{props.error.detail}</code>
      </details>
    </div>
  )
}

export function TaskTechDetails(props: { detail: string | null }) {
  if (props.detail === null || props.detail.length === 0) return null
  return (
    <details className="text-xs a-text-3">
      <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2">技术细节</summary>
      <code className="a-surface-2 a-border mt-1.5 block break-all rounded-xl border px-2.5 py-2 text-[11px] a-text-2">
        {props.detail}
      </code>
    </details>
  )
}

export function TaskFileCard(props: { file: SessionFileView }) {
  const openPreview = useSessionFilesStore((state) => state.openPreview)
  const ver = versionLabel(props.file)
  return (
    <div data-testid="bg-task-file-card" data-file-id={props.file.id} className="a-surface-2 a-border flex flex-wrap items-center gap-3 rounded-xl border px-3 py-2.5">
      <FileFormatBadge format={props.file.format} size="sm" />
      <div className="min-w-[140px] flex-1">
        <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium a-text">
          <span className="truncate">{props.file.name}</span>
          {ver === null ? null : (
            <span className="a-border shrink-0 rounded-md border px-1.5 text-[11px] font-normal a-text-3">{ver}</span>
          )}
        </p>
        <p className="text-xs a-text-3">{fileMetaText(props.file)}</p>
      </div>
      <div className="flex shrink-0 gap-1">
        <button
          type="button"
          data-testid="bg-task-file-preview"
          onClick={() => void openPreview(props.file.id)}
          className={`${BTN_SM} a-surface a-border a-text a-hover border`}
        >
          {fileIcon('eye', 'h-3.5 w-3.5')}
          <span>预览</span>
        </button>
        <a
          data-testid="bg-task-file-download"
          href={sessionFileUrl(props.file.id, { download: true })}
          download={props.file.name}
          aria-label={`下载 ${props.file.name}`}
          className={`${BTN_SM} a-text-2 a-hover`}
        >
          {fileIcon('download', 'h-3.5 w-3.5')}
          <span className="max-sm:hidden">下载</span>
        </a>
      </div>
    </div>
  )
}

function progressPercentOf(step: number, maxSteps: number, status: AssistantTaskStatus): number {
  if (status === 'done') return 100
  if (maxSteps <= 0) return 10
  return Math.min(92, Math.max(8, Math.round((step / maxSteps) * 100)))
}

/** 对话里「派活那轮」挂在助手回复下的实时进度卡。 */
export function AssistantTaskDispatchedCards(props: { notices: BackgroundTaskNoticeView[]; onJumpToSeq: (seq: number) => void }) {
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col gap-2 px-4 pb-2">
      {props.notices.map((notice) => (
        <AssistantTaskDispatchedCard onJumpToSeq={props.onJumpToSeq} key={notice.seq} notice={notice} />
      ))}
    </div>
  )
}

function AssistantTaskDispatchedCard(props: { notice: BackgroundTaskNoticeView; onJumpToSeq: (seq: number) => void }) {
  const { notice } = props
  const resultSeq = useChatStore(state => state.chat.backgroundTaskNotices.filter(item =>
    item.kind === 'result' && item.taskId === notice.taskId && item.seq > notice.seq).at(-1)?.seq)
  const live = useAssistantTasksStore((state) => state.items.find((item) => item.id === notice.taskId))
  const busy = useAssistantTasksStore((state) => state.busyId === notice.taskId)
  const [error, setError] = useState<AssistantTaskUiError | null>(null)
  const [tickNow, setTickNow] = useState(() => Date.now())

  const status: AssistantTaskStatus = live?.status ?? 'running'
  const active = status === 'queued' || status === 'running' || status === 'waiting_approval'

  useEffect(() => {
    if (!active) return
    setTickNow(Date.now())
    const timer = window.setInterval(() => setTickNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [active])

  const step = live?.step ?? 0
  const maxSteps = live?.maxSteps ?? 40
  const elapsedMs = live !== undefined
    ? (live.completedAt ?? (active ? tickNow : live.updatedAt)) - (live.startedAt ?? live.createdAt)
    : Math.max(0, tickNow - notice.createdAt)
  const stepText = active
    ? (live?.currentStepText ?? '正在准备执行…')
    : status === 'done'
      ? `已完成 · 耗时 ${formatTaskDuration(elapsedMs)}`
      : status === 'cancelled'
        ? '已手动取消'
        : (live?.errorFriendly ?? '未完成，可在下方或后台任务页重试')
  const pct = progressPercentOf(step, maxSteps, status)
  const store = useAssistantTasksStore.getState()

  const act = async (run: () => Promise<AssistantTaskUiError | null>) => {
    setError(null)
    const err = await run()
    if (err !== null) setError(err)
  }

  return (
    <div
      data-testid="bg-task-inline-card"
      data-task-id={notice.taskId}
      data-status={status}
      className="a-surface-2 a-border flex max-w-[620px] flex-col gap-2 rounded-2xl border px-4 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="min-w-0 [overflow-wrap:anywhere] text-sm font-semibold a-text">{live?.title ?? notice.title}</p>
          <p data-testid="bg-task-inline-step" className="mt-0.5 min-w-0 [overflow-wrap:anywhere] text-xs a-text-2">
            {active ? `第 ${step} / ${maxSteps} 步 · ${stepText}` : stepText}
          </p>
        </div>
        <TaskStatusChip status={status} />
      </div>

      {active ? (
        <div className="h-[2px] w-full overflow-hidden rounded-full" style={{ background: 'var(--a-border)' }}>
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${pct}%`, background: 'var(--cost-s1)' }}
          />
        </div>
      ) : null}

      {error === null ? null : <TaskUiErrorLine error={error} />}

      <div className="flex flex-wrap items-center gap-2">
        {active ? (
          <span className="text-[11px] a-text-3">已用 {formatTaskDuration(elapsedMs)}</span>
        ) : null}
        <button
          type="button"
          data-testid="bg-task-view-detail"
          onClick={() => store.openDetail(notice.taskId)}
          className={`${BTN_SM} a-surface a-border a-text a-hover border`}
        >
          {active ? '查看进度' : '查看详情'}
        </button>
        {active ? (
          <button
            type="button"
            data-testid="bg-task-cancel"
            disabled={busy}
            onClick={() => void act(() => store.cancel(notice.taskId))}
            className={`${BTN_SM} a-text-2 a-hover`}
          >
            {busy ? '取消中…' : '取消'}
          </button>
        ) : null}
        {status === 'cancelled' || status === 'failed' ? (
          <button
            type="button"
            data-testid="bg-task-retry"
            disabled={busy}
            onClick={() => void act(() => store.retry(notice.taskId))}
            className={`${BTN_SM} a-primary`}
          >
            {busy ? '启动中…' : '重新开始'}
          </button>
        ) : null}
        {status === 'done' && resultSeq !== undefined ? (
          <button
            type="button"
            data-testid="bg-task-jump-result"
            onClick={() => props.onJumpToSeq(resultSeq)}
            className={`${BTN_SM} a-text-2 a-hover`}
          >
            跳到下方结果 ↓
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** 阶段 1a（A2）：任务完成后按时间序插入原对话的简洁结果卡。 */
export function AssistantTaskResultCard(props: ReplyCardProps & {
  notice: BackgroundTaskNoticeView
  onQuote?: (target: ComposerQuoteTarget) => void
}) {
  const { notice } = props
  const live = useAssistantTasksStore((state) => state.items.find((item) => item.id === notice.taskId))
  const busy = useAssistantTasksStore((state) => state.busyId === notice.taskId)
  const [error, setError] = useState<AssistantTaskUiError | null>(null)
  const store = useAssistantTasksStore.getState()

  const status = live?.status ?? notice.status ?? 'done'
  const title = live?.title ?? notice.title
  const bullets = live !== undefined && live.bullets.length > 0 ? live.bullets : (notice.bullets ?? [])
  const summary = live?.summary ?? notice.summary ?? ''
  const files = live !== undefined && live.files.length > 0 ? live.files : (notice.files ?? [])
  const elapsedMs = live !== undefined && live.completedAt !== null
    ? Math.max(0, live.completedAt - (live.startedAt ?? live.createdAt))
    : (notice.elapsedMs ?? 0)
  const step = live?.step ?? notice.step ?? 0

  const quote = props.onQuote && notice.seq !== undefined ? () => {
    if (live === undefined || live.readAt === null) void store.markRead(notice.taskId)
    props.onQuote?.({
      seq: notice.seq, role: 'bg-task-result', taskId: notice.taskId,
      snippet: taskQuoteText(notice.title, notice.summary, ...(notice.bullets ?? []), notice.errorFriendly),
    })
  } : undefined

  if (notice.status === 'failed' || (notice.status === undefined && status === 'failed')) {
    const friendly = notice.errorFriendly ?? live?.errorFriendly ?? '后台执行中断，可以点下面按钮重试一次。'
    const tech = notice.errorTech ?? live?.errorTech ?? null
    const canRetry = live === undefined || live.status === 'failed' || live.status === 'cancelled'
    return (
      <div className="mx-auto w-full max-w-[720px] px-4 py-2">
        <div
          id={`bg-task-result-${notice.taskId}`}
          data-testid="bg-task-result-card"
          data-located={props.located || undefined}
          data-task-id={notice.taskId}
          data-status="failed"
          className="a-locate a-surface-2 flex max-w-[620px] flex-col gap-2.5 rounded-2xl border px-4 py-3"
          style={{ borderColor: 'var(--a-err-border)' }}
        >
          <ReplyQuoteLine {...props} />
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-medium" style={{ color: 'var(--a-err-text)' }}>
            <span className="inline-flex items-center gap-1.5">
              {shellIcon('alert', 'h-3.5 w-3.5')}
              <span>后台任务未完成 · {elapsedMs > 0 ? `运行 ${formatTaskDuration(elapsedMs)}` : '已中断'}</span>
            </span>
            <span className="truncate a-text-2">{title}</span>
          </div>
          <p className="min-w-0 [overflow-wrap:anywhere] text-sm a-text">{friendly}</p>
          <TaskTechDetails detail={tech} />
          {error === null ? null : <TaskUiErrorLine error={error} />}
          <div className="flex flex-wrap items-center gap-2">
            {canRetry ? (
              <button
                type="button"
                data-testid="bg-task-result-retry"
                disabled={busy}
                onClick={() => {
                  setError(null)
                  void store.retry(notice.taskId).then((err) => { if (err !== null) setError(err) })
                }}
                className={`${BTN_SM} a-primary`}
              >
                {busy ? '重跑中…' : '一键重试'}
              </button>
            ) : (
              <span data-testid="bg-task-result-retried-note" className="text-xs a-text-2">
                {live?.status === 'done' ? '已重试完成（见下方结果）' : '已重新提交，正在后台运行…'}
              </span>
            )}
            <button
              type="button"
              data-testid="bg-task-result-detail"
              onClick={() => store.openDetail(notice.taskId)}
              className={`${BTN_SM} a-surface a-border a-text a-hover border`}
            >
              查看详情
            </button>
            {quote && (
              <button type="button" data-testid="quote-message-button" onClick={quote} className={`${BTN_SM} a-hover a-text-2 min-h-10`}>
                引用回复
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="mx-auto w-full max-w-[720px] px-4 py-2">
      <div
        id={`bg-task-result-${notice.taskId}`}
        data-testid="bg-task-result-card"
        data-located={props.located || undefined}
        data-task-id={notice.taskId}
        data-status="done"
        className="a-locate flex max-w-[620px] flex-col gap-3 rounded-xl"
      >
        <ReplyQuoteLine {...props} />
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--a-ok-text)' }}>
            {shellIcon('check', 'h-3.5 w-3.5')}
            <span>后台任务已完成 · 耗时 {formatTaskDuration(elapsedMs)}{step > 0 ? ` · 共 ${step} 步` : ''}</span>
          </span>
          <span className="a-text-3" aria-hidden="true">·</span>
          <span className="truncate font-semibold a-text">{title}</span>
        </div>

        {bullets.length > 0 ? (
          <ul className="min-w-0 list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed a-text">
            {bullets.map((line, idx) => (
              <li key={idx} className="min-w-0 [overflow-wrap:anywhere]">{line}</li>
            ))}
          </ul>
        ) : summary.length > 0 ? (
          <p className="min-w-0 [overflow-wrap:anywhere] text-[14.5px] leading-relaxed a-text">{summary}</p>
        ) : null}

        {files.length > 0 ? (
          <div className="flex flex-col gap-2">
            {files.map((file) => <TaskFileCard key={file.id} file={file} />)}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <button
            type="button"
            data-testid="bg-task-result-detail"
            onClick={() => {
              if (live === undefined || live.readAt === null) {
                void store.markRead(notice.taskId)
              }
              store.openDetail(notice.taskId)
            }}
            className={`${BTN_SM} a-surface a-border a-text a-hover border`}
          >
            查看完整过程与报告
          </button>
          {quote === undefined ? null : (
            <button
              type="button"
              data-testid="bg-task-result-followup"
              onClick={quote}
              className={`${BTN_SM} a-surface a-border a-text-2 a-hover border`}
            >
              顺着追问
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** 阶段 1a：全站复用的后台任务详情弹窗。 */
export function AssistantTaskDetailModal(props: { onOpenSession: (sessionId: string, task: AssistantTaskView) => void }) {
  const detailTaskId = useAssistantTasksStore((state) => state.detailTaskId)
  const task: AssistantTaskView | undefined = useAssistantTasksStore((state) =>
    detailTaskId === null ? undefined : state.items.find((item) => item.id === detailTaskId),
  )
  const busy = useAssistantTasksStore((state) => detailTaskId !== null && state.busyId === detailTaskId)
  const [error, setError] = useState<AssistantTaskUiError | null>(null)

  useEffect(() => {
    setError(null)
  }, [detailTaskId])

  useEffect(() => {
    if (detailTaskId === null) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') useAssistantTasksStore.getState().closeDetail()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detailTaskId])

  if (detailTaskId === null || task === undefined) return null

  const store = useAssistantTasksStore.getState()
  const active = task.status === 'queued' || task.status === 'running' || task.status === 'waiting_approval'
  const pct = progressPercentOf(task.step, task.maxSteps, task.status)
  const elapsedMs = (task.completedAt ?? task.updatedAt) - (task.startedAt ?? task.createdAt)
  const reportBlocks = task.fullReport.length > 0 ? splitMarkdownBlocks(task.fullReport) : []

  const act = async (run: () => Promise<AssistantTaskUiError | null>) => {
    setError(null)
    const err = await run()
    if (err !== null) setError(err)
  }

  return (
    <div
      data-testid="bg-task-detail-modal"
      role="dialog"
      aria-modal="true"
      aria-label={task.title}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[1px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) store.closeDetail()
      }}
    >
      <div className="a-card a-border flex max-h-[88vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border shadow-2xl">
        <div className="a-border flex items-start justify-between gap-3 border-b px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 [overflow-wrap:anywhere] text-base font-semibold a-text">{task.title}</h2>
              <TaskStatusChip status={task.status} />
            </div>
            <p className="mt-1 text-xs a-text-3">
              {task.modelLabel.length > 0 ? `模型 ${task.modelLabel} · ` : ''}
              第 {task.step} / {task.maxSteps} 步 · 已用 {formatTaskDuration(elapsedMs)}
            </p>
          </div>
          <button
            type="button"
            aria-label="关闭详情"
            data-testid="bg-task-detail-close"
            onClick={() => store.closeDetail()}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl a-text-2 a-hover"
          >
            {shellIcon('close', 'h-4 w-4')}
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div>
            <p className="mb-1 text-xs font-medium a-text-3">交代的目标</p>
            <p className="min-w-0 [overflow-wrap:anywhere] text-sm leading-relaxed a-text">{task.goal}</p>
          </div>

          <div>
            <p className="mb-1.5 text-xs font-medium a-text-3">执行步骤（进度 {pct}%）</p>
            <div className="a-surface-2 mb-3 h-1.5 w-full overflow-hidden rounded-full">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${pct}%`,
                  background: task.status === 'done'
                    ? 'var(--a-ok)'
                    : task.status === 'failed'
                      ? 'var(--a-err)'
                      : 'var(--cost-s1)',
                }}
              />
            </div>
            <div className="space-y-2">
              {task.timeline.map((item, idx) => (
                <div key={idx} className="flex items-start gap-2.5 text-xs">
                  <span
                    className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.state === 'running' ? 'animate-pulse' : ''}`}
                    style={{
                      background: item.state === 'failed'
                        ? 'var(--a-err)'
                        : item.state === 'running'
                          ? 'var(--cost-s1)'
                          : 'var(--a-ok)',
                    }}
                  />
                  <span className="w-14 shrink-0 tabular-nums a-text-3">{formatTaskDuration(item.elapsedSec * 1000)}</span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere] a-text">{item.text}</span>
                </div>
              ))}
            </div>
          </div>

          {task.status === 'done' && reportBlocks.length > 0 ? (
            <div>
              <p className="mb-1.5 text-xs font-medium a-text-3">完整报告</p>
              <div className="a-surface-2 a-border space-y-2 rounded-xl border px-4 py-3 text-sm leading-relaxed a-text">
                {reportBlocks.map((block, index) => (
                  <BlockView key={`${index}-${block.kind}`} block={block} />
                ))}
              </div>
            </div>
          ) : null}

          {task.files.length > 0 ? (
            <div>
              <p className="mb-1.5 text-xs font-medium a-text-3">生成的文件</p>
              <div className="flex flex-col gap-2">
                {task.files.map((file) => <TaskFileCard key={file.id} file={file} />)}
              </div>
            </div>
          ) : null}

          {task.status === 'failed' && task.errorFriendly !== null ? (
            <div className="a-err-banner space-y-2 rounded-xl px-4 py-3 text-sm">
              <p className="min-w-0 [overflow-wrap:anywhere]">{task.errorFriendly}</p>
              <TaskTechDetails detail={task.errorTech} />
            </div>
          ) : null}

          {error === null ? null : <TaskUiErrorLine error={error} />}
        </div>

        <div className="a-border flex flex-wrap justify-end gap-2 border-t px-5 py-3">
          {active ? (
            <button
              type="button"
              data-testid="bg-task-detail-cancel"
              disabled={busy}
              onClick={() => void act(() => store.cancel(task.id))}
              className={`${BTN_SM} a-surface a-border a-text a-hover border`}
            >
              {busy ? '取消中…' : '取消任务'}
            </button>
          ) : null}
          {task.status === 'failed' || task.status === 'cancelled' ? (
            <button
              type="button"
              data-testid="bg-task-detail-retry"
              disabled={busy}
              onClick={() => void act(() => store.retry(task.id))}
              className={`${BTN_SM} a-primary`}
            >
              {busy ? '重跑中…' : '一键重试'}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="bg-task-detail-go-chat"
            onClick={() => {
              store.closeDetail()
              props.onOpenSession(task.sourceSessionId, task)
            }}
            className={`${BTN_SM} a-surface a-border a-text a-hover border`}
          >
            回到原对话
          </button>
          <button
            type="button"
            onClick={() => store.closeDetail()}
            className={`${BTN_SM} a-primary`}
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
