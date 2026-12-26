import {
  addCodeFeedback,
  buildCodeFeedbackInjection,
  CodeTaskError,
  hashWorktreePath,
  isCodeFeedbackStatus,
  isCodeTaskError,
  isCodeTaskStatus,
  loadCodeTask,
} from '@personal/task-domain'
import {
  getCodeTaskRecord,
  getTaskRecord,
  latestCodeDiffRecord,
  listCodeFeedbackRecords,
  listCodeReclaimRecords,
  listCodeTaskRecords,
  type CodeDiffRecord,
  type CodeFeedbackRecord,
  type CodeReclaimRecord as StoredCodeReclaimRecord,
  type CodeTaskRecord as StoredCodeTaskRecord,
  type EngineStore,
} from '@personal/persistence'
import { taskEventCursor } from './task-page.ts'
import type {
  CodeConsistencyView,
  CodeDiffView,
  CodeFeedbackReworkResponse,
  CodeFeedbackView,
  CodeFileChangeView,
  CodeReclaimView,
  CodeTaskView,
  CodeTasksListResponse,
  CodeWorkbenchResponse,
} from './code-contract.ts'


/** 读时一致性复核的批量上限：超过就不逐个读盘（界面显示「未校验」，不是「一致」）。 */
export const CODE_CONSISTENCY_FILE_LIMIT = 200

export type CodeReadResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string; taskId?: string }

export function wireTask(record: StoredCodeTaskRecord, title?: string): CodeTaskView {
  if (!isCodeTaskStatus(record.status)) {
    throw new CodeTaskError('CODE_RECLAIM_INVALID', `code_tasks.status 是非法值：${record.status}`)
  }
  if (record.isolation !== 'worktree' && record.isolation !== 'direct') {
    throw new CodeTaskError('CODE_RECLAIM_INVALID', `code_tasks.isolation 是非法值：${record.isolation}`)
  }
  const isolation: CodeTaskView['isolation'] = record.isolation === 'direct' ? 'direct' : 'worktree'
  return {
    taskId: record.taskId,
    baseCommit: record.baseCommit,
    // 前端契约要求字符串；direct 隔离没有分支 / worktree（null → ''，由 isolation 说明含义）。
    branch: record.branch ?? '',
    worktreePath: record.worktreePath ?? '',
    isolation,
    writeScope: [...record.writeScope],
    diffVersion: record.diffVersion,
    status: record.status,
    originWorkspace: record.originWorkspace,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(title === undefined ? {} : { title }),
  }
}

function consistencyOf(
  codeTask: StoredCodeTaskRecord,
  files: readonly { path: string; afterSha: string | null; status: string }[],
): Map<string, { consistency: CodeConsistencyView; detail?: string }> {
  const result = new Map<string, { consistency: CodeConsistencyView; detail?: string }>()
  if (codeTask.isolation !== 'worktree' || codeTask.worktreePath === null) return result
  // 终态任务没有可回收的 worktree（APPLIED 会清理）；不再读盘制造「全部缺失」的噪声。
  if (codeTask.status === 'RECLAIMED' || codeTask.status === 'ABANDONED') return result
  if (files.length === 0 || files.length > CODE_CONSISTENCY_FILE_LIMIT) return result
  for (const file of files) {
    const expected = file.status === 'deleted' ? null : file.afterSha
    let actual: string | null
    try {
      actual = hashWorktreePath(codeTask.worktreePath, file.path)
    } catch (error) {
      result.set(file.path, {
        consistency: 'external_modified',
        detail: error instanceof Error ? error.message : String(error),
      })
      continue
    }
    if (actual === expected) result.set(file.path, { consistency: 'available' })
    else if (actual === null) result.set(file.path, { consistency: 'missing' })
    else result.set(file.path, { consistency: 'hash_mismatch' })
  }
  return result
}

function wireDiff(record: CodeDiffRecord, codeTask: StoredCodeTaskRecord): CodeDiffView {
  const consistency = consistencyOf(codeTask, record.files)
  const files: CodeFileChangeView[] = record.files.map((file) => {
    const checked = consistency.get(file.path)
    return {
      path: file.path,
      beforeSha: file.beforeSha,
      afterSha: file.afterSha,
      status: file.status,
      ...(checked === undefined
        ? {}
        : { consistency: checked.consistency, ...(checked.detail === undefined ? {} : { detail: checked.detail }) }),
    }
  })
  return {
    taskId: record.taskId,
    diffVersion: record.diffVersion,
    baseCommit: codeTask.baseCommit,
    patch: record.patch,
    files,
    createdAt: record.createdAt,
  }
}

export function wireFeedback(record: CodeFeedbackRecord): CodeFeedbackView {
  if (!isCodeFeedbackStatus(record.status)) {
    throw new CodeTaskError('CODE_FEEDBACK_INVALID', `code_feedback.status 是非法值：${record.status}`)
  }
  return {
    id: record.id,
    taskId: record.taskId,
    file: record.file,
    lineStart: record.lineStart,
    lineEnd: record.lineEnd,
    diffVersion: record.diffVersion,
    comment: record.comment,
    status: record.status,
    createdAt: record.createdAt,
    resolvedAt: record.resolvedAt,
  }
}

export function wireReclaim(record: StoredCodeReclaimRecord): CodeReclaimView {
  return {
    id: record.id,
    taskId: record.taskId,
    diffVersion: record.diffVersion,
    appliedBy: record.appliedBy,
    result: record.result as CodeReclaimView['result'],
    conflictDetails: record.conflictDetails,
    createdAt: record.createdAt,
  }
}

export function readCodeWorkbench(input: {
  store: EngineStore
  taskId: string
}): CodeReadResult<CodeWorkbenchResponse> {
  const { store, taskId } = input
  if (typeof taskId !== 'string' || taskId.length === 0) {
    return { ok: false, code: 'bus/invalid-args', message: 'bus/codeWorkbenchGet: taskId 必须是非空字符串' }
  }
  const task = getTaskRecord(store, taskId)
  if (task === undefined) {
    return {
      ok: false,
      code: 'bus/task-not-found',
      message: `bus/codeWorkbenchGet: 任务不存在 ${taskId}`,
      taskId,
    }
  }
  let codeRecordPresent: boolean
  try {
    // 行解码（JSON 列）也可能失败：下面统一转成结构化 code，不让它变成 500。
    codeRecordPresent = getCodeTaskRecord(store, taskId) !== undefined
  } catch (error) {
    return { ok: false, code: 'code/internal-error', message: errorText(error), taskId }
  }
  if (!codeRecordPresent) {
    return {
      ok: false,
      code: 'code/not-a-code-task',
      message: `任务 ${taskId} 没有编码上下文（不是编码任务，或还没有创建编码任务）`,
      taskId,
    }
  }
  try {
    const codeTask = loadCodeTask(store, taskId)
    const latest = latestCodeDiffRecord(store, taskId) ?? null
    return {
      ok: true,
      value: {
        taskId,
        taskVersion: task.taskVersion,
        eventCursor: taskEventCursor(store, taskId),
        task: wireTask(codeTask, task.title),
        diff: latest === null ? null : wireDiff(latest, codeTask),
        feedback: listCodeFeedbackRecords(store, { taskId }).map(wireFeedback),
        reclaims: listCodeReclaimRecords(store, { taskId }).map(wireReclaim),
      },
    }
  } catch (error) {
    return { ok: false, code: codeErrorToWire(error), message: errorText(error), taskId }
  }
}

/** 并行编码任务列表（不按状态过滤：已回收 / 冲突也要能看到）。 */
export function readCodeTasksList(input: { store: EngineStore; limit?: number }): CodeTasksListResponse {
  const raw = input.limit ?? 50
  const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, 200) : 50
  const tasks = listCodeTaskRecords(input.store, limit).map((record) => {
    const task = getTaskRecord(input.store, record.taskId)
    return wireTask(record, task?.title)
  })
  return { tasks, generatedAt: Date.now() }
}

export function latestCodeDiffOf(store: EngineStore, taskId: string, codeTask?: StoredCodeTaskRecord): CodeDiffView | null {
  const latest = latestCodeDiffRecord(store, taskId)
  if (latest === undefined) return null
  const record = codeTask ?? getCodeTaskRecord(store, taskId)
  if (record === undefined) return null
  return wireDiff(latest, record)
}

/** `code.feedback.add`：新增行级反馈（OPEN），绑定调用方看到的 diff 版本。 */
export function addCodeFeedbackAtWire(input: {
  store: EngineStore
  taskId: string
  file: string
  lineStart: number
  lineEnd: number
  diffVersion: number
  comment: string
}): CodeFeedbackRecord {
  return addCodeFeedback({
    store: input.store,
    taskId: input.taskId,
    file: input.file,
    lineStart: input.lineStart,
    lineEnd: input.lineEnd,
    diffVersion: input.diffVersion,
    comment: input.comment,
  })
}

export interface CodeReworkSelection {
  injected: number
  /** 本次真正排进返工上下文的反馈（`injected` 的明细）。 */
  selected: CodeFeedbackRecord[]
  /** 任务全量反馈（响应投影用；不因本次返工丢掉 STALE / ADDRESSED 行）。 */
  feedback: CodeFeedbackRecord[]
  promptText: string
  task: StoredCodeTaskRecord
}

/**
 * `code.feedback.rework` 的**纯准备**：只读校验 + 生成下一轮注入文本。
 * 真正的「排队 / 注入」由运行时（`queueCodeRework`）完成；没有运行时就不谎称已注入。
 */
export function prepareCodeRework(input: {
  store: EngineStore
  taskId: string
  diffVersion: number
  feedbackIds?: readonly string[]
}): CodeReworkSelection {
  const task = loadCodeTask(input.store, input.taskId)
  if (task.status === 'RECLAIMED' || task.status === 'ABANDONED') {
    throw new CodeTaskError('CODE_ILLEGAL_TRANSITION', `编码任务 ${task.taskId} 已终态（${task.status}），不能提交返工`)
  }
  if (!Number.isInteger(input.diffVersion) || input.diffVersion < 1) {
    throw new CodeTaskError('CODE_FEEDBACK_INVALID', `diffVersion 必须是正整数，收到 ${String(input.diffVersion)}`)
  }
  if (input.diffVersion !== task.diffVersion) {
    throw new CodeTaskError(
      'CODE_DIFF_VERSION_STALE',
      `返工请求的 diff 版本已过期：请求 v${String(input.diffVersion)}，当前 v${String(task.diffVersion)}；请刷新后再提交`,
    )
  }
  const injection = buildCodeFeedbackInjection(input.store, task.taskId)
  const requested = input.feedbackIds === undefined ? null : new Set(input.feedbackIds)
  const missing = requested === null ? [] : [...requested].filter((id) => !injection.items.some((item) => item.id === id))
  if (missing.length > 0) {
    throw new CodeTaskError(
      'CODE_FEEDBACK_INVALID',
      `这些反馈不是当前 diff v${String(task.diffVersion)} 的 OPEN 反馈，不能注入返工：${missing.join(', ')}`,
    )
  }
  const selected = requested === null ? injection.items : injection.items.filter((item) => requested.has(item.id))
  const allFeedback = listCodeFeedbackRecords(input.store, { taskId: task.taskId })
  if (selected.length === 0) {
    return { injected: 0, selected: [], feedback: allFeedback, promptText: '', task }
  }
  const lines = selected.map((item) => `- ${item.file}:${String(item.lineStart)}-${String(item.lineEnd)}：${item.comment}`)
  const promptText = [
    `以下是对当前 diff v${String(task.diffVersion)} 的逐行反馈（共 ${String(selected.length)} 条）。`,
    '下一轮必须逐条处理；完成后说明每条是怎么改的。',
    ...lines,
  ].join('\n')
  return { injected: selected.length, selected, feedback: allFeedback, promptText, task }
}

/** `CodeTaskError.code` → 稳定的 wire 错误码（`CODE_WRITE_SCOPE_VIOLATION` → `code/write-scope-violation`）。 */
export function codeErrorToWire(error: unknown): string {
  if (isCodeTaskError(error)) {
    if (error.code === 'CODE_TASK_NOT_FOUND') return 'code/code-task-not-found'
    return `code/${error.code.replace(/^CODE_/u, '').toLowerCase().replace(/_/gu, '-')}`
  }
  return 'code/internal-error'
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type { CodeFeedbackReworkResponse }
