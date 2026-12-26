import type { ConversationStatusView } from './conversation-status.ts'
import { insertComposerText } from './ComposerRuntime.ts'
import { TechnicalCodeDetails } from './TechnicalCodeDetails.tsx'
import type { ModelReadiness } from './model-readiness.ts'

/**
 * 对话区状态视图（纯展示，可 Node SSR 测试）。
 *
 * 文案与 phase 一一对应；失败态必须带可点的重试入口（方案 13「常驻自救」）。
 * 「有历史但渲染失败」永远不会走到这里：MessageList 只在 rowCount === 0 时挂本组件，
 * 有旧数据时用 {@link ConversationStaleBanner} + 消息列表，绝不显示「还没有消息」。
 *
 * 空态（NOV26-CHAT-POLISH）：一行「想先做点什么？」+ 两个轻量示例。示例**只填草稿**
 * （与手动输入同一份受控草稿），发送仍由用户自己按「发送」/ Enter——不替用户做提交。
 * 归档只读会话隐藏示例（发送必拒，不承诺可发）。
 *
 * 示例芯片（U4 / A3）**必须走输入器的共享草稿通道** `insertComposerText`：输入框是
 * React 受控组件，直接赋 `value` + 派发原生 input 事件会被 value-tracker 去重，
 * 草稿 state 不更新 → 发送键仍禁用、Enter 零提交。这里不再保留任何 DOM 直写。
 */
export const CONVERSATION_EXAMPLES = {
  intro: '介绍一下你自己',
  breakdown: '帮我把一件事拆成几步',
} as const

export interface ConversationStateProps {
  status: ConversationStatusView
  onRetry: () => void
  /**
   * 模型可用性（D3）。缺省 = unknown → 不显示「去设置模型」入口。
   * 由 MessageList 用既有读面判定后传入；纯展示层不自己发请求。
   */
  modelReadiness?: ModelReadiness
  /** 归档 / 只读会话：隐藏示例卡（D6），并如实说明为什么不能发。 */
  archived?: boolean
  variant?: 'workbench' | 'assistant'
  onOpenSettings?: () => void
}

export function ConversationStateView(props: ConversationStateProps) {
  const status = props.status
  const assistantVariant = props.variant === 'assistant'
  const isFailed = status.phase === 'failed-empty' || status.phase === 'failed-stale'
  const isEmpty = status.phase === 'empty'
  const isSpecialAuthOrSchema = status.errorCode === 'client/auth-failed' || status.errorCode === 'bus/schema-incompatible'
  const displayTitle = assistantVariant && isFailed
    ? (isSpecialAuthOrSchema ? (status.title ?? '连接失败') : '连接断开了，正在自动重连…')
    : (isEmpty ? '想先做点什么？' : status.title ?? '还没有消息')
  const displayDetail = assistantVariant && isFailed
    ? (isSpecialAuthOrSchema ? status.detail : '恢复后会继续同步最新内容，也可以点下方立即重连。')
    : status.detail
  const technicalDetailText = assistantVariant && isFailed && status.detail !== null
    ? `${status.errorCode ?? 'disconnect'} · ${status.detail}`
    : status.errorCode
  const readiness = props.modelReadiness ?? { kind: 'unknown' as const, reason: '模型可用性尚未读取' }
  const showModelEntry = isEmpty && readiness.kind === 'unavailable'
  const showExamples = isEmpty && props.archived !== true
  const tone = isFailed
    ? (assistantVariant
      ? 'a-warn a-text shadow-sm'
      : 'border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950 dark:text-rose-200')
    : (assistantVariant
      ? 'a-card a-text shadow-sm'
      : 'border-zinc-200/80 bg-white text-zinc-700 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200')

  return (
    <div
      data-testid="conversation-state"
      data-phase={status.phase}
      data-error-code={status.errorCode ?? ''}
      data-archived={props.archived === true ? 'true' : 'false'}
      className="flex h-full items-center justify-center px-6 text-center"
    >
      <div className={`w-full max-w-lg rounded-2xl border px-6 py-5 text-sm ${tone}`}>
        <div className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-amber-500/10 text-amber-700 text-lg font-bold">
          ✦
        </div>
        <p data-testid="conversation-state-title" className={`text-base font-semibold ${assistantVariant ? 'a-text' : 'text-zinc-900'}`}>
          {displayTitle}
        </p>
        {isEmpty ? null : (
          <p data-testid="conversation-state-detail" className={`mt-1 text-xs leading-relaxed ${assistantVariant ? 'a-text-2' : 'text-zinc-500'}`}>
            {displayDetail ?? '微内核 + 插件化已就绪。你可以直接在下方交待任务。'}
          </p>
        )}
        {/* D1 / D6：技术码默认收起，鼠标 / Tab + Enter / 触屏都能展开；没有 code 不占位。 */}
        {isFailed ? (
          <TechnicalCodeDetails testId="conversation-state-technical" code={technicalDetailText} className="mx-auto mt-2" />
        ) : null}
        {props.archived === true && isEmpty ? (
          <p data-testid="conversation-archived-hint" className="mt-2 text-xs leading-relaxed text-zinc-500">
            这个对话已归档（只读）：在侧栏「已归档的对话」中恢复后才能继续发送。
          </p>
        ) : null}
        {showModelEntry ? (
          <div className="mt-3 flex justify-center">
            <button
              type="button"
              data-testid="conversation-open-settings"
              data-readiness-cause={readiness.cause}
              title={readiness.detail}
              onClick={() => props.onOpenSettings?.()}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 transition-colors hover:border-zinc-400 hover:bg-zinc-100 active:scale-[0.99] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              ⚙️ 去设置模型
            </button>
          </div>
        ) : null}
        {showExamples ? (
          <div className="mt-4 flex flex-col gap-2 text-left">
            <button
              type="button"
              data-testid="conversation-example-intro"
              onClick={() => insertComposerText(CONVERSATION_EXAMPLES.intro)}
              className="flex items-center justify-between rounded-xl border border-zinc-200/80 bg-zinc-50/80 px-3.5 py-2 text-xs text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-100/80 active:scale-[0.99]"
            >
              <span className="font-medium">💬 介绍一下你自己</span>
              <span className="text-[10px] text-zinc-400">一键填入 ↵</span>
            </button>
            <button
              type="button"
              data-testid="conversation-example-breakdown"
              onClick={() => insertComposerText(CONVERSATION_EXAMPLES.breakdown)}
              className="flex items-center justify-between rounded-xl border border-zinc-200/80 bg-zinc-50/80 px-3.5 py-2 text-xs text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-100/80 active:scale-[0.99]"
            >
              <span className="font-medium">🧩 帮我把一件事拆成几步</span>
              <span className="text-[10px] text-zinc-400">一键填入 ↵</span>
            </button>
          </div>
        ) : null}
        {status.canRetry ? (
          <button
            type="button"
            data-testid="conversation-retry"
            onClick={props.onRetry}
            className={assistantVariant
              ? 'mt-3 min-h-10 rounded-xl border a-border a-surface px-4 text-xs font-medium a-text transition-opacity hover:opacity-85'
              : 'mt-3 rounded-lg border border-rose-400 px-3 py-1 text-xs font-medium hover:bg-rose-100 dark:border-rose-700 dark:hover:bg-rose-900'}
          >
            {assistantVariant ? '立即重连' : '重试连接'}
          </button>
        ) : null}
      </div>
    </div>
  )
}

/** 有旧数据时的非打扰提示：不遮消息、不弹窗，只说明「这是上次的数据」。 */
export function ConversationStaleBanner(props: {
  status: ConversationStatusView
  onRetry: () => void
  variant?: 'workbench' | 'assistant'
}) {
  const status = props.status
  if (props.variant === 'assistant') {
    const isSpecialAuthOrSchema = status.errorCode === 'client/auth-failed' || status.errorCode === 'bus/schema-incompatible'
    const bannerTitle = isSpecialAuthOrSchema ? (status.title ?? '连接失败') : '连接断开了，正在自动重连…'
    const technicalInfo = [status.errorCode, status.detail].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' · ')
    return (
      <div
        data-testid="conversation-stale"
        data-phase="failed-stale"
        data-error-code={status.errorCode ?? ''}
        className="a-warn a-border mx-auto mt-1 flex w-full max-w-[720px] flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border px-3.5 py-2 text-xs"
      >
        <span data-testid="conversation-stale-title" className="font-medium a-text">{bannerTitle}</span>
        <TechnicalCodeDetails
          testId="conversation-stale-technical"
          code={technicalInfo.length > 0 ? technicalInfo : status.errorCode}
        />
        {status.canRetry ? (
          <button
            type="button"
            data-testid="conversation-retry"
            onClick={props.onRetry}
            className="a-surface a-border a-text ml-auto min-h-8 shrink-0 rounded-xl border px-3 text-xs font-medium transition-opacity hover:opacity-85"
          >
            立即重连
          </button>
        ) : null}
      </div>
    )
  }
  return (
    <div
      data-testid="conversation-stale"
      data-phase="failed-stale"
      data-error-code={status.errorCode ?? ''}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-100"
    >
      <span data-testid="conversation-stale-title" className="font-medium">{status.title}</span>
      {status.detail === null ? null : <span className="min-w-0 flex-1 opacity-80">{status.detail}</span>}
      {/* D1 / D6：横幅正文只留人话；技术码在这里按需展开（不只藏在 title 里）。 */}
      <TechnicalCodeDetails testId="conversation-stale-technical" code={status.errorCode} />
      {status.canRetry ? (
        <button
          type="button"
          data-testid="conversation-retry"
          onClick={props.onRetry}
          className="shrink-0 rounded border border-amber-400 px-2 py-0.5 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900"
        >
          重试连接
        </button>
      ) : null}
    </div>
  )
}
