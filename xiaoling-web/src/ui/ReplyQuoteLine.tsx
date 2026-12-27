import type { HumanInputReplyTo } from '@personal/event-bus/reply-quote'
import { formatQuotePreview, type ReplyTarget } from './message-threading.ts'

/** 输入框保留原话供预览，只有发送时才截短兜底片段。 */
export type ComposerQuoteTarget = HumanInputReplyTo & { snippet: string }

export function ReplyArrow() {
  return (
    <svg aria-hidden="true" className="shrink-0" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 5 3 12l7 7M3 12h11a7 7 0 0 1 7 7" />
    </svg>
  )
}

export interface ReplyCardProps {
  align?: 'left' | 'right'
  located?: boolean
  replyTo?: ReplyTarget
  onJumpToSeq?: (seq: number) => void
}

export function ReplyQuoteLine({ replyTo, onJumpToSeq, align = 'left' }: ReplyCardProps) {
  if (!replyTo || !onJumpToSeq) return null
  const preview = formatQuotePreview(replyTo.fullText ?? replyTo.targetText)
  return (
    <button
      type="button"
      data-testid="reply-quote-link"
      data-target-seq={replyTo.targetSeq}
      title={replyTo.fullText ?? replyTo.targetText}
      aria-label={`回到原话：${preview}`}
      onClick={() => onJumpToSeq(replyTo.targetSeq)}
      className={`a-text-2 a-hover flex min-h-8 min-w-0 w-fit items-center gap-1.5 rounded-lg px-1.5 text-left text-[13px] transition-colors ${align === 'right' ? 'self-end max-w-[82%]' : 'self-start max-w-full -mb-2 -ml-1.5'}`}
    >
      <span aria-hidden="true" className="a-text-3 shrink-0 text-base leading-none">↳</span>{' '}
      <span className="truncate">{preview}</span>
    </button>
  )
}
