export function beijingTodayYmd(nowMs = Date.now()): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10)
}

export function beijingCurrentYm(nowMs = Date.now()): string {
  return beijingTodayYmd(nowMs).slice(0, 7)
}

export function isValidYm(s: unknown): s is string {
  return typeof s === 'string' && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(s)
}

export function isValidYmd(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s) || !isValidYm(s.slice(0, 7))) return false
  const date = new Date(s + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === s
}

export class DailyInputError extends Error {
  override name = 'DailyInputError'
}

export function isDailyInputError(error: unknown): error is DailyInputError {
  // 宿主从源码装配，工作区消费者也可能通过包入口加载另一份构造器。
  return error instanceof Error && error.name === 'DailyInputError'
}
export const MAX_CENTS = 999_999_999

export function parseAmountToCents(raw: unknown): number {
  const s = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : ''
  if (/^\d+(\.\d{1,2})?$/.test(s)) {
    const [yuan, fraction = ''] = s.split('.')
    const cents = Number(yuan + fraction.padEnd(2, '0'))
    if (cents > 0 && cents <= MAX_CENTS) return cents
  }
  throw new DailyInputError('请输入大于 0 且不超过 9999999.99 元的金额，最多两位小数。')
}

export function formatYuanFromCents(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new DailyInputError('金额超出可显示范围。')
  const digits = String(Math.abs(cents)).padStart(3, '0')
  return (cents < 0 ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2)
}

export type TodoStatus = 'open' | 'done'
export type TodoPriority = 'normal' | 'high'
export interface TodoItemView {
  version?: number
  id: string
  title: string
  notes: string
  status: TodoStatus
  priority: TodoPriority
  dueDate: string | null
  completedAt: number | null
  createdAt: number
  updatedAt: number
}

export type LedgerKind = 'expense' | 'income'
export const EXPENSE_CATEGORIES = ['餐饮', '交通', '购物', '居家', '医疗', '娱乐', '人情', '学习', '其他'] as const
export const INCOME_CATEGORIES = ['工资', '奖金', '报销', '理财', '人情', '其他'] as const

export interface LedgerEntryView {
  version?: number
  id: string
  kind: LedgerKind
  amountCents: number
  category: string
  entryDate: string
  note: string
  createdAt: number
  updatedAt: number
}

export interface LedgerCategoryTotal {
  kind: LedgerKind
  category: string
  amountCents: number
  count: number
  /** 占该方向收支的比重，范围 0 到 1。 */
  ratio: number
}

export interface LedgerSummaryView {
  month: string | null
  totalExpenseCents: number
  totalIncomeCents: number
  balanceCents: number
  expenseCount: number
  incomeCount: number
  byCategory: LedgerCategoryTotal[]
}

export interface TodoFilter { status?: TodoStatus | 'all'; query?: string }
export type TodoInput = Pick<TodoItemView, 'title'> & Partial<Pick<TodoItemView, 'notes' | 'priority' | 'dueDate'>>
export type TodoPatch = Partial<TodoInput> & { status?: TodoStatus }
export type LedgerInput = Pick<LedgerEntryView, 'kind' | 'amountCents' | 'category'> & Partial<Pick<LedgerEntryView, 'entryDate' | 'note'>>
export interface LedgerFilter {
  month?: string
  fromDate?: string
  toDate?: string
  kind?: LedgerKind
  category?: string
  query?: string
}
export interface DailyTodoListResponse { todos: TodoItemView[] }
export interface DailyLedgerListResponse extends LedgerConfig { entries: LedgerEntryView[]; summary: LedgerSummaryView; analytics: LedgerAnalyticsView }

export interface AssistantDailyRpcPort extends LedgerSettingsPort {
  analyzeLedger(filter?: LedgerAnalysisInput, entries?: LedgerEntryView[]): LedgerAnalyticsView
  exportLedger(input: LedgerExportInput, onSheets?: (sheets: LedgerSheet[]) => void): Promise<LedgerExportResult>
  previewImport(input: LedgerImportInput): Promise<LedgerImportPreview>
  commitImport(input: LedgerImportInput): Promise<LedgerImportResult>
  listTodos(filter?: TodoFilter): TodoItemView[]
  createTodo(input: TodoInput): TodoItemView
  updateTodo(id: string, patch: TodoPatch): TodoItemView
  deleteTodo(id: string): { ok: true }
  listLedger(filter?: LedgerFilter): LedgerEntryView[]
  summarizeLedger(filter?: LedgerFilter): LedgerSummaryView
  createLedger(input: LedgerInput): LedgerEntryView
  updateLedger(id: string, patch: Partial<LedgerInput>): LedgerEntryView
  deleteLedger(id: string): { ok: true }
}

export type LedgerExportFormat = 'xlsx' | 'html' | 'csv'
export type LedgerExportScope = 'month' | 'year' | 'all' | 'range'
export interface LedgerExportInput extends Omit<LedgerFilter, 'query'> {
  format: LedgerExportFormat
  scope: LedgerExportScope
  advice?: readonly string[]
  year?: number | string
}
export interface LedgerSheet { name: string; columns: string[]; rows: (string | number)[][] }
export interface LedgerExportResult extends Pick<LedgerSummaryView, 'totalExpenseCents' | 'totalIncomeCents' | 'balanceCents'> {
  fileName: string
  mimeType: string
  format: LedgerExportFormat
  entryCount: number
  /** 与导出文件同一次统计的支出变化，无对照期时省略。 */
  expenseComparison?: string
  dataBase64: string
}
export const LEDGER_IMPORT_MAX_BYTES = 5 * 1024 * 1024
/** 从 0 开始，null 表示手动忽略此列。 */
export type LedgerColumnMap = Partial<Record<'date' | 'kind' | 'category' | 'subcategory' | 'amount' | 'note' | 'status' | 'counterparty' | 'product', number | null>>
export interface LedgerImportInput {
  fileName: string
  dataBase64: string
  columnMap?: LedgerColumnMap
  skipDuplicates?: boolean
}
export type LedgerImportRow = Required<LedgerInput> & { duplicate: boolean }
export interface LedgerImportPreview {
  headers: string[]
  headerRowIndex: number
  detectedSource: '微信支付' | '支付宝' | '通用账单'
  columnMap: LedgerColumnMap
  needsColumnMapping: boolean
  totalRows: number
  /** 含重复行，总额按 skipDuplicates 计算。 */
  validCount: number
  duplicateCount: number
  skippedCount: number
  skipReasons: Record<string, number>
  totalExpenseCents: number
  totalIncomeCents: number
  previewRows: LedgerImportRow[]
}
export interface LedgerImportResult {
  importedCount: number
  skippedDuplicateCount: number
  skippedInvalidCount: number
  totalExpenseCents: number
  totalIncomeCents: number
}

export interface LedgerAnalysisInput extends LedgerFilter {
  scope?: LedgerExportScope
  year?: number | string
}
export interface LedgerSeriesPoint { period: string; expenseCents: number; incomeCents: number }
export interface LedgerComparison {
  label: string
  totalExpenseCents: number
  totalIncomeCents: number
  expenseDeltaCents: number
  incomeDeltaCents: number
  expenseChangePercent: number | null
  incomeChangePercent: number | null
}
export interface LedgerAnalyticsView extends LedgerSummaryView {
  budgets?: LedgerBudgets
  periodLabel: string
  effectiveDays: number
  dailyAverageCents: number
  previous: LedgerComparison | null
  byCategory: (LedgerCategoryTotal & { deltaCents: number | null })[]
  topExpenses: LedgerEntryView[]
  highestDay: LedgerSeriesPoint | null
  frequentCategory: LedgerCategoryTotal | null
  dailySeries: LedgerSeriesPoint[]
  monthlySeries: LedgerSeriesPoint[]
  insights: string[]
  suggestions: string[]
}

export function comparisonText(a: LedgerAnalyticsView, kind: LedgerKind) {
  const p = a.previous
  if (!p) return a.month ? '上月暂无数据' : a.periodLabel.endsWith('全年') ? '上年暂无数据' : '无同期对比'
  const delta = kind === 'expense' ? p.expenseDeltaCents : p.incomeDeltaCents
  const pct = kind === 'expense' ? p.expenseChangePercent : p.incomeChangePercent
  return (a.month ? '较上月 ' : '较上年 ') + (delta > 0 ? '+' : '') + formatYuanFromCents(delta) + ' 元'
    + (pct === null ? '' : '（' + (pct > 0 ? '+' : '') + pct + '%）')
}

export interface CategoryKey { kind: LedgerKind; name: string }
interface LedgerRecord { id: string; createdAt: number; updatedAt: number }
export interface LedgerCategory extends CategoryKey, LedgerRecord {
  sortOrder: number
  isDefault: boolean
  entryCount: number
}
export interface LedgerRuleInput { kind: LedgerKind; keyword: string; category: string; priority?: number }
export interface LedgerRule extends Required<LedgerRuleInput>, LedgerRecord {}
export interface BudgetKey { month?: string; category?: string }
export interface BudgetInput extends BudgetKey { amountYuan?: number | string; amountCents?: number }
export interface LedgerBudget extends Required<BudgetKey>, LedgerRecord { amountCents: number }
export interface BudgetProgress extends LedgerBudget {
  spentCents: number
  remainingCents: number
  ratio: number
  overBudget: boolean
  warning: boolean
}
export interface LedgerBudgets {
  month: string
  total: BudgetProgress | null
  categories: BudgetProgress[]
  configs: LedgerBudget[]
}
export function budgetRows(budgets?: LedgerBudgets | null) {
  return budgets?.total ? [budgets.total, ...budgets.categories] : budgets?.categories ?? []
}

export interface LedgerBatchInput {
  ids?: string[]
  filter?: LedgerFilter
  category?: string
  note?: string
  noteMode?: 'append' | 'replace'
}
export interface LedgerBatchResult { updatedCount: number; sampleIds: string[] }
export interface LedgerConfig {
  categories: LedgerCategory[]
  budgets: LedgerBudgets
  rules: LedgerRule[]
}
export const LEDGER_OPS = ['list_config','add_category','rename_category','merge_category','delete_category',
  'set_budget','delete_budget','add_rule','delete_rule'] as const
export interface LedgerConfigInput extends BudgetInput {
  op: typeof LEDGER_OPS[number]
  kind?: LedgerKind
  toCategory?: string
  keyword?: string
  priority?: number
  id?: string
}
export interface LedgerSettingsPort {
  listCategories(kind?: LedgerKind): LedgerCategory[]
  createCategory(input: CategoryKey): LedgerCategory
  renameCategory(input: CategoryKey & { newName: string }): LedgerCategory
  mergeCategory(input: { kind: LedgerKind; fromName: string; toName: string }): LedgerCategory
  deleteCategory(input: CategoryKey & { moveTo?: string }): { ok: true }
  listBudgets(month?: string): LedgerBudgets
  setBudget(input: BudgetInput): LedgerBudget
  deleteBudget(input: BudgetKey): { ok: true }
  deleteBudgetById(id: string): { ok: true }
  listRules(kind?: LedgerKind): LedgerRule[]
  upsertRule(input: LedgerRuleInput): LedgerRule
  deleteRule(id: string): { ok: true }
  batchUpdateLedger(input: LedgerBatchInput): LedgerBatchResult
}

// RPC 和对话使用同一份操作白名单，不接受动态方法名。
export function configureLedger(port: LedgerSettingsPort, input: LedgerConfigInput) {
  if (!input || typeof input !== 'object') throw new DailyInputError('请选择账本操作。')
  const { kind = 'expense', category: name = '', toCategory = '', month } = input
  switch (input.op) {
    case 'list_config': return { categories: port.listCategories(input.kind), rules: port.listRules(input.kind), budgets: port.listBudgets(month) }
    case 'add_category': return port.createCategory({ kind, name })
    case 'rename_category': return port.renameCategory({ kind, name, newName: toCategory })
    case 'merge_category': return port.mergeCategory({ kind, fromName: name, toName: toCategory })
    case 'delete_category': return port.deleteCategory({ kind, name, moveTo: input.toCategory })
    case 'add_rule': return port.upsertRule({ kind, category: name, keyword: input.keyword ?? '', priority: input.priority })
    case 'delete_rule': return port.deleteRule(input.id ?? '')
    case 'set_budget':
    case 'delete_budget':
      if (kind !== 'expense') throw new DailyInputError('仅支持支出预算。')
      if (input.op === 'set_budget') return port.setBudget(input)
      return input.id === undefined ? port.deleteBudget(input) : port.deleteBudgetById(input.id)
    default: throw new DailyInputError('请选择账本操作。')
  }
}
