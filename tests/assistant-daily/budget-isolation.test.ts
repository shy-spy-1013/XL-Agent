import { expect, it } from 'vitest'
import { AssistantDailyService, DailyInputError } from '../../packages/core-services/assistant-daily/src/index.ts'

it('按编号移除当月预算，恢复默认预算并保留其他月份及分类', () => {
  const daily = new AssistantDailyService({ dbPath: ':memory:' })
  try {
    const month = '2026-09'
    const fallback = daily.setBudget({ amountCents: 2500 })
    const override = daily.setBudget({ month, amountCents: 3000 })
    const other = daily.setBudget({ month: '2026-10', amountCents: 4000 })
    const food = daily.setBudget({ month, category: '餐饮', amountCents: 1200 })
    expect(daily.listBudgets(month).total?.id).toBe(override.id)
    expect(daily.deleteBudgetById(override.id)).toEqual({ ok: true })
    expect(() => daily.deleteBudgetById(override.id)).toThrow(DailyInputError)
    expect(daily.listBudgets(month).total?.id).toBe(fallback.id)
    expect(daily.listBudgets('2026-10').total?.id).toBe(other.id)
    expect(daily.listBudgets(month).categories.map(row => row.id)).toEqual([food.id])
  } finally { daily.close() }
})
