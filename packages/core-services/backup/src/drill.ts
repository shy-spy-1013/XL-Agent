import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  foreignKeyViolationCount,
  integrityCheck,
  openReadOnlyDatabase,
  pendingRuns,
  pragmaUserVersion,
} from './db.ts'
import { isInsideParent, removeTree, sha256File } from './fs-utils.ts'
import { appendDrillLog } from './journal.ts'
import { SNAPSHOT_COMBO_FILENAME, SNAPSHOT_DB_FILENAME } from './layout.ts'
import { extraDbPathsOf, readManifest, verifySnapshot } from './manifest.ts'
import { resolveSnapshotDir } from './snapshots.ts'
import {
  backupError,
  type BackupAlert,
  type DrillLogEntry,
  type DrillResult,
  type DrillSchemaCheck,
  type PendingRun,
  type SnapshotManifest,
  type VerifyReport,
} from './types.ts'

/**
 * 恢复演练（任务卡 §2.5 / V4）。
 *
 * 铁律：**演练永远不碰生产库**。流程是「把快照复制到一个独立临时目录 →
 * 在副本上做全部校验」，生产库只被读取过一次（快照时），演练阶段连打开都不打开。
 * 恢复目标也永远由调用方显式给出（CLI 只接受 `--to <dir>`，目标已存在即拒）。
 *
 * 演练发现损坏时**记录结果、不重试掩盖**：`drill-log.jsonl` 追加一行 FAIL，
 * 返回结果里逐条列出问题（哪个文件哈希不符、integrity_check 说了什么）。
 */
export interface DrillOptions {
  backupDir: string
  snapshotId?: string
  /** 当前引擎的 schema 版本（由调用方注入：本包不 import persistence）。 */
  expectedSchemaVersion: number
  now: () => number
  /** 临时目录的父目录（测试注入；默认系统临时目录）。 */
  tempBaseDir?: string
  /** 保留恢复出来的目录（默认演练完即删）。 */
  keepTemp?: boolean
  onAlert?: (alert: BackupAlert) => void
}

function schemaCheck(manifestVersion: number, databaseVersion: number, engineVersion: number): DrillSchemaCheck {
  if (manifestVersion !== databaseVersion) {
    return {
      manifest: manifestVersion,
      database: databaseVersion,
      engine: engineVersion,
      status: 'inconsistent',
      message: `清单记录 schema v${manifestVersion}，库内 user_version=v${databaseVersion}：manifest 与库文件不符（清单被改或拷错文件）`,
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
      message: `备份是旧版本（schema v${databaseVersion} < 当前 v${engineVersion}）：恢复后打开时会由迁移链逐级升级；`
        + '直接用当前引擎只读打开会明确报版本不符（不静默读旧库）',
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

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * P3-7：演练在「读到清单 / 复制快照」阶段就失败时也要落一行 drill-log。
 * 以前 MANIFEST_MISSING 直接抛错、drill-log 0 行，`pnpm backup status` 看不到
 * 「这份快照根本演练不了」——这比演练失败更该被记录。
 */
function logEarlyFailure(
  backupDir: string,
  snapshotId: string,
  at: number,
  message: string,
): void {
  appendDrillLog(backupDir, {
    at,
    snapshot_id: snapshotId,
    outcome: 'FAIL',
    duration_ms: 0,
    restored: false,
    problems: [message],
    missing: [],
    schema: null,
    integrity: 'not-checked',
    foreign_key_violations: 0,
    pending_run_count: 0,
  })
}

function describeMismatches(verify: VerifyReport): string[] {
  return verify.mismatches.map((mismatch) => {
    if (mismatch.kind === 'missing') return `清单里的文件不存在：${mismatch.path}`
    if (mismatch.kind === 'unlisted') return `目录里有清单之外的文件：${mismatch.path}`
    if (mismatch.kind === 'integrity') return `库完整性未通过：${mismatch.path}（${mismatch.actual ?? 'unknown'}）`
    return `哈希不符：${mismatch.path}（期望 ${mismatch.expected}，实际 ${mismatch.actual}）`
  })
}

export function runDrill(options: DrillOptions): DrillResult {
  const startedAt = options.now()
  const entry = resolveSnapshotDir(options.backupDir, options.snapshotId)
  const tempBase = options.tempBaseDir ?? tmpdir()
  // P3-14：临时目录落在快照目录内部会「复制自己」——直接拒绝，不留给 fs 抛裸错。
  if (isInsideParent(entry.dir, tempBase)) {
    throw backupError(
      'DRILL_TEMP_INSIDE_SNAPSHOT',
      `演练临时目录不能放在快照目录里：${tempBase}（快照 ${entry.id}）`,
    )
  }
  let manifest: SnapshotManifest
  try {
    manifest = readManifest(entry.dir)
  } catch (error) {
    logEarlyFailure(options.backupDir, entry.id, startedAt, `清单不可读：${describeError(error)}`)
    throw error
  }
  const problems: string[] = []

  mkdirSync(tempBase, { recursive: true })
  const tempRoot = mkdtempSync(join(tempBase, `agent-backup-drill-`))
  const restoredDir = join(tempRoot, manifest.snapshot_id)
  let kept = false

  try {
    try {
      cpSync(entry.dir, restoredDir, { recursive: true, preserveTimestamps: true })
    } catch (error) {
      logEarlyFailure(options.backupDir, entry.id, startedAt, `复制快照失败：${describeError(error)}`)
      throw error
    }

    const verify = verifySnapshot({ dir: restoredDir, manifest, checkDbIntegrity: false })
    problems.push(...describeMismatches(verify))

    // 哈希对不上或内容与清单不一致都算演练 FAIL（清单被改 / 文件被换）。
    if (manifest.combo !== null) {
      const comboFile = join(restoredDir, SNAPSHOT_COMBO_FILENAME)
      if (!existsSync(comboFile)) {
        problems.push(`清单记录了 Profile/组合快照，但快照目录缺少 ${SNAPSHOT_COMBO_FILENAME}`)
      } else {
        const comboHash = sha256File(comboFile)
        if (comboHash !== manifest.combo.hash) {
          problems.push(
            `组合快照哈希不符：${SNAPSHOT_COMBO_FILENAME}（期望 ${manifest.combo.hash}，实际 ${comboHash}）`,
          )
        }
        if (readFileSync(comboFile, 'utf8') !== manifest.combo.dump) {
          problems.push(`组合快照内容与清单不一致：${SNAPSHOT_COMBO_FILENAME} 与 manifest.combo.dump 不同（清单被改或拷错文件）`)
        }
      }
    }

    const dbFile = join(restoredDir, SNAPSHOT_DB_FILENAME)
    let integrity = 'not-checked'
    let violations = 0
    let schema: DrillSchemaCheck | null = null
    let runs: PendingRun[] = []
    let runTotal = 0

    if (!existsSync(dbFile)) {
      problems.push(`快照缺少数据库文件：${SNAPSHOT_DB_FILENAME}`)
    } else {
      const db = openReadOnlyDatabase(dbFile)
      try {
        integrity = integrityCheck(db)
        if (integrity !== 'ok') problems.push(`integrity_check 未通过：${integrity}`)
        violations = foreignKeyViolationCount(db)
        if (violations > 0) problems.push(`外键引用检查发现 ${violations} 条悬空引用（foreign_key_check）`)
        schema = schemaCheck(manifest.schema_version, pragmaUserVersion(db), options.expectedSchemaVersion)
        if (schema.message !== null && schema.status !== 'older-requires-migration') problems.push(schema.message)
        const pending = pendingRuns(db)
        runs = pending.runs
        runTotal = pending.total
      } finally {
        db.close()
      }
    }

    const extraDbs: Record<string, string> = {}
    for (const dbName of extraDbPathsOf(manifest)) {
      const extraFile = join(restoredDir, dbName)
      if (!existsSync(extraFile)) {
        problems.push(`快照缺少伴生数据库文件：${dbName}`)
        continue
      }
      try {
        const extraDb = openReadOnlyDatabase(extraFile)
        let extraIntegrity = 'unknown'
        try {
          extraIntegrity = integrityCheck(extraDb)
        } finally {
          extraDb.close()
        }
        extraDbs[dbName] = extraIntegrity
        if (extraIntegrity !== 'ok') {
          problems.push(`伴生库 ${dbName} integrity_check 未通过：${extraIntegrity}`)
        }
      } catch (error) {
        const message = describeError(error)
        extraDbs[dbName] = message
        problems.push(`伴生库 ${dbName} integrity_check 未通过：${message}`)
      }
    }

    kept = options.keepTemp === true
    const result: DrillResult = {
      outcome: problems.length === 0 ? 'PASS' : 'FAIL',
      ok: problems.length === 0,
      snapshot_id: manifest.snapshot_id,
      created_at: manifest.created_at,
      started_at: startedAt,
      duration_ms: Math.max(0, options.now() - startedAt),
      restored_dir: kept ? restoredDir : null,
      verify,
      integrity,
      ...(Object.keys(extraDbs).length === 0 ? {} : { extra_dbs: extraDbs }),
      foreign_key_violations: violations,
      schema,
      pending_runs: runs,
      pending_run_count: runTotal,
      missing: [...manifest.missing],
      problems,
    }

    const logEntry: DrillLogEntry = {
      at: result.started_at,
      snapshot_id: result.snapshot_id,
      outcome: result.outcome,
      duration_ms: result.duration_ms,
      restored: kept,
      problems: result.problems,
      missing: result.missing,
      schema: result.schema,
      integrity: result.integrity,
      foreign_key_violations: result.foreign_key_violations,
      pending_run_count: result.pending_run_count,
    }
    appendDrillLog(options.backupDir, logEntry)
    if (!result.ok) {
      options.onAlert?.({
        at: result.started_at,
        source: 'drill',
        trigger: 'drill',
        phase: 'drill',
        message: `恢复演练失败（快照 ${result.snapshot_id}）：${result.problems.join('；')}`,
      })
    }
    return result
  } finally {
    if (!kept) removeTree(tempRoot)
  }
}
