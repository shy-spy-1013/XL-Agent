import { formatTaskDuration, type AssistantTaskView } from '@personal/assistant-tasks/contract'
import { useEffect, useState } from 'react'
import { useAssistantTasksStore, type AssistantTaskUiError } from '../store/assistant-tasks-store.ts'
import { TaskStatusChip, TaskTechDetails, TaskUiErrorLine } from './AssistantTaskCards.tsx'
import { shellIcon } from './icons.ts'

const BTN_SM = 'inline-flex min-h-9 items-center rounded-xl px-3 text-xs font-medium transition-colors disabled:opacity-50'

const TASK_EXAMPLES: readonly { title: string; subtitle: string; prompt: string }[] = [
  {
    title: '多款产品深度对比',
    subtitle: '查真实评测与长期使用成本，自动整理成对照表',
    prompt: '帮我深度调研今年热门 4 款家用空气净化器的除醛实测与滤芯年成本，放后台整理成对比表。',
  },
  {
    title: '长途行程规划核对',
    subtitle: '核对车程、门票预约规则与避坑贴士',
    prompt: '帮我调研整理一份 5 天云南亲子轻松自驾路线和备选住宿，放后台核对好通知我。',
  },
  {
    title: '多文档逐条比对',
    subtitle: '找出条款差异与潜在疏漏，输出一页核对清单',
    prompt: '帮我深度核对我常备采购清单与去年预算的重点差异，放后台整理成一份清晰报告。',
  },
]

function TaskRowCard(props: {
  task: AssistantTaskView
  now: number
  onOpenSession: (sessionId: string, task: AssistantTaskView) => void
  onError: (err: AssistantTaskUiError | null) => void
}) {
  const { task } = props
  const busy = useAssistantTasksStore((state) => state.busyId === task.id)
  const store = useAssistantTasksStore.getState()
  const active = task.status === 'queued' || task.status === 'running' || task.status === 'waiting_approval'
  const elapsedMs = (task.completedAt ?? (active ? props.now : task.updatedAt)) - (task.startedAt ?? task.createdAt)
  const pct = task.status === 'done'
    ? 100
    : task.maxSteps <= 0
      ? 10
      : Math.min(92, Math.max(8, Math.round((task.step / task.maxSteps) * 100)))

  const act = async (run: () => Promise<AssistantTaskUiError | null>) => {
    props.onError(null)
    const err = await run()
    if (err !== null) props.onError(err)
  }

  return (
    <div data-testid="bg-task-row" data-task-id={task.id} data-status={task.status} className="flex flex-col gap-2.5 px-4 py-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="min-w-0 [overflow-wrap:anywhere] text-sm font-semibold a-text">{task.title}</p>
          <p className="mt-0.5 [overflow-wrap:anywhere] text-xs a-text-3">
            来自对话「{task.sourceSessionTitle}」 · 已用 {formatTaskDuration(elapsedMs)}
          </p>
        </div>
        <TaskStatusChip status={task.status} />
      </div>

      <p className="min-w-0 [overflow-wrap:anywhere] text-xs leading-relaxed a-text-2">
        {active
          ? `第 ${task.step} / ${task.maxSteps} 步 · ${task.currentStepText}`
          : task.status === 'failed'
            ? (task.errorFriendly ?? task.currentStepText)
            : task.status === 'done'
              ? (task.summary.length > 0 ? task.summary : '已完成并交付结果。')
              : task.currentStepText}
      </p>

      {active ? (
        <div className="a-surface-2 h-1.5 w-full overflow-hidden rounded-full">
          <div className="h-full rounded-full transition-all duration-300" style={{ width: `${pct}%`, background: 'var(--cost-s1)' }} />
        </div>
      ) : null}

      {task.status === 'failed' ? <TaskTechDetails detail={task.errorTech} /> : null}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="bg-task-row-detail"
          onClick={() => store.openDetail(task.id)}
          className={`${BTN_SM} a-surface a-border a-text a-hover border`}
        >
          {active ? '查看进度' : '查看完整结果'}
        </button>
        {active ? (
          <button
            type="button"
            data-testid="bg-task-row-cancel"
            disabled={busy}
            onClick={() => void act(() => store.cancel(task.id))}
            className={`${BTN_SM} a-text-2 a-hover`}
          >
            {busy ? '取消中…' : '取消'}
          </button>
        ) : null}
        {task.status === 'failed' || task.status === 'cancelled' ? (
          <button
            type="button"
            data-testid="bg-task-row-retry"
            disabled={busy}
            onClick={() => void act(() => store.retry(task.id))}
            className={`${BTN_SM} a-primary`}
          >
            {busy ? '重跑中…' : '一键重试'}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="bg-task-row-open-chat"
          onClick={() => props.onOpenSession(task.sourceSessionId, task)}
          className={`${BTN_SM} a-text-2 a-hover`}
        >
          去原对话
        </button>
      </div>
    </div>
  )
}

function TaskGroupSection(props: {
  title: string
  testId: string
  items: AssistantTaskView[]
  now: number
  onOpenSession: (sessionId: string, task: AssistantTaskView) => void
  onError: (err: AssistantTaskUiError | null) => void
}) {
  if (props.items.length === 0) return null
  return (
    <section data-testid={props.testId} className="flex flex-col gap-2">
      <div className="flex items-center justify-between px-1 text-xs font-medium a-text-3">
        <span>{props.title}</span>
        <span>{props.items.length} 项</span>
      </div>
      <div className="a-card divide-y rounded-2xl" style={{ borderColor: 'var(--a-border)' }}>
        {props.items.map((task) => (
          <div key={task.id} style={{ borderColor: 'var(--a-border)' }}>
            <TaskRowCard task={task} now={props.now} onOpenSession={props.onOpenSession} onError={props.onError} />
          </div>
        ))}
      </div>
    </section>
  )
}

/** 阶段 1a：专属「后台任务」页面（运行中 / 已完成 / 未完成与已取消 + 空态示例）。 */
export function AssistantTasksView(props: {
  onBackToChat: () => void
  onOpenSession: (sessionId: string, task: AssistantTaskView) => void
  onDispatchExample: (promptText: string) => void
}) {
  const items = useAssistantTasksStore((state) => state.items)
  const loaded = useAssistantTasksStore((state) => state.loaded)
  const loading = useAssistantTasksStore((state) => state.loading)
  const available = useAssistantTasksStore((state) => state.available)
  const error = useAssistantTasksStore((state) => state.error)
  const now = useAssistantTasksStore((state) => state.now)
  const [actionError, setActionError] = useState<AssistantTaskUiError | null>(null)
  const [liveNow, setLiveNow] = useState(() => Date.now())

  useEffect(() => {
    void useAssistantTasksStore.getState().load()
  }, [])

  const hasActive = items.some((item) => item.status === 'queued' || item.status === 'running' || item.status === 'waiting_approval')
  useEffect(() => {
    if (!hasActive) return
    setLiveNow(Date.now())
    const timer = window.setInterval(() => setLiveNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [hasActive])

  const effectiveNow = hasActive ? Math.max(now, liveNow) : now
  const running = items.filter((item) => item.status === 'queued' || item.status === 'running' || item.status === 'waiting_approval')
  const done = items.filter((item) => item.status === 'done')
  const closed = items.filter((item) => item.status === 'failed' || item.status === 'cancelled')

  let body
  if (error !== null && !loaded) {
    body = (
      <div data-testid="bg-tasks-load-error" className="a-card rounded-2xl p-4">
        <TaskUiErrorLine error={error} />
      </div>
    )
  } else if (!available) {
    body = (
      <div data-testid="bg-tasks-unavailable" className="a-card rounded-2xl p-4">
        <TaskUiErrorLine error={{ message: '当前环境没有开启后台长任务服务。', detail: 'bus/assistantTasksList: available=false' }} />
      </div>
    )
  } else if (!loaded && loading) {
    body = <p data-testid="bg-tasks-loading" className="py-10 text-center text-sm a-text-2">正在读取后台任务…</p>
  } else if (items.length === 0) {
    body = (
      <div data-testid="bg-tasks-empty" className="a-card flex flex-col items-center gap-3 rounded-2xl px-5 py-7 text-center">
        <span className="a-surface-2 a-text-2 inline-flex h-11 w-11 items-center justify-center rounded-2xl">
          {shellIcon('automation', 'h-5 w-5')}
        </span>
        <div className="space-y-1">
          <p className="text-base font-semibold a-text">还没有后台任务</p>
          <p className="mx-auto max-w-[460px] text-xs leading-relaxed a-text-2">
            遇到需要查十几篇资料、核对多份附件或整理对比大表格的事，直接交给晓灵在后台办，你可以接着聊别的。试试点下面示例：
          </p>
        </div>
        <div className="mt-2 grid w-full grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
          {TASK_EXAMPLES.map((example) => (
            <button
              key={example.title}
              type="button"
              data-testid="bg-task-empty-example"
              onClick={() => props.onDispatchExample(example.prompt)}
              className="a-surface a-border a-hover flex flex-col justify-between gap-2 rounded-2xl border p-3.5 text-left transition-colors"
            >
              <div>
                <p className="text-sm font-semibold a-text">{example.title}</p>
                <p className="mt-1 text-xs leading-relaxed a-text-2">{example.subtitle}</p>
              </div>
              <span className="text-xs font-medium" style={{ color: 'var(--cost-s1)' }}>点一下试试派活 →</span>
            </button>
          ))}
        </div>
      </div>
    )
  } else {
    body = (
      <>
        <TaskGroupSection title="正在运行" testId="bg-tasks-group-running" items={running} now={effectiveNow} onOpenSession={props.onOpenSession} onError={setActionError} />
        <TaskGroupSection title="已完成" testId="bg-tasks-group-done" items={done} now={effectiveNow} onOpenSession={props.onOpenSession} onError={setActionError} />
        <TaskGroupSection title="未完成与已取消" testId="bg-tasks-group-closed" items={closed} now={effectiveNow} onOpenSession={props.onOpenSession} onError={setActionError} />
      </>
    )
  }

  return (
    <div data-testid="assistant-tasks-view" className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6">
      <div className="mx-auto flex w-full max-w-[740px] flex-col gap-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight a-text">后台任务</h1>
            <p className="mt-1 min-w-0 [overflow-wrap:anywhere] text-sm a-text-2">
              交给晓灵的耗时任务都在这里，关掉网页也会继续在服务器跑完（单次最多支持 40 步）。
            </p>
          </div>
          <button
            type="button"
            onClick={props.onBackToChat}
            className="a-surface a-border a-text a-hover min-h-10 shrink-0 rounded-xl border px-3 text-xs font-medium"
          >
            回对话派新任务
          </button>
        </header>
        {actionError === null ? null : (
          <div className="a-card rounded-2xl px-4 py-3">
            <TaskUiErrorLine error={actionError} />
          </div>
        )}
        {body}
      </div>
    </div>
  )
}
