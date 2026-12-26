import { create } from 'zustand'
import {
  type LedgerBatchInput, type LedgerConfigInput, type LedgerCategory, type LedgerRule, type LedgerBudgets,
  beijingCurrentYm, type DailyLedgerListResponse, type DailyTodoListResponse, type LedgerEntryView,
  type LedgerAnalyticsView, type LedgerImportInput, type LedgerImportPreview, type LedgerImportResult,
  type LedgerExportInput, type LedgerExportResult, type LedgerInput, type LedgerSummaryView, type TodoInput, type TodoItemView, type TodoPatch,
} from '@personal/assistant-daily/contract'
import { rpc } from '../protocol/rpc.ts'

interface DailyError { message: string; detail: string }
interface DailyState {
  todos: TodoItemView[]
  month: string
  entries: LedgerEntryView[]
  categories: LedgerCategory[]
  rules: LedgerRule[]
  budgets: LedgerBudgets | null
  configureLedger(input: LedgerConfigInput): Promise<boolean>
  batchUpdateLedger(input: LedgerBatchInput): Promise<boolean>
  summary: LedgerSummaryView | null
  analytics: LedgerAnalyticsView | null
  exportLedger(input: LedgerExportInput): Promise<LedgerExportResult>
  previewLedgerImport(input: LedgerImportInput): Promise<LedgerImportPreview>
  commitLedgerImport(input: LedgerImportInput): Promise<LedgerImportResult>
  loading: boolean
  busy: boolean
  error: DailyError | null
  clearError(): void
  load(month?: string): Promise<void>
  loadBadge(): Promise<void>
  createTodo(input: TodoInput): Promise<boolean>
  updateTodo(id: string, patch: TodoPatch): Promise<boolean>
  deleteTodo(id: string): Promise<boolean>
  createLedger(input: LedgerInput): Promise<boolean>
  updateLedger(id: string, patch: Partial<LedgerInput>): Promise<boolean>
  deleteLedger(id: string): Promise<boolean>
}

async function request<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  const result = await rpc<T>('bus/assistantDaily' + method, args)
  if (result.ok) return result.value
  const { code, message, details } = result.error ?? {}
  const error = new Error([code ?? result.status, (details as { reason?: string })?.reason ?? message].join(' · '))
  if (code === 'bus/assistant-daily-failed' && message) Object.assign(error, { friendly: message })
  throw error
}

export function failure(error: unknown, fallback: string): DailyError {
  return {
    message: (error as { friendly?: string })?.friendly || fallback,
    detail: error instanceof Error ? error.message : String(error),
  }
}

export const useAssistantDailyStore = create<DailyState>((set, get) => {
  let revision = 0
  async function load(month = get().month) {
    const seq = ++revision
    set({ loading: true, error: null, month, ...(month === get().month ? {} : { entries: [], budgets: null, categories: [], rules: [], summary: null, analytics: null }) })
    try {
      const [todo, ledger] = await Promise.all([
        request<DailyTodoListResponse>('TodoList'),
        request<DailyLedgerListResponse>('LedgerList', { input: { month } }),
      ])
      if (seq === revision) set({ ...todo, ...ledger, loading: false })
    } catch (error) {
      if (seq === revision) set({ loading: false, error: failure(error, '暂时没能读出待办与账本。') })
    }
  }

  async function write(method: string, args: Record<string, unknown>, month?: string) {
    if (get().busy || get().loading) return false
    ++revision
    set({ busy: true, error: null })
    try {
      await request(method, args)
      // 写入已成功，即使刷新失败也只允许重新读取，避免重复记账。
      await load(month)
      return true
    } catch (error) {
      set({ error: failure(error, '操作未能确认，请核对后重试。') })
      return false
    } finally {
      set({ busy: false })
    }
  }

  return {
    todos: [], month: beijingCurrentYm(), entries: [], budgets: null, categories: [], rules: [], summary: null, analytics: null, loading: false, busy: false, error: null,
    clearError: () => set({ error: null }),
    load,
    async loadBadge() {
      if (get().loading || get().busy) return
      const seq = ++revision
      try {
        const { todos } = await request<DailyTodoListResponse>('TodoList')
        if (seq === revision) set({ todos })
      } catch { /* 角标不打断对话，进入页面时重新读取并展示错误。 */ }
    },
    exportLedger: input => request<LedgerExportResult>('LedgerExport', { input }),
    previewLedgerImport: input => request<LedgerImportPreview>('LedgerImportPreview', { input }),
    async commitLedgerImport(input) {
      const result = await request<LedgerImportResult>('LedgerImportCommit', { input })
      await load()
      return result
    },
    createTodo: input => write('TodoCreate', { input }),
    updateTodo: (id, patch) => write('TodoUpdate', { id, patch }),
    deleteTodo: id => write('TodoDelete', { id }),
    configureLedger: input => write('LedgerConfig', { input }),
    batchUpdateLedger: input => write('LedgerBatchUpdate', { input }),
    createLedger: input => write('LedgerCreate', { input }, input.entryDate?.slice(0, 7)),
    updateLedger: (id, patch) => write('LedgerUpdate', { id, patch }, patch.entryDate?.slice(0, 7)),
    deleteLedger: id => write('LedgerDelete', { id }),
  }
})
