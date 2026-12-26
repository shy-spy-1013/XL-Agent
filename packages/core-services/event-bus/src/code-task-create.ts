import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { getWorkspaceRecord, type CodeTaskRecord, type EngineStore, type TaskRecord } from '@personal/persistence'
import {
  CodeTaskError,
  TaskDomain,
  branchExists,
  canonicalizePath,
  codeBranchFor,
  codeWorktreePathFor,
  createCodeTask,
  defaultGitRunner,
  headCommit,
  listWorktreePaths,
  normalizeWriteScope,
  resolveCommit,
  resolveRepoRoot,
  type GitRunner,
} from '@personal/task-domain'
import { codeErrorToWire, errorText, wireTask } from './code-workbench.ts'
import type { CodeTaskView } from './code-contract.ts'


export interface CodeTaskCreateInput {
  store: EngineStore
  /** 已登记工作区 id（`bus/workspaceCreate` 显式 workdir 登记过的项目）。 */
  workspaceId: string
  /** 用户目标（同时作为任务标题与契约 goal）。 */
  objective: string
  /** 目标 base commit / rev；缺省 HEAD。 */
  baseCommit?: string
  /** 允许写入的仓库相对前缀；缺省空数组 = 不限制。 */
  writeScope?: readonly string[]
  /**
   * 可选：预分配任务 id。缺省 `task-code-<uuid>`。
   *
   * 为什么需要这个缝：真实场景 / 已有会话要把编码上下文挂到**会话任务槽**
   * （`task-<sessionId>`）上，运行时才能按同一个 task 执行；生产网页入口不传时
   * 就是一条独立任务。
   */
  taskId?: string
  /** 测试 / 特殊环境的 git 运行器。 */
  runner?: GitRunner
}

export interface CodeTaskCreateResponse {
  taskId: string
  codeTask: CodeTaskView
}

export type CodeTaskCreateResult =
  | { ok: true; value: CodeTaskCreateResponse }
  | { ok: false; code: string; message: string; taskId?: string }

/** 供集成者 / 测试使用的稳定端点名（错误消息里也用它）。 */
export const CODE_TASK_CREATE_COMMAND = 'code.task.create'

function reject(code: string, message: string, taskId?: string): CodeTaskCreateResult {
  return { ok: false, code, message: `${CODE_TASK_CREATE_COMMAND}: ${message}`, ...(taskId === undefined ? {} : { taskId }) }
}

/**
 * 建单预检（**不建任何东西**）：仓库 / base / 分支 / 路径冲突。
 *
 * 与 `createGitWorktree` 的判定同源（同样先查分支再查路径、同样用 `canonicalizePath`），
 * 差别只是提前到「任务行还没写」的时刻——冲突时库里不会留下一条孤立任务。
 */
function preflight(input: {
  originWorkspace: string
  taskId: string
  baseCommit: string | undefined
  runner: GitRunner
}): { repoRoot: string; baseCommit: string; branch: string; worktreePath: string } {
  const repoRoot = resolveRepoRoot(input.originWorkspace, input.runner)
  const baseCommit =
    input.baseCommit === undefined
      ? headCommit(repoRoot, input.runner)
      : resolveCommit(repoRoot, input.baseCommit, input.runner)
  const branch = codeBranchFor(input.taskId)
  const worktreePath = canonicalizePath(codeWorktreePathFor(repoRoot, input.taskId))
  if (branchExists(repoRoot, branch, input.runner)) {
    throw new CodeTaskError(
      'CODE_BRANCH_EXISTS',
      `分支已存在：${branch}（编码任务各自独立分支，冲突即失败，不静默换名）`,
    )
  }
  if (existsSync(worktreePath)) {
    throw new CodeTaskError('CODE_PATH_EXISTS', `worktree 路径已存在：${worktreePath}`)
  }
  if (listWorktreePaths(repoRoot, input.runner).includes(worktreePath)) {
    throw new CodeTaskError('CODE_PATH_EXISTS', `worktree 路径已注册：${worktreePath}`)
  }
  return { repoRoot, baseCommit, branch, worktreePath }
}

/** 任务标题：objective 的展示截断（完整目标仍进 `objective` / 契约 goal）。 */
function titleOf(objective: string): string {
  return objective.length <= 80 ? objective : `${objective.slice(0, 77)}...`
}

/**
 * `code.task.create({workspaceId, baseCommit?, objective, writeScope?, taskId?})`：
 * 已登记项目 → 建任务（PENDING）→ 建隔离 worktree（ACTIVE, diff_version=0）。
 *
 * 失败语义（逐条可判）：
 * - 参数 / 工作区不存在 → `bus/invalid-args` / `bus/workspace-not-found`，**不写任何行**；
 * - 不是 git 仓库 / base 非法 / 分支或路径冲突 → `code/<领域码>`，**任务行也不建**（预检在建单之前）；
 * - 预检通过但 `createCodeTask` 仍失败（并发抢同名分支等）：任务行收口为 CANCELLED
 *   （best-effort），不留一条会被会话误接管的 PENDING 任务，再返回领域错误。
 *
 * 源工作区 dirty 保留：worktree 从 commit 建新树，staged / unstaged / untracked 都不复制
 * （由 `createGitWorktree` 保证，本文件不额外动 origin）。
 */
export function createCodeTaskAtWire(input: CodeTaskCreateInput): CodeTaskCreateResult {
  const { store } = input
  const workspaceId = typeof input.workspaceId === 'string' ? input.workspaceId.trim() : ''
  if (workspaceId.length === 0) {
    return reject('bus/invalid-args', 'workspaceId 必须是非空字符串（已登记工作区 id）')
  }
  const objective = typeof input.objective === 'string' ? input.objective.trim() : ''
  if (objective.length === 0) {
    return reject('bus/invalid-args', 'objective 不能为空（用户目标就是任务目标）')
  }
  if (input.baseCommit !== undefined && (typeof input.baseCommit !== 'string' || input.baseCommit.trim().length === 0)) {
    return reject('bus/invalid-args', 'baseCommit 必须是非空字符串（可省略，缺省 HEAD）')
  }
  if (input.writeScope !== undefined && !Array.isArray(input.writeScope)) {
    return reject('bus/invalid-args', 'writeScope 必须是字符串数组（可省略）')
  }
  let writeScope: string[]
  try {
    writeScope = normalizeWriteScope(input.writeScope ?? [])
  } catch (error) {
    return reject(codeErrorToWire(error), errorText(error))
  }

  const workspace = getWorkspaceRecord(store, workspaceId)
  if (workspace === undefined) {
    return reject(
      'bus/workspace-not-found',
      `工作区 ${workspaceId} 不存在：先把真实项目登记为工作区（bus/workspaceCreate，workdir=项目根目录）`,
    )
  }
  if (workspace.workdir.trim().length === 0 || !isAbsolute(workspace.workdir)) {
    return reject(
      'code/workspace-unavailable',
      `工作区 ${workspaceId} 的 workdir 不是绝对路径（${JSON.stringify(workspace.workdir)}）：拒绝建编码上下文，先修工作区配置`,
    )
  }
  // 只有 ACTIVE 工作区能建单：归档工作区的目录可能已被移动 / 复用，默默建树只会把
  // 编码任务挂到一个不再代表「当前项目」的目录上。归档入口目前没有网页 UI，这里的
  // 拒绝是服务端事实，不靠前端下拉过滤兜底。
  if (workspace.state !== 'ACTIVE') {
    return reject(
      'code/workspace-inactive',
      `工作区 ${workspaceId} 当前状态是 ${workspace.state}：只有 ACTIVE 工作区可以创建编码任务`,
    )
  }
  // 任务 / 编码上下文共用同一个 origin 字符串（createCodeTask 会再按 canonical 校验一次）。
  const originWorkspace = resolve(workspace.workdir)

  const taskId = (typeof input.taskId === 'string' && input.taskId.trim().length > 0
    ? input.taskId.trim()
    : `task-code-${randomUUID()}`)
  const runner = input.runner ?? defaultGitRunner
  const baseInput = input.baseCommit === undefined ? undefined : input.baseCommit.trim()

  let preflightResult: ReturnType<typeof preflight>
  try {
    preflightResult = preflight({ originWorkspace, taskId, baseCommit: baseInput, runner })
  } catch (error) {
    return reject(codeErrorToWire(error), errorText(error))
  }

  const domain = new TaskDomain(store)
  const title = titleOf(objective)
  // 预分配任务 id 已存在 = 挂到该任务（真实场景 / 会话任务槽）；不存在 = 新建一条任务。
  // 只有「本入口新建的任务」才允许在建树失败时收口 CANCELLED——已有任务绝不被顺手取消。
  const existing = domain.getTask(taskId)
  let createdTask = false
  if (existing !== undefined) {
    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      return reject(
        'code/command-rejected',
        `任务 ${taskId} 已终态（${existing.status}）：不能在已结束的任务上新建编码上下文`,
        taskId,
      )
    }
    if (existing.originWorkspace === null || existing.originWorkspace.trim().length === 0) {
      return reject(
        'code/command-rejected',
        `任务 ${taskId} 没有 origin_workspace：无法把编码隔离挂到它上面（执行面无法判定 worktree 归属），请先让任务落在已登记工作区`,
        taskId,
      )
    }
  } else {
    const created = domain.createTask({
      taskId,
      title,
      objective,
      contract: {
        goal: objective,
        constraints: [],
        deliverables: [],
        acceptance: [],
      },
      steps: [{ step_id: `${taskId}#step-1`, title }],
      originWorkspace,
      interactionMode: 'EXECUTE',
    })
    if (!created.ok) {
      return reject('code/command-rejected', `建任务被拒绝：${created.error.code} — ${created.error.message}`)
    }
    createdTask = true
  }

  let codeTask: CodeTaskRecord
  try {
    codeTask = createCodeTask({
      store,
      taskId,
      originWorkspace,
      baseCommit: preflightResult.baseCommit,
      writeScope,
      runner,
    }).codeTask
  } catch (error) {
    // 预检与真正建树之间的竞态（或环境在两步之间坏掉）：把**本入口新建**的任务收口成
    // CANCELLED，不让它停在 PENDING 被会话任务槽当成「可以继续的任务」；已有任务不动。
    const latest: TaskRecord | undefined = createdTask ? domain.getTask(taskId) : undefined
    if (latest !== undefined) {
      try {
        domain.transitionTask(taskId, latest.taskVersion, 'CANCELLED', {
          note: `${CODE_TASK_CREATE_COMMAND} 建 worktree 失败：任务取消（不保留半截编码上下文）`,
        })
      } catch {
        // best-effort：原始建树错误更重要，收口失败不覆盖它。
      }
    }
    return reject(codeErrorToWire(error), errorText(error), taskId)
  }

  const task = domain.getTask(taskId)
  return {
    ok: true,
    value: {
      taskId,
      codeTask: wireTask(codeTask, task?.title ?? title),
    },
  }
}
