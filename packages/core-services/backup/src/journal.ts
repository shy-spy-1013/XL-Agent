import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  drillLogPath,
  eventsPath,
  failurePath,
  snapshotsDir,
} from './layout.ts'
import type { BackupEvent, BackupFailure, DrillLogEntry } from './types.ts'

/**
 * 备份目录里的三份「日志面」：
 * - `failure.json`：**当前未解决**的失败（成功一次即清除）——`pnpm backup status` 一眼可见；
 * - `events.jsonl`：追加式事件流（快照 / 轮换 / 失败），只追加不覆盖；
 * - `drill-log.jsonl`：追加式演练记录（每次 drill 一行，历史不可改写）。
 *
 * 为什么不用一个文件装完：失败是「状态」（会被解决），事件与演练是「历史」（永不清空），
 * 混在一起会让「清掉失败标记」等于删历史。
 */

export function ensureBackupDirs(backupDir: string): void {
  // P3-11：备份目录里是用户数据的完整副本，目录 0700 / 文件 0600。
  mkdirSync(snapshotsDir(backupDir), { recursive: true, mode: 0o700 })
  for (const dir of [backupDir, snapshotsDir(backupDir)]) {
    try {
      chmodSync(dir, 0o700)
    } catch {
      // 权限改不动不阻断快照（例如目录挂在忽略 chmod 的文件系统上）。
    }
  }
}

export function appendJsonLine(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  appendFileSync(path, `${JSON.stringify(value)}\n`, { encoding: 'utf8', mode: 0o600 })
}

function readLines(path: string): string[] {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

export function readJsonLines<T>(path: string): T[] {
  const result: T[] = []
  for (const line of readLines(path)) {
    try {
      result.push(JSON.parse(line) as T)
    } catch {
      // 历史文件里的一行坏数据不该让 status 整个失败；跳过并如实少报这一行。
    }
  }
  return result
}

export function readLastJsonLine<T>(path: string): T | undefined {
  const lines = readLines(path)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]
    if (line === undefined) continue
    try {
      return JSON.parse(line) as T
    } catch {
      continue
    }
  }
  return undefined
}

export function appendEvent(backupDir: string, event: BackupEvent): void {
  appendJsonLine(eventsPath(backupDir), event)
}

export function lastEvent(backupDir: string): BackupEvent | undefined {
  return readLastJsonLine<BackupEvent>(eventsPath(backupDir))
}

export function writeFailure(backupDir: string, failure: BackupFailure): void {
  mkdirSync(backupDir, { recursive: true })
  const path = failurePath(backupDir)
  const temp = `${path}.tmp`
  writeFileSync(temp, `${JSON.stringify(failure, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, path)
}

export function readFailure(backupDir: string): BackupFailure | undefined {
  const path = failurePath(backupDir)
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as BackupFailure
  } catch {
    return {
      at: 0,
      trigger: 'scheduler',
      phase: 'read-failure',
      message: `failure.json 无法解析：${path}`,
    }
  }
}

export function clearFailure(backupDir: string): void {
  rmSync(failurePath(backupDir), { force: true })
}

export function appendDrillLog(backupDir: string, entry: DrillLogEntry): void {
  appendJsonLine(drillLogPath(backupDir), entry)
}

export function lastDrillLog(backupDir: string): DrillLogEntry | undefined {
  return readLastJsonLine<DrillLogEntry>(drillLogPath(backupDir))
}
