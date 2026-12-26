import type {
  CostDashboardPeriod,
  CostDashboardResponse,
  CostDashboardSnapshot,
  CostSettingsPatch,
  CostSettingsSaveResponse,
  MonthlyBudgetStatus,
} from '@personal/cost-metering/contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'
import {
  dismissBudgetAlert,
  readDismissedBudgetAlerts,
  type DismissedBudgetAlertMap,
} from './budget-alert.ts'


export interface CostDashboardError {
  readonly message: string
  readonly code: string
}

export interface CostDashboardStore {
  period: CostDashboardPeriod
  snapshot: CostDashboardSnapshot | null
  loading: boolean
  error: CostDashboardError | null
  saving: boolean
  saveError: CostDashboardError | null
  /** 最新一次读取到的本月预算状态（供对话页顶部 80% / 100% 横幅消费）。 */
  latestBudget: MonthlyBudgetStatus | null
  dismissedAlerts: DismissedBudgetAlertMap
  setPeriod(period: CostDashboardPeriod): void
  loadDashboard(periodOverride?: CostDashboardPeriod): Promise<void>
  saveCostSettings(patch: CostSettingsPatch, note?: string): Promise<boolean>
  syncBudgetFromMeter(budget: MonthlyBudgetStatus | null | undefined): void
  dismissAlert(yearMonth: string, tier: '80' | '100'): void
  clearSaveError(): void
}

let dashboardRequestSeq = 0

export const useCostDashboardStore = create<CostDashboardStore>((set, get) => ({
  period: 'month',
  snapshot: null,
  loading: false,
  error: null,
  saving: false,
  saveError: null,
  latestBudget: null,
  dismissedAlerts: readDismissedBudgetAlerts(),

  setPeriod: (period) => {
    set({ period })
    void get().loadDashboard(period)
  },

  loadDashboard: async (periodOverride) => {
    const targetPeriod = periodOverride ?? get().period
    const seq = ++dashboardRequestSeq
    set({ period: targetPeriod, loading: true, error: null })
    try {
      const outcome = await rpc<CostDashboardResponse>('bus/costDashboard', { period: targetPeriod })
      if (seq !== dashboardRequestSeq) return
      if (!outcome.ok) {
        set({
          loading: false,
          error: {
            message: '费用统计暂时没读出来，你的聊天不受影响。',
            code: outcome.error?.code
              ? `${outcome.error.code} · ${outcome.error.message ?? ''}`.trim()
              : outcome.error?.message ?? 'COST_DASHBOARD_FAILED',
          },
        })
        return
      }
      if (!outcome.value.available || outcome.value.snapshot === null) {
        set({
          loading: false,
          error: {
            message: '费用统计暂时没读出来，你的聊天不受影响。',
            code: outcome.value.reason ?? 'COST_DASHBOARD_UNAVAILABLE',
          },
        })
        return
      }
      set({
        loading: false,
        snapshot: outcome.value.snapshot,
        latestBudget: outcome.value.snapshot.budget,
        error: null,
      })
    } catch (error) {
      if (seq !== dashboardRequestSeq) return
      set({
        loading: false,
        error: {
          message: '费用统计暂时没读出来，你的聊天不受影响。',
          code: error instanceof Error ? error.message : String(error),
        },
      })
    }
  },

  saveCostSettings: async (patch, note) => {
    set({ saving: true, saveError: null })
    const expectedVersion = get().snapshot?.guardrailConfigVersion
    try {
      const outcome = await rpc<CostSettingsSaveResponse>('bus/costSettingsSave', {
        patch,
        ...(note === undefined ? {} : { note }),
        ...(expectedVersion === undefined ? {} : { expectedVersion }),
      })
      if (!outcome.ok) {
        set({
          saving: false,
          saveError: {
            message: outcome.error?.code === 'bus/guardrail-stale'
              ? '配置刚在其他地方更新过，请刷新后再保存。'
              : '保存没成功，请检查输入后再试。',
            code: outcome.error?.code
              ? `${outcome.error.code} · ${outcome.error.message ?? ''}`.trim()
              : outcome.error?.message ?? 'COST_SETTINGS_SAVE_FAILED',
          },
        })
        return false
      }
      set({ saving: false, saveError: null })
      // 改单价 / 汇率 / 月预算后立即重拉费用页快照，让历史花费立刻按新单价与汇率重算
      await get().loadDashboard(get().period)
      return true
    } catch (error) {
      set({
        saving: false,
        saveError: {
          message: '保存没成功，请稍后再试。',
          code: error instanceof Error ? error.message : String(error),
        },
      })
      return false
    }
  },

  syncBudgetFromMeter: (budget) => {
    if (budget === undefined) return
    set({ latestBudget: budget })
  },

  dismissAlert: (yearMonth, tier) => {
    const next = dismissBudgetAlert(yearMonth, tier)
    set({ dismissedAlerts: next })
  },

  clearSaveError: () => set({ saveError: null }),
}))
