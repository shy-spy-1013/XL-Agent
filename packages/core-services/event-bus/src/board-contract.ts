
/** 用量四桶 + mark（`sumUsageByTaskRecord` 的直接投影，缓存 / 推理 token 不丢）。 */
export interface UsageView {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  reasoningTokens: number
  totalTokens: number
  /** exact = 全部精确；estimated = 有估算；unavailable = 有不可用条目（或没有任何账）。 */
  mark: 'exact' | 'estimated' | 'unavailable'
  unavailableEntries: number
  estimatedEntries: number
  entryCount: number
}

/** 看板卡片（五列 + 取消态过滤器共用同一形状）。 */
export interface TaskCard {
  taskId: string
  title: string
  status: string
  /** 仅 SCHEDULED_* 有：ONCE / POLL / CRON（卡片上的类型标识；CRON 复用 SCHEDULED_POLL）。 */
  scheduleKind: 'ONCE' | 'POLL' | 'CRON' | null
  updatedAt: number
  /** 该任务有 blocking 且仍 OPEN 的问题 → 卡片高亮（WAITING_HUMAN 的视觉提示）。 */
  hasBlockingQuestion: boolean
  usage: UsageView
  /** PLAN 未批准（决策中心批准按钮的载体）。 */
  interactionMode: string
  taskVersion: number
  scheduledAt?: number | null
  scheduleEnabled?: boolean
  cronExpression?: string | null
  scheduleTimeZone?: string | null
  scheduleSessionId?: string | null
  pollIntervalMs?: number | null
  missedSchedulePolicy?: string | null
}

export interface QuestionView {
  questionId: string
  taskId: string
  taskTitle: string
  /** 作答时回传的乐观并发版本（避免「基于旧卡片作答」）。 */
  taskVersion: number
  runId: string | null
  prompt: string
  context: string
  whyNow: string
  decisionImpact: string
  verificationAttempted: string[] | null
  fallbackIfUnanswered: string | null
  kind: string
  options: Array<{ option_id: string; label: string; description?: string }>
  recommendedOptionIds: string[] | null
  recommendationReason: string | null
  allowCustom: boolean
  blocking: boolean
  status: string
  expiresAt: number | null
  /** 剩余秒数（已到期为 0；无到期时间为 null）——由服务端聚合时钟算一次，前端不自己算。 */
  remainingSeconds: number | null
  timeoutAction: string
  createdAt: number
}


export const DECISION_KINDS = ['question', 'plan', 'authorization', 'verification', 'paused', 'memory', 'evidence'] as const

export type DecisionKind = (typeof DECISION_KINDS)[number]

/**
 * 授权条目可操作所需的**结构化参数**（不从 summary 文本解析）。
 * 与 `bus/authorizationDecision` 的入参同形；`argv` 只用于知情展示（可能为空）。
 */
export interface DecisionItemAuthorization {
  tool: string
  action: string
  resource: string
  paramDigest: string
  argv: string[]
  auditId: string | null
}

/** G19：HUMAN 验证器待决卡的操作数据（不是第二条验证记录，只是同一条 PENDING_HUMAN 的投影）。 */
export interface DecisionItemHumanVerifier {
  resultId: string
  stepId: string
  verifierType: string
  verifierVersion: string
  /** 声明里的「要人判断什么」；缺失时页面明确显示空。 */
  question: string
  acceptanceItems: string[]
  /** 验证记录创建时间（与条目 createdAt 同源）。 */
  createdAt: number
}

/** `bus/verifierHumanResolve` 的 wire 入参（G19）。 */
export interface VerifierHumanResolveRequest {
  taskId: string
  resultId?: string
  stepId?: string
  verifierId?: string
  verdict: 'PASS' | 'FAIL' | string
  /** FAIL 时必填；PASS 时可选说明。 */
  reason?: string
  commandId?: string
  expectedTaskVersion?: number
  actorSessionId?: string
  topic?: string
}

export interface VerifierHumanResolveResponse {
  ok: boolean
  taskId: string
  resultId?: string
  stepId?: string
  verdict?: 'PASS' | 'FAIL'
  stepStatus?: string
  taskStatus?: string
  taskVersion: number
  alreadyResolved: boolean
  error?: { code: string; message: string }
}

export interface DecisionItem {
  /** 稳定条目 id：`question:<questionId>` / `plan:<taskId>` / `authorization:<decisionId>` / `verification:<taskId>` / `paused:<taskId>` / `memory:<assetId>`。 */
  id: string
  kind: DecisionKind
  /** 任务归属；memory 条目为 null（记忆资产跨任务，不伪造 taskId）。 */
  taskId: string | null
  /** 归属会话；领域表没有任务→会话列时可从决策记录推出，推不出为 null（不编造）。 */
  sessionId: string | null
  taskVersion: number
  status: 'OPEN'
  createdAt: number
  summary: string
  /** 回答入口的完整问题视图（kind=question 时存在）。 */
  question?: QuestionView
  /** 计划批准入口的卡片（kind=plan 时存在）。 */
  plan?: TaskCard
  /** 授权批准 / 拒绝入口的结构化参数（kind=authorization 时存在）。 */
  authorization?: DecisionItemAuthorization
  /** 人工验收涉及的步骤（kind=verification 时存在，便于展示与核对）。 */
  stepIds?: string[]
  /**
   * G19：HUMAN 验证器的待决记录（kind=verification 且来源是 verifier PENDING_HUMAN 时存在）。
   * 有它时页面渲染「PASS / FAIL + 理由」的核验卡；没有时沿用人工验收的「确认验收」。
   */
  humanVerifier?: DecisionItemHumanVerifier
  /** 记忆条目的资产 id（kind=memory 时存在；稳定 id = `memory:<assetId>`）。 */
  assetId?: string
  /** 记忆条目当前资产版本（批准 / 拒绝的 expected version）。 */
  assetVersion?: number
  /** 记忆条目作用域（global / workspace:… / project:… / task:…）。 */
  scope?: string
  /** 记忆资产类型（PREFERENCE / CORRECTION / WORKFLOW）。 */
  assetKind?: string
  /** 记忆资产当前状态（DRAFT / SUSPECT）；不是任务状态。 */
  assetState?: 'DRAFT' | 'SUSPECT'
  evidenceConflict?: EvidenceConflictView
}

/** 决策中心里的来源冲突投影（只读；展示不授予任何权限）。 */
export interface EvidenceConflictView {
  conflictId: string
  taskId: string
  runId: string | null
  claim: string
  sourceRefs: string[]
  differences: string[]
  verificationAttempted: string[]
  decisionImpact: string
  recommendedAction: string | null
  status: string
  resolutionRef: string | null
  createdAt: number
  resolvedAt: number | null
}

/** 计数口径：`total` = **决策条目数**（同一任务多条决策各计 1，与「待决任务数」不同）。 */
export interface DecisionCounts {
  total: number
  byKind: Record<DecisionKind, number>
}

/** `bus/decisionCenter({sessionId?})` 的返回：单一事实源，三处渲染同一份 items 与 counts。 */
export interface DecisionCenterResponse {
  generatedAt: number
  items: DecisionItem[]
  counts: DecisionCounts
}

export interface BoardResponse {
  generatedAt: number
  columns: {
    running: TaskCard[]
    waitingHuman: TaskCard[]
    scheduled: TaskCard[]
    failedHalt: TaskCard[]
    completed: TaskCard[]
  }
  /** 取消态走过滤器：默认不显示，开启过滤才出现。 */
  cancelling: TaskCard[]
  cancelled: TaskCard[]
  decisionCenter: {
    openQuestions: QuestionView[]
    pendingApprovals: TaskCard[]
    items: DecisionItem[]
    counts: DecisionCounts
  }
  limits: { listLimit: number }
}

/** 抽屉里的任务投影（只留视图用到的字段，避免把整行内部列泄漏到 wire）。 */
export interface TaskDetailTask {
  taskId: string
  title: string
  objective: string | null
  status: string
  createdAt: number
  updatedAt: number
  taskVersion: number
  contractVersion: number
  planVersion: number
  interactionMode: string
  approvedPlanVersion: number | null
  approvedContractVersion: number | null
  approvedAt: number | null
  scheduleKind: string | null
  scheduledAt: number | null
  cancellingSince: number | null
  scheduleEnabled?: boolean
  cronExpression?: string | null
  scheduleTimeZone?: string | null
  scheduleSessionId?: string | null
  pollIntervalMs?: number | null
  missedSchedulePolicy?: string | null
}

export interface TaskDetailStep {
  stepId: string
  title: string
  status: string
  ordinal: number
  verifier: unknown
  activeRunId: string | null
  summary: string | null
  updatedAt: number
}

export interface TaskDetailRun {
  runId: string
  stepId: string
  attempt: number
  status: string
  startedAt: number
  endedAt: number | null
  error: string | null
}

export interface TaskDetailVerifier {
  id: string
  stepId: string
  verifierType: string
  status: string
  evidence: unknown
  createdAt: number
}

export interface TaskDetailDegradation {
  id: number
  runId: string | null
  fromProvider: string
  fromModel: string
  toProvider: string
  toModel: string
  reasonCode: string
  note: string | null
  createdAt: number
}

/** 审计行（v10 起含执行输出三列；拒绝路径为 null）。 */
export interface TaskDetailAudit {
  id: string
  runId: string | null
  toolCallId: string | null
  argv: string[]
  cwd: string | null
  verdict: string
  rule: string | null
  action: string | null
  exitCode: number | null
  durationMs: number | null
  decisionPath: string
  startedAt: number
  stdout: string | null
  stderr: string | null
  truncated: boolean | null
}

export interface TaskDetailCheckpoint {
  id: string
  runId: string
  stepId: string | null
  cursor: unknown
  planVersion: number
  note: string | null
  createdAt: number
}

export interface ActiveRunRouteView {
  runId: string
  routeId: string
  provider: string
  model: string
  reasoningEffort?: string
}

export interface TaskDetailResponse {
  task: TaskDetailTask
  steps: TaskDetailStep[]
  runs: TaskDetailRun[]
  verifierResults: TaskDetailVerifier[]
  degradations: TaskDetailDegradation[]
  usageTotals: UsageView
  /** 按 started_at 升序，最多 200 行（合同 limits）。 */
  audits: TaskDetailAudit[]
  questions: QuestionView[]
  checkpoints: TaskDetailCheckpoint[]
  activeRunRoute?: ActiveRunRouteView
}

export interface AnswerQuestionInput {
  questionId: string
  optionIds?: string[]
  customAnswer?: string
  /** 缺省由服务端读任务当前版本（前端在问题卡里通常带上它）。 */
  expectedTaskVersion?: number
}

/** 领域命令的错误原样回传（code 不翻译：EXIT_STALE_VERSION / EXIT_QUESTION_INVALID …）。 */
export interface DomainErrorView {
  code: string
  message: string
}

export interface AnswerQuestionResponse {
  ok: boolean
  alreadyResolved?: boolean
  resolution?: Record<string, unknown>
  task?: Record<string, unknown>
  error?: DomainErrorView
  /** 版本冲突时读回的最新任务版本（前端 refetch 后重答）。 */
  latestTaskVersion?: number
  /** K23：回答后的**续跑投递事实**（跨会话才由服务端投递；当前会话为 `current-session`）。 */
  continuation?: DecisionContinuationView
}

/**
 * G16（2026-11-12）：取消一个仍 OPEN 的问题（`bus/questionCancel`，领域 `question.cancel`）。
 *
 * 幂等口径与回答一致：已解决 / 已取消 / 已过期的问题重复取消返回 `alreadyResolved:true`
 * （不改历史记录）；blocking 问题取消后任务按领域语义唤醒（WAITING_HUMAN → RUNNING）。
 */
export interface CancelQuestionResponse {
  ok: boolean
  alreadyResolved?: boolean
  resolution?: Record<string, unknown>
  task?: Record<string, unknown>
  error?: DomainErrorView
  /** 版本冲突时读回的最新任务版本（前端 refetch 后重试）。 */
  latestTaskVersion?: number
}

export interface ApprovePlanInput {
  taskId: string
}

export interface ApprovePlanResponse {
  ok: boolean
  alreadyResolved?: boolean
  result?: Record<string, unknown>
  error?: DomainErrorView
  latestTaskVersion?: number
  /** K23：批准计划后的**续跑投递事实**（跨会话才由服务端起轮；当前会话为 `current-session`）。 */
  continuation?: DecisionContinuationView
}

/**
 * K23（2026-11-12）· 决策动作的**续跑投递事实**（回答 / 批准计划共用同一套口径）。
 *
 * 为什么是回执字段而不是抛错的 `session/archived`：决策本身（回答落账 / 计划批准）已经
 * 写成功了；归档只阻止「续跑写入」，把整个 RPC 报错等于谎称决策失败。归档因此是
 * `status='archived'` + `code='session/archived'` 的结构化事实，前端据此给显式出路。
 *
 * 状态语义（服务端唯一口径，前端不另拼）：
 * - `queued`：已进入目标会话的持久输入队列（ADMITTED；`busy=true` 表示原会话正忙，轮末 / 安全点送达）；
 * - `delivered`：这条续跑输入此前已经送达（重复操作命中既有事实，不双投）；
 * - `current-session`：目标会话就是当前操作会话——沿用页面就地补投的既有路径（服务端不投）；
 * - `archived`：原会话已归档（只读），不投递；前端给「解除归档并续跑」显式动作；
 * - `task-terminal`：任务已终态，决策按既有幂等落账但不续跑；
 * - `session-unresolved`：任务的会话归属解析不到（不猜测）；
 * - `unavailable`：组合里没有输入队列（session-inbox），无法投递；
 * - `failed`：队列拒绝 / 幂等载荷冲突，决策已落账，可重试。
 */
export interface DecisionContinuationView {
  status:
    | 'queued'
    | 'delivered'
    | 'current-session'
    | 'archived'
    | 'task-terminal'
    | 'session-unresolved'
    | 'unavailable'
    | 'failed'
  /** 结构化 code（`session/archived` / `decision/task-terminal` / `decision/session-unresolved` / `decision/current-session` / `bus/store-unavailable` / `inbox/*`）。 */
  code: string
  taskId: string
  /** 目标会话（任务所属会话）；解析不到时为 null。 */
  sessionId: string | null
  /** 目标会话显示名（「已在原会话『X』续跑」用；推不出标题时为 null）。 */
  sessionTitle: string | null
  /** 真的产生投递事实时的队列行 id（重试行带 `#n` 后缀）。 */
  inputId?: string
  /** 队列档位（USER_MESSAGE 默认 STEER）。 */
  delivery?: 'STEER' | 'QUEUE'
  /** true = 命中既有投递事实（同决策重复操作没有新投递）。 */
  deduplicated?: boolean
  /** true = 投递时目标会话正忙（续跑输入在队列里等轮末 / 安全点）。 */
  busy?: boolean
  /** 人话说明（前端直接显示；口径在服务端，不在前端另拼）。 */
  message: string
}

export interface AuthorizationDecisionResponse {
  ok: boolean
  decision: 'approve' | 'deny'
  taskId: string
  sessionId?: string
  authorizationId?: string
  alreadyGranted?: boolean
  alreadyResolved?: boolean
  resumed?: boolean
  taskVersion: number
  auditId?: string
  error?: DomainErrorView
}

export interface ApproveCompletionResponse {
  ok: boolean
  taskId?: string
  sessionId?: string
  stepIds?: string[]
  acceptance?: string[]
  completed?: boolean
  alreadyResolved?: boolean
  /** P2-4：验收后是否确实还有未完成步骤需要模型继续推进。 */
  hasRemainingSteps?: boolean
  /** P1-1：同一 commandId 的幂等重放回执。 */
  deduplicated?: boolean
  reason?: string
  error?: DomainErrorView
}

export interface ResumeTaskResponse {
  ok: boolean
  taskId?: string
  sessionId?: string
  resumed?: boolean
  alreadyResolved?: boolean
  taskVersion?: number
  /** P1-1：同一 commandId 的幂等重放回执。 */
  deduplicated?: boolean
  error?: DomainErrorView
}

/**
 * HMI-2：任务取消（`bus/taskCancel`）。
 *
 * `ok:false` 是结构化拒绝：`task/undoable-state`（状态不允许，`state` 回当前状态）或
 * `EXIT_STALE_VERSION`（`latestVersion` 一并返回），两种情况都不写任何行。
 */
export interface TaskCancelResponse {
  ok: boolean
  taskId: string
  /** 命令执行后的任务状态（拒绝时 = 当前状态；幂等命中 CANCELLING 时如实回 CANCELLING）。 */
  state: string
  taskVersion: number
  /** 被强制终止的活跃 Run（`run.force_terminate` 的既有语义）。 */
  cancelledRuns: string[]
  /** 被释放的执行占用（没有占用 / 已被恢复流程释放 = null）。 */
  releasedClaimId: string | null
  deduplicated: boolean
  error?: DomainErrorView
  /** 版本冲突时库内最新版本（其余拒绝不带）。 */
  latestVersion?: number
}

/** `bus/taskDetail` 的缺省审计上限（合同 §4）。 */
export const TASK_DETAIL_AUDIT_LIMIT = 200

/** `bus/board` 的缺省任务列表上限（与 task-store 的 listTaskRecords 默认一致）。 */
export const BOARD_LIST_LIMIT = 100

export interface AttachImageInput {
  /** display name；不是路径，不参与存储定位。 */
  name?: string
  /** 标准 base64（不含 data: 前缀）。 */
  dataBase64: string
  /** 白名单：image/png | image/jpeg | image/webp | image/gif（按字节二次校验）。 */
  mimeType: string
}

export interface AttachImageResponse {
  attachmentId: string
  width: number
  height: number
  scaled: boolean
}

import type { DocumentKind, DocumentNoticeKind } from '@personal/document-reader/contract'
export { MAX_FILE_ATTACHMENT_BYTES, MAX_FILES_PER_MESSAGE } from '@personal/document-reader/contract'
export type {
  ReplyCostDetail,
  SessionContextMeterSnapshot,
  SessionMeterResponse,
} from '@personal/cost-metering/contract'

/** `bus/attachImage` 接受的四类图片（与 dsh-attachment 的白名单一致）。 */
export const ATTACH_IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

export interface AttachFileInput {
  name: string
  dataBase64: string
  mimeType?: string
}

export interface AttachFileResponse {
  attachmentId: string
  name: string
  bytes: number
  kind: DocumentKind
  unitCount: number
  unitLabel: string
  readableCount?: number
  noticeKind: DocumentNoticeKind | null
  scannedPageCount?: number
  embeddedImageCount?: number
  truncated: boolean
}


export interface ScenarioPresetView {
  scenarioId: string
  version: number
  name: string
  state: string
  builtin: boolean
  config: unknown
  createdBy: string
  createdAt: number
  updatedAt: number
}

export interface WorkspaceView {
  workspaceId: string
  scenarioId: string
  workspaceVersion: number
  state: string
  overrides: unknown
  memoryScopeId: string
  workdir: string
  createdAt: number
}

/** 某工作区当前有效配置的预览（**只读**：真正生效以任务 PolicySnapshot 为准）。 */
export interface WorkspacePolicyView {
  workspaceId: string
  scenarioId: string
  scenarioVersion: number
  workspaceVersion: number
  config: unknown
  configHash: string
}

export interface ScenariosResponse {
  generatedAt: number
  presets: ScenarioPresetView[]
  workspaces: WorkspaceView[]
  resolved: WorkspacePolicyView[]
}

/** 场景 / 工作区写命令的回执（域层拒绝码原样回传，不翻译）。 */
export interface ScenarioMutationResponse {
  ok: boolean
  result?: Record<string, unknown>
  error?: DomainErrorView
  /** 版本冲突时读回的最新版本（前端按它重试）。 */
  latestVersion?: number
}

/** `bus/policyApply`（= `policy.take`）的回执。 */
export interface PolicyApplyResponse {
  ok: boolean
  result?: Record<string, unknown>
  error?: DomainErrorView
  latestTaskVersion?: number
}


export interface ModelHealthView {
  light: 'GREEN' | 'YELLOW' | 'RED'
  reason: string
}

/** provider 条目的只读视图（凭证只暴露引用名，永不带值）。 */
export interface ModelProviderView {
  id: string
  displayName?: string
  /** 凭证引用（环境变量名）；缺省 = 该 provider 不需要凭证。 */
  apiKeyEnv?: string
  baseURL?: string
  api?: string
  source: 'builtin' | 'custom'
  models: Array<{ id: string; name?: string; reasoning?: Partial<Record<string, string>> }>
}

/** 路由别名视图（model_route_id → provider/model）。 */
export interface ModelRouteView {
  id: string
  provider: string
  model: string
  reasoning?: Partial<Record<string, string>>
}

/** 可选模型：`routeId` 可直接用于 `/model` 或 `model_route_id`。 */
export interface ModelCatalogModelView {
  routeId: string
  provider: string
  model: string
  name: string
  alias: boolean
  reasoning?: Partial<Record<string, string>>
  light?: ModelHealthView
}

/** `bus/modelCatalog`：网页模型选择入口的只读数据面（无运行时 = available:false）。 */
export interface ModelCatalogResponse {
  fallbackRouteId?: string | null
  allowCrossProviderSameModel?: boolean
  available: boolean
  reason?: string
  generatedAt: number
  providers: ModelProviderView[]
  routes: ModelRouteView[]
  models: ModelCatalogModelView[]
  /** 会话级显式模型选择（显式传入的会话；缺省 = web 默认会话；没有 = 跟随工作区 / 部署配置）。 */
  selection?: {
    routeId: string
    provider: string
    model: string
    reasoningMode?: string
    reasoningEffort?: string
  } | null
  boundWorkspace?: {
    workspaceId: string
    scenarioId: string
    routeId: string | null
    reasoningMode: string | null
    workspaceVersion: number
  } | null
  flashVisionAvailable?: boolean
  visionUnsupportedModels?: string[]
}

/** `bus/modelSelect`：切换会话级模型（只影响之后启动的 Run）。 */
export interface ModelSelectResponse {
  selection: {
    routeId: string
    provider: string
    model: string
    reasoningMode?: string
    reasoningEffort?: string
  }
  health: ModelHealthView
  changed: boolean
  activeRunUnchanged: boolean
}

/** `bus/modelRouteSet`：把路由写进工作区配置并按显式应用语义接续。 */
export interface ModelRouteSetResponse {
  workspaceId: string
  workspaceVersion: number
  routeId: string
  reasoningMode?: string
  /** 继承档位但目标模型未声明 → 只写路由、不钉 reasoning_mode。 */
  reasoningModeOmitted?: boolean
  /** 本次操作是否清除了会话级 /model 选择。 */
  clearedSelection?: boolean
  applied: boolean | null
  fromPolicySnapshotId?: string | null
  toPolicySnapshotId?: string
  successorRunId?: string | null
  emitted?: boolean
  applyError?: string
  applyNote?: string
}


/** 提问与确认组：运行中的 OPEN 问题（只读；本组没有持久配置面）。 */
export interface SettingsQuestionView {
  questionId: string
  taskId: string
  taskTitle: string
  prompt: string
  kind: string
  blocking: boolean
  status: string
  timeoutAction: string
  expiresAt: number | null
  /** 服务端按时钟算一次（前端不自己倒计时）。 */
  remainingSeconds: number | null
}

/** 工具与能力组：当前可见工具表的一行（只读）。 */
export interface SettingsToolView {
  name: string
  description: string
  available: boolean
  reason?: string
}

export interface SettingsGuardrailThresholdsView {
  task_token_max: number
  global_token_max: number | null
  global_cost_max_usd: number | null
  unpriced_model_cost_policy?: 'warn' | 'block'
  rate_per_minute: number
  tool_failure_streak: number
  single_request_output_max_tokens: number
  unavailable_usage_assumed_tokens: number
  global_suspend_strategy: string
  max_concurrent_requests: number | null
}

/** 预算 / 验证 / 交付组的护栏配置投影（版本追加式；活跃 Run 不被改写）。 */
export interface SettingsGuardrailView {
  version: number
  thresholds: SettingsGuardrailThresholdsView
  /** 验收默认值（当前行为说明，只读；不是可持久化配置）。 */
  acceptance: {
    defaultPolicy: string
    note: string
  }
}

/** 设置页里的会话配置摘要（模式 / 自主权都是 `/mode`、`/autonomy` 同一份状态）。 */
export interface SettingsSessionView {
  mode: string
  modeExplicit: boolean
  autonomy: string
  autonomyDescription: string
  /** 当前是否有活跃 Run（决定自主权切换是否延迟到下一个 Run）。 */
  activeRun: boolean
}

/** 绑定工作区的有效配置预览（真正生效仍以任务 PolicySnapshot 为准）。 */
export interface SettingsWorkspaceView {
  workspaceId: string
  scenarioId: string
  scenarioVersion: number
  workspaceVersion: number
  /**
   * 云端受管工作区的宿主机真实路径：
   * 对外**一律 `null`**（只暴露工作区名称 / id，绝不把 `/home/ubuntu/...` 发给浏览器）。
   */
  workdir: string | null
  memoryScopeId: string
  configHash: string
}

/** `bus/settingsOverview()`：六组设置页的只读聚合（无运行时 = available:false）。 */
export interface SettingsOverviewResponse {
  available: boolean
  reason?: string
  generatedAt: number
  session: SettingsSessionView
  workspace: SettingsWorkspaceView | null
  task?: {
    taskId: string
    title: string
    status: string
    taskVersion: number
  } | null
  questions: {
    open: SettingsQuestionView[]
    blocking: number
    nonBlocking: number
    /** 为什么本组只读（当前没有提问倾向 / 非阻塞超时的持久配置面）。 */
    note: string
  }
  tools: SettingsToolView[]
  guardrails: SettingsGuardrailView
}

/** `bus/settingsExecution({interactionMode?, autonomy?})`：`/mode` + `/autonomy` 同语义。 */
export interface SettingsExecutionResponse {
  mode: string
  modeChanged: boolean
  taskId: string | null
  autonomy: string
  autonomyChanged: boolean
  /** 活跃 Run 保持旧档，新 Run 才采用（与 `/autonomy` 一致）。 */
  deferredToNextRun: boolean
  activeRunUnchanged: boolean
  note: string
}

/** `bus/settingsGuardrail({thresholds, note?})`：`guardrail.config.revise` 的薄壳。 */
export interface SettingsGuardrailResponse {
  version: number
  previousVersion: number | null
  thresholds: SettingsGuardrailThresholdsView
  /** 版本追加式：`guardrail.config.revise` 不写 runs，活跃 Run 的 guardrail_config_version 不被回写（结构性不变量）。 */
  activeRunsUntouched: boolean
  note: string
}


export interface MemoryAssetView {
  assetId: string
  assetKind: string
  version: number
  state: string
  scope: string
  memoryScopeId: string | null
  requirement: string
  enforcementIds: string[]
  approvedBy: string | null
  approvedAt: number | null
  createdBy: string
  createdAt: number
  updatedAt: number
}

/** `bus/memoryList()`：DRAFT 待批 + ACTIVE 生效中（SUSPECT 单列留证）。 */
export interface MemoryListResponse {
  generatedAt: number
  all?: MemoryAssetView[]
  draft: MemoryAssetView[]
  active: MemoryAssetView[]
  suspect: MemoryAssetView[]
  counts: Record<string, number>
}

/** `bus/memoryApprove` / `bus/memoryReject` 的回执（域层拒绝码原样回传）。 */
export interface MemoryMutationResponse {
  ok: boolean
  result?: Record<string, unknown>
  error?: DomainErrorView
  /** 版本冲突时读回的最新资产版本（前端按它重试）。 */
  latestAssetVersion?: number
  projection?: {
    ok: boolean
    root?: string
    written?: number
    removed?: number
    unchanged?: number
    errors?: string[]
  } | null
}

export interface MemoryAssetDetailResponse {
  ok: boolean
  asset: Record<string, unknown>
  versions: Array<Record<string, unknown>>
  enforcements: Array<Record<string, unknown>>
  cases: CorrectionCaseView[]
  ruleSnapshots: Array<Record<string, unknown>>
  stateEnteredAt: number
  crossScope: boolean
}

export interface MemoryProposeRequest {
  entry?: 'MANUAL' | 'CORRECTION' | 'POST_COMPLETION' | 'SOURCE_TASKS'
  assetKind?: string
  content?: unknown
  correctionId?: string
  taskId?: string
  decline?: boolean
  reason?: string
  sourceTaskIds?: string[]
  scope?: string
  idempotencyKey?: string
  commandId?: string
  actorSessionId?: string
  useModel?: boolean
  notes?: string
}

export interface MemoryProposeResponse {
  ok: boolean
  entry: string
  result?: Record<string, unknown>
  error?: DomainErrorView
  declined?: boolean
  model?: {
    status: 'COMPLETED' | 'NOT_RUN' | 'BLOCKED'
    reason?: string
    summary?: string
    usageId?: string
    memoryCheckId?: string
  }
  projection?: MemoryMutationResponse['projection']
}

export interface CorrectionCaseView {
  correctionId: string
  taskId: string | null
  runId: string | null
  stepId: string | null
  turnId: string | null
  toolCallIds: string[]
  context: unknown
  beforeRef: string | null
  userInstructionRef: string
  afterRef: string | null
  diffRef: string | null
  verificationRefs: string[]
  createdAt: number
  sensitive: boolean
  redacted: boolean
}

export interface CorrectionCaseGetResponse {
  ok: boolean
  case: CorrectionCaseView
}

export interface CorrectionCaseListResponse {
  ok: boolean
  cases: CorrectionCaseView[]
  nextCursor: string | null
}

export interface MemoryMaintenanceRunView {
  runId: string
  kind: string
  scheduledFor: number
  report: unknown
  gcActions: unknown[]
  status: string
  version: number
  triggerId: string | null
  createdAt: number
}

export interface MemoryMaintenanceListResponse {
  ok: boolean
  runs: MemoryMaintenanceRunView[]
  nextCursor: string | null
  counts: { byKind: Record<string, number>; byStatus: Record<string, number> }
}


export type PersonalMemoryCategoryView = 'preference' | 'profile' | 'project' | 'lesson'

/** 单条个人记忆（网页读面；content 已脱敏）。 */
export interface PersonalMemoryItemView {
  carryMode?: 'full' | 'index' | 'omitted'
  id: string
  content: string
  summary?: string
  pinnedReason?: 'user' | 'frequent' | 'critical'
  pinPending?: boolean
  mergedFrom?: number
  saidAt?: number
  validFrom?: string
  validUntil?: string
  timeState?: 'none' | 'current' | 'future' | 'expired' | 'uncertain'
  category: PersonalMemoryCategoryView
  scope: string
  scopeLabel: string
  pinned: boolean
  source: 'user' | 'agent' | 'auto'
  status: 'active' | 'archived'
  recallCount: number
  lastRecalledAt: number | null
  createdAt: number
  updatedAt: number
}

export interface PersonalMemorySettingsView {
  autoExtractEnabled: boolean
}

/** `bus/personalMemoryList()`：个人记忆列表 + 置顶计数 + 自动整理开关。 */
export interface PersonalMemoryListResponse {
  available: boolean
  /** 不可用时的人话原因（组合没挂记忆服务）。 */
  reason?: string
  items: PersonalMemoryItemView[]
  pinnedCount: number
  pinnedFullCount?: number
  pinnedIndexCount?: number
  pinnedOmittedCount?: number
  coreCharBudget?: number
  pinnedLimit: number
  settings: PersonalMemorySettingsView
}

export interface PersonalMemorySaveRequest {
  content: string
  category: PersonalMemoryCategoryView
  scope?: string
  scopeLabel?: string
  pinned?: boolean
  replacesId?: string
  validFrom?: string | null
  validUntil?: string | null
}

/** `bus/personalMemorySave` / `archive` / `restore` 的回执。 */
export interface PersonalMemoryMutationResponse {
  ok: boolean
  item?: PersonalMemoryItemView
  message: string
  /** 保存时为合并 / 替换；恢复时为置顶降级。 */
  merged?: boolean
  replacedId?: string | null
  pinDropped?: boolean
  /** 撤销「更新」时同事务恢复的旧条 id。 */
  restoredId?: string
}

export interface PersonalMemorySettingsRequest {
  autoExtractEnabled?: boolean
}

export interface PersonalMemorySettingsResponse {
  available: boolean
  reason?: string
  settings: PersonalMemorySettingsView
}

/** `bus/personalMemoryExport()`：Markdown 备份（只返回字符串，绝不写 Obsidian）。 */
export interface PersonalMemoryExportResponse {
  available: boolean
  reason?: string
  markdown: string
}


/** 单个搜索源的密钥状态（**永不包含明文 Key**）。 */
export interface SearchProviderKeyView {
  configured: boolean
  source: 'env' | 'file' | 'shared' | 'none'
  /** 形如 `sk-****1234`；未配置为 null。 */
  maskedHint: string | null
}

/** `bus/searchProviderGet` / `bus/searchProviderSave` 的安全只读视图。 */
export interface SearchProviderView {
  provider: 'duckduckgo' | 'deepseek' | 'bocha' | 'tavily'
  /** 实际生效引擎：所选引擎缺 Key 时回退 `duckduckgo`。 */
  effectiveProvider: 'duckduckgo' | 'deepseek' | 'bocha' | 'tavily'
  deepseek: SearchProviderKeyView
  bocha: SearchProviderKeyView
  tavily: SearchProviderKeyView
}

/** `bus/searchProviderSave` 入参：空字符串 = 保持原 Key 不变（永不回显明文）。 */
export interface SearchProviderSaveRequest {
  provider: 'duckduckgo' | 'deepseek' | 'bocha' | 'tavily'
  deepseekApiKey?: string
  bochaApiKey?: string
  tavilyApiKey?: string
}

/** `bus/searchProviderTest`：只有用户显式点击「测试连接」才会发出真实探测。 */
export interface SearchProviderTestResponse {
  ok: boolean
  provider: string
  message: string
  durationMs: number
  resultCount: number
}

/** `bus/sessionAssistantMode`：读取 / 设置会话是否处于「日常助手」模式。 */
export interface SessionAssistantModeResponse {
  sessionId: string
  assistantMode: boolean
}

// 晓灵右栏只复用传输类型，不将 SQLite 等服务实现打进浏览器。
export type AssistantSearchHitV3 = import('./assistant-search.ts').SearchHit
export type AssistantSearchHitV2 = Omit<AssistantSearchHitV3, 'kind'> & { kind: Exclude<AssistantSearchHitV3['kind'], 'skills'> }
export type AssistantSearchHit = Omit<AssistantSearchHitV2, 'kind'> & { kind: Exclude<AssistantSearchHitV2['kind'], 'calendar'> }
export type { ClippingRecord as AssistantClipping } from '../../assistant-clippings/src/contract.ts'
export type { Watch as AssistantWatch } from '../../assistant-watches/src/index.ts'

export type AssistantScheduleConfirmExpected = import('@personal/assistant-schedule/contract').ScheduleExpectation
export type AssistantSkillsUndoResult = {
  status: 'undone' | 'conflict' | 'missing'
  write: import('@personal/assistant-skills').SkillRecordedWrite
  conflict?: import('@personal/assistant-skills').SkillRecordedWrite['undoConflict']
  recentRuns: import('@personal/assistant-skills').PersonalSkillRunView[]
}
