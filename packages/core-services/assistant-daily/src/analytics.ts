import {
  budgetRows, type LedgerBudgets, beijingCurrentYm, beijingTodayYmd, comparisonText, DailyInputError, formatYuanFromCents, isValidYm, isValidYmd,
  type LedgerAnalysisInput, type LedgerAnalyticsView, type LedgerFilter, type LedgerSeriesPoint,
  type LedgerSummaryView, type LedgerEntryView,
} from './contract.ts'

const money = (n: number) => '¥' + formatYuanFromCents(n)
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
const daysBetween = (start: string, end: string) => (Date.parse(end) - Date.parse(start)) / 86400000 + 1
const percent = (n: number, base: number) => Math.round(n * 1000 / base) / 10
function endMonth(month: string) {
  const date = new Date(month + '-01')
  date.setUTCMonth(date.getUTCMonth() + 1, 0)
  return date.toISOString().slice(0, 10)
}

export function period(input: LedgerAnalysisInput) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DailyInputError('请选择统计范围。')
  const { category, kind, query, fromDate, toDate } = input
  const common = { category, kind, query }
  const scope = input.scope ?? (fromDate !== undefined || toDate !== undefined ? 'range' : input.year !== undefined ? 'year' : 'month')
  let filter: LedgerFilter, previous: LedgerFilter | undefined, label: string, previousLabel = ''
  if (scope === 'year') {
    const year = String(input.year ?? (input.month ?? beijingCurrentYm()).slice(0, 4))
    if (!isValidYm(year + '-01')) throw new DailyInputError('请选择有效年份。')
    filter = { ...common, fromDate: year + '-01-01', toDate: year + '-12-31' }
    label = year + '全年'
    const last = String(Number(year) - 1).padStart(4, '0')
    if (+year > 1) previous = { ...common, fromDate: last + '-01-01', toDate: last + '-12-31' }
    previousLabel = last + '全年'
  } else if (scope === 'month') {
    const month = input.month === undefined ? beijingCurrentYm() : input.month
    if (!isValidYm(month)) throw new DailyInputError('请选择有效月份。')
    filter = { ...common, month }
    label = month
    previousLabel = shift(month + '-01', -1).slice(0, 7)
    if (month !== '0001-01') previous = { ...common, month: previousLabel }
  } else if (scope === 'all') {
    filter = { ...common, fromDate: '0001-01-01' }
    label = '全部'
  } else if (scope === 'range') {
    if (input.scope && (!isValidYmd(fromDate) || !isValidYmd(toDate))) throw new DailyInputError('请选择起止日期。')
    filter = { ...common, month: input.scope ? undefined : input.month, fromDate, toDate }
    label = (fromDate ?? '最早') + '至' + (toDate ?? '最新')
  } else throw new DailyInputError('请选择统计范围。')
  return { filter, previous, label, previousLabel, scope }
}

type Reader = {
  listBudgets?(month: string): LedgerBudgets
  listLedger(filter: LedgerFilter): LedgerEntryView[]
  summarizeLedger(filter: LedgerFilter): LedgerSummaryView
}

export function analyzeLedger(reader: Reader, input: LedgerAnalysisInput = {}, entries?: LedgerEntryView[]): LedgerAnalyticsView {
  const { filter, previous, label, previousLabel, scope } = period(input)
  const summary = reader.summarizeLedger(filter)
  const rows = entries ?? reader.listLedger(filter)
  const prior = previous && reader.summarizeLedger(previous)
  const last = prior && prior.incomeCount + prior.expenseCount ? prior : null
  const expenseDeltaCents = summary.totalExpenseCents - (last?.totalExpenseCents ?? 0)
  const incomeDeltaCents = summary.totalIncomeCents - (last?.totalIncomeCents ?? 0)
  const byCategory = summary.byCategory.map(row => {
    const old = last?.byCategory.find(c => c.category === row.category && c.kind === row.kind)
    return { ...row, deltaCents: last ? row.amountCents - (old?.amountCents ?? 0) : null }
  })
  const expenses = byCategory.filter(c => c.kind === 'expense')
  const today = beijingTodayYmd()
  const oldest = rows.at(-1)?.entryDate
  const newest = rows[0]?.entryDate
  let start = scope === 'all' ? oldest : filter.fromDate
  let end = scope === 'all' ? newest : filter.toDate
  if (filter.month) {
    const first = filter.month + '-01', final = endMonth(filter.month)
    if (!start || start < first) start = first
    if (!end || end > final) end = final
  }
  start ??= oldest ?? end ?? today
  end ??= newest ?? start
  // 当月、当年按北京已过自然日算日均，保留提前登记的未来账目。
  if ((scope === 'month' || scope === 'year') && start <= today && today < end) end = newest && newest > today ? newest : today
  const effectiveDays = Math.max(1, daysBetween(start, end))
  const daily = new Map<string, LedgerSeriesPoint>()
  const monthly = new Map<string, LedgerSeriesPoint>()
  const frequency = new Map<string, number>()
  function point(map: Map<string, LedgerSeriesPoint>, period: string) {
    if (!map.has(period)) map.set(period, { period, expenseCents: 0, incomeCents: 0 })
    return map.get(period)!
  }
  const single = scope !== 'year' && scope !== 'all' && start.slice(0, 7) === end.slice(0, 7)
  if (single) {
    for (let i = 0; i < effectiveDays; i++) point(daily, shift(start, i))
  } else {
    const cursor = new Date(start.slice(0, 7) + '-01')
    while (cursor.getTime() <= Date.parse(end)) {
      point(monthly, cursor.toISOString().slice(0, 7))
      cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    }
  }
  for (const row of rows) {
    const month = row.entryDate.slice(0, 7)
    const key = row.kind === 'expense' ? 'expenseCents' : 'incomeCents'
    point(daily, row.entryDate)[key] += row.amountCents
    point(monthly, month)[key] += row.amountCents
    if (row.kind === 'expense') {
      const id = month + row.category
      frequency.set(id, (frequency.get(id) ?? 0) + 1)
    }
  }
  const a: LedgerAnalyticsView = {
    ...summary, periodLabel: label, effectiveDays, dailyAverageCents: Math.round(summary.totalExpenseCents / effectiveDays),
    previous: last ? { label: previousLabel, totalExpenseCents: last.totalExpenseCents, totalIncomeCents: last.totalIncomeCents,
      expenseDeltaCents, incomeDeltaCents,
      expenseChangePercent: last.totalExpenseCents ? percent(expenseDeltaCents, last.totalExpenseCents) : null,
      incomeChangePercent: last.totalIncomeCents ? percent(incomeDeltaCents, last.totalIncomeCents) : null } : null,
    byCategory, topExpenses: rows.filter(r => r.kind === 'expense').sort((a,b) => b.amountCents - a.amountCents).slice(0,5),
    highestDay: [...daily.values()].filter(d => d.expenseCents).sort((a,b) => b.expenseCents - a.expenseCents)[0] ?? null,
    frequentCategory: [...expenses].sort((a,b) => b.count - a.count)[0] ?? null,
    dailySeries: single ? [...daily.values()] : [], monthlySeries: single ? [] : [...monthly.values()],
    insights: [], suggestions: [],
  }
  if (single && reader.listBudgets) {
    const budgets = reader.listBudgets(start.slice(0, 7))
    if (budgets.configs.length) a.budgets = budgets
  }
  diagnose(a, frequency)
  return a
}

function diagnose(a: LedgerAnalyticsView, frequency: Map<string, number>) {
  const { insights, suggestions, totalExpenseCents: total, totalIncomeCents: income } = a
  for (const b of budgetRows(a.budgets).filter(b => b.warning).sort((x,y) => y.ratio - x.ratio)) {
    const name = b.category || '总支出'
    insights.push(name + '月度预算' + (b.overBudget ? '已超支 ' + money(-b.remainingCents) : '已用 ' + percent(b.spentCents,b.amountCents) + '%。'))
    suggestions.push(b.overBudget ? '复查' + name + '中的大额付款，暂缓可选支出。' : name + '预算还剩 ' + money(b.remainingCents) + '，请预留必要开销。')
  }
  const expenses = a.byCategory.filter(c => c.kind === 'expense')
  const lead = expenses[0]
  if (lead && lead.amountCents * 100 >= total * 35) {
    insights.push(`支出集中在${lead.category}，共 ${money(lead.amountCents)}，占 ${percent(lead.amountCents,total)}%。`)
    suggestions.push(`若${lead.category}有弹性，下期可试着少花 10%，目标 ${money(Math.round(lead.amountCents * 9 / 10))}。`)
  }
  for (const c of expenses) {
    const delta = c.deltaCents
    if (delta && delta >= 10000 && c.amountCents > delta && delta * 10 >= (c.amountCents - delta) * 3) {
      insights.push(`${c.category}比${a.previous!.label}多花 ${money(delta)}，上涨 ${percent(delta,c.amountCents-delta)}%。`)
      suggestions.push(`复查${c.category}新增的 ${money(delta)}，标记下期还会发生的支出。`)
    }
  }
  const big = a.topExpenses[0]
  if (big && (big.amountCents * a.effectiveDays >= total * 4 || big.amountCents * 4 >= total)) {
    insights.push(`大额单笔出现在 ${big.entryDate}，${big.category}花了 ${money(big.amountCents)}。`)
    suggestions.push(`确认 ${money(big.amountCents)} 是否为一次性开销，单独列出后再估算日常预算。`)
  }
  const peak = [...frequency].sort((a,b) => b[1] - a[1])[0]
  if (peak && peak[1] >= 8) {
    const category = peak[0].slice(7)
    insights.push(`高频消费 · ${peak[0].slice(0,7)} 的${category}有 ${peak[1]} 笔，小额也可能积少成多。`)
    suggestions.push(`把这 ${peak[1]} 笔${category}按周回看，给重复消费设单次预算。`)
  }
  if (income) {
    insights.push(`收入 ${money(income)}，结余率 ${percent(a.balanceCents,income)}%。`)
    suggestions.push(a.balanceCents > 0 ? `从结余 ${money(a.balanceCents)} 中先留出下期固定开销，再分配储蓄。`
      : `支出已达 ${money(total)}，下期先用收入 ${money(income)} 覆盖必需开销，再安排可选消费。`)
  } else if (total) {
    insights.push(`未记录收入，${a.effectiveDays} 天日均支出 ${money(a.dailyAverageCents)}。`)
    suggestions.push(`下期先按日均 ${money(a.dailyAverageCents)} 观察支出节奏，每周复盘一次。`)
  }
}

export function formatLedgerTemplateText(a: LedgerAnalyticsView) {
  const categories = a.byCategory.filter(c => c.kind === 'expense').slice(0,3)
  return [
    `晓灵账单 · ${a.periodLabel}`,
    `支出 ${money(a.totalExpenseCents)}（${a.expenseCount} 笔） · 收入 ${money(a.totalIncomeCents)}（${a.incomeCount} 笔）`,
    `结余 ${money(a.balanceCents)} · 日均支出 ${money(a.dailyAverageCents)}`,
    a.previous ? `支出${comparisonText(a,'expense')}，收入${comparisonText(a,'income')}` : comparisonText(a,'expense'),
    ...budgetRows(a.budgets).map(b => `月度预算 · ${b.category || '总支出'} ${money(b.spentCents)}/${money(b.amountCents)}（${percent(b.spentCents,b.amountCents)}%）${b.overBudget ? '超支 ' + money(-b.remainingCents) : b.warning ? '预警' : ''}`),
    '', '支出分类 Top 3', ...categories.map(c => `${c.category} ${money(c.amountCents)} · ${percent(c.amountCents,a.totalExpenseCents)}%`),
    ...(categories.length ? [] : ['暂无支出']), '', '单笔支出 Top 3',
    ...a.topExpenses.slice(0,3).map((r,i) => `${i+1}. ${r.entryDate} ${r.category} ${money(r.amountCents)}`),
    ...(a.topExpenses.length ? [] : ['暂无支出']), '', '花费诊断与建议', a.insights[0] ?? '本期暂无记录。', ...a.suggestions.slice(0,1),
  ].join('\n')
}
