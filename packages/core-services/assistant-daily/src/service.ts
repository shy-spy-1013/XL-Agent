import { randomUUID } from 'node:crypto'
import {
  beijingTodayYmd, beijingCurrentYm, DailyInputError, type LedgerBatchInput,
  isValidYm, isValidYmd, MAX_CENTS,
  type AssistantDailyRpcPort, type TodoFilter, type TodoInput, type TodoItemView, type TodoPatch,
  type LedgerEntryView, type LedgerFilter, type LedgerInput, type LedgerSummaryView, type LedgerCategoryTotal,
} from './contract.ts'
import { analyzeLedger, period } from './analytics.ts'
import { readImport, markDuplicates } from './import.ts'
import { renderLedger } from './export.ts'
import type { LedgerAnalysisInput, LedgerExportInput, LedgerImportInput, LedgerSheet } from './contract.ts'
import { openDailyStore } from './store.ts'
import { check, clean, LedgerSettings } from './ledger-settings.ts'

function checkObject(value: unknown) {
  check(value && typeof value === 'object' && !Array.isArray(value), '请检查填写的内容。')
}

function todoFields(input: TodoPatch, old?: TodoItemView) {
  checkObject(input)
  const { title = old?.title, notes = old?.notes ?? '', priority = old?.priority ?? 'normal',
    dueDate = old?.dueDate ?? null, status = old?.status ?? 'open' } = input
  const name = clean(title, '待办标题', 120)
  check(name, '请填写待办标题。')
  check(priority === 'normal' || priority === 'high', '请选择普通或重要。')
  check(status === 'open' || status === 'done', '请选择待完成或已完成。')
  check(dueDate === null || dueDate === '' || isValidYmd(dueDate), '截止日期无效。')
  return { title: name, notes: clean(notes, '待办备注', 500), priority, status, dueDate: dueDate || null }
}

function ledgerFields(input: Partial<LedgerInput>, old?: LedgerEntryView) {
  checkObject(input)
  const { amountCents, kind = old?.kind, entryDate = old?.entryDate ?? beijingTodayYmd(),
    category = old?.category, note = old?.note ?? '' } = input
  const cents = amountCents === undefined ? old?.amountCents : amountCents
  check(typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0 && cents <= MAX_CENTS, '请输入有效金额，最多两位小数。')
  check(kind === 'income' || kind === 'expense', '请选择支出或收入。')
  check(isValidYmd(entryDate), '记账日期无效。')
  return { amountCents: cents, kind, entryDate, category, note: clean(note, '记账备注', 200) }
}

function ledgerWhere(filter: LedgerFilter, defaultMonth = true) {
  checkObject(filter)
  const { fromDate, toDate, kind, category, query = '' } = filter
  const month = filter.month === undefined && (!defaultMonth || fromDate !== undefined || toDate !== undefined)
    ? null : (filter.month === undefined ? beijingCurrentYm() : filter.month)
  const terms: string[] = []
  const values: string[] = []
  if (month !== null || filter.month !== undefined) {
    check(isValidYm(month), '请选择有效月份。')
    terms.push('entry_date BETWEEN ? AND ?')
    values.push(month + '-01', month + '-31')
  }
  if (fromDate !== undefined) {
    check(isValidYmd(fromDate), '开始日期无效。')
    terms.push('entry_date >= ?')
    values.push(fromDate)
  }
  if (toDate !== undefined) {
    check(isValidYmd(toDate), '结束日期无效。')
    terms.push('entry_date <= ?')
    values.push(toDate)
  }
  check(!fromDate || !toDate || fromDate <= toDate, '开始日期不能晚于结束日期。')
  if (kind !== undefined) {
    check(kind === 'expense' || kind === 'income', '请选择支出或收入。')
    terms.push('kind = ?')
    values.push(kind)
  }
  if (category !== undefined) {
    terms.push('category = ?')
    values.push(clean(category, '分类', 20))
  }
  const word = clean(query, '关键词', 200)
  if (word) {
    terms.push('(instr(note, ?) OR instr(category, ?))')
    values.push(word, word)
  }
  return { terms, where: terms.length ? 'WHERE ' + terms.join(' AND ') : '', values, month }
}

const TODO = 'id,version,title,notes,priority,status,due_date AS dueDate,completed_at AS completedAt,created_at AS createdAt,updated_at AS updatedAt'
const LEDGER = 'id,version,kind,amount_cents AS amountCents,category,entry_date AS entryDate,note,created_at AS createdAt,updated_at AS updatedAt'

type ExpectedCreate = { version: number; snapshot: Record<string, unknown> }
function displayValue(key: string, value: unknown) {
  if (value == null || value === '') return '无'
  if (key === 'amountCents') return (Number(value) / 100).toFixed(2) + ' 元'
  if (key === 'status') return value === 'done' ? '已完成' : '待完成'
  if (key === 'priority') return value === 'high' ? '重要' : '普通'
  if (key === 'kind') return value === 'expense' ? '支出' : '收入'
  return String(value)
}

export class AssistantDailyService extends LedgerSettings implements AssistantDailyRpcPort {
  constructor(options: { dbPath: string }) {
    super(openDailyStore(options.dbPath))
  }

  undoCreateTodo(id: string, expected: ExpectedCreate) {
    return this.undoCreate('todos', id, expected, {
      title: '标题', notes: '备注', priority: '优先级', status: '状态', dueDate: '截止日期',
    })
  }

  undoCreateLedger(id: string, expected: ExpectedCreate) {
    return this.undoCreate('ledger_entries', id, expected, {
      kind: '收支方向', amountCents: '金额', category: '分类', entryDate: '日期', note: '备注',
    })
  }

  private undoCreate(table: 'todos' | 'ledger_entries', id: string, expected: ExpectedCreate, fields: Record<string, string>) {
    return this.write(() => {
      const columns = table === 'todos' ? TODO : LEDGER
      const current = this.db.prepare(`SELECT ${columns} FROM ${table} WHERE id=?`).get(id)
      if (!current) return { status: 'missing' as const }
      const diffs = Object.entries(fields).flatMap(([key, field]) => {
        const before = expected.snapshot[key]
        const after = current[key]
        return before === after ? [] : [{ field, before: displayValue(key, before), after: displayValue(key, after) }]
      })
      if (current.version !== expected.version && !diffs.length) {
        diffs.push({ field: '版本', before: String(expected.version), after: String(current.version) })
      }
      if (diffs.length) return { status: 'conflict' as const, current, diffs }
      this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id)
      return { status: 'undone' as const }
    })
  }

  close() {
    if (this.db.isOpen) this.db.close()
  }

  listTodos(filter: TodoFilter = {}): TodoItemView[] {
    checkObject(filter)
    const { status = 'all', query = '' } = filter
    check(status === 'all' || status === 'open' || status === 'done', '请选择有效的待办状态。')
    const word = clean(query, '关键词', 500)
    return this.db.prepare(`SELECT ${TODO} FROM todos
      WHERE (?='all' OR status=?) AND (instr(title,?) OR instr(notes,?))
      ORDER BY status DESC, completed_at DESC, (priority='high') DESC,
        due_date IS NULL, due_date, created_at DESC, rowid DESC`)
      .all(status, status, word, word) as unknown as TodoItemView[]
  }

  createTodo(input: TodoInput): TodoItemView {
    const row = todoFields(input)
    check(row.status === 'open', '新待办应为待完成。')
    const now = Date.now()
    return this.db.prepare(`INSERT INTO todos(id,title,notes,priority,due_date,status,created_at,updated_at)
      VALUES(?,?,?,?,?,'open',?,?) RETURNING ${TODO}`)
      .get('todo_' + randomUUID(), row.title, row.notes, row.priority, row.dueDate, now, now) as unknown as TodoItemView
  }

  updateTodo(id: string, patch: TodoPatch): TodoItemView {
    const old = this.db.prepare(`SELECT ${TODO} FROM todos WHERE id=?`).get(id) as unknown as TodoItemView | undefined
    check(old, '这条待办已不存在，请刷新。')
    const row = todoFields(patch, old)
    const now = Date.now()
    const completed = row.status === 'done' ? old.completedAt ?? now : null
    return this.db.prepare(`UPDATE todos SET version=version+1,title=?,notes=?,priority=?,due_date=?,status=?,completed_at=?,updated_at=?
      WHERE id=? RETURNING ${TODO}`).get(row.title, row.notes, row.priority, row.dueDate, row.status, completed, now, id) as unknown as TodoItemView
  }

  deleteTodo(id: string) {
    check(this.db.prepare('DELETE FROM todos WHERE id=?').run(id).changes, '这条待办已不存在，请刷新。')
    return { ok: true } as const
  }

  listLedger(filter: LedgerFilter = {}): LedgerEntryView[] {
    const { where, values } = ledgerWhere(filter)
    return this.db.prepare(`SELECT ${LEDGER} FROM ledger_entries ${where} ORDER BY entry_date DESC, created_at DESC, rowid DESC`)
      .all(...values) as unknown as LedgerEntryView[]
  }

  summarizeLedger(filter: LedgerFilter = {}): LedgerSummaryView {
    const { where, values, month } = ledgerWhere(filter)
    // 同名的收入和支出分开计算，各自以对应方向的总额为分母。
    const totals = this.db.prepare(`SELECT
      COALESCE(SUM(amount_cents) FILTER (WHERE kind='expense'),0) AS totalExpenseCents,
      COALESCE(SUM(amount_cents) FILTER (WHERE kind='income'),0) AS totalIncomeCents,
      COUNT(*) FILTER (WHERE kind='expense') AS expenseCount,
      COUNT(*) FILTER (WHERE kind='income') AS incomeCount
      FROM ledger_entries ${where}`).get(...values) as Record<string, number>
    const { totalExpenseCents, totalIncomeCents, expenseCount, incomeCount } = totals
    const rows = this.db.prepare(`SELECT category, kind, SUM(amount_cents) AS amountCents, COUNT(*) AS count
      FROM ledger_entries ${where} GROUP BY category, kind ORDER BY amountCents DESC, category, kind`)
      .all(...values) as unknown as Omit<LedgerCategoryTotal, 'ratio'>[]
    const byCategory = rows.map(row => ({ ...row, ratio: row.amountCents / (row.kind === 'income' ? totalIncomeCents : totalExpenseCents) }))
    return { month, totalExpenseCents, totalIncomeCents, balanceCents: totalIncomeCents - totalExpenseCents, expenseCount, incomeCount, byCategory }
  }

  analyzeLedger(input: LedgerAnalysisInput = {}, entries?: LedgerEntryView[]) {
    return analyzeLedger(this, input, entries)
  }

  async exportLedger(input: LedgerExportInput, onSheets?: (sheets: LedgerSheet[]) => void) {
    if (!input?.scope) throw new DailyInputError('请选择导出范围。')
    const entries = this.listLedger(period(input).filter)
    return renderLedger(input, this.analyzeLedger(input, entries), entries, onSheets)
  }

  async previewImport(input: LedgerImportInput) {
    const parse = await readImport(input)
    return markDuplicates(this.db, parse(this))
  }

  async commitImport(input: LedgerImportInput) {
    const parse = await readImport(input)
    return this.write(() => {
      // 文件解码在事务外，分类、查重与落库共用同一份配置。
      const parsed = parse(this)
      if (parsed.preview.needsColumnMapping) throw new DailyInputError('请先为日期和金额选择不同的列，并检查重复选列。')
      const p = markDuplicates(this.db, parsed)
      const insert = this.db.prepare(`INSERT INTO ledger_entries(id,kind,amount_cents,category,entry_date,note,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)`)
      const now = Date.now()
      let importedCount = 0
      for (const row of parsed.rows) {
        if (parsed.skip && row.duplicate) continue
        insert.run('led_' + randomUUID(), row.kind, row.amountCents, row.category, row.entryDate, row.note, now, now)
        importedCount++
      }
      return { importedCount, skippedDuplicateCount: p.validCount - importedCount, skippedInvalidCount: p.skippedCount,
        totalExpenseCents: p.totalExpenseCents, totalIncomeCents: p.totalIncomeCents }
    })
  }

  batchUpdateLedger(input: LedgerBatchInput) {
    checkObject(input)
    const { ids, filter, category, note, noteMode = 'replace' } = input
    check(category !== undefined || note !== undefined, '请指定分类或备注。')
    check(noteMode === 'append' || noteMode === 'replace', '备注方式无效。')
    const text = note === undefined ? undefined : clean(note, '记账备注', 200)
    const terms: string[] = []
    const values: string[] = []
    if (ids !== undefined) {
      check(Array.isArray(ids) && ids.length > 0 && ids.length <= 500 &&
        ids.every(id => typeof id === 'string' && id.trim() && !id.includes('\0')), '请选择 1 到 500 笔账目。')
      terms.push('id IN (' + ids.map(() => '?').join(',') + ')')
      values.push(...ids)
    }
    if (filter !== undefined) {
      // 仅使用明确传入的条件，不给按编号选择的历史账目追加隐式月份。
      const { terms: conditions, values: args } = ledgerWhere(filter, false)
      check(conditions.length && filter.category?.trim() !== '', '请指定有效筛选条件。')
      terms.push(...conditions)
      values.push(...args)
    }
    check(terms.length, '请选择账目或指定筛选条件。')
    return this.write(() => {
      const rows = this.db.prepare('SELECT id,kind,note FROM ledger_entries WHERE ' + terms.join(' AND '))
        .all(...values) as unknown as Pick<LedgerEntryView,'id'|'kind'|'note'>[]
      const target = category === undefined ? undefined : clean(category, '分类', 20)
      if (target !== undefined) {
        check(target, '请填写分类名称。')
        for (const kind of new Set(rows.map(row => row.kind))) this.requireCategory(kind, target)
      }
      const update = this.db.prepare('UPDATE ledger_entries SET version=version+1,category=COALESCE(?,category),note=?,updated_at=? WHERE id=?')
      const now = Date.now()
      for (const row of rows) {
        const next = text === undefined ? row.note : noteMode === 'append' ? [row.note, text].filter(Boolean).join(' · ') : text
        check([...next].length <= 200, '追加后备注超过 200 字，未修改账目。')
        update.run(target ?? null, next, now, row.id)
      }
      return { updatedCount: rows.length, sampleIds: rows.slice(0, 5).map(row => row.id) }
    })
  }

  createLedger(input: LedgerInput): LedgerEntryView {
    return this.write(() => {
      const row = ledgerFields(input)
      const now = Date.now()
      return this.db.prepare(`INSERT INTO ledger_entries(id,kind,amount_cents,category,entry_date,note,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?) RETURNING ${LEDGER}`)
        .get('led_' + randomUUID(), row.kind, row.amountCents, this.requireCategory(row.kind, row.category), row.entryDate, row.note, now, now) as unknown as LedgerEntryView
    })
  }

  updateLedger(id: string, patch: Partial<LedgerInput>): LedgerEntryView {
    return this.write(() => {
      const old = this.db.prepare(`SELECT ${LEDGER} FROM ledger_entries WHERE id=?`).get(id) as unknown as LedgerEntryView | undefined
      check(old, '这笔账已不存在，请刷新。')
      const row = ledgerFields(patch, old)
      return this.db.prepare(`UPDATE ledger_entries SET version=version+1,kind=?,amount_cents=?,category=?,entry_date=?,note=?,updated_at=?
        WHERE id=? RETURNING ${LEDGER}`).get(row.kind, row.amountCents, this.requireCategory(row.kind, row.category), row.entryDate, row.note, Date.now(), id) as unknown as LedgerEntryView
    })
  }

  deleteLedger(id: string) {
    check(this.db.prepare('DELETE FROM ledger_entries WHERE id=?').run(id).changes, '这笔账已不存在，请刷新。')
    return { ok: true } as const
  }
}
