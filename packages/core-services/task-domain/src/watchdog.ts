
import { createHash } from 'node:crypto'

export const WATCHDOG_TRIGGER_KINDS = ['ACTIVE_INTERVAL', 'DAILY', 'COMPLETION'] as const
export type WatchdogTriggerKind = (typeof WATCHDOG_TRIGGER_KINDS)[number]

export const WATCHDOG_TRIGGER_STATUSES = ['PENDING', 'RUNNING', 'DONE', 'FAILED'] as const
export type WatchdogTriggerStatus = (typeof WATCHDOG_TRIGGER_STATUSES)[number]

export const WATCHDOG_SEVERITIES = ['NORMAL', 'HIGH'] as const
export type WatchdogSeverity = (typeof WATCHDOG_SEVERITIES)[number]

export const WATCHDOG_RULE_IDS = [
  'task.completed.step_mismatch',
  'task.completed.verifier_mismatch',
  'task.completed.artifact_missing',
  'run.unknown',
  'run.convergence_loop',
  'side_effect.unresolved',
  'notification.completion_missing',
  'notification.generated_stuck',
  'notification.failed',
  'notification.repair_failed',
  'system.backup_failed',
  'system.health_failed',
  'memory.maintenance',
  'watchdog.trigger.failed',
] as const
export type WatchdogRuleId = (typeof WATCHDOG_RULE_IDS)[number]

/** 自动修复只批准这一个动作（冻结契约 §6）。 */
export const WATCHDOG_REPAIR_NOTIFICATION_GENERATED = 'notification.repair_generated' as const
export type WatchdogRepairActionId = typeof WATCHDOG_REPAIR_NOTIFICATION_GENERATED

export const WATCHDOG_REPAIR_STATUSES = ['INITIATED', 'EXECUTED', 'VERIFIED', 'FAILED', 'SKIPPED'] as const
export type WatchdogRepairStatus = (typeof WATCHDOG_REPAIR_STATUSES)[number]

/** 深读结论；NOT_RUN = 缺证据，BLOCKED = 模型 / 预算不可用。 */
export const WATCHDOG_MODEL_VERDICTS = ['CONFIRMED', 'DISMISSED', 'INCONCLUSIVE', 'NOT_RUN', 'BLOCKED'] as const
export type WatchdogModelVerdict = (typeof WATCHDOG_MODEL_VERDICTS)[number]

/** 每次触发最多 3 个深读调用；报告里最多保留这些记录。 */
export const WATCHDOG_MAX_MODEL_CALLS_PER_TRIGGER = 3
export const WATCHDOG_MAX_FINDINGS_PER_REPORT = 20
export const WATCHDOG_MAX_REPAIRS_PER_REPORT = 10

/** ACTIVE_INTERVAL 的固定周期（冻结契约 §4.2）。 */
export const WATCHDOG_ACTIVE_INTERVAL_MS = 5 * 60_000
/** 每日公共扫描的本地时刻（03:00）。 */
export const WATCHDOG_DAILY_HOUR = 3
/** `session_settings` 的全局时区键（首次取系统时区并持久化）。 */
export const WATCHDOG_TIME_ZONE_SESSION = '__global__'
export const WATCHDOG_TIME_ZONE_KEY = 'watchdog.time_zone'

export interface WatchdogFindingRepair {
  action_id: WatchdogRepairActionId
  notification_id: string
}

export interface WatchdogFinding {
  finding_id: string
  rule_id: WatchdogRuleId
  severity: WatchdogSeverity
  requires_action: boolean
  summary: string
  /**
   * 稳定原记录引用：`TASK:<id>` / `STEP:<id>` / `RUN:<id>` / `NOTIFICATION:<id>` /
   * `OCCURRENCE:<key>` / `SYSTEM:<name>`。只允许这些命名空间进入模型深读。
   */
  evidence_refs: string[]
  /** 仅 `notification.generated_stuck` 且非预算抑制时才出现的受批准修复。 */
  repair?: WatchdogFindingRepair
}

export interface WatchdogModelCallRecord {
  call_id: string
  finding_id: string
  provider: string
  model: string
  verdict: WatchdogModelVerdict
  rationale: string
  evidence_refs: string[]
  /** 本地已脱敏摘录 + 原证据的哈希引用（原文不离开本机）。 */
  evidence_hashes: Array<{ ref: string; sha256: string }>
  artifact_ref: string | null
  /** 本地 0600 证据文件（相对证据根）。 */
  evidence_artifact_ref: string | null
  usage_ledger_call_id: string | null
  input_tokens: number
  output_tokens: number
  cached_tokens: number
  reasoning_tokens: number
  cost_reporting: 'exact' | 'estimated' | 'unavailable' | null
  reason: string | null
}

export interface WatchdogRepairTransition {
  status: WatchdogRepairStatus
  at: number
}

export interface WatchdogRepairRecord {
  repair_id: string
  finding_id: string
  action_id: WatchdogRepairActionId
  status: WatchdogRepairStatus
  notification_id: string | null
  transitions: WatchdogRepairTransition[]
  evidence_refs: string[]
}

/** 规则 → severity / requires_action 的固定映射（没有调用方可配置的口子）。 */
export function rulePolicyOf(ruleId: WatchdogRuleId): { severity: WatchdogSeverity; requiresAction: boolean } {
  switch (ruleId) {
    case 'notification.generated_stuck':
      // 可自动修复的遗留投递：默认静默；修复失败才升级成需要人处理。
      return { severity: 'NORMAL', requiresAction: false }
    case 'memory.maintenance':
      return { severity: 'NORMAL', requiresAction: false }
    default:
      return { severity: 'HIGH', requiresAction: true }
  }
}

export function severityOfFindings(findings: readonly WatchdogFinding[]): WatchdogSeverity {
  return findings.some((finding) => finding.severity === 'HIGH') ? 'HIGH' : 'NORMAL'
}

export function requiresActionOfFindings(findings: readonly WatchdogFinding[]): boolean {
  return findings.some((finding) => finding.requires_action)
}

/** `sha256(rule_id, primary_source_ref)`：同一规约 + 同一原记录 = 同一开放 incident。 */
export function watchdogIncidentKeyOf(ruleId: string, primarySourceRef: string): string {
  return createHash('sha256').update(`${ruleId}\u0000${primarySourceRef}`, 'utf8').digest('hex')
}

export function watchdogFindingIdOf(ruleId: string, primarySourceRef: string): string {
  return `finding:${ruleId}:${watchdogIncidentKeyOf(ruleId, primarySourceRef).slice(0, 16)}`
}

/** 触发 ID 稳定派生：同一应触发时刻 / 同一领域事件跨重启只允许一条。 */
export function watchdogTriggerIdOf(
  kind: WatchdogTriggerKind,
  identity: { scheduledAt?: number; sourceEventId?: string },
): string {
  if (kind === 'COMPLETION') {
    const eventId = identity.sourceEventId ?? ''
    if (eventId.length === 0) throw new Error('COMPLETION 触发必须提供 sourceEventId')
    return `watchdog:COMPLETION:${eventId}`
  }
  if (identity.scheduledAt === undefined || !Number.isInteger(identity.scheduledAt)) {
    throw new Error(`${kind} 触发必须提供整数 scheduledAt`)
  }
  return `watchdog:${kind}:${identity.scheduledAt}`
}

/**
 * 合并 finding：`finding_id` 相同则更新（保留原顺序），新增只追加；
 * 上限之外丢弃最旧的，避免报告 JSON 无界增长。
 */
export function mergeWatchdogFindings(
  existing: readonly WatchdogFinding[],
  incoming: readonly WatchdogFinding[],
  max = WATCHDOG_MAX_FINDINGS_PER_REPORT,
): WatchdogFinding[] {
  const merged = [...existing]
  for (const finding of incoming) {
    const index = merged.findIndex((entry) => entry.finding_id === finding.finding_id)
    if (index >= 0) merged[index] = finding
    else merged.push(finding)
  }
  return merged.slice(Math.max(0, merged.length - Math.max(1, max)))
}

// ───────────────────────── 每日 03:00（IANA 时区） ─────────────────────────

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function zonedPartsOf(epochMs: number, timeZone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = formatter.formatToParts(new Date(epochMs))
  const value = (type: string): number => {
    const part = parts.find((entry) => entry.type === type)
    return part === undefined ? 0 : Number(part.value)
  }
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute'),
    second: value('second'),
  }
}

/** 指定 IANA 时区下的日期键（`YYYY-MM-DD`）；整理运行按它分派日 / 周 / 月。 */
export function zonedDateKey(epochMs: number, timeZone: string): string {
  const parts = zonedPartsOf(epochMs, timeZone)
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

/** 把「本地日历字段按 UTC 解释」的毫秒数换算成真实 epoch（DST 安全的两轮修正）。 */
function civilToEpoch(civilUtcMs: number, timeZone: string): number {
  const offsetAt = (epoch: number): number => {
    const parts = zonedPartsOf(epoch, timeZone)
    const asUtc = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    )
    return asUtc - Math.floor(epoch / 1000) * 1000
  }
  let guess = civilUtcMs - offsetAt(civilUtcMs)
  guess = civilUtcMs - offsetAt(guess)
  return guess
}

/** 指定时区某天的本地时刻（默认 03:00）→ epoch；`civilDayMs` 取该日本地日期。 */
function dailyAtForCivilDay(
  civilDayMs: number,
  timeZone: string,
  hour: number,
  minute: number,
): number {
  return civilToEpoch(civilDayMs + hour * 3_600_000 + minute * 60_000, timeZone)
}

function utcMidnightOfZonedDay(epochMs: number, timeZone: string): number {
  const parts = zonedPartsOf(epochMs, timeZone)
  return Date.UTC(parts.year, parts.month - 1, parts.day)
}

/** 下一次每日扫描时刻（严格大于 `now`）。 */
export function nextDailyAt(
  now: number,
  timeZone: string,
  hour = WATCHDOG_DAILY_HOUR,
  minute = 0,
): number {
  const day = utcMidnightOfZonedDay(now, timeZone)
  let candidate = dailyAtForCivilDay(day, timeZone, hour, minute)
  if (candidate <= now) {
    candidate = dailyAtForCivilDay(day + 24 * 3_600_000, timeZone, hour, minute)
  }
  return candidate
}

/** 最近一次已经过去的每日扫描时刻（含此刻；用于启动补扫，不丢今天的 03:00）。 */
export function latestDailyAt(
  now: number,
  timeZone: string,
  hour = WATCHDOG_DAILY_HOUR,
  minute = 0,
): number {
  const day = utcMidnightOfZonedDay(now, timeZone)
  const today = dailyAtForCivilDay(day, timeZone, hour, minute)
  if (today <= now) return today
  return dailyAtForCivilDay(day - 24 * 3_600_000, timeZone, hour, minute)
}

/** 时区合法性（写入口用；无效 IANA 名不能让调度器静默失效）。 */
export function isValidTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim()
  if (trimmed.length === 0) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed })
    return true
  } catch {
    return false
  }
}

/** 摘要 / 标题有界单行（不负责秘密脱敏——那一步在组合根 / 模型端口）。 */
export function boundedWatchdogText(value: unknown, maxChars = 280): string {
  const text = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}
