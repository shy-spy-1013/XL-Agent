import { createHash, type Hash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { ConfigDigest, ExtraDatabaseSpec, PendingRun } from './types.ts'

/**
 * 库侧只读面：水位、配置摘要、schema 版本、完整性与外键检查。
 *
 * 读连接一律 `readOnly`：备份不该把生产库拉进写事务，也不该在库里留下任何痕迹
 * （读 WAL 库必须开只读连接——普通连接会新建/续写 `-wal`，那是副作用）。
 */

/** DOM 表水位（任务卡默认假设 1）：三张表各自的 `max(rowid)` 拼成一根串。 */
export const DOM_WATERMARK_TABLES = [
  'task_domain_events',
  'user_questions',
  'client_commands',
  // 任何新行都必须触发备份水位（历史不能只活在当前指针里）。
  'memory_asset_versions',
  'memory_maintenance_runs',
  'rule_enforcement_results',
] as const

export const UPDATE_WATERMARK_TABLES: ReadonlyArray<{
  table: string
  versionColumn: string
  timeColumn: string
}> = [
  { table: 'task_claims', versionColumn: 'version', timeColumn: 'updated_at' },
  { table: 'watchdog_triggers', versionColumn: 'version', timeColumn: 'finished_at' },
  { table: 'watchdog_reports', versionColumn: 'version', timeColumn: 'resolved_at' },
  // `updated_at` 同一事务更新。以前水位只盯领域表，整段「只在聊天」的时期永远不会触发快照——
  { table: 'sessions', versionColumn: 'revision', timeColumn: 'updated_at' },
]

/**
 * 配置清单摘要表（任务卡 §2.1）：行数与最大版本号，**不导出内容**。
 *
 * `policy_snapshots` 没有单调版本列——它每次解析追加一行、版本信息在行内三个版本字段里，
 * 所以这里如实报 `latest_at` 而不是伪造一个 `max_version=0`。
 */
export const CONFIG_DIGEST_TABLES: ReadonlyArray<{
  table: string
  versionColumn: string | null
  timeColumn: string
}> = [
  { table: 'policy_snapshots', versionColumn: null, timeColumn: 'created_at' },
  { table: 'scenario_presets', versionColumn: 'version', timeColumn: 'updated_at' },
  { table: 'workspaces', versionColumn: 'workspace_version', timeColumn: 'created_at' },
  { table: 'memory_assets', versionColumn: 'version', timeColumn: 'updated_at' },
]

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/u

function assertIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`非法表名：${name}`)
  return name
}

/** 打开只读连接（调用方负责 close）。库文件不存在时抛错——调用方先判 `existsSync`。 */
export function openReadOnlyDatabase(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    // 生产库可能正在被引擎写：给足等待时间，避免一次繁忙就判快照失败。
    db.exec('PRAGMA busy_timeout = 5000')
  } catch {
    // 只读连接设不了 busy_timeout 也不致命；后续查询会照常报错。
  }
  return db
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(assertIdentifier(table)) as { name?: string } | undefined
  return row !== undefined
}

function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info("${assertIdentifier(table)}")`).all() as Array<Record<string, unknown>>
  return rows.some((row) => String(row['name']) === column)
}

function numberValue(value: unknown): number {
  return typeof value === 'number' ? value : Number(value ?? 0)
}

/** 源库 schema 版本（`PRAGMA user_version`）；库不可读时抛错。 */
export function readSchemaVersion(dbPath: string): number {
  const db = openReadOnlyDatabase(dbPath)
  try {
    return pragmaUserVersion(db)
  } finally {
    db.close()
  }
}

export function pragmaUserVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined
  return numberValue(row?.['user_version'])
}

export interface WatermarkSnapshot {
  /** null = 库不可读/不存在（不是「没有写入」）。 */
  watermark: string | null
  parts: Record<string, number | null>
  missing: string[]
}

const XIAOLING_TABLES = new Set(['assistant_schedules', 'assistant_schedule_fires', 'session_files'])

function quoteName(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

// 整数按 bigint 读取，类型与长度分帧。数组模式避免聚合表达式同名时覆盖前列。
function hashQuery(db: DatabaseSync, hash: Hash, query: string): void {
  const statement = db.prepare(query)
  statement.setReadBigInts(true)
  statement.setReturnArrays(true)
  for (const row of statement.iterate()) {
    for (const value of Object.values(row)) {
      if (value instanceof Uint8Array) {
        hash.update(`blob:${value.length}:`).update(value)
      } else {
        const text = String(value)
        hash.update(`${typeof value}:${Buffer.byteLength(text)}:`).update(text)
      }
    }
  }
}

/**
 * COUNT / MAX 无法区分旧行的原地编辑。按稳定键流式追加每行内容，不将用户数据写入水位串。
 * 每个库在同一只读事务中读表结构、聚合和行，包含已提交但还在 WAL 中的写入。
 */
function contentFingerprint(db: DatabaseSync, only?: ReadonlySet<string>): string | null {
  // table_list 能区分真实的业务表（例如 user_config）和 FTS5 的同后缀 shadow 表。
  const tables = db.prepare(`
    SELECT name, wr FROM pragma_table_list
    WHERE schema = 'main' AND type IN ('table', 'virtual') AND name NOT GLOB 'sqlite_*'
    ORDER BY name COLLATE BINARY
  `).all() as Array<{ name: string; wr: number }>
  const hash = createHash('sha256')
  let found = false
  for (const { name, wr } of tables) {
    if (only && !only.has(name)) continue
    found = true
    const table = quoteName(name)
    const columns = db.prepare('SELECT name, pk FROM pragma_table_info(?) ORDER BY cid').all(name) as
      Array<{ name: string; pk: number }>
    const names = columns.map(column => column.name)
    const rowid = wr ? undefined : ['rowid', '_rowid_', 'oid'].find(alias =>
      !names.some(column => column.toLowerCase() === alias))
    const primary = columns.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk)
    const order = rowid ?? (primary.length ? primary.map(column => column.name) : names).map(quoteName).join(',')
    const stats = [
      'COUNT(*)', rowid ? `COALESCE(MAX(${rowid}), 0)` : '0',
      ...names.filter(column => /(?:^|_)(?:at|time|timestamp|version|revision)$/iu.test(column))
        .map(column => `MAX(${quoteName(column)})`),
    ]
    // node:sqlite 直接读 TEXT 会在内嵌 NUL 处截断。TEXT 转十六进制字符串，
    // BLOB 保留字节类型，避免二进制和文本混同。
    const values = names.map(quoteName).map(col => `iif(typeof(${col})='text', hex(${col}), ${col})`)
    if (rowid) values.unshift(rowid)
    hash.update(JSON.stringify([name, names, rowid]))
    hashQuery(db, hash, `SELECT ${stats.join(',')} FROM ${table}`)
    hashQuery(db, hash, `SELECT ${values.join(',')} FROM ${table} ORDER BY ${order}`)
  }
  if (only && !found) return null
  return hash.digest('hex')
}

// 每个伴生库只读 100 + 32 + 24 字节。并发截断只签入实际读到的字节，下次巡检重新取样。
function companionWatermark({ name, path }: ExtraDatabaseSpec): string {
  const hash = createHash('sha256')
  let pageSize = 0
  function sample(file: string, wal: boolean): boolean {
    let fd: number
    try {
      fd = openSync(file, 'r')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
    try {
      const { size, mtimeNs } = fstatSync(fd, { bigint: true })
      // RESTART 后 SQLite 能复用旧 WAL 前部而不缩短物理文件，尾部仍可能是旧帧。
      hash.update(String(size) + ':' + String(mtimeNs) + ':')
      const read = (length: number, offset: number) => {
        const buffer = Buffer.alloc(length)
        const bytes = buffer.subarray(0, readSync(fd, buffer, 0, length, offset))
        hash.update(bytes)
        return bytes
      }
      const header = read(wal ? 32 : 100, 0)
      if (!wal && header.length >= 18) {
        const field = header.readUInt16BE(16)
        pageSize = field === 1 ? 65536 : field
      } else if (wal && header.length === 32 && pageSize >= 512 && (pageSize & (pageSize - 1)) === 0) {
        const frameSize = 24 + pageSize
        const frames = Math.floor((Number(size) - 32) / frameSize)
        if (frames > 0) read(24, 32 + (frames - 1) * frameSize)
      }
      return true
    } finally {
      closeSync(fd)
    }
  }
  if (!sample(path, false)) return name + ':missing'
  if (!sample(path + '-wal', true)) hash.update('no-wal')
  return name + ':' + hash.digest('hex')
}

// 旧领域表保留原 parts / missing 和字符串前缀。缺少晓灵表的旧库不追加新项。
export function readWatermark(
  dbPath: string,
  tables: readonly string[] = DOM_WATERMARK_TABLES,
  updateTables: typeof UPDATE_WATERMARK_TABLES = UPDATE_WATERMARK_TABLES,
  extraDatabases: readonly ExtraDatabaseSpec[] = [],
): WatermarkSnapshot {
  if (!existsSync(dbPath)) return { watermark: null, parts: {}, missing: [...tables] }
  const db = openReadOnlyDatabase(dbPath)
  try {
    db.exec('BEGIN')
    const parts: Record<string, number | null> = {}
    const missing: string[] = []
    for (const table of tables) {
      if (!tableExists(db, table)) {
        parts[table] = null
        missing.push(table)
        continue
      }
      const row = db.prepare(`SELECT max(rowid) AS value FROM "${assertIdentifier(table)}"`).get() as
        | { value?: unknown }
        | undefined
      parts[table] = row?.value === null || row?.value === undefined ? null : numberValue(row.value)
    }
    for (const entry of updateTables) {
      const versionKey = `${entry.table}@version`
      const timeKey = `${entry.table}@updated`
      if (!tableExists(db, entry.table)) {
        parts[versionKey] = null
        parts[timeKey] = null
        missing.push(entry.table)
        continue
      }
      const table = assertIdentifier(entry.table)
      const versionColumn = columnExists(db, table, entry.versionColumn)
        ? assertIdentifier(entry.versionColumn)
        : null
      const timeColumn = columnExists(db, table, entry.timeColumn)
        ? assertIdentifier(entry.timeColumn)
        : null
      const versionRow = versionColumn === null
        ? undefined
        : db.prepare(`SELECT max("${versionColumn}") AS value FROM "${table}"`).get() as { value?: unknown } | undefined
      const timeRow = timeColumn === null
        ? undefined
        : db.prepare(`SELECT max("${timeColumn}") AS value FROM "${table}"`).get() as { value?: unknown } | undefined
      parts[versionKey] = versionRow?.value === null || versionRow?.value === undefined
        ? null
        : numberValue(versionRow.value)
      parts[timeKey] = timeRow?.value === null || timeRow?.value === undefined
        ? null
        : numberValue(timeRow.value)
    }
    // 会话 append 总量：`max(revision)` 会被最长会话淹没，sum 对任意会话的追加都敏感。
    if (tableExists(db, 'sessions') && columnExists(db, 'sessions', 'revision')) {
      const row = db.prepare('SELECT COALESCE(SUM(revision), 0) AS value FROM "sessions"').get() as
        | { value?: unknown }
        | undefined
      parts['sessions@revision_sum'] = numberValue(row?.value)
    } else {
      parts['sessions@revision_sum'] = null
      missing.push('sessions')
    }
    const tokens = Object.entries(parts).map(([key, value]) => `${key}:${value === null ? 'none' : String(value)}`)
    const xiaoling = contentFingerprint(db, XIAOLING_TABLES)
    if (xiaoling !== null) tokens.push(`xiaoling:${xiaoling}`)
    db.exec('COMMIT')
    for (const spec of [...extraDatabases].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      tokens.push(companionWatermark(spec))
    }
    return { watermark: tokens.join('|'), parts, missing }
  } finally {
    db.close()
  }
}

/** 配置清单摘要（行数 + 版本摘要 + 最新时间），只读、不导出内容。 */
export function readConfigDigest(
  dbPath: string,
  tables: typeof CONFIG_DIGEST_TABLES = CONFIG_DIGEST_TABLES,
): Record<string, ConfigDigest | 'missing'> {
  const result: Record<string, ConfigDigest | 'missing'> = {}
  if (!existsSync(dbPath)) {
    for (const entry of tables) result[entry.table] = 'missing'
    return result
  }
  const db = openReadOnlyDatabase(dbPath)
  try {
    for (const entry of tables) {
      if (!tableExists(db, entry.table)) {
        result[entry.table] = 'missing'
        continue
      }
      const table = assertIdentifier(entry.table)
      const rows = numberValue(
        (db.prepare(`SELECT count(*) AS value FROM "${table}"`).get() as { value?: unknown } | undefined)?.value,
      )
      // 旧 schema 的同名表可能没有这些列（v12 的 memory_assets 就是 v1 骨架形状）——
      // 降级成 null 并如实保留 rows，而不是让整次迁移前快照失败。
      const versionColumn = entry.versionColumn === null
        ? null
        : columnExists(db, entry.table, entry.versionColumn) ? assertIdentifier(entry.versionColumn) : null
      const timeColumn = columnExists(db, entry.table, entry.timeColumn) ? assertIdentifier(entry.timeColumn) : null
      const maxVersion = versionColumn === null
        ? null
        : numberValue(
          (db.prepare(`SELECT max("${versionColumn}") AS value FROM "${table}"`).get() as { value?: unknown } | undefined)?.value,
        )
      const latestAtRaw = rows === 0 || timeColumn === null
        ? null
        : (db.prepare(`SELECT max("${timeColumn}") AS value FROM "${table}"`).get() as { value?: unknown } | undefined)?.value
      result[entry.table] = {
        rows,
        version_column: versionColumn,
        max_version: maxVersion,
        latest_at: latestAtRaw === null || latestAtRaw === undefined ? null : numberValue(latestAtRaw),
      }
    }
    return result
  } finally {
    db.close()
  }
}

/** `PRAGMA integrity_check`：单行 `ok` 才算通过；其余消息原样返回（不吞细节）。 */
export function integrityCheck(db: DatabaseSync): string {
  const rows = db.prepare('PRAGMA integrity_check').all() as Array<Record<string, unknown>>
  const messages = rows.map((row) => String(Object.values(row)[0] ?? 'unknown'))
  if (messages.length === 1 && messages[0] === 'ok') return 'ok'
  return messages.length === 0 ? 'unknown' : messages.join('; ')
}

/** `PRAGMA foreign_key_check` 的违规行数。 */
export function foreignKeyViolationCount(db: DatabaseSync): number {
  const rows = db.prepare('PRAGMA foreign_key_check').all() as unknown[]
  return rows.length
}

/** 用户表 + 视图 + 虚表的总数（`sqlite_master` 里 type='table' 的条目，含 FTS 影子表）。 */
export function tableCount(db: DatabaseSync): number {
  const row = db.prepare("SELECT count(*) AS value FROM sqlite_master WHERE type = 'table'").get() as
    | { value?: unknown }
    | undefined
  return numberValue(row?.value)
}

export function pendingRuns(db: DatabaseSync, limit = 100): { runs: PendingRun[]; total: number } {
  if (!tableExists(db, 'runs')) return { runs: [], total: 0 }
  const rows = db
    .prepare("SELECT id, task_id, status, started_at FROM runs WHERE status = 'RUNNING' ORDER BY started_at, id LIMIT ?")
    .all(limit) as Array<Record<string, unknown>>
  const total = numberValue(
    (db.prepare("SELECT count(*) AS value FROM runs WHERE status = 'RUNNING'").get() as { value?: unknown } | undefined)?.value,
  )
  return {
    runs: rows.map((row) => ({
      id: String(row['id']),
      task_id: String(row['task_id']),
      status: String(row['status']),
      started_at: numberValue(row['started_at']),
    })),
    total,
  }
}

/**
 * 一致性快照：`VACUUM INTO`。
 *
 * 为什么不是复制文件：活动库带 WAL 时，`.db` 单文件只是事实的一部分——
 * 复制出来的副本缺 WAL 里的最新事务，甚至可能是一致性坏的页。
 * `VACUUM INTO` 由 SQLite 自己把「一致快照」写成一个干净的独立库（无 WAL、无锁）。
 */
export function vacuumInto(sourceDbPath: string, targetPath: string): void {
  const db = openReadOnlyDatabase(sourceDbPath)
  try {
    db.exec(`VACUUM INTO '${targetPath.split("'").join("''")}'`)
  } finally {
    db.close()
  }
}
