
/** 前端语义命令（catalog 词表 / 桥命令名；wire 端点是 `bus/<method>`，见服务实现）。 */
export const CODE_BRIDGE_COMMANDS = [
  'code.task.create',
  'code.workbench.get',
  'code.tasks.list',
  'code.feedback.add',
  'code.feedback.rework',
  'code.reclaim.grant',
  'code.reclaim.apply',
] as const

export type CodeBridgeCommand = (typeof CODE_BRIDGE_COMMANDS)[number]

export type CodeTaskStatusView = 'ACTIVE' | 'REVIEW' | 'RECLAIMED' | 'CONFLICT' | 'ABANDONED'
export type CodeIsolationView = 'worktree' | 'direct'
export type CodeChangeStatusView = 'created' | 'modified' | 'deleted'
export type CodeFeedbackStatusView = 'OPEN' | 'ADDRESSED' | 'STALE'
export type CodeReclaimResultView = 'APPLIED' | 'CONFLICT' | 'REJECTED'
export type CodeConsistencyView = 'available' | 'missing' | 'hash_mismatch' | 'external_modified' | 'expired'

/** `code_tasks` 的线视图（`branch` / `worktreePath` 在 direct 隔离下为 `''`，不是 null）。 */
export interface CodeTaskView {
  taskId: string
  baseCommit: string
  branch: string
  worktreePath: string
  isolation: CodeIsolationView
  writeScope: string[]
  diffVersion: number
  status: CodeTaskStatusView
  originWorkspace: string
  createdAt: number
  updatedAt: number
  /** 任务标题（`tasks.title`；列表展示用，读不到就不给）。 */
  title?: string
}

export interface CodeFileChangeView {
  path: string
  beforeSha: string | null
  afterSha: string | null
  status: CodeChangeStatusView
  /** 读时对 worktree 当前磁盘的复核（批量上限内才提供；缺省 = 未校验，不当作可用）。 */
  consistency?: CodeConsistencyView
  detail?: string
}

export interface CodeDiffView {
  taskId: string
  diffVersion: number
  /** diff 以哪个 base 生成（= code_tasks.base_commit）。 */
  baseCommit: string
  patch: string
  files: CodeFileChangeView[]
  createdAt: number
}

export interface CodeFeedbackView {
  id: string
  taskId: string
  file: string
  lineStart: number
  lineEnd: number
  diffVersion: number
  comment: string
  status: CodeFeedbackStatusView
  createdAt: number
  resolvedAt: number | null
}

export interface CodeReclaimView {
  id: string
  taskId: string
  diffVersion: number
  appliedBy: string
  result: CodeReclaimResultView
  conflictDetails: string | null
  createdAt: number
}

export interface CodeWorkbenchResponse {
  taskId: string
  taskVersion: number
  eventCursor: string
  task: CodeTaskView
  diff: CodeDiffView | null
  feedback: CodeFeedbackView[]
  reclaims: CodeReclaimView[]
}

export interface CodeTasksListResponse {
  tasks: CodeTaskView[]
  generatedAt: number
}

/**
 * `code.task.create` 的输入（契约 §2 冻结）：从网页「选择真实项目 → 创建编码上下文」。
 *
 * `baseCommit` 缺省 = 目标仓库 HEAD；`writeScope` 缺省 = 不限制；`objective` 同时作为
 * 新建任务的标题与契约 goal（会话已有存活任务时复用该任务，目标只对**新建**任务生效）。
 */
export interface CodeTaskCreateInput {
  workspaceId: string
  objective: string
  baseCommit?: string
  writeScope?: readonly string[]
}

/** `code.task.create` 的回执：任务 id + 编码上下文视图（ACTIVE / diffVersion=0）。 */
export interface CodeTaskCreateResponse {
  taskId: string
  codeTask: CodeTaskView
}

export interface CodeFeedbackAddResponse {
  feedback: CodeFeedbackView
}

export interface CodeFeedbackReworkResponse {
  /** 已排入下一轮返工上下文的反馈条数（0 = 没有当前版本的 OPEN 反馈）。 */
  injected: number
  feedback: CodeFeedbackView[]
  task: CodeTaskView
  diff: CodeDiffView | null
}

export interface CodeReclaimApplyResponse {
  reclaim: CodeReclaimView
  task: CodeTaskView
  diff: CodeDiffView | null
}

/**
 * 网页「我已审阅并授权本次回收」→ 服务端一次性授权的回执。
 *
 * `alreadyGranted=true` = 复用了同参数、未用 / 未过期的一次性授权（重复点击不重复发票）；
 * 授权本身仍由 `authorization_records` 承载，消费 / 重放语义与既有一次性授权完全一致。
 */
export interface CodeReclaimGrantResponse {
  authorizationId: string
  alreadyGranted: boolean
  expiresAt: number
  paramDigest: string
}
