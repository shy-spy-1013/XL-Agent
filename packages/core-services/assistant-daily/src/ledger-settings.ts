import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  beijingCurrentYm, DailyInputError, isValidYm, MAX_CENTS, parseAmountToCents,
  type BudgetInput, type BudgetKey, type CategoryKey, type LedgerBudget, type LedgerBudgets,
  type LedgerCategory, type LedgerKind, type LedgerRule, type LedgerRuleInput,
} from './contract.ts'

export function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new DailyInputError(message)
}

export function clean(value: unknown, label: string, max: number): string {
  check(typeof value === 'string' && !value.includes('\0') && [...value.trim()].length <= max, label + '最多填写 ' + max + ' 个字。')
  return value.trim()
}

function direction(kind: unknown): asserts kind is LedgerKind {
  check(kind === 'income' || kind === 'expense', '请选择支出或收入。')
}
function categoryName(value: unknown) {
  const name = clean(value, '分类', 20)
  check(name, '请填写分类名称。')
  return name
}

const budgetColumns = 'id,month,category,amount_cents AS amountCents,created_at AS createdAt,updated_at AS updatedAt'
const ruleColumns = 'id,keyword,kind,category,priority,created_at AS createdAt,updated_at AS updatedAt'

export class LedgerSettings {
  protected readonly db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }

  protected write<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  listCategories(kind?: LedgerKind): LedgerCategory[] {
    if (kind !== undefined) direction(kind)
    const rows = this.db.prepare(`SELECT id,kind,name,sort_order AS sortOrder,is_default AS isDefault,
      created_at AS createdAt, updated_at AS updatedAt,
      (SELECT COUNT(*) FROM ledger_entries e WHERE e.kind=c.kind AND e.category=c.name) AS entryCount
      FROM ledger_categories c WHERE (? IS NULL OR kind=?) ORDER BY kind,sort_order,created_at,rowid`)
      .all(kind ?? null, kind ?? null) as unknown as LedgerCategory[]
    return rows.map(row => ({ ...row, isDefault: Boolean(row.isDefault) }))
  }

  protected requireCategory(kind: LedgerKind, value: unknown) {
    direction(kind)
    const name = categoryName(value)
    if (!this.db.prepare('SELECT 1 FROM ledger_categories WHERE kind=? AND name=?').get(kind, name)) {
      const names = this.listCategories(kind).map(c => c.name).join('、')
      throw new DailyInputError((kind === 'expense' ? '支出' : '收入') + '可用分类：' + names + '。请先新增缺少的分类。')
    }
    return name
  }

  createCategory({ kind, name: raw }: CategoryKey) {
    return this.write(() => {
      direction(kind)
      const name = categoryName(raw)
      const rows = this.listCategories(kind)
      check(!rows.some(c => c.name === name), '分类已存在。')
      check(rows.length < 50, '每个方向最多 50 个分类。')
      const now = Date.now()
      this.db.prepare('INSERT INTO ledger_categories VALUES(?,?,?,?,0,?,?)')
        .run(randomUUID(), kind, name, (rows.at(-1)?.sortOrder ?? 0) + 1, now, now)
      return this.listCategories(kind).find(c => c.name === name)!
    })
  }

  renameCategory({ kind, name, newName }: CategoryKey & { newName: string }) {
    return this.write(() => this.move(kind, name, newName, true))
  }

  mergeCategory({ kind, fromName, toName }: { kind: LedgerKind; fromName: string; toName: string }) {
    return this.write(() => this.move(kind, fromName, toName, false))
  }

  private source(kind: LedgerKind, raw: string) {
    const name = this.requireCategory(kind, raw)
    check(name !== '其他', '「其他」是兜底分类，不能改名、合并迁出或删除。')
    return name
  }

  // 调用方持有写锁。规则按方向和关键词唯一，迁移分类不会生成重复关键词。
  private move(kind: LedgerKind, raw: string, target: string, rename: boolean) {
    const from = this.source(kind, raw)
    const to = categoryName(target)
    check(from !== to, '请选择不同的分类。')
    const now = Date.now()
    if (rename) {
      check(!this.listCategories(kind).some(c => c.name === to), '分类已存在。')
      this.db.prepare('UPDATE ledger_categories SET name=?,updated_at=? WHERE kind=? AND name=?').run(to, now, kind, from)
    } else {
      this.requireCategory(kind, to)
      this.db.prepare('DELETE FROM ledger_categories WHERE kind=? AND name=?').run(kind, from)
    }
    this.db.prepare('UPDATE ledger_entries SET version=version+1,category=?,updated_at=? WHERE kind=? AND category=?').run(to, now, kind, from)
    this.db.prepare('UPDATE ledger_rules SET category=?,updated_at=? WHERE kind=? AND category=?').run(to, now, kind, from)
    if (kind === 'expense') {
      // 同月冲突保留目标金额，其他月份完整迁移。
      this.db.prepare('DELETE FROM ledger_budgets WHERE category=? AND month IN (SELECT month FROM ledger_budgets WHERE category=?)').run(from, to)
      this.db.prepare('UPDATE ledger_budgets SET category=?,updated_at=? WHERE category=?').run(to, now, from)
    }
    return this.listCategories(kind).find(c => c.name === to)!
  }

  deleteCategory({ kind, name: raw, moveTo }: CategoryKey & { moveTo?: string }) {
    return this.write(() => {
      if (moveTo !== undefined) this.move(kind, raw, moveTo, false)
      else {
        const name = this.source(kind, raw)
        check(!this.db.prepare('SELECT 1 FROM ledger_entries WHERE kind=? AND category=?').get(kind, name), '该分类还有账目，请先迁入其他分类。')
        this.db.prepare('DELETE FROM ledger_rules WHERE kind=? AND category=?').run(kind, name)
        if (kind === 'expense') this.db.prepare('DELETE FROM ledger_budgets WHERE category=?').run(name)
        this.db.prepare('DELETE FROM ledger_categories WHERE kind=? AND name=?').run(kind, name)
      }
      return { ok: true } as const
    })
  }

  private budgetKey({ month = 'default', category = '' }: BudgetKey) {
    check(month === 'default' || isValidYm(month), '请选择有效预算月份。')
    return { month, category: category === '' ? '' : this.requireCategory('expense', category) }
  }

  setBudget(input: BudgetInput) {
    return this.write(() => {
      const { month, category } = this.budgetKey(input)
      check(input.amountCents === undefined || input.amountYuan === undefined, '预算金额只能填一次。')
      const cents = input.amountCents === undefined ? parseAmountToCents(input.amountYuan) : input.amountCents
      check(Number.isSafeInteger(cents) && cents > 0 && cents <= MAX_CENTS, '预算金额无效。')
      const now = Date.now()
      return this.db.prepare(`INSERT INTO ledger_budgets VALUES(?,?,?,?,?,?)
        ON CONFLICT(month,category) DO UPDATE SET amount_cents=excluded.amount_cents,updated_at=excluded.updated_at
        RETURNING ${budgetColumns}`).get(randomUUID(), month, category, cents, now, now) as unknown as LedgerBudget
    })
  }

  deleteBudget(input: BudgetKey) {
    const { month, category } = this.budgetKey(input)
    check(this.db.prepare('DELETE FROM ledger_budgets WHERE month=? AND category=?').run(month, category).changes, '预算已不存在。')
    return { ok: true } as const
  }

  deleteBudgetById(id: string) {
    check(typeof id === 'string' && this.db.prepare('DELETE FROM ledger_budgets WHERE id=?').run(id).changes, '预算已不存在。')
    return { ok: true } as const
  }

  listBudgets(month = beijingCurrentYm()): LedgerBudgets {
    check(isValidYm(month), '请选择有效月份。')
    const configs = this.db.prepare(`SELECT ${budgetColumns} FROM ledger_budgets
      WHERE month IN ('default',?) ORDER BY month='default' DESC,category`).all(month) as unknown as LedgerBudget[]
    const effective = new Map(configs.map(row => [row.category, row]))
    const spent = new Map<string, number>()
    let total = 0
    if (effective.size) {
      const sums = this.db.prepare(`SELECT category,SUM(amount_cents) AS cents FROM ledger_entries
        WHERE kind='expense' AND entry_date BETWEEN ? AND ? GROUP BY category`).all(month + '-01', month + '-31')
      for (const row of sums) {
        spent.set(String(row.category), Number(row.cents))
        total += Number(row.cents)
      }
    }
    const progress = [...effective.values()].map(row => {
      const spentCents = row.category ? spent.get(row.category) ?? 0 : total
      const remainingCents = row.amountCents - spentCents
      return { ...row, spentCents, remainingCents, ratio: spentCents / row.amountCents,
        overBudget: remainingCents < 0, warning: spentCents * 100 >= row.amountCents * 85 }
    })
    return { month, configs, total: progress.find(b => !b.category) ?? null, categories: progress.filter(b => b.category) }
  }

  listRules(kind?: LedgerKind) {
    if (kind !== undefined) direction(kind)
    return this.db.prepare(`SELECT ${ruleColumns} FROM ledger_rules WHERE (? IS NULL OR kind=?)
      ORDER BY priority DESC,length(keyword) DESC,rowid`).all(kind ?? null, kind ?? null) as unknown as LedgerRule[]
  }

  upsertRule(input: LedgerRuleInput) {
    return this.write(() => {
      const { kind } = input
      const category = this.requireCategory(kind, input.category)
      const keyword = clean(input.keyword, '关键词', 40)
      check(keyword, '请填写关键词。')
      const rules = this.listRules()
      const old = rules.find(r => r.kind === kind && r.keyword === keyword)
      check(old || rules.length < 100, '最多 100 条规则。')
      const priority = input.priority === undefined ? old?.priority ?? 0 : input.priority
      check(Number.isSafeInteger(priority), '优先级应为整数。')
      const now = Date.now()
      return this.db.prepare(`INSERT INTO ledger_rules VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(kind,keyword) DO UPDATE SET category=excluded.category,priority=excluded.priority,updated_at=excluded.updated_at
        RETURNING ${ruleColumns}`).get(randomUUID(), keyword, kind, category, priority, now, now) as unknown as LedgerRule
    })
  }

  deleteRule(id: string) {
    check(typeof id === 'string' && this.db.prepare('DELETE FROM ledger_rules WHERE id=?').run(id).changes, '规则已不存在。')
    return { ok: true } as const
  }
}
