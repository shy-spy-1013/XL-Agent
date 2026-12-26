import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  collectArchiveEntries,
  copyFileWithHash,
  isCredentialContent,
  isCredentialPath,
  sha256File,
  vacuumInto,
  walkFiles,
  writeTarGz,
  type ManifestFile,
} from '@personal/backup'
import { ENGINE_HOME, SCHEMA_VERSION } from './constants.ts'
import { pruneDatabaseToTasks } from './data-scope.ts'
import { resolveDataGovernancePaths } from './data-admin.ts'
import type { EngineStore } from './engine-store.ts'


export const DEFAULT_EXPORTS_ROOT = join(ENGINE_HOME, 'exports')

export const EXPORT_KINDS = ['task', 'log', 'artifact'] as const
export type ExportKind = (typeof EXPORT_KINDS)[number]

export class DataExportError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'DataExportError'
    this.code = code
  }
}

export interface DataExportRequest {
  taskIds?: readonly string[]
  timeRange?: { from?: number; to?: number }
  kinds?: readonly ExportKind[]
  /** 导出根（缺省 `~/.agent_engine/exports`；测试注入临时目录）。 */
  destRoot?: string
}

export interface DataExportTaskRef {
  id: string
  title: string
  status: string
  updatedAt: number
}

export interface DataExportScope {
  taskIds: string[]
  tasks: DataExportTaskRef[]
  from: number | null
  to: number | null
  kinds: ExportKind[]
  sessions: string[]
  note: string
}

export interface DataExportResult {
  exportId: string
  dir: string
  archivePath: string
  archiveSha256: string
  archiveBytes: number
  manifestPath: string
  scope: DataExportScope
  files: ManifestFile[]
  excluded: string[]
  warnings: string[]
}

/** 只读解析范围（bus 在写审计前用它做校验；与真正导出使用同一份规则）。 */
export function resolveExportScope(store: EngineStore, request: DataExportRequest): DataExportScope {
  const taskIds = [...new Set((request.taskIds ?? []).map((id) => String(id).trim()).filter((id) => id.length > 0))]
  const from = request.timeRange?.from ?? null
  const to = request.timeRange?.to ?? null
  if (from !== null && (!Number.isFinite(from) || !Number.isInteger(from))) {
    throw new DataExportError('export/invalid-args', `timeRange.from 必须是整数 epoch ms（收到 ${JSON.stringify(from)}）`)
  }
  if (to !== null && (!Number.isFinite(to) || !Number.isInteger(to))) {
    throw new DataExportError('export/invalid-args', `timeRange.to 必须是整数 epoch ms（收到 ${JSON.stringify(to)}）`)
  }
  if (from !== null && to !== null && from > to) {
    throw new DataExportError('export/invalid-args', `timeRange.from 不能大于 to（${String(from)} > ${String(to)}）`)
  }
  if (taskIds.length === 0 && from === null && to === null) {
    throw new DataExportError('export/scope-required', '导出需要 taskIds 或 timeRange（不做全库导出）')
  }
  const kinds = request.kinds === undefined || request.kinds.length === 0 ? [...EXPORT_KINDS] : [...new Set(request.kinds)]
  for (const kind of kinds) {
    if (!(EXPORT_KINDS as readonly string[]).includes(kind)) {
      throw new DataExportError('export/invalid-args', `未知导出类别 ${JSON.stringify(kind)}（可用：${EXPORT_KINDS.join(' / ')}）`)
    }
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
  const clause = where.length === 0 ? '1 = 1' : where.join(' AND ')
  let rows: Array<Record<string, unknown>>
  if (taskIds.length > 400) {
    // SQLite 变量上限：任务集合很大时先按时间窗取候选，再在内存里按 id 过滤。
    const timeClauses: string[] = []
    const timeArgs: Array<number> = []
    if (from !== null) { timeClauses.push('updated_at >= ?'); timeArgs.push(from) }
    if (to !== null) { timeClauses.push('updated_at <= ?'); timeArgs.push(to) }
    const wanted = new Set(taskIds)
    rows = (store.db
      .prepare(`SELECT id, title, status, updated_at, created_session_id, schedule_session_id FROM tasks WHERE ${timeClauses.length === 0 ? '1 = 1' : timeClauses.join(' AND ')} ORDER BY updated_at, id`)
      .all(...timeArgs) as Array<Record<string, unknown>>)
      .filter((row) => wanted.has(String(row.id)))
  } else {
    rows = store.db
      .prepare(`SELECT id, title, status, updated_at, created_session_id, schedule_session_id FROM tasks WHERE ${clause} ORDER BY updated_at, id`)
      .all(...args) as Array<Record<string, unknown>>
  }
  const tasks: DataExportTaskRef[] = rows.map((row) => ({
    id: String(row.id),
    title: String(row.title),
    status: String(row.status),
    updatedAt: Number(row.updated_at),
  }))
  const missing = taskIds.filter((id) => !tasks.some((task) => task.id === id))
  if (missing.length > 0) {
    throw new DataExportError('export/task-not-found', `任务不存在：${missing.join(', ')}`)
  }
  if (tasks.length === 0) {
    throw new DataExportError('export/empty-scope', '导出范围里没有任务（时间窗内没有任务）')
  }
  const sessions = [...new Set(rows.flatMap((row) => [
    row.created_session_id === null || row.created_session_id === undefined ? null : String(row.created_session_id),
    row.schedule_session_id === null || row.schedule_session_id === undefined ? null : String(row.schedule_session_id),
  ]).filter((value): value is string => value !== null))]
  return {
    taskIds: tasks.map((task) => task.id),
    tasks,
    from,
    to,
    kinds,
    sessions,
    note:
      '数据库副本已裁剪为范围内任务；会话日志按「归属会话」整段保留（同一会话里的其他任务消息不会被逐条剥离）。'
      + '凭证类文件（.env* / credentials / keychain / 私钥 / 形似 API key 的正文）永不入包。',
  }
}

function safeSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 80) || 'x'
}

function taskWorkspaceRoot(originWorkspace: unknown, defaultRoot: string | null): string | null {
  if (typeof originWorkspace === 'string' && originWorkspace.trim().length > 0) return originWorkspace
  return defaultRoot
}

/**
 * 执行导出（同步库裁剪 + 异步打包）。`manifest` 在包外，归档里只有数据 + `scope.json`。
 */
export async function exportData(
  store: EngineStore,
  request: DataExportRequest,
  options: { workspaceRoot?: string | null; now?: () => number } = {},
): Promise<DataExportResult> {
  const now = options.now ?? Date.now
  const scope = resolveExportScope(store, request)
  // 导出根跟随库位置（生产 = ~/.agent_engine/exports；测试/自定义库落在各自数据域，
  // 不污染用户真实家目录）。
  const destRoot = request.destRoot ?? resolveDataGovernancePaths(store.dbPath).exportsRoot
  const stamp = new Date(now()).toISOString().replace(/[:.]/gu, '-')
  const exportId = `exp_${stamp}_${randomUUID().slice(0, 6)}`
  const dir = join(destRoot, exportId)
  const staging = join(destRoot, `.tmp-${exportId}-${process.pid}`)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  mkdirSync(staging, { recursive: true, mode: 0o700 })
  const files: ManifestFile[] = []
  const excluded: string[] = []
  const warnings: string[] = []
  try {
    // 1) 一致快照 + 裁剪（只留范围内任务及其附属行）。
    const dbFile = join(staging, 'engine.db')
    vacuumInto(store.dbPath, dbFile)
    const copy = new DatabaseSync(dbFile, { enableForeignKeyConstraints: true })
    try {
      copy.exec('PRAGMA foreign_keys = ON')
      const pruned = pruneDatabaseToTasks(copy, scope.taskIds)
      const remaining = Number((copy.prepare('SELECT count(*) AS n FROM tasks').get() as { n: number }).n)
      if (remaining !== scope.taskIds.length) {
        throw new DataExportError(
          'export/prune-mismatch',
          `导出副本裁剪后任务数 ${String(remaining)} ≠ 范围任务数 ${String(scope.taskIds.length)}（拒绝产出不完整导出）`,
        )
      }
      copy.exec('VACUUM')
      void pruned
    } finally {
      copy.close()
    }
    files.push({ path: 'engine.db', sha256: sha256File(dbFile), bytes: statSync(dbFile).size })

    // 2) 归属文件：产物登记表 + 审计原文路径（只收可定位、非凭证、存在的文件）。
    if (scope.kinds.includes('artifact') || scope.kinds.includes('log')) {
      const roots = new Map<string, string | null>()
      for (const task of scope.tasks) {
        const row = store.db.prepare('SELECT origin_workspace FROM tasks WHERE id = ?').get(task.id) as
          | { origin_workspace: string | null }
          | undefined
        roots.set(task.id, taskWorkspaceRoot(row?.origin_workspace, options.workspaceRoot ?? null))
      }
      const artifactRows = store.db
        .prepare(
          `SELECT task_id, path FROM artifact_files WHERE task_id IN (${scope.taskIds.map(() => '?').join(', ')}) ORDER BY task_id, path`,
        )
        .all(...scope.taskIds) as Array<{ task_id: string; path: string }>
      for (const row of artifactRows) {
        if (!scope.kinds.includes('artifact')) continue
        const root = roots.get(String(row.task_id))
        if (root === null || root === undefined) continue
        const absolute = join(root, ...String(row.path).split('/'))
        if (!existsSync(absolute) || !statSync(absolute).isFile()) {
          warnings.push(`产物文件不存在，未入包：${String(row.task_id)}/${String(row.path)}`)
          continue
        }
        copyExportFile(absolute, `files/${safeSegment(String(row.task_id))}/${safeSegment(String(row.path))}`, staging, files, excluded)
      }
      // 凭证排除的**可见性**：产物索引在入库时就把凭证文件排除了（连哈希都不留），
      // 所以这里再扫一遍任务工作区，只记录「哪些路径被凭证规则挡在包外」——不复制。
      for (const [taskId, root] of roots) {
        if (root === null || !existsSync(root)) continue
        let walked
        try {
          walked = walkFiles(root)
        } catch {
          continue
        }
        for (const relative of walked.excluded) {
          excluded.push(`${safeSegment(taskId)}/${relative}`)
        }
      }
      if (scope.kinds.includes('log')) {
        const auditRows = store.db
          .prepare(
            `SELECT task_id, raw_log_path FROM audit_records
              WHERE task_id IN (${scope.taskIds.map(() => '?').join(', ')}) AND raw_log_path IS NOT NULL
              ORDER BY task_id, started_at`,
          )
          .all(...scope.taskIds) as Array<{ task_id: string; raw_log_path: string }>
        for (const row of auditRows) {
          const absolute = String(row.raw_log_path)
          if (!isAbsolute(absolute)) {
            warnings.push(`审计原文路径不是绝对路径，未入包：${absolute}`)
            continue
          }
          if (!existsSync(absolute)) {
            warnings.push(`审计原文缺失，未入包：${absolute}`)
            continue
          }
          copyExportFile(absolute, `logs/${safeSegment(String(row.task_id))}/${safeSegment(absolute.split('/').pop() ?? 'log')}`, staging, files, excluded)
        }
      }
    }

    // 3) 范围声明（包内副本，便于解包后单独回答「这是什么」）。
    const scopePayload = {
      format: 'personal-agent/export-scope@1',
      export_id: exportId,
      created_at: now(),
      schema_version: SCHEMA_VERSION,
      scope,
      note: scope.note,
    }
    writeFileSync(join(staging, 'scope.json'), `${JSON.stringify(scopePayload, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })

    // 4) 打包（包外 manifest 记录归档哈希，避免自指）。
    const archivePath = join(dir, 'export.tar.gz')
    const entries = collectArchiveEntries(staging, exportId)
    const written = await writeTarGz(archivePath, entries)
    const manifest = {
      format: 'personal-agent/export-manifest@1',
      export_id: exportId,
      created_at: now(),
      schema_version: SCHEMA_VERSION,
      scope: scopePayload.scope,
      database: { path: 'engine.db', sha256: files.find((file) => file.path === 'engine.db')?.sha256 ?? null },
      files,
      excluded,
      warnings,
      archive: { path: 'export.tar.gz', sha256: written.sha256, bytes: written.bytes },
      credentials: '凭证类文件永不入包：路径规则（.env* / credentials / keychain / 私钥后缀）+ 内容嗅探（PEM / sk- / AKIA / ghp_ / api_key=…）。',
    }
    const manifestPath = join(dir, 'manifest.json')
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
    return {
      exportId,
      dir,
      archivePath,
      archiveSha256: written.sha256,
      archiveBytes: written.bytes,
      manifestPath,
      scope,
      files,
      excluded,
      warnings,
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

function copyExportFile(
  absolute: string,
  relativePath: string,
  staging: string,
  files: ManifestFile[],
  excluded: string[],
): void {
  if (isCredentialPath(relativePath) || isCredentialPath(absolute) || isCredentialContent(absolute)) {
    excluded.push(relativePath)
    return
  }
  const target = join(staging, ...relativePath.split('/'))
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
  const copied = copyFileWithHash(absolute, target)
  files.push({ path: relativePath, sha256: copied.sha256, bytes: copied.bytes })
}

/** 导出目录的可读相对路径（诊断 / 测试用）。 */
export function exportRelativePath(from: string, to: string): string {
  return relative(from, to)
}
