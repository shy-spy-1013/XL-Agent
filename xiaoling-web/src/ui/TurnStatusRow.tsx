import { WaitingLine, type WaitingMood } from './WaitingLine.tsx'
import { useCallback, useState } from 'react'
import { composerCommandPort, focusComposer } from './ComposerRuntime.ts'
import type { TurnStatusView } from './conversation-projection.ts'

/**
 * 一轮进行中的状态行（D1）：等待模型 / 工具执行 / 已停止。
 *
 * 停止入口复用既有 USER_INTERRUPT（与输入器按钮同一条命令端口），
 * 重复点击在本地被 `stopping` 串行化，服务端对「没有活跃轮」如实回执。
 */
export function TurnStatusRow(props: {
  inlineStop?: React.ReactNode
  mood?: WaitingMood
  status: TurnStatusView
  variant?: 'workbench' | 'assistant'
  onInterrupt?: () => Promise<boolean>
}) {
  const status = props.status
  if (props.variant === 'assistant' && status.phase !== 'CANCELLED') {
    return <AssistantThinkingLine inlineStop={props.inlineStop} status={status} mood={props.mood} />
  }
  const assistantCancelled = props.variant === 'assistant' && status.phase === 'CANCELLED'
  const title = assistantCancelled ? '已停止回答' : status.title
  const detail = assistantCancelled ? '可以接着问，或者换个问题' : status.detail
  const tone = status.phase === 'CANCELLED'
    ? (props.variant === 'assistant'
      ? 'a-border a-surface-2 a-text-2'
      : 'border-slate-300 bg-zinc-50 text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300')
    : 'border-sky-300 bg-sky-50 text-sky-950 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-100'
  return (
    <div
      data-message-row=""
      data-role="status"
      data-status="waiting"
      className={props.variant === 'assistant'
        ? 'mx-auto flex w-full max-w-[768px] justify-start px-4 py-1.5'
        : 'mx-auto flex w-full max-w-4xl xl:max-w-5xl justify-start px-4 py-1.5'}
    >
      <div
        data-testid="turn-status"
        data-phase={status.phase}
        className={`flex max-w-[min(54rem,92%)] flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border px-4 py-2.5 text-[13px] shadow-sm ${tone}`}
      >
        <span
          className={`inline-block h-2 w-2 shrink-0 rounded-full ${
            status.phase === 'CANCELLED' ? 'bg-current opacity-45' : 'animate-pulse bg-sky-500'
          }`}
          aria-hidden="true"
        />
        <span data-testid="turn-status-title" className="min-w-0 flex-1 [overflow-wrap:anywhere] font-medium">
          {title}
        </span>
        {detail === null ? null : (
          <span data-testid="turn-status-detail" className="basis-full text-[11px] opacity-75">
            {detail}
          </span>
        )}
        {status.canStop ? <StopTurnButton testId="waiting-stop-button" onInterrupt={props.onInterrupt} /> : null}
      </div>
    </div>
  )
}

/**
 * 晓灵通道的进行中状态：与联网搜索活动行同款的一行灰色小字，不画卡片、不放行内停止键
 * （输入框右侧已有停止键）。工具执行中由工具活动行自己说明，这里不再叠一行。
 */
function AssistantThinkingLine(props: { inlineStop?: React.ReactNode; status: TurnStatusView; mood?: WaitingMood }) {
  const status = props.status
  if (status.phase === 'TOOL_RUNNING') return null
  const disconnected = status.phase === 'WAITING_MODEL' && !status.canStop
  return (
    <div
      data-message-row=""
      data-role="status"
      data-status="waiting"
      data-testid="turn-status"
      data-phase={status.phase}
      className="mx-auto flex w-full max-w-[720px] items-center gap-2 px-4 py-1 text-xs a-text-3"
    >
      {disconnected ? <span data-testid="turn-status-title">连接断开了，恢复后会继续…</span> : <WaitingLine inlineStop={props.inlineStop} mood={props.mood} />}
    </div>
  )
}

/** 停止按钮（输入器与等待行共用同一命令语义）。 */
export function StopTurnButton(props: { testId?: string; className?: string; onInterrupt?: () => Promise<boolean> }) {
  const [stopping, setStopping] = useState(false)
  const onClick = useCallback(async (): Promise<void> => {
    if (stopping) return
    setStopping(true)
    try {
      await (props.onInterrupt ? props.onInterrupt() : composerCommandPort().interrupt())
    } finally {
      setStopping(false)
    }
  }, [props, stopping])
  return (
    <button
      type="button"
      data-testid={props.testId ?? 'stop-button'}
      onClick={() => void onClick()}
      disabled={stopping}
      title="打断当前一轮（安全点收尾）"
      className={props.className ?? 'shrink-0 rounded-lg border border-rose-300 px-2 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-rose-800 dark:text-rose-200 dark:hover:bg-rose-950/60'}
    >
      {stopping ? '打断中…' : '停止'}
    </button>
  )
}

/** 「在输入框继续」安全入口（工具型失败不自动重放，只把用户送回输入器）。 */
export function ContinueInComposerButton(props: { testId: string; onFocusComposer?: () => void }) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      onClick={() => (props.onFocusComposer ? props.onFocusComposer() : focusComposer())}
      className="rounded-md border border-slate-300 px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
    >
      在输入框继续
    </button>
  )
}
