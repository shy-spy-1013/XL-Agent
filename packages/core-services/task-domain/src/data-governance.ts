import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  DEFAULT_ATTACHMENT_HOME,
  DEFAULT_SPILL_ROOT,
  PURGE_TOKEN_TTL_MS,
  TERMINAL_LOGS_DIR,
  appendDomainEventRecord,
  deleteTaskAttachedRows,
  deleteTaskFtsRows,
  getTaskRecord,
  snapshotExpiryForecast,
  taskSessions,
  TASK_ATTACHED_TABLES,
  TASK_PURGE_PRESERVED_TABLES,
  type DataExportScope,
  type EngineStore,
  type SnapshotExpiryForecast,
} from '@personal/persistence'
import type { TaskRecord } from '@personal/persistence'
import { DomainError } from './errors.ts'
import { TASK_TERMINAL_STATUSES } from './states.ts'


export const PURGE_KINDS = ['rows', 'fts', 'files'] as const
export type PurgeKind = (typeof PURGE_KINDS)[number]

export interface PurgeTimeRange {
  from?: number
  to?: number
}

export interface PurgeRequestInput {
  taskIds?: readonly string[]
  timeRange?: PurgeTimeRange
  kinds?: readonly PurgeKind[]
  actor: string
  now?: number
}

export interface PurgeFileRef {
  /** 绝对路径（文件或任务终端目录）。 */
  path: string
  /** 归属证据：terminal-dir / audit-log / session-event / attachment。 */
  source: string
  /** 是否是整个目录（终端原文按任务一目录）。 */
  directory: boolean
}

export interface PurgePreview {
  taskIds: string[]
  taskVersions: Record<string, number>
  rows: { estimatedTables: number }
  files: PurgeFileRef[]
  fileCount: number
  snapshots: SnapshotExpiryForecast[]
  preserved: Array<{ table: string; reason: string }>
}

export interface PurgeRequestResult {
  purgeToken: string
  expiresAt: number
  preview: PurgePreview
}

export interface PurgeConfirmInput {
  purgeToken: string
  actor: string
  commandId?: string
  now?: number
}

export interface PurgeConfirmResult {
  purgeId: string
  taskIds: string[]
  deletedRows: Record<string, number>
  deletedRowCount: number
  deletedFiles: number
  deletedFilePaths: string[]
  fileFailures: string[]
  snapshots: SnapshotExpiryForecast[]
  preserved: Array<{ table: string; reason: string }>
  confirmedAt: number
}

interface PurgeTokenRecord extends PurgePreview {
  token: string
  dbPath: string
  actor: string
  kinds: PurgeKind[]
  from: number | null
  to: number | null
  requestedAt: number
  expiresAt: number
}

/** token 表是模块级：bus 每次调用会新建 TaskDomain 实例，token 不能挂在实例上。 */
const purgeTokens = new Map<string, PurgeTokenRecord>()

/** 测试 / 诊断：清空未消费的 token（生产不调用）。 */
export function clearPurgeTokens(): void {
  purgeTokens.clear()
}

export interface DataGovernanceOptions {
  terminalLogRoot?: string
  spillRoot?: string
  attachmentHome?: string
  backupDir?: string
  retention?: number
  throttleMs?: number
  now?: () => number
}

export interface ResolvedDataGovernanceOptions {
  terminalLogRoot: string
  spillRoot: string
  attachmentHome: string
  backupDir: string | null
  retention: number
  throttleMs: number
  now: () => number
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_')
}

function inside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

function normalizeKinds(kinds: readonly PurgeKind[] | undefined): PurgeKind[] {
  if (kinds === undefined || kinds.length === 0) return [...PURGE_KINDS]
  const set = new Set<PurgeKind>()
  for (const kind of kinds) {
    if (!(PURGE_KINDS as readonly string[]).includes(kind)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `未知删除类别 ${JSON.stringify(kind)}（可用：${PURGE_KINDS.join(' / ')}）`)
    }
    set.add(kind)
  }
  return [...set]
}

function numberArg(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${name} 必须是整数 epoch ms（收到 ${JSON.stringify(value)}）`)
  }
  return value
}

/** 终端目录内的文件清单（只数文件，不跟进符号链接）。 */
function listDirectoryFiles(dir: string, limit = 5_000): string[] {
  const files: string[] = []
  const visit = (absolute: string): void => {
    if (files.length >= limit) return
    let entries
    try {
      entries = readdirSync(absolute, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= limit) return
      if (entry.isSymbolicLink()) continue
      const child = join(absolute, entry.name)
      if (entry.isDirectory()) {
        visit(child)
        continue
      }
      if (entry.isFile()) files.push(child)
    }
  }
  if (!existsSync(dir)) return files
  try {
    if (!statSync(dir).isDirectory()) return files
  } catch {
    return files
  }
  visit(dir)
  return files
}

/** 递归从 JSON 值里抽绝对路径字符串（深度 / 长度有界；只用于「找归属文件」）。 */
function collectPathStrings(value: unknown, roots: readonly string[], output: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || value === undefined) return
  if (typeof value === 'string') {
    if (value.length > 4_096 || !isAbsolute(value)) return
    const candidate = value
    if (roots.some((root) => candidate === resolve(root) || inside(root, candidate))) output.add(candidate)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPathStrings(item, roots, output, depth + 1)
    return
  }
  if (typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectPathStrings(item, roots, output, depth + 1)
    }
  }
}

/** 解析删除范围：任务必须存在且**终态**（COMPLETED / CANCELLED）；否则明确拒绝。 */
function resolvePurgeTasks(
  store: EngineStore,
  input: { taskIds?: readonly string[]; timeRange?: PurgeTimeRange },
): TaskRecord[] {
  const taskIds = [...new Set((input.taskIds ?? []).map((id) => String(id).trim()).filter((id) => id.length > 0))]
  const from = numberArg(input.timeRange?.from, 'timeRange.from')
  const to = numberArg(input.timeRange?.to, 'timeRange.to')
  if (from !== null && to !== null && from > to) {
    throw new DomainError('EXIT_INVALID_COMMAND', `timeRange.from 不能大于 to（${String(from)} > ${String(to)}）`)
  }
  if (taskIds.length === 0 && from === null && to === null) {
    throw new DomainError('EXIT_INVALID_COMMAND', '删除需要 taskIds 或 timeRange（不做全库清空）')
  }
  const where: string[] = []
  const args: Array<string | number> = []
  if (taskIds.length > 0) {
    where.push(`id IN (${taskIds.map(() => '?').join(', ')})`)
    args.push(...taskIds)
  }
  if (from !== null) {
    where.push('updated_at >= ?')
    args.push(from)
  }
  if (to !== null) {
    where.push('updated_at <= ?')
    args.push(to)
  }
  const rows = store.db
    .prepare(`SELECT id FROM tasks WHERE ${where.length === 0 ? '1 = 1' : where.join(' AND ')} ORDER BY updated_at, id`)
    .all(...args) as Array<{ id: string }>
  const found = rows.map((row) => String(row.id))
  const missing = taskIds.filter((id) => !found.includes(id))
  if (missing.length > 0) {
    throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${missing.join(', ')}`)
  }
  const tasks = found.flatMap((id) => {
    const task = getTaskRecord(store, id)
    return task === undefined ? [] : [task]
  })
  const active = tasks.filter((task) => !(TASK_TERMINAL_STATUSES as readonly string[]).includes(task.status.toUpperCase()))
  if (active.length > 0) {
    throw new DomainError(
      'EXIT_PROTECTED_NODE',
      `拒绝删除未终态任务（先取消 / 等完成）：${active.map((task) => `${task.id}(${task.status})`).join(', ')}`,
    )
  }
  if (tasks.length === 0) {
    throw new DomainError('EXIT_NOT_FOUND', '删除范围里没有任务（时间窗内没有任务）')
  }
  return tasks
}

/** 收集任务归属文件（确定性目录 + 审计原文 + 会话事件里的 spill / 附件路径）。 */
function collectPurgeFiles(
  store: EngineStore,
  taskIds: readonly string[],
  options: ResolvedDataGovernanceOptions,
): PurgeFileRef[] {
  const refs = new Map<string, PurgeFileRef>()
  const add = (ref: PurgeFileRef): void => {
    if (!refs.has(ref.path)) refs.set(ref.path, ref)
  }
  for (const taskId of taskIds) {
    const dir = join(options.terminalLogRoot, safeSegment(taskId))
    if (existsSync(dir)) add({ path: dir, source: 'terminal-dir', directory: true })
  }
  const placeholders = taskIds.map(() => '?').join(', ')
  const audits = store.db
    .prepare(`SELECT raw_log_path FROM audit_records WHERE task_id IN (${placeholders}) AND raw_log_path IS NOT NULL`)
    .all(...taskIds) as Array<{ raw_log_path: string }>
  for (const row of audits) {
    const path = String(row.raw_log_path)
    if (isAbsolute(path) && existsSync(path)) add({ path, source: 'audit-log', directory: false })
  }
  const windows = taskSessions(store.db, taskIds)
  const roots = [options.spillRoot, options.attachmentHome]
  for (const window of windows) {
    let events
    try {
      events = store.readEvents(window.sessionId, 0)
    } catch {
      continue
    }
    const found = new Set<string>()
    for (const event of events) {
      if (event.time < window.start || event.time > window.end) continue
      collectPathStrings(event, roots, found)
    }
    for (const path of found) {
      add({
        path,
        source: path.startsWith(resolve(options.attachmentHome)) ? 'attachment' : 'session-event',
        directory: false,
      })
    }
  }
  return [...refs.values()]
}

function deleteFiles(refs: readonly PurgeFileRef[]): { deleted: number; paths: string[]; failures: string[] } {
  let deleted = 0
  const paths: string[] = []
  const failures: string[] = []
  for (const ref of refs) {
    try {
      if (ref.directory) {
        const files = listDirectoryFiles(ref.path)
        rmSync(ref.path, { recursive: true, force: true })
        deleted += files.length
        paths.push(...files)
        continue
      }
      if (!existsSync(ref.path)) continue
      rmSync(ref.path, { force: true })
      deleted += 1
      paths.push(ref.path)
    } catch (error) {
      failures.push(`${ref.path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return { deleted, paths, failures }
}

/**
 * `data.purgeRequest`：两步确认的第一步（**只产 token，不删数据**）。
 *
 * 写一条 `data.purge.requested` 领域事件：即使最终没有确认，也能回答「谁在什么时候
 * 发起过一次删除请求、范围是什么」。token 不持久化——进程重启后必须重新发起
 * （宁可不删，也不让一个陈旧 token 成为不可见的后门）。
 */
export function purgeRequest(
  store: EngineStore,
  input: PurgeRequestInput,
  options: ResolvedDataGovernanceOptions,
): PurgeRequestResult {
  const now = input.now ?? options.now()
  const tasks = resolvePurgeTasks(store, input)
  const taskIds = tasks.map((task) => task.id)
  const kinds = normalizeKinds(input.kinds)
  const files = collectPurgeFiles(store, taskIds, options)
  const from = numberArg(input.timeRange?.from, 'timeRange.from')
  const to = numberArg(input.timeRange?.to, 'timeRange.to')
  const snapshots = options.backupDir === null
    ? []
    : snapshotExpiryForecast(options.backupDir, options.retention, options.throttleMs)
  const preview: PurgePreview = {
    taskIds,
    taskVersions: Object.fromEntries(tasks.map((task) => [task.id, task.taskVersion])),
    rows: { estimatedTables: TASK_ATTACHED_TABLES.length },
    files,
    fileCount: files.reduce((sum, ref) => sum + (ref.directory ? listDirectoryFiles(ref.path).length : 1), 0),
    snapshots,
    preserved: TASK_PURGE_PRESERVED_TABLES.map((entry) => ({ ...entry })),
  }
  const token = `purge_${randomUUID()}`
  const expiresAt = now + PURGE_TOKEN_TTL_MS
  purgeTokens.set(token, {
    token,
    dbPath: store.dbPath,
    actor: input.actor,
    kinds,
    from,
    to,
    requestedAt: now,
    expiresAt,
    ...preview,
  })
  store.transaction((tx) => {
    appendDomainEventRecord(tx, {
      taskId: '',
      type: 'data.purge.requested',
      createdAt: now,
      payload: {
        actor: input.actor,
        task_ids: taskIds,
        from,
        to,
        kinds,
        file_count: preview.fileCount,
        expires_at: expiresAt,
      },
    })
  })
  return { purgeToken: token, expiresAt, preview }
}


/**
 * `data.purgeConfirm`：第二步（真正执行）。
 *
 * 事务顺序（与契约一致）：`deletion_records` → 领域审计事件 → 行 / 索引删除 →
 * 回填实际计数。文件删除在提交前执行（文件系统无事务；失败只报告、不回滚已删行）。
 */
export function purgeConfirm(
  store: EngineStore,
  input: PurgeConfirmInput,
  options: ResolvedDataGovernanceOptions,
): PurgeConfirmResult {
  const now = input.now ?? options.now()
  const record = purgeTokens.get(input.purgeToken)
  if (record === undefined) {
    throw new DomainError('EXIT_NOT_FOUND', `删除确认 token 不存在（已使用 / 已重启）：${input.purgeToken}`)
  }
  if (record.dbPath !== store.dbPath) {
    purgeTokens.delete(input.purgeToken)
    throw new DomainError('EXIT_INVALID_COMMAND', '删除确认 token 不属于当前库')
  }
  if (now > record.expiresAt) {
    purgeTokens.delete(input.purgeToken)
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `删除确认 token 已过期（有效期 ${String(Math.round(PURGE_TOKEN_TTL_MS / 60_000))} 分钟）：请重新发起删除请求`,
    )
  }
  // 二次校验：任务仍在且仍是终态、版本未变（发起后任务被重开 / 继续执行 → 必须重新确认）。
  const tasks = resolvePurgeTasks(store, {
    taskIds: record.taskIds,
    ...(record.from === null ? {} : { timeRange: { from: record.from, ...(record.to === null ? {} : { to: record.to }) } }),
  })
  const versionChanged = tasks.filter((task) => record.taskVersions[task.id] !== task.taskVersion)
  if (versionChanged.length > 0 || tasks.length !== record.taskIds.length) {
    purgeTokens.delete(input.purgeToken)
    throw new DomainError(
      'EXIT_STALE_VERSION',
      `任务在删除确认之间发生变化（${versionChanged.map((task) => `${task.id}@${String(task.taskVersion)}`).join(', ') || '范围变化'}）：请重新发起删除请求`,
    )
  }
  purgeTokens.delete(input.purgeToken)

  const purgeId = `purge_${randomUUID()}`
  const windows = taskSessions(store.db, record.taskIds)
  const files = collectPurgeFiles(store, record.taskIds, options)
  const snapshots = record.snapshots
  let deletedRows: Record<string, number> = {}
  let deletedRowCount = 0
  let fileOutcome = { deleted: 0, paths: [] as string[], failures: [] as string[] }

  store.transaction((tx) => {
    // 1) 先写删除记录（同一事务、首行删除之前）。
    tx.db
      .prepare(
        `INSERT INTO deletion_records
          (purge_id, actor, scope, task_ids, time_from, time_to, kinds, deleted_rows, deleted_row_count,
           deleted_files, file_paths, snapshot_expiry, requested_at, confirmed_at, command_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 0, 0, '[]', ?, ?, ?, ?, ?)`,
      )
      .run(
        purgeId,
        input.actor,
        record.from === null && record.to === null ? 'taskIds' : 'taskIds+timeRange',
        JSON.stringify(record.taskIds),
        record.from,
        record.to,
        JSON.stringify(record.kinds),
        JSON.stringify(snapshots),
        record.requestedAt,
        now,
        input.commandId ?? null,
        '删除不回写备份目录 / 网盘；备份内数据到期时间见 snapshot_expiry。',
      )
    // 2) 审计事件（先行）。
    appendDomainEventRecord(tx, {
      taskId: '',
      type: 'data.purge.confirmed',
      createdAt: now,
      payload: {
        purge_id: purgeId,
        actor: input.actor,
        task_ids: record.taskIds,
        kinds: record.kinds,
        from: record.from,
        to: record.to,
        planned_file_count: files.length,
      },
    })
    // 3) 行。
    if (record.kinds.includes('rows')) {
      const outcome = deleteTaskAttachedRows(tx.db, record.taskIds)
      deletedRows = outcome.rows
      deletedRowCount = outcome.total
      // 删除记录本身不能随 tasks 级联（无外键），已在上方写入；这里只确认存在。
    }
    // 4) 索引（含产物登记行）。
    if (record.kinds.includes('fts')) {
      const fts = deleteTaskFtsRows(tx.db, record.taskIds, windows)
      for (const [table, count] of Object.entries(fts)) {
        deletedRows[table] = (deletedRows[table] ?? 0) + count
        deletedRowCount += count
      }
      for (const taskId of record.taskIds) {
        const removed = tx.dropArtifactRowsForTask(taskId)
        if (removed > 0) {
          deletedRows.artifact_files = (deletedRows.artifact_files ?? 0) + removed
          deletedRowCount += removed
        }
      }
    }
    // 5) 文件（失败只报告）。
    if (record.kinds.includes('files')) {
      fileOutcome = deleteFiles(files)
    }
    // 6) 结果行（append-only 追加，不改写确认行；确认行保持删除前写入的审计先行语义）。
    tx.db
      .prepare(
        `INSERT INTO deletion_records
          (purge_id, actor, scope, task_ids, time_from, time_to, kinds, deleted_rows, deleted_row_count,
           deleted_files, file_paths, snapshot_expiry, requested_at, confirmed_at, command_id, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `${purgeId}#result`,
        input.actor,
        record.from === null && record.to === null ? 'taskIds' : 'taskIds+timeRange',
        JSON.stringify(record.taskIds),
        record.from,
        record.to,
        JSON.stringify(record.kinds),
        JSON.stringify(deletedRows),
        deletedRowCount,
        fileOutcome.deleted,
        JSON.stringify(fileOutcome.paths.slice(0, 500)),
        JSON.stringify(snapshots),
        record.requestedAt,
        now,
        input.commandId ?? null,
        '结果行：实际删除明细（append-only 追加；确认行为删除前占位，读面以 confirmed_at 最新的结果行为准）。',
      )
  })

  return {
    purgeId,
    taskIds: record.taskIds,
    deletedRows,
    deletedRowCount,
    deletedFiles: fileOutcome.deleted,
    deletedFilePaths: fileOutcome.paths,
    fileFailures: fileOutcome.failures,
    snapshots,
    preserved: TASK_PURGE_PRESERVED_TABLES.map((entry) => ({ ...entry })),
    confirmedAt: now,
  }
}

/** 读删除记录（诊断 / bus 读面）。 */
export function listDeletionRecords(store: EngineStore, limit = 50): Array<Record<string, unknown>> {
  return store.db
    .prepare('SELECT * FROM deletion_records ORDER BY confirmed_at DESC, purge_id DESC LIMIT ?')
    .all(limit) as Array<Record<string, unknown>>
}

/** 导出范围审计（bus 在真正打包前调用；范围由 `resolveExportScope` 产生）。 */
export function recordDataExport(
  store: EngineStore,
  input: {
    actor: string
    scope: DataExportScope
    exportId: string
    archiveSha256: string
    archiveBytes: number
    fileCount: number
    excludedCount: number
    now?: number
  },
): void {
  store.transaction((tx) => {
    appendDomainEventRecord(tx, {
      taskId: '',
      type: 'data.exported',
      createdAt: input.now ?? Date.now(),
      payload: {
        actor: input.actor,
        export_id: input.exportId,
        task_ids: input.scope.taskIds,
        from: input.scope.from,
        to: input.scope.to,
        kinds: input.scope.kinds,
        archive_sha256: input.archiveSha256,
        archive_bytes: input.archiveBytes,
        file_count: input.fileCount,
        excluded_count: input.excludedCount,
      },
    })
  })
}

/** 检索跨区读审计（默认读面不跨区；显式跨区必须留痕）。 */
export function auditSearchCrossRegionRead(
  store: EngineStore,
  input: { actor: string; workspaceId: string | null; query: string; kinds: readonly string[]; now?: number },
): void {
  store.transaction((tx) => {
    appendDomainEventRecord(tx, {
      taskId: '',
      type: 'search.scope.cross_region_read',
      createdAt: input.now ?? Date.now(),
      payload: {
        actor: input.actor,
        workspace_id: input.workspaceId,
        query: input.query.slice(0, 200),
        kinds: [...input.kinds],
      },
    })
  })
}
