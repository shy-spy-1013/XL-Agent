import type { ModelFailoverNotice } from '../protocol/failover-contract.ts'
import { useSettingsStore } from '../store/settings-store.ts'
import { redactSecretText } from './secret-redaction.ts'
import { WaitingLine, type WaitingMood } from './WaitingLine.tsx'
import { ReplyArrow, type ComposerQuoteTarget } from './ReplyQuoteLine.tsx'
import { SkillNoticeCard } from './SkillNoticeCard.tsx'
import type { SkillNoticePayload } from '../protocol/skill-contract.ts'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { ReplyCostDetail } from '@personal/cost-metering/contract'
import type { FileAttachmentSummary } from '@personal/document-reader/contract'
import { formatSettled, type MemoryNoticeView, type MessageView, type MessageRole, type MessageStatus, type ToolView } from '../store/apply-frame.ts'
import { splitMarkdownBlocks } from '../store/markdown.ts'
import { usePersonalMemoryStore } from '../store/personal-memory-store.ts'
import { BlockView } from './BlockView.tsx'
import { isMarkdownTable, markdownToCleanPlainText } from './clipboard.ts'
import { CopyButton } from './CopyButton.tsx'
import { ReplyCostBadge } from './ReplyCostBadge.tsx'
import { BubbleFileCards } from './FileAttachmentCards.tsx'
import { AssistantWebSourcesFootnote } from './AssistantWebSources.tsx'
import type { AssistantWebSourcesSummary } from './assistant-tool-sources.ts'
import { shellIcon } from './icons.ts'
import { retryKeyOf, useConversationRetry } from './conversation-retry.ts'
import { ContinueInComposerButton } from './TurnStatusRow.tsx'


export function openErrorSettings(onOpenSettings?: () => void): void {
  onOpenSettings?.()
}

function ChatImage({ src, single }: { src: string; single: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  if (failed) return <span className="a-text-2 text-xs" role="status">图片加载失败</span>
  return (
    <>
      <button type="button" aria-label="查看大图" className="min-w-0 overflow-hidden rounded-xl"
        onClick={() => { setOpen(true); dialog.current?.showModal() }}>
        <img data-testid="chat-image-thumbnail" loading="lazy" src={src} alt="聊天图片"
          className={single ? 'max-h-64 max-w-[280px] w-auto object-contain rounded-xl bg-black/[0.04] mx-auto'
            : 'aspect-[4/3] w-full object-contain rounded-xl bg-black/[0.04]'}
          style={single ? { maxWidth: 'min(100%, 280px)' } : undefined} onError={() => setFailed(true)} />
      </button>
      <dialog ref={dialog} aria-label="图片预览" data-testid="chat-image-preview"
        className="fixed inset-0 m-auto max-h-[90dvh] max-w-[94vw] overflow-hidden rounded-xl bg-transparent p-0 backdrop:bg-black/75"
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close() }}
        onClose={() => setOpen(false)}>
        {open && <img src={src} alt="聊天图片大图" className="max-h-[90dvh] max-w-[94vw] object-contain" onError={() => setFailed(true)} />}
        <button type="button" aria-label="关闭大图" className="absolute right-2 top-2 size-10 rounded-full bg-black/60 text-xl text-white"
          onClick={() => dialog.current?.close()}>×</button>
      </dialog>
    </>
  )
}

export interface MessageRowProps {
  reaction?: { emoji: string; live: boolean }
  reasoning?: string
  onQuote?: (target: ComposerQuoteTarget) => void
  role: MessageRole
  text: string
  status: MessageStatus
  errorCode?: string
  skillNotice?: SkillNoticePayload
  onOpenSkill?: (id: string) => void
  sourceKind?: string
  triggerKind?: 'SCHEDULED' | 'MANUAL_TEST'
  seq?: number
  turn?: number
  messageKey?: string
  /** D1：纯对话失败后的重试事实（只有当前失败轮才传）。 */
  retrySessionId?: string
  retryText?: string
  retryErrorKey?: string
  /** 本轮发生过工具活动：不自动重放，只显示原因与安全入口。 */
  retryBlockedByTools?: boolean
  /** D3：搜索命中定位到的消息（短暂高亮，不改内容 / 状态）。 */
  located?: boolean
  replyCount?: number
  onJumpToReply?: (userSeq: number) => void
  modelFailover?: ModelFailoverNotice | undefined
  memoryNotices?: MemoryNoticeView[]
  variant?: 'workbench' | 'assistant'
  webSources?: AssistantWebSourcesSummary
  sessionId?: string
  imageAttachments?: MessageView['imageAttachments']
  fileAttachments?: readonly FileAttachmentSummary[]
  fileReads?: readonly string[]
  replyCost?: ReplyCostDetail
  showReplyCost?: boolean
  onOpenPrices?: () => void
  onOpenSettings?: () => void
  onOpenMemory?: () => void
  onFocusComposer?: () => void
  onRetrySubmit?: (input: { sessionId: string; text: string }) => Promise<{ accepted: boolean; code?: string; message?: string }>
}

const roleLabel: Record<MessageRole, string> = {
  user: '你',
  assistant: '助手',
  error: '错误',
}

/** 定时来源的展示名：这类消息是系统触发的模型轮，不是用户的新目标。 */
/**
 * 非「你」消息的来源标签。
 *
 * `scheduled-trigger` = 定时轮；`session-context-clear` = 用户 clear 后写入的上下文边界；
 * `compact-checkpoint` = 压缩生成的摘要（一等系统记录，**不冒充用户亲口发言**）。
 */
export function messageSourceLabel(sourceKind: string | undefined, triggerKind: 'SCHEDULED' | 'MANUAL_TEST' | undefined): string | null {
  if (sourceKind === 'session-context-clear') return '上下文边界'
  if (sourceKind === 'compact-checkpoint') return '上下文摘要'
  if (sourceKind === 'conversation-undo') return '对话回退'
  if (sourceKind !== 'scheduled-trigger') return null
  return triggerKind === 'MANUAL_TEST' ? '试运行' : '定时触发'
}

type NoticeKind = 'scheduled' | 'boundary' | 'checkpoint' | 'undo'

function noticeKindOf(sourceKind: string | undefined): NoticeKind | null {
  if (sourceKind === 'session-context-clear') return 'boundary'
  if (sourceKind === 'compact-checkpoint') return 'checkpoint'
  if (sourceKind === 'conversation-undo') return 'undo'
  if (sourceKind === 'scheduled-trigger') return 'scheduled'
  return null
}

const noticeFrame: Record<NoticeKind, string> = {
  scheduled: 'border border-violet-500/30 bg-violet-50 text-violet-800',
  boundary: 'border border-emerald-500/30 bg-emerald-50 text-emerald-900',
  checkpoint: 'border border-amber-500/30 bg-amber-50 text-amber-900',
  undo: 'border border-yellow-500/30 bg-yellow-50 text-yellow-800',
}

const noticeHint: Record<NoticeKind, string> = {
  scheduled: '· 系统定时轮（不是你发的消息）',
  boundary: '· 系统记录（不是你发的消息）',
  checkpoint: '· 模型生成的摘要（不是你发的消息）',
  undo: '· 这一步已从后续模型上下文移除；历史原文仍保留',
}

const roleFrame: Record<MessageRole, string> = {
  // 用户消息 = 紧凑浅底圆角气泡（无顶部冗余标签与复制按钮，贴合文字宽度）；
  // 助手消息 = 独立卡片气泡（#fafafa/90，细腻边框与微阴影，顶部集成操作工具条）；
  // 错误 = rose 语义色。
  user: 'bg-[#f0f0f2] text-zinc-900 rounded-[18px] rounded-br-sm px-3.5 py-1.5',
  assistant: 'border border-zinc-200/90 bg-[#fafafa]/90 shadow-[0_1px_3px_rgba(0,0,0,0.03)] text-zinc-900 rounded-[20px] rounded-bl-sm px-4.5 py-2.5',
  error: 'border border-rose-300 bg-rose-50 text-rose-900 rounded-[18px] px-4 py-3',
}

const rowAlign: Record<MessageRole, string> = {
  user: 'justify-end',
  assistant: 'justify-start',
  error: 'justify-center',
}

/**
 * P2-6：错误卡正文给简洁中文短句。
 *
 * 原文若是纯英文异常 / 技术码（如 `stub adapter exploded` / `ECONNRESET`），主界面
 * 只展示人话提示；原始错误与错误码统一进默认折叠的「技术细节」。含中文的错误
 * 本来就是给人看的，原样保留。
 */
export function humanErrorText(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) return '模型请求失败，请稍后重试。'
  if (/[\u3400-\u9fff]/u.test(trimmed)) return trimmed
  return '模型请求失败，请稍后重试；如果反复出现，请打开设置检查模型与凭证。'
}

const assistantColumn = 'flex min-w-0 w-full flex-col items-start gap-1.5'
const assistantBubble = 'a-assistant-bubble a-text flex min-w-0 w-fit max-w-[94%] sm:max-w-[92%] flex-col [overflow-wrap:anywhere] rounded-[20px] rounded-bl-[6px] px-4 py-3'

function FailoverHint({ notice }: { notice: ModelFailoverNotice }) {
  const name = useSettingsStore(state => state.catalog?.models.find(model =>
    model.provider === notice.toProvider && model.model === notice.toModel)?.name)
  const [open, setOpen] = useState(false)
  return (
    <div data-testid="model-failover-hint" className="a-text-2 flex min-w-0 max-w-full flex-wrap items-baseline gap-x-3 text-xs leading-relaxed [overflow-wrap:anywhere]">
      <span className="min-w-0">主线路繁忙，本次已自动切至备用线路（{redactSecretText(name?.trim() || notice.toModel)}）</span>
      <details className="min-w-0 max-w-full open:w-full" onToggle={event => setOpen(event.currentTarget.open)}>
        <summary className="w-fit cursor-pointer py-1 max-sm:py-3">技术细节</summary>
        {open && (
          <div className="a-surface-2 a-border mt-1 rounded-xl border px-3 py-2">
            <p>原线路　{redactSecretText(notice.fromProvider + '/' + notice.fromModel)}</p>
            <p>切换方式　{notice.stepKind === 'USER_FALLBACK' ? '你指定的备用模型' : '同款跨厂商'}</p>
            <p>原因类别　{redactSecretText(notice.reason)}</p>
            <p>说明　{redactSecretText(notice.detail)}</p>
          </div>
        )}
      </details>
    </div>
  )
}

export const MessageRow = memo(function MessageRow(props: MessageRowProps) {
  const { role, text, status, errorCode } = props
  const assistantVariant = props.variant === 'assistant'
  const sourceLabel = messageSourceLabel(props.sourceKind, props.triggerKind)
  const noticeKind = noticeKindOf(props.sourceKind)
  const notice = noticeKind !== null
  const messageKey = props.messageKey ?? (props.seq === undefined ? `row:${role}:${text.slice(0, 16)}` : `m:${props.seq}`)
  // 错误卡片是结构化提示，不做 Markdown 切分（避免把 code 当栅栏渲染）。
  const blocks = useMemo(
    () => (status === 'settled' && role !== 'error' ? splitMarkdownBlocks(formatSettled(text)) : null),
    [role, status, text],
  )
  const isUserBubble = role === 'user' && !notice
  const { seq, replyCount = 0, onJumpToReply } = props
  const reaction = assistantVariant && isUserBubble ? props.reaction : undefined
  const showReplies = assistantVariant && isUserBubble && seq !== undefined && replyCount > 0 && onJumpToReply !== undefined
  const isAssistantPlain = assistantVariant && role === 'assistant' && !notice
  const rowWidthClass = assistantVariant ? 'w-[720px] px-4 py-2.5' : 'w-4xl xl:w-5xl px-4 py-1.5'
  const images = isUserBubble && props.sessionId ? props.imageAttachments : undefined
  const hideImagePlaceholder = images?.length && !props.fileAttachments?.length
    && ['', '请看看这张图片，说说你注意到的要点。', '[图片]'].includes(text.trim())
  const bubbleSize = isUserBubble
    ? `${assistantVariant ? 'max-w-[min(82%,calc(100%-2.75rem))]' : 'max-w-[min(46rem,85%)]'}${images?.length || props.fileAttachments?.length ? ' gap-1.5' : ''}`
    : 'max-w-[min(54rem,92%)] gap-1.5'
  const bubbleFrameClass = noticeKind !== null
    ? `${noticeFrame[noticeKind]} rounded-[18px] px-4 py-3`
    : assistantVariant
      ? role === 'user'
        ? 'a-user-bubble a-text rounded-[20px] rounded-br-[6px] px-4 py-2.5'
        : role === 'error' ? 'a-err-banner rounded-2xl px-4 py-3' : ''
      : roleFrame[role]

  const quoteButton = assistantVariant && props.onQuote && status === 'settled' && seq !== undefined
    && (isAssistantPlain || isUserBubble) ? (
      <button
        type="button"
        data-testid="quote-message-button"
        aria-label="引用回复"
        title="引用回复"
        className="a-text-3 a-hover inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs"
        onClick={() => props.onQuote?.({ seq, role: isUserBubble ? 'user' : 'assistant', snippet: text })}
      >
        <ReplyArrow />
        {isAssistantPlain ? '引用回复' : null}
      </button>
    ) : null

  const actionControls = (
    <>
      <CopyButton
        text={text}
        testId="copy-message"
        rich
        label="复制"
        copiedLabel="已复制"
        title="复制这条消息的文本"
        className={
          assistantVariant
            ? 'inline-flex min-h-10 items-center gap-1 rounded-lg px-2.5 text-xs font-normal a-text-3 a-hover transition-colors'
            : 'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-normal text-zinc-400 transition-colors hover:bg-zinc-200/60 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200'
        }
      />
      {isAssistantPlain && blocks?.some(isMarkdownTable) && (
        <CopyButton text={markdownToCleanPlainText(text)} testId="copy-message-plain"
          label="复制纯文本" title="复制纯文本"
          className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2.5 text-xs a-text-3 a-hover" />
      )}
      {isAssistantPlain ? quoteButton : null}
      {role === 'assistant' && status === 'settled' && props.showReplyCost !== false && props.replyCost !== undefined ? (
        <ReplyCostBadge
          reply={props.replyCost}
          variant={props.variant ?? 'assistant'}
          {...(props.onOpenPrices === undefined ? {} : { onOpenPrices: props.onOpenPrices })}
        />
      ) : null}
    </>
  )

  if (props.skillNotice) return <div data-message-row="" data-role="assistant" data-seq={seq}
    className="mx-auto w-[720px] max-w-full px-4 py-2.5">
    <SkillNoticeCard notice={props.skillNotice} open={props.onOpenSkill} />
  </div>
  const body = hideImagePlaceholder ? null : noticeKind === 'checkpoint' ? (
    // 摘要可能很长：默认折叠，但必须可展开核对原文（不是用户消息，也不是任务证据）。
    <details data-testid="checkpoint-summary" className="min-w-0 max-w-full">
      <summary className="cursor-pointer text-xs underline underline-offset-2">展开摘要</summary>
      <p data-testid="message-text" className="mt-1 whitespace-pre-wrap min-w-0 max-w-full [overflow-wrap:anywhere] text-[13px] leading-relaxed">{text}</p>
    </details>
  ) : blocks === null ? (
    <p data-testid="message-text" className={`whitespace-pre-wrap min-w-0 max-w-full [overflow-wrap:anywhere] text-[15px] ${isAssistantPlain ? 'leading-[1.75]' : 'leading-relaxed'}`}>
      {role === 'error' ? humanErrorText(text) : text}
    </p>
  ) : (
    <div data-testid="message-text" className={`flex flex-col ${isAssistantPlain ? 'gap-2.5 leading-[1.75]' : 'gap-2 leading-relaxed'} min-w-0 max-w-full [overflow-wrap:anywhere] text-[15px]`}>
      {blocks.map((block, index) => (
        <BlockView key={`b-${index}`} block={block} variant={props.variant ?? 'workbench'} />
      ))}
    </div>
  )

  return (
    <div
      data-message-row=""
      data-role={role}
      data-status={status}
      data-source={props.sourceKind ?? ''}
      data-trigger-kind={props.triggerKind ?? ''}
      {...(assistantVariant ? { 'data-variant': 'assistant' } : {})}
      {...(props.seq === undefined ? {} : { 'data-seq': String(props.seq) })}
      {...(props.turn === undefined ? {} : { 'data-turn': String(props.turn) })}
      {...(props.located === true ? { 'data-located': 'true' } : {})}
      className={`mx-auto flex min-w-0 max-w-full ${rowWidthClass} ${assistantVariant && isUserBubble ? 'flex-wrap items-center justify-end gap-x-1' : notice ? 'justify-start' : rowAlign[role]} ${
        assistantVariant
          ? 'a-locate rounded-xl'
          : props.located === true ? 'rounded-xl bg-amber-100/70 ring-2 ring-amber-300 dark:bg-amber-500/15 dark:ring-amber-500/60' : ''
      }`}
    >
      {isUserBubble ? quoteButton : null}
      <div className={isAssistantPlain ? assistantColumn : `flex min-w-0 flex-col [overflow-wrap:anywhere] ${bubbleSize} ${bubbleFrameClass} ${reaction ? 'relative mb-5' : ''}`}>
        {reaction && (
          <span data-testid="user-message-reaction" data-live={reaction.live} className="xl-reaction" role="img" aria-label={`晓灵回应 ${reaction.emoji}`}>
            {reaction.emoji}
          </span>
        )}
        {isUserBubble || isAssistantPlain ? (
          <span data-testid="message-source-label" className="sr-only">{sourceLabel ?? roleLabel[role]}</span>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-500">
              {role === 'assistant' ? (
                <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-500/15 text-[10px] font-bold text-amber-700" aria-hidden="true">✦</span>
              ) : null}
              <span data-testid="message-source-label">{sourceLabel ?? roleLabel[role]}</span>
              {noticeKind === null ? null : <span className="ml-1 normal-case opacity-80">{noticeHint[noticeKind]}</span>}
            </span>
            <div className="flex items-center gap-1 text-zinc-400">
              {actionControls}
            </div>
          </div>
        )}
        {images?.length && props.sessionId ? (
          <div className="grid max-w-full gap-1.5" style={{ width: images.length === 1 ? 280 : 288, gridTemplateColumns: 'repeat(' + Math.min(images.length, 3) + ', minmax(0, 1fr))' }}>
            {images.map(({ attachmentId }, index) => {
              const src = '/api/session-image?sessionId=' + encodeURIComponent(props.sessionId!) + '&attachmentId=' + encodeURIComponent(attachmentId)
              return <ChatImage single={images.length === 1} key={src + index} src={src} />
            })}
          </div>
        ) : null}
        {isUserBubble && (props.fileAttachments?.length ?? 0) > 0 ? (
          <BubbleFileCards items={props.fileAttachments!} variant={props.variant ?? 'workbench'} />
        ) : null}
        {isAssistantPlain && (props.fileReads?.length ?? 0) > 0 ? (
          <div data-testid="assistant-file-read-activity" className="flex min-w-0 max-w-full flex-col gap-0.5 text-xs a-text-3">
            {props.fileReads!.map((line) => (
              <p key={line} className="truncate">{line}</p>
            ))}
          </div>
        ) : null}
        {isAssistantPlain ? (
          <>
            <div className={`${assistantBubble} gap-2.5`}>{body}</div>
            <div className="flex min-w-0 w-full flex-col gap-1.5 pl-1 [overflow-wrap:anywhere]">
              {props.modelFailover && <FailoverHint notice={props.modelFailover} />}
              {props.reasoning && <ReasoningDetails text={props.reasoning} />}
              {props.webSources !== undefined && <AssistantWebSourcesFootnote summary={props.webSources} />}
              <div data-testid="assistant-reply-actions" className="flex flex-wrap items-center gap-1 pt-0.5">
                {actionControls}
              </div>
            </div>
          </>
        ) : body}
        {role === 'error' && status === 'error' ? (
          <>
            {errorCode === 'NO_ADAPTER' ? (
              <p
                data-testid="error-model-unavailable-hint"
                className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-100"
              >
                当前模型已不可用，请到「设置 → API 与模型」重新选择。
              </p>
            ) : null}
            {errorCode === 'MISSING_CREDENTIAL' || errorCode === 'AUTH' ? (
              <div
                data-testid="error-credential-hint"
                data-variant={errorCode === 'AUTH' ? 'auth' : 'missing'}
                className={assistantVariant
                  ? 'a-warn flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-xs'
                  : 'flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-100'}
              >
                <span className="min-w-0 flex-1">
                  {assistantVariant
                    ? (errorCode === 'AUTH'
                      ? '模型访问密钥验证没通过，请到「设置 → API 与模型」检查或重新填写。'
                      : '这个模型还没填访问密钥，请到「设置 → API 与模型」填写密钥或切换模型。')
                    : (errorCode === 'AUTH'
                      ? '模型凭证验证失败，请检查设置。'
                      : '请打开设置配置凭证或选择已配置的模型。')}
                </span>
                <button
                  type="button"
                  data-testid="error-open-settings"
                  onClick={() => openErrorSettings(props.onOpenSettings)}
                  className={assistantVariant
                    ? 'a-surface a-text a-border min-h-10 shrink-0 rounded-xl border px-3 text-xs font-medium transition-opacity hover:opacity-80'
                    : 'shrink-0 rounded border border-amber-400 px-2 py-0.5 font-medium hover:bg-amber-100 dark:border-amber-700 dark:hover:bg-amber-900'}
                >
                  打开设置
                </button>
              </div>
            ) : null}
            <ErrorRowActions
              errorKey={props.retryErrorKey ?? messageKey}
              {...(props.retrySessionId === undefined ? {} : { sessionId: props.retrySessionId })}
              {...(props.retryText === undefined ? {} : { retryText: props.retryText })}
              blockedByTools={props.retryBlockedByTools === true}
              {...(props.onFocusComposer === undefined ? {} : { onFocusComposer: props.onFocusComposer })}
              {...(props.onRetrySubmit === undefined ? {} : { onRetrySubmit: props.onRetrySubmit })}
            />
          </>
        ) : null}
        {role === 'error' && errorCode !== undefined ? (
          /**
           * 决定 C：错误码不再拼进可见角色标题（「错误 · CODE」）；原始码与错误原文
           * 收进默认折叠的「技术细节」。原生 `<details>` 保证键盘 / 触屏可达。
           */
          <details data-testid="message-technical-details" className="mt-1 min-w-0 text-[10px] text-rose-800/80 dark:text-rose-200/80">
            <summary className="w-fit cursor-pointer select-none underline decoration-dotted underline-offset-2 hover:text-rose-900 dark:hover:text-rose-100">
              技术细节
            </summary>
            <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 break-all rounded border border-rose-300/60 bg-white/70 px-1.5 py-1 font-mono text-[10px] leading-relaxed text-rose-900 dark:border-rose-700/60 dark:bg-black/20 dark:text-rose-200">
              <code data-testid="message-error-code">{errorCode}</code>
              <span data-testid="message-error-detail" className="font-sans">{text}</span>
            </div>
          </details>
        ) : null}
        {role !== 'assistant' ? null : (props.memoryNotices ?? []).map((notice, index) => (
          <PersonalMemoryNotice
            key={`pmn-${index}`}
            notice={notice}
            {...(props.onOpenMemory === undefined ? {} : { onOpenMemory: props.onOpenMemory })}
          />
        ))}
      </div>
      {showReplies ? (
        <div className="flex w-full justify-end">
          <button
            type="button"
            data-testid="user-reply-count"
            data-reply-count={replyCount}
            title={replyCount > 1 ? '点击依次查看回复' : '查看回复'}
            onClick={() => onJumpToReply(seq)}
            className="a-text-2 a-hover mt-0.5 inline-flex min-h-8 items-center gap-1 rounded-lg px-2 text-xs tabular-nums transition-colors"
          >
            {replyCount} 条回复
            <svg aria-hidden="true" className="a-text-3" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="m4 6 4 4 4-4" />
            </svg>
          </button>
        </div>
      ) : null}
    </div>
  )
})

function PersonalMemoryNotice(props: { notice: MemoryNoticeView; onOpenMemory?: () => void }) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [revokedIds, setRevokedIds] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const archiveMemory = usePersonalMemoryStore((state) => state.archive)
  const restoreMemory = usePersonalMemoryStore((state) => state.restore)
  const unpinMemory = usePersonalMemoryStore((state) => state.unpin)
  const busy = busyId !== null
  const allRevoked = props.notice.items.length > 0 && props.notice.items.every((item) => revokedIds.includes(item.id))

  async function undoItem(item: MemoryNoticeView['items'][number]): Promise<void> {
    if (busy) return
    setBusyId(item.id)
    setError(null)
    const ok = props.notice.kind === 'forgotten'
      // 忘掉过的条目已经在归档状态：撤销 = 恢复，而不是再归档一次。
      ? await restoreMemory(item.id)
      : props.notice.kind === 'promoted'
        // 撤销晋升：取消常驻并永久阻止再次自动晋升，但保留记忆本身。
        ? await unpinMemory(item.id)
        : await archiveMemory(item.id, props.notice.kind === 'updated' ? item.replacesId ?? null : null)
    setBusyId(null)
    if (ok) setRevokedIds((previous) => (previous.includes(item.id) ? previous : [...previous, item.id]))
    else setError('撤销没有成功，请稍后再试')
  }

  async function restoreItem(item: MemoryNoticeView['items'][number]): Promise<void> {
    if (busy) return
    setBusyId(item.id)
    setError(null)
    const ok = await restoreMemory(item.id)
    setBusyId(null)
    if (ok) setRevokedIds((previous) => previous.filter((id) => id !== item.id))
    else setError('恢复没有成功，请稍后再试')
  }

  function manage(): void {
    props.onOpenMemory?.()
  }

  if (props.notice.kind === 'recalled') {
    return (
      <details
        data-testid="memory-notice-recalled"
        data-count={props.notice.items.length}
        className="mt-1 max-w-full rounded-xl border border-sky-200 bg-sky-50/70 px-3 py-1.5 text-[12px] text-sky-900 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-100"
      >
        <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium">
          <span aria-hidden="true" className="inline-flex items-center">
            {shellIcon('memory', 'h-3.5 w-3.5')}
          </span>
          <span>参考了 {props.notice.items.length} 条个人记忆</span>
          <span className="ml-auto text-[10px] text-sky-700/70 dark:text-sky-300/70">▾</span>
        </summary>
        <ul data-testid="memory-notice-recalled-items" className="mt-1.5 flex flex-col gap-1 border-t border-sky-200/70 pt-1.5 dark:border-sky-800/70">
          {props.notice.items.map((item) => (
            <li key={item.id} className="min-w-0 [overflow-wrap:anywhere] leading-relaxed">· {item.content}</li>
          ))}
        </ul>
        <div className="mt-1.5 flex justify-end">
          <button
            type="button"
            data-testid="memory-notice-manage"
            onClick={manage}
            className="rounded-md border border-sky-300 px-2 py-0.5 text-[11px] font-medium text-sky-800 hover:bg-sky-100 dark:border-sky-700 dark:text-sky-200 dark:hover:bg-sky-900/60"
          >
            去管理
          </button>
        </div>
      </details>
    )
  }

  const forgotten = props.notice.kind === 'forgotten'
  const updated = props.notice.kind === 'updated'
  const promoted = props.notice.kind === 'promoted'
  const tone = forgotten
    ? {
        frame: 'border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900/80 dark:text-zinc-200',
        button: 'border-zinc-300 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800',
        restore: 'border-emerald-300 text-emerald-800 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-200 dark:hover:bg-emerald-950/60',
        icon: 'archive',
        verb: '已忘掉',
        revokedVerb: '已撤销忘掉',
      }
    : promoted
      ? {
          frame: 'border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/45 dark:text-amber-100',
          button: 'border-amber-300/80 bg-white/70 text-amber-900 hover:bg-amber-100/70 dark:border-amber-700 dark:bg-zinc-900/70 dark:text-amber-100 dark:hover:bg-amber-900/50',
          restore: 'border-amber-300 text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-900/50',
          icon: 'pin',
          verb: '常驻',
          revokedVerb: '已取消常驻',
        }
      : {
          frame: 'border-emerald-200 bg-emerald-50/80 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-100',
          button: 'border-zinc-300 bg-white/60 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:bg-zinc-800',
          restore: 'border-emerald-300 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:text-emerald-200 dark:hover:bg-emerald-900/60',
          icon: updated ? 'restore' : 'spark',
          verb: updated ? '已更新' : '已记住',
          revokedVerb: '已撤销',
        }

  return (
    <div
      data-testid={forgotten ? 'memory-notice-forgotten' : promoted ? 'memory-notice-promoted' : 'memory-notice-saved'}
      data-kind={props.notice.kind}
      data-revoked={allRevoked ? 'true' : 'false'}
      className={`mt-1 flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-1.5 text-[12px] ${tone.frame}`}
    >
      {props.notice.items.map((item, index) => {
        const revoked = revokedIds.includes(item.id)
        const itemBusy = busyId === item.id
        const label = promoted
          ? (revoked ? `已取消常驻（记忆已保留）：${item.content}` : `已把『${item.content}』设为常驻记忆`)
          : (revoked ? `${tone.revokedVerb}：${item.content}` : `${tone.verb}：${item.content}`)
        return (
          <div key={item.id} data-item-id={item.id} className="flex min-w-0 flex-wrap items-center gap-2">
            <span aria-hidden="true" className="inline-flex shrink-0 items-center">{shellIcon(tone.icon, 'h-3.5 w-3.5')}</span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{label}</span>
            {revoked ? (
              promoted ? (
                <button
                  type="button"
                  data-testid="memory-notice-manage"
                  onClick={manage}
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium ${tone.restore}`}
                >
                  管理
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="memory-notice-restore"
                  disabled={busy}
                  onClick={() => void restoreItem(item)}
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium disabled:opacity-50 ${tone.restore}`}
                >
                  {itemBusy ? '处理中…' : '重新记住'}
                </button>
              )
            ) : (
              <>
                {forgotten || index > 0 ? null : (
                  <button
                    type="button"
                    data-testid="memory-notice-manage"
                    onClick={manage}
                    className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium ${tone.restore}`}
                  >
                    管理
                  </button>
                )}
                <button
                  type="button"
                  data-testid="memory-notice-undo"
                  disabled={busy}
                  onClick={() => void undoItem(item)}
                  className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium disabled:opacity-50 ${tone.button}`}
                >
                  {itemBusy ? '处理中…' : '撤销'}
                </button>
              </>
            )}
          </div>
        )
      })}
      {error === null ? null : <span className="w-full min-w-0 [overflow-wrap:anywhere] text-[11px] text-rose-700 dark:text-rose-300">{error}</span>}
    </div>
  )
}

/**
 * 失败卡的动作区（D1）：
 * - 纯对话失败且本轮没有工具 → 「重试这一轮」（同一输入再提交；重复点击由 retry store 幂等拦截）；
 * - 本轮执行过工具 → **不自动重放副作用**，只解释原因并给「在输入框继续」安全入口。
 *
 * 错误卡原文保留；重试失败只追加原因，不替换错误事实。
 */
function ErrorRowActions(props: {
  errorKey: string
  sessionId?: string
  retryText?: string
  blockedByTools: boolean
  onFocusComposer?: () => void
  onRetrySubmit?: (input: { sessionId: string; text: string }) => Promise<{ accepted: boolean; code?: string; message?: string }>
}) {
  const storeKey = retryKeyOf(props.sessionId, props.errorKey)
  const entry = useConversationRetry((state) => state.byKey[storeKey])
  const retry = useConversationRetry((state) => state.retry)
  const [attempted, setAttempted] = useState(false)

  useEffect(() => {
    if (entry?.status !== 'accepted') setAttempted(false)
  }, [entry?.status])

  if (props.blockedByTools) {
    return (
      <div data-testid="retry-blocked-tools" className="flex flex-col gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1.5 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/70 dark:text-amber-100">
        <span>本轮执行过工具：系统没有自动重放（避免重复副作用）。检查上方工具活动后，在输入框继续。</span>
        <div className="flex justify-end">
          <ContinueInComposerButton testId="retry-continue-in-composer" onFocusComposer={props.onFocusComposer} />
        </div>
      </div>
    )
  }
  if (props.sessionId === undefined || props.retryText === undefined) {
    return (
      <div className="flex justify-end">
        <ContinueInComposerButton testId="retry-continue-in-composer" onFocusComposer={props.onFocusComposer} />
      </div>
    )
  }
  const sending = entry?.status === 'sending'
  const accepted = entry?.status === 'accepted'
  return (
    <div data-testid="retry-actions" className="flex flex-wrap items-center justify-end gap-2">
      {entry?.status === 'failed' ? (
        <span data-testid="retry-error" className="min-w-0 flex-1 [overflow-wrap:anywhere] text-[11px] text-rose-700 dark:text-rose-300">
          {entry.message ?? '重试没有发出'}
        </span>
      ) : null}
      <button
        type="button"
        data-testid="retry-turn"
        data-retry-state={entry?.status ?? 'idle'}
        disabled={sending || accepted}
        onClick={() => {
          if (sending || accepted) return
          setAttempted(true)
          void retry({
            errorKey: props.errorKey,
            sessionId: props.sessionId!,
            text: props.retryText!,
            ...(props.onRetrySubmit === undefined ? {} : { submit: props.onRetrySubmit }),
          })
        }}
        title={accepted ? '已经重新发送：这一轮的输入不会再重复提交' : '用同一段输入重新提交这一轮'}
        className="rounded-md border border-rose-300 bg-zinc-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-rose-700 dark:bg-slate-900 dark:text-rose-200 dark:hover:bg-rose-950/60"
      >
        {accepted ? '已重新发送' : sending ? '正在重试…' : attempted && entry?.status === 'failed' ? '再次重试' : '重试这一轮'}
      </button>
      <ContinueInComposerButton testId="retry-continue-in-composer" onFocusComposer={props.onFocusComposer} />
    </div>
  )
}

/** 晓灵流式与已落定消息共享同一折叠入口。 */
function ReasoningDetails({ text }: { text: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="min-w-0 max-w-full a-text-3">
      <button type="button" data-testid="assistant-reasoning-toggle" aria-expanded={open}
        className="inline-flex min-h-8 items-center gap-1 text-xs hover:underline" onClick={() => setOpen(!open)}>
        {open ? '收起' : '查看'}思考细节 <span aria-hidden="true">{open ? '⌄' : '›'}</span>
      </button>
      {open && <pre data-testid="reasoning-panel" className="a-border a-text-2 max-h-48 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 pl-3 font-mono text-xs leading-relaxed">{text}</pre>}
    </div>
  )
}

export const StreamingRow = memo(function StreamingRow(props: {
  inlineStop?: React.ReactNode
  mood?: WaitingMood
  text: string
  reasoning?: string
  lastTool?: ToolView
  variant?: 'workbench' | 'assistant'
}) {
  const [expanded, setExpanded] = useState(false)
  const assistantVariant = props.variant === 'assistant'
  const reasoning = props.reasoning ?? ''
  const previousText = useRef(props.text)
  useEffect(() => {
    // 正文**增长**（新 delta 到达）= 用户该看正文了；只在文本真变化时自动收起，
    // 否则用户点开面板的下一帧就会被自己的点击关掉（expanded 也在依赖里）。
    if (props.text === previousText.current) return
    previousText.current = props.text
    if (props.text.length > 0 && expanded) setExpanded(false)
  }, [props.text, expanded])

  const blocks = useMemo(() => splitMarkdownBlocks(props.text), [props.text])
  const tailLine = assistantVariant ? undefined : reasoning.trim().split('\n').filter((line) => line.trim().length > 0).at(-1)
  const summary = tailLine !== undefined && tailLine.length > 0
    ? tailLine
    : props.lastTool === undefined
      ? '等待模型响应…'
      : `最近工具：${props.lastTool.name}${props.lastTool.argsSummary.length === 0 ? '' : ` · ${props.lastTool.argsSummary}`}`

  const hasText = props.text.trim().length > 0
  const streamingText = (
    <div data-testid="streaming-text" className={`flex flex-col gap-2 min-w-0 max-w-full [overflow-wrap:anywhere] text-[15px] ${assistantVariant ? 'leading-[1.75] a-text' : 'leading-relaxed text-zinc-900'}`}>
      {blocks.map((block, index) => (
        <BlockView key={`live-b-${index}`} block={block} live variant={props.variant ?? 'workbench'} />
      ))}
      <span className="wp4-caret ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 bg-sky-500" aria-hidden="true" />
    </div>
  )

  return (
    <div
      data-message-row=""
      data-role="assistant"
      data-status="streaming"
      {...(assistantVariant ? { 'data-variant': 'assistant' } : {})}
      className={`mx-auto flex min-w-0 max-w-full justify-start px-4 ${assistantVariant ? 'w-[720px] py-2.5' : 'w-4xl py-1.5 xl:w-5xl'}`}
    >
      <div className={assistantVariant
        ? assistantColumn
        : 'flex min-w-0 max-w-[min(54rem,92%)] flex-col [overflow-wrap:anywhere] gap-1.5 rounded-[20px] rounded-bl-sm border border-zinc-200/90 bg-[#fafafa]/90 px-4.5 py-3.5 shadow-[0_1px_3px_rgba(0,0,0,0.03)]'}
      >
        {assistantVariant ? null : (
          <span className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-500">
            <span className="inline-flex h-4 w-4 animate-pulse items-center justify-center rounded-full bg-amber-500/15 text-[10px] font-bold text-amber-700" aria-hidden="true">✦</span>
            <span>助手 · 生成中</span>
          </span>
        )}
        {!assistantVariant && (
          <button
            type="button"
            data-testid="reasoning-summary"
            data-has-reasoning={reasoning.length > 0 ? 'true' : 'false'}
            onClick={() => setExpanded((value) => !value)}
            className="flex max-w-full items-center gap-1.5 truncate rounded-lg bg-zinc-100/90 px-2.5 py-1 text-left text-[11px] text-zinc-600 transition hover:bg-zinc-200/70"
            title={expanded ? '收起思考过程' : '展开思考过程'}
          >
            <span className="shrink-0 font-medium text-amber-700">✦ 思考</span>
            <span data-testid="reasoning-summary-text" className="truncate text-zinc-500">{summary}</span>
            <span className="ml-auto shrink-0 text-[10px] text-zinc-400">{expanded ? '▲' : '▼'}</span>
          </button>
        )}
        {!assistantVariant && expanded ? (
          <pre
            data-testid="reasoning-panel"
            className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded-xl border border-zinc-200/70 bg-zinc-50 p-3 font-mono text-[11.5px] leading-relaxed text-zinc-700 shadow-inner"
          >
            {reasoning.length > 0 ? reasoning : summary}
          </pre>
        ) : null}
        {!assistantVariant ? streamingText : hasText ? (
          <div className={`${assistantBubble} gap-2`}>{streamingText}</div>
        ) : (
          <WaitingLine inlineStop={props.inlineStop} mood={props.mood} />
        )}
        {assistantVariant && ((hasText && props.inlineStop) || reasoning) ? (
          <div className="flex min-w-0 w-full flex-col items-start gap-1.5 pl-1">
            {hasText && props.inlineStop}
            {reasoning && <ReasoningDetails text={reasoning} />}
          </div>
        ) : null}
      </div>
    </div>
  )
})
