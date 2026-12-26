import type { EngineStore } from './engine-store.ts'


/** 产物版本种类（契约 §2）：可编辑源 / 预览 / 导出。 */
export const ARTIFACT_VERSION_KINDS = ['source', 'preview', 'export'] as const
export type ArtifactVersionKind = (typeof ARTIFACT_VERSION_KINDS)[number]

export interface ArtifactVersionRecord {
  /** `av_<uuid>`（领域层生成；本层只搬运）。 */
  id: string
  taskId: string
  /** 产生这一版的 Run；重做之外的导出（无 Run）为 null。 */
  runId: string | null
  /** 任务工作区相对路径（POSIX 分隔）。 */
  path: string
  sha256: string
  bytes: number
  /** 同一 (task, path) 内自 1 递增的版本号。 */
  version: number
  /** 被本行取代的上一版 id；首版为 null。 */
  supersedes: string | null
  kind: ArtifactVersionKind
  /** 产出这一版的渲染 / 生成器版本（如 `sharp-thumbnail@0.35.5`、`static-html-inliner@1`）。 */
  rendererVersion: string | null
  createdAt: number
}

const ARTIFACT_VERSION_COLUMNS = [
  'id',
  'task_id',
  'run_id',
  'path',
  'sha256',
  'bytes',
  'version',
  'supersedes',
  'kind',
  'renderer_version',
  'created_at',
] as const

function asTextOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

function asNumber(value: unknown): number {
  return Number(value)
}

function artifactVersionFromRow(row: Record<string, unknown>): ArtifactVersionRecord {
  const kind = String(row.kind)
  if (!(ARTIFACT_VERSION_KINDS as readonly string[]).includes(kind)) {
    throw new Error(`artifact_versions.kind 非法（库内值不可信）：${kind}`)
  }
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    runId: asTextOrNull(row.run_id),
    path: String(row.path),
    sha256: String(row.sha256),
    bytes: asNumber(row.bytes),
    version: asNumber(row.version),
    supersedes: asTextOrNull(row.supersedes),
    kind: kind as ArtifactVersionKind,
    rendererVersion: asTextOrNull(row.renderer_version),
    createdAt: asNumber(row.created_at),
  }
}

/** 追加一版产物事实（append-only；版本号唯一约束由 (task_id, path, version) 保证）。 */
export function insertArtifactVersionRecord(store: EngineStore, record: ArtifactVersionRecord): void {
  const placeholders = ARTIFACT_VERSION_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(`INSERT INTO artifact_versions (${ARTIFACT_VERSION_COLUMNS.join(', ')}) VALUES (${placeholders})`)
    .run(
      record.id,
      record.taskId,
      record.runId,
      record.path,
      record.sha256,
      record.bytes,
      record.version,
      record.supersedes,
      record.kind,
      record.rendererVersion,
      record.createdAt,
    )
}

export function getArtifactVersionRecord(store: EngineStore, id: string): ArtifactVersionRecord | undefined {
  const row = store.db.prepare('SELECT * FROM artifact_versions WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : artifactVersionFromRow(row)
}

/** 某 (task, path) 的当前版本（版本号最大者）；没有历史返回 undefined。 */
export function latestArtifactVersionRecord(
  store: EngineStore,
  taskId: string,
  path: string,
): ArtifactVersionRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM artifact_versions WHERE task_id = ? AND path = ? ORDER BY version DESC LIMIT 1')
    .get(taskId, path) as Record<string, unknown> | undefined
  return row === undefined ? undefined : artifactVersionFromRow(row)
}

/** 某任务某路径的完整版本链（升序 = 从旧到新）。 */
export function listArtifactVersionChain(store: EngineStore, taskId: string, path: string): ArtifactVersionRecord[] {
  const rows = store.db
    .prepare('SELECT * FROM artifact_versions WHERE task_id = ? AND path = ? ORDER BY version ASC')
    .all(taskId, path) as Array<Record<string, unknown>>
  return rows.map(artifactVersionFromRow)
}

export interface ArtifactVersionQuery {
  taskId: string
  path?: string
  kind?: ArtifactVersionKind
  runId?: string
  /** 默认 200（个人任务规模；读面分页归 bus 层）。 */
  limit?: number
}

/** 读面：按任务列出各路径的最新版本（默认每路径只给最新一版，链式历史用 listArtifactVersionChain）。 */
export function listArtifactVersionRecords(
  store: EngineStore,
  query: ArtifactVersionQuery,
): ArtifactVersionRecord[] {
  const limit = query.limit ?? 200
  const where: string[] = ['task_id = ?']
  const params: Array<string | number> = [query.taskId]
  if (query.path !== undefined) {
    where.push('path = ?')
    params.push(query.path)
  }
  if (query.kind !== undefined) {
    where.push('kind = ?')
    params.push(query.kind)
  }
  if (query.runId !== undefined) {
    where.push('run_id = ?')
    params.push(query.runId)
  }
  const rows = store.db
    .prepare(
      `SELECT * FROM artifact_versions WHERE ${where.join(' AND ')} ORDER BY path ASC, version DESC LIMIT ?`,
    )
    .all(...params, limit) as Array<Record<string, unknown>>
  return rows.map(artifactVersionFromRow)
}

/** 某任务所有路径的当前版本行（每个 path 只取 version 最大的一行）。 */
export function listLatestArtifactVersions(store: EngineStore, taskId: string, limit = 500): ArtifactVersionRecord[] {
  const rows = store.db
    .prepare(
      `SELECT v.* FROM artifact_versions v
        JOIN (
          SELECT path, MAX(version) AS version FROM artifact_versions WHERE task_id = ? GROUP BY path
        ) head ON head.path = v.path AND head.version = v.version
       WHERE v.task_id = ?
       ORDER BY v.path ASC
       LIMIT ?`,
    )
    .all(taskId, taskId, limit) as Array<Record<string, unknown>>
  return rows.map(artifactVersionFromRow)
}

/** 某任务最新一版按 kind 过滤（DesignArtifactRef 投影用；无则 undefined）。 */
export function latestArtifactVersionOfKind(
  store: EngineStore,
  taskId: string,
  kind: ArtifactVersionKind,
  runId?: string,
): ArtifactVersionRecord | undefined {
  const rows = (
    runId === undefined
      ? store.db
          .prepare('SELECT * FROM artifact_versions WHERE task_id = ? AND kind = ? ORDER BY created_at DESC, version DESC LIMIT 1')
          .all(taskId, kind)
      : store.db
          .prepare(
            'SELECT * FROM artifact_versions WHERE task_id = ? AND kind = ? AND run_id = ? ORDER BY created_at DESC, version DESC LIMIT 1',
          )
          .all(taskId, kind, runId)
  ) as Array<Record<string, unknown>>
  return rows.length === 0 ? undefined : artifactVersionFromRow(rows[0]!)
}
