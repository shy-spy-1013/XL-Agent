import {
  formatCompactTokenCount,
  formatTokenInt,
  formatYuan2,
  type CostDashboardDailyPoint,
  type CostDashboardPeriod,
  type CostDashboardSnapshot,
  type CostDashboardTopSession,
  type PricingSource,
} from '@personal/cost-metering/contract'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useCostDashboardStore } from '../store/cost-dashboard-store.ts'
import { CostPricingSubpage } from './CostPricingSubpage.tsx'
import { TechnicalCodeDetails } from './TechnicalCodeDetails.tsx'
import { shellIcon } from './icons.ts'


export interface CostDashboardViewProps {
  variant: 'assistant' | 'workbench'
  /** 外部直接进入「单价与汇率」子页（例如点击未定价提示里的「去填单价 →」）。 */
  subpage?: 'overview' | 'prices'
  onSubpageChange?: (subpage: 'overview' | 'prices') => void
  onBackToChat: () => void
  onOpenSession: (session: { sessionId: string; origin: 'assistant' | 'workbench' }) => void
  onRefreshMeter?: () => void
  readOnly?: boolean
}

const PERIOD_OPTIONS: readonly { id: CostDashboardPeriod; label: string; title: string }[] = [
  { id: 'today', label: '今天', title: '今天花费' },
  { id: '7d', label: '近 7 天', title: '近 7 天花费' },
  { id: 'month', label: '本月', title: '本月花费' },
  { id: 'last_month', label: '上月', title: '上月花费' },
]

function pricingSourceLabel(source: PricingSource): string {
  switch (source) {
    case 'official': return '官方单价'
    case 'custom': return '自填'
    case 'per_image': return '按张计价'
    case 'plan': return '包月套餐'
    case 'unpriced': return '未定价'
  }
}

interface ChartSeriesItem {
  readonly key: string
  readonly label: string
  readonly color: string
}

function DailyStackedChart(props: {
  daily: readonly CostDashboardDailyPoint[]
  series: readonly ChartSeriesItem[]
  chartBy: 'use' | 'model'
  assistant: boolean
}) {
  const { daily, series, chartBy, assistant } = props
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [width, setWidth] = useState(800)

  useEffect(() => {
    const el = wrapRef.current
    if (el === null) return
    const sync = () => {
      const measured = el.clientWidth
      if (measured > 0) setWidth(measured)
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const H = 220
  const pl = 42
  const pr = 8
  const pt = 10
  const pb = 22
  const plotW = Math.max(120, width - pl - pr)
  const plotH = H - pt - pb

  const maxDayVal = useMemo(() => {
    let m = 0
    for (const d of daily) {
      if (d.totalCostCny > m) m = d.totalCostCny
    }
    if (m <= 0) return 1
    if (m <= 0.1) return Math.ceil(m * 100) / 100
    if (m <= 1) return Math.ceil(m * 10) / 10
    return Math.ceil(m)
  }, [daily])

  const count = Math.max(1, daily.length)
  const bw = plotW / count
  const gap = Math.max(2, Math.min(18, bw * 0.28))
  const barW = Math.max(4, Math.min(36, bw - gap))
  const labelStride = count > 20 ? 5 : count > 10 ? 2 : 1

  const hoveredDay = hoverIdx !== null ? daily[hoverIdx] ?? null : null
  const hoveredLeftPx = hoverIdx !== null
    ? Math.max(8, Math.min(pl + hoverIdx * bw + bw / 2 + 10, width - 190))
    : 8

  const gridStroke = assistant ? 'var(--a-border)' : 'rgba(28, 25, 23, 0.09)'
  const labelFill = assistant ? 'var(--a-text-3)' : '#71717a'
  const hoverFill = assistant ? 'var(--a-hover)' : 'rgba(28, 25, 23, 0.05)'
  const tipClass = assistant
    ? 'a-surface a-border a-text'
    : 'border-zinc-200 bg-white text-zinc-900'

  return (
    <div ref={wrapRef} className="relative w-full">
      <svg
        data-testid="cost-daily-chart"
        role="img"
        aria-label="每天花费堆叠柱状图"
        viewBox={`0 0 ${width} ${H}`}
        className="block h-[220px] w-full select-none"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <g>
          {[0, 1, 2, 3, 4].map((step) => {
            const y = pt + plotH * (1 - step / 4)
            const val = (maxDayVal * step) / 4
            const tickText = maxDayVal >= 4 ? `¥${val.toFixed(0)}` : maxDayVal >= 0.4 ? `¥${val.toFixed(1)}` : `¥${val.toFixed(2)}`
            return (
              <g key={step}>
                <line x1={pl} x2={width - pr} y1={y} y2={y} stroke={gridStroke} strokeWidth={1} />
                <text x={pl - 6} y={y + 3.5} textAnchor="end" fill={labelFill} fontSize="10.5">
                  {tickText}
                </text>
              </g>
            )
          })}
        </g>

        {daily.map((d, idx) => {
          const slotX = pl + idx * bw
          const x = slotX + (bw - barW) / 2
          const values = chartBy === 'use' ? d.byPurpose : d.byModel
          const nonZero = series
            .map((s) => ({ series: s, val: values[s.key] ?? 0 }))
            .filter((entry) => entry.val > 0)

          let cursorY = H - pb
          const showLabel = idx % labelStride === 0 || idx === daily.length - 1
          return (
            <g key={d.day}>
              {nonZero.map((entry, segIdx) => {
                const segH = (plotH * entry.val) / maxDayVal
                const isTop = segIdx === nonZero.length - 1
                const drawH = Math.max(1.5, segH - (isTop ? 0 : 1.5))
                const y = cursorY - drawH
                cursorY -= segH
                return (
                  <rect
                    key={entry.series.key}
                    x={x}
                    y={y}
                    width={barW}
                    height={drawH}
                    rx={isTop ? Math.min(3, barW / 2) : 0}
                    fill={entry.series.color}
                  />
                )
              })}
              {showLabel ? (
                <text x={slotX + bw / 2} y={H - 5} textAnchor="middle" fill={labelFill} fontSize="10.5">
                  {d.label}
                </text>
              ) : null}
              <rect
                data-testid={`cost-chart-bar-${d.day}`}
                x={slotX}
                y={pt}
                width={bw}
                height={plotH}
                fill={hoverIdx === idx ? hoverFill : 'transparent'}
                style={{ cursor: 'pointer' }}
                onMouseEnter={() => setHoverIdx(idx)}
                onClick={() => setHoverIdx((prev) => (prev === idx ? null : idx))}
              />
            </g>
          )
        })}
      </svg>

      {hoveredDay !== null ? (
        <div
          data-testid="cost-chart-tooltip"
          style={{ left: `${hoveredLeftPx}px`, top: '8px', boxShadow: 'var(--cost-pop-shadow)' }}
          className={`pointer-events-none absolute z-10 min-w-[168px] rounded-[10px] border px-2.5 py-2 text-xs ${tipClass}`}
        >
          <div className="mb-1 flex items-center justify-between gap-3 font-semibold tabular-nums">
            <span>{hoveredDay.day}</span>
            <span>{formatYuan2(hoveredDay.totalCostCny)}</span>
          </div>
          {series.map((s) => {
            const val = (chartBy === 'use' ? hoveredDay.byPurpose : hoveredDay.byModel)[s.key] ?? 0
            if (val <= 0) return null
            return (
              <div key={s.key} className="flex items-center justify-between gap-3 py-0.5">
                <span className="flex items-center gap-1.5 truncate">
                  <span className="inline-block h-2 w-2 shrink-0 rounded-[2px]" style={{ backgroundColor: s.color }} />
                  <span className="truncate">{s.label}</span>
                </span>
                <span className="shrink-0 tabular-nums">{formatYuan2(val)}</span>
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export function CostDashboardView(props: CostDashboardViewProps) {
  const { variant } = props
  const assistant = variant === 'assistant'
  const readOnly = props.readOnly === true
  const [internalSubpage, setInternalSubpage] = useState<'overview' | 'prices'>(readOnly ? 'overview' : (props.subpage ?? 'overview'))
  const subpage = readOnly ? 'overview' : (props.subpage ?? internalSubpage)
  const setSubpage = (next: 'overview' | 'prices') => {
    if (readOnly && next === 'prices') return
    setInternalSubpage(next)
    props.onSubpageChange?.(next)
  }

  const period = useCostDashboardStore((state) => state.period)
  const snapshot = useCostDashboardStore((state) => state.snapshot)
  function modelLabel(row: CostDashboardSnapshot['byModel'][number]) {
    const same = snapshot!.byModel.filter(m => m.modelName === row.modelName)
    if (same.length === 1) return row.modelName
    const suffix = same.some(m => m.providerId === row.providerId && m.modelId !== row.modelId)
      ? row.providerId + '/' + row.modelId : row.providerId
    return row.modelName + ' · ' + suffix
  }
  const loading = useCostDashboardStore((state) => state.loading)
  const error = useCostDashboardStore((state) => state.error)
  const saving = useCostDashboardStore((state) => state.saving)
  const saveError = useCostDashboardStore((state) => state.saveError)
  const setPeriod = useCostDashboardStore((state) => state.setPeriod)
  const loadDashboard = useCostDashboardStore((state) => state.loadDashboard)
  const saveCostSettings = useCostDashboardStore((state) => state.saveCostSettings)
  const clearSaveError = useCostDashboardStore((state) => state.clearSaveError)

  const [chartBy, setChartBy] = useState<'use' | 'model'>('use')
  const [showTable, setShowTable] = useState(false)
  const [editingBudget, setEditingBudget] = useState(false)
  const [budgetDraft, setBudgetDraft] = useState('')
  const [budgetLocalError, setBudgetLocalError] = useState<string | null>(null)

  useEffect(() => {
    void loadDashboard()
  }, [loadDashboard])

  const cardClass = assistant
    ? 'a-surface a-border rounded-2xl border p-4 sm:p-5'
    : 'rounded-2xl border border-zinc-200 bg-white p-4 shadow-xs sm:p-5'
  const mutedClass = assistant ? 'a-text-2' : 'text-zinc-500'
  const subtleClass = assistant ? 'a-text-3' : 'text-zinc-400'
  const borderClass = assistant ? 'border-[var(--a-border)]' : 'border-zinc-200/80'
  const segWrapClass = assistant
    ? 'a-surface-2 inline-flex rounded-[10px] p-[3px] gap-0.5'
    : 'inline-flex rounded-[10px] bg-zinc-100 p-[3px] gap-0.5'
  const segBtnClass = (active: boolean) => active
    ? (assistant
        ? 'a-surface a-text rounded-lg px-3 py-1 text-[13px] font-medium shadow-xs'
        : 'rounded-lg bg-white px-3 py-1 text-[13px] font-medium text-zinc-900 shadow-xs')
    : (assistant
        ? 'a-text-2 rounded-lg px-3 py-1 text-[13px] transition-colors hover:opacity-85'
        : 'rounded-lg px-3 py-1 text-[13px] text-zinc-500 transition-colors hover:text-zinc-900')
  const btnClass = assistant
    ? 'a-surface a-text a-hover rounded-[10px] border border-[var(--a-border-strong)] px-3 py-1 text-[13px] transition-colors disabled:opacity-45'
    : 'rounded-[10px] border border-zinc-300 bg-white px-3 py-1 text-[13px] text-zinc-800 transition-colors hover:bg-zinc-50 disabled:opacity-45'
  const priBtnClass = assistant
    ? 'a-primary rounded-[10px] px-3 py-1 text-[13px] font-medium transition-opacity hover:opacity-90 disabled:opacity-45'
    : 'rounded-[10px] bg-zinc-900 px-3 py-1 text-[13px] font-medium text-white transition-colors hover:bg-black disabled:opacity-45'
  const inputClass = assistant
    ? 'a-surface a-text rounded-[10px] border border-[var(--a-border-strong)] px-2.5 py-1 text-[13px] tabular-nums focus:outline-none'
    : 'rounded-[10px] border border-zinc-300 bg-white px-2.5 py-1 text-[13px] text-zinc-900 tabular-nums focus:border-zinc-500 focus:outline-none'
  const neutralBadgeClass = assistant
    ? 'a-surface-2 a-text-2 a-border inline-block rounded-full border px-1.5 py-0.5 text-[11px] leading-none'
    : 'inline-block rounded-full border border-zinc-200 bg-zinc-100 px-1.5 py-0.5 text-[11px] leading-none text-zinc-600'
  const warnBadgeClass = assistant
    ? 'a-warn inline-block rounded-full border px-1.5 py-0.5 text-[11px] leading-none'
    : 'inline-block rounded-full border border-amber-300/70 bg-amber-50 px-1.5 py-0.5 text-[11px] leading-none text-amber-800'

  const currentPeriodMeta = PERIOD_OPTIONS.find((item) => item.id === period) ?? PERIOD_OPTIONS[2]!

  const openBudgetEditor = (snap: CostDashboardSnapshot) => {
    setBudgetLocalError(null)
    clearSaveError()
    setBudgetDraft(snap.budget.budgetCny !== null ? String(snap.budget.budgetCny) : '100')
    setEditingBudget(true)
  }

  const submitBudget = async () => {
    setBudgetLocalError(null)
    const trimmed = budgetDraft.trim()
    if (trimmed.length === 0) {
      const ok = await saveCostSettings({ monthlyBudgetCny: null }, '取消月预算提醒')
      if (ok) {
        setEditingBudget(false)
        props.onRefreshMeter?.()
      }
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setBudgetLocalError('月预算请填写大于 0 的金额（元），留空则取消提醒。')
      return
    }
    const ok = await saveCostSettings({ monthlyBudgetCny: parsed }, `设置月预算为 ¥${parsed}`)
    if (ok) {
      setEditingBudget(false)
      props.onRefreshMeter?.()
    }
  }

  const handleOpenSession = (item: CostDashboardTopSession) => {
    props.onOpenSession({ sessionId: item.sessionId, origin: item.origin })
  }

  const renderHeader = () => (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[26px] font-semibold tracking-tight">费用</h1>
        <p className={`mt-0.5 text-sm ${mutedClass}`}>
          所有对话和后台任务调用模型花的钱（估算）。
        </p>
      </div>
      <div role="tablist" aria-label="统计时间段" data-testid="cost-period-tabs" className={segWrapClass}>
        {PERIOD_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={period === opt.id}
            data-testid={`cost-period-${opt.id}`}
            onClick={() => setPeriod(opt.id)}
            className={segBtnClass(period === opt.id)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
  )

  return (
    <div
      data-testid="cost-dashboard-page"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 pb-20 pt-3 sm:px-6 sm:pt-4"
    >
      <div className="mx-auto w-full max-w-[880px]">
        {subpage === 'prices' ? (
          <>
            {variant === 'workbench' ? (
              <div className="mb-3">
                <button
                  type="button"
                  data-testid="cost-back-overview"
                  onClick={() => setSubpage('overview')}
                  className={`inline-flex items-center gap-1 text-sm ${mutedClass} hover:opacity-80`}
                >
                  {shellIcon('chevron-left', 'h-4 w-4')}
                  <span>返回费用</span>
                </button>
              </div>
            ) : null}
            {loading && snapshot === null ? (
              <div data-testid="cost-loading" className="space-y-3">
                <div className={cardClass}>
                  <div className="h-4 w-32 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
                  <div className="mt-3 h-10 w-64 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
                </div>
                <div className={cardClass}>
                  <div className="h-48 w-full animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
                </div>
              </div>
            ) : error !== null && snapshot === null ? (
              <div data-testid="cost-error" className="space-y-2">
                <div
                  className={assistant
                    ? 'a-err-banner flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px]'
                    : 'flex items-center justify-between gap-3 rounded-xl border border-orange-300/70 bg-red-50 px-3.5 py-2.5 text-[13px] text-orange-950'}
                >
                  <span>{error.message}</span>
                  <button
                    type="button"
                    data-testid="cost-retry-button"
                    onClick={() => void loadDashboard()}
                    className="shrink-0 underline underline-offset-2"
                  >
                    重试
                  </button>
                </div>
                <TechnicalCodeDetails code={error.code} testId="cost-error-details" />
              </div>
            ) : snapshot !== null ? (
              <CostPricingSubpage
                snapshot={snapshot}
                variant={variant}
                saving={saving}
                saveError={saveError}
                onSave={saveCostSettings}
                onClearSaveError={clearSaveError}
                {...(props.onRefreshMeter === undefined ? {} : { onRefreshMeter: props.onRefreshMeter })}
              />
            ) : null}
          </>
        ) : (
          <>
            {renderHeader()}
            {snapshot?.globalCostMaxUsd != null &&
              (snapshot.unpricedModelCount > 0 || (snapshot.overview.inFlightUnpricedCount ?? 0) > 0) && (
              <div role="status" data-testid="cost-unpriced-limit-warning"
                className="a-warn flex flex-wrap items-center gap-2 rounded-xl border px-4 py-3 text-sm">
                <span>已开启全局费用上限。{snapshot.unpricedModelCostPolicy === 'block'
                  ? '当前严格拦截未定价模型，填写单价后才能调用。'
                  : '当前对未定价模型提醒放行，这些调用的费用不会计入上限估算。'}</span>
                {!readOnly && <button type="button" className="min-h-10 underline underline-offset-4"
                  onClick={() => setSubpage('prices')}>去「单价与汇率」</button>}
              </div>
            )}

            {/* 加载态：骨架屏 */}
            {loading && snapshot === null ? (
              <div data-testid="cost-loading" className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  {[0, 1, 2, 3].map((idx) => (
                    <div key={idx} className={cardClass}>
                      <div className="h-3.5 w-3/5 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
                      <div className="mt-3 h-7 w-4/5 animate-pulse rounded bg-zinc-200/70 dark:bg-zinc-800" />
                    </div>
                  ))}
                </div>
                <div className={cardClass}>
                  <div className="h-[220px] w-full animate-pulse rounded-lg bg-zinc-200/70 dark:bg-zinc-800" />
                </div>
              </div>
            ) : error !== null ? (
              /* 报错态：人话横幅 + 重试 + 默认折叠的技术细节 */
              <div data-testid="cost-error" className="space-y-2">
                <div
                  className={assistant
                    ? 'a-err-banner flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-[13px]'
                    : 'flex items-center justify-between gap-3 rounded-xl border border-orange-300/70 bg-red-50 px-3.5 py-2.5 text-[13px] text-orange-950'}
                >
                  <span>{error.message}</span>
                  <button
                    type="button"
                    data-testid="cost-retry-button"
                    onClick={() => void loadDashboard()}
                    className="shrink-0 underline underline-offset-2"
                  >
                    重试
                  </button>
                </div>
                <TechnicalCodeDetails code={error.code} testId="cost-error-details" />
              </div>
            ) : snapshot !== null && !snapshot.hasAnyRecords ? (
              /* 空态：还没有花费记录 + 去聊天 */
              <div data-testid="cost-empty" className={`${cardClass} py-16 text-center`}>
                <div className={`mx-auto inline-flex h-10 w-10 items-center justify-center ${subtleClass}`}>
                  {shellIcon('cost', 'h-8 w-8')}
                </div>
                <p className="mt-3 text-[15px] font-medium">还没有花费记录</p>
                <p className={`mt-1 text-sm ${mutedClass}`}>
                  开始聊天后，这里会按天统计花了多少钱、花在哪。
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    data-testid="cost-empty-go-chat"
                    onClick={props.onBackToChat}
                    className={btnClass}
                  >
                    去聊天
                  </button>
                  {!readOnly ? (
                    <button
                      type="button"
                      data-testid="cost-empty-open-prices"
                      onClick={() => setSubpage('prices')}
                      className={btnClass}
                    >
                      单价与汇率
                    </button>
                  ) : null}
                </div>
              </div>
            ) : snapshot !== null ? (
              <div className="space-y-3.5">
                {/* 1. 四张总览卡（桌面 4 列，390px 手机 2 列） */}
                {(snapshot.overview.unpricedCalls ?? 0) > 0 && <p className="text-xs">
                  已计价 {snapshot.overview.pricedCoveragePercent}% · 未定价 {snapshot.overview.unpricedCalls} 次（{snapshot.overview.unpricedTokens} 词元）
                </p>}
                {!!snapshot.overview.inFlightTokens && <p className="text-xs">
                  进行中预留 {snapshot.overview.inFlightTokens} 词元 · 预计 ${((snapshot.overview.inFlightMicroUsd ?? 0) / 1e6).toFixed(4)}
                  {!!snapshot.overview.inFlightUnpricedCount && `，另有 ${snapshot.overview.inFlightUnpricedCount} 次未定价`}
                </p>}
                <div data-testid="cost-overview-tiles" className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <div data-testid="cost-tile-total" className={cardClass}>
                    <div className={`text-[12.5px] ${mutedClass}`}>{currentPeriodMeta.title}</div>
                    <div className="my-1 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
                      {formatYuan2(snapshot.overview.totalCostCny)}
                    </div>
                    <div className={`text-xs ${subtleClass}`}>
                      {snapshot.overview.deltaPercent === null
                        ? `${snapshot.overview.compareLabel}暂无记录`
                        : snapshot.overview.deltaPercent === 0
                          ? `与${snapshot.overview.compareLabel.replace(/^比/u, '')}持平`
                          : snapshot.overview.deltaPercent > 0
                            ? `${snapshot.overview.compareLabel}多 ${snapshot.overview.deltaPercent}%`
                            : `${snapshot.overview.compareLabel}少 ${Math.abs(snapshot.overview.deltaPercent)}%`}
                    </div>
                  </div>

                  <div data-testid="cost-tile-avg" className={cardClass}>
                    <div className={`text-[12.5px] ${mutedClass}`}>日均</div>
                    <div className="my-1 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
                      {formatYuan2(snapshot.overview.dailyAverageCny)}
                    </div>
                    <div className={`text-xs tabular-nums ${subtleClass}`}>
                      最多一天 {formatYuan2(snapshot.overview.maxDayCostCny)}
                    </div>
                  </div>

                  <div data-testid="cost-tile-calls" className={cardClass}>
                    <div className={`text-[12.5px] ${mutedClass}`}>调用模型</div>
                    <div className="my-1 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">
                      {formatTokenInt(snapshot.overview.totalCalls)} 次
                    </div>
                    <div className={`text-xs tabular-nums ${subtleClass}`}>
                      其中后台 {formatTokenInt(snapshot.overview.backgroundCalls)} 次
                    </div>
                  </div>

                  <div data-testid="cost-tile-cache" className={cardClass}>
                    <div className={`text-[12.5px] ${mutedClass}`}>缓存命中省下</div>
                    <div
                      className="my-1 text-xl font-semibold tracking-tight tabular-nums sm:text-2xl"
                      style={{ color: 'var(--cost-ok-text)' }}
                    >
                      {formatYuan2(snapshot.overview.cacheSavedCny)}
                    </div>
                    <div className={`text-xs tabular-nums ${subtleClass}`}>
                      {snapshot.overview.cacheHitPercent === null
                        ? '本时段暂无缓存命中'
                        : `读入内容 ${snapshot.overview.cacheHitPercent}% 命中缓存`}
                    </div>
                  </div>
                </div>

                {/* 2. 月预算卡 */}
                <section data-testid="cost-budget-card" className={cardClass}>
                  <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[15px] font-semibold">月预算</h3>
                    {editingBudget ? (
                      <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                        <input
                          type="text"
                          inputMode="decimal"
                          aria-label="月预算金额（元）"
                          data-testid="cost-budget-input"
                          value={budgetDraft}
                          onChange={(event) => setBudgetDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') void submitBudget()
                            if (event.key === 'Escape') setEditingBudget(false)
                          }}
                          placeholder="留空取消"
                          className={`${inputClass} w-[104px]`}
                        />
                        <span>元</span>
                        <button
                          type="button"
                          data-testid="cost-budget-save"
                          disabled={saving}
                          onClick={() => void submitBudget()}
                          className={priBtnClass}
                        >
                          保存
                        </button>
                        <button
                          type="button"
                          data-testid="cost-budget-cancel"
                          disabled={saving}
                          onClick={() => setEditingBudget(false)}
                          className={btnClass}
                        >
                          取消
                        </button>
                      </div>
                    ) : !readOnly ? (
                      <button
                        type="button"
                        data-testid="cost-budget-edit"
                        onClick={() => openBudgetEditor(snapshot)}
                        className={btnClass}
                      >
                        {snapshot.budget.budgetCny === null ? '设置' : '修改'}
                      </button>
                    ) : null}
                  </div>

                  {budgetLocalError !== null ? (
                    <p data-testid="cost-budget-local-error" className="mb-2 text-xs text-red-700 dark:text-red-300">
                      {budgetLocalError}
                    </p>
                  ) : null}
                  {saveError !== null ? (
                    <div className="mb-2 space-y-1 text-xs text-red-700 dark:text-red-300">
                      <p>{saveError.message}</p>
                      <TechnicalCodeDetails code={saveError.code} />
                    </div>
                  ) : null}

                  {snapshot.budget.budgetCny === null ? (
                    <div className={`text-[13px] ${mutedClass}`}>
                      本月已花 <b className="font-semibold tabular-nums">{formatYuan2(snapshot.budget.spentCny)}</b>，暂未设置月预算提醒。
                    </div>
                  ) : (
                    <>
                      <div className="flex items-baseline justify-between gap-2 text-[13px]">
                        <span>
                          已花 <b data-testid="cost-budget-spent" className="font-semibold tabular-nums">{formatYuan2(snapshot.budget.spentCny)}</b>
                          {' / '}
                          <span data-testid="cost-budget-limit" className="tabular-nums">
                            {Number.isInteger(snapshot.budget.budgetCny)
                              ? `¥${snapshot.budget.budgetCny}`
                              : formatYuan2(snapshot.budget.budgetCny)}
                          </span>
                        </span>
                        <span data-testid="cost-budget-percent" className={`tabular-nums ${mutedClass}`}>
                          {snapshot.budget.percent ?? 0}%
                        </span>
                      </div>
                      <div
                        className="relative my-2.5 h-2 overflow-hidden rounded-full"
                        style={{ background: 'var(--cost-track)' }}
                      >
                        <i
                          className="block h-full rounded-full transition-all"
                          style={{
                            width: `${Math.min(100, snapshot.budget.percent ?? 0)}%`,
                            background: (snapshot.budget.percent ?? 0) >= 100
                              ? 'var(--cost-ring-hi)'
                              : (snapshot.budget.percent ?? 0) >= 80
                                ? 'var(--cost-ring-mid)'
                                : 'var(--cost-ring-ok)',
                          }}
                        />
                        <span
                          aria-hidden="true"
                          style={{ left: '80%', borderLeft: '2px solid var(--a-surface, #ffffff)' }}
                          className="absolute inset-y-0"
                        />
                      </div>
                    </>
                  )}
                  <p className={`mt-1.5 text-xs ${subtleClass}`}>
                    花到 80% 和 100% 时各提醒一次，只提醒、不拦截。想到线就停，用设置里的「费用上限」。
                  </p>
                </section>

                {/* 3. 「每天花了多少」堆叠柱状图 / 表格 */}
                {(() => {
                  const series: ChartSeriesItem[] = chartBy === 'use'
                    ? snapshot.byPurpose.map((u) => ({ key: u.key, label: u.label, color: u.colorToken }))
                    : snapshot.byModel
                        .filter((m) => m.costCny !== null && m.costCny > 0)
                        .map((m) => ({ key: `${m.providerId}/${m.modelId}`, label: modelLabel(m), color: m.colorToken }))

                  return (
                    <section data-testid="cost-daily-card" className={cardClass}>
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-[15px] font-semibold">每天花了多少</h3>
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            data-testid="cost-toggle-table"
                            onClick={() => setShowTable((prev) => !prev)}
                            className={`text-xs underline underline-offset-2 ${mutedClass} hover:opacity-80`}
                          >
                            {showTable ? '看图表' : '看表格'}
                          </button>
                          <div className={segWrapClass}>
                            <button
                              type="button"
                              data-testid="cost-chart-by-use"
                              onClick={() => setChartBy('use')}
                              className={segBtnClass(chartBy === 'use')}
                            >
                              按用途
                            </button>
                            <button
                              type="button"
                              data-testid="cost-chart-by-model"
                              onClick={() => setChartBy('model')}
                              className={segBtnClass(chartBy === 'model')}
                            >
                              按模型
                            </button>
                          </div>
                        </div>
                      </div>

                      {showTable ? (
                        <div data-testid="cost-daily-table" className="max-h-[320px] overflow-auto">
                          <table className="w-full border-collapse text-[13px]">
                            <thead>
                              <tr className={`border-b text-left text-xs ${borderClass} ${subtleClass}`}>
                                <th className="whitespace-nowrap px-2 py-1.5 font-medium">日期</th>
                                {series.map((s) => (
                                  <th key={s.key} className="whitespace-nowrap px-2 py-1.5 font-medium">{s.label}</th>
                                ))}
                                <th className="whitespace-nowrap px-2 py-1.5 font-medium">合计</th>
                              </tr>
                            </thead>
                            <tbody>
                              {snapshot.daily.map((d) => {
                                const values = chartBy === 'use' ? d.byPurpose : d.byModel
                                return (
                                  <tr key={d.day} className={`border-b last:border-b-0 ${borderClass}`}>
                                    <td className="whitespace-nowrap px-2 py-2 tabular-nums">{d.label}</td>
                                    {series.map((s) => (
                                      <td key={s.key} className="whitespace-nowrap px-2 py-2 tabular-nums">
                                        {formatYuan2(values[s.key] ?? 0)}
                                      </td>
                                    ))}
                                    <td className="whitespace-nowrap px-2 py-2 font-semibold tabular-nums">
                                      {formatYuan2(d.totalCostCny)}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <>
                          <DailyStackedChart
                            daily={snapshot.daily}
                            series={series}
                            chartBy={chartBy}
                            assistant={assistant}
                          />
                          {series.length > 0 ? (
                            <div data-testid="cost-chart-legend" className={`mt-2 flex flex-wrap gap-x-3.5 gap-y-1.5 text-xs ${mutedClass}`}>
                              {series.map((s) => (
                                <span key={s.key} className="inline-flex items-center gap-1.5">
                                  <span className="inline-block h-[9px] w-[9px] rounded-[3px]" style={{ backgroundColor: s.color }} />
                                  <span className="[overflow-wrap:anywhere]">{s.label}</span>
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </>
                      )}
                    </section>
                  )
                })()}

                {/* 4. 钱花在哪（按用途）+ 最费钱的对话（前 5） */}
                <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                  <section data-testid="cost-by-purpose-card" className={cardClass}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-[15px] font-semibold">钱花在哪</h3>
                      <span className={`text-xs ${subtleClass}`}>按用途</span>
                    </div>
                    {snapshot.byPurpose.length === 0 ? (
                      <p className={`py-6 text-center text-xs ${subtleClass}`}>本时段暂无记录</p>
                    ) : (
                      <div>
                        {snapshot.byPurpose.map((item) => (
                          <div
                            key={item.key}
                            data-testid={`cost-purpose-row-${item.key}`}
                            className={`grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 border-b py-2.5 text-[13px] last:border-b-0 ${borderClass}`}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span
                                className="inline-block h-[9px] w-[9px] shrink-0 rounded-[3px]"
                                style={{ backgroundColor: item.colorToken }}
                              />
                              <span className="truncate">{item.label}</span>
                              {item.isBackground ? (
                                <span data-testid="cost-purpose-bg-badge" className={neutralBadgeClass}>后台</span>
                              ) : null}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {formatYuan2(item.costCny)}{' '}
                              <span className={subtleClass}>{item.sharePercent}%</span>
                            </span>
                            <div
                              className="col-span-full h-[5px] overflow-hidden rounded-full"
                              style={{ background: 'var(--cost-track)' }}
                            >
                              <i
                                className="block h-full rounded-full"
                                style={{ width: `${Math.min(100, item.sharePercent)}%`, backgroundColor: item.colorToken }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <section data-testid="cost-top-sessions-card" className={cardClass}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <h3 className="text-[15px] font-semibold">最费钱的对话</h3>
                      <span className={`text-xs ${subtleClass}`}>{currentPeriodMeta.label}</span>
                    </div>
                    {snapshot.topSessions.length === 0 ? (
                      <p className={`py-6 text-center text-xs ${subtleClass}`}>本时段暂无可计价对话</p>
                    ) : (
                      <div>
                        {snapshot.topSessions.map((item) => (
                          <div
                            key={item.sessionId}
                            data-testid={`cost-top-session-${item.sessionId}`}
                            className={`flex items-center gap-2.5 border-b py-2.5 text-[13px] last:border-b-0 ${borderClass}`}
                          >
                            <span className="flex min-w-0 flex-1 items-center gap-1.5">
                              <span className="truncate" title={item.title}>{item.title}</span>
                              <span className={`${neutralBadgeClass} shrink-0`}>
                                {item.origin === 'assistant' ? '晓灵' : '工作台'}
                              </span>
                            </span>
                            <span className="shrink-0 tabular-nums">{formatYuan2(item.costCny)}</span>
                            <button
                              type="button"
                              data-testid={`cost-open-session-${item.sessionId}`}
                              onClick={() => handleOpenSession(item)}
                              className={`shrink-0 text-[12.5px] underline underline-offset-2 ${mutedClass} hover:opacity-80`}
                            >
                              打开
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>

                {/* 5. 按模型 */}
                <section data-testid="cost-by-model-card" className={cardClass}>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-[15px] font-semibold">按模型</h3>
                    {readOnly ? null : (
                      <button
                        type="button"
                        data-testid="cost-open-prices"
                        onClick={() => setSubpage('prices')}
                        className="text-[13px] underline underline-offset-[3px] hover:opacity-80"
                      >
                        单价与汇率 →
                      </button>
                    )}
                  </div>

                  {snapshot.byModel.length === 0 ? (
                    <p className={`py-6 text-center text-xs ${subtleClass}`}>本时段暂无模型调用记录</p>
                  ) : (
                    <div>
                      {snapshot.byModel.map((row) => {
                        const rowKey = `${row.providerId}/${row.modelId}`
                        const isImage = row.pricingSource === 'per_image'
                        return (
                          <div
                            key={rowKey}
                            data-testid={`cost-model-row-${rowKey}`}
                            data-pricing-source={row.pricingSource}
                            className={`flex items-start justify-between gap-3 border-b py-2.5 text-[13px] last:border-b-0 ${borderClass}`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className="inline-block h-[9px] w-[9px] shrink-0 rounded-[3px]"
                                  style={{ backgroundColor: row.colorToken }}
                                />
                                <span className="font-medium [overflow-wrap:anywhere]">{modelLabel(row)}</span>
                                <span className={row.pricingSource === 'unpriced' ? warnBadgeClass : neutralBadgeClass}>
                                  {row.pricingBasis === 'builtin_reference' ? <span title={row.priceNote ?? ''}>参考价</span> : pricingSourceLabel(row.pricingSource)}
                                </span>
                              </div>
                              <div className={`mt-0.5 text-[11px] [overflow-wrap:anywhere] ${subtleClass}`}>{rowKey}</div>
                              <div className={`mt-0.5 text-xs tabular-nums ${subtleClass}`}>
                                {isImage
                                  ? `共生成 ${formatTokenInt(row.calls)} 次`
                                  : `读入 ${formatCompactTokenCount(row.totalInputTokens)} · 写出 ${formatCompactTokenCount(row.outputTokens)}${row.cacheHitPercent !== null ? ` · 缓存命中 ${row.cacheHitPercent}%` : ''}`}
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              {row.pricingSource === 'unpriced' ? (
                                <span className={subtleClass}>算不出</span>
                              ) : row.pricingSource === 'plan' ? (
                                <span className={subtleClass}>包月不计费</span>
                              ) : (
                                formatYuan2(row.costCny ?? 0)
                              )}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {snapshot.unpricedModelCount > 0 ? (
                    <div data-testid="cost-unpriced-notice" className={`mt-2.5 text-[11.5px] ${subtleClass}`}>
                      有 {snapshot.unpricedModelCount} 个模型没填单价，它的用量没算进金额。
                      {readOnly ? null : (
                        <button
                          type="button"
                          data-testid="cost-unpriced-fill-link"
                          onClick={() => setSubpage('prices')}
                          className="ml-1 underline underline-offset-2 hover:opacity-80"
                        >
                          去填 →
                        </button>
                      )}
                    </div>
                  ) : null}

                  <p className={`mt-2 text-[11.5px] ${subtleClass}`}>
                    金额为估算，官方美元单价按 1 美元 ≈ {snapshot.usdToCnyRate.toFixed(2)} 元换算，所有时间段均按北京时间划分。
                  </p>
                </section>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
