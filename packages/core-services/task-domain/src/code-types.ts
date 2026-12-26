import { createHash } from 'node:crypto'
import { isAbsolute, normalize, sep } from 'node:path'


// ───────────────────────── 枚举与状态机 ─────────────────────────

/** 隔离方式：git worktree（默认，D-A 定案）或直接写 origin（兼容口，不推荐）。 */
export const CODE_ISOLATIONS = ['worktree', 'direct'] as const
export type CodeIsolation = (typeof CODE_ISOLATIONS)[number]

/** 编码任务生命周期状态（契约 §2）。 */
export const CODE_TASK_STATUSES = ['ACTIVE', 'REVIEW', 'RECLAIMED', 'CONFLICT', 'ABANDONED'] as const
export type CodeTaskStatus = (typeof CODE_TASK_STATUSES)[number]

export const CODE_TASK_TERMINAL_STATUSES = ['RECLAIMED', 'ABANDONED'] as const
export type CodeTaskTerminalStatus = (typeof CODE_TASK_TERMINAL_STATUSES)[number]

/**
 * 状态机白名单（**本包假设，供用户否决**）：
 * - 建单 → ACTIVE；
 * - 生成 diff / 跑完验证 → REVIEW（展示态，可回到 ACTIVE 继续改）；
 * - 回收失败（patch 冲突 / dirty 冲突）→ CONFLICT，人工处理后可以回到 REVIEW 重新生成；
 * - 成功回收 → RECLAIMED（终态）；放弃 → ABANDONED（终态）。
 *
 * 与 Run/Step 的状态机同一条纪律：**终态不可再变**；非法目标一律抛错，不静默吞。
 */
export const CODE_TASK_TRANSITIONS: Record<CodeTaskStatus, readonly CodeTaskStatus[]> = {
  ACTIVE: ['REVIEW', 'RECLAIMED', 'CONFLICT', 'ABANDONED'],
  REVIEW: ['ACTIVE', 'RECLAIMED', 'CONFLICT', 'ABANDONED'],
  CONFLICT: ['REVIEW', 'RECLAIMED', 'ABANDONED'],
  RECLAIMED: [],
  ABANDONED: [],
}

/** 行级反馈状态（契约 §2）。 */
export const CODE_FEEDBACK_STATUSES = ['OPEN', 'ADDRESSED', 'STALE'] as const
export type CodeFeedbackStatus = (typeof CODE_FEEDBACK_STATUSES)[number]

/** 回收审计结局（契约 §2）。 */
export const CODE_RECLAIM_RESULTS = ['APPLIED', 'CONFLICT', 'REJECTED'] as const
export type CodeReclaimResult = (typeof CODE_RECLAIM_RESULTS)[number]

/** 回收命令的授权语义：工具名 + 动作 + 资源（origin workspace）+ 参数摘要。 */
export const CODE_RECLAIM_TOOL = 'code.reclaim.apply'
export const CODE_RECLAIM_ACTION = 'write' as const

export function isCodeIsolation(value: unknown): value is CodeIsolation {
  return typeof value === 'string' && (CODE_ISOLATIONS as readonly string[]).includes(value)
}

export function isCodeTaskStatus(value: unknown): value is CodeTaskStatus {
  return typeof value === 'string' && (CODE_TASK_STATUSES as readonly string[]).includes(value)
}

export function isCodeFeedbackStatus(value: unknown): value is CodeFeedbackStatus {
  return typeof value === 'string' && (CODE_FEEDBACK_STATUSES as readonly string[]).includes(value)
}

export function isCodeTaskTerminalStatus(value: string): value is CodeTaskTerminalStatus {
  return (CODE_TASK_TERMINAL_STATUSES as readonly string[]).includes(value)
}

/** 目标状态是否合法（纯判定；不读库）。 */
export function canTransitionCodeTask(from: CodeTaskStatus, to: CodeTaskStatus): boolean {
  return CODE_TASK_TRANSITIONS[from].includes(to)
}

// ───────────────────────── 错误 ─────────────────────────

export type CodeTaskErrorCode =
  | 'CODE_NOT_A_GIT_REPOSITORY'
  | 'CODE_BASE_COMMIT_INVALID'
  | 'CODE_BRANCH_EXISTS'
  | 'CODE_PATH_EXISTS'
  | 'CODE_WORKTREE_MISSING'
  | 'CODE_WORKTREE_DIVERGED'
  | 'CODE_TASK_EXISTS'
  | 'CODE_TASK_NOT_FOUND'
  | 'CODE_TASK_NOT_ENCODING'
  | 'CODE_ORIGIN_MISMATCH'
  | 'CODE_ILLEGAL_TRANSITION'
  | 'CODE_NOT_WORKTREE_ISOLATION'
  | 'CODE_DIFF_VERSION_STALE'
  | 'CODE_DIFF_NOT_FOUND'
  | 'CODE_WRITE_SCOPE_INVALID'
  | 'CODE_WRITE_SCOPE_VIOLATION'
  | 'CODE_FEEDBACK_INVALID'
  | 'CODE_RECLAIM_INVALID'
  | 'CODE_GIT_FAILED'

export class CodeTaskError extends Error {
  readonly code: CodeTaskErrorCode
  readonly details: Record<string, unknown>

  constructor(code: CodeTaskErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'CodeTaskError'
    this.code = code
    this.details = details
  }
}

export function isCodeTaskError(error: unknown): error is CodeTaskError {
  return error instanceof CodeTaskError
}

// ───────────────────────── 命名与路径 ─────────────────────────

/** 任务 id 的文件名安全段（只影响 worktree 目录名，不改变 taskId 本身）。 */
export function safeTaskSegment(taskId: string): string {
  const safe = taskId
    .replace(/[^A-Za-z0-9._-]/gu, '_')
    .replace(/\.{2,}/gu, '_')
    .replace(/^\.+/u, '_')
  return safe.length === 0 ? 'task' : safe.slice(0, 120)
}

/**
 * 编码分支名：`code/<taskId 短码>`。
 *
 * 用 taskId 的 sha256 前 12 位而不是任务 id 原文：分支名要稳定、短、且不受 taskId
 * 里的 `/`、空格、大小写影响；12 位十六进制在个人规模下碰撞概率可忽略，真撞了
 * `git worktree add -b` 会失败（fail loud，不静默换名）。
 */
export function codeBranchFor(taskId: string): string {
  return `code/${createHash('sha256').update(taskId, 'utf8').digest('hex').slice(0, 12)}`
}

/** 默认 worktree 路径：`<repo>/.agents/worktrees/<safeTaskId>`（契约 §3 步 2）。 */
export function codeWorktreePathFor(repoRoot: string, taskId: string): string {
  return `${repoRoot.replace(/\/+$/u, '')}/.agents/worktrees/${safeTaskSegment(taskId)}`
}

/**
 * 仓库相对路径规范化（**只做形状校验，不碰磁盘**）：
 * - 统一 `/` 分隔（Windows 盘符 / 反斜杠一律拒绝，本工程只跑 macOS/Linux）；
 * - 拒绝绝对路径、`..` 段、空段、NUL；
 * - 去掉前导 `./`。
 *
 * 返回 null = 非法路径（调用方决定是拒绝还是忽略）。
 */
export function normalizeRepoPath(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  if (raw.includes('\0')) return null
  if (isAbsolute(raw) || /^[A-Za-z]:/u.test(raw)) return null
  const slashed = raw.split('\\').join('/').split(sep).join('/')
  if (slashed.startsWith('/')) return null
  const parts: string[] = []
  for (const part of slashed.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') return null
    parts.push(part)
  }
  return parts.length === 0 ? null : parts.join('/')
}

/**
 * 写范围前缀规范化（契约 §2 `write_scope`）。
 *
 * 空数组 = **不限制**（隔离 worktree 里默认安全：origin 不受影响）；显式给前缀才收紧。
 * 前缀允许是目录（`src`）或文件（`src/a.ts`），匹配按 `/` 边界，不做裸 `startsWith`
 * （否则 `src` 会误匹配 `src2`）。
 */
export function normalizeWriteScope(raw: readonly unknown[]): string[] {
  const scope: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new CodeTaskError('CODE_WRITE_SCOPE_INVALID', `write_scope 里必须是字符串路径前缀，收到 ${JSON.stringify(item)}`)
    }
    const normalized = normalizeRepoPath(item)
    if (normalized === null) {
      throw new CodeTaskError('CODE_WRITE_SCOPE_INVALID', `write_scope 前缀非法（绝对路径 / .. / 空串）：${JSON.stringify(item)}`)
    }
    if (!scope.includes(normalized)) scope.push(normalized)
  }
  return scope
}

/** 路径是否落在写范围内（空范围 = 全部允许）。 */
export function isPathInWriteScope(scope: readonly string[], path: string): boolean {
  if (scope.length === 0) return true
  const normalized = normalizeRepoPath(path)
  if (normalized === null) return false
  return scope.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
}

/** 返回越界路径清单（空数组 = 全部合规）。 */
export function writeScopeViolations(scope: readonly string[], paths: readonly string[]): string[] {
  return paths.filter((path) => !isPathInWriteScope(scope, path))
}

/** 回收参数的稳定摘要（一次性授权绑定「这一次回收」，换版本即失效）。 */
export function reclaimParamDigest(taskId: string, expectedDiffVersion: number): string {
  return createHash('sha256')
    .update(JSON.stringify({ taskId, expectedDiffVersion }), 'utf8')
    .digest('hex')
}

/**
 * 回收授权请求的**唯一构造口径**：UI / 命令层申请授权时必须用这份字段，
 * 与 {@link applyCodeReclaim} 的匹配键完全一致（否则用户点了授权也会 NEED_AUTH）。
 */
export function codeReclaimAuthorization(input: {
  taskId: string
  expectedDiffVersion: number
  originWorkspace: string
}): { tool: string; action: typeof CODE_RECLAIM_ACTION; resource: string; paramDigest: string } {
  return {
    tool: CODE_RECLAIM_TOOL,
    action: CODE_RECLAIM_ACTION,
    resource: input.originWorkspace,
    paramDigest: reclaimParamDigest(input.taskId, input.expectedDiffVersion),
  }
}
