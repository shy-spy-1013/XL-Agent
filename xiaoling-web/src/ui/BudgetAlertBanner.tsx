import { formatYuan2, type MonthlyBudgetStatus } from '@personal/cost-metering/contract'
import { resolveVisibleBudgetAlert } from '../store/budget-alert.ts'
import { useCostDashboardStore } from '../store/cost-dashboard-store.ts'


export interface BudgetAlertBannerProps {
  /** 来自当前会话快照或费用页的最新月预算状态。 */
  budget?: MonthlyBudgetStatus | null
  variant: 'assistant' | 'workbench'
  onOpenCost: () => void
  onOpenSettings?: () => void
  className?: string
}

export function BudgetAlertBanner(props: BudgetAlertBannerProps) {
  const storeBudget = useCostDashboardStore((state) => state.latestBudget)
  const dismissedAlerts = useCostDashboardStore((state) => state.dismissedAlerts)
  const dismissAlert = useCostDashboardStore((state) => state.dismissAlert)

  const effectiveBudget = props.budget !== undefined ? props.budget : storeBudget
  const visible = resolveVisibleBudgetAlert(effectiveBudget, dismissedAlerts)
  if (visible === null) return null

  const isOver = visible.tier === '100'
  const assistant = props.variant === 'assistant'

  const containerClass = isOver
    ? (assistant
        ? 'a-err-banner rounded-xl border px-3.5 py-2.5 text-[13px]'
        : 'rounded-xl border border-orange-300/70 bg-red-50 px-3.5 py-2.5 text-[13px] text-orange-950')
    : (assistant
        ? 'a-warn rounded-xl border px-3.5 py-2.5 text-[13px]'
        : 'rounded-xl border border-amber-300/70 bg-amber-50 px-3.5 py-2.5 text-[13px] text-amber-950')

  const budgetDisplay = Number.isInteger(visible.budgetCny)
    ? `¥${visible.budgetCny}`
    : formatYuan2(visible.budgetCny)

  return (
    <div
      role="status"
      data-testid="budget-alert-banner"
      data-tier={visible.tier}
      data-year-month={visible.yearMonth}
      className={`flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 ${containerClass} ${props.className ?? ''}`}
    >
      <span className="min-w-0 flex-1 leading-relaxed">
        {isOver ? (
          props.onOpenSettings !== undefined ? (
            <>
              本月已花 <b className="tabular-nums font-semibold">{formatYuan2(visible.spentCny)}</b>，超过了月预算 {budgetDisplay}。只是提醒，不影响继续使用；想到线就停，可在
              <button
                type="button"
                data-testid="budget-alert-open-settings"
                onClick={props.onOpenSettings}
                className="mx-0.5 cursor-pointer underline underline-offset-2"
              >
                设置
              </button>
              里开「费用上限」。
            </>
          ) : (
            <>
              本月已花 <b className="tabular-nums font-semibold">{formatYuan2(visible.spentCny)}</b>，超过了月预算 {budgetDisplay}。只是提醒，不影响继续使用；可去费用页调整月预算。
            </>
          )
        ) : (
          <>
            本月已花 <b className="tabular-nums font-semibold">{formatYuan2(visible.spentCny)}</b>，到了月预算 {budgetDisplay} 的 80%。只是提醒，不影响继续使用。
          </>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-3">
        <button
          type="button"
          data-testid="budget-alert-open-cost"
          onClick={props.onOpenCost}
          className="cursor-pointer underline underline-offset-2 hover:opacity-80"
        >
          看明细
        </button>
        <button
          type="button"
          data-testid="budget-alert-dismiss"
          onClick={() => dismissAlert(visible.yearMonth, visible.tier)}
          className="cursor-pointer underline underline-offset-2 hover:opacity-80"
        >
          知道了
        </button>
      </span>
    </div>
  )
}
