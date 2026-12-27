import {
  formatCny,
  formatReplyCostBadge,
  formatTokenInt,
  type ReplyCostDetail,
} from '@personal/cost-metering/contract'
import { useEffect, useRef, useState } from 'react'


export interface ReplyCostBadgeProps {
  reply: ReplyCostDetail
  variant: 'assistant' | 'workbench'
  /** 22b：未定价模型点「去填单价 →」直接进单价与汇率子页。 */
  onOpenPrices?: () => void
}

export function ReplyCostBadge(props: ReplyCostBadgeProps) {
  const { reply, variant, onOpenPrices } = props
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const assistant = variant === 'assistant'

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (containerRef.current !== null && !containerRef.current.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const badgeText = formatReplyCostBadge(reply)
  const triggerClass = assistant
    ? `inline-flex min-h-10 items-center rounded-lg px-2.5 text-xs font-normal tabular-nums transition-colors ${open ? 'a-active a-text' : 'a-text-3 a-hover'}`
    : `inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-normal tabular-nums transition-colors ${open ? 'bg-zinc-200/80 text-zinc-900' : 'text-zinc-400 hover:bg-zinc-200/60 hover:text-zinc-700'}`

  const surfaceClass = assistant
    ? 'a-surface a-border a-text'
    : 'bg-white border-zinc-200 text-zinc-900'
  const mutedClass = assistant ? 'a-text-2' : 'text-zinc-500'
  const subtleClass = assistant ? 'a-text-3' : 'text-zinc-400'
  const dividerClass = assistant ? 'bg-[var(--a-border)]' : 'bg-zinc-200/80'

  return (
    <div ref={containerRef} className="relative inline-flex items-center">
      <button
        type="button"
        data-testid="reply-cost-trigger"
        data-turn={String(reply.turn)}
        data-pricing-source={reply.pricingSource}
        aria-expanded={open ? 'true' : 'false'}
        title={reply.priceNote ?? '这条回复花了多少'}
        onClick={() => setOpen((current) => !current)}
        className={triggerClass}
      >
        {badgeText}{reply.pricingBasis === 'builtin_reference' ? ' · 参考价' : ''}
      </button>

      {open ? (
        <>
          <div
            data-testid="reply-cost-backdrop"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-30 bg-black/30 sm:hidden"
            aria-hidden="true"
          />
          <div
            data-testid="reply-cost-popover"
            role="dialog"
            aria-label="这条回复的用量明细"
            style={{ boxShadow: 'var(--cost-pop-shadow)' }}
            className={`${surfaceClass} fixed inset-x-0 bottom-0 z-40 max-h-[78vh] overflow-y-auto rounded-t-[20px] border p-4 pb-7 text-left sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-[calc(100%+6px)] sm:max-h-none sm:w-[340px] sm:max-w-[calc(100vw-24px)] sm:overflow-visible sm:rounded-2xl sm:p-3.5`}
          >
            <div className="flex items-baseline justify-between gap-2">
              <h4 className="shrink-0 text-sm font-semibold">这条回复的用量</h4>
              <span className={`min-w-0 truncate text-xs ${subtleClass}`} title={reply.modelName}>
                {reply.modelName}
              </span>
            </div>

            <div className={`my-2.5 h-px ${dividerClass}`} />

            <div className="space-y-1 text-[13px]">
              <div className="flex items-baseline justify-between gap-3">
                <span className={mutedClass}>读入</span>
                <span data-testid="reply-cost-input" className="font-medium tabular-nums">
                  {formatTokenInt(reply.totalInputTokens)} token
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3 pl-3 text-[12.5px]">
                <span className={subtleClass}>其中缓存命中</span>
                <span data-testid="reply-cost-cached" className={`font-medium tabular-nums ${mutedClass}`}>
                  {formatTokenInt(reply.cachedTokens)}
                  {reply.cacheHitPercent !== null ? `（${reply.cacheHitPercent}%）` : ''}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className={mutedClass}>写出</span>
                <span data-testid="reply-cost-output" className="font-medium tabular-nums">
                  {formatTokenInt(reply.outputTokens)} token
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className={mutedClass}>思考</span>
                <span
                  data-testid="reply-cost-reasoning"
                  className={`font-medium tabular-nums ${reply.reasoningTokens === null ? subtleClass : ''}`}
                >
                  {reply.reasoningTokens === null ? '服务商未上报' : `${formatTokenInt(reply.reasoningTokens)} token`}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-3">
                <span className={mutedClass}>调用模型</span>
                <span data-testid="reply-cost-calls" className="font-medium tabular-nums">
                  {reply.callCount} 次{reply.callCount > 1 ? '（含工具调用后的续写）' : ''}
                </span>
              </div>
            </div>

            <div className={`my-2.5 h-px ${dividerClass}`} />

            <div className="space-y-1 text-[13px]">
              {reply.pricingBasis === 'builtin_reference' && <p className="text-xs">{reply.priceNote}</p>}
              {reply.pricingSource === 'plan' ? (
                <div className="flex items-baseline justify-between gap-3">
                  <span className={mutedClass}>计费方式</span>
                  <span data-testid="reply-cost-amount" className="font-medium">包月套餐，不单独算钱</span>
                </div>
              ) : reply.pricingSource === 'unpriced' ? (
                <>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className={mutedClass}>金额</span>
                    <span data-testid="reply-cost-amount" className="font-medium">未定价</span>
                  </div>
                  {onOpenPrices !== undefined ? (
                    <div className="pt-0.5">
                      <button
                        type="button"
                        data-testid="reply-cost-open-prices"
                        onClick={() => {
                          setOpen(false)
                          onOpenPrices()
                        }}
                        className="text-[13px] underline underline-offset-[3px] hover:opacity-80"
                      >
                        去填单价 →
                      </button>
                    </div>
                  ) : null}
                </>
              ) : reply.costCny !== null ? (
                <>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className={mutedClass}>这条回复</span>
                    <span data-testid="reply-cost-amount" className="font-medium tabular-nums">
                      {formatCny(reply.costCny)}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className={mutedClass}>缓存命中省下</span>
                    <span
                      data-testid="reply-cost-cache-saved"
                      className="font-medium tabular-nums"
                      style={{ color: 'var(--cost-ok-text)' }}
                    >
                      {formatCny(reply.cacheSavedCny ?? 0)}
                    </span>
                  </div>
                </>
              ) : (
                <div className="flex items-baseline justify-between gap-3">
                  <span className={mutedClass}>金额</span>
                  <span data-testid="reply-cost-amount" className="font-medium">暂时算不出</span>
                </div>
              )}
            </div>

            <p className={`mt-2.5 text-[11.5px] leading-relaxed ${subtleClass}`}>
              金额为估算；思考 token 有的服务商不上报，不上报时不计入、也不当成 0。
            </p>
          </div>
        </>
      ) : null}
    </div>
  )
}
