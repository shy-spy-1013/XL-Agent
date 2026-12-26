import { randomUUID } from 'node:crypto'
import type { EngineStore } from './engine-store.ts'

/**
 * U9（schema v30）：大文件覆盖的**写前快照**持久面（任务侧证据）。
 *
 * 纪律（与 artifact-version-store / vault store 同口径）：
 * - 业务写入只经这里；SQL 里的表名是**字面量**，`tools/field-authority.ts` 的静态写面扫描
 *   看得见唯一写者；
 * - **append-only**：只 INSERT，不 UPDATE / DELETE（清理只走 `data-scope.ts` 的任务删除链，
 *   动态表名，与 artifact_versions / vault_backups 同口径）；
 * - **内容不进模型上下文**：工具结果只出现指针（`before_snapshot`），全文只由
 *   `bus/basicWorkSnapshotRead` 按需取回；
 * - `path` 是任务工作区相对路径（与 `bus/taskFiles` / `file.read` 同源），绝对路径不落库；
 * - `prior_bytes` 是**整文件**字节数；`prior_text` 可能是其前段（`truncated=1` 如实标注，
 *   采集上限 = 写入层旧文读取上限 64KB）。
 */

export const TASK_WRITE_SNAPSHOT_COLUMNS = [
  'snapshot_id',
  'task_id',
  'input_id',
  'path',
  'prior_text',
  'prior_sha256',
  'prior_bytes',
  'truncated',
  'created_at',
] as const

export interface TaskWriteSnapshotRecord {
  snapshotId: string
  taskId: string
  /** 用户确认的写入 pin（`write-<requestId>`）：一次 pin 只执行一次。 */
  inputId: string
  /** 任务工作区相对路径（POSIX 分隔）。 */
  path: string
  /** 被覆盖的旧文全文（可能截断：见 `truncated`）。 */
  priorText: string
  /** 被覆盖那一版真实文件的 sha256（与写入点版本校验同一份字节）。 */
  priorSha256: string
  /** 整文件字节数（不是 `priorText` 的长度）。 */
  priorBytes: number
  /** `priorText` 是否只是整文件前段（采集上限 64KB）。 */
  truncated: boolean
  createdAt: number
}

function snapshotFromRow(row: Record<string, unknown>): TaskWriteSnapshotRecord {
  return {
    snapshotId: String(row.snapshot_id),
    taskId: String(row.task_id),
    inputId: String(row.input_id),
    path: String(row.path),
    priorText: String(row.prior_text),
    priorSha256: String(row.prior_sha256),
    priorBytes: Number(row.prior_bytes),
    truncated: Number(row.truncated) === 1,
    createdAt: Number(row.created_at),
  }
}

/** 追加一条写前快照（只 INSERT；(task_id, input_id) 唯一 → 同一 pin 不会写第二条）。 */
export function insertTaskWriteSnapshot(
  store: EngineStore,
  input: {
    taskId: string
    inputId: string
    path: string
    priorText: string
    priorSha256: string
    priorBytes: number
    truncated: boolean
    /** 缺省 = 新 UUID；测试可注入固定值。 */
    snapshotId?: string
    /** 缺省 = 当前时钟；测试可注入。 */
    createdAt?: number
  },
): TaskWriteSnapshotRecord {
  const record: TaskWriteSnapshotRecord = {
    snapshotId: input.snapshotId ?? `wsnap-${randomUUID()}`,
    taskId: input.taskId,
    inputId: input.inputId,
    path: input.path,
    priorText: input.priorText,
    priorSha256: input.priorSha256,
    priorBytes: input.priorBytes,
    truncated: input.truncated,
    createdAt: input.createdAt ?? Date.now(),
  }
  const placeholders = TASK_WRITE_SNAPSHOT_COLUMNS.map(() => '?').join(', ')
  store.db
    .prepare(
      `INSERT INTO task_write_snapshots (${TASK_WRITE_SNAPSHOT_COLUMNS.join(', ')}) VALUES (${placeholders})`,
    )
    .run(
      record.snapshotId,
      record.taskId,
      record.inputId,
      record.path,
      record.priorText,
      record.priorSha256,
      record.priorBytes,
      record.truncated ? 1 : 0,
      record.createdAt,
    )
  return record
}

/** 按 (task, pin) 取快照：归属校验由 SQL 谓词天然完成（跨任务读不到别人的行）。 */
export function getTaskWriteSnapshotByPin(
  store: EngineStore,
  query: { taskId: string; inputId: string },
): TaskWriteSnapshotRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM task_write_snapshots WHERE task_id = ? AND input_id = ?')
    .get(query.taskId, query.inputId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : snapshotFromRow(row)
}

/** 按 (task, path) 取最近一条快照（前端在缺少指针时的兜底读法）。 */
export function getLatestTaskWriteSnapshotByPath(
  store: EngineStore,
  query: { taskId: string; path: string },
): TaskWriteSnapshotRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM task_write_snapshots WHERE task_id = ? AND path = ? ORDER BY created_at DESC, snapshot_id DESC LIMIT 1')
    .get(query.taskId, query.path) as Record<string, unknown> | undefined
  return row === undefined ? undefined : snapshotFromRow(row)
}

/** 某任务全部快照（读面/验收核对用；默认 200 条）。 */
export function listTaskWriteSnapshots(
  store: EngineStore,
  query: { taskId: string; path?: string; limit?: number },
): TaskWriteSnapshotRecord[] {
  const limit = query.limit ?? 200
  const rows = (
    query.path === undefined
      ? store.db
          .prepare('SELECT * FROM task_write_snapshots WHERE task_id = ? ORDER BY created_at ASC, snapshot_id ASC LIMIT ?')
          .all(query.taskId, limit)
      : store.db
          .prepare('SELECT * FROM task_write_snapshots WHERE task_id = ? AND path = ? ORDER BY created_at ASC, snapshot_id ASC LIMIT ?')
          .all(query.taskId, query.path, limit)
  ) as Array<Record<string, unknown>>
  return rows.map(snapshotFromRow)
}
