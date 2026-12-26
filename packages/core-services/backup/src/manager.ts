import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { collectArchiveEntries, writeTarGz } from './archive.ts'
import {
  foreignKeyViolationCount,
  integrityCheck,
  openReadOnlyDatabase,
  pragmaUserVersion,
  readConfigDigest,
  readSchemaVersion,
  readWatermark,
  tableCount,
  vacuumInto,
} from './db.ts'
import { runDrill } from './drill.ts'
import {
  copyFileWithHash,
  ensureDir,
  isInsideParent,
  listAllFilesRaw,
  removeTree,
  sha256File,
  walkFiles,
} from './fs-utils.ts'
import {
  appendEvent,
  clearFailure,
  ensureBackupDirs,
  lastDrillLog,
  lastEvent,
  readFailure,
  writeFailure,
} from './journal.ts'
import {
  SNAPSHOT_COMBO_FILENAME,
  SNAPSHOT_DB_FILENAME,
  SNAPSHOT_FILES_DIRNAME,
  buildSnapshotId,
  defaultBackupDir,
  defaultExtraDatabases,
  drillLogPath,
  eventsPath,
  failurePath,
  snapshotDir,
  snapshotsDir,
} from './layout.ts'
import { extraDbPathsOf, readManifest, verifySnapshot, writeManifest } from './manifest.ts'
import {
  DEFAULT_DAILY_ANCHOR_HOUR,
  DEFAULT_RETENTION,
  DEFAULT_RETENTION_DAILY_DAYS,
  DEFAULT_RETENTION_RECENT_WINDOW_MS,
  assertDailyAnchorHour,
  assertPositiveNumber,
  assertRetention,
  latestDailyAnchorMs,
  selectSnapshotsToPrune,
} from './retention.ts'
import { listSnapshotDirs, resolveSnapshotDir } from './snapshots.ts'
import {
  BackupError,
  backupError,
  type BackupAlert,
  type BackupFailure,
  type BackupStatus,
  type BackupTrigger,
  type ComboSnapshot,
  type DrillResult,
  type ExportResult,
  type ExtraDatabaseSpec,
  type ExtraDbManifestSummary,
  type ManifestFile,
  type MaybeSnapshotResult,
  type PreMigrationSnapshotResult,
  type PruneResult,
  type RestoreResult,
  type RestoreSchemaCheck,
  type SnapshotManifest,
  type SnapshotResult,
  type SnapshotSummary,
  type VerifyReport,
} from './types.ts'

export interface BackupHooks {
  /**
   * 测试注入缝：临时目录已写完整、**原子改名之前**调用；抛错即模拟快照失败——
   * 用来验证「半成品清理 + 报警三通道 + 下轮重试」而不是靠真把磁盘写满。
   */
  beforeFinalize?: (context: { tempDir: string; snapshotId: string; manifest: SnapshotManifest }) => void
  /**
   * 测试注入缝：`VACUUM INTO` 刚完成、后续复制与清单定稿之前调用。
   * 用来复现「快照过程中引擎继续写入」——清单水位绝不能声称包含这一行（P1-1 回归）。
   */
  afterVacuum?: (context: { tempDir: string; snapshotId: string }) => void
  /**
   * WP-A1 测试注入缝：覆盖 chmod（模拟 exFAT / SMB 等不支持 POSIX 权限的文件系统）。
   * 生产不传 = `node:fs.chmodSync`；抛错只降级告警，不让快照失败。
   */
  chmod?: (path: string, mode: number) => void
}

export interface BackupManagerOptions {
  dbPath: string
  /** 备份根目录；缺省 = 库文件同目录下的 `backups/`（生产即 `~/.agent_engine/backups`）。 */
  backupDir?: string
  /** 工作区产物目录；缺省 = 不备份工作区（manifest.missing 记 `workspace/`）。 */
  workspaceDir?: string | null
  extraDirs?: ReadonlyArray<{ name: string; path: string; skipDirs?: ReadonlyArray<string> }>
  /**
   * 伴生库清单（默认 = `engine.db` 同级的 `personal-memory.db` 与 `assistant-episodes.db`）。
   * 显式列出的库参与每轮写入监测；省略时沿用默认两库随快照复制、每日兜底的策略。
   * 每个库独立 `VACUUM INTO` + `0600` + `integrity_check`；源库不存在记 `manifest.missing`，不算失败。
   */
  extraDatabases?: ReadonlyArray<ExtraDatabaseSpec>
  retention?: number
  /** 两档保留第一档：最近窗口（默认 24 小时，窗口内快照全部保留）。 */
  recentWindowMs?: number
  /** 两档保留第二档：更早按自然日每天保留最晚 1 份，共保留天数（默认 30 天）。 */
  dailyDays?: number
  /** 每日快照兜底锚点小时（本地时间 0..23，默认 3 = 每日 03:00）。 */
  dailyAnchorHour?: number
  /** 写入节流窗口（默认 10 分钟）。 */
  throttleMs?: number
  /** 迁移前快照的最小间隔（默认 30 分钟；距上次快照未超过它则跳过）。 */
  preMigrationMinIntervalMs?: number
  /** 当前引擎 schema 版本回调（drill 的版本断言用；本包不 import persistence）。 */
  engineSchemaVersion?: () => number
  comboSnapshot?: () => ComboSnapshot | undefined
  now?: () => number
  onAlert?: (alert: BackupAlert) => void
  hooks?: BackupHooks
}

export interface CreateSnapshotInput {
  trigger?: BackupTrigger
  /** 注入缝：覆盖 schema 版本（测试假迁移用），缺省从源库 `PRAGMA user_version` 读。 */
  schemaVersion?: () => number
  watermark?: string | null
}

export interface DrillInput {
  snapshotId?: string
  /** 当前引擎 schema 版本；缺省用构造时注入的 `engineSchemaVersion`。 */
  expectedSchemaVersion?: number
  tempBaseDir?: string
  keepTemp?: boolean
}

export interface MaybeSnapshotInput {
  /** 上次快照时的水位；不传 = 首次观测，只建立基线、不打快照。 */
  lastWatermark?: string | null
  lastSnapshotAt?: number
  /** 调度器启动 / 首次建立基线的时间戳（用于跨过每日 03:00 锚点判定）。 */
  baselineAt?: number
  trigger?: BackupTrigger
}

export interface RestoreInput {
  to: string
  snapshotId?: string
  /** 当前引擎 schema 版本；缺省用构造时注入的 `engineSchemaVersion`。 */
  expectedSchemaVersion?: number
}

export {
  DEFAULT_DAILY_ANCHOR_HOUR,
  DEFAULT_RETENTION,
  DEFAULT_RETENTION_DAILY_DAYS,
  DEFAULT_RETENTION_RECENT_WINDOW_MS,
}
export const DEFAULT_THROTTLE_MS = 10 * 60 * 1000
export const DEFAULT_PRE_MIGRATION_MIN_INTERVAL_MS = 30 * 60 * 1000

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * restore 的 schema 复检（WP-A1）：与 drill 的断言同口径，但引擎版本可以缺席。
 *
 * 三档必须分清：
 * - `inconsistent`：清单与库文件不符（清单被改 / 拷错文件）→ 拒绝；
 * - `newer-than-engine`：备份比当前引擎新 → 拒绝（当前引擎读不懂）；
 * - `older-requires-migration`：旧备份 → **允许恢复**（首次打开时迁移链升级），如实提示。
 */
function restoreSchemaCheck(
  manifestVersion: number,
  databaseVersion: number,
  engineVersion: number | null,
): RestoreSchemaCheck {
  if (manifestVersion !== databaseVersion) {
    return {
      manifest: manifestVersion,
      database: databaseVersion,
      engine: engineVersion,
      status: 'inconsistent',
      message: `清单记录 schema v${manifestVersion}，库内 user_version=v${databaseVersion}：manifest 与库文件不符（清单被改或拷错文件）`,
    }
  }
  if (engineVersion === null) {
    return {
      manifest: manifestVersion,
      database: databaseVersion,
      engine: null,
      status: 'unverified',
      message: null,
    }
  }
  if (databaseVersion > engineVersion) {
    return {
      manifest: manifestVersion,
      database: databaseVersion,
      engine: engineVersion,
      status: 'newer-than-engine',
      message: `备份来自更新的引擎（schema v${databaseVersion} > 当前 v${engineVersion}）：当前引擎读不懂，拒绝恢复`,
    }
  }
  if (databaseVersion < engineVersion) {
    return {
      manifest: manifestVersion,
      database: databaseVersion,
      engine: engineVersion,
      status: 'older-requires-migration',
      message: `备份是旧版本（schema v${databaseVersion} < 当前 v${engineVersion}）：恢复后首次打开会由迁移链逐级升级`,
    }
  }
  return {
    manifest: manifestVersion,
    database: databaseVersion,
    engine: engineVersion,
    status: 'match',
    message: null,
  }
}

const EXTRA_DB_NAME_RE = /^[a-z][a-z0-9._-]*\.db$/u

function normalizeExtraDatabases(specs: ReadonlyArray<ExtraDatabaseSpec>): ExtraDatabaseSpec[] {
  const seen = new Set<string>()
  const normalized: ExtraDatabaseSpec[] = []
  for (const spec of specs) {
    if (spec === null || typeof spec !== 'object') {
      throw backupError('BACKUP_OPTION_INVALID', 'extraDatabases 条目必须是对象')
    }
    if (typeof spec.name !== 'string' || !EXTRA_DB_NAME_RE.test(spec.name) || spec.name === SNAPSHOT_DB_FILENAME) {
      throw backupError('BACKUP_OPTION_INVALID', `extraDatabases.name 非法：${JSON.stringify(spec.name)}`)
    }
    if (seen.has(spec.name)) {
      throw backupError('BACKUP_OPTION_INVALID', `extraDatabases.name 重复：${spec.name}`)
    }
    if (typeof spec.path !== 'string' || spec.path.trim().length === 0) {
      throw backupError('BACKUP_OPTION_INVALID', `extraDatabases.path 不能为空：${spec.name}`)
    }
    seen.add(spec.name)
    normalized.push({ name: spec.name, path: spec.path })
  }
  return normalized
}

/**
 * 备份核心（任务卡 §2.1 / §2.2 / §2.4）。
 *
 * 一致性快照的组成（一份快照 = 一个目录）：
 * ```
 * <backupDir>/snapshots/<snapshot_id>/
 *   manifest.json     清单（sha256 全量、缺失项、配置摘要、水位）
 *   engine.db         VACUUM INTO 出来的一致副本（不含活动 WAL）
 *   files/…           工作区产物镜像（凭证类文件按规则排除）
 * ```
 *
 * 三个必须守住的边界：
 * 1. **快照目录先在临时名写完整、再原子改名**：任何失败都只留下 `.tmp-*`，不会出现
 *    「看着像快照、其实少半份文件」的目录被 list/drill 当成可恢复点；
 * 2. **生产库只读**：备份与演练都不写生产库（VACUUM INTO 从只读连接读一致快照）；
 * 3. **失败三通道可见**：stderr（onAlert）、`failure.json` 标记、`events.jsonl` 追加。
 */
export class BackupManager {
  readonly dbPath: string
  readonly backupDir: string
  readonly workspaceDir: string | null
  readonly extraDirs: NonNullable<BackupManagerOptions['extraDirs']>
  readonly extraDatabases: ReadonlyArray<ExtraDatabaseSpec>
  private readonly monitoredDatabases: readonly ExtraDatabaseSpec[]
  readonly retention: number
  readonly recentWindowMs: number
  readonly dailyDays: number
  readonly dailyAnchorHour: number
  readonly throttleMs: number
  readonly preMigrationMinIntervalMs: number
  private readonly engineSchemaVersion: (() => number) | undefined
  private readonly comboSnapshot: (() => ComboSnapshot | undefined) | undefined
  private readonly now: () => number
  private readonly onAlert: ((alert: BackupAlert) => void) | undefined
  private readonly hooks: BackupHooks | undefined

  constructor(options: BackupManagerOptions) {
    this.dbPath = options.dbPath
    this.backupDir = options.backupDir ?? defaultBackupDir(options.dbPath)
    this.workspaceDir = options.workspaceDir ?? null
    this.extraDirs = options.extraDirs ?? []
    this.extraDatabases = normalizeExtraDatabases(options.extraDatabases ?? defaultExtraDatabases(options.dbPath))
    this.monitoredDatabases = options.extraDatabases === undefined ? [] : this.extraDatabases
    // P3-3：非法数值必须 fail loud。`retention=-1` 会把全部快照删光、
    // `throttleMs=0/NaN` 会让每轮轮询都打快照（NaN 比较恒 false，静默失效）。
    if (options.retention !== undefined && options.dailyDays !== undefined && options.retention !== options.dailyDays) {
      throw backupError(
        'BACKUP_OPTION_INVALID',
        `retention (${String(options.retention)}) 与 dailyDays (${String(options.dailyDays)}) 冲突`,
      )
    }
    if (options.retention !== undefined) assertRetention(options.retention, 'retention')
    if (options.dailyDays !== undefined) assertRetention(options.dailyDays, 'dailyDays')
    const dailyDays = options.dailyDays ?? options.retention ?? DEFAULT_RETENTION_DAILY_DAYS
    const recentWindowMs = options.recentWindowMs ?? DEFAULT_RETENTION_RECENT_WINDOW_MS
    assertPositiveNumber(recentWindowMs, 'recentWindowMs')
    const dailyAnchorHour = options.dailyAnchorHour ?? DEFAULT_DAILY_ANCHOR_HOUR
    assertDailyAnchorHour(dailyAnchorHour)
    const throttleMs = options.throttleMs ?? DEFAULT_THROTTLE_MS
    assertPositiveNumber(throttleMs, 'throttleMs')
    const preMigrationMinIntervalMs = options.preMigrationMinIntervalMs ?? DEFAULT_PRE_MIGRATION_MIN_INTERVAL_MS
    assertPositiveNumber(preMigrationMinIntervalMs, 'preMigrationMinIntervalMs')
    this.retention = dailyDays
    this.recentWindowMs = recentWindowMs
    this.dailyDays = dailyDays
    this.dailyAnchorHour = dailyAnchorHour
    this.throttleMs = throttleMs
    this.preMigrationMinIntervalMs = preMigrationMinIntervalMs
    this.engineSchemaVersion = options.engineSchemaVersion
    this.comboSnapshot = options.comboSnapshot
    this.now = options.now ?? Date.now
    this.onAlert = options.onAlert
    this.hooks = options.hooks
  }

  // ───────────────────────────── 查询面 ─────────────────────────────

  list(): SnapshotSummary[] {
    return listSnapshotDirs(this.backupDir).map((entry) => {
      try {
        const manifest = readManifest(entry.dir)
        return {
          snapshot_id: entry.id,
          dir: entry.dir,
          created_at: manifest.created_at,
          schema_version: manifest.schema_version,
          trigger: manifest.trigger,
          file_count: manifest.files.length,
          bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0),
          watermark: manifest.watermark,
        }
      } catch (error) {
        return {
          snapshot_id: entry.id,
          dir: entry.dir,
          created_at: entry.createdAt,
          schema_version: entry.schemaVersion,
          trigger: entry.trigger,
          file_count: 0,
          bytes: 0,
          watermark: null,
          error: describeError(error),
        }
      }
    })
  }

  latest(): SnapshotSummary | undefined {
    return this.list()[0]
  }

  status(): BackupStatus {
    const snapshots = this.list()
    return {
      backup_dir: this.backupDir,
      db_path: this.dbPath,
      workspace_dir: this.workspaceDir,
      retention: this.dailyDays,
      retention_policy: { recent_window_ms: this.recentWindowMs, daily_days: this.dailyDays },
      daily_anchor_hour: this.dailyAnchorHour,
      throttle_ms: this.throttleMs,
      count: snapshots.length,
      total_bytes: snapshots.reduce((sum, snapshot) => sum + snapshot.bytes, 0),
      newest: snapshots[0],
      oldest: snapshots[snapshots.length - 1],
      snapshots,
      failure: readFailure(this.backupDir),
      last_event: lastEvent(this.backupDir),
      last_drill: lastDrillLog(this.backupDir),
      paths: {
        snapshots: snapshotsDir(this.backupDir),
        failure: failurePath(this.backupDir),
        events: eventsPath(this.backupDir),
        drill_log: drillLogPath(this.backupDir),
      },
    }
  }

  // ───────────────────────────── 快照 ─────────────────────────────

  private currentWatermark() {
    return readWatermark(this.dbPath, undefined, undefined, this.monitoredDatabases)
  }

  createSnapshot(input: CreateSnapshotInput = {}): SnapshotResult {
    const startedAt = this.now()
    const trigger = input.trigger ?? 'manual'
    let phase = 'prepare'
    let snapshotId: string | null = null
    let tempDir: string | null = null

    try {
      if (!existsSync(this.dbPath)) {
        throw backupError('BACKUP_SOURCE_MISSING', `数据库不存在：${this.dbPath}（没有可备份的库）`)
      }
      ensureDir(this.backupDir)
      ensureBackupDirs(this.backupDir)

      const createdAt = this.now()
      const schemaVersion = input.schemaVersion?.() ?? readSchemaVersion(this.dbPath)

      // P1-1（交卷审查）：水位与配置摘要必须在**任何复制之前**读。
      // 之前放在 VACUUM 与工作区复制之后，手册快照/迁移前快照会写出一份
      // 「清单水位比副本内容还新」的 manifest —— 重启后调度器把基线抬到那条水位，
      // 这段时间的写入就永远不会被自动备份覆盖。宁可清单水位**落后于**副本
      // （下次轮询再补一份），也不能超前。
      phase = 'observe'
      const snapshotWatermark = input.watermark === undefined
        ? this.currentWatermark().watermark
        : input.watermark
      const config = readConfigDigest(this.dbPath)
      // 清单描述的就是快照开始那一刻的组合投影。
      const combo = this.readComboSnapshot()

      const id = this.allocateSnapshotId(createdAt, schemaVersion, trigger)
      snapshotId = id
      const finalDir = snapshotDir(this.backupDir, id)
      tempDir = join(snapshotsDir(this.backupDir), `.tmp-${id}-${process.pid}-${randomUUID().slice(0, 8)}`)
      mkdirSync(tempDir, { recursive: true, mode: 0o700 })
      this.secureMode(tempDir, 0o700, '快照临时目录', trigger)

      // 组合投影同时落盘：恢复时人可以直接打开 combo.txt 看「当时的组合」，
      // 不必从 manifest 里捞长字符串；0600 与快照库同档。
      let comboFile: ManifestFile | null = null
      if (combo !== null) {
        const comboPath = join(tempDir, SNAPSHOT_COMBO_FILENAME)
        writeFileSync(comboPath, combo.dump, { encoding: 'utf8', mode: 0o600 })
        this.secureMode(comboPath, 0o600, `组合快照 ${SNAPSHOT_COMBO_FILENAME}`, trigger)
        comboFile = {
          path: SNAPSHOT_COMBO_FILENAME,
          sha256: sha256File(comboPath),
          bytes: statSync(comboPath).size,
        }
      }

      phase = 'database'
      const dbFile = join(tempDir, SNAPSHOT_DB_FILENAME)
      vacuumInto(this.dbPath, dbFile)
      // P3-11：快照库是用户数据的完整副本，不能沿用 0644（同机其他账户可读）。
      this.secureMode(dbFile, 0o600, `快照库 ${SNAPSHOT_DB_FILENAME}`, trigger)
      this.hooks?.afterVacuum?.({ tempDir, snapshotId: id })

      phase = 'integrity'
      const snapshotDb = openReadOnlyDatabase(dbFile)
      let integrity: string
      let tables: number
      try {
        integrity = integrityCheck(snapshotDb)
        tables = tableCount(snapshotDb)
      } finally {
        snapshotDb.close()
      }
      if (integrity !== 'ok') {
        throw backupError('BACKUP_INTEGRITY_FAILED', `快照库 integrity_check 未通过：${integrity}（半成品已丢弃）`)
      }

      const files: ManifestFile[] = [{
        path: SNAPSHOT_DB_FILENAME,
        sha256: sha256File(dbFile),
        bytes: statSync(dbFile).size,
      }]
      if (comboFile !== null) files.push(comboFile)

      const missing: string[] = []
      const extraDbs: Record<string, ExtraDbManifestSummary> = {}
      for (const extraDb of this.extraDatabases) {
        if (!existsSync(extraDb.path)) {
          // 源库尚未创建（例如从未启用过助手事件卡）：如实记进 missing，不阻塞整份快照。
          missing.push(extraDb.name)
          continue
        }
        phase = 'database'
        const extraTarget = join(tempDir, extraDb.name)
        vacuumInto(extraDb.path, extraTarget)
        this.secureMode(extraTarget, 0o600, `快照库 ${extraDb.name}`, trigger)

        phase = 'integrity'
        const copiedDb = openReadOnlyDatabase(extraTarget)
        let extraIntegrity: string
        let extraTables: number
        try {
          extraIntegrity = integrityCheck(copiedDb)
          extraTables = tableCount(copiedDb)
        } finally {
          copiedDb.close()
        }
        if (extraIntegrity !== 'ok') {
          throw backupError(
            'BACKUP_INTEGRITY_FAILED',
            `伴生库 ${extraDb.name} integrity_check 未通过：${extraIntegrity}（半成品已丢弃）`,
          )
        }
        files.push({
          path: extraDb.name,
          sha256: sha256File(extraTarget),
          bytes: statSync(extraTarget).size,
        })
        extraDbs[extraDb.name] = { integrity: 'ok', tables: extraTables }
      }

      phase = 'workspace'
      const excluded: string[] = []
      const filesRoot = join(tempDir, SNAPSHOT_FILES_DIRNAME)
      const copyDirectory = (root: string, prefix: string, skipDirs?: readonly string[]) => {
        const walked = walkFiles(root, { skipDirs })
        excluded.push(...walked.excluded, ...walked.skippedLinks)
        for (const unreadable of walked.unreadable) {
          missing.push(`files/${prefix}${unreadable}/（不可读）`)
        }
        for (const relativePath of walked.files) {
          const path = prefix + relativePath
          const to = join(filesRoot, path)
          try {
            // 独占创建同时覆盖大小写不敏感卷上的重名，以及文件与父目录冲突。
            mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
            const copied = copyFileWithHash(join(root, relativePath), to, 'wx')
            files.push({ path: `files/${path}`, ...copied })
          } catch (error) {
            if (['EEXIST', 'EISDIR', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
              throw backupError('BACKUP_PATH_CONFLICT', `BACKUP_PATH_CONFLICT：快照目标路径冲突 files/${path}`)
            }
            throw error
          }
        }
      }
      if (this.workspaceDir !== null) {
        if (existsSync(this.workspaceDir)) copyDirectory(this.workspaceDir, '')
        else missing.push('workspace/')
      }
      for (const extra of this.extraDirs) {
        if (!/^[a-z][a-z0-9_-]*$/u.test(extra.name)) {
          throw backupError('BACKUP_INVALID_EXTRA_DIR', `额外备份目录名非法：${JSON.stringify(extra.name)}`)
        }
        if (existsSync(extra.path)) copyDirectory(extra.path, `${extra.name}/`, extra.skipDirs)
        else missing.push(`files/${extra.name}/`)
      }

      const manifest: SnapshotManifest = {
        snapshot_id: id,
        created_at: createdAt,
        schema_version: schemaVersion,
        trigger,
        throttle_ms: this.throttleMs,
        files,
        missing,
        excluded,
        db: { integrity: 'ok', tables },
        ...(Object.keys(extraDbs).length === 0 ? {} : { extra_dbs: extraDbs }),
        config,
        watermark: snapshotWatermark,
        source: { db_path: this.dbPath, workspace_dir: this.workspaceDir },
        combo,
      }

      phase = 'manifest'
      writeManifest(tempDir, manifest)

      phase = 'finalize'
      this.hooks?.beforeFinalize?.({ tempDir, snapshotId: id, manifest })
      renameSync(tempDir, finalDir)
      this.secureMode(finalDir, 0o700, '快照目录', trigger)
      tempDir = null

      // 快照本体已经原子改名落盘：从这里开始是「记账」，记账失败不该把一份
      // 可用快照报成失败（那会让人在磁盘满时误以为没有任何可恢复点）。
      phase = 'journal'
      let pruned: PruneResult = { removed: [], kept: 0 }
      try {
        pruned = this.prune({ log: false })
        appendEvent(this.backupDir, {
          at: createdAt,
          type: 'snapshot',
          snapshot_id: id,
          trigger,
          ...(pruned.removed.length === 0 ? {} : { removed: pruned.removed }),
        })
        clearFailure(this.backupDir)
      } catch (error) {
        this.alert({
          at: this.now(),
          source: 'snapshot',
          trigger,
          phase: 'journal',
          message: `快照 ${id} 已生成，但记账失败（${describeError(error)}）；快照本身可用`,
        })
      }

      return {
        ok: true,
        snapshot_id: id,
        dir: finalDir,
        manifest,
        pruned: pruned.removed,
        error: null,
        phase: null,
        duration_ms: Math.max(0, this.now() - startedAt),
      }
    } catch (error) {
      if (tempDir !== null) removeTree(tempDir)
      const message = describeError(error)
      const failure: BackupFailure = { at: this.now(), trigger, phase, message }
      try {
        ensureDir(this.backupDir)
        writeFailure(this.backupDir, failure)
        appendEvent(this.backupDir, { at: failure.at, type: 'failure', trigger, message: `[${phase}] ${message}` })
      } catch {
        // 连失败标记都写不下去（例如整个备份目录不可写）时，stderr 报警仍然照发。
      }
      this.alert({ at: failure.at, source: 'snapshot', trigger, phase, message })
      if (error instanceof BackupError && error.code === 'BACKUP_PATH_CONFLICT') throw error
      return {
        ok: false,
        snapshot_id: snapshotId,
        dir: null,
        manifest: null,
        pruned: [],
        error: message,
        phase,
        duration_ms: Math.max(0, this.now() - startedAt),
      }
    }
  }

  /**
   * 水位判定（任务卡 §2.2 / 默认假设 1）：只有「水位变了」且「不在节流窗口内」才打快照。
   *
   * 返回的 `watermark` 是**当前**水位；调用方只在 `created` 时把它记为基线——
   * 失败或节流时保留旧基线，下一轮还能发现同一批写入（任务卡 §4「下轮重试」）。
   */
  maybeSnapshot(input: MaybeSnapshotInput = {}): MaybeSnapshotResult {
    const current = this.currentWatermark()
    if (current.watermark === null) {
      return { created: false, reason: 'no-database', snapshot: null, watermark: null }
    }
    if (input.lastWatermark === undefined || input.lastWatermark === null) {
      return { created: false, reason: 'no-change', snapshot: null, watermark: current.watermark }
    }
    const nowMs = this.now()
    const watermarkChanged = input.lastWatermark !== current.watermark
    const anchorMs = latestDailyAnchorMs(nowMs, this.dailyAnchorHour)
    const referenceAt = input.lastSnapshotAt !== undefined && input.lastSnapshotAt > 0
      ? input.lastSnapshotAt
      : input.baselineAt
    const dailyDue = referenceAt !== undefined && referenceAt < anchorMs

    if (!watermarkChanged && !dailyDue) {
      return { created: false, reason: 'no-change', snapshot: null, watermark: current.watermark }
    }
    if (input.lastSnapshotAt !== undefined && input.lastSnapshotAt > 0 && nowMs - input.lastSnapshotAt < this.throttleMs) {
      return { created: false, reason: 'throttled', snapshot: null, watermark: current.watermark }
    }
    // 水位在 VACUUM 之前读取并写进 manifest：宁可「清单水位 <= 副本实际内容」
    // （下次轮询还会再快照一次），也不能反过来——那会让基线越过副本，漏掉写入。
    const snapshot = this.createSnapshot({
      trigger: input.trigger ?? (watermarkChanged ? 'write' : 'daily'),
      watermark: current.watermark,
    })
    return {
      created: snapshot.ok,
      reason: snapshot.ok ? 'created' : 'failed',
      snapshot,
      watermark: current.watermark,
    }
  }

  /**
   * 迁移前强制快照（任务卡 §2.4 / V5）。
   *
   * 「强制」= 迁移前一定有一个一致性回滚点；但**不重复打**：距上次快照未超过
   * `preMigrationMinIntervalMs`（默认 30 分钟）就复用它——迁移前的库和那一刻的库
   * 没有区别，重复复制只是浪费磁盘。
   */
  maybePreMigrationSnapshot(input: { schemaVersion?: () => number } = {}): PreMigrationSnapshotResult {
    const newest = this.latest()
    if (newest !== undefined && this.now() - newest.created_at < this.preMigrationMinIntervalMs) {
      // P3-10：复用要显式说出来（`reused:true`），否则调用方无法区分
      // 「没打快照」与「打了但失败」。
      return { created: false, reason: 'recent-snapshot', reused: true, snapshot: null, error: null }
    }
    const snapshot = this.createSnapshot({
      trigger: 'pre-migration',
      ...(input.schemaVersion === undefined ? {} : { schemaVersion: input.schemaVersion }),
    })
    if (!snapshot.ok) {
      return { created: false, reason: 'failed', reused: false, snapshot, error: snapshot.error }
    }
    return { created: true, reason: 'created', reused: false, snapshot, error: null }
  }

  // ───────────────────────────── 轮换 ─────────────────────────────

  /** 两档保留：最近 24h 全留 + 更早按自然日每天保留最晚 1 份共 `dailyDays` 天；只动本包命名的快照目录。 */
  prune(input: { retention?: number; recentWindowMs?: number; dailyDays?: number; log?: boolean } = {}): PruneResult {
    if (input.retention !== undefined) assertRetention(input.retention, 'retention')
    if (input.dailyDays !== undefined) assertRetention(input.dailyDays, 'dailyDays')
    if (input.retention !== undefined && input.dailyDays !== undefined && input.retention !== input.dailyDays) {
      throw backupError(
        'BACKUP_OPTION_INVALID',
        `retention (${String(input.retention)}) 与 dailyDays (${String(input.dailyDays)}) 冲突`,
      )
    }
    const recentWindowMs = input.recentWindowMs ?? this.recentWindowMs
    assertPositiveNumber(recentWindowMs, 'recentWindowMs')
    const dailyDays = input.dailyDays ?? input.retention ?? this.dailyDays

    const entries = listSnapshotDirs(this.backupDir)
    const { kept, removed: toRemove } = selectSnapshotsToPrune(entries, this.now(), {
      recentWindowMs,
      dailyDays,
    })
    const removed: string[] = []
    for (const entry of toRemove) {
      removeTree(entry.dir)
      removed.push(entry.id)
    }
    this.cleanStaleTemp()
    if (removed.length > 0 && input.log !== false) {
      appendEvent(this.backupDir, { at: this.now(), type: 'prune', removed })
    }
    return { removed, kept: kept.length }
  }

  // ───────────────────────────── 校验 / 演练 ─────────────────────────────

  verify(snapshotId?: string): VerifyReport {
    const entry = resolveSnapshotDir(this.backupDir, snapshotId)
    return verifySnapshot({ dir: entry.dir, checkDbIntegrity: true })
  }

  drill(input: DrillInput = {}): DrillResult {
    const expected = input.expectedSchemaVersion ?? this.engineSchemaVersion?.()
    if (expected === undefined) {
      throw backupError('DRILL_SCHEMA_UNKNOWN', 'drill 需要当前引擎的 schema 版本：注入 engineSchemaVersion 或传 expectedSchemaVersion')
    }
    return runDrill({
      ...input,
      backupDir: this.backupDir,
      expectedSchemaVersion: expected,
      now: this.now,
      ...(this.onAlert === undefined ? {} : { onAlert: this.onAlert }),
    })
  }

  // ───────────────────────────── 导出 / 恢复 ─────────────────────────────

  /** 打包快照集为 `tar.gz`；目标已存在即拒（不覆盖用户文件）。 */
  async exportSnapshot(input: { to: string; snapshotId?: string }): Promise<ExportResult> {
    if (existsSync(input.to)) throw backupError('ARCHIVE_EXISTS', `导出目标已存在：${input.to}（不覆盖）`)
    const entry = resolveSnapshotDir(this.backupDir, input.snapshotId)
    if (isInsideParent(entry.dir, input.to)) {
      throw backupError('ARCHIVE_TARGET_INSIDE_SNAPSHOT', `导出目标不能在快照目录里：${input.to}（会边打包边改动快照）`)
    }
    const entries = collectArchiveEntries(entry.dir, entry.id)
    const written = await writeTarGz(input.to, entries)
    return {
      snapshot_id: entry.id,
      path: input.to,
      bytes: written.bytes,
      sha256: written.sha256,
      files: entries.filter((item) => item.type === 'file').length,
    }
  }

  /**
   * 把快照集还原到**一个新目录**（`--to <dir>`，目标已存在即拒）。
   *
   * 刻意不做「直接恢复到生产库位置」：那个动作不可逆，不该由一个库函数自动完成。
   *
   * WP-A1：恢复不再只验清单哈希——紧接着对恢复出来的库做
   * `integrity_check` + `foreign_key_check` + schema 版本复检。
   * 任何一项不过都 fail loud 并保留现场；**绝不交付一份「哈希对得上但库是坏的」副本**。
   */
  restore(input: RestoreInput): RestoreResult {
    if (existsSync(input.to)) {
      throw backupError('RESTORE_TARGET_EXISTS', `恢复目标已存在：${input.to}（拒绝覆盖；换一个新目录）`)
    }
    const entry = resolveSnapshotDir(this.backupDir, input.snapshotId)
    if (isInsideParent(entry.dir, input.to)) {
      throw backupError('RESTORE_TARGET_INSIDE_SNAPSHOT', `恢复目标不能在快照目录里：${input.to}（复制会自我嵌套）`)
    }
    mkdirSync(dirname(input.to), { recursive: true })
    cpSync(entry.dir, input.to, { recursive: true, preserveTimestamps: true })
    const verify = verifySnapshot({ dir: input.to, checkDbIntegrity: false })
    if (!verify.ok) {
      const detail = verify.mismatches
        .map((mismatch) => `${mismatch.path}（${mismatch.kind}）`)
        .join('、')
      throw backupError(
        'RESTORE_VERIFY_FAILED',
        `恢复到 ${input.to} 后清单校验失败：${detail}（现场保留，供排查）`,
      )
    }

    const manifest = verify.manifest
    if (manifest === null) {
      throw backupError('RESTORE_MANIFEST_MISSING', `恢复到 ${input.to} 后清单为空（内部错误：哈希校验通过却没有清单）`)
    }
    const dbFile = join(input.to, SNAPSHOT_DB_FILENAME)
    if (!existsSync(dbFile)) {
      throw backupError(
        'RESTORE_DATABASE_MISSING',
        `恢复到 ${input.to} 后缺少数据库文件 ${SNAPSHOT_DB_FILENAME}（现场保留，供排查）`,
      )
    }

    let integrity = 'unknown'
    let violations = 0
    let databaseVersion = 0
    try {
      const db = openReadOnlyDatabase(dbFile)
      try {
        integrity = integrityCheck(db)
        violations = foreignKeyViolationCount(db)
        databaseVersion = pragmaUserVersion(db)
      } finally {
        db.close()
      }
    } catch (error) {
      throw backupError(
        'RESTORE_DATABASE_UNREADABLE',
        `恢复到 ${input.to} 后无法读取数据库 ${SNAPSHOT_DB_FILENAME}：${describeError(error)}（坏库不交付；现场保留，供排查）`,
      )
    }

    const engineVersion = input.expectedSchemaVersion ?? this.engineSchemaVersion?.() ?? null
    const schema = restoreSchemaCheck(manifest.schema_version, databaseVersion, engineVersion)

    const extraDbs: Record<string, string> = {}
    let extraIntegrityFailed = false
    const problems: string[] = []
    if (integrity !== 'ok') problems.push(`integrity_check 未通过：${integrity}`)
    if (violations > 0) problems.push(`外键引用检查发现 ${violations} 条悬空引用（foreign_key_check）`)
    if (schema.status === 'inconsistent' || schema.status === 'newer-than-engine') {
      problems.push(schema.message ?? `schema 复检未通过（${schema.status}）`)
    }

    for (const dbName of extraDbPathsOf(manifest)) {
      const extraFile = join(input.to, dbName)
      if (!existsSync(extraFile)) {
        throw backupError(
          'RESTORE_DATABASE_MISSING',
          `恢复到 ${input.to} 后缺少伴生数据库文件 ${dbName}（现场保留，供排查）`,
        )
      }
      let extraIntegrity = 'unknown'
      try {
        const extraDb = openReadOnlyDatabase(extraFile)
        try {
          extraIntegrity = integrityCheck(extraDb)
        } finally {
          extraDb.close()
        }
      } catch (error) {
        throw backupError(
          'RESTORE_DATABASE_UNREADABLE',
          `恢复到 ${input.to} 后无法读取伴生数据库 ${dbName}：${describeError(error)}（坏库不交付；现场保留，供排查）`,
        )
      }
      extraDbs[dbName] = extraIntegrity
      if (extraIntegrity !== 'ok') {
        extraIntegrityFailed = true
        problems.push(`伴生库 ${dbName} integrity_check 未通过：${extraIntegrity}`)
      }
    }

    if (problems.length > 0) {
      const code = integrity !== 'ok' || extraIntegrityFailed
        ? 'RESTORE_INTEGRITY_FAILED'
        : violations > 0 ? 'RESTORE_FOREIGN_KEY_VIOLATIONS' : 'RESTORE_SCHEMA_INVALID'
      throw backupError(
        code,
        `恢复到 ${input.to} 后复检未通过：${problems.join('；')}（坏库不交付；现场保留，供排查）`,
      )
    }

    const files = listAllFilesRaw(input.to).filter((path) => path !== 'manifest.json').length
    return {
      snapshot_id: entry.id,
      to: input.to,
      files,
      bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0),
      verify,
      integrity,
      ...(Object.keys(extraDbs).length === 0 ? {} : { extra_dbs: extraDbs }),
      foreign_key_violations: violations,
      schema,
    }
  }

  // ───────────────────────────── 内部 ─────────────────────────────

  /**
   * 读取并校验 Profile/组合快照 provider 的输出。
   *
   * 两个刻意的选择：
   * 1. **复算哈希**：清单里的 hash 必须等于 dump 文本的 sha256，不信任调用方——
   *    否则一份「自带谎言」的清单会在演练里永远通过；
   * 2. **失败即整次快照失败**（fail loud）：provider 是入口层同进程回调，
   *    形状不对就是编程错误，静默写 null 会让「有组合快照」变成看运气。
   */
  private readComboSnapshot(): ComboSnapshot | null {
    if (this.comboSnapshot === undefined) return null
    let value: ComboSnapshot | undefined
    try {
      value = this.comboSnapshot()
    } catch (error) {
      throw backupError('BACKUP_COMBO_FAILED', `读取 Profile/组合快照失败：${describeError(error)}`)
    }
    if (value === undefined) return null
    if (value === null || typeof value !== 'object') {
      throw backupError('BACKUP_COMBO_INVALID', 'comboSnapshot 必须返回 {profile,rows,hash,dump} 或 undefined')
    }
    const profile = value.profile
    if (typeof profile !== 'string' || profile.length === 0) {
      throw backupError('BACKUP_COMBO_INVALID', `comboSnapshot.profile 必须是非空字符串，收到 ${JSON.stringify(profile)}`)
    }
    const rows = value.rows
    if (!Number.isInteger(rows) || rows < 0) {
      throw backupError('BACKUP_COMBO_INVALID', `comboSnapshot.rows 必须是 ≥0 的整数，收到 ${String(rows)}`)
    }
    const dump = value.dump
    if (typeof dump !== 'string' || dump.length === 0) {
      throw backupError('BACKUP_COMBO_INVALID', 'comboSnapshot.dump 必须是非空字符串')
    }
    const expected = createHash('sha256').update(dump, 'utf8').digest('hex')
    if (value.hash !== expected) {
      throw backupError(
        'BACKUP_COMBO_HASH_MISMATCH',
        `comboSnapshot.hash 与 dump 内容不符（声明 ${String(value.hash)}，实算 ${expected}）`,
      )
    }
    const compositionSnapshotId = value.composition_snapshot_id
    if (
      compositionSnapshotId !== undefined
      && (typeof compositionSnapshotId !== 'string' || compositionSnapshotId.length === 0)
    ) {
      throw backupError(
        'BACKUP_COMBO_INVALID',
        `comboSnapshot.composition_snapshot_id 必须是非空字符串（或省略），收到 ${JSON.stringify(compositionSnapshotId)}`,
      )
    }
    return {
      profile,
      rows,
      hash: expected,
      dump,
      ...(compositionSnapshotId === undefined ? {} : { composition_snapshot_id: compositionSnapshotId }),
    }
  }

  private allocateSnapshotId(createdAt: number, schemaVersion: number, trigger: BackupTrigger): string {
    const base = buildSnapshotId(createdAt, schemaVersion, trigger)
    let candidate = base
    let duplicate = 0
    while (existsSync(snapshotDir(this.backupDir, candidate))) {
      duplicate += 1
      candidate = `${base}-${duplicate}`
    }
    return candidate
  }

  /** 清掉崩溃残留的半成品目录（超过 1 小时的 `.tmp-*`），避免永久占盘。 */
  private cleanStaleTemp(): void {
    let names: string[]
    try {
      names = readdirSync(snapshotsDir(this.backupDir))
    } catch {
      return
    }
    for (const name of names) {
      if (!name.startsWith('.tmp-')) continue
      const path = join(snapshotsDir(this.backupDir), name)
      try {
        if (this.now() - statSync(path).mtimeMs > 60 * 60 * 1000) removeTree(path)
      } catch {
        // 目录刚被别的进程删掉/移动：忽略。
      }
    }
  }

  private alert(alert: BackupAlert): void {
    if (this.onAlert !== undefined) {
      this.onAlert(alert)
      return
    }
    process.stderr.write(`backup: [${alert.source}/${alert.phase}] ${alert.message}\n`)
  }

  /**
   * WP-A1 robustness④：权限位是**加固**，不是快照成立的前提。
   *
   * exFAT / SMB 等文件系统不支持 POSIX 权限时 `chmod` 会抛 ENOTSUP/EPERM；
   * 那里面的快照内容依然完整可用——降级告警（onAlert → stderr），不让一次
   * chmod 失败把整份快照判死（用户宁可拿到一份 0644 的快照，也不要没有快照）。
   */
  private secureMode(path: string, mode: number, what: string, trigger: BackupTrigger): void {
    try {
      const chmod = this.hooks?.chmod
      if (chmod === undefined) chmodSync(path, mode)
      else chmod(path, mode)
    } catch (error) {
      this.alert({
        at: this.now(),
        source: 'snapshot',
        trigger,
        phase: 'permissions',
        message: `${what}的权限位（${mode.toString(8)}）设置失败：${describeError(error)}；`
          + '文件系统可能不支持 POSIX 权限（exFAT/SMB），已降级继续，快照内容不受影响',
      })
    }
  }
}

export interface PreMigrationSnapshotOptions {
  dbPath: string
  backupDir?: string
  workspaceDir?: string | null
  minIntervalMs?: number
  now?: () => number
  onAlert?: (alert: BackupAlert) => void
  /** 注入缝：覆盖 schema 版本（测试假迁移用）。 */
  schemaVersion?: () => number
}

/**
 * 一次性迁移前快照（persistence 迁移入口直接调用）。
 *
 * 为什么是自由函数而不是让 persistence 自己 new 一个 Manager：迁移入口只需要
 * 「检查并打一份快照」，不需要持有调度或状态；一次性调用让依赖方向保持单向
 * （persistence → backup），也让调用点只有一行。
 */
export function maybePreMigrationSnapshot(options: PreMigrationSnapshotOptions): PreMigrationSnapshotResult {
  const manager = new BackupManager({
    dbPath: options.dbPath,
    ...(options.backupDir === undefined ? {} : { backupDir: options.backupDir }),
    workspaceDir: options.workspaceDir ?? null,
    ...(options.minIntervalMs === undefined ? {} : { preMigrationMinIntervalMs: options.minIntervalMs }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.onAlert === undefined ? {} : { onAlert: options.onAlert }),
  })
  return manager.maybePreMigrationSnapshot(
    options.schemaVersion === undefined ? {} : { schemaVersion: options.schemaVersion },
  )
}
