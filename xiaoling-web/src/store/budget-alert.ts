import type { MonthlyBudgetStatus } from '@personal/cost-metering/contract'


export const BUDGET_ALERT_DISMISSED_STORAGE_KEY = 'personal.cost.budgetAlertDismissed'

export type DismissedBudgetAlertMap = Readonly<Record<string, true>>

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return null
    return window.localStorage
  } catch {
    return null
  }
}

export function budgetAlertDismissKey(yearMonth: string, tier: '80' | '100'): string {
  return `${yearMonth}:${tier}`
}

export function readDismissedBudgetAlerts(storage: StorageLike | null = defaultStorage()): DismissedBudgetAlertMap {
  if (storage === null) return {}
  try {
    const raw = storage.getItem(BUDGET_ALERT_DISMISSED_STORAGE_KEY)
    if (raw === null || raw.trim().length === 0) return {}
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, true> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v === true && /^\d{4}-\d{2}:(80|100)$/u.test(k)) {
        out[k] = true
      }
    }
    return out
  } catch {
    return {}
  }
}

export function dismissBudgetAlert(
  yearMonth: string,
  tier: '80' | '100',
  storage: StorageLike | null = defaultStorage(),
): DismissedBudgetAlertMap {
  const prev = readDismissedBudgetAlerts(storage)
  const key = budgetAlertDismissKey(yearMonth, tier)
  const next: Record<string, true> = { ...prev, [key]: true }
  if (storage !== null) {
    try {
      storage.setItem(BUDGET_ALERT_DISMISSED_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // 隐私模式或配额受限时保持内存态生效
    }
  }
  return next
}

export interface VisibleBudgetAlert {
  readonly yearMonth: string
  readonly tier: '80' | '100'
  readonly spentCny: number
  readonly budgetCny: number
  readonly percent: number
}

/**
 * 判定当前是否应当展示月预算提醒横幅：
 * - 未设预算或未到 80% → null；
 * - 已点过「知道了」（`dismissed[\`${yearMonth}:${tier}\`] === true`）→ null；
 * - 否则返回应展示的档位与金额。
 */
export function resolveVisibleBudgetAlert(
  budget: MonthlyBudgetStatus | null | undefined,
  dismissed: DismissedBudgetAlertMap,
): VisibleBudgetAlert | null {
  if (budget === null || budget === undefined) return null
  if (budget.budgetCny === null || budget.budgetCny <= 0) return null
  if (budget.alertTier !== '80' && budget.alertTier !== '100') return null
  const key = budgetAlertDismissKey(budget.yearMonth, budget.alertTier)
  if (dismissed[key] === true) return null
  return {
    yearMonth: budget.yearMonth,
    tier: budget.alertTier,
    spentCny: budget.spentCny,
    budgetCny: budget.budgetCny,
    percent: budget.percent ?? Math.round((budget.spentCny / budget.budgetCny) * 100),
  }
}
