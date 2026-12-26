import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseSnapshotId, snapshotsDir } from './layout.ts'
import { backupError, type BackupTrigger } from './types.ts'

/**
 * 快照目录的枚举与解析。
 *
 * **只认本包写出的目录名**（`<UTC>-v<schema>-<trigger>`）：备份根目录里用户自己放的
 * 任何东西都不会被当成快照，更不会被轮换删掉。
 */

export interface SnapshotDirEntry {
  id: string
  dir: string
  createdAt: number
  schemaVersion: number
  trigger: BackupTrigger
}

/** 按时间倒序（最新在前）。**不读 manifest**：轮换只需要目录名，读清单太贵。 */
export function listSnapshotDirs(backupDir: string): SnapshotDirEntry[] {
  let names: string[]
  try {
    names = readdirSync(snapshotsDir(backupDir), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
  const entries: SnapshotDirEntry[] = []
  for (const name of names) {
    const parsed = parseSnapshotId(name)
    if (parsed === undefined) continue
    entries.push({
      id: name,
      dir: join(snapshotsDir(backupDir), name),
      createdAt: parsed.createdAt,
      schemaVersion: parsed.schemaVersion,
      trigger: parsed.trigger,
    })
  }
  entries.sort((left, right) => (left.id < right.id ? 1 : left.id > right.id ? -1 : 0))
  return entries
}

export function resolveSnapshotDir(backupDir: string, snapshotId?: string): SnapshotDirEntry {
  const entries = listSnapshotDirs(backupDir)
  if (snapshotId === undefined) {
    const newest = entries[0]
    if (newest === undefined) {
      throw backupError('SNAPSHOT_NOT_FOUND', `没有任何快照：${snapshotsDir(backupDir)}（先跑 pnpm backup create）`)
    }
    return newest
  }
  const found = entries.find((entry) => entry.id === snapshotId)
  if (found === undefined) {
    throw backupError('SNAPSHOT_NOT_FOUND', `找不到快照 ${snapshotId}（目录 ${snapshotsDir(backupDir)}）`)
  }
  return found
}
