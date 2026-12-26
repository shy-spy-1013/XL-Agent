import { WaitingLine, type WaitingMood } from './WaitingLine.tsx'
import { useId, useState } from 'react'
import {
  formatAssistantSourcesLabel,
  liveAssistantToolStatusText,
  type AssistantWebSourcesSummary,
} from './assistant-tool-sources.ts'
import type { ToolActivityView } from './conversation-projection.ts'
import { shellIcon } from './icons.ts'

/** 回答进行中：顶部单行浅灰状态（无卡片、无徽标、无等宽查询词），回答完成后消失。 */
export function AssistantLiveToolStatus(props: {
  activities: readonly ToolActivityView[]
  inlineStop?: React.ReactNode
  mood?: WaitingMood
  visionProxyCount?: number
}) {
  const baseText = liveAssistantToolStatusText(props.activities)
  const proxyCount = props.visionProxyCount ?? 0
  const proxyText = proxyCount > 0 ? `DeepSeek Flash 代看了 ${proxyCount} 张图` : null
  const text = baseText !== null && proxyText !== null
    ? `${proxyText} · ${baseText}`
    : (baseText ?? proxyText)
  if (text === null) return null
  const hasRunning = props.activities.some((activity) => activity.status === 'RUNNING')
  return (
    <div
      data-message-row=""
      data-role="tools"
      data-status="tools"
      data-testid="assistant-live-tool-status"
      className="mx-auto flex w-full max-w-[720px] items-center gap-2 px-4 py-1 text-xs a-text-3"
    >
      {hasRunning && props.mood ? (
        <WaitingLine inlineStop={props.inlineStop} mood={props.mood} toolText={text} />
      ) : <><span data-testid="assistant-live-tool-text" className="min-w-0 truncate">{text}</span>{props.inlineStop}</>}
    </div>
  )
}

/** 回答完成后正文下方的细分隔线 + 小号灰字参考来源 / 搜索失败备注区。 */
export function AssistantWebSourcesFootnote(props: { summary: AssistantWebSourcesSummary }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  const { summary } = props
  const hasSources = summary.sources.length > 0
  const hasFailures = summary.searchFailures.length > 0
  if (!hasSources && !hasFailures && summary.searchCount === 0) return null

  return (
    <div
      data-testid="assistant-web-sources"
      className="a-border mt-2 border-t pt-2 text-xs a-text-3"
    >
      {hasFailures ? (
        <div className="mb-1.5 space-y-1">
          <p data-testid="assistant-search-failure" className="text-xs leading-relaxed a-text-2">
            联网搜索没有成功，以下内容可能不是最新的
          </p>
          <details data-testid="assistant-search-error-details" className="text-[11px] a-text-3">
            <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2 hover:opacity-90">
              技术细节
            </summary>
            <div className="a-surface-2 a-border mt-1 break-all rounded-lg border px-2.5 py-1.5 font-mono text-[11px] leading-relaxed a-text-2">
              {summary.searchFailures.join('；')}
            </div>
          </details>
        </div>
      ) : null}

      {hasSources ? (
        <div>
          <button
            type="button"
            data-testid="assistant-web-sources-toggle"
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setOpen((value) => !value)}
            className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-lg py-0.5 text-left text-xs a-text-3 transition-opacity hover:opacity-85"
          >
            <span className="min-w-0 truncate">{formatAssistantSourcesLabel(summary)}</span>
            <span
              aria-hidden="true"
              className={`inline-flex shrink-0 items-center transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
            >
              {shellIcon('chevron-right', 'h-3.5 w-3.5')}
            </span>
          </button>
          {open ? (
            <ul id={listId} data-testid="assistant-web-sources-list" className="mt-1.5 space-y-1 pl-0.5">
              {summary.sources.map((source) => (
                <li key={source.url} className="flex items-baseline gap-2 text-xs leading-relaxed">
                  <a
                    data-testid="assistant-web-source-link"
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-w-0 flex-1 truncate text-sky-700 underline decoration-sky-700/35 underline-offset-2 hover:text-sky-600 dark:text-sky-400 dark:hover:text-sky-300"
                    title={source.url}
                  >
                    {source.title}
                  </a>
                  <span className="shrink-0 text-[11px] a-text-3">{source.siteName}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : !hasFailures ? (
        <p data-testid="assistant-web-sources-empty" className="text-xs a-text-3">
          {formatAssistantSourcesLabel(summary)}
        </p>
      ) : null}
    </div>
  )
}
