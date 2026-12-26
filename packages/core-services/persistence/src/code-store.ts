import type { EngineStore } from './engine-store.ts'


// ───────────────────────── 行类型 ─────────────────────────

export interface CodeTaskRecord {
  taskId: string
  /** 建单时的 base commit（完整 40 位 sha；direct 模式也记录，用于判断期间是否出现新 commit）。 */
  baseCommit: string
  /** 隔离分支；`isolation='direct'` 时为 null。 */
  branch: string | null
  /** worktree 绝对路径；`isolation='direct'` 时为 null。 */
  worktreePath: string | null
  /** `worktree` | `direct`（原样字符串；枚举校验在领域层）。 */
  isolation: string
  /** 允许写入的路径前缀集合（仓库相对、`/` 分隔）；空数组 = 不限制。 */
  writeScope: string[]
  /** 当前最新 diff 版本（0 = 还没生成过 diff）。 */
  diffVersion: number
  /** `ACTIVE` | `REVIEW` | `RECLAIMED` | `CONFLICT` | `ABANDONED`（原样字符串）。 */
  status: string
  /** 任务工作区（回收目标）。 */
  originWorkspace: string
  createdAt: number
  updatedAt: number
}

export type CodeFileChangeStatus = 'created' | 'modified' | 'deleted'

export interface CodeFileChange {
  /** 仓库相对路径（`/` 分隔，不含 `a/` `b/` 前缀）。 */
  path: string
  /** base 侧内容 sha256；created 时为 null。 */
  beforeSha: string | null
  /** 当前磁盘内容 sha256；deleted 时为 null。 */
  afterSha: string | null
  status: CodeFileChangeStatus
}

export interface CodeDiffRecord {
  id: string
  taskId: string
  diffVersion: number
  patch: string
  files: CodeFileChange[]
  createdAt: number
}

export interface CodeFeedbackRecord {
  id: string
  taskId: string
  file: string
  lineStart: number
  lineEnd: number
  /** 生成反馈时看到的 diff 版本。 */
  diffVersion: number
  comment: string
  /** `OPEN` | `ADDRESSED` | `STALE`。 */
  status: string
  createdAt: number
  resolvedAt: number | null
}

export interface CodeReclaimRecord {
  id: string
  taskId: string
  diffVersion: number
  appliedBy: string
  /** `APPLIED` | `CONFLICT` | `REJECTED`。 */
  result: string
  conflictDetails: string | null
  createdAt: number
}

// ───────────────────────── 行解码 ─────────────────────────

function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number(value)
}

function asTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

/** JSON 列解析失败 = 库内数据不可信，直接抛（不静默退化成空数组）。 */
function decodeJson<T>(value: unknown, label: string): T {
  if (typeof value !== 'string') throw new Error(`code-store: ${label} 不是 JSON 文本`)
  try {
    return JSON.parse(value) as T
  } catch (error) {
    throw new Error(`code-store: ${label} 解析失败：${String(error)}`)
  }
}

function codeTaskFromRow(row: Record<string, unknown>): CodeTaskRecord {
  const scope = decodeJson<unknown>(row.write_scope, 'code_tasks.write_scope')
  if (!Array.isArray(scope) || scope.some((item) => typeof item !== 'string')) {
    throw new Error('code-store: code_tasks.write_scope 必须是字符串数组')
  }
  return {
    taskId: String(row.task_id),
    baseCommit: String(row.base_commit),
    branch: asTextOrNull(row.branch),
    worktreePath: asTextOrNull(row.worktree_path),
    isolation: String(row.isolation),
    writeScope: scope as string[],
    diffVersion: asNumber(row.diff_version),
    status: String(row.status),
    originWorkspace: String(row.origin_workspace),
    createdAt: asNumber(row.created_at),
    updatedAt: asNumber(row.updated_at),
  }
}

function codeFileChangeFromJson(value: unknown, label: string): CodeFileChange {
  if (typeof value !== 'object' || value === null) {
    throw new Error(`code-store: ${label} 的 files 项必须是对象`)
  }
  const item = value as Record<string, unknown>
  const status = String(item.status)
  if (status !== 'created' && status !== 'modified' && status !== 'deleted') {
    throw new Error(`code-store: ${label} 的 files[].status 非法：${status}`)
  }
  return {
    path: String(item.path),
    beforeSha: asTextOrNull(item.beforeSha),
    afterSha: asTextOrNull(item.afterSha),
    status,
  }
}

function codeDiffFromRow(row: Record<string, unknown>): CodeDiffRecord {
  const files = decodeJson<unknown>(row.files, 'code_diffs.files')
  if (!Array.isArray(files)) throw new Error('code-store: code_diffs.files 必须是数组')
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    diffVersion: asNumber(row.diff_version),
    patch: String(row.patch),
    files: files.map((item) => codeFileChangeFromJson(item, `code_diffs ${String(row.id)}`)),
    createdAt: asNumber(row.created_at),
  }
}

function codeFeedbackFromRow(row: Record<string, unknown>): CodeFeedbackRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    file: String(row.file),
    lineStart: asNumber(row.line_start),
    lineEnd: asNumber(row.line_end),
    diffVersion: asNumber(row.diff_version),
    comment: String(row.comment),
    status: String(row.status),
    createdAt: asNumber(row.created_at),
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : asNumber(row.resolved_at),
  }
}

function codeReclaimFromRow(row: Record<string, unknown>): CodeReclaimRecord {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    diffVersion: asNumber(row.diff_version),
    appliedBy: String(row.applied_by),
    result: String(row.result),
    conflictDetails: asTextOrNull(row.conflict_details),
    createdAt: asNumber(row.created_at),
  }
}

// ───────────────────────── code_tasks ─────────────────────────

export function insertCodeTaskRecord(store: EngineStore, record: CodeTaskRecord): void {
  store.db
    .prepare(
      `INSERT INTO code_tasks
       (task_id, base_commit, branch, worktree_path, isolation, write_scope, diff_version, status,
        origin_workspace, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.taskId,
      record.baseCommit,
      record.branch,
      record.worktreePath,
      record.isolation,
      JSON.stringify(record.writeScope),
      record.diffVersion,
      record.status,
      record.originWorkspace,
      record.createdAt,
      record.updatedAt,
    )
}

export function getCodeTaskRecord(store: EngineStore, taskId: string): CodeTaskRecord | undefined {
  const row = store.db.prepare(`SELECT * FROM code_tasks WHERE task_id = ?`).get(taskId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : codeTaskFromRow(row)
}

export function listCodeTaskRecords(store: EngineStore, limit = 100): CodeTaskRecord[] {
  const rows = store.db
    .prepare(`SELECT * FROM code_tasks ORDER BY created_at, task_id LIMIT ?`)
    .all(limit) as Array<Record<string, unknown>>
  return rows.map(codeTaskFromRow)
}

/**
 * 受控更新：只允许移动 `diff_version` / `status` / `updated_at`。
 * `expectedDiffVersion` 是版本门（乐观锁）：不匹配就不更新（返回 0 行），
 * 防止两个并发写者各自 +1 把版本跳号。
 */
export function updateCodeTaskProgress(
  store: EngineStore,
  taskId: string,
  input: { diffVersion: number; status: string; updatedAt: number },
  expectedDiffVersion?: number,
): number {
  const result =
    expectedDiffVersion === undefined
      ? store.db
          .prepare(
            `UPDATE code_tasks SET diff_version = ?, status = ?, updated_at = ? WHERE task_id = ?`,
          )
          .run(input.diffVersion, input.status, input.updatedAt, taskId)
      : store.db
          .prepare(
            `UPDATE code_tasks
             SET diff_version = ?, status = ?, updated_at = ?
             WHERE task_id = ? AND diff_version = ?`,
          )
          .run(input.diffVersion, input.status, input.updatedAt, taskId, expectedDiffVersion)
  return Number(result.changes)
}

/** 只改状态（diff_version 原样）；版本门同样可选。 */
export function updateCodeTaskStatus(
  store: EngineStore,
  taskId: string,
  input: { status: string; updatedAt: number },
  expectedStatus?: string,
): number {
  const result =
    expectedStatus === undefined
      ? store.db
          .prepare(`UPDATE code_tasks SET status = ?, updated_at = ? WHERE task_id = ?`)
          .run(input.status, input.updatedAt, taskId)
      : store.db
          .prepare(`UPDATE code_tasks SET status = ?, updated_at = ? WHERE task_id = ? AND status = ?`)
          .run(input.status, input.updatedAt, taskId, expectedStatus)
  return Number(result.changes)
}

// ───────────────────────── code_diffs（append-only） ─────────────────────────

export function insertCodeDiffRecord(store: EngineStore, record: CodeDiffRecord): void {
  store.db
    .prepare(
      `INSERT INTO code_diffs (id, task_id, diff_version, patch, files, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(record.id, record.taskId, record.diffVersion, record.patch, JSON.stringify(record.files), record.createdAt)
}

export function getCodeDiffRecord(
  store: EngineStore,
  taskId: string,
  diffVersion: number,
): CodeDiffRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM code_diffs WHERE task_id = ? AND diff_version = ?`)
    .get(taskId, diffVersion) as Record<string, unknown> | undefined
  return row === undefined ? undefined : codeDiffFromRow(row)
}

export function latestCodeDiffRecord(store: EngineStore, taskId: string): CodeDiffRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM code_diffs WHERE task_id = ? ORDER BY diff_version DESC LIMIT 1`)
    .get(taskId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : codeDiffFromRow(row)
}

export function listCodeDiffRecords(store: EngineStore, taskId: string, limit = 100): CodeDiffRecord[] {
  const rows = store.db
    .prepare(`SELECT * FROM code_diffs WHERE task_id = ? ORDER BY diff_version ASC LIMIT ?`)
    .all(taskId, limit) as Array<Record<string, unknown>>
  return rows.map(codeDiffFromRow)
}

// ───────────────────────── code_feedback ─────────────────────────

export function insertCodeFeedbackRecord(store: EngineStore, record: CodeFeedbackRecord): void {
  store.db
    .prepare(
      `INSERT INTO code_feedback
       (id, task_id, file, line_start, line_end, diff_version, comment, status, created_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.taskId,
      record.file,
      record.lineStart,
      record.lineEnd,
      record.diffVersion,
      record.comment,
      record.status,
      record.createdAt,
      record.resolvedAt,
    )
}

export function getCodeFeedbackRecord(store: EngineStore, id: string): CodeFeedbackRecord | undefined {
  const row = store.db.prepare(`SELECT * FROM code_feedback WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : codeFeedbackFromRow(row)
}

export function listCodeFeedbackRecords(
  store: EngineStore,
  filter: { taskId: string; status?: string; diffVersion?: number; limit?: number },
): CodeFeedbackRecord[] {
  const limit = filter.limit ?? 1000
  const clauses = ['task_id = ?']
  const params: Array<string | number> = [filter.taskId]
  if (filter.status !== undefined) {
    clauses.push('status = ?')
    params.push(filter.status)
  }
  if (filter.diffVersion !== undefined) {
    clauses.push('diff_version = ?')
    params.push(filter.diffVersion)
  }
  params.push(limit)
  const rows = store.db
    .prepare(
      `SELECT * FROM code_feedback WHERE ${clauses.join(' AND ')}
       ORDER BY created_at, id LIMIT ?`,
    )
    .all(...params) as Array<Record<string, unknown>>
  return rows.map(codeFeedbackFromRow)
}

/**
 * 受控更新：只改 `status` / `resolved_at`（没有改评论 / 删除路径）。
 * `fromStatus` 是条件门（例如只允许 OPEN → STALE，不把 ADDRESSED 打回 STALE）。
 */
export function updateCodeFeedbackStatus(
  store: EngineStore,
  id: string,
  input: { status: string; resolvedAt: number | null },
  fromStatus?: string,
): number {
  const result =
    fromStatus === undefined
      ? store.db
          .prepare(`UPDATE code_feedback SET status = ?, resolved_at = ? WHERE id = ?`)
          .run(input.status, input.resolvedAt, id)
      : store.db
          .prepare(
            `UPDATE code_feedback SET status = ?, resolved_at = ? WHERE id = ? AND status = ?`,
          )
          .run(input.status, input.resolvedAt, id, fromStatus)
  return Number(result.changes)
}

/**
 * 批量把某任务下 OPEN 且版本旧于 `keepVersion` 的反馈标 STALE（一条 SQL，版本门在 WHERE 里）。
 *
 * `resolved_at` 保持 NULL：STALE 是「被新版本取代」，不是「用户已解决」；
 * 只有 ADDRESSED 才写解决时刻（避免 UI 把过期反馈显示成已解决）。
 */
export function staleCodeFeedbackRecords(
  store: EngineStore,
  taskId: string,
  keepVersion: number,
): number {
  const result = store.db
    .prepare(
      `UPDATE code_feedback SET status = 'STALE'
       WHERE task_id = ? AND status = 'OPEN' AND diff_version < ?`,
    )
    .run(taskId, keepVersion)
  return Number(result.changes)
}

// ───────────────────────── code_reclaims（append-only） ─────────────────────────

export function insertCodeReclaimRecord(store: EngineStore, record: CodeReclaimRecord): void {
  store.db
    .prepare(
      `INSERT INTO code_reclaims
       (id, task_id, diff_version, applied_by, result, conflict_details, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.taskId,
      record.diffVersion,
      record.appliedBy,
      record.result,
      record.conflictDetails,
      record.createdAt,
    )
}

export function listCodeReclaimRecords(
  store: EngineStore,
  filter: { taskId: string; limit?: number },
): CodeReclaimRecord[] {
  const rows = store.db
    .prepare(`SELECT * FROM code_reclaims WHERE task_id = ? ORDER BY created_at, id LIMIT ?`)
    .all(filter.taskId, filter.limit ?? 1000) as Array<Record<string, unknown>>
  return rows.map(codeReclaimFromRow)
}
