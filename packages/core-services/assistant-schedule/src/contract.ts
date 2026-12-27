
export type AssistantScheduleKind = 'reminder' | 'ai_task'
/** pending_confirm = AI 任务待用户在卡片上确认；done = 一次性已触发完。 */
export type AssistantScheduleStatus = 'active' | 'paused' | 'pending_confirm' | 'done' | 'deleted'
export type AssistantRepeatKind = 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly'
/** catch_up = 错过后恢复时补发一次；skip = 跳过这次。 */
export type AssistantMissedPolicy = 'catch_up' | 'skip'
export type AssistantFireStatus = 'pending_dispatch' | 'dispatching' | 'enqueued' | 'completed' | 'reconcile_required'
  | 'reminded' | 'submitted' | 'skipped' | 'failed'

export interface AssistantScheduleRule {
  repeat: AssistantRepeatKind
  /** once：触发时刻（毫秒时间戳）。 */
  at?: number
  /** 重复类：北京时间 HH:MM。 */
  time?: string
  /** weekly：1=周一 … 7=周日。 */
  weekday?: number
  /** monthly：1–31；遇小月取当月最后一天。 */
  monthDay?: number
}

type LegacyFireStatus = 'reminded' | 'submitted' | 'skipped' | 'failed'
export type DispatchScheduleView = AssistantScheduleView<AssistantFireStatus>
export interface AssistantScheduleView<Status extends AssistantFireStatus = LegacyFireStatus> {
  id: string
  kind: AssistantScheduleKind
  status: AssistantScheduleStatus
  title: string
  /** 提醒内容，或 AI 任务要晓灵做的事。 */
  body: string
  rule: AssistantScheduleRule
  /** 人话规则，如「每天 08:00」「12/10 周四 10:00」。 */
  ruleText: string
  nextAt: number | null
  push: boolean
  missedPolicy: AssistantMissedPolicy
  sourceSessionId: string | null
  resultSessionId: string | null
  lastFireAt: number | null
  lastResult: Status | null
  lastError: string | null
  createdAt: number
  updatedAt: number
  version: number
  confirmDigest?: string
}

export interface ScheduleExpectation {
  expectedVersion?: number
  expectedDigest?: string
}

type ConfirmFields = Pick<AssistantScheduleView, 'title' | 'body' | 'push' | 'sourceSessionId'> &
  { kind: string; missedPolicy: string } & ({ ruleJson: string } | { rule: AssistantScheduleRule })

export function computeScheduleConfirmDigest(value: ConfirmFields): string {
  const rule = 'ruleJson' in value ? JSON.parse(value.ruleJson) : value.rule
  const text = JSON.stringify([value.kind, value.title, value.body, normalizeAssistantRule(rule),
    value.push, value.missedPolicy, value.sourceSessionId])
  let hash = 2166136261
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export interface AssistantScheduleInboxItem {
  fireId: string
  scheduleId: string
  kind: AssistantScheduleKind
  title: string
  body: string
  occurrenceAt: number
  dueAt: number
  /** 延误超过宽限后补发的提醒（界面写「补发」）。 */
  late: boolean
  snoozeCount: number
  sourceSessionId: string | null
}

export interface AssistantScheduleListResponse<Status extends AssistantFireStatus = LegacyFireStatus> {
  available: boolean
  reason?: string
  now: number
  items: AssistantScheduleView<Status>[]
}

export interface AssistantScheduleInboxResponse {
  available: boolean
  now: number
  items: AssistantScheduleInboxItem[]
}

/** 页面表单 / RPC 新建入参。 */
export interface AssistantScheduleCreateInput {
  kind: AssistantScheduleKind
  title: string
  body?: string
  rule: AssistantScheduleRule
  push?: boolean
  missedPolicy?: AssistantMissedPolicy
  sourceSessionId?: string | null
}

export interface AssistantScheduleUpdatePatch {
  title?: string
  body?: string
  rule?: AssistantScheduleRule
  push?: boolean
  missedPolicy?: AssistantMissedPolicy
}

/** 对话内轻事件（模型不可见；网页在对应回复下画提醒卡 / 确认卡）。 */
export const ASSISTANT_SCHEDULE_NOTICE_RECORD_TYPE = 'plugin:personal/schedule-notice' as const
export type AssistantScheduleNoticeKind = 'created' | 'proposed' | 'updated' | 'cancelled'
export interface AssistantScheduleNoticePayload {
  kind: AssistantScheduleNoticeKind
  turn: number | null
  schedule: DispatchScheduleView
  createdAt: number
}

/** 结果对话的会话设置键：值 = 规则 id（费用页据此把这些对话的花费归到「定时任务」）。 */
export const ASSISTANT_SCHEDULE_SESSION_SETTING_KEY = 'assistant.schedule_id'

export const ASSISTANT_SCHEDULE_TOOL_NAMES = [
  'create_reminder',
  'propose_scheduled_task',
  'list_schedules',
  'update_schedule',
  'cancel_schedule',
] as const

// ───────────────────────── 北京时间工具 ─────────────────────────

export const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const WEEKDAY_TEXT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

export interface BeijingParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  /** 0=周日 … 6=周六 */
  weekday: number
  /** 北京时间自然日序号（自 1970-01-01 起）。 */
  dayIndex: number
}

export function beijingParts(ms: number): BeijingParts {
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
    dayIndex: Math.floor((ms + BEIJING_OFFSET_MS) / DAY_MS),
  }
}

/** 北京时间的年月日时分 → 毫秒时间戳。 */
export function beijingToMs(year: number, month: number, day: number, hour: number, minute: number): number {
  return Date.UTC(year, month - 1, day, hour, minute) - BEIJING_OFFSET_MS
}

export function parseHhMm(value: unknown): { hour: number; minute: number } | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  if (hour > 23 || minute > 59) return null
  return { hour, minute }
}

/** 「YYYY-MM-DD HH:MM」（北京时间）→ 毫秒；格式不对返回 null。 */
export function parseBeijingDateTime(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return null
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number]
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null
  const ms = beijingToMs(year, month, day, hour, minute)
  const back = beijingParts(ms)
  if (back.month !== month || back.day !== day) return null
  return ms
}

const pad2 = (value: number): string => String(value).padStart(2, '0')

export function formatHhMm(ms: number): string {
  const parts = beijingParts(ms)
  return `${pad2(parts.hour)}:${pad2(parts.minute)}`
}

/** 「今天 10:00」「明天 10:00」「12/10 周四 10:00」「2027/1/3 周日 10:00」。 */
export function formatBeijingDateTime(ms: number, nowMs: number): string {
  const target = beijingParts(ms)
  const now = beijingParts(nowMs)
  const time = `${pad2(target.hour)}:${pad2(target.minute)}`
  const diff = target.dayIndex - now.dayIndex
  if (diff === 0) return `今天 ${time}`
  if (diff === 1) return `明天 ${time}`
  if (diff === -1) return `昨天 ${time}`
  const date = target.year === now.year ? `${target.month}/${target.day}` : `${target.year}/${target.month}/${target.day}`
  return `${date} ${WEEKDAY_TEXT[target.weekday]} ${time}`
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/** 规则校验；合法返回 null，否则返回人话原因。 */
export function validateAssistantRule(rule: unknown): string | null {
  if (rule === null || typeof rule !== 'object') return '缺少时间规则'
  const value = rule as AssistantScheduleRule
  switch (value.repeat) {
    case 'once':
      return typeof value.at === 'number' && Number.isFinite(value.at) && value.at > 0 ? null : '一次性提醒需要具体时间'
    case 'daily':
    case 'weekdays':
      return parseHhMm(value.time) === null ? '时间要写成 HH:MM（北京时间）' : null
    case 'weekly':
      if (parseHhMm(value.time) === null) return '时间要写成 HH:MM（北京时间）'
      return Number.isInteger(value.weekday) && value.weekday! >= 1 && value.weekday! <= 7 ? null : '每周要指定周几（1=周一 … 7=周日）'
    case 'monthly':
      if (parseHhMm(value.time) === null) return '时间要写成 HH:MM（北京时间）'
      return Number.isInteger(value.monthDay) && value.monthDay! >= 1 && value.monthDay! <= 31 ? null : '每月要指定几号（1–31）'
    default:
      return '重复方式只能是 一次 / 每天 / 工作日 / 每周 / 每月'
  }
}

/** 只保留规则需要的字段（落库与比较用）。 */
export function normalizeAssistantRule(rule: AssistantScheduleRule): AssistantScheduleRule {
  switch (rule.repeat) {
    case 'once':
      return { repeat: 'once', at: rule.at! }
    case 'daily':
    case 'weekdays':
      return { repeat: rule.repeat, time: formatTime(rule.time) }
    case 'weekly':
      return { repeat: 'weekly', time: formatTime(rule.time), weekday: rule.weekday! }
    case 'monthly':
      return { repeat: 'monthly', time: formatTime(rule.time), monthDay: rule.monthDay! }
  }
}

function formatTime(value: unknown): string {
  const parsed = parseHhMm(value)!
  return `${pad2(parsed.hour)}:${pad2(parsed.minute)}`
}

/**
 * 严格晚于 `afterMs` 的下一次触发时刻；一次性已过 / 规则非法返回 null。
 */
export function nextAssistantOccurrence(rule: AssistantScheduleRule, afterMs: number): number | null {
  if (validateAssistantRule(rule) !== null) return null
  if (rule.repeat === 'once') return rule.at! > afterMs ? rule.at! : null
  const { hour, minute } = parseHhMm(rule.time)!
  const startDay = beijingParts(afterMs).dayIndex
  for (let dayIndex = startDay; dayIndex <= startDay + 400; dayIndex += 1) {
    const dayStart = new Date(dayIndex * DAY_MS)
    const year = dayStart.getUTCFullYear()
    const month = dayStart.getUTCMonth() + 1
    const day = dayStart.getUTCDate()
    const weekday = dayStart.getUTCDay()
    const candidate = beijingToMs(year, month, day, hour, minute)
    if (candidate <= afterMs) continue
    if (rule.repeat === 'weekdays' && (weekday === 0 || weekday === 6)) continue
    if (rule.repeat === 'weekly' && weekday !== rule.weekday! % 7) continue
    if (rule.repeat === 'monthly' && day !== Math.min(rule.monthDay!, daysInMonth(year, month))) continue
    return candidate
  }
  return null
}

/** 人话规则：「每天 08:00」「工作日 08:00」「每周一 08:00」「每月 15 号 08:00」「12/10 周四 10:00」。 */
export function describeAssistantRule(rule: AssistantScheduleRule, nowMs: number): string {
  switch (rule.repeat) {
    case 'once':
      return typeof rule.at === 'number' ? formatBeijingDateTime(rule.at, nowMs) : '一次'
    case 'daily':
      return `每天 ${rule.time ?? ''}`.trim()
    case 'weekdays':
      return `工作日 ${rule.time ?? ''}`.trim()
    case 'weekly':
      return `每${WEEKDAY_TEXT[(rule.weekday ?? 1) % 7]} ${rule.time ?? ''}`.trim()
    case 'monthly':
      return `每月 ${rule.monthDay ?? 1} 号 ${rule.time ?? ''}`.trim()
  }
}
