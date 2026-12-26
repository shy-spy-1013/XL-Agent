
import type {
  ActiveRunRouteView,
  QuestionView,
  TaskDetailAudit,
  TaskDetailCheckpoint,
  TaskDetailDegradation,
  TaskDetailRun,
  TaskDetailVerifier,
  UsageView,
} from './board-contract.ts'

/** 金额 / token 的置信标记（契约 §2 的 exact|estimated|unavailable）。 */
export type TaskPageMark = 'exact' | 'estimated' | 'unavailable'

/** 活动条目的分类（前端筛选用的闭集；未知领域事件归 `other`，**不丢弃**）。 */
export const ACTIVITY_KINDS = [
  'task',
  'plan',
  'step',
  'run',
  'turn',
  'tool',
  'question',
  'authorization',
  'verification',
  'checkpoint',
  'degradation',
  'circuit',
  'usage',
  'policy',
  'command',
  'other',
] as const

export type ActivityKind = (typeof ACTIVITY_KINDS)[number]

/**
 * 活动时间线的一条（契约 §3.1）。
 *
 * `seq` 是**来源自身的序号**（领域事件 = `task_domain_events.id`，会话事件 = session seq）；
 * 两个坐标不同源，所以 `ref` 带来源前缀（`domain:` / `session:`）——前端去重、定位、
 * 单测断言都靠它，不靠「seq 在两条来源之间可比」这种不成立的假设。
 * 跨 Session 聚合时（`sessionId` 存在）ref 形如 `session:<sessionId>:<seq>`，避免
 * 两个会话的同一 seq 在时间线上撞 key。
 */
export interface ActivityItem {
  seq: number
  time: number
  kind: ActivityKind
  summary: string
  runId?: string
  stepId?: string
  ref: string
  sessionId?: string
  recordRef?: string
}

/** 任务结论（最新完成提议；没有就如实 null，不用「看起来成功」的默认值）。 */
export interface TaskPageConclusion {
  proposalId: string
  contractVersion: number
  complete: boolean
  unmet: string[]
  residualRisks: string[]
  note: string | null
  createdAt: number
}

/** 概览段（契约 §3.1 overview；附加字段供抽屉复用既有 TaskDetail.task 行）。 */
export interface TaskPageOverview {
  objective: string | null
  title: string
  status: string
  mode: string
  /** 任务来源工作区（相对 / 绝对路径，领域层原样存）。 */
  workspace: string | null
  /** 主要使用的模型（该任务用量最多的 provider/model）；没有账目时 null。 */
  model: string | null
  conclusion: TaskPageConclusion | null
  /** 任务所属会话（决策记录 / 账本的归属列）；推不出时为 null（不冒充默认会话）。 */
  originSessionId: string | null
  createdAt: number
  updatedAt: number
  contractVersion: number
  approvedPlanVersion: number | null
  approvedContractVersion: number | null
  approvedAt: number | null
  /** ONCE / POLL / CRON（CRON 复用 SCHEDULED_POLL；RUNNING 期间也保留规则身份）。 */
  scheduleKind: 'ONCE' | 'POLL' | 'CRON' | null
  scheduledAt: number | null
  cancellingSince: number | null
}

/** 计划步骤（`TaskDetailStep` 的超集：依赖 / 交付路径 / 可选 / 隐式）。 */
export interface TaskPageStep {
  stepId: string
  title: string
  status: string
  ordinal: number
  verifier: unknown | null
  dependsOn: string[]
  artifactPath: string | null
  optional: boolean
  implicit: boolean
  summary: string | null
  activeRunId: string | null
  updatedAt: number
}

/** 批准 / 修订事件（「计划为什么变了」的唯一时间线）。 */
export type ApprovalKind =
  | 'PLAN_APPROVED'
  | 'PLAN_REVISED'
  | 'PLAN_REPLAN_REQUESTED'
  | 'CONTRACT_REVISED'
  | 'POLICY_APPLIED'
  | 'AUTHORIZATION_GRANTED'
  | 'AUTHORIZATION_REVOKED'

export interface ApprovalEvent {
  kind: ApprovalKind
  at: number
  planVersion: number | null
  contractVersion: number | null
  by: string | null
  reason: string | null
  summary: string
  ref: string
}

export interface TaskPagePlan {
  steps: TaskPageStep[]
  approvals: ApprovalEvent[]
  planVersion: number
  /** 计划版本绑定过的检查点（同水位快照；不属于八段，抽屉复用）。 */
  checkpoints: TaskDetailCheckpoint[]
}

/** 审计行：`TaskDetailAudit` + 原文指针（现有 taskDetail 缺 `rawLogPath`，契约 §3.1 要求补齐）。 */
export interface TaskPageAudit extends TaskDetailAudit {
  rawLogPath: string | null
}

export interface TaskPageLogs {
  audits: TaskPageAudit[]
  /** 最近一条非空审计原文指针（分段校验 / 下载入口）；没有为 null。 */
  rawLogPath: string | null
  /** 任一条审计的输出被 64KB 上限截断过（不静默丢证据）。 */
  truncated: boolean
}

/** 重试依据（失败七类 + 「相对上次改了什么」）。 */
export interface TaskPageRetry {
  id: string
  stepId: string | null
  runId: string | null
  attempt: number | null
  category: string
  changeNote: string
  expectedNewInfo: string | null
  note: string | null
  createdAt: number
}

/**
 * 验证结论计数：**逐状态单列**，不把 ERROR / NOT_RUN / UNKNOWN 折进 PASS。
 * 枚举外状态落 `other`（保持合计可核，不伪造语义）。
 */
export interface TaskPageVerificationCounts {
  PASS: number
  FAIL: number
  ERROR: number
  NOT_RUN: number
  PENDING_HUMAN: number
  other: number
  total: number
}

export interface TaskPageVerification {
  results: TaskDetailVerifier[]
  retries: TaskPageRetry[]
  completionProposal: TaskPageConclusion | null
  counts: TaskPageVerificationCounts
}

export interface TaskPageBudgetContext {
  guardrailConfigVersion: number | null
  taskTokenMax: number | null
  globalCostMaxUsd: number | null
}

export interface TaskPageUsage {
  tokens: UsageView
  /** 估算金额（USD）；null = 没有账 / 价目表缺价 → **不可显示为 0**。 */
  costUsd: number | null
  /** 金额置信度（COST_UPDATE 的 cost_confidence）；没有快照时 unavailable。 */
  costMark: TaskPageMark
  /** 段落标记 = 取 token 与金额里**较差**的一个（不把不可用混成精确）。 */
  mark: TaskPageMark
  budgetContext: TaskPageBudgetContext | null
}

export interface TaskPageExtras {
  runs: TaskDetailRun[]
  checkpoints: TaskDetailCheckpoint[]
  degradations: TaskDetailDegradation[]
  questions: QuestionView[]
  /** 本次活动流的显示上限（超过则只给最近 N 条）。 */
  activityLimit: number
  /** 是否可能有更早的活动未返回（长任务；前端明示，不假装完整）。 */
  activityTruncated: boolean
  /** 该任务领域事件总数（判断「是否真的完整」用）。 */
  domainEventTotal: number
  auditLimit: number
}

export interface EventCursorV2 {
  domainMax: number
  sessions: Array<{ sessionId: string; eventSeq: number }>
}

export interface TaskPageReconcileCandidate {
  /** `TaskRuntime.reconcile` 的 targetId（ToolCall id / side effect intent id）。 */
  targetId: string
  kind: 'MCP' | 'DELEGATE'
  /** 工具名 / 操作名（只用于人读；不参与判定）。 */
  label: string
  status: string
  stepId: string | null
  createdAt: number
}

/** 对账段：没有候选时 candidates 为空数组（前端不渲染入口，不占位）。 */
export interface TaskPageReconcile {
  candidates: TaskPageReconcileCandidate[]
}

export interface TaskPageResponse {
  taskId: string
  /** 任务行版本（领域层唯一真源）。 */
  taskVersion: number
  /** 活动事件水位：`<maxDomainEventId>:<maxSessionSeq>`（契约 §2 的 string 游标）。 */
  eventCursor: string
  eventCursorV2?: EventCursorV2
  generatedAt: number
  overview: TaskPageOverview
  plan: TaskPagePlan
  activity: ActivityItem[]
  logs: TaskPageLogs
  verification: TaskPageVerification
  usage: TaskPageUsage
  extras: TaskPageExtras
  reconcile?: TaskPageReconcile
  activeRunRoute?: ActiveRunRouteView
}

/** 活动流显示上限（最近 N 条；更早的由 `activityTruncated` 明示）。 */
export const TASK_PAGE_ACTIVITY_LIMIT = 200

/** 审计行上限：与 `bus/taskDetail` 同口径（先取最新，再回时间正序）。 */
export const TASK_PAGE_AUDIT_LIMIT = 200
