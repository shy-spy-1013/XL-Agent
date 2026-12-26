import {
  getLatestTaskWriteSnapshotByPath,
  getTaskRecord,
  getTaskWriteSnapshotByPin,
  type EngineStore,
} from '@personal/persistence'

/**
 * U9 · `bus/basicWorkSnapshotRead({taskId, writeInputId?, path?})` 的 wire 契约与纯读实现。
 *
 * 为什么单独一条只读通道：`write_task_file` 的模型面只回传 ≤12k 的内联旧文（否则上下文被
 * 大文件撑爆）；超限部分作为**任务侧证据**存进 `task_write_snapshots`，前端要行级对照时
 * 按需读回。全文**永远不随工具结果走**，只有这条只读通道能取。
 *
 * 纪律：
 * - **归属校验**：行按 `(task_id, input_id)` / `(task_id, path)` 取，跨任务读别人的快照
 *   在 SQL 谓词处就查不到（结构化 `not_found`，不泄露「别人的快照存在」）；
 * - 任务不存在 → 远程错误 `bus/task-not-found`（与 `bus/taskFiles` / `bus/artifactVersions`
 *   同口径：不返回空结果冒充「没有快照」）；
 * - 快照不存在 / 已随任务清理 → 结构化 `{kind:'not_found'}`（前端回退「缺少旧版本」）；
 * - 上限口径如实：快照采集上限 = 写入层旧文读取上限 64KB（`PINNED_WRITE_BEFORE_MAX_BYTES`），
 *   超出部分**从未进入证据**，`truncated=true` 如实标注；因此不需要分页（单条 ≤64KB）。
 */
export interface BasicWorkSnapshotQuery {
  taskId: string
  /** 用户确认过的写入 pin（`write-<requestId>`）；与 `path` 至少给一个。 */
  writeInputId?: string
  /** 任务工作区相对路径（没有指针时的兜底读法：取该路径最近一条快照）。 */
  path?: string
}

export type BasicWorkSnapshotReadResponse =
  | {
    kind: 'text'
    taskId: string
    snapshotId: string
    inputId: string
    path: string
    text: string
    /** 存的就是整文件前段（采集上限 64KB）；前端须如实标注「只对照已读前段」。 */
    truncated: boolean
    /** 整文件字节数（不是 `text.length`）。 */
    bytes: number
    /** 被覆盖那一版真实文件的 sha256（与写入点版本校验同一份字节）。 */
    sha256: string
    createdAt: number
  }
  | {
    kind: 'not_found'
    code: 'snapshot-not-found'
    message: string
  }

export class BasicWorkSnapshotError extends Error {
  readonly code: 'bus/invalid-args' | 'bus/task-not-found'

  constructor(code: 'bus/invalid-args' | 'bus/task-not-found', message: string) {
    super(message)
    this.name = 'BasicWorkSnapshotError'
    this.code = code
  }
}

/** 只读实现：校验任务归属 → 按 pin（优先）或路径取快照 → 形状化返回。 */
export function readBasicWorkSnapshot(
  store: EngineStore,
  query: BasicWorkSnapshotQuery,
): BasicWorkSnapshotReadResponse {
  const taskId = typeof query.taskId === 'string' ? query.taskId.trim() : ''
  if (taskId.length === 0) throw new BasicWorkSnapshotError('bus/invalid-args', 'basicWorkSnapshotRead: taskId 必须是非空字符串')
  const inputId = typeof query.writeInputId === 'string' ? query.writeInputId.trim() : ''
  const path = typeof query.path === 'string' ? query.path.trim() : ''
  if (inputId.length === 0 && path.length === 0) {
    throw new BasicWorkSnapshotError('bus/invalid-args', 'basicWorkSnapshotRead: writeInputId 与 path 至少给一个')
  }
  if (getTaskRecord(store, taskId) === undefined) {
    throw new BasicWorkSnapshotError('bus/task-not-found', `basicWorkSnapshotRead: 任务不存在 ${taskId}`)
  }
  const record = inputId.length > 0
    ? getTaskWriteSnapshotByPin(store, { taskId, inputId })
    : getLatestTaskWriteSnapshotByPath(store, { taskId, path })
  if (record === undefined) {
    return {
      kind: 'not_found',
      code: 'snapshot-not-found',
      message: inputId.length > 0
        ? '这次写入的旧文快照不存在（可能已随任务清理）：无法生成行级对照。'
        : '这条路径没有可用的写前快照（可能已随任务清理）：无法生成行级对照。',
    }
  }
  return {
    kind: 'text',
    taskId,
    snapshotId: record.snapshotId,
    inputId: record.inputId,
    path: record.path,
    text: record.priorText,
    truncated: record.truncated,
    bytes: record.priorBytes,
    sha256: record.priorSha256,
    createdAt: record.createdAt,
  }
}
