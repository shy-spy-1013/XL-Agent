import {
  contextHintForSnapshot,
  formatCny,
  formatCompactTokens,
  formatContextWindowShort,
  formatTokenInt,
  type ContextPartKey,
  type ContextTier,
  type SessionContextMeterSnapshot,
} from '@personal/cost-metering/contract'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { CostMeterError } from '../store/cost-meter-store.ts'
import { useCostDashboardStore } from '../store/cost-dashboard-store.ts'
import { TechnicalCodeDetails } from './TechnicalCodeDetails.tsx'


const PART_COLOR: Readonly<Record<ContextPartKey, string>> = {
  system_tools: 'var(--cost-s1)',
  memory: 'var(--cost-s2)',
  history: 'var(--cost-s3)',
  files_images: 'var(--cost-s4)',
  compaction_summary: 'var(--cost-s5)',
}

function ringColorOf(tier: ContextTier): string {
  if (tier === 'hi') return 'var(--cost-ring-hi)'
  if (tier === 'mid') return 'var(--cost-ring-mid)'
  return 'var(--cost-ring-ok)'
}

function RingSvg(props: { percent: number; tier: ContextTier }) {
  const r = 7
  const c = 2 * Math.PI * r
  const clamped = Math.max(0, Math.min(100, props.percent))
  const dash = (c * clamped) / 100
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
      <circle cx="9" cy="9" r={r} fill="none" stroke="var(--cost-track)" strokeWidth="2.4" />
      <circle
        cx="9"
        cy="9"
        r={r}
        fill="none"
        stroke={ringColorOf(props.tier)}
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${c}`}
        transform="rotate(-90 9 9)"
      />
    </svg>
  )
}

export interface ContextMeterRingProps {
  snapshot: SessionContextMeterSnapshot | null
  loading?: boolean
  error?: CostMeterError | null
  variant: 'assistant' | 'workbench'
  /** 22a 遗留 #1 收口：输入框外层容器 ref，桌面端面板在其上方弹出，绝不遮挡输入区域。 */
  anchorRef?: RefObject<HTMLElement | null>
  /** 22b：点「查看全部费用 →」进入费用页。 */
  onOpenCost?: () => void
  /** 22b：未定价提示里点「去填单价 →」直接进单价与汇率子页。 */
  onOpenPrices?: () => void
  /** 空会话处于页面中央时，面板向上弹出空间足够；可透传附加样式。 */
  className?: string
}

export function ContextMeterRing(props: ContextMeterRingProps) {
  const { snapshot, loading = false, error = null, variant, anchorRef, onOpenCost, onOpenPrices } = props
  const [open, setOpen] = useState(false)
  const [extraBottomPx, setExtraBottomPx] = useState(0)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const syncBudgetFromMeter = useCostDashboardStore((state) => state.syncBudgetFromMeter)

  // 将快照里附带的本月预算状态同步给顶部提醒横幅（零额外轮询）
  useEffect(() => {
    if (snapshot?.monthlyBudget !== undefined) {
      syncBudgetFromMeter(snapshot.monthlyBudget)
    }
  }, [snapshot?.monthlyBudget, syncBudgetFromMeter])

  // 计算触发按钮到输入框容器顶边的垂直偏移，保证桌面端弹出层始终悬浮在输入框上方、绝不压住文本输入区
  useLayoutEffect(() => {
    if (!open) {
      setExtraBottomPx(0)
      return
    }
    const recompute = () => {
      if (typeof window !== 'undefined' && window.innerWidth < 640) {
        setExtraBottomPx(0)
        return
      }
      const triggerEl = containerRef.current
      const anchorEl = anchorRef?.current ?? null
      if (triggerEl === null || anchorEl === null) {
        setExtraBottomPx(0)
        return
      }
      const delta = triggerEl.getBoundingClientRect().top - anchorEl.getBoundingClientRect().top
      setExtraBottomPx(delta > 0 ? Math.ceil(delta) : 0)
    }
    recompute()
    window.addEventListener('resize', recompute)
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined' && anchorRef?.current !== null && anchorRef?.current !== undefined) {
      observer = new ResizeObserver(recompute)
      observer.observe(anchorRef.current)
    }
    return () => {
      window.removeEventListener('resize', recompute)
      observer?.disconnect()
    }
  }, [open, anchorRef])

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

  const percent = snapshot?.percent ?? null
  const tier: ContextTier = snapshot?.tier ?? 'ok'
  const assistant = variant === 'assistant'

  const triggerClass = assistant
    ? `inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full py-1 pl-1.5 pr-2 text-[12.5px] tabular-nums transition-colors ${open ? 'a-active a-text' : 'a-text-2 a-hover'}`
    : `inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 text-[12.5px] tabular-nums transition-colors ${open ? 'border-zinc-300 bg-zinc-100 text-zinc-900' : 'text-zinc-600 hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-900'}`

  const panelSurfaceClass = assistant
    ? 'a-surface a-border a-text'
    : 'bg-white border-zinc-200 text-zinc-900'

  const mutedTextClass = assistant ? 'a-text-2' : 'text-zinc-500'
  const subtleTextClass = assistant ? 'a-text-3' : 'text-zinc-400'
  const dividerClass = assistant ? 'bg-[var(--a-border)]' : 'bg-zinc-200/80'

  const hintClass = tier === 'hi'
    ? (assistant ? 'a-err-banner' : 'border border-orange-200 bg-red-50 text-orange-900')
    : tier === 'mid'
      ? (assistant ? 'a-warn' : 'border border-amber-200 bg-amber-50 text-amber-900')
      : (assistant ? 'a-surface-2 a-text-2' : 'bg-zinc-100/80 text-zinc-600')

  const totalCallsText = snapshot !== null && snapshot.sessionCost.totalCalls > 0
    ? (() => {
        const sc = snapshot.sessionCost
        const base = `共调用模型 ${sc.totalCalls} 次`
        if (sc.backgroundCalls <= 0) return base
        const parts = sc.backgroundBreakdown.map((item) => `${item.label} ${item.calls}`).join('、')
        return `${base}，其中后台 ${sc.backgroundCalls} 次${parts.length > 0 ? `（${parts}）` : ''}`
      })()
    : null

  return (
    <div ref={containerRef} className={`relative inline-flex items-center ${props.className ?? ''}`}>
      <button
        type="button"
        data-testid="context-meter-trigger"
        data-tier={tier}
        data-percent={percent === null ? '' : String(percent)}
        aria-expanded={open ? 'true' : 'false'}
        aria-label={percent === null ? '上下文和费用' : `上下文已用 ${percent}%`}
        title="上下文和费用"
        onClick={() => setOpen((current) => !current)}
        className={triggerClass}
      >
        <RingSvg percent={percent ?? 0} tier={tier} />
        <span>{percent === null ? (loading ? '…' : '—') : `${percent}%`}</span>
      </button>

      {open ? (
        <>
          {/* 手机端底部弹出遮罩 */}
          <div
            data-testid="context-meter-backdrop"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-30 bg-black/30 sm:hidden"
            aria-hidden="true"
          />
          <div
            data-testid="context-meter-popover"
            data-tier={tier}
            role="dialog"
            aria-label="上下文和费用详情"
            style={{
              boxShadow: 'var(--cost-pop-shadow)',
              ...(extraBottomPx > 0 ? { bottom: `calc(100% + ${extraBottomPx + 10}px)` } : {}),
            }}
            className={`${panelSurfaceClass} fixed inset-x-0 bottom-0 z-40 max-h-[78vh] overflow-y-auto rounded-t-[20px] border p-4 pb-7 text-left sm:absolute sm:inset-x-auto sm:bottom-[calc(100%+10px)] sm:right-0 sm:max-h-none sm:w-[380px] sm:overflow-visible sm:rounded-2xl sm:p-4`}
          >
            {snapshot === null && error !== null ? (
              <div data-testid="context-meter-error" className="space-y-2">
                <h4 className="text-sm font-semibold">上下文与费用</h4>
                <p className={`text-xs ${mutedTextClass}`}>{error.message}，不影响继续聊天。</p>
                <TechnicalCodeDetails code={error.code} testId="context-meter-error-code" />
              </div>
            ) : snapshot === null ? (
              <div data-testid="context-meter-loading" className="space-y-2 py-2">
                <div className="h-4 w-24 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
                <div className="h-6 w-48 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
              </div>
            ) : (
              <>
                <div className="flex items-baseline justify-between gap-2.5">
                  <h4 className="shrink-0 text-sm font-semibold">上下文</h4>
                  <span
                    data-testid="context-meter-model-meta"
                    className={`min-w-0 truncate text-xs tabular-nums ${subtleTextClass}`}
                    title={`${snapshot.modelName}${snapshot.contextWindow !== null ? ` · ${formatContextWindowShort(snapshot.contextWindow)} 上下文（${formatTokenInt(snapshot.contextWindow)} token）` : ''}`}
                  >
                    {snapshot.modelName}
                    {snapshot.contextWindow !== null ? ` · ${formatContextWindowShort(snapshot.contextWindow)} 上下文` : ''}
                  </span>
                </div>

                <div className="mt-2 flex flex-wrap items-baseline gap-2">
                  <span data-testid="context-meter-percent" className="text-[22px] font-semibold leading-tight tracking-tight tabular-nums">
                    {snapshot.percent === null ? '—' : `${snapshot.percent}%`}
                  </span>
                  <span data-testid="context-meter-tokens" className={`text-[13px] tabular-nums ${mutedTextClass}`}>
                    已用 {formatTokenInt(snapshot.usedTokens)}
                    {snapshot.contextWindow !== null ? ` / ${formatContextWindowShort(snapshot.contextWindow)}` : ''} token
                  </span>
                </div>

                {/* 分段进度条 + 实际生效水位标记 */}
                <div
                  data-testid="context-meter-bar"
                  className="relative mb-6 mt-4 flex h-[10px] overflow-visible rounded-full"
                  style={{ background: 'var(--cost-track)' }}
                >
                  {snapshot.contextWindow !== null && snapshot.contextWindow > 0 ? (
                    snapshot.breakdown.map((part, idx) => {
                      const widthPct = Math.min(100, (part.tokens / snapshot.contextWindow!) * 100)
                      if (widthPct <= 0) return null
                      const isFirstNonZero = snapshot.breakdown.slice(0, idx).every((prev) => prev.tokens <= 0)
                      return (
                        <div
                          key={part.key}
                          title={`${part.label}：${formatTokenInt(part.tokens)}`}
                          style={{
                            width: `${widthPct}%`,
                            backgroundColor: PART_COLOR[part.key],
                            borderRight: '2px solid var(--a-surface, #ffffff)',
                            borderRadius: isFirstNonZero ? '999px 0 0 999px' : undefined,
                          }}
                          className="h-full shrink-0"
                        />
                      )
                    })
                  ) : null}
                  {snapshot.thresholds?.softPercent !== null && snapshot.thresholds?.softPercent !== undefined ? (
                    <div
                      data-testid="context-meter-mark-soft"
                      style={{ left: `${snapshot.thresholds.softPercent}%`, borderLeft: '1.5px dashed var(--a-text-3, #878178)' }}
                      className="pointer-events-none absolute -bottom-1 -top-1 w-0"
                    >
                      <span
                        data-testid="context-meter-mark-soft-label"
                        title="你闲置 10 分钟或切到别的对话时，悄悄整理较早的内容，不打断你。"
                        className={`pointer-events-auto absolute top-4 -translate-x-1/2 cursor-help whitespace-nowrap text-[10.5px] ${subtleTextClass}`}
                      >
                        {snapshot.thresholds.softLabel}
                      </span>
                    </div>
                  ) : null}
                  {snapshot.thresholds !== null ? (
                    <div
                      data-testid="context-meter-mark-hard"
                      style={{ left: `${snapshot.thresholds.hardPercent}%`, borderLeft: '1.5px dashed var(--a-text-3, #878178)' }}
                      className="pointer-events-none absolute -bottom-1 -top-1 w-0"
                    >
                      <span
                        data-testid="context-meter-mark-hard-label"
                        title={snapshot.thresholds.softPercent !== null
                          ? '到这里时，下一条消息发出前会强制把较早的聊天整理成摘要，要多等几秒。'
                          : '到这里时，下一条消息发出前会自动把较早的内容整理成摘要，要多等几秒。'}
                        className={`pointer-events-auto absolute top-4 -translate-x-1/2 cursor-help whitespace-nowrap text-[10.5px] ${subtleTextClass}`}
                      >
                        {snapshot.thresholds.hardLabel}
                      </span>
                    </div>
                  ) : null}
                </div>

                {/* 五类来源分项（求和严格等于已用总数） */}
                <div data-testid="context-meter-breakdown" className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2.5 gap-y-1 text-[12.5px]">
                  {snapshot.breakdown.map((part) => (
                    <div key={part.key} className="contents">
                      <span
                        className="inline-block h-[9px] w-[9px] rounded-[3px]"
                        style={{ backgroundColor: PART_COLOR[part.key] }}
                        aria-hidden="true"
                      />
                      <span className="truncate">{part.label}</span>
                      <span data-testid={`context-part-${part.key}`} className={`tabular-nums ${mutedTextClass}`}>
                        {formatTokenInt(part.tokens)}
                      </span>
                    </div>
                  ))}
                </div>

                {/* 档位提示 */}
                <div data-testid="context-meter-hint" className={`mt-3 rounded-[10px] px-2.5 py-2 text-[12.5px] leading-relaxed ${hintClass}`}>
                  {contextHintForSnapshot(snapshot)}
                </div>

                <div className={`my-3.5 h-px ${dividerClass}`} />

                {/* 费用区 */}
                <div data-testid="context-meter-cost-section" className="space-y-1.5">
                  <h4 className="mb-1.5 text-sm font-semibold">费用</h4>
                  {snapshot.sessionCost.unpricedCostLimitWarning && (
                    <p role="status" className="a-warn rounded-lg border p-2 text-xs leading-relaxed">
                      {snapshot.sessionCost.unpricedCostLimitWarning}
                    </p>
                  )}
                  {snapshot.sessionCost.unpricedCalls > 0 && snapshot.sessionCost.pricedCoveragePercent !== undefined &&
                    <p className="text-xs">已计价 {snapshot.sessionCost.pricedCoveragePercent}% · 未定价 {snapshot.sessionCost.unpricedTokens} 词元</p>}
                  {!!snapshot.sessionCost.inFlightTokens && <p className="text-xs">
                    全部进行中预留 {snapshot.sessionCost.inFlightTokens} 词元 · 预计 ${((snapshot.sessionCost.inFlightMicroUsd ?? 0) / 1e6).toFixed(4)}
                    {!!snapshot.sessionCost.inFlightUnpricedCount && `，另有 ${snapshot.sessionCost.inFlightUnpricedCount} 次未定价`}
                  </p>}
                  {snapshot.sessionCost.pricingSource === 'plan' ? (
                    <>
                      <div className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span className={mutedTextClass}>本对话累计</span>
                        <span data-testid="context-meter-session-total" className="font-medium tabular-nums">
                          {formatCompactTokens(snapshot.sessionCost.totalTokens)}
                        </span>
                      </div>
                      <p className={`text-xs ${subtleTextClass}`}>
                        这个模型标了「包月套餐」，不单独算钱，只统计用量。
                      </p>
                      {totalCallsText !== null ? (
                        <p data-testid="context-meter-calls" className={`text-xs ${subtleTextClass}`}>{totalCallsText}</p>
                      ) : null}
                    </>
                  ) : snapshot.sessionCost.pricingSource === 'unpriced' && snapshot.sessionCost.totalCostCny === null ? (
                    <>
                      <div className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span className={mutedTextClass}>本对话累计</span>
                        <span data-testid="context-meter-session-total" className="font-medium tabular-nums">
                          {formatCompactTokens(snapshot.sessionCost.totalTokens)} · 未定价
                        </span>
                      </div>
                      <p className={`text-xs ${subtleTextClass}`}>
                        这是你自己加的模型，还没填单价，所以算不出钱。
                      </p>
                      {onOpenPrices !== undefined ? (
                        <button
                          type="button"
                          data-testid="context-meter-open-prices"
                          onClick={() => {
                            setOpen(false)
                            onOpenPrices()
                          }}
                          className="text-[13px] underline underline-offset-[3px] hover:opacity-80"
                        >
                          去填单价 →
                        </button>
                      ) : null}
                      {totalCallsText !== null ? (
                        <p data-testid="context-meter-calls" className={`text-xs ${subtleTextClass}`}>{totalCallsText}</p>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="flex items-baseline justify-between gap-3 text-[13px]">
                        <span className={mutedTextClass}>本对话累计</span>
                        <span data-testid="context-meter-session-total" className="font-medium tabular-nums">
                          {snapshot.sessionCost.totalCostCny === null ? '暂时算不出' : formatCny(snapshot.sessionCost.totalCostCny)}
                        </span>
                      </div>
                      {snapshot.sessionCost.totalCostCny === null && snapshot.sessionCost.totalCalls > 0 ? (
                        <p className={`text-xs ${subtleTextClass}`}>
                          服务商本次未返回用量，所以暂时算不出金额。
                        </p>
                      ) : null}
                      {snapshot.sessionCost.totalCostCny !== null && snapshot.sessionCost.unpricedCalls > 0 ? (
                        <p className={`text-xs ${subtleTextClass}`}>
                          另有 {snapshot.sessionCost.unpricedCalls} 次未定价调用未计入金额。
                        </p>
                      ) : null}
                      {totalCallsText !== null ? (
                        <p data-testid="context-meter-calls" className={`text-xs ${subtleTextClass}`}>{totalCallsText}</p>
                      ) : null}
                      {snapshot.sessionCost.lastReplyCostCny !== null ? (
                        <div className="flex items-baseline justify-between gap-3 text-[13px]">
                          <span className={mutedTextClass}>上一条回复</span>
                          <span data-testid="context-meter-last-reply" className="font-medium tabular-nums">
                            {formatCny(snapshot.sessionCost.lastReplyCostCny)}
                          </span>
                        </div>
                      ) : null}
                      {snapshot.sessionCost.cacheSavedCny !== null && snapshot.sessionCost.cacheSavedCny > 0 ? (
                        <div className="flex items-baseline justify-between gap-3 text-[13px]">
                          <span className={mutedTextClass}>缓存命中省下</span>
                          <span
                            data-testid="context-meter-cache-saved"
                            className="font-medium tabular-nums"
                            style={{ color: 'var(--cost-ok-text)' }}
                          >
                            {formatCny(snapshot.sessionCost.cacheSavedCny)}
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>

                {error !== null ? (
                  <div className="mt-2">
                    <TechnicalCodeDetails code={error.code} testId="context-meter-error-code" />
                  </div>
                ) : null}

                <div className={`my-3 h-px ${dividerClass}`} />

                <div className="flex items-center justify-between gap-2">
                  {onOpenCost !== undefined ? (
                    <button
                      type="button"
                      data-testid="context-meter-open-cost"
                      onClick={() => {
                        setOpen(false)
                        onOpenCost()
                      }}
                      className="text-[13px] underline underline-offset-[3px] hover:opacity-80"
                    >
                      查看全部费用 →
                    </button>
                  ) : <span />}
                  <span className={`text-[11.5px] ${subtleTextClass}`}>金额为估算</span>
                </div>
                <p className={`mt-1.5 text-[11.5px] leading-relaxed ${subtleTextClass}`}>
                  按模型单价换算成人民币（1 美元 ≈ {snapshot.usdToCnyRate.toFixed(2)} 元）。「已用」是下一条发送时会带上的内容量。
                </p>
              </>
            )}
          </div>
        </>
      ) : null}
    </div>
  )
}
