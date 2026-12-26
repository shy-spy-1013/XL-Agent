import { Temporal } from '@js-temporal/polyfill'
import { DomainError, DomainIntegrityError } from './errors.ts'


/** 四位数年 RFC 3339 UTC instant 的下界（0001-01-01T00:00:00.000Z）。 */
export const MIN_FOUR_DIGIT_YEAR_MS = Date.parse('0001-01-01T00:00:00.000Z')

/** 四位数年 RFC 3339 UTC instant 的上界（9999-12-31T23:59:59.999Z）。 */
export const MAX_FOUR_DIGIT_YEAR_MS = Date.parse('9999-12-31T23:59:59.999Z')

/**
 * cron 日期搜索的最长前后步进（年）。
 *
 * 公历闰年与星期对齐每 400 年重复一次，所以「能匹配任何本地日期」的规则一定在该窗口内命中；
 * 走得再远只可能到达永不匹配的规则。固定视界保证合法但无解规则的创建 / 决策成本恒定。
 */
export const CRON_SEARCH_HORIZON_YEARS = 400

/** 严格 IANA Area/Location（或 UTC）时区名。 */
const IANA_TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/

/** 已规范化的 cron 规则（表达式与时区都是 canonical）。 */
export interface CronRule {
  /** 规范化的 5 字段表达式。 */
  expression: string
  /** 规范化的 IANA 时区名（`UTC` 或 Area/Location）。 */
  timeZone: string
}

/** 一次 cron 决策：最近一次到期（折叠后的 occurrence）+ 严格晚于决策点的下一次。 */
export interface CronDecision {
  /** 最近一次**实际**到期（≤ 决策点），用于 occurrence 历史与错过折叠。 */
  occurrenceAt: number
  /** 严格晚于决策点的下一次；规则耗尽时为 null。 */
  nextScheduledAt: number | null
  /** occurrence 在规则时区的本地日历时间（审计用，含毫秒）。 */
  scheduledLocal: string
}

/** 命令层输入不合法（用户 / 模型给错规则）。 */
function cronCommandError(message: string): DomainError {
  return new DomainError('EXIT_INVALID_COMMAND', message)
}

/** 库内规则不可信（绕过领域层写入 / 非 canonical / 字段冲突）。 */
function cronStoredError(message: string): DomainIntegrityError {
  return new DomainIntegrityError(message)
}

/**
 * 校验并规范化一个 IANA 时区选择器。
 *
 * 与 dsh 同一口径：只接受 `UTC` 或 Area/Location 形态；别名返回平台 canonical 名
 * （存在性由 `Intl` 判断，未知名字 fail loud）；缩写 / 数字偏移 / 单段名 / 带空白都拒绝。
 */
export function canonicalizeTimeZone(value: string): string {
  if (typeof value !== 'string') throw cronCommandError('schedule_time_zone 必须是字符串')
  if (value.length === 0) throw cronCommandError('schedule_time_zone 不能为空')
  if (value.trim() !== value) throw cronCommandError('schedule_time_zone 不能带首尾空白')
  if (value !== 'UTC' && !IANA_TIME_ZONE.test(value)) {
    throw cronCommandError(`schedule_time_zone 必须是 UTC 或 IANA Area/Location 名，收到 ${JSON.stringify(value)}`)
  }
  let canonical: string
  try {
    canonical = new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone
  } catch {
    throw cronCommandError(`schedule_time_zone ${JSON.stringify(value)} 不是本机 IANA 数据认识的有效时区`)
  }
  return canonical
}

/** 读取库内时区：必须已经是 canonical（命令层只写 canonical）。 */
function storedTimeZone(value: string | null): string {
  if (value === null) throw cronStoredError('CRON 规则缺少 schedule_time_zone')
  if (canonicalizeTimeZone(value) !== value) {
    throw cronStoredError(`库内 schedule_time_zone 不是 canonical：${JSON.stringify(value)}`)
  }
  return value
}

// ───────────────────────── cron 字段解析 / 规范化（抄改 dsh） ─────────────────────────

interface CronFieldSpec {
  readonly name: string
  readonly min: number
  readonly max: number
  /** Sunday 7 折到 0 后的上界。 */
  readonly canonicalMax: number
}

const CRON_FIELDS: readonly [CronFieldSpec, CronFieldSpec, CronFieldSpec, CronFieldSpec, CronFieldSpec] = [
  { name: 'minute', min: 0, max: 59, canonicalMax: 59 },
  { name: 'hour', min: 0, max: 23, canonicalMax: 23 },
  { name: 'day-of-month', min: 1, max: 31, canonicalMax: 31 },
  { name: 'month', min: 1, max: 12, canonicalMax: 12 },
  { name: 'day-of-week', min: 0, max: 7, canonicalMax: 6 },
]

interface ParsedCronField {
  readonly values: readonly number[]
  /** 精确匹配这批值的最短 canonical 拼写。 */
  readonly canonical: string
  /** 字段文本是否以 `*` 开头（Vixie 的 DOM_STAR / DOW_STAR 测试）。 */
  readonly star: boolean
}

interface ParsedCronExpression {
  readonly expression: string
  readonly minutes: readonly number[]
  readonly hours: readonly number[]
  readonly daysOfMonth: readonly number[]
  readonly months: readonly number[]
  readonly daysOfWeek: readonly number[]
  readonly dayOfMonthStar: boolean
  readonly dayOfWeekStar: boolean
}

function invalidCronField(spec: CronFieldSpec, element: string): DomainError {
  return cronCommandError(
    `cron.expression ${spec.name} 字段元素 ${JSON.stringify(element)} 必须是 *、单值、a-b、*/n、a-b/n `
    + '或用逗号分隔的上述列表',
  )
}

function cronFieldValue(text: string, spec: CronFieldSpec): number {
  const value = Number(text)
  if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) {
    throw cronCommandError(`cron.expression ${spec.name} 字段值 ${text} 超出 ${spec.min}-${spec.max}`)
  }
  return value
}

function cronFieldStep(text: string, spec: CronFieldSpec): number {
  const step = Number(text)
  if (!Number.isSafeInteger(step) || step < 1) {
    throw cronCommandError(`cron.expression ${spec.name} 字段步进必须是正整数`)
  }
  return step
}

/** 展开一个逗号分隔字段为匹配值集合（Sunday 7 折到 0）。 */
function cronFieldValues(raw: string, spec: CronFieldSpec): number[] {
  const matched = new Set<number>()
  for (const element of raw.split(',')) {
    if (element.length === 0) {
      throw cronCommandError(`cron.expression ${spec.name} 字段不能有空列表元素`)
    }
    if (element === '*') {
      for (let value = spec.min; value <= spec.max; value += 1) matched.add(value)
      continue
    }
    if (element.startsWith('*')) {
      const stepped = /^\*\/(?<step>\d+)$/u.exec(element)
      const stepText = stepped?.groups?.['step']
      if (stepText === undefined) throw invalidCronField(spec, element)
      const step = cronFieldStep(stepText, spec)
      for (let value = spec.min; value <= spec.max; value += step) matched.add(value)
      continue
    }
    const parsed = /^(?<start>\d+)(?:-(?<end>\d+))?(?:\/(?<step>\d+))?$/u.exec(element)
    const groups = parsed?.groups
    const startText = groups?.['start']
    if (groups === undefined || startText === undefined) throw invalidCronField(spec, element)
    const start = cronFieldValue(startText, spec)
    const end = groups['end']
    const stepText = groups['step']
    if (end === undefined) {
      if (stepText !== undefined) throw invalidCronField(spec, element)
      matched.add(start)
      continue
    }
    const last = cronFieldValue(end, spec)
    if (start > last) {
      throw cronCommandError(`cron.expression ${spec.name} 字段区间 ${start}-${last} 是倒置的`)
    }
    const step = stepText === undefined ? 1 : cronFieldStep(stepText, spec)
    for (let value = start; value <= last; value += step) matched.add(value)
  }
  const values = new Set<number>()
  for (const value of matched) {
    values.add(spec.canonicalMax !== spec.max && value === spec.max ? spec.min : value)
  }
  return [...values].sort((left, right) => left - right)
}

function cronFieldValueAt(values: readonly number[], index: number): number {
  if (index < 0 || index >= values.length) {
    throw cronStoredError('cron 字段编码要求非空值集合')
  }
  return values[index] as number
}

/** 把匹配值集合编码成最短的逗号分隔字段（不以 `*` 开头）。 */
function encodeCronField(values: readonly number[]): string {
  const first = cronFieldValueAt(values, 0)
  if (values.length === 1) return String(first)
  const last = cronFieldValueAt(values, values.length - 1)
  const step = cronFieldValueAt(values, 1) - first
  let uniform = true
  for (let index = 2; index < values.length; index += 1) {
    if (cronFieldValueAt(values, index) - cronFieldValueAt(values, index - 1) !== step) {
      uniform = false
      break
    }
  }
  if (uniform) {
    if (step === 1) return `${first}-${last}`
    return `${first}-${last}/${step}`
  }
  const parts: string[] = []
  let runStart = first
  for (let index = 1; index < values.length; index += 1) {
    const current = cronFieldValueAt(values, index)
    const previous = cronFieldValueAt(values, index - 1)
    if (current === previous + 1) continue
    parts.push(runStart === previous ? String(runStart) : `${runStart}-${previous}`)
    runStart = current
  }
  const final = cronFieldValueAt(values, values.length - 1)
  parts.push(runStart === final ? String(runStart) : `${runStart}-${final}`)
  return parts.join(',')
}

function starWalk(spec: CronFieldSpec, step: number): number[] {
  const walked = new Set<number>()
  for (let value = spec.min; value <= spec.max; value += step) {
    walked.add(spec.canonicalMax !== spec.max && value === spec.max ? spec.min : value)
  }
  return [...walked].sort((left, right) => left - right)
}

/**
 * 以 `*` 开头的字段的 canonical 拼写：只有裸 `*` 或 `*` + `/n` 保留 star 标志，
 * 否则取「最宽的 star-step 走法 + 剩余值列表」，重解析能同时还原 star 标志与匹配集合。
 */
function encodeStarCronField(values: readonly number[], spec: CronFieldSpec): string {
  if (values.length === spec.canonicalMax - spec.min + 1) return '*'
  const present = new Set(values)
  let bestStep: number | undefined
  let bestWalk: number[] = []
  for (let step = 1; step <= spec.max - spec.min + 1; step += 1) {
    const walk = starWalk(spec, step)
    if (walk.length > bestWalk.length && walk.every((value) => present.has(value))) {
      bestStep = step
      bestWalk = walk
    }
  }
  if (bestStep === undefined) throw cronCommandError(`${spec.name} 无法保留前导 *`)
  const walked = new Set(bestWalk)
  const remaining = values.filter((value) => !walked.has(value))
  const walkText = `*/${bestStep}`
  return remaining.length === 0 ? walkText : `${walkText},${encodeCronField(remaining)}`
}

function parseCronField(raw: string, spec: CronFieldSpec): ParsedCronField {
  const values = cronFieldValues(raw, spec)
  const star = raw.startsWith('*')
  return Object.freeze({
    values: Object.freeze(values),
    canonical: star ? encodeStarCronField(values, spec) : encodeCronField(values),
    star,
  })
}

/** 解析并规范化一个严格的 5 字段 cron 表达式。 */
function parseCronExpression(expression: string): ParsedCronExpression {
  if (typeof expression !== 'string' || expression.length === 0 || expression.trim() !== expression) {
    throw cronCommandError('cron.expression 必须是非空、无首尾空白的字符串')
  }
  const fields = expression.split(/\s+/u)
  if (fields.length !== 5) {
    throw cronCommandError(
      'cron.expression 必须恰好包含五个空白分隔字段：minute hour day-of-month month day-of-week',
    )
  }
  const minute = parseCronField(fields[0] ?? '', CRON_FIELDS[0])
  const hour = parseCronField(fields[1] ?? '', CRON_FIELDS[1])
  const dayOfMonth = parseCronField(fields[2] ?? '', CRON_FIELDS[2])
  const month = parseCronField(fields[3] ?? '', CRON_FIELDS[3])
  const dayOfWeek = parseCronField(fields[4] ?? '', CRON_FIELDS[4])
  return Object.freeze({
    expression: [minute, hour, dayOfMonth, month, dayOfWeek].map((field) => field.canonical).join(' '),
    minutes: minute.values,
    hours: hour.values,
    daysOfMonth: dayOfMonth.values,
    months: month.values,
    daysOfWeek: dayOfWeek.values,
    dayOfMonthStar: dayOfMonth.star,
    dayOfWeekStar: dayOfWeek.star,
  })
}

/** 规范化 5 字段 cron 表达式（非法输入抛 `EXIT_INVALID_COMMAND`）。 */
export function canonicalizeCronExpression(expression: string): string {
  return parseCronExpression(expression).expression
}

/** 生成一份已规范化的 cron 规则（表达式与时区都由本层校验）。 */
export function createCronRule(input: { expression: string; timeZone: string }): CronRule {
  return {
    expression: canonicalizeCronExpression(input.expression),
    timeZone: canonicalizeTimeZone(input.timeZone),
  }
}

/** 读取库内规则：表达式 / 时区必须已 canonical，否则说明库被绕过领域层写过。 */
function parseStoredRule(rule: CronRule): { parsed: ParsedCronExpression; timeZone: string } {
  const expression = canonicalizeCronExpression(rule.expression)
  if (expression !== rule.expression) {
    throw cronStoredError(`库内 cron_expression 不是 canonical：${JSON.stringify(rule.expression)}`)
  }
  return { parsed: parseCronExpression(rule.expression), timeZone: storedTimeZone(rule.timeZone) }
}

// ───────────────────────── 时间解析 / 日期搜索（抄改 dsh） ─────────────────────────

/** 本地墙钟时间在给定时区解析成 instant；gap 返回 undefined，overlap 取较早 instant。 */
function resolveLocalInstant(local: Temporal.PlainDateTime, timeZone: string): number | undefined {
  const zoned = local.toZonedDateTime(timeZone, { disambiguation: 'earlier' })
  return zoned.toPlainDateTime().equals(local) ? zoned.epochMilliseconds : undefined
}

function localDate(epoch: number, timeZone: string): Temporal.PlainDate {
  return Temporal.Instant.fromEpochMilliseconds(epoch).toZonedDateTimeISO(timeZone).toPlainDate()
}

/** 显式 epoch 是否在四位数年范围内（整数 + 上/下界）。 */
export function isFourDigitYearInstant(epoch: number): boolean {
  return Number.isSafeInteger(epoch) && epoch >= MIN_FOUR_DIGIT_YEAR_MS && epoch <= MAX_FOUR_DIGIT_YEAR_MS
}

/** 枚举规则命中的本地时钟时间（升序墙钟顺序）。 */
function cronTimes(parsed: ParsedCronExpression): readonly Temporal.PlainTime[] {
  const times: Temporal.PlainTime[] = []
  for (const hour of parsed.hours) {
    for (const minute of parsed.minutes) times.push(Temporal.PlainTime.from({ hour, minute }))
  }
  return times
}

/** Vixie day-of-month / day-of-week 选择器：只由字段文本是否以 `*` 开头决定 AND / OR。 */
function cronDateMatch(parsed: ParsedCronExpression): (date: Temporal.PlainDate) => boolean {
  const months = new Set(parsed.months)
  const daysOfMonth = new Set(parsed.daysOfMonth)
  const daysOfWeek = new Set(parsed.daysOfWeek)
  const dayOfMonthRestricted = !parsed.dayOfMonthStar
  const dayOfWeekRestricted = !parsed.dayOfWeekStar
  return (date) => {
    if (!months.has(date.month)) return false
    const dayOfMonth = daysOfMonth.has(date.day)
    const dayOfWeek = daysOfWeek.has(date.dayOfWeek % 7)
    if (dayOfMonthRestricted && dayOfWeekRestricted) return dayOfMonth || dayOfWeek
    return dayOfMonth && dayOfWeek
  }
}

/**
 * 找严格晚于 `floor` 的第一个 cron occurrence（不越过四位数年上界）。
 *
 * 视界在 `floor` 起 400 年与上界中取较早者：窗口内没有匹配的规则视为永远不匹配。
 */
function nextCronTarget(parsed: ParsedCronExpression, timeZone: string, floor: number): number | undefined {
  const times = cronTimes(parsed)
  const matches = cronDateMatch(parsed)
  const months = new Set(parsed.months)
  const firstDate = localDate(floor, timeZone)
  let date = firstDate
  const floorTime = Temporal.Instant.fromEpochMilliseconds(floor).toZonedDateTimeISO(timeZone).toPlainTime()
  const ceiling = localDate(MAX_FOUR_DIGIT_YEAR_MS, 'UTC').add({ days: 1 })
  const horizon = date.add({ years: CRON_SEARCH_HORIZON_YEARS })
  const lastDate = Temporal.PlainDate.compare(horizon, ceiling) < 0 ? horizon : ceiling
  while (Temporal.PlainDate.compare(date, lastDate) <= 0) {
    if (!months.has(date.month)) {
      date = date.add({ months: 1 }).with({ day: 1 })
      continue
    }
    if (matches(date)) {
      for (const time of times) {
        if (date.equals(firstDate) && Temporal.PlainTime.compare(time, floorTime) < 0) continue
        const target = resolveLocalInstant(date.toPlainDateTime(time), timeZone)
        if (target === undefined) continue
        if (target > MAX_FOUR_DIGIT_YEAR_MS) return undefined
        if (target >= MIN_FOUR_DIGIT_YEAR_MS && target > floor) return target
      }
    }
    date = date.add({ days: 1 })
  }
  return undefined
}

/**
 * 找 ≤ `decision` 的最近一次 cron 到期（不早于已提交的 `savedTarget`）。
 *
 * 从决策日 +1 天倒着走：时区偏移 < 24h，日界线回拨可能让「到期本地日」晚于 UTC 决策日。
 * 提交过的目标即使在现行 tzdata 下被解析到更早，也仍然算到期（`Math.max`）。
 */
function latestCronOccurrence(
  parsed: ParsedCronExpression,
  timeZone: string,
  decision: number,
  savedTarget: number,
): number {
  const times = cronTimes(parsed)
  const matches = cronDateMatch(parsed)
  const months = new Set(parsed.months)
  let date = localDate(decision, 'UTC').add({ days: 1 })
  const floorDate = localDate(MIN_FOUR_DIGIT_YEAR_MS, timeZone)
  const horizon = date.subtract({ years: CRON_SEARCH_HORIZON_YEARS })
  const firstDate = Temporal.PlainDate.compare(horizon, floorDate) > 0 ? horizon : floorDate
  while (Temporal.PlainDate.compare(date, firstDate) >= 0) {
    if (!months.has(date.month)) {
      date = date.with({ day: 1 }).subtract({ days: 1 })
      continue
    }
    if (matches(date)) {
      // 先转一次当日最早的墙钟时间：整日都在决策点之后时直接退一天，不白转剩余时刻。
      const earliest = times.reduce<number | undefined>(
        (found, time) => found ?? resolveLocalInstant(date.toPlainDateTime(time), timeZone),
        undefined,
      )
      if (earliest !== undefined && earliest > decision) {
        date = date.subtract({ days: 1 })
        continue
      }
      for (const time of [...times].reverse()) {
        const candidate = resolveLocalInstant(date.toPlainDateTime(time), timeZone)
        if (candidate === undefined || candidate > decision || candidate < MIN_FOUR_DIGIT_YEAR_MS) continue
        return Math.max(candidate, savedTarget)
      }
    }
    date = date.subtract({ days: 1 })
  }
  return savedTarget
}

/** 把 instant 渲染成规则时区的本地日历时间（含毫秒，审计字段 `scheduled_local`）。 */
export function cronLocalTimeOf(epoch: number, timeZone: string): string {
  if (!Number.isSafeInteger(epoch)) throw cronStoredError(`cron occurrence 不是整数：${String(epoch)}`)
  return Temporal.Instant.fromEpochMilliseconds(epoch)
    .toZonedDateTimeISO(storedTimeZone(timeZone))
    .toPlainDateTime()
    .toString({ fractionalSecondDigits: 3 })
}

/**
 * 新规则的首个 occurrence：严格晚于 `now`。
 *
 * 无解规则（例如 `0 0 31 2 *`）在这里就拒绝——不能创建一个永远不会执行的定时任务；
 * 已存在规则耗尽（接近四位数年上界）同样 fail loud，由调用方决定降级或暂停。
 */
export function firstCronOccurrence(rule: CronRule, now: number): number {
  if (!Number.isSafeInteger(now) || now < 0) {
    throw cronCommandError(`cron 决策时间必须是非负整数毫秒，收到 ${JSON.stringify(now)}`)
  }
  const { parsed, timeZone } = parseStoredRule(rule)
  const next = nextCronTarget(parsed, timeZone, now)
  if (next === undefined) {
    throw cronCommandError(
      `cron 规则 ${JSON.stringify(rule.expression)}（${timeZone}）在 ${CRON_SEARCH_HORIZON_YEARS} 年视界内没有可表示的将来 occurrence`,
    )
  }
  return next
}

/**
 * 一次 cron 决策：最近一次到期 + 严格晚于决策点的下一次。
 *
 * - `committedAt` 是库里已提交的 `tasks.scheduled_at`（最早未受理到期）；
 * - `decisionAt` 是本次决策的墙上时钟（scan 的 `now`）；
 * - 迟到多周期只折叠成「最近一次」——不枚举历史、不补发风暴（契约 §4.8）。
 */
export function resolveCronOccurrence(rule: CronRule, committedAt: number, decisionAt: number): CronDecision {
  const { parsed, timeZone } = parseStoredRule(rule)
  if (!isFourDigitYearInstant(committedAt) || !Number.isSafeInteger(committedAt)) {
    throw cronStoredError(`已提交的 cron 到期不是可表示的四位数年 instant：${String(committedAt)}`)
  }
  if (!Number.isSafeInteger(decisionAt)) {
    throw cronCommandError(`cron 决策时间必须是整数毫秒，收到 ${JSON.stringify(decisionAt)}`)
  }
  if (decisionAt < committedAt) {
    throw cronStoredError(
      `cron 决策时间 ${decisionAt} 早于已提交到期 ${committedAt}（时钟回拨应由扫描层先过滤，不得重算已提交 UTC）`,
    )
  }
  const occurrenceAt = latestCronOccurrence(parsed, timeZone, decisionAt, committedAt)
  const nextScheduledAt = nextCronTarget(parsed, timeZone, decisionAt) ?? null
  return {
    occurrenceAt,
    nextScheduledAt,
    scheduledLocal: cronLocalTimeOf(occurrenceAt, timeZone),
  }
}
