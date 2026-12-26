import type { SnapshotDirEntry } from './snapshots.ts'
import { backupError, type RetentionPolicy } from './types.ts'

/**
 * 集中管理的备份两档保留规则与每日快照锚点常量：
 * - 最近 24 小时内的快照全部保留；
 * - 更早的按本地自然日每天保留最晚 1 份，共保留 30 天；
 * - 每日 03:00 本地时间作为「每日至少一份」的兜底锚点。
 */
export const DEFAULT_RETENTION_RECENT_WINDOW_MS = 24 * 60 * 60 * 1000
export const DEFAULT_RETENTION_DAILY_DAYS = 30
export const DEFAULT_RETENTION = DEFAULT_RETENTION_DAILY_DAYS
export const DEFAULT_DAILY_ANCHOR_HOUR = 3

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** 保留天数 / 份数：必须是 ≥1 的整数（0 会清空所有快照，负数和小数非法）。 */
export function assertRetention(value: number, name = 'retention'): void {
  if (!Number.isInteger(value) || value < 1) {
    throw backupError('BACKUP_OPTION_INVALID', `${name} 必须是 ≥1 的整数，收到 ${String(value)}`)
  }
}

/** 时间窗口：必须是有限正数。 */
export function assertPositiveNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw backupError('BACKUP_OPTION_INVALID', `${name} 必须是有限正数，收到 ${String(value)}`)
  }
}

/** 每日锚点小时数：必须是 0..23 的整数。 */
export function assertDailyAnchorHour(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 23) {
    throw backupError('BACKUP_OPTION_INVALID', `dailyAnchorHour 必须是 0..23 的整数，收到 ${String(value)}`)
  }
}

/** 把时间戳映射为本地自然日序号（DST 安全的无闰秒整数天）。 */
export function localDayIndex(epochMs: number): number {
  const date = new Date(epochMs)
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / MS_PER_DAY)
}

/** 返回不晚于 `nowMs` 的最近一次本地 `anchorHour:00:00.000` 锚点时刻。 */
export function latestDailyAnchorMs(nowMs: number, anchorHour = DEFAULT_DAILY_ANCHOR_HOUR): number {
  const date = new Date(nowMs)
  const todayAnchor = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    anchorHour,
    0,
    0,
    0,
  ).getTime()
  if (todayAnchor <= nowMs) return todayAnchor
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - 1,
    anchorHour,
    0,
    0,
    0,
  ).getTime()
}

/**
 * 按两档保留规则划分保留与清理集合（输入 `entries` 已按时间倒序，最新在前）。
 *
 * - 窗口内（`createdAt >= nowMs - recentWindowMs`）全部保留，并占用其所属自然日的「每日最晚」名额；
 * - 更早的快照只在 `[todayIdx - dailyDays, todayIdx]` 范围内、且该自然日尚未保留过更新一份时保留；
 * - 其余全部进入 `removed`。
 */
export function selectSnapshotsToPrune(
  entries: readonly SnapshotDirEntry[],
  nowMs: number,
  policy: RetentionPolicy,
): { kept: SnapshotDirEntry[]; removed: SnapshotDirEntry[] } {
  const recentCutoff = nowMs - policy.recentWindowMs
  const todayIdx = localDayIndex(nowMs)
  const minDayIdx = todayIdx - policy.dailyDays
  const seenDays = new Set<number>()
  const kept: SnapshotDirEntry[] = []
  const removed: SnapshotDirEntry[] = []

  for (const entry of entries) {
    const dayIdx = localDayIndex(entry.createdAt)
    if (entry.createdAt >= recentCutoff) {
      kept.push(entry)
      seenDays.add(dayIdx)
      continue
    }
    if (dayIdx >= minDayIdx && !seenDays.has(dayIdx)) {
      kept.push(entry)
      seenDays.add(dayIdx)
      continue
    }
    removed.push(entry)
  }

  return { kept, removed }
}
