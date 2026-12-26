import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  getCodeDiffRecord,
  getCodeFeedbackRecord,
  getCodeTaskRecord,
  getTaskRecord,
  insertAuthorizationRecord,
  insertCodeDiffRecord,
  insertCodeFeedbackRecord,
  insertCodeReclaimRecord,
  insertCodeTaskRecord,
  latestCodeDiffRecord,
  listAuthorizationRecords,
  listCodeFeedbackRecords,
  listCodeReclaimRecords,
  markAuthorizationUsed,
  staleCodeFeedbackRecords,
  updateCodeFeedbackStatus,
  updateCodeTaskProgress,
  updateCodeTaskStatus,
  type CodeDiffRecord,
  type CodeFeedbackRecord,
  type CodeFileChange,
  type CodeReclaimRecord,
  type CodeTaskRecord,
  type EngineStore,
} from '@personal/persistence'
import {
  matchesAuthorization,
  type AuthorizationRecord,
  type AuthorizationRequest,
} from '@personal/sandbox'
import {
  CODE_RECLAIM_ACTION,
  CODE_RECLAIM_TOOL,
  CODE_TASK_STATUSES,
  CodeTaskError,
  canTransitionCodeTask,
  codeReclaimAuthorization,
  isCodeIsolation,
  isCodeTaskStatus,
  isCodeTaskTerminalStatus,
  normalizeWriteScope,
  reclaimParamDigest,
  writeScopeViolations,
  type CodeIsolation,
  type CodeTaskStatus,
} from './code-types.ts'
// 一次性授权有效期沿用域层同一个常量（不另起一份 TTL）。
import { DEFAULT_AUTHORIZATION_TTL_MS } from './domain.ts'
import {
  applyPatchToWorkspace,
  canonicalizePath,
  createGitWorktree,
  defaultGitRunner,
  hashWorktreePath,
  headCommit,
  listDirtyPaths,
  removeGitWorktree,
  resolveCommit,
  resolveRepoRoot,
  reversePatchFromWorkspace,
  snapshotWorktreeDiff,
  type GitRunner,
} from './code-worktree.ts'


// ───────────────────────── 创建 ─────────────────────────

export interface NowProvider {
  now?: () => number
}

export interface CreateCodeTaskInput extends NowProvider {
  store: EngineStore
  taskId: string
  /** 任务工作区（origin）；必须是 git 工作树内的目录。 */
  originWorkspace: string
  isolation?: CodeIsolation
  /** 目标 base commit / rev；缺省 HEAD。 */
  baseCommit?: string
  /** 允许写入的仓库相对前缀；缺省空数组 = 不限制（隔离 worktree 内）。 */
  writeScope?: readonly string[]
  /** 测试 / 特殊场景覆盖分支与路径。 */
  branch?: string
  worktreePath?: string
  runner?: GitRunner
  timeoutMs?: number
}

export interface CreateCodeTaskResult {
  codeTask: CodeTaskRecord
  worktree: {
    repoRoot: string
    worktreePath: string
    branch: string
    baseCommit: string
    agentsExcluded: boolean
  } | null
}

/**
 * 创建编码任务：解析 base → 建命名分支 + worktree（或 direct）→ 记 `code_tasks`（ACTIVE, v0）。
 *
 * 失败语义：worktree 已建但落库失败 → 删 worktree（保留分支不碍事）；
 * 分支 / 路径冲突在建任何东西之前就拒绝（契约 §3 步 2「冲突即失败」）。
 */
export function createCodeTask(input: CreateCodeTaskInput): CreateCodeTaskResult {
  const { store, taskId } = input
  const now = input.now ?? Date.now
  if (getCodeTaskRecord(store, taskId) !== undefined) {
    throw new CodeTaskError('CODE_TASK_EXISTS', `任务 ${taskId} 已有编码上下文（一个任务一个 code_tasks 行）`)
  }
  const task = getTaskRecord(store, taskId)
  if (task === undefined) {
    throw new CodeTaskError('CODE_TASK_NOT_FOUND', `任务 ${taskId} 不存在：编码任务必须挂在已存在的任务上`)
  }
  const originWorkspace = resolve(input.originWorkspace)
  if (!existsSync(originWorkspace) || !statSync(originWorkspace).isDirectory()) {
    throw new CodeTaskError('CODE_NOT_A_GIT_REPOSITORY', `origin workspace 不存在或不是目录：${originWorkspace}`)
  }
  // 编码隔离必须发生在**任务自己的工作区**里：origin 与任务行不一致时拒绝（防串仓库写）。
  if (task.originWorkspace !== null && task.originWorkspace.trim().length > 0) {
    if (canonicalizePath(task.originWorkspace) !== canonicalizePath(originWorkspace)) {
      throw new CodeTaskError(
        'CODE_ORIGIN_MISMATCH',
        `originWorkspace（${originWorkspace}）与任务 ${taskId} 的 origin_workspace（${task.originWorkspace}）不一致：拒绝跨工作区建编码任务`,
      )
    }
  }
  const isolation: CodeIsolation = input.isolation ?? 'worktree'
  if (!isCodeIsolation(isolation)) {
    throw new CodeTaskError('CODE_RECLAIM_INVALID', `isolation 必须是 worktree / direct，收到 ${JSON.stringify(input.isolation)}`)
  }
  const writeScope = normalizeWriteScope(input.writeScope ?? [])
  const runner = input.runner ?? defaultGitRunner
  const repoRoot = resolveRepoRoot(originWorkspace, runner)

  const createdAt = now()
  if (isolation === 'direct') {
    const baseCommit = input.baseCommit === undefined ? headCommit(repoRoot, runner) : resolveCommit(repoRoot, input.baseCommit, runner)
    const record: CodeTaskRecord = {
      taskId,
      baseCommit,
      branch: null,
      worktreePath: null,
      isolation,
      writeScope,
      diffVersion: 0,
      status: 'ACTIVE',
      originWorkspace,
      createdAt,
      updatedAt: createdAt,
    }
    insertCodeTaskRecord(store, record)
    return { codeTask: record, worktree: null }
  }

  const created = createGitWorktree({
    repoRoot,
    taskId,
    ...(input.baseCommit === undefined ? {} : { baseCommit: input.baseCommit }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    ...(input.worktreePath === undefined ? {} : { worktreePath: input.worktreePath }),
    runner,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  })
  const record: CodeTaskRecord = {
    taskId,
    baseCommit: created.baseCommit,
    branch: created.branch,
    worktreePath: created.worktreePath,
    isolation,
    writeScope,
    diffVersion: 0,
    status: 'ACTIVE',
    originWorkspace,
    createdAt,
    updatedAt: createdAt,
  }
  try {
    insertCodeTaskRecord(store, record)
  } catch (error) {
    try {
      removeGitWorktree({ repoRoot, worktreePath: created.worktreePath, runner })
    } catch {
      // 回滚是 best-effort：原始错误（库写失败）更重要。
    }
    throw error
  }
  return {
    codeTask: record,
    worktree: {
      repoRoot: created.repoRoot,
      worktreePath: created.worktreePath,
      branch: created.branch,
      baseCommit: created.baseCommit,
      agentsExcluded: created.agentsExcluded,
    },
  }
}

// ───────────────────────── 状态 ─────────────────────────

export function loadCodeTask(store: EngineStore, taskId: string): CodeTaskRecord {
  const record = getCodeTaskRecord(store, taskId)
  if (record === undefined) throw new CodeTaskError('CODE_TASK_NOT_FOUND', `任务 ${taskId} 没有编码上下文`)
  if (!isCodeTaskStatus(record.status)) {
    throw new CodeTaskError('CODE_RECLAIM_INVALID', `code_tasks.status 是非法值：${record.status}`)
  }
  if (!isCodeIsolation(record.isolation)) {
    throw new CodeTaskError('CODE_RECLAIM_INVALID', `code_tasks.isolation 是非法值：${record.isolation}`)
  }
  return record
}

export interface MarkCodeTaskStatusInput extends NowProvider {
  store: EngineStore
  taskId: string
  status: CodeTaskStatus
  runner?: GitRunner
  /** ABANDONED 时是否顺手删 worktree（保留分支与记录）。缺省 true。 */
  cleanupWorktree?: boolean
}

/**
 * 受控状态迁移（白名单 + 条件更新；同状态幂等）。
 * 终态（RECLAIMED / ABANDONED）不再接受任何迁移。
 */
export function markCodeTaskStatus(input: MarkCodeTaskStatusInput): CodeTaskRecord {
  const now = input.now ?? Date.now
  const task = loadCodeTask(input.store, input.taskId)
  const from = task.status as CodeTaskStatus
  if (!isCodeTaskStatus(input.status)) {
    throw new CodeTaskError('CODE_ILLEGAL_TRANSITION', `目标状态非法：${String(input.status)}`)
  }
  if (from === input.status) return task
  if (!canTransitionCodeTask(from, input.status)) {
    throw new CodeTaskError(
      'CODE_ILLEGAL_TRANSITION',
      `编码任务 ${task.taskId} 不能从 ${from} 迁到 ${input.status}（终态不可再变）`,
      { from, to: input.status, allowed: CODE_TASK_STATUSES },
    )
  }
  const changed = updateCodeTaskStatus(
    input.store,
    task.taskId,
    { status: input.status, updatedAt: now() },
    from,
  )
  if (changed === 0) {
    throw new CodeTaskError('CODE_ILLEGAL_TRANSITION', `编码任务 ${task.taskId} 状态已被并发改动，请刷新后重试`)
  }
  if (input.status === 'ABANDONED' && (input.cleanupWorktree ?? true)) {
    cleanupWorktreeBestEffort(task, input.runner ?? defaultGitRunner)
  }
  return loadCodeTask(input.store, task.taskId)
}

/** 放弃编码任务（ABANDONED，终态）；worktree 清理失败只返回告警，不回滚状态。 */
export function abandonCodeTask(
  input: Omit<MarkCodeTaskStatusInput, 'status'>,
): { codeTask: CodeTaskRecord; worktreeWarning: string | null } {
  const task = markCodeTaskStatus({ ...input, status: 'ABANDONED', cleanupWorktree: false })
  const warning = cleanupWorktreeBestEffort(task, input.runner ?? defaultGitRunner)
  return { codeTask: task, worktreeWarning: warning }
}

function cleanupWorktreeBestEffort(task: CodeTaskRecord, runner: GitRunner): string | null {
  if (task.isolation !== 'worktree' || task.worktreePath === null) return null
  try {
    removeGitWorktree({ repoRoot: resolveRepoRoot(task.originWorkspace, runner), worktreePath: task.worktreePath, runner })
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// ───────────────────────── diff 版本 ─────────────────────────

export interface RecordCodeDiffInput extends NowProvider {
  store: EngineStore
  taskId: string
  /** 本轮返工已处理的反馈 id（在生成新版本的同事务里标 ADDRESSED）。 */
  addressedFeedbackIds?: readonly string[]
  /** 越界写入是否拒绝（缺省 true：检测到 write_scope 外路径就不落 diff 版本）。 */
  enforceWriteScope?: boolean
  runner?: GitRunner
  timeoutMs?: number
}

export type RecordCodeDiffResult =
  | {
      status: 'UNCHANGED'
      diffVersion: number
      diff: CodeDiffRecord | null
      feedbackAddressed: 0
      feedbackStale: 0
      changedPaths: []
    }
  | {
      status: 'RECORDED'
      diffVersion: number
      diff: CodeDiffRecord
      feedbackAddressed: number
      feedbackStale: number
      changedPaths: string[]
    }

function fileListsEqual(left: readonly CodeFileChange[], right: readonly CodeFileChange[]): boolean {
  if (left.length !== right.length) return false
  return left.every((item, index) => {
    const other = right[index]
    return (
      other !== undefined
      && item.path === other.path
      && item.beforeSha === other.beforeSha
      && item.afterSha === other.afterSha
      && item.status === other.status
    )
  })
}

/**
 * 生成（或确认没有）新 diff 版本。
 *
 * - **没有有效变更**（patch 与文件 hash 清单都同上一版）→ 不递增版本（避免模型空转刷版本号）；
 * - 有变更 → `diff_version + 1`，同事务写入新 diff 行、把上一版仍 OPEN 的反馈标 STALE；
 *   `addressedFeedbackIds` 里的反馈标 ADDRESSED（返工完成），其余旧版本 OPEN 一律 STALE。
 */
export function recordCodeDiff(input: RecordCodeDiffInput): RecordCodeDiffResult {
  const store = input.store
  const now = input.now ?? Date.now
  const task = loadCodeTask(store, input.taskId)
  if (isCodeTaskTerminalStatus(task.status)) {
    throw new CodeTaskError('CODE_ILLEGAL_TRANSITION', `编码任务 ${task.taskId} 已终态（${task.status}），不再生成 diff`)
  }
  if (task.isolation !== 'worktree' || task.worktreePath === null) {
    throw new CodeTaskError('CODE_NOT_WORKTREE_ISOLATION', `只对 worktree 隔离的编码任务生成 diff（${task.taskId} 是 ${task.isolation}）`)
  }
  const runner = input.runner ?? defaultGitRunner
  const repoRoot = resolveRepoRoot(task.originWorkspace, runner)
  const snapshot = snapshotWorktreeDiff({
    worktreePath: task.worktreePath,
    baseCommit: task.baseCommit,
    repoRoot,
    runner,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  })

  const violations = writeScopeViolations(task.writeScope, snapshot.files.map((file) => file.path))
  if (violations.length > 0 && (input.enforceWriteScope ?? true)) {
    throw new CodeTaskError(
      'CODE_WRITE_SCOPE_VIOLATION',
      `本次变更越出 write_scope（${task.writeScope.join(', ')}）：${violations.join(', ')}；拒绝生成 diff 版本`,
      { violations },
    )
  }

  const latest = latestCodeDiffRecord(store, task.taskId)
  const unchanged =
    latest !== undefined
      ? latest.patch === snapshot.patch && fileListsEqual(latest.files, snapshot.files)
      : snapshot.patch === '' && snapshot.files.length === 0
  if (unchanged) {
    return {
      status: 'UNCHANGED',
      diffVersion: task.diffVersion,
      diff: latest ?? null,
      feedbackAddressed: 0,
      feedbackStale: 0,
      changedPaths: [],
    }
  }

  const addressedIds: string[] = []
  for (const id of new Set(input.addressedFeedbackIds ?? [])) {
    const feedback = getCodeFeedbackRecord(store, id)
    if (feedback === undefined || feedback.taskId !== task.taskId) {
      throw new CodeTaskError('CODE_FEEDBACK_INVALID', `反馈 ${id} 不存在或不属于任务 ${task.taskId}`)
    }
    if (feedback.status === 'STALE') {
      throw new CodeTaskError('CODE_FEEDBACK_INVALID', `反馈 ${id} 已 STALE（绑定旧 diff 版本），不能标记为 ADDRESSED`)
    }
    // 已 ADDRESSED 幂等跳过（返工重试不该因为重复提交同一清单而失败）。
    if (feedback.status === 'OPEN') addressedIds.push(id)
  }

  const nextVersion = task.diffVersion + 1
  const at = now()
  const diff: CodeDiffRecord = {
    id: `code-diff-${randomUUID()}`,
    taskId: task.taskId,
    diffVersion: nextVersion,
    patch: snapshot.patch,
    files: snapshot.files,
    createdAt: at,
  }
  let feedbackAddressed = 0
  let feedbackStale = 0
  store.transaction(() => {
    insertCodeDiffRecord(store, diff)
    const moved = updateCodeTaskProgress(
      store,
      task.taskId,
      { diffVersion: nextVersion, status: task.status, updatedAt: at },
      task.diffVersion,
    )
    if (moved === 0) {
      throw new CodeTaskError('CODE_DIFF_VERSION_STALE', `任务 ${task.taskId} 的 diff 版本已被并发推进，本次生成作废`, {
        expected: task.diffVersion,
      })
    }
    for (const id of addressedIds) {
      const changed = updateCodeFeedbackStatus(store, id, { status: 'ADDRESSED', resolvedAt: at }, 'OPEN')
      if (changed === 0) {
        throw new CodeTaskError('CODE_FEEDBACK_INVALID', `反馈 ${id} 已不是 OPEN，不能标记为 ADDRESSED（并发改动）`)
      }
      feedbackAddressed += 1
    }
    feedbackStale = staleCodeFeedbackRecords(store, task.taskId, nextVersion)
  })
  return {
    status: 'RECORDED',
    diffVersion: nextVersion,
    diff,
    feedbackAddressed,
    feedbackStale,
    changedPaths: diff.files.map((file) => file.path),
  }
}

/** 检测 worktree 当前磁盘相对最新 diff 是否被外部改动（不改库；UI 轮询用）。 */
export function inspectCodeTaskDrift(
  store: EngineStore,
  taskId: string,
  runner: GitRunner = defaultGitRunner,
): { drifted: boolean; mismatches: Array<{ path: string; expected: string | null; actual: string | null }> } {
  const task = loadCodeTask(store, taskId)
  if (task.isolation !== 'worktree' || task.worktreePath === null) {
    return { drifted: false, mismatches: [] }
  }
  const latest = latestCodeDiffRecord(store, taskId)
  const repoRoot = resolveRepoRoot(task.originWorkspace, runner)
  // 以**当前磁盘**重算一份快照再比对：只看已记录文件会漏掉「新加 / 新删」的外部变化。
  const snapshot = snapshotWorktreeDiff({
    worktreePath: task.worktreePath,
    baseCommit: task.baseCommit,
    repoRoot,
    runner,
  })
  if (latest === undefined) {
    return {
      drifted: snapshot.files.length > 0,
      mismatches: snapshot.files.map((file) => ({ path: file.path, expected: null, actual: file.afterSha })),
    }
  }
  if (snapshot.patch === latest.patch) return { drifted: false, mismatches: [] }
  const previous = new Map(latest.files.map((file) => [file.path, file.afterSha]))
  const mismatches: Array<{ path: string; expected: string | null; actual: string | null }> = []
  for (const file of snapshot.files) {
    if (!previous.has(file.path) || previous.get(file.path) !== file.afterSha) {
      mismatches.push({ path: file.path, expected: previous.get(file.path) ?? null, actual: file.afterSha })
    }
    previous.delete(file.path)
  }
  for (const [path, expected] of previous) mismatches.push({ path, expected, actual: null })
  return { drifted: true, mismatches }
}

// ───────────────────────── 行级反馈 ─────────────────────────

export interface AddCodeFeedbackInput extends NowProvider {
  store: EngineStore
  taskId: string
  file: string
  lineStart: number
  lineEnd: number
  comment: string
  /** 缺省 = 当前 diff 版本。 */
  diffVersion?: number
}

/**
 * 新增行级反馈（OPEN），绑定**生成时看到的** diff_version（缺省当前版本）。
 * 文件必须出现在该版本的 diff 清单里——阻止「对不存在的行评论」。
 */
export function addCodeFeedback(input: AddCodeFeedbackInput): CodeFeedbackRecord {
  const now = input.now ?? Date.now
  const task = loadCodeTask(input.store, input.taskId)
  if (isCodeTaskTerminalStatus(task.status)) {
    throw new CodeTaskError('CODE_ILLEGAL_TRANSITION', `编码任务 ${task.taskId} 已终态（${task.status}），不接受新反馈`)
  }
  const version = input.diffVersion ?? task.diffVersion
  if (!Number.isInteger(version) || version < 1 || version > task.diffVersion) {
    throw new CodeTaskError('CODE_FEEDBACK_INVALID', `反馈版本必须在 1..${String(task.diffVersion)}，收到 ${String(version)}`)
  }
  const diff = getCodeDiffRecord(input.store, task.taskId, version)
  if (diff === undefined) {
    throw new CodeTaskError('CODE_DIFF_NOT_FOUND', `任务 ${task.taskId} 的 diff v${String(version)} 不存在`)
  }
  const file = input.file.trim()
  if (!diff.files.some((item) => item.path === file)) {
    throw new CodeTaskError('CODE_FEEDBACK_INVALID', `文件 ${JSON.stringify(input.file)} 不在 diff v${String(version)} 的变更清单里`)
  }
  if (!Number.isInteger(input.lineStart) || !Number.isInteger(input.lineEnd) || input.lineStart < 1 || input.lineEnd < input.lineStart) {
    throw new CodeTaskError(
      'CODE_FEEDBACK_INVALID',
      `行范围非法：lineStart=${String(input.lineStart)} / lineEnd=${String(input.lineEnd)}（必须 1 <= start <= end）`,
    )
  }
  const comment = input.comment.trim()
  if (comment.length === 0) {
    throw new CodeTaskError('CODE_FEEDBACK_INVALID', '反馈内容不能为空')
  }
  const record: CodeFeedbackRecord = {
    id: `code-feedback-${randomUUID()}`,
    taskId: task.taskId,
    file,
    lineStart: input.lineStart,
    lineEnd: input.lineEnd,
    diffVersion: version,
    comment,
    status: 'OPEN',
    createdAt: now(),
    resolvedAt: null,
  }
  insertCodeFeedbackRecord(input.store, record)
  return record
}

export interface CodeFeedbackInjection {
  taskId: string
  diffVersion: number
  items: CodeFeedbackRecord[]
  /** 直接拼进下一轮模型上下文的文本（空 = 没有待处理反馈）。 */
  promptText: string
}

/** 取当前 diff 版本上仍 OPEN 的反馈，渲染成下一轮返工上下文（旧版本 OPEN 不注入）。 */
export function buildCodeFeedbackInjection(store: EngineStore, taskId: string): CodeFeedbackInjection {
  const task = loadCodeTask(store, taskId)
  const items = listCodeFeedbackRecords(store, { taskId, status: 'OPEN' }).filter(
    (item) => item.diffVersion === task.diffVersion,
  )
  if (items.length === 0) {
    return { taskId, diffVersion: task.diffVersion, items: [], promptText: '' }
  }
  const lines = items.map(
    (item) => `- ${item.file}:${String(item.lineStart)}-${String(item.lineEnd)}：${item.comment}`,
  )
  const promptText = [
    `以下是对当前 diff v${String(task.diffVersion)} 的逐行反馈（共 ${String(items.length)} 条）。`,
    '下一轮必须逐条处理；完成后说明每条是怎么改的。',
    ...lines,
  ].join('\n')
  return { taskId, diffVersion: task.diffVersion, items, promptText }
}

/** 返工完成后把反馈标 ADDRESSED（只接受本任务的 OPEN 记录；已 ADDRESSED 幂等）。 */
export function resolveCodeFeedback(input: {
  store: EngineStore
  taskId: string
  feedbackIds: readonly string[]
  now?: () => number
}): number {
  const now = input.now ?? Date.now
  const task = loadCodeTask(input.store, input.taskId)
  let resolved = 0
  input.store.transaction(() => {
    for (const id of input.feedbackIds) {
      const feedback = getCodeFeedbackRecord(input.store, id)
      if (feedback === undefined || feedback.taskId !== task.taskId) {
        throw new CodeTaskError('CODE_FEEDBACK_INVALID', `反馈 ${id} 不存在或不属于任务 ${task.taskId}`)
      }
      if (feedback.status === 'ADDRESSED') continue
      if (feedback.status !== 'OPEN') {
        throw new CodeTaskError('CODE_FEEDBACK_INVALID', `反馈 ${id} 是 ${feedback.status}，不能标记为 ADDRESSED`)
      }
      resolved += updateCodeFeedbackStatus(input.store, id, { status: 'ADDRESSED', resolvedAt: now() }, 'OPEN')
    }
  })
  return resolved
}

// ───────────────────────── run_command 写时钩子（逐文件回收） ─────────────────────────

export interface CodeArtifactRef {
  /** worktree 内仓库相对路径（回收时对应 origin 同路径）。 */
  path: string
  sha256: string
  bytes: number
  runId: string
  stepId: string
}

export interface CodeWriteHookInput extends NowProvider {
  store: EngineStore
  taskId: string
  runId: string
  stepId: string
  /**
   * 本轮返工要标记 ADDRESSED 的反馈 id（来自 `code.feedback.rework` 的排队）。
   * 只有**真的生成了新 diff 版本**才生效；没有变更时保持 OPEN（不冒充已处理）。
   */
  addressedFeedbackIds?: readonly string[]
  runner?: GitRunner
  /** 缺省 true：越界写入不生成 diff 版本，返回 FAILED 给调用方判定。 */
  enforceWriteScope?: boolean
  timeoutMs?: number
}

export type CodeWriteHookResult =
  | { applies: false }
  | {
      applies: true
      status: 'UNCHANGED'
      diffVersion: number
      artifacts: []
      violations: []
    }
  | {
      applies: true
      status: 'RECORDED'
      diffVersion: number
      artifacts: CodeArtifactRef[]
      violations: []
    }
  | { applies: true; status: 'INACTIVE'; diffVersion: number; artifacts: []; violations: [] }
  | { applies: true; status: 'DIRECT'; diffVersion: number; artifacts: []; violations: [] }
  | { applies: true; status: 'FAILED'; code: string; reason: string; violations: string[] }

function bytesOfWorktreePath(worktreePath: string, path: string, expectedSha: string): number {
  const absolute = join(worktreePath, path)
  const stats = lstatSync(absolute)
  const buffer = stats.isSymbolicLink() ? Buffer.from(readlinkSync(absolute), 'utf8') : readFileSync(absolute)
  const actual = createHash('sha256').update(buffer).digest('hex')
  if (actual !== expectedSha) {
    throw new CodeTaskError('CODE_WORKTREE_DIVERGED', `登记 ArtifactRef 时文件已被改动：${path}（请重跑该命令）`)
  }
  return buffer.byteLength
}

/**
 * run_command 执行后的写时登记钩子（**集成者接线**，主路径不改）：
 * 1. 任务没有编码上下文 → `{applies:false}`（调用方无感，普通任务零开销）；
 * 2. 有 → 重新生成 diff（有效变更才升版本），把**本次新增/变化的文件**变成
 *    `CodeArtifactRef`（path/sha256/bytes/runId/stepId）返回；
 * 3. 越界写入 → 不升版本，返回 FAILED + 越界清单（调用方可以把命令判为 BLOCKED）。
 *
 * 已知边界（诚实登记）：这是**执行后**检测，不是写前阻断；真正的写边界是沙箱
 * seatbelt profile（worktree 作为 workspaceRoot）。钩子保证越界事实不被静默记账。
 */
export function recordCodeTaskWrites(input: CodeWriteHookInput): CodeWriteHookResult {
  const store = input.store
  const task = getCodeTaskRecord(store, input.taskId)
  if (task === undefined) return { applies: false }
  if (isCodeTaskTerminalStatus(task.status)) {
    return { applies: true, status: 'INACTIVE', diffVersion: task.diffVersion, artifacts: [], violations: [] }
  }
  if (task.isolation !== 'worktree' || task.worktreePath === null) {
    return { applies: true, status: 'DIRECT', diffVersion: task.diffVersion, artifacts: [], violations: [] }
  }
  try {
    const previous = latestCodeDiffRecord(store, input.taskId)
    const previousByPath = new Map((previous?.files ?? []).map((file) => [file.path, file.afterSha]))
    const result = recordCodeDiff({
      store,
      taskId: input.taskId,
      ...(input.addressedFeedbackIds === undefined ? {} : { addressedFeedbackIds: input.addressedFeedbackIds }),
      enforceWriteScope: input.enforceWriteScope ?? true,
      ...(input.now === undefined ? {} : { now: input.now }),
      ...(input.runner === undefined ? {} : { runner: input.runner }),
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    })
    if (result.status === 'UNCHANGED') {
      return { applies: true, status: 'UNCHANGED', diffVersion: result.diffVersion, artifacts: [], violations: [] }
    }
    const artifacts: CodeArtifactRef[] = []
    for (const file of result.diff.files) {
      if (file.status === 'deleted' || file.afterSha === null) continue
      if (previousByPath.get(file.path) === file.afterSha) continue
      artifacts.push({
        path: file.path,
        sha256: file.afterSha,
        bytes: bytesOfWorktreePath(task.worktreePath, file.path, file.afterSha),
        runId: input.runId,
        stepId: input.stepId,
      })
    }
    return {
      applies: true,
      status: 'RECORDED',
      diffVersion: result.diffVersion,
      artifacts,
      violations: [],
    }
  } catch (error) {
    if (error instanceof CodeTaskError && error.code === 'CODE_WRITE_SCOPE_VIOLATION') {
      const violations = Array.isArray(error.details.violations) ? (error.details.violations as string[]) : []
      return { applies: true, status: 'FAILED', code: error.code, reason: error.message, violations }
    }
    throw error
  }
}

// ───────────────────────── 人工回收（patch 审阅后 apply） ─────────────────────────

export type CodeReclaimAuthorizationLookup = (
  request: AuthorizationRequest,
) => AuthorizationRecord | null | undefined | Promise<AuthorizationRecord | null | undefined>

export interface ApplyCodeReclaimInput extends NowProvider {
  store: EngineStore
  taskId: string
  /** 用户审阅时的 diff 版本；与当前不一致 → 拒绝（过期审阅）。 */
  expectedDiffVersion: number
  appliedBy: string
  /** 一次性授权查询（与沙箱同一套 findAuthorization 语义）。缺省 = 无授权，返回 NEED_AUTH。 */
  findAuthorization?: CodeReclaimAuthorizationLookup
  runner?: GitRunner
  timeoutMs?: number
}

export type ApplyCodeReclaimResult =
  | {
      status: 'APPLIED'
      reclaim: CodeReclaimRecord
      diffVersion: number
      worktreeRemoved: boolean
      worktreeWarning: string | null
    }
  | {
      status: 'CONFLICT'
      reclaim: CodeReclaimRecord
      diffVersion: number
      conflictDetails: string
      conflictedPaths: string[]
    }
  | {
      status: 'REJECTED'
      reclaim: CodeReclaimRecord
      diffVersion: number
      reason: string
    }
  | {
      status: 'NEED_AUTH'
      reclaim: CodeReclaimRecord
      reason: string
      tool: string
      action: typeof CODE_RECLAIM_ACTION
      resource: string
      paramDigest: string
    }

function recordReclaim(
  store: EngineStore,
  input: {
    taskId: string
    diffVersion: number
    appliedBy: string
    result: CodeReclaimRecord['result']
    conflictDetails: string | null
    createdAt: number
    /** 同事务收紧编码任务状态（回收审计与状态必须一起落，不留半截）。 */
    statusTransition?: { status: 'CONFLICT' | 'RECLAIMED'; expectedStatus: string }
  },
): CodeReclaimRecord {
  const record: CodeReclaimRecord = {
    id: `code-reclaim-${randomUUID()}`,
    taskId: input.taskId,
    diffVersion: input.diffVersion,
    appliedBy: input.appliedBy,
    result: input.result,
    conflictDetails: input.conflictDetails,
    createdAt: input.createdAt,
  }
  store.transaction(() => {
    insertCodeReclaimRecord(store, record)
    if (input.statusTransition !== undefined) {
      updateCodeTaskStatus(
        store,
        input.taskId,
        { status: input.statusTransition.status, updatedAt: input.createdAt },
        input.statusTransition.expectedStatus,
      )
    }
  })
  return record
}

// ───────────────────────── 人工回收授权（网页勾选 → 真授权） ─────────────────────────

export interface GrantCodeReclaimAuthorizationInput extends NowProvider {
  store: EngineStore
  taskId: string
  /** 用户审阅的 diff 版本；必须等于当前版本（过期审阅不能签发票）。 */
  expectedDiffVersion: number
  /** 一次性授权有效期；缺省沿用域层既有默认（10 分钟）。 */
  ttlMs?: number
}

export interface GrantCodeReclaimAuthorizationResult {
  authorizationId: string
  /** true = 已有同参数、未用 / 未过期的一次性授权，复用它（重复点击不重复发授权）。 */
  alreadyGranted: boolean
  expiresAt: number
  paramDigest: string
}

/**
 * `code.reclaim.grant({taskId, expectedDiffVersion})` 的实现：把网页上的「我已审阅」
 * 变成**真正的服务端一次性授权**，供 `code.reclaim.apply` 原子消费。
 *
 * 口径与 `codeReclaimAuthorization` / `applyCodeReclaim` 的匹配键完全一致：
 * tool=`code.reclaim.apply`、action=`write`、resource=origin_workspace、
 * paramDigest=sha256(taskId+expectedDiffVersion)。没有第二种授权通道，也不新表。
 *
 * 刻意不依赖 `tasks.status`：回收是任务跑完之后的用户动作，底层任务可能已经
 * COMPLETED；只要**编码任务**不是终态且版本可回收，就可以签发。消费 / 重放 /
 * TTL 语义仍由 `authorization_records` + `matchesAuthorization` 决定。
 *
 * 幂等：同参数已有未用 / 未过期记录 → 返回同一条 id（多端 / 重复点击不重复发授权）；
 * 已用 / 已过期 / 已撤销 → 签发新票（旧票不会复活）。
 */
export function grantCodeReclaimAuthorization(
  input: GrantCodeReclaimAuthorizationInput,
): GrantCodeReclaimAuthorizationResult {
  const store = input.store
  const now = input.now ?? Date.now
  const task = loadCodeTask(store, input.taskId)
  if (isCodeTaskTerminalStatus(task.status)) {
    throw new CodeTaskError(
      'CODE_RECLAIM_INVALID',
      `编码任务 ${task.taskId} 已终态（${task.status}），不能再次授权回收`,
    )
  }
  if (task.isolation !== 'worktree' || task.worktreePath === null) {
    throw new CodeTaskError(
      'CODE_NOT_WORKTREE_ISOLATION',
      `编码任务 ${task.taskId} 是 direct 隔离（没有独立 worktree），没有可回收的 patch`,
    )
  }
  if (!Number.isInteger(input.expectedDiffVersion) || input.expectedDiffVersion < 1) {
    throw new CodeTaskError(
      'CODE_RECLAIM_INVALID',
      `expectedDiffVersion 必须是正整数，收到 ${String(input.expectedDiffVersion)}`,
    )
  }
  if (input.expectedDiffVersion !== task.diffVersion) {
    throw new CodeTaskError(
      'CODE_DIFF_VERSION_STALE',
      `diff 版本已过期：用户审阅的是 v${String(input.expectedDiffVersion)}，当前是 v${String(task.diffVersion)}；请重新审阅最新 diff`,
      { expected: input.expectedDiffVersion, current: task.diffVersion },
    )
  }
  if (getCodeDiffRecord(store, task.taskId, input.expectedDiffVersion) === undefined) {
    throw new CodeTaskError(
      'CODE_DIFF_NOT_FOUND',
      `任务 ${task.taskId} 的 diff v${String(input.expectedDiffVersion)} 不存在`,
    )
  }
  const ttlMs = input.ttlMs ?? DEFAULT_AUTHORIZATION_TTL_MS
  if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
    throw new CodeTaskError('CODE_RECLAIM_INVALID', `ttlMs 必须是正整数，收到 ${String(ttlMs)}`)
  }
  const request = codeReclaimAuthorization({
    taskId: task.taskId,
    expectedDiffVersion: input.expectedDiffVersion,
    originWorkspace: task.originWorkspace,
  })
  const at = now()
  // 查询 + 写入放在同一事务：两个并发 grant 只会留下一条同参数授权。
  return store.transaction(() => {
    const reusable = listAuthorizationRecords(store, { taskId: task.taskId }).find((row) =>
      row.revokedAt === null
      && row.usedAt === null
      && row.expiresAt > at
      && row.tool === request.tool
      && row.action === request.action
      && row.resource === request.resource
      && row.paramDigest === request.paramDigest)
    if (reusable !== undefined) {
      return {
        authorizationId: reusable.id,
        alreadyGranted: true,
        expiresAt: reusable.expiresAt,
        paramDigest: request.paramDigest,
      }
    }
    const record = {
      id: `authz-${randomUUID()}`,
      taskId: task.taskId,
      runId: null,
      tool: request.tool,
      action: request.action,
      resource: request.resource,
      paramDigest: request.paramDigest,
      scope: 'SINGLE_ACTION' as const,
      grantedAt: at,
      expiresAt: at + ttlMs,
      usedAt: null,
      revokedAt: null,
      note: '网页人工回收授权（code.reclaim.grant，一次性）',
    }
    insertAuthorizationRecord(store, record)
    return {
      authorizationId: record.id,
      alreadyGranted: false,
      expiresAt: record.expiresAt,
      paramDigest: request.paramDigest,
    }
  })
}

/**
 * `code.reclaim.apply({taskId, expectedDiffVersion, appliedBy})` 的实现（**单独验收的写命令**）。
 *
 * 顺序严格按契约 §5：
 * 1. 授权（一次性；缺 / 过期 / 已用 / 撤销 → NEED_AUTH，不写 origin）；
 * 2. 终态 / isolation / expectedDiffVersion 复核（过期 → REJECTED）；
 * 3. base 未前进（origin HEAD == base_commit；有新 commit → REJECTED）；
 * 4. dirty 检查：patch 涉及文件与 origin 未提交改动**不重叠**（重叠 → CONFLICT，不写）；
 * 5. `git apply --check` → `git apply`（只写工作树，不 stage / 不 commit / 不 --reject）；
 * 6. 应用后按 afterSha 复核磁盘；不一致 → 反向 apply 回滚 + CONFLICT（绝不带着错结果收尾）；
 * 7. 成功 → 记 APPLIED + 状态 RECLAIMED + 清理 worktree（保留分支与 diff / 反馈 / 回收记录）。
 */
export async function applyCodeReclaim(input: ApplyCodeReclaimInput): Promise<ApplyCodeReclaimResult> {
  const store = input.store
  const now = input.now ?? Date.now
  const task = loadCodeTask(store, input.taskId)
  const reject = (reason: string, details: string | null = null): ApplyCodeReclaimResult => {
    const reclaim = recordReclaim(store, {
      taskId: task.taskId,
      diffVersion: input.expectedDiffVersion,
      appliedBy: input.appliedBy,
      result: 'REJECTED',
      conflictDetails: details,
      createdAt: now(),
    })
    return { status: 'REJECTED', reclaim, diffVersion: input.expectedDiffVersion, reason }
  }

  if (isCodeTaskTerminalStatus(task.status)) {
    return reject(`编码任务 ${task.taskId} 已终态（${task.status}），不能再次回收`)
  }
  if (task.isolation !== 'worktree' || task.worktreePath === null) {
    return reject(`编码任务 ${task.taskId} 是 direct 隔离（没有独立 worktree），没有可回收的 patch`)
  }
  if (!Number.isInteger(input.expectedDiffVersion) || input.expectedDiffVersion < 1) {
    return reject(`expectedDiffVersion 必须是正整数，收到 ${String(input.expectedDiffVersion)}`)
  }
  if (input.expectedDiffVersion !== task.diffVersion) {
    return reject(
      `diff 版本已过期：用户审阅的是 v${String(input.expectedDiffVersion)}，当前是 v${String(task.diffVersion)}；请重新审阅最新 diff`,
      `expected=${String(input.expectedDiffVersion)} current=${String(task.diffVersion)}`,
    )
  }
  const diff = getCodeDiffRecord(store, task.taskId, input.expectedDiffVersion)
  if (diff === undefined) {
    return reject(`任务 ${task.taskId} 的 diff v${String(input.expectedDiffVersion)} 不存在`)
  }
  const runner = input.runner ?? defaultGitRunner
  // worktree 在审阅后又变了（没生成新 diff）：不能拿旧 patch 回收并删掉新改动。
  // 契约 §5 没列这条，但它是「不丢用户内容」的必要前置（比契约更严，只多拦不少放）。
  let drift: ReturnType<typeof inspectCodeTaskDrift>
  try {
    drift = inspectCodeTaskDrift(store, task.taskId, runner)
  } catch (error) {
    if (error instanceof CodeTaskError && error.code === 'CODE_WORKTREE_MISSING') {
      return reject(`worktree 已不存在（${String(task.worktreePath)}）：无法核对审阅后的状态，拒绝回收`)
    }
    throw error
  }
  if (drift.drifted) {
    return reject(
      `worktree 在 diff v${String(input.expectedDiffVersion)} 之后又变了（${drift.mismatches.map((item) => item.path).join(', ')}）：`
      + '请先生成最新 diff 再回收（不会用旧 patch 覆盖并删除新改动）',
      `drifted=${drift.mismatches.map((item) => item.path).join(',')}`,
    )
  }

  const resource = task.originWorkspace
  const paramDigest = reclaimParamDigest(task.taskId, input.expectedDiffVersion)
  const lookup: AuthorizationRequest = {
    tool: CODE_RECLAIM_TOOL,
    action: CODE_RECLAIM_ACTION,
    resource,
    paramDigest,
    now: now(),
  }
  const authorization = input.findAuthorization === undefined ? null : await input.findAuthorization(lookup)
  if (authorization === undefined || authorization === null || !matchesAuthorization(authorization, lookup)) {
    const reclaim = recordReclaim(store, {
      taskId: task.taskId,
      diffVersion: input.expectedDiffVersion,
      appliedBy: input.appliedBy,
      result: 'REJECTED',
      conflictDetails: 'authorization_required',
      createdAt: now(),
    })
    return {
      status: 'NEED_AUTH',
      reclaim,
      reason: `回收 ${task.taskId} 的真实项目写需要一次性授权：tool=${CODE_RECLAIM_TOOL} action=${CODE_RECLAIM_ACTION} `
        + `resource=${resource} param_digest=${paramDigest}`,
      tool: CODE_RECLAIM_TOOL,
      action: CODE_RECLAIM_ACTION,
      resource,
      paramDigest,
    }
  }

  const timeoutMs = input.timeoutMs
  const repoRoot = resolveRepoRoot(task.originWorkspace, runner)
  const currentHead = headCommit(repoRoot, runner)
  if (currentHead !== task.baseCommit) {
    return reject(
      `origin 出现了新 commit（base ${task.baseCommit} → ${currentHead}）：base 已变化，拒绝回收；请重新生成 diff`,
      `base=${task.baseCommit} head=${currentHead}`,
    )
  }

  const patchPaths = diff.files.map((file) => file.path)
  const dirtyPaths = listDirtyPaths(repoRoot, runner)
  const conflictedPaths = patchPaths.filter((path) => dirtyPaths.includes(path))
  if (conflictedPaths.length > 0) {
    const details = `工作区有未提交改动与 patch 重叠：${conflictedPaths.join(', ')}（不会覆盖用户改动）`
    const reclaim = recordReclaim(store, {
      taskId: task.taskId,
      diffVersion: input.expectedDiffVersion,
      appliedBy: input.appliedBy,
      result: 'CONFLICT',
      conflictDetails: details,
      createdAt: now(),
      statusTransition: { status: 'CONFLICT', expectedStatus: task.status },
    })
    return {
      status: 'CONFLICT',
      reclaim,
      diffVersion: input.expectedDiffVersion,
      conflictDetails: details,
      conflictedPaths,
    }
  }

  // 一次性授权先消费：两个并发回收不可能都拿到同一张票。
  const consumed = markAuthorizationUsed(store, authorization.id, now())
  if (consumed === 0) {
    return reject('授权已被使用（一次性授权不可重放）；请重新授权后重试', `authorization=${authorization.id}`)
  }

  const applied = applyPatchToWorkspace({
    repoRoot,
    patch: diff.patch,
    runner,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  })
  if (!applied.ok) {
    const reclaim = recordReclaim(store, {
      taskId: task.taskId,
      diffVersion: input.expectedDiffVersion,
      appliedBy: input.appliedBy,
      result: 'CONFLICT',
      conflictDetails: applied.details,
      createdAt: now(),
      statusTransition: { status: 'CONFLICT', expectedStatus: task.status },
    })
    return {
      status: 'CONFLICT',
      reclaim,
      diffVersion: input.expectedDiffVersion,
      conflictDetails: applied.details,
      conflictedPaths: patchPaths,
    }
  }

  const mismatches: string[] = []
  for (const file of diff.files) {
    const actual = hashWorktreePath(repoRoot, file.path)
    const expected = file.status === 'deleted' ? null : file.afterSha
    if (actual !== expected) mismatches.push(`${file.path}（期望 ${String(expected)}，实际 ${String(actual)}）`)
  }
  if (mismatches.length > 0) {
    const reverted = reversePatchFromWorkspace({
      repoRoot,
      patch: diff.patch,
      runner,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })
    const details = `apply 后磁盘哈希与 diff 不一致：${mismatches.join('；')}`
      + (reverted.ok ? '（已反向回滚）' : `（回滚也失败：${reverted.details}；请人工检查）`)
    const reclaim = recordReclaim(store, {
      taskId: task.taskId,
      diffVersion: input.expectedDiffVersion,
      appliedBy: input.appliedBy,
      result: 'CONFLICT',
      conflictDetails: details,
      createdAt: now(),
      statusTransition: { status: 'CONFLICT', expectedStatus: task.status },
    })
    return {
      status: 'CONFLICT',
      reclaim,
      diffVersion: input.expectedDiffVersion,
      conflictDetails: details,
      conflictedPaths: patchPaths,
    }
  }

  const at = now()
  const reclaim = recordReclaim(store, {
    taskId: task.taskId,
    diffVersion: input.expectedDiffVersion,
    appliedBy: input.appliedBy,
    result: 'APPLIED',
    conflictDetails: null,
    createdAt: at,
    statusTransition: { status: 'RECLAIMED', expectedStatus: task.status },
  })
  const worktreeWarning = cleanupWorktreeBestEffort({ ...task, status: 'RECLAIMED' }, runner)
  return {
    status: 'APPLIED',
    reclaim,
    diffVersion: input.expectedDiffVersion,
    worktreeRemoved: worktreeWarning === null,
    worktreeWarning,
  }
}

// ───────────────────────── 只读投影（UI / 集成者） ─────────────────────────

export interface CodeTaskSnapshot {
  codeTask: CodeTaskRecord
  latestDiff: CodeDiffRecord | null
  feedback: CodeFeedbackRecord[]
  reclaims: CodeReclaimRecord[]
}

export function readCodeTaskSnapshot(store: EngineStore, taskId: string): CodeTaskSnapshot | undefined {
  const codeTask = getCodeTaskRecord(store, taskId)
  if (codeTask === undefined) return undefined
  return {
    codeTask,
    latestDiff: latestCodeDiffRecord(store, taskId) ?? null,
    feedback: listCodeFeedbackRecords(store, { taskId }),
    reclaims: listCodeReclaimRecords(store, { taskId }),
  }
}
