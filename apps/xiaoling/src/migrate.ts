import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  statSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { BackupManager, vacuumInto } from '../../../packages/core-services/backup/src/index.ts'
import { EngineStore, SCHEMA_VERSION } from '../../../packages/core-services/persistence/src/index.ts'

export interface XiaolingMigrateOptions {
  from: string
  to: string
  dryRun?: boolean
  backupDir?: string
  skipBackup?: boolean
  now?: () => number
}

export interface XiaolingMigrateCounts {
  sessions: number
  sessionEvents: number
  sessionSettings: number
  sessionInputs: number
  sessionInputEvents: number
  compactionRecords: number
  compactionScan: number
  assistantSchedules: number
  assistantScheduleFires: number
  sessionFiles: number
  usageLedger: number
  guardrailConfigs: number
  personalMemories: number
  episodes: number
  copiedConfigs: number
  copiedSessionFiles: number
  copiedCompactionArtifacts: number
  copiedAttachments: number
}

export interface XiaolingMigrateReport {
  dryRun: boolean
  from: string
  to: string
  backupSnapshotId: string | null
  backupDir: string | null
  counts: XiaolingMigrateCounts
  missingFiles: string[]
  verified: boolean
}

const ASSISTANT_USAGE_PURPOSES = [
  'assistant_chat',
  'scheduled_task',
  'memory_extract',
  'personal_memory_extract',
  'vision_proxy',
] as const

const CONFIG_FILENAMES = ['providers.json', 'search-provider.json', 'credentials.yaml'] as const
const COMPANION_DB_FILENAMES = ['personal-memory.db', 'assistant-episodes.db'] as const
const ATTACHMENTS_SKIP_DIRS = new Set(['parsed-cache'])

function decodeOriginValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed === 'assistant') return 'assistant'
  try {
    const parsed = JSON.parse(trimmed) as unknown
    return typeof parsed === 'string' ? parsed : null
  } catch {
    return null
  }
}

function tableExists(db: DatabaseSync, tableName: string): boolean {
  const row = db
    .prepare("SELECT 1 AS hit FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName) as { hit: number } | undefined
  return row !== undefined
}

function tableColumns(db: DatabaseSync, tableName: string): string[] {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>
  return rows.map((row) => String(row.name))
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

function isWithinDir(root: string, candidate: string): boolean {
  const rel = relative(resolvePath(root), resolvePath(candidate))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function ensureSecureDir(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dirPath, 0o700)
  } catch {
    // 尽力收紧权限
  }
}

function copySecureFile(src: string, dst: string): void {
  ensureSecureDir(dirname(dst))
  copyFileSync(src, dst)
  chmodSync(dst, 0o600)
}

function collectAssistantSessionIds(srcDb: DatabaseSync): Set<string> {
  const ids = new Set<string>()
  const existingSessions = new Set(
    (srcDb.prepare('SELECT id FROM sessions').all() as Array<{ id: string }>).map((row) => String(row.id)),
  )
  if (tableExists(srcDb, 'session_settings')) {
    const rows = srcDb
      .prepare("SELECT session_id, value FROM session_settings WHERE key = 'session.origin'")
      .all() as Array<{ session_id: string; value: string }>
    for (const row of rows) {
      if (decodeOriginValue(row.value) === 'assistant' && existingSessions.has(String(row.session_id))) {
        ids.add(String(row.session_id))
      }
    }
  }
  if (tableExists(srcDb, 'assistant_schedules')) {
    const rows = srcDb
      .prepare('SELECT source_session_id, result_session_id FROM assistant_schedules')
      .all() as Array<{ source_session_id: string | null; result_session_id: string | null }>
    for (const row of rows) {
      if (typeof row.source_session_id === 'string' && existingSessions.has(row.source_session_id)) {
        ids.add(row.source_session_id)
      }
      if (typeof row.result_session_id === 'string' && existingSessions.has(row.result_session_id)) {
        ids.add(row.result_session_id)
      }
    }
  }
  return ids
}

function countTableRows(db: DatabaseSync, tableName: string): number {
  if (!tableExists(db, tableName)) return 0
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM ${tableName}`).get() as { cnt: number }
  return Number(row.cnt)
}

function countAttachments(rootDir: string): number {
  if (!existsSync(rootDir)) return 0
  let total = 0
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (ATTACHMENTS_SKIP_DIRS.has(entry.name)) continue
        visit(join(dir, entry.name))
        continue
      }
      if (entry.isFile()) total += 1
    }
  }
  visit(rootDir)
  return total
}

function copyAttachmentsTree(srcRoot: string, dstRoot: string): number {
  if (!existsSync(srcRoot)) return 0
  let copied = 0
  const visit = (srcDir: string, dstDir: string): void => {
    for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue
      const srcPath = join(srcDir, entry.name)
      const dstPath = join(dstDir, entry.name)
      if (entry.isDirectory()) {
        if (ATTACHMENTS_SKIP_DIRS.has(entry.name)) continue
        visit(srcPath, dstPath)
        continue
      }
      if (!entry.isFile()) continue
      try {
        if (lstatSync(srcPath).isSymbolicLink()) continue
      } catch {
        continue
      }
      copySecureFile(srcPath, dstPath)
      copied += 1
    }
  }
  visit(srcRoot, dstRoot)
  return copied
}

function assertIntegrity(dbPath: string, checkForeignKeys: boolean): void {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const check = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined
    if (check?.integrity_check !== 'ok') {
      throw new Error(`数据库完整性校验失败（${dbPath}）：${JSON.stringify(check)}`)
    }
    if (checkForeignKeys) {
      const fk = db.prepare('PRAGMA foreign_key_check').all()
      if (fk.length > 0) {
        throw new Error(`数据库外键约束校验失败（${dbPath}）：共 ${String(fk.length)} 处`)
      }
    }
  } finally {
    db.close()
  }
}

function queryUsageRows(srcDb: DatabaseSync, sessionIds: readonly string[]): Array<Record<string, unknown>> {
  if (!tableExists(srcDb, 'usage_ledger')) return []
  const purposeList = ASSISTANT_USAGE_PURPOSES.map(() => '?').join(', ')
  if (sessionIds.length === 0) {
    return srcDb
      .prepare(
        `SELECT * FROM usage_ledger
         WHERE task_id IS NULL
           AND (session_id IN ('__memory__', '__vision_proxy__')
                OR json_extract(extras, '$.purpose') IN (${purposeList}))
         ORDER BY id`,
      )
      .all(...ASSISTANT_USAGE_PURPOSES) as Array<Record<string, unknown>>
  }
  const sidMarks = placeholders(sessionIds.length)
  return srcDb
    .prepare(
      `SELECT * FROM usage_ledger
       WHERE task_id IS NULL
         AND (session_id IN (${sidMarks})
              OR session_id IN ('__memory__', '__vision_proxy__')
              OR json_extract(extras, '$.purpose') IN (${purposeList}))
       ORDER BY id`,
    )
    .all(...sessionIds, ...ASSISTANT_USAGE_PURPOSES) as Array<Record<string, unknown>>
}

function filterRowsBySessionIds(
  srcDb: DatabaseSync,
  tableName: string,
  sessionCol: string,
  sessionIds: readonly string[],
  orderBy?: string,
): Array<Record<string, unknown>> {
  if (!tableExists(srcDb, tableName) || sessionIds.length === 0) return []
  const marks = placeholders(sessionIds.length)
  const order = orderBy === undefined ? '' : ` ORDER BY ${orderBy}`
  return srcDb
    .prepare(`SELECT * FROM ${tableName} WHERE ${sessionCol} IN (${marks})${order}`)
    .all(...sessionIds) as Array<Record<string, unknown>>
}

function allTableRows(srcDb: DatabaseSync, tableName: string, orderBy?: string): Array<Record<string, unknown>> {
  if (!tableExists(srcDb, tableName)) return []
  const order = orderBy === undefined ? '' : ` ORDER BY ${orderBy}`
  return srcDb.prepare(`SELECT * FROM ${tableName}${order}`).all() as Array<Record<string, unknown>>
}

function insertIntersectingRows(
  dstDb: DatabaseSync,
  srcDb: DatabaseSync,
  tableName: string,
  rows: readonly Record<string, unknown>[],
  transformRow?: (row: Record<string, unknown>) => Record<string, unknown>,
  replace = false,
): number {
  if (rows.length === 0) return 0
  const srcCols = new Set(tableColumns(srcDb, tableName))
  const cols = tableColumns(dstDb, tableName).filter((col) => srcCols.has(col))
  if (cols.length === 0) return 0
  const colList = cols.join(', ')
  const marks = placeholders(cols.length)
  const verb = replace ? 'INSERT OR REPLACE' : 'INSERT'
  const stmt = dstDb.prepare(`${verb} INTO ${tableName} (${colList}) VALUES (${marks})`)
  for (const raw of rows) {
    const row = transformRow === undefined ? raw : transformRow(raw)
    const values = cols.map((col) => {
      const v = row[col]
      return v === undefined ? null : (v as string | number | Uint8Array | null)
    })
    stmt.run(...values)
  }
  return rows.length
}

export function migrateToXiaolingHome(options: XiaolingMigrateOptions): XiaolingMigrateReport {
  const from = resolvePath(options.from)
  const to = resolvePath(options.to)
  const dryRun = options.dryRun === true
  const skipBackup = options.skipBackup === true
  const now = options.now ?? Date.now

  if (from === to) {
    throw new Error(`源目录与目标目录不能相同：${from}`)
  }
  const srcEngineDbPath = join(from, 'engine.db')
  if (!existsSync(srcEngineDbPath)) {
    throw new Error(`源目录缺少 engine.db：${srcEngineDbPath}`)
  }
  if (!dryRun) {
    for (const dbName of ['engine.db', ...COMPANION_DB_FILENAMES]) {
      const targetFile = join(to, dbName)
      if (existsSync(targetFile)) {
        throw new Error(`目标目录已存在 ${dbName}，拒绝覆盖：${targetFile}`)
      }
    }
  }

  let backupSnapshotId: string | null = null
  let backupDirUsed: string | null = null
  let snapshotDirPath: string | null = null

  if (!dryRun && !skipBackup) {
    const backupDir = resolvePath(options.backupDir ?? join(from, 'backups'))
    const workspaceDir = join(from, 'workspace')
    const manager = new BackupManager({
      dbPath: srcEngineDbPath,
      backupDir,
      ...(existsSync(workspaceDir) ? { workspaceDir } : {}),
      engineSchemaVersion: () => SCHEMA_VERSION,
      now,
    })
    const snapshot = manager.createSnapshot({ trigger: 'pre-migration' })
    if (!snapshot.ok || snapshot.dir === null || snapshot.snapshot_id === null) {
      throw new Error(`迁前备份失败（${snapshot.phase ?? 'unknown'}）：${snapshot.error ?? '未知错误'}`)
    }
    backupSnapshotId = snapshot.snapshot_id
    backupDirUsed = backupDir
    snapshotDirPath = snapshot.dir
  }

  const readEnginePath = snapshotDirPath !== null ? join(snapshotDirPath, 'engine.db') : srcEngineDbPath
  const srcDb = new DatabaseSync(readEnginePath, { readOnly: true })
  const missingFiles: string[] = []

  try {
    const assistantSessionIds = collectAssistantSessionIds(srcDb)
    const sidList = [...assistantSessionIds].sort()

    const sessionRows = filterRowsBySessionIds(srcDb, 'sessions', 'id', sidList, 'created_at, id')
    const eventRows = filterRowsBySessionIds(srcDb, 'session_events', 'session_id', sidList, 'session_id, seq')
    const settingRows = filterRowsBySessionIds(srcDb, 'session_settings', 'session_id', sidList)
    const inputRows = filterRowsBySessionIds(srcDb, 'session_inputs', 'session_id', sidList, 'created_at')
    const inputEventRows = filterRowsBySessionIds(srcDb, 'session_input_events', 'session_id', sidList, 'event_id')
    const compactionRows = filterRowsBySessionIds(srcDb, 'compaction_records', 'session_id', sidList, 'occurred_at')
    const compactionScanRows = filterRowsBySessionIds(srcDb, 'compaction_scan', 'session_id', sidList)
    const scheduleRows = allTableRows(srcDb, 'assistant_schedules', 'created_at')
    const scheduleFireRows = allTableRows(srcDb, 'assistant_schedule_fires', 'due_at')
    const sessionFileRows = filterRowsBySessionIds(srcDb, 'session_files', 'session_id', sidList, 'created_at')
    const usageRows = queryUsageRows(srcDb, sidList)
    const guardrailRows = allTableRows(srcDb, 'guardrail_configs', 'version')

    const srcMemoryDbPath = snapshotDirPath !== null && existsSync(join(snapshotDirPath, 'personal-memory.db'))
      ? join(snapshotDirPath, 'personal-memory.db')
      : join(from, 'personal-memory.db')
    const srcEpisodesDbPath = snapshotDirPath !== null && existsSync(join(snapshotDirPath, 'assistant-episodes.db'))
      ? join(snapshotDirPath, 'assistant-episodes.db')
      : join(from, 'assistant-episodes.db')

    let personalMemoriesCount = 0
    if (existsSync(srcMemoryDbPath)) {
      const memDb = new DatabaseSync(srcMemoryDbPath, { readOnly: true })
      try {
        personalMemoriesCount = countTableRows(memDb, 'personal_memories')
      } finally {
        memDb.close()
      }
    }

    let episodesCount = 0
    if (existsSync(srcEpisodesDbPath)) {
      const epDb = new DatabaseSync(srcEpisodesDbPath, { readOnly: true })
      try {
        episodesCount = countTableRows(epDb, 'assistant_session_episodes')
      } finally {
        epDb.close()
      }
    }

    const srcArtifactsDir = join(from, 'artifacts')
    const dstArtifactsDir = join(to, 'artifacts')

    const existingConfigs = CONFIG_FILENAMES.filter((name) => {
      const full = join(from, name)
      return existsSync(full) && statSync(full).isFile()
    })

    const sessionFilePairs: Array<{ src: string; dst: string; relPath: string }> = []
    for (const row of sessionFileRows) {
      const relPath = typeof row.rel_path === 'string' ? row.rel_path : ''
      if (relPath.length === 0) continue
      const candidate = join(srcArtifactsDir, relPath)
      if (!isWithinDir(srcArtifactsDir, candidate)) {
        missingFiles.push(`artifacts/${relPath}`)
        continue
      }
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        sessionFilePairs.push({ src: candidate, dst: join(dstArtifactsDir, relPath), relPath })
      } else {
        missingFiles.push(`artifacts/${relPath}`)
      }
    }

    const compactionArtifactMap = new Map<string, { src: string; dst: string }>()
    for (const row of compactionRows) {
      const rawPath = typeof row.artifact_path === 'string' ? row.artifact_path : ''
      if (rawPath.length === 0) continue
      const resolvedRaw = isAbsolute(rawPath) ? resolvePath(rawPath) : resolvePath(srcArtifactsDir, rawPath)
      if (!isWithinDir(srcArtifactsDir, resolvedRaw)) {
        missingFiles.push(rawPath)
        continue
      }
      const rel = relative(resolvePath(srcArtifactsDir), resolvedRaw)
      if (existsSync(resolvedRaw) && statSync(resolvedRaw).isFile()) {
        compactionArtifactMap.set(rawPath, { src: resolvedRaw, dst: join(dstArtifactsDir, rel) })
      } else {
        missingFiles.push(`artifacts/${rel}`)
      }
    }

    const srcAttachmentsRoot = join(from, 'attachments', 'v1')
    const attachmentsCount = countAttachments(srcAttachmentsRoot)

    const counts: XiaolingMigrateCounts = {
      sessions: sessionRows.length,
      sessionEvents: eventRows.length,
      sessionSettings: settingRows.length,
      sessionInputs: inputRows.length,
      sessionInputEvents: inputEventRows.length,
      compactionRecords: compactionRows.length,
      compactionScan: compactionScanRows.length,
      assistantSchedules: scheduleRows.length,
      assistantScheduleFires: scheduleFireRows.length,
      sessionFiles: sessionFileRows.length,
      usageLedger: usageRows.length,
      guardrailConfigs: guardrailRows.length,
      personalMemories: personalMemoriesCount,
      episodes: episodesCount,
      copiedConfigs: existingConfigs.length,
      copiedSessionFiles: sessionFilePairs.length,
      copiedCompactionArtifacts: compactionArtifactMap.size,
      copiedAttachments: attachmentsCount,
    }

    if (dryRun) {
      return {
        dryRun: true,
        from,
        to,
        backupSnapshotId: null,
        backupDir: null,
        counts,
        missingFiles,
        verified: true,
      }
    }

    ensureSecureDir(to)
    ensureSecureDir(dstArtifactsDir)

    const dstEngineDbPath = join(to, 'engine.db')
    const store = new EngineStore({ dbPath: dstEngineDbPath, artifactsDir: dstArtifactsDir })
    try {
      store.transaction((s) => {
        insertIntersectingRows(s.db, srcDb, 'sessions', sessionRows)
        insertIntersectingRows(s.db, srcDb, 'session_events', eventRows)
        insertIntersectingRows(s.db, srcDb, 'session_settings', settingRows)
        insertIntersectingRows(s.db, srcDb, 'session_inputs', inputRows)
        insertIntersectingRows(s.db, srcDb, 'session_input_events', inputEventRows)
        insertIntersectingRows(s.db, srcDb, 'compaction_records', compactionRows, (row) => {
          const rawPath = typeof row.artifact_path === 'string' ? row.artifact_path : ''
          const mapped = compactionArtifactMap.get(rawPath)
          return mapped === undefined ? row : { ...row, artifact_path: mapped.dst }
        })
        insertIntersectingRows(s.db, srcDb, 'compaction_scan', compactionScanRows)
        insertIntersectingRows(s.db, srcDb, 'assistant_schedules', scheduleRows)
        insertIntersectingRows(s.db, srcDb, 'assistant_schedule_fires', scheduleFireRows)
        insertIntersectingRows(s.db, srcDb, 'session_files', sessionFileRows)
        insertIntersectingRows(s.db, srcDb, 'usage_ledger', usageRows)
        insertIntersectingRows(s.db, srcDb, 'guardrail_configs', guardrailRows, undefined, true)
      })
      store.rebuildFts()
    } finally {
      store.close()
    }
    chmodSync(dstEngineDbPath, 0o600)
    assertIntegrity(dstEngineDbPath, true)

    if (existsSync(srcMemoryDbPath)) {
      const dstMemoryDbPath = join(to, 'personal-memory.db')
      vacuumInto(srcMemoryDbPath, dstMemoryDbPath)
      chmodSync(dstMemoryDbPath, 0o600)
      assertIntegrity(dstMemoryDbPath, false)
    }

    if (existsSync(srcEpisodesDbPath)) {
      const dstEpisodesDbPath = join(to, 'assistant-episodes.db')
      vacuumInto(srcEpisodesDbPath, dstEpisodesDbPath)
      chmodSync(dstEpisodesDbPath, 0o600)
      assertIntegrity(dstEpisodesDbPath, false)
    }

    let copiedConfigs = 0
    for (const configName of existingConfigs) {
      copySecureFile(join(from, configName), join(to, configName))
      copiedConfigs += 1
    }

    let copiedSessionFiles = 0
    for (const pair of sessionFilePairs) {
      copySecureFile(pair.src, pair.dst)
      copiedSessionFiles += 1
    }

    let copiedCompactionArtifacts = 0
    for (const pair of compactionArtifactMap.values()) {
      copySecureFile(pair.src, pair.dst)
      copiedCompactionArtifacts += 1
    }

    const copiedAttachments = copyAttachmentsTree(srcAttachmentsRoot, join(to, 'attachments', 'v1'))

    return {
      dryRun: false,
      from,
      to,
      backupSnapshotId,
      backupDir: backupDirUsed,
      counts: {
        ...counts,
        copiedConfigs,
        copiedSessionFiles,
        copiedCompactionArtifacts,
        copiedAttachments,
      },
      missingFiles,
      verified: true,
    }
  } finally {
    srcDb.close()
  }
}

function parseArgValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.findIndex((arg) => arg === name || arg.startsWith(`${name}=`))
  if (index === -1) return undefined
  return argv[index]?.startsWith(`${name}=`) ? argv[index]?.slice(name.length + 1) : argv[index + 1]
}

function hasFlag(argv: readonly string[], name: string): boolean {
  return argv.includes(name)
}

function runCli(argv: readonly string[]): number {
  const from = parseArgValue(argv, '--from')
  const to = parseArgValue(argv, '--to')
  if (from === undefined || from.trim().length === 0 || to === undefined || to.trim().length === 0) {
    process.stderr.write('用法：node apps/xiaoling/src/migrate.ts --from <源目录> --to <目标目录> [--dry-run] [--backup-dir <目录>] [--skip-backup]\n')
    return 1
  }
  const backupDir = parseArgValue(argv, '--backup-dir')
  const report = migrateToXiaolingHome({
    from: from.trim(),
    to: to.trim(),
    dryRun: hasFlag(argv, '--dry-run'),
    skipBackup: hasFlag(argv, '--skip-backup'),
    ...(backupDir === undefined || backupDir.trim().length === 0 ? {} : { backupDir: backupDir.trim() }),
  })
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  return 0
}

const entryPath = process.argv[1]
if (entryPath !== undefined && resolvePath(entryPath) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runCli(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`xiaoling migrate: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
