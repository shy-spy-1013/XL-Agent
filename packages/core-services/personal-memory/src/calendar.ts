/** 只接收注入的时间戳。先取上海日历日，再在 UTC 日历上加减整天，避免宿主机时区和夏令时干扰。 */
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
})

export function beijingCalendar(ms: number) {
  const parts = Object.fromEntries(clock.formatToParts(ms).map(({ type, value }) => [type, value]))
  const date = `${parts.year}-${parts.month}-${parts.day}`
  const weekday = '日一二三四五六'[new Date(`${date}T00:00:00Z`).getUTCDay()]
  return { date, weekday, time: `${parts.hour}:${parts.minute}` }
}

export function beijingDateOf(ms: number): string {
  return beijingCalendar(ms).date
}

export function isMemoryDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function offsetBeijingDay(ms: number, offset: unknown): string | null {
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset)) return null
  const day = new Date(`${beijingDateOf(ms)}T00:00:00Z`)
  day.setUTCDate(day.getUTCDate() + offset)
  if (!Number.isFinite(day.getTime())) return null
  const iso = day.toISOString().slice(0, 10)
  return isMemoryDate(iso) ? iso : null
}

export interface MemoryTiming {
  relation?: unknown
  offsetDays?: unknown
  untilOffsetDays?: unknown
  validFrom?: unknown
  validUntil?: unknown
  timeUncertain?: boolean
}

/** 新旧模型字段只在这一处解释。相对日期绝不使用模型顺手填的绝对日期或后台执行时间。 */
export function resolveMemoryTiming(input: MemoryTiming, sourceAt: number | undefined): {
  saidAt: number | null
  validFrom?: string | null
  validUntil?: string | null
  timeUncertain?: boolean
} {
  const saidAt = typeof sourceAt === 'number' && Number.isFinite(new Date(sourceAt).getTime()) ? sourceAt : null
  const uncertain = { saidAt, validFrom: null, validUntil: null, timeUncertain: true }
  if (input.timeUncertain || input.relation === 'uncertain') return uncertain
  if (input.relation === 'day_offset') {
    if (saidAt === null) return uncertain
    const validFrom = offsetBeijingDay(saidAt, input.offsetDays)
    const validUntil = input.untilOffsetDays === undefined ? validFrom : offsetBeijingDay(saidAt, input.untilOffsetDays)
    if (!validFrom || !validUntil || validUntil < validFrom) return uncertain
    return { saidAt, validFrom, validUntil, timeUncertain: false }
  }
  if (input.offsetDays !== undefined || input.untilOffsetDays !== undefined
    || (input.relation !== undefined && input.relation !== 'absolute')) return uncertain
  if (input.validFrom === undefined && input.validUntil === undefined) {
    return input.relation === 'absolute' ? uncertain : { saidAt }
  }
  const validFrom = isMemoryDate(input.validFrom) ? input.validFrom : null
  const validUntil = isMemoryDate(input.validUntil) ? input.validUntil : null
  if ((input.validFrom !== undefined && !validFrom) || (input.validUntil !== undefined && !validUntil)
    || (validFrom && validUntil && validFrom > validUntil)) return uncertain
  return { saidAt, validFrom, validUntil, timeUncertain: false }
}

export function modelTiming(record: Record<string, unknown>): MemoryTiming {
  return {
    relation: record.relation,
    offsetDays: record.offsetDays ?? record.offset_days,
    untilOffsetDays: record.untilOffsetDays ?? record.until_offset_days,
    validFrom: record.validFrom ?? record.valid_from,
    validUntil: record.validUntil ?? record.valid_until,
    timeUncertain: record.timeUncertain === true || record.time_uncertain === true,
  }
}
