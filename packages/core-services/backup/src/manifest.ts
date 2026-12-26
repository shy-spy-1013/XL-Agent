import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { integrityCheck, openReadOnlyDatabase } from './db.ts'
import { fileExists, listAllFilesRaw, sha256File, isSafeRelativePath } from './fs-utils.ts'
import {
  DEFAULT_EXTRA_DB_FILENAMES,
  MANIFEST_FILENAME,
  SNAPSHOT_DB_FILENAME,
} from './layout.ts'
import {
  backupError,
  type ComboSnapshot,
  type ExtraDbManifestSummary,
  type ManifestFile,
  type SnapshotManifest,
  type VerifyMismatch,
  type VerifyReport,
} from './types.ts'

/**
 * manifest 的写、读、校验。
 *
 * 纪律：manifest 是快照集的**自描述清单**——恢复演练只信它。
 * 所以读的时候**逐字段校验**（缺字段、类型不对、路径不合法都直接拒），
 * 不做「尽量凑合用」的宽容解析：一份被改过的清单必须失败，而不是被猜成另一个快照。
 */

const TRIGGERS = new Set(['write', 'manual', 'pre-migration', 'daily'])
const EXTRA_DB_FILENAME_RE = /^[a-z][a-z0-9._-]*\.db$/u

function manifestPath(dir: string): string {
  return join(dir, MANIFEST_FILENAME)
}

/** 写入 manifest（先写临时名再原子改名，避免半截 JSON 被当成清单）。 */
export function writeManifest(dir: string, manifest: SnapshotManifest): void {
  const target = manifestPath(dir)
  const temp = `${target}.tmp`
  writeFileSync(temp, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  renameSync(temp, target)
}

function fail(message: string): never {
  throw backupError('MANIFEST_INVALID', message)
}

function asNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`manifest.${field} 必须是数字`)
  return value
}

function asString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(`manifest.${field} 必须是非空字符串`)
  return value
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    fail(`manifest.${field} 必须是字符串数组`)
  }
  return value as string[]
}

function asFiles(value: unknown): ManifestFile[] {
  if (!Array.isArray(value)) fail('manifest.files 必须是数组')
  return (value as unknown[]).map((item, index) => {
    if (item === null || typeof item !== 'object') fail(`manifest.files[${index}] 必须是对象`)
    const record = item as Record<string, unknown>
    const path = asString(record['path'], `files[${index}].path`)
    if (!isSafeRelativePath(path)) fail(`manifest.files[${index}].path 非法：${path}`)
    const sha256 = asString(record['sha256'], `files[${index}].sha256`)
    if (!/^[0-9a-f]{64}$/u.test(sha256)) fail(`manifest.files[${index}].sha256 不是十六进制 sha256`)
    const bytes = asNumber(record['bytes'], `files[${index}].bytes`)
    if (bytes < 0) fail(`manifest.files[${index}].bytes 不能为负`)
    return { path, sha256, bytes }
  })
}

function asCombo(value: unknown): ComboSnapshot | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'object') fail('manifest.combo 必须是对象或 null')
  const record = value as Record<string, unknown>
  const profile = asString(record['profile'], 'combo.profile')
  const rows = asNumber(record['rows'], 'combo.rows')
  if (!Number.isInteger(rows) || rows < 0) fail('manifest.combo.rows 必须是 ≥0 的整数')
  const hash = asString(record['hash'], 'combo.hash')
  if (!/^[0-9a-f]{64}$/u.test(hash)) fail('manifest.combo.hash 不是十六进制 sha256')
  const dump = asString(record['dump'], 'combo.dump')
  // 只写不读会让恢复 / 演练工具看不到组合快照引用。
  const compositionSnapshotId = record['composition_snapshot_id']
  if (
    compositionSnapshotId !== undefined
    && (typeof compositionSnapshotId !== 'string' || compositionSnapshotId.length === 0)
  ) {
    fail('manifest.combo.composition_snapshot_id 必须是非空字符串（或省略）')
  }
  return {
    profile,
    rows,
    hash,
    dump,
    ...(compositionSnapshotId === undefined ? {} : { composition_snapshot_id: compositionSnapshotId }),
  }
}

function asExtraDbs(value: unknown): Record<string, ExtraDbManifestSummary> | undefined {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('manifest.extra_dbs 必须是对象')
  }
  const result: Record<string, ExtraDbManifestSummary> = {}
  for (const [name, summary] of Object.entries(value as Record<string, unknown>)) {
    if (!EXTRA_DB_FILENAME_RE.test(name) || name === SNAPSHOT_DB_FILENAME || !isSafeRelativePath(name)) {
      fail(`manifest.extra_dbs key 非法：${name}`)
    }
    if (summary === null || typeof summary !== 'object' || Array.isArray(summary)) {
      fail(`manifest.extra_dbs.${name} 必须是对象`)
    }
    const record = summary as Record<string, unknown>
    if (record['integrity'] !== 'ok') {
      fail(`manifest.extra_dbs.${name}.integrity 必须是 'ok'（收到 ${JSON.stringify(record['integrity'])}）`)
    }
    const tables = asNumber(record['tables'], `extra_dbs.${name}.tables`)
    if (!Number.isInteger(tables) || tables < 0) {
      fail(`manifest.extra_dbs.${name}.tables 必须是 ≥0 的整数`)
    }
    result[name] = { integrity: 'ok', tables }
  }
  return result
}

/** 列出清单涉及的全部伴生库相对路径（`extra_dbs` 键与默认伴生库文件名并集，去重保序）。 */
export function extraDbPathsOf(manifest: SnapshotManifest): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const name of Object.keys(manifest.extra_dbs ?? {})) {
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  const defaultSet = new Set<string>(DEFAULT_EXTRA_DB_FILENAMES)
  for (const file of manifest.files) {
    if (defaultSet.has(file.path) && !seen.has(file.path)) {
      seen.add(file.path)
      names.push(file.path)
    }
  }
  return names
}

/** 解析并校验 manifest 文本（导出给测试与 CLI 用；不读盘）。 */
export function parseManifest(text: string, sourceLabel = 'manifest.json'): SnapshotManifest {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    fail(`${sourceLabel} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (raw === null || typeof raw !== 'object') fail(`${sourceLabel} 必须是对象`)
  const record = raw as Record<string, unknown>

  const snapshotId = asString(record['snapshot_id'], 'snapshot_id')
  const trigger = asString(record['trigger'], 'trigger')
  if (!TRIGGERS.has(trigger)) fail(`manifest.trigger 非法：${trigger}`)
  const db = record['db']
  if (db === null || typeof db !== 'object') fail('manifest.db 必须是对象')
  const dbRecord = db as Record<string, unknown>
  if (dbRecord['integrity'] !== 'ok') fail(`manifest.db.integrity 必须是 'ok'（收到 ${JSON.stringify(dbRecord['integrity'])}）`)

  const configRaw = record['config']
  const config: SnapshotManifest['config'] = {}
  if (configRaw !== undefined) {
    if (configRaw === null || typeof configRaw !== 'object') fail('manifest.config 必须是对象')
    for (const [table, digest] of Object.entries(configRaw as Record<string, unknown>)) {
      if (digest === 'missing') {
        config[table] = 'missing'
        continue
      }
      if (digest === null || typeof digest !== 'object') fail(`manifest.config.${table} 非法`)
      const entry = digest as Record<string, unknown>
      config[table] = {
        rows: asNumber(entry['rows'], `config.${table}.rows`),
        version_column: entry['version_column'] === null ? null : asString(entry['version_column'], `config.${table}.version_column`),
        max_version: entry['max_version'] === null ? null : asNumber(entry['max_version'], `config.${table}.max_version`),
        latest_at: entry['latest_at'] === null || entry['latest_at'] === undefined
          ? null
          : asNumber(entry['latest_at'], `config.${table}.latest_at`),
      }
    }
  }

  const sourceRaw = record['source']
  const source = sourceRaw !== null && typeof sourceRaw === 'object'
    ? {
      db_path: asString((sourceRaw as Record<string, unknown>)['db_path'], 'source.db_path'),
      workspace_dir: (sourceRaw as Record<string, unknown>)['workspace_dir'] === null
        ? null
        : asString((sourceRaw as Record<string, unknown>)['workspace_dir'], 'source.workspace_dir'),
    }
    : { db_path: '', workspace_dir: null }

    const rawExtraDbs = asExtraDbs(record['extra_dbs'])
    return {
    snapshot_id: snapshotId,
    created_at: asNumber(record['created_at'], 'created_at'),
    schema_version: asNumber(record['schema_version'], 'schema_version'),
    trigger: trigger as SnapshotManifest['trigger'],
    throttle_ms: asNumber(record['throttle_ms'], 'throttle_ms'),
    files: asFiles(record['files']),
    missing: asStringArray(record['missing'], 'missing'),
    excluded: record['excluded'] === undefined ? [] : asStringArray(record['excluded'], 'excluded'),
    db: { integrity: 'ok', tables: asNumber(dbRecord['tables'], 'db.tables') },
    ...(rawExtraDbs === undefined ? {} : { extra_dbs: rawExtraDbs }),
    config,
    watermark: record['watermark'] === undefined || record['watermark'] === null
      ? null
      : asString(record['watermark'], 'watermark'),
    source,
    combo: asCombo(record['combo']),
  }
}

export function readManifest(dir: string): SnapshotManifest {
  const path = manifestPath(dir)
  if (!existsSync(path)) throw backupError('MANIFEST_MISSING', `快照缺少清单：${path}`)
  return parseManifest(readFileSync(path, 'utf8'), path)
}

/**
 * 校验快照目录与清单是否相符：
 * 1. 清单里每个文件都在、字节哈希一致；
 * 2. 目录里没有清单之外的文件（`.DS_Store` 与 `manifest.json` 本身除外）。
 *
 * 失败时 `mismatches` 逐条指认到文件（`path` + 期望/实际哈希），不写「校验失败」了事。
 */
export function verifySnapshot(options: {
  dir: string
  manifest?: SnapshotManifest
  checkDbIntegrity?: boolean
}): VerifyReport {
  const manifest = options.manifest ?? readManifest(options.dir)
  const mismatches: VerifyMismatch[] = []
  const listed = new Set<string>()
  const missingFiles = new Set<string>()

  for (const file of manifest.files) {
    listed.add(file.path)
    const absolute = join(options.dir, file.path)
    if (!fileExists(absolute)) {
      mismatches.push({ path: file.path, kind: 'missing' })
      missingFiles.add(file.path)
      continue
    }
    const actual = sha256File(absolute)
    if (actual !== file.sha256) {
      mismatches.push({ path: file.path, kind: 'hash', expected: file.sha256, actual })
    }
  }

  for (const relativePath of listAllFilesRaw(options.dir)) {
    if (relativePath === MANIFEST_FILENAME) continue
    if (relativePath === '.DS_Store') continue
    if (!listed.has(relativePath)) mismatches.push({ path: relativePath, kind: 'unlisted' })
  }

  let dbIntegrity: Record<string, string> | undefined
  if (options.checkDbIntegrity !== false) {
    dbIntegrity = {}
    for (const dbName of [SNAPSHOT_DB_FILENAME, ...extraDbPathsOf(manifest)]) {
      if (missingFiles.has(dbName)) continue
      const dbPath = join(options.dir, dbName)
      if (!fileExists(dbPath)) continue
      try {
        const db = openReadOnlyDatabase(dbPath)
        let integrity = 'unknown'
        try {
          integrity = integrityCheck(db)
        } finally {
          db.close()
        }
        dbIntegrity[dbName] = integrity
        if (integrity !== 'ok') {
          mismatches.push({ path: dbName, kind: 'integrity', expected: 'ok', actual: integrity })
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        dbIntegrity[dbName] = message
        mismatches.push({ path: dbName, kind: 'integrity', expected: 'ok', actual: message })
      }
    }
  }

  return {
    ok: mismatches.length === 0,
    snapshot_id: manifest.snapshot_id,
    dir: options.dir,
    checked: manifest.files.length,
    mismatches,
    manifest,
    ...(dbIntegrity === undefined ? {} : { db_integrity: dbIntegrity }),
  }
}
