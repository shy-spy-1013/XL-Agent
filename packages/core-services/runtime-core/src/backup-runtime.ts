import { createHash } from 'node:crypto'
import {
  BackupManager,
  BackupScheduler,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_PRE_MIGRATION_MIN_INTERVAL_MS,
  DEFAULT_RETENTION,
  DEFAULT_THROTTLE_MS,
  startBackupScheduler,
  type BackupManagerOptions,
  type ComboSnapshot,
  type ExtraDatabaseSpec,
} from '@personal/backup'
import { DEFAULT_WORKSPACE_ROOT, SCHEMA_VERSION } from '@personal/persistence'
import { formatComposition, type CompositionReport } from './dump.ts'

export interface BackupRuntimeOptions {
  dbPath: string
  /** 备份根目录；缺省 = 库文件同目录下的 `backups/`。 */
  backupDir?: string
  /** 工作区产物目录；缺省 `~/.agent_engine/workspace`。 */
  workspaceDir?: string
  extraDirs?: BackupManagerOptions['extraDirs']
  /** 额外纳入一致性快照的同级 SQLite 库（缺省 = personal-memory.db + assistant-episodes.db）。 */
  extraDatabases?: ReadonlyArray<ExtraDatabaseSpec>
  /** 轮询间隔（默认 60s）。 */
  intervalMs?: number
  /** 写入节流（默认 10min）。 */
  throttleMs?: number
  /** 保留天数（默认 30 天）。 */
  retention?: number
  /** 两档保留第一档：最近窗口（默认 24 小时全部保留）。 */
  recentWindowMs?: number
  /** 两档保留第二档：每日最晚 1 份保留天数（默认 30 天）。 */
  dailyDays?: number
  /** 每日兜底锚点小时（默认 3 = 本地时间 03:00）。 */
  dailyAnchorHour?: number
  comboSnapshot?: () => ComboSnapshot | undefined
  now?: () => number
  log?: (line: string) => void
}

export interface BackupRuntime {
  manager: BackupManager
  scheduler: BackupScheduler
  stop(): void
}

/** 报警出口：入口层的 stderr（引擎日志即进程日志），失败标记与事件日志由库自己写。 */
function alertSink(prefix: string): (line: string) => void {
  return (line) => process.stderr.write(`${prefix}${line}\n`)
}

export function createBackupManager(options: BackupRuntimeOptions): BackupManager {
  const log = alertSink('backup: ')
  return new BackupManager({
    dbPath: options.dbPath,
    ...(options.backupDir === undefined ? {} : { backupDir: options.backupDir }),
    workspaceDir: options.workspaceDir ?? DEFAULT_WORKSPACE_ROOT,
    ...(options.extraDirs === undefined ? {} : { extraDirs: options.extraDirs }),
    ...(options.extraDatabases === undefined ? {} : { extraDatabases: options.extraDatabases }),
    ...(options.dailyDays === undefined
      ? { retention: options.retention ?? DEFAULT_RETENTION }
      : { dailyDays: options.dailyDays }),
    ...(options.recentWindowMs === undefined ? {} : { recentWindowMs: options.recentWindowMs }),
    ...(options.dailyAnchorHour === undefined ? {} : { dailyAnchorHour: options.dailyAnchorHour }),
    throttleMs: options.throttleMs ?? DEFAULT_THROTTLE_MS,
    preMigrationMinIntervalMs: DEFAULT_PRE_MIGRATION_MIN_INTERVAL_MS,
    // 版本断言回调注入：备份包不 import persistence（依赖方向单向）。
    engineSchemaVersion: () => SCHEMA_VERSION,
    ...(options.comboSnapshot === undefined ? {} : { comboSnapshot: options.comboSnapshot }),
    ...(options.now === undefined ? {} : { now: options.now }),
    onAlert: (alert) => log(`[${alert.source}/${alert.phase}] ${alert.message}`),
  })
}

export function compositionComboSnapshot(
  profile: string,
  report: () => CompositionReport,
  compositionSnapshotId?: () => string | null | undefined,
): () => ComboSnapshot {
  return () => {
    const current = report()
    const dump = formatComposition(current)
    const snapshotId = compositionSnapshotId?.()
    return {
      profile,
      rows: current.entries.length,
      hash: createHash('sha256').update(dump, 'utf8').digest('hex'),
      dump,
      ...(typeof snapshotId === 'string' && snapshotId.length > 0 ? { composition_snapshot_id: snapshotId } : {}),
    }
  }
}

export function startBackupRuntime(options: BackupRuntimeOptions): BackupRuntime {
  const manager = createBackupManager(options)
  const scheduler = startBackupScheduler({
    manager,
    intervalMs: options.intervalMs ?? DEFAULT_POLL_INTERVAL_MS,
    ...(options.now === undefined ? {} : { now: options.now }),
    onError: (error) => {
      process.stderr.write(`backup: 调度轮询异常：${error instanceof Error ? error.message : String(error)}\n`)
    },
  })
  return {
    manager,
    scheduler,
    stop: () => scheduler.stop(),
  }
}
