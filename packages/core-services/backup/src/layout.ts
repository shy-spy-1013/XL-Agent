import { dirname, join } from 'node:path'
import type { BackupTrigger } from './types.ts'

/**
 * 备份目录布局（任务卡 §3）：`<backupDir>/snapshots/<snapshot_id>/`。
 *
 * `snapshot_id = <UTC时间戳>-<schema_version>-<触发类型>`。
 * 时间戳取 `YYYYMMDDTHHMMSSmmmZ`（毫秒 3 位）——**字符串序 = 时间序**，
 * 保留轮换不必读 manifest 就能排出「最旧」；毫秒位是给测试与连续触发留的唯一性，
 * 不是格式洁癖：同秒内两次快照若撞名会覆盖，那是数据事故。
 */

export const SNAPSHOTS_DIRNAME = 'snapshots'
export const MANIFEST_FILENAME = 'manifest.json'
export const FAILURE_FILENAME = 'failure.json'
export const EVENTS_FILENAME = 'events.jsonl'
export const DRILL_LOG_FILENAME = 'drill-log.jsonl'
export const SNAPSHOT_DB_FILENAME = 'engine.db'
export const SNAPSHOT_PERSONAL_MEMORY_DB_FILENAME = 'personal-memory.db'
export const SNAPSHOT_ASSISTANT_EPISODES_DB_FILENAME = 'assistant-episodes.db'
export const SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME = 'assistant-skills.db'
export const SNAPSHOT_ASSISTANT_CALENDAR_DB_FILENAME = 'assistant-calendar.db'
export const DEFAULT_EXTRA_DB_FILENAMES = [
  SNAPSHOT_PERSONAL_MEMORY_DB_FILENAME,
  SNAPSHOT_ASSISTANT_EPISODES_DB_FILENAME,
] as const
export const SNAPSHOT_FILES_DIRNAME = 'files'
export const SNAPSHOT_COMBO_FILENAME = 'combo.txt'

/** 默认伴生库路径：与 `engine.db` 同目录的个人记忆库与助手事件卡库。 */
export function defaultExtraDatabases(dbPath: string): ReadonlyArray<{ name: string; path: string }> {
  if (!dbPath || dbPath === ':memory:') return []
  const dir = dirname(dbPath)
  return DEFAULT_EXTRA_DB_FILENAMES.map((name) => ({
    name,
    path: join(dir, name),
  }))
}

/** 默认备份根：与库文件同目录下的 `backups/`（生产即 `~/.agent_engine/backups/`）。 */
export function defaultBackupDir(dbPath: string): string {
  return join(dirname(dbPath), 'backups')
}

export function snapshotsDir(backupDir: string): string {
  return join(backupDir, SNAPSHOTS_DIRNAME)
}

export function snapshotDir(backupDir: string, snapshotId: string): string {
  return join(snapshotsDir(backupDir), snapshotId)
}

export function failurePath(backupDir: string): string {
  return join(backupDir, FAILURE_FILENAME)
}

export function eventsPath(backupDir: string): string {
  return join(backupDir, EVENTS_FILENAME)
}

export function drillLogPath(backupDir: string): string {
  return join(backupDir, DRILL_LOG_FILENAME)
}

const pad = (value: number, width: number): string => String(value).padStart(width, '0')

/** UTC 时间戳 `YYYYMMDDTHHMMSSmmmZ`（固定宽度，可按字符串排序）。 */
export function utcStamp(epochMs: number): string {
  const date = new Date(epochMs)
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1, 2)}${pad(date.getUTCDate(), 2)}`
    + `T${pad(date.getUTCHours(), 2)}${pad(date.getUTCMinutes(), 2)}${pad(date.getUTCSeconds(), 2)}${pad(date.getUTCMilliseconds(), 3)}Z`
}

const TRIGGERS: readonly BackupTrigger[] = ['write', 'manual', 'pre-migration', 'daily']
const SNAPSHOT_ID_RE = /^(\d{8}T\d{9}Z)-v(\d+)-(write|manual|pre-migration|daily)(?:-(\d+))?$/u

export function buildSnapshotId(createdAt: number, schemaVersion: number, trigger: BackupTrigger): string {
  return `${utcStamp(createdAt)}-v${schemaVersion}-${trigger}`
}

export interface ParsedSnapshotId {
  createdAt: number
  schemaVersion: number
  trigger: BackupTrigger
  duplicate: number
}

/**
 * 解析快照目录名。**只接受本包自己写出的形状**——备份目录里多出来的任何目录
 * （用户手工放的东西、`.tmp-*` 半成品）都不会被轮换逻辑删除。
 */
export function parseSnapshotId(value: string): ParsedSnapshotId | undefined {
  const match = SNAPSHOT_ID_RE.exec(value)
  if (match === null) return undefined
  const stamp = match[1] as string
  const schemaVersion = Number(match[2])
  const trigger = match[3] as BackupTrigger
  if (!TRIGGERS.includes(trigger) || !Number.isInteger(schemaVersion)) return undefined
  const year = Number(stamp.slice(0, 4))
  const month = Number(stamp.slice(4, 6))
  const day = Number(stamp.slice(6, 8))
  const hour = Number(stamp.slice(9, 11))
  const minute = Number(stamp.slice(11, 13))
  const second = Number(stamp.slice(13, 15))
  const millis = Number(stamp.slice(15, 18))
  const createdAt = Date.UTC(year, month - 1, day, hour, minute, second, millis)
  if (!Number.isFinite(createdAt) || Number.isNaN(createdAt)) return undefined
  return {
    createdAt,
    schemaVersion,
    trigger,
    duplicate: match[4] === undefined ? 0 : Number(match[4]),
  }
}

/** 快照目录下文件的相对路径一律用 POSIX 分隔符存进 manifest（跨平台清单可读）。 */
export function toPosixPath(value: string): string {
  return value.split('\\').join('/')
}
