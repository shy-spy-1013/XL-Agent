import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_THROTTLE_MS,
  REDACTED,
  collectArchiveEntries,
  defaultBackupDir,
  drillLogPath,
  lastDrillLog,
  lastEvent,
  listSnapshotDirs,
  readFailure,
  readManifest,
  redactFileTo,
  redactText,
  runDrill,
  sha256File,
  writeTarGz,
  type DrillLogEntry,
  type DrillResult,
  type SnapshotSummary,
  type BackupEvent,
  type BackupFailure,
} from '@personal/backup'
import {
  APPLICATION_ID,
  BACKUP_DRILLS_TABLE,
  DEFAULT_ATTACHMENT_HOME,
  DEFAULT_SPILL_ROOT,
  SCHEMA_VERSION,
  TERMINAL_LOGS_DIR,
} from './constants.ts'
import type { EngineStore } from './engine-store.ts'


export const DEFAULT_RETENTION = 30

export interface BackupPolicyView {
  retention: number
  retention_note: string
  throttle_ms: number
  rpo_note: string
  cloud_note: string
  purge_note: string
}

export interface BackupDrillRecord {
  drillId: string
  kind: string
  snapshotId: string
  outcome: string
  startedAt: number
  durationMs: number
  problems: string[]
  restoredDir: string | null
  createdAt: number
}

export interface BackupListOptions {
  dbPath: string
  backupDir: string
  retention?: number
  throttleMs?: number
  now?: () => number
}

export interface BackupListResponse {
  backup_dir: string
  db_path: string
  count: number
  total_bytes: number
  policy: BackupPolicyView
  snapshots: Array<SnapshotSummary & { hash_state: 'ok' | 'error' }>
  latest: SnapshotSummary | null
  oldest: SnapshotSummary | null
  failure: BackupFailure | null
  last_event: BackupEvent | null
  last_drill: DrillLogEntry | null
  /** `backup_drills` 持久记录（最近 20 条；自动演练 / 迁移后演练都在这）。 */
  drills: BackupDrillRecord[]
  paths: { snapshots: string; failure: string; events: string; drill_log: string }
}

function parseJsonArray(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function readDrillRecords(store: EngineStore, limit = 20): BackupDrillRecord[] {
  const rows = store.db
    .prepare(
      `SELECT drill_id, kind, snapshot_id, outcome, started_at, duration_ms, problems, restored_dir, created_at
         FROM ${BACKUP_DRILLS_TABLE} ORDER BY started_at DESC, drill_id DESC LIMIT ?`,
    )
    .all(limit) as Array<Record<string, unknown>>
  return rows.map((row) => ({
    drillId: String(row.drill_id),
    kind: String(row.kind),
    snapshotId: String(row.snapshot_id),
    outcome: String(row.outcome),
    startedAt: Number(row.started_at),
    durationMs: Number(row.duration_ms),
    problems: parseJsonArray(String(row.problems ?? '[]')),
    restoredDir: row.restored_dir === null || row.restored_dir === undefined ? null : String(row.restored_dir),
    createdAt: Number(row.created_at),
  }))
}

/** 快照列表：与 `BackupManager.list()` 同口径（目录名形状 + manifest），不构造 Manager。 */
function listSnapshots(backupDir: string): SnapshotSummary[] {
  return listSnapshotDirs(backupDir).map((entry) => {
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
        error: error instanceof Error ? error.message : String(error),
      }
    }
  })
}

/**
 * `backupList`：manifest 汇总 + 保留策略说明（契约 §6）。
 *
 * `hash_state` 只回答「manifest 可读 / 有落盘错误」，**不做全量哈希复核**——
 * 全量复核就是演练（`backupDrillRun`），读列表时跑一遍会把「看一眼备份」变成几分钟。
 */
export function listBackups(store: EngineStore, options: BackupListOptions): BackupListResponse {
  const retention = options.retention ?? DEFAULT_RETENTION
  const throttleMs = options.throttleMs ?? DEFAULT_THROTTLE_MS
  const snapshots = listSnapshots(options.backupDir)
  return {
    backup_dir: options.backupDir,
    db_path: options.dbPath,
    count: snapshots.length,
    total_bytes: snapshots.reduce((sum, snapshot) => sum + snapshot.bytes, 0),
    policy: {
      retention,
      retention_note: `最近 ${String(retention)} 份滚动保留；超出逐删最旧，只动本引擎命名的快照目录（手工放入的目录不会被删）。`,
      throttle_ms: throttleMs,
      rpo_note:
        `事件驱动快照：两次快照最小间隔 ${String(Math.round(throttleMs / 60_000))} 分钟，`
        + '这就是 RPO 上界；纯聊天 / 压缩写入也累计水位（不是只有任务完成才备份）。',
      cloud_note: '网盘同步是第二份副本（可能同步损坏或误删），不是版本化备份；本引擎不把网盘副本当可恢复点。',
      purge_note: '备份内已删除的数据在快照保留期内不可即时擦除；purgeConfirm 会列出受影响快照与到期时间。',
    },
    snapshots: snapshots.map((snapshot) => ({
      ...snapshot,
      hash_state: snapshot.error === undefined ? 'ok' : 'error',
    })),
    latest: snapshots[0] ?? null,
    oldest: snapshots[snapshots.length - 1] ?? null,
    failure: readFailure(options.backupDir) ?? null,
    last_event: lastEvent(options.backupDir) ?? null,
    last_drill: lastDrillLog(options.backupDir) ?? null,
    drills: readDrillRecords(store),
    paths: {
      snapshots: join(options.backupDir, 'snapshots'),
      failure: join(options.backupDir, 'failure.json'),
      events: join(options.backupDir, 'events.jsonl'),
      drill_log: drillLogPath(options.backupDir),
    },
  }
}

// ───────────────────────── 数据治理路径解析 ─────────────────────────

export interface DataGovernancePaths {
  backupDir: string
  exportsRoot: string
  diagnosticsRoot: string
  terminalLogRoot: string
  spillRoot: string
  attachmentHome: string
  workspaceDir: string
}

/**
 * 生产默认路径（全部在用户数据域 `~/.agent_engine/` 下，不入工程仓库）。
 * 备份根跟着库文件走（测试库 → 临时目录，永不写用户家目录）。
 */
export function resolveDataGovernancePaths(dbPath: string): DataGovernancePaths {
  const engineHome = dirname(dbPath)
  return {
    backupDir: defaultBackupDir(dbPath),
    exportsRoot: join(engineHome, 'exports'),
    diagnosticsRoot: join(engineHome, 'diagnostics'),
    terminalLogRoot: join(engineHome, 'terminal-logs'),
    spillRoot: join(engineHome, 'spill'),
    attachmentHome: join(engineHome, 'attachments'),
    workspaceDir: join(engineHome, 'workspace'),
  }
}

// ───────────────────────── 备份保留到期推算（删除链用） ─────────────────────────

export interface SnapshotExpiryForecast {
  snapshot_id: string
  created_at: number
  /** 最早可擦除时间（epoch ms）：被 30 份滚动挤出去之前不会消失。 */
  expires_at: number
  basis: string
}

export function snapshotExpiryForecast(
  backupDir: string,
  retention = DEFAULT_RETENTION,
  throttleMs = DEFAULT_THROTTLE_MS,
): SnapshotExpiryForecast[] {
  const entries = listSnapshotDirs(backupDir)
  return entries.map((entry, index) => {
    const remaining = Math.max(0, retention - index)
    return {
      snapshot_id: entry.id,
      created_at: entry.createdAt,
      expires_at: entry.createdAt + remaining * throttleMs,
      basis:
        `当前第 ${String(index + 1)} 新；再出现 ${String(remaining)} 份更新的快照后会被轮换删除。`
        + `按最小间隔 ${String(Math.round(throttleMs / 60_000))} 分钟推算的**最早**可擦除时间；`
        + '没有新写入就不会有新快照，实际保留可能更久。',
    }
  })
}

export class BackupAdminError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'BackupAdminError'
    this.code = code
  }
}

export type BackupDrillKind = 'monthly' | 'post-migration' | 'manual'

export interface RunBackupDrillOptions {
  store: EngineStore
  backupDir: string
  dbPath: string
  snapshotId?: string
  kind: BackupDrillKind
  now?: () => number
  /** 演练临时目录父目录（测试注入；缺省系统临时目录）。 */
  tempBaseDir?: string
  keepTemp?: boolean
}

export interface RunBackupDrillResponse {
  drillId: string
  kind: BackupDrillKind
  result: DrillResult
  logPath: string
}

/**
 * 跑一次恢复演练并把结果写入 `backup_drills`（drill-log.jsonl 仍由 backup 包追加原文）。
 *
 * 生产库零接触：`runDrill` 只复制快照到独立临时目录，在副本上做完整性 / 外键 / schema 校验。
 */
export function runBackupDrill(options: RunBackupDrillOptions): RunBackupDrillResponse {
  if (listSnapshots(options.backupDir).length === 0) {
    throw new BackupAdminError('backup/no-snapshot', `备份目录里没有快照：${options.backupDir}（先创建一份快照再演练）`)
  }
  const now = options.now ?? Date.now
  const startedAt = now()
  const result = runDrill({
    backupDir: options.backupDir,
    ...(options.snapshotId === undefined ? {} : { snapshotId: options.snapshotId }),
    expectedSchemaVersion: SCHEMA_VERSION,
    now,
    ...(options.tempBaseDir === undefined ? {} : { tempBaseDir: options.tempBaseDir }),
    ...(options.keepTemp === undefined ? {} : { keepTemp: options.keepTemp }),
  })
  const drillId = `drill_${options.kind}_${String(startedAt)}_${randomUUID().slice(0, 8)}`
  options.store.db
    .prepare(
      // 字面表名：field-authority 静态扫描只认字面 INSERT INTO（不解析模板常量）。
      `INSERT INTO backup_drills
        (drill_id, kind, snapshot_id, outcome, started_at, duration_ms, problems, restored_dir, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      drillId,
      options.kind,
      result.snapshot_id,
      result.outcome,
      startedAt,
      result.duration_ms,
      JSON.stringify(result.problems),
      result.restored_dir,
      now(),
    )
  return { drillId, kind: options.kind, result, logPath: drillLogPath(options.backupDir) }
}

export function runPostMigrationDrill(input: {
  store: EngineStore
  backupDir: string
  dbPath: string
  now?: () => number
  tempBaseDir?: string
}): { outcome: 'PASS' | 'FAIL' | 'SKIPPED'; drillId: string; reason: string | null } {
  const now = input.now ?? Date.now
  if (listSnapshots(input.backupDir).length === 0) {
    const drillId = `drill_post-migration_${String(now())}_${randomUUID().slice(0, 8)}`
    input.store.db
      .prepare(
        `INSERT INTO backup_drills
          (drill_id, kind, snapshot_id, outcome, started_at, duration_ms, problems, restored_dir, created_at)
         VALUES (?, 'post-migration', '(none)', 'SKIPPED', ?, 0, ?, NULL, ?)`,
      )
      .run(drillId, now(), JSON.stringify(['迁移已完成，但备份目录里没有可演练的快照']), now())
    return { outcome: 'SKIPPED', drillId, reason: '备份目录里没有可演练的快照' }
  }
  const response = runBackupDrill({
    store: input.store,
    backupDir: input.backupDir,
    dbPath: input.dbPath,
    kind: 'post-migration',
    now,
    ...(input.tempBaseDir === undefined ? {} : { tempBaseDir: input.tempBaseDir }),
  })
  return { outcome: response.result.outcome, drillId: response.drillId, reason: response.result.problems.at(0) ?? null }
}

// ───────────────────────── 诊断包 ─────────────────────────

export interface DiagnosticsComboSnapshot {
  profile: string
  hash: string
  dump: string
}

export interface DiagnosticsBundleInput {
  store: EngineStore
  /** 输出根（生产 `~/.agent_engine/diagnostics`）。 */
  outRoot: string
  backupDir: string
  /** 组合投影（入口注入；缺省写 `unavailable` 说明，不伪造）。 */
  combo?: DiagnosticsComboSnapshot | null
  /** 需要随包脱敏的日志文件（绝对路径 + 包内相对名）。 */
  logs?: ReadonlyArray<{ name: string; path: string }>
  now?: () => number
  retention?: number
  throttleMs?: number
}

export interface DiagnosticsFileEntry {
  path: string
  sha256: string
  bytes: number
  redactions: number
  redaction_patterns: Record<string, number>
  text: boolean
}

export interface DiagnosticsBundleResult {
  bundleId: string
  dir: string
  archivePath: string
  archiveSha256: string
  archiveBytes: number
  manifestPath: string
  files: DiagnosticsFileEntry[]
  /** 全部文件的替换次数合计（0 = 命中规则为零；不代表「保证无秘密」）。 */
  redactions: number
}

function sha256OfText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 120) || 'log'
}

function readSchemaState(store: EngineStore): {
  application_id: number
  user_version: number
  expected_version: number
  migrated_from: number | null
  tables: number
  fts_rows: { events: number; task_log: number; artifacts: number; artifacts_registered: number }
  deletion_records: number
} {
  const scalar = (sql: string): number => {
    const row = store.db.prepare(sql).get() as { n?: number } | undefined
    return Number(row?.n ?? 0)
  }
  const pragma = (name: string): number => {
    const row = store.db.prepare(`PRAGMA ${name}`).get() as Record<string, unknown> | undefined
    return Number(row?.[name] ?? 0)
  }
  const counts = store.countArtifactRows()
  return {
    application_id: pragma('application_id') || APPLICATION_ID,
    user_version: pragma('user_version'),
    expected_version: SCHEMA_VERSION,
    migrated_from: store.migratedFrom,
    tables: scalar("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'"),
    fts_rows: {
      events: scalar('SELECT count(*) AS n FROM event_fts'),
      task_log: scalar('SELECT count(*) AS n FROM task_log_fts'),
      artifacts: counts.indexed,
      artifacts_registered: counts.registered,
    },
    deletion_records: scalar('SELECT count(*) AS n FROM deletion_records'),
  }
}

/**
 * 诊断包（契约 §6）：组合快照 + manifest 汇总 + schema / 迁移状态 + 最近演练 + 脱敏日志。
 *
 * **默认去敏**且**落包前逐文件扫描**：每个文本文件先 redact 再写入包；
 * 二进制文件不入包（诊断包只要文本证据），manifest 记录每个文件的替换次数。
 */
export async function buildDiagnosticsBundleAsync(input: DiagnosticsBundleInput): Promise<DiagnosticsBundleResult> {
  const now = input.now ?? Date.now
  const bundleId = `diag_${new Date(now()).toISOString().replace(/[:.]/gu, '-')}_${randomUUID().slice(0, 6)}`
  const dir = join(input.outRoot, bundleId)
  const staging = join(input.outRoot, `.tmp-${bundleId}-${process.pid}`)
  mkdirSync(staging, { recursive: true, mode: 0o700 })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const files: DiagnosticsFileEntry[] = []
  let redactions = 0

  const writeEntry = (relative: string, content: string): void => {
    const target = join(staging, ...relative.split('/'))
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    const redacted = redactText(content)
    writeFileSync(target, redacted.text, { encoding: 'utf8', mode: 0o600 })
    files.push({
      path: relative,
      sha256: sha256OfText(redacted.text),
      bytes: Buffer.byteLength(redacted.text, 'utf8'),
      redactions: redacted.report.redactions,
      redaction_patterns: redacted.report.patterns,
      text: true,
    })
    redactions += redacted.report.redactions
  }

  const summary = {
    format: 'personal-agent/diagnostics@1',
    generated_at: new Date(now()).toISOString(),
    schema: readSchemaState(input.store),
    backups: listBackups(input.store, {
      dbPath: input.store.dbPath,
      backupDir: input.backupDir,
      ...(input.retention === undefined ? {} : { retention: input.retention }),
      ...(input.throttleMs === undefined ? {} : { throttleMs: input.throttleMs }),
      now,
    }),
    terminal_logs_root: TERMINAL_LOGS_DIR,
    spill_root: DEFAULT_SPILL_ROOT,
    attachment_home: DEFAULT_ATTACHMENT_HOME,
    redaction: {
      rule: '凭证 / token / cookie / API key / 私钥 / 密码赋值 → [REDACTED]',
      placeholder: REDACTED,
      scope: '每个随包文本文件在写入前扫描；二进制不入包',
    },
  }
  writeEntry('summary.json', `${JSON.stringify(summary, null, 2)}\n`)
  if (input.combo === null || input.combo === undefined) {
    writeEntry('composition.txt', '（本次诊断包没有组合投影：入口未注入 provider）\n')
  } else {
    writeEntry('composition.txt', input.combo.dump.endsWith('\n') ? input.combo.dump : `${input.combo.dump}\n`)
  }
  const drillLog = drillLogPath(input.backupDir)
  writeEntry('drill-log.jsonl', existsSync(drillLog) ? readFileSync(drillLog, 'utf8') : '')

  for (const log of input.logs ?? []) {
    if (!existsSync(log.path)) continue
    const relative = `logs/${sanitizeSegment(log.name)}.log`
    const target = join(staging, ...relative.split('/'))
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    const outcome = redactFileTo(log.path, target)
    if (!outcome.text) continue
    files.push({
      path: relative,
      sha256: sha256File(target),
      bytes: statSync(target).size,
      redactions: outcome.redactions,
      redaction_patterns: outcome.patterns,
      text: true,
    })
    redactions += outcome.redactions
  }

  const manifest: Record<string, unknown> = {
    format: 'personal-agent/diagnostics-manifest@1',
    bundle_id: bundleId,
    created_at: now(),
    schema_version: SCHEMA_VERSION,
    files,
    redactions,
  }
  const manifestPath = join(dir, 'manifest.json')
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })

  const archivePath = join(dir, 'diagnostics.tar.gz')
  const entries = collectArchiveEntries(staging, bundleId)
  const written = await writeTarGz(archivePath, entries)
  manifest.archive = { path: 'diagnostics.tar.gz', sha256: written.sha256, bytes: written.bytes }
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  rmSync(staging, { recursive: true, force: true })
  return {
    bundleId,
    dir,
    archivePath,
    archiveSha256: written.sha256,
    archiveBytes: written.bytes,
    manifestPath,
    files,
    redactions,
  }
}
