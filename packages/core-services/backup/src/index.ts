
export {
  BackupManager,
  DEFAULT_DAILY_ANCHOR_HOUR,
  DEFAULT_PRE_MIGRATION_MIN_INTERVAL_MS,
  DEFAULT_RETENTION,
  DEFAULT_RETENTION_DAILY_DAYS,
  DEFAULT_RETENTION_RECENT_WINDOW_MS,
  DEFAULT_THROTTLE_MS,
  maybePreMigrationSnapshot,
  type BackupHooks,
  type BackupManagerOptions,
  type CreateSnapshotInput,
  type DrillInput,
  type MaybeSnapshotInput,
  type PreMigrationSnapshotOptions,
  type RestoreInput,
} from './manager.ts'

export {
  assertDailyAnchorHour,
  assertPositiveNumber,
  assertRetention,
  latestDailyAnchorMs,
  localDayIndex,
  selectSnapshotsToPrune,
} from './retention.ts'

export {
  BackupScheduler,
  DEFAULT_POLL_INTERVAL_MS,
  startBackupScheduler,
  type BackupSchedulerOptions,
} from './scheduler.ts'

export { runDrill, type DrillOptions } from './drill.ts'

export { collectArchiveEntries, writeTarGz, type ArchiveEntry } from './archive.ts'

export {
  extraDbPathsOf,
  parseManifest,
  readManifest,
  verifySnapshot,
  writeManifest,
} from './manifest.ts'

export {
  DEFAULT_EXTRA_DB_FILENAMES,
  SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME,
  SNAPSHOT_ASSISTANT_CALENDAR_DB_FILENAME,
  SNAPSHOT_ASSISTANT_EPISODES_DB_FILENAME,
  SNAPSHOT_COMBO_FILENAME,
  SNAPSHOT_DB_FILENAME,
  SNAPSHOT_PERSONAL_MEMORY_DB_FILENAME,
  buildSnapshotId,
  defaultBackupDir,
  defaultExtraDatabases,
  drillLogPath,
  eventsPath,
  failurePath,
  parseSnapshotId,
  snapshotDir,
  snapshotsDir,
  utcStamp,
  type ParsedSnapshotId,
} from './layout.ts'

export { listSnapshotDirs, resolveSnapshotDir, type SnapshotDirEntry } from './snapshots.ts'

export {
  CONFIG_DIGEST_TABLES,
  DOM_WATERMARK_TABLES,
  readConfigDigest,
  readSchemaVersion,
  readWatermark,
  vacuumInto,
  type WatermarkSnapshot,
} from './db.ts'

export {
  appendDrillLog,
  appendEvent,
  lastDrillLog,
  lastEvent,
  readFailure,
  readJsonLines,
} from './journal.ts'

export { isCredentialPath, isCredentialContent, walkFiles, copyFileWithHash, sha256File, type WalkResult } from './fs-utils.ts'

export {
  DEFAULT_REDACTION_PATTERNS,
  REDACTED,
  isTextFile,
  redactArgv,
  redactFileTo,
  redactText,
  type RedactedFileResult,
  type RedactionPattern,
  type RedactionReport,
} from './redact.ts'

export {
  BackupError,
  backupError,
  type BackupAlert,
  type BackupEvent,
  type BackupFailure,
  type BackupStatus,
  type BackupTrigger,
  type ComboSnapshot,
  type ConfigDigest,
  type DrillLogEntry,
  type DrillOutcome,
  type DrillResult,
  type DrillSchemaCheck,
  type ExportResult,
  type ExtraDatabaseSpec,
  type ExtraDbManifestSummary,
  type ManifestFile,
  type MaybeReason,
  type MaybeSnapshotResult,
  type PendingRun,
  type PreMigrationSnapshotResult,
  type PruneResult,
  type RestoreResult,
  type RestoreSchemaCheck,
  type RetentionPolicy,
  type SnapshotManifest,
  type SnapshotResult,
  type SnapshotSummary,
  type VerifyMismatch,
  type VerifyReport,
} from './types.ts'
