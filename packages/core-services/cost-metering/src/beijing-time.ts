import type { CostDashboardPeriod } from './contract.ts'

/**
 * 北京时间（Asia/Shanghai，固定 UTC+8，无夏令时）时间窗切分纯函数。
 *
 * 纪律：生产服务器可能运行在 UTC 或任意时区，绝不调用 `Date#getFullYear/getMonth/getDate`
 * 等受进程本地时区影响的方法；所有日界、月界、跨年界一律以 `epochMs + 8h` 的 UTC 部件计算。
 */

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1_000
export const DAY_MS = 24 * 60 * 60 * 1_000

export interface BeijingDateParts {
  readonly year: number
  readonly month: number
  readonly day: number
}

export function beijingDateParts(epochMs: number): BeijingDateParts {
  const shifted = new Date(epochMs + BEIJING_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  }
}

export function beijingDayKey(epochMs: number): string {
  const p = beijingDateParts(epochMs)
  return formatBeijingDayKey(p.year, p.month, p.day)
}

export function formatBeijingDayKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function formatBeijingYearMonth(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
}

/** 构造北京时间某日 00:00:00.000 对应的 UTC epoch 毫秒；day 允许越界自动进退位。 */
export function beijingStartOfDayMs(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day, 0, 0, 0, 0) - BEIJING_OFFSET_MS
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function prevYearMonth(year: number, month: number): { year: number; month: number } {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }
}

export function formatShortDayLabel(dayKey: string): string {
  const parts = dayKey.split('-')
  if (parts.length !== 3) return dayKey
  return `${Number(parts[1])}/${Number(parts[2])}`
}

export interface BeijingPeriodWindow {
  readonly period: CostDashboardPeriod
  readonly startMs: number
  readonly endMs: number
  /** 用于计算日均与图表横轴的自然日列表（升序 `YYYY-MM-DD`）。 */
  readonly days: readonly string[]
  /** 对比区间（如「本月」对比「上月同期」）。 */
  readonly compareStartMs: number
  readonly compareEndMs: number
  readonly compareLabel: string
  /** 当前北京时间自然月（`YYYY-MM`）及其毫秒区间（供月预算卡片和横幅统一使用）。 */
  readonly currentMonthYearMonth: string
  readonly currentMonthStartMs: number
  readonly currentMonthEndMs: number
}

function enumerateBeijingDays(startMs: number, count: number): string[] {
  const out: string[] = []
  for (let i = 0; i < count; i += 1) {
    out.push(beijingDayKey(startMs + i * DAY_MS))
  }
  return out
}

/**
 * 解析费用页四个时间段（今天 / 近 7 天 / 本月 / 上月）的精确北京时间窗口。
 */
export function resolveBeijingPeriodWindow(period: CostDashboardPeriod, nowMs: number): BeijingPeriodWindow {
  const { year, month, day } = beijingDateParts(nowMs)
  const currentMonthYearMonth = formatBeijingYearMonth(year, month)
  const currentMonthStartMs = beijingStartOfDayMs(year, month, 1)
  const currentMonthEndMs = beijingStartOfDayMs(year, month + 1, 1)

  if (period === 'today') {
    const startMs = beijingStartOfDayMs(year, month, day)
    const endMs = startMs + DAY_MS
    return {
      period,
      startMs,
      endMs,
      days: [formatBeijingDayKey(year, month, day)],
      compareStartMs: startMs - DAY_MS,
      compareEndMs: startMs,
      compareLabel: '比昨天',
      currentMonthYearMonth,
      currentMonthStartMs,
      currentMonthEndMs,
    }
  }

  if (period === '7d') {
    const endMs = beijingStartOfDayMs(year, month, day + 1)
    const startMs = endMs - 7 * DAY_MS
    return {
      period,
      startMs,
      endMs,
      days: enumerateBeijingDays(startMs, 7),
      compareStartMs: startMs - 7 * DAY_MS,
      compareEndMs: startMs,
      compareLabel: '比前 7 天',
      currentMonthYearMonth,
      currentMonthStartMs,
      currentMonthEndMs,
    }
  }

  if (period === 'last_month') {
    const prev = prevYearMonth(year, month)
    const prevPrev = prevYearMonth(prev.year, prev.month)
    const startMs = beijingStartOfDayMs(prev.year, prev.month, 1)
    const endMs = currentMonthStartMs
    const count = daysInMonth(prev.year, prev.month)
    return {
      period,
      startMs,
      endMs,
      days: enumerateBeijingDays(startMs, count),
      compareStartMs: beijingStartOfDayMs(prevPrev.year, prevPrev.month, 1),
      compareEndMs: startMs,
      compareLabel: '比上上月',
      currentMonthYearMonth,
      currentMonthStartMs,
      currentMonthEndMs,
    }
  }

  // 默认：本月（从本月 1 日 00:00 到次月 1 日 00:00；图表日轴列出本月 1 日至今天，日均按已过天数算）
  const prev = prevYearMonth(year, month)
  const prevDays = daysInMonth(prev.year, prev.month)
  const compareStartMs = beijingStartOfDayMs(prev.year, prev.month, 1)
  // 上月同期：对齐到上月第 min(day, prevDays) 日的次日零点（含当日）
  const compareEndMs = beijingStartOfDayMs(prev.year, prev.month, Math.min(day, prevDays) + 1)
  return {
    period: 'month',
    startMs: currentMonthStartMs,
    endMs: currentMonthEndMs,
    days: enumerateBeijingDays(currentMonthStartMs, day),
    compareStartMs,
    compareEndMs,
    compareLabel: '比上月同期',
    currentMonthYearMonth,
    currentMonthStartMs,
    currentMonthEndMs,
  }
}
