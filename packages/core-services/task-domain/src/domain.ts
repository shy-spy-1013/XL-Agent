import { randomUUID } from 'node:crypto'
import { isAbsolute, join, resolve } from 'node:path'
import {
  DEFAULT_WORKSPACE_ROOT,
  MEMORY_BACKGROUND_SESSION_ID,
  appendDomainEventRecord,
  findPlanRevisionByIdempotencyKey,
  findSideEffectIntentByIdempotencyKey,
  findToolCallByIdempotencyKey,
  getCheckpointRecord,
  getCompletionProposalRecord,
  getContractRecord,
  getCorrectionCaseRecord,
  getFailureRecord,
  getGuardrailConfigRecord,
  getAuthorizationRecord,
  getMemoryAssetRecord,
  getMemoryAssetRecordByIdempotencyKey,
  getMemoryAssetVersionRecord,
  getRuleEnforcementRecord,
  getMemoryMaintenanceRunRecord,
  getApplicableRuleSetRecord,
  getPolicySnapshotRecord,
  getQuestionRecord,
  getRunRecord,
  getScheduleOccurrenceRecord,
  getScenarioPresetRecord,
  getSideEffectIntentRecord,
  getStepRecord,
  getTaskRecord,
  getTaskClaimRecord,
  getToolCallRecord,
  getTurnRecord,
  getVerifierResultRecord,
  getWorkspaceRecord,
  deleteWorkspaceRecord,
  insertCheckpointRecord,
  insertCircuitEventRecord,
  insertCompletionProposalRecord,
  insertContractRecord,
  insertDegradationLogRecord,
  insertFailureRecord,
  insertGuardrailConfigRecord,
  insertAuthorizationRecord,
  insertApplicableRuleSetRecord,
  insertCorrectionCaseRecord,
  insertMemoryAssetRecord,
  insertMemoryAssetVersionRecord,
  insertMemoryMaintenanceRunRecord,
  insertRuleEnforcementResultRecord,
  insertPlanRevisionRecord,
  insertPolicySnapshotRecord,
  insertProviderCapabilityRecord,
  insertQuestionRecord,
  insertRuleEnforcementRecord,
  insertRunRecord,
  insertScheduleOccurrenceRecord,
  insertScenarioPresetRecord,
  insertSideEffectIntentRecord,
  insertStepRecord,
  insertTaskRecord,
  insertToolCallRecord,
  insertTurnRecord,
  insertUsageLedgerRecord,
  insertVerifierResultRecord,
  insertWatchdogTriggerRecordIfAbsent,
  insertWorkspaceRecord,
  latestCompletionProposalRecord,
  latestDomainEventRecord,
  latestGuardrailConfigRecord,
  latestProviderCapabilityRecord,
  latestContractRecord,
  latestVerifierResultRecord,
  listCheckpointRecords,
  listCircuitEventRecords,
  listCompletionProposalRecords,
  listCorrectionCaseRecords,
  listDegradationLogRecords,
  findDomainEventByPayloadField,
  findDomainEventByPayloadKey,
  listDomainEventRecords,
  listFailureRecords,
  listGuardrailConfigRecords,
  listApplicableRuleSetRecords,
  listMemoryAssetRecords,
  listMemoryAssetVersionRecords,
  listMemoryMaintenanceRunRecords,
  listRuleEnforcementResultRecords,
  listPlanRevisionRecords as listPlanRevisions,
  listPolicySnapshotRecords,
  listProviderCapabilityRecords,
  listQuestionRecords,
  listRuleEnforcementRecords,
  listRunRecords,
  listScheduleOccurrenceRecords,
  listScenarioPresetRecords,
  listSideEffectIntentRecords,
  listStepRecords,
  listTaskRecords,
  listToolCallRecords,
  listTurnRecords,
  listUsageLedgerRecords,
  listVerifierResultRecords,
  listWorkspaceRecords,
  maxRunAttempt,
  markAuthorizationRevoked,
  resolveQuestionRecord,
  saveMemoryAssetRecord,
  saveRunRecord,
  saveScheduleOccurrenceRecord,
  saveScenarioPresetRecord,
  saveSideEffectIntentRecord,
  saveStepRecord,
  saveTaskRecord,
  saveToolCallRecord,
  saveTurnRecord,
  saveVerifierResultRecord,
  saveWorkspaceRecord,
  sha256Hex,
  sumUsageByModelRecords,
  sumUsageByTaskRecord,
  upsertMemory,
  type CheckpointRecord,
  type CircuitEventRecord,
  type CompletionProposalRecord,
  type CorrectionCaseRecord,
  type DegradationLogRecord,
  type DomainEventRecord,
  type EngineStore,
  type FailureRecord,
  type GuardrailConfigRecord,
  type MemoryAssetRecord,
  type MemoryAssetVersionRecord,
  type MemoryMaintenanceRunRecord,
  type PlanRevisionRecord,
  type PolicySnapshotRecord,
  type ProviderCapabilityRecord,
  type QuestionOptionRow,
  type QuestionRecordRow,
  type RuleEnforcementResultRecord,
  type RunRecord,
  type ScheduleOccurrenceRecord,
  type ScenarioPresetRecord,
  type SideEffectIntentRecord,
  type StepRecord,
  type TaskRecord,
  type ToolCallRecord,
  type UsageLedgerRecord,
  type UsageModelTotalsRecord,
  type UsageTotalsRecord,
  type VerifierResultRecord,
  type WorkspaceRecord,
} from '@personal/persistence'
import {
  acquireTaskClaim,
  activeClaimOfSession,
  authorizeTaskWrite,
  getClaim,
  heartbeatTaskClaim,
  listClaims,
  occupyingClaimOf,
  reconcileTaskClaim,
  recoverTaskClaims,
  releaseTaskClaim,
  upgradeClaimKind,
  type AcquireClaimInput,
  type ClaimAuthorityInput,
  type ClaimMutationResult,
  type ClaimRecoveryReport,
  type HeartbeatClaimInput,
  type ReconcileClaimInput,
  type ReleaseClaimInput,
  type TaskClaimKind,
} from './claims.ts'
import {
  DEGRADATION_REASONS,  asGuardrailConfig,
  describeBudgetReasons,
  estimateCost,
  evaluateGlobalBudget,
  evaluateTaskCircuit,
  isConvergenceCircuitKind,
  normalizeUsage,
  validateCapability,
  validateGuardrailConfig,
  type DegradationReason,
  type GuardrailConfig,
  type UsageMark,
  type UsageSumByModel,
} from '@personal/guardrails'
import {
  ACTION_KINDS,  AUTHORIZATION_SCOPES,
  isActionKind,
  isAuthorizationScope,
  type ActionKind,
  type AuthorizationScope,
} from '@personal/sandbox'
import { normalizeContract, type TaskContractContent } from './contract.ts'
import {
  isArtifactVersionKind,
  recordArtifactVersionCommand,
  type ArtifactVersionRecordInput,
} from './artifacts.ts'
import {
  nextCheckpointId,
  optionalJsonObject,
  requireJsonObject,
} from './checkpoints.ts'
import {
  projectChecklist,
  validateChecklist,
  type ChecklistValidation,
  type TaskChecklist,
} from './checklist.ts'
import { DomainError, DomainIntegrityError, isDomainError, type DomainErrorCode } from './errors.ts'
import {
  findOpenEvidenceConflictByClaim,
  getEvidenceConflictRecord,
  insertEvidenceConflictRecord,
  listEvidenceConflictRecords,
  resolveEvidenceConflictRecord,
  type EvidenceConflictRecord,
  type EvidenceConflictStatus,
} from './evidence-conflicts.ts'
import {
  buildApplicableRuleSet,
  buildMemoryMaintenanceReport,
  buildMemoryRulePreview,
  buildWorkflowSpecFromTasks,
  isoWeekKeyOfDate,
  memoryGcVerdict,
  memoryMaintenanceRunId,
  monthKeyOfDate,
  parseRuleScope,
  ruleExceptionsOf,
  ruleScopeMatches,
  ruleScopeRank,
  ruleTriggerOf,
  stateEnteredAtOf,
  supersededAssetIdOf,
  assertMemoryTransition,
  readEnforcementKind,
  readEnforcementOnFailure,
  readMemoryAssetKind,
  readMemoryAssetState,
  readMemoryMaintenanceKind,
  requireRuleScope,
  validateMemoryContent,
  workspaceRuleScope,
  type ApplicableRuleAsset,
  type ApplicableRuleItem,
  type ApplicableRuleLine,
  type ApplicableRuleSelection,
  type MemoryAssetKind,
  type MemoryAssetState,
  type ApplicableRuleEnforcement,
  type InjectionPoint,
  type MemoryEnforcementInput,
  type MemoryMaintenanceKind,
  type MemoryMaintenanceReport,
  type MemoryRulePreview,
  type MemoryVersionAgeRow,
  type RuleScopeShape,
  type WorkflowSourceTask,
} from './memory.ts'
import {
  applyLeaseClaim,
  applyLeaseRelease,
  applyLeaseRenew,
  assertCheckedSource,
  assertLeaseAllowsWrite,
  clearLease,
  hasActiveLease,
  leaseOf,
} from './lease.ts'
import { canonicalizeTimeZone, createCronRule, firstCronOccurrence } from './cron.ts'
import {
  applyPlanOperations,
  parsePlanOperations,
  type PlanEditResult,
  type PlanOperation,
  type PlanStepSpec,
} from './plan-revisions.ts'
import { planRecoveryScan, type RecoveryPlan } from './recovery.ts'
import {
  HIGH_RISK_TIMEOUT_ACTIONS,
  isQuestionKind,
  isQuestionRisk,
  isTimeoutAction,
  normalizeQuestionEnum,
  QUESTION_KINDS,
  QUESTION_RISKS,
  questionInvalid,
  readQuestionKind,
  readQuestionRisk,
  readQuestionStatus,
  readTimeoutAction,
  TIMEOUT_ACTIONS,
  type QuestionKind,
  type QuestionRisk,
  type TimeoutAction,
} from './questions.ts'
import { readySet, type ReadySetStep } from './ready-set.ts'
import {
  BUILTIN_SCENARIO_DEFAULTS,
  BUILTIN_SCENARIOS,
  assertPathSafeId,
  canonicalConfigJson,
  checkedScenarioConfig,
  configHashOf,
  memoryScopeIdOf,
  normalizeScenarioConfig,
  policySnapshotIdOf,
  readScenarioState,
  readWorkspaceState,
  resolveScenarioConfig,
  SCENARIO_STATES,
  type ScenarioConfig,
  type ScenarioState,
  type WorkspaceState,
} from './scenario.ts'
import {
  advancePollSchedule,
  cronRuleOf,
  DEFAULT_MISSED_SCHEDULE_POLICY,
  planScheduleScan,
  resolveMissedPolicy,
  scheduleKindOf,
  scheduleManualTestKeyOf,
  scheduleWakeKeyOf,
  SCHEDULE_WAKE_ACTIONS,
  type SchedulePlan,
} from './schedule.ts'
import {
  assertSameLogicalOperation,
  deriveSideEffectIdempotencyKey,
  intentSummary,
  nextSideEffectIntentId,
  parseSideEffectResultStatus,
} from './side-effects.ts'
import {
  allowedTargets,
  canTransition,
  COMPLETION_ITEM_STATUSES,
  DEFAULT_INTERACTION_MODE,
  FAILURE_CATEGORIES,
  INTERACTION_MODES,
  isInteractionMode,
  MISSED_SCHEDULE_POLICIES,
  OCCURRENCE_STATUSES,
  OCCURRENCE_TRANSITIONS,
  OCCURRENCE_TRIGGER_KINDS,
  parseTargetStatus,
  readInteractionMode,
  readRunStatus,
  readSideEffectStatus,
  readStepStatus,
  readTaskStatus,
  readToolCallStatus,
  readVerifierResultStatus,
  readVerifierType,
  RUN_STATUSES,
  RUN_TRANSITIONS,
  SCHEDULE_KINDS,
  SIDE_EFFECT_STATUSES,
  SIDE_EFFECT_TRANSITIONS,
  STEP_STATUSES,
  STEP_TERMINAL_STATUSES,
  STEP_TRANSITIONS,
  TASK_STATUSES,
  TASK_TERMINAL_STATUSES,
  TASK_TRANSITIONS,
  TOOL_CALL_STATUSES,
  TOOL_CALL_TRANSITIONS,
  VERIFIER_RESULT_STATUSES,
  VERIFIER_TYPES,
  type CompletionItemStatus,
  type FailureCategory,
  type InteractionMode,
  type MissedSchedulePolicy,
  type OccurrenceStatus,
  type OccurrenceTriggerKind,
  type RunStatus,
  type ScheduleKind,
  type SideEffectStatus,
  type StepStatus,
  type TaskStatus,
  type ToolCallStatus,
  type VerifierType,
} from './states.ts'
import {
  verifierDeclarationHash,
  verifierTypeOf,
} from './verifier-declarations.ts'
import {
  collectDomainOutbox,
  type DomainNotificationOutbox,
  type DomainOccurrenceChangedFact,
} from './notification-outbox.ts'
import {
  WATCHDOG_ACTIVE_INTERVAL_MS,
  watchdogTriggerIdOf,
  type WatchdogTriggerKind,
} from './watchdog.ts'


export interface CommandVersions {
  taskVersion: number
  planVersion: number
  contractVersion: number
}


/** 完成提议的一条：验收项原样引用 + MET/UNMET/UNKNOWN + 证据引用（A7：只校验非空，不查存在性）。 */
export interface CompletionItemInput {
  acceptance: string
  status: CompletionItemStatus | string
  evidenceRefs?: string[]
}

/**
 * 重试依据（`run.start` 的可选载荷 / 第三条命令 `failure.record` 的同形）：
 * 「这次相对上次改了什么、预期学到什么」——没有它，第三次重试在领域层就被拦。
 */
export interface RetryBasisInput {
  category: FailureCategory | string
  changeNote: string
  expectedNewInfo?: string
}


/** 运行时上报的断路种类（速率窗 / 工具连败是内存态，由运行时观察后上报，D3）。 */
export const RUNTIME_CIRCUIT_KINDS = [
  'RATE_WINDOW',
  'TOOL_FAILURE_STREAK',
  'TASK_TOKENS',
  'GLOBAL_BUDGET',
  // M1：防空转收敛（预算耗尽 / 连续空转）也是运行时真实观测到的断路事实。
  'TOOL_CONVERGENCE_LOOP',
  'STEP_TOOL_BUDGET',
] as const
export type RuntimeCircuitKind = (typeof RUNTIME_CIRCUIT_KINDS)[number]

/** 全部断路种类（TASK_TOKENS / GLOBAL_BUDGET 由域层自动写，其余由运行时上报）。 */
export const CIRCUIT_EVENT_KINDS = [
  'TASK_TOKENS',
  'GLOBAL_BUDGET',
  'RATE_WINDOW',
  'TOOL_FAILURE_STREAK',
  'TOOL_CONVERGENCE_LOOP',
  'STEP_TOOL_BUDGET',
] as const
export type CircuitEventKind = (typeof CIRCUIT_EVENT_KINDS)[number]

/** `usage.record` 的 camelCase 入参（命令 payload 仍是蛇形；usage 是 Provider 原始形状）。 */
export interface UsageRecordInput {
  providerId: string
  modelId: string
  usage: unknown
  costReporting: UsageMark
  turnId?: string
  toolCallId?: string
  runId?: string
  leaseOwner?: string
  sessionId?: string
}

export interface CircuitBreakInput {
  kind: RuntimeCircuitKind | string
  evidence: Record<string, unknown>
  configVersion?: number
  /** 面向用户 / 时间线的转换说明（可省略；缺省仍写技术 kind）。 */
  note?: string
}

export interface ModelDegradationInput {
  fromProvider: string
  fromModel: string
  toProvider: string
  toModel: string
  reasonCode: DegradationReason | string
  runId?: string
  note?: string
}

export interface ProviderCapabilityInput {
  providerId: string
  capability: Record<string, unknown>
}


/** `authorization.grant` 的 camelCase 入参（命令 payload 仍是蛇形）。 */
export interface AuthorizationGrantInput {
  tool: string
  action: ActionKind
  resource: string
  paramDigest: string
  runId?: string
  /** v19：STEP 范围的步骤归属（scope=STEP 时必填；RUN 用 runId）。 */
  stepId?: string
  scope?: AuthorizationScope
  ttlMs?: number
  note?: string
}

/** 一次性授权的默认有效期（10 分钟，任务卡 A8）。 */
export const DEFAULT_AUTHORIZATION_TTL_MS = 10 * 60 * 1000

export interface AskQuestionInput {
  questionId: string
  prompt: string
  /** 背景：用户在什么上下文里被问（没有时传空串，不缺列）。 */
  context: string
  whyNow: string
  decisionImpact: string
  kind: QuestionKind | string
  options?: Array<{ option_id: string; label: string; description?: string }>
  recommendedOptionIds?: string[]
  recommendationReason?: string
  allowCustom?: boolean
  blocking?: boolean
  /**
   * 风险档（A2）：`NORMAL`（默认）/ `HIGH`。
   * `HIGH` 的 `timeoutAction` 只允许 `EXPIRE_ONLY` / `CANCEL_STEP`（域层强制，见 questions.ts）。
   */
  risk?: QuestionRisk | string
  /** 绝对到期时刻（毫秒）；由运行时按 `expires_in_seconds` 换算。 */
  expiresAt: number
  timeoutAction: TimeoutAction | string
  runId?: string
  verificationAttempted?: string[]
  fallbackIfUnanswered?: string
}

/** `question.answer` 的解决载荷（测试与运行时共用一份读法）。 */
export interface QuestionResolutionProjection {
  questionId: string
  taskId: string
  status: string
  resolutionSource: string | null
  resolvedOptionIds: string[] | null
  customAnswer: string | null
  answerRef: string | null
  resolvedAt: number | null
  resolvedBy: string | null
}

/** `TaskDomain` 的构造选项。 */
export interface TaskDomainOptions {
  /** 时钟（A2）：全部时间语义都走它；默认 `Date.now`。 */
  now?: () => number
  requireCompletionProposal?: boolean
  notificationOutbox?: DomainNotificationOutbox
  onWatchdogTriggerCommitted?: (fact: { triggerId: string; kind: WatchdogTriggerKind; taskId: string | null }) => void
  workspaceRoot?: string
}

export type CommandResult =
  | { ok: true; result: Record<string, unknown>; versions: CommandVersions }
  | { ok: false; error: { code: DomainErrorCode; message: string } }

export type CommandType =
  | 'task.create'
  | 'task.transition'
  | 'step.transition'
  | 'step.compensation'
  | 'run.start'
  | 'run.finish'
  | 'turn.create'
  | 'turn.finish'
  | 'tool_call.record'
  | 'tool_call.finish'
  | 'plan.revise'
  | 'contract.revise'
  | 'lease.claim'
  | 'lease.renew'
  | 'lease.release'
  | 'run.force_terminate'
  | 'checkpoint.write'
  | 'side_effect.intent'
  | 'side_effect.sent'
  | 'side_effect.result'
  | 'task.schedule'
  | 'schedule.scan'
  | 'schedule.wake'
  | 'schedule.create'
  | 'schedule.rearm'
  // G2（2026-11-08）：定时规则软删除（规则置 DELETED 语义 / 任务终态保留历史）。
  | 'schedule.delete'
  | 'schedule.test'
  | 'schedule.occurrence.transition'
  | 'schedule.occurrence.wait'
  | 'schedule.occurrence.resume'
  | 'schedule.occurrence.reconcile'
  | 'recovery.scan'
  | 'verifier.result'
  | 'verifier.human_resolve'
  | 'completion.propose'
  | 'failure.record'
  | 'usage.record'
  | 'circuit.break'
  | 'guardrail.config.revise'
  | 'guardrail.config.apply'
  | 'model.degrade'
  | 'provider.capability.declare'
  | 'authorization.grant'
  | 'authorization.revoke'
  | 'plan.approve'
  | 'mode.change'
  | 'question.ask'
  | 'question.answer'
  | 'question.cancel'
  | 'question.resolve_expired'
  | 'scenario.seed'
  | 'scenario.create'
  | 'scenario.update'
  | 'workspace.create'
  | 'workspace.update_config'
  | 'policy.take'
  | 'memory.propose'
  | 'memory.approve'
  | 'memory.reject'
  | 'memory.suspect'
  | 'memory.disable'
  | 'memory.retire'
  | 'memory.rollback'
  | 'correction.record'
  | 'memory.experience.record'
  | 'memory.maintenance'
  | 'evidence.conflict.create'
  | 'evidence.conflict.resolve'
  | 'artifact.version.record'

export const COMMAND_TYPES = [
  'task.create',
  'task.transition',
  'step.transition',
  'step.compensation',
  'run.start',
  'run.finish',
  'turn.create',
  'turn.finish',
  'tool_call.record',
  'tool_call.finish',
  'plan.revise',
  'contract.revise',
  'lease.claim',
  'lease.renew',
  'lease.release',
  'run.force_terminate',
  'checkpoint.write',
  'side_effect.intent',
  'side_effect.sent',
  'side_effect.result',
  'task.schedule',
  'schedule.scan',
  'schedule.wake',
  'schedule.create',
  'schedule.rearm',
  'schedule.delete',
  'schedule.test',
  'schedule.occurrence.transition',
  'schedule.occurrence.wait',
  'schedule.occurrence.resume',
  'schedule.occurrence.reconcile',
  'recovery.scan',
  'verifier.result',
  'verifier.human_resolve',
  'completion.propose',
  'failure.record',
  'usage.record',
  'circuit.break',
  'guardrail.config.revise',
  'guardrail.config.apply',
  'model.degrade',
  'provider.capability.declare',
  'authorization.grant',
  'authorization.revoke',
  'plan.approve',
  'mode.change',
  'question.ask',
  'question.answer',
  'question.cancel',
  'question.resolve_expired',
  'scenario.seed',
  'scenario.create',
  'scenario.update',
  'workspace.create',
  'workspace.update_config',
  'policy.take',
  'memory.propose',
  'memory.approve',
  'memory.reject',
  'memory.suspect',
  'memory.disable',
  'memory.retire',
  'memory.rollback',
  'correction.record',
  'memory.experience.record',
  'memory.maintenance',
  'evidence.conflict.create',
  'evidence.conflict.resolve',
  'artifact.version.record',
] as const

export const CROSS_TASK_COMMANDS = [
  'schedule.scan',
  'recovery.scan',
  'guardrail.config.revise',
  'provider.capability.declare',
  'scenario.seed',
  'scenario.create',
  'scenario.update',
  'workspace.create',
  'workspace.update_config',
  'memory.propose',
  'memory.approve',
  'memory.reject',
  'memory.suspect',
  'memory.disable',
  'memory.retire',
  'memory.rollback',
  'correction.record',
  'memory.maintenance',
] as const

const NULL_TASK_COMMANDS: readonly string[] = [
  'turn.create',
  'turn.finish',
  'usage.record',
  'tool_call.record',
  'tool_call.finish',
  ...CROSS_TASK_COMMANDS,
]

export interface DomainCommand {
  type: CommandType
  /** 目标任务；无任务的 Turn（闲聊轮次）传 null。 */
  task_id: string | null
  /** 乐观并发：调用方读到的 task_version。task.create 传 0。 */
  expected_task_version: number
  /** plan.revise 专用：修订所基于的计划版本。 */
  base_plan_version?: number
  payload?: Record<string, unknown>
  idempotency_key?: string
}

/** 领域事件类型词表（D10 / D11）。新增事件类型时改这里，审计回放才有一份完整名单。 */
export const DOMAIN_EVENT_TYPES = [
  'task.created',
  'task.transitioned',
  'step.created',
  'step.transitioned',
  'step.compensation_mirrored',
  'run.started',
  'run.transitioned',
  'turn.created',
  'turn.finished',
  'tool_call.recorded',
  'tool_call.transitioned',
  'plan.revised',
  'plan.replan_requested',
  'contract.revised',
  'command.rejected',
  'run.lease.claimed',
  'run.lease.renewed',
  'run.lease.released',
  'run.force_terminated',
  'run.recovered',
  'side_effect.intended',
  'side_effect.sent',
  'side_effect.result',
  'checkpoint.written',
  'task.scheduled',
  'task.cancelling',
  'schedule.triggered',
  'schedule.skipped',
  'schedule.missed',
  // G2：定时规则软删除（规则不可恢复；occurrence 历史与任务行保留）。
  'schedule.rule.deleted',
  'schedule.woken',
  'schedule.occurrence.created',
  'schedule.occurrence.transitioned',
  'schedule.occurrence.waiting',
  'verifier.recorded',
  'verifier.human_resolved',
  'completion.proposed',
  'failure.recorded',
  'usage.recorded',
  'circuit.broken',
  'guardrail.config.revised',
  'guardrail.config.applied',
  'model.degraded',
  'provider.capability.declared',
  'authorization.granted',
  'authorization.revoked',
  // 模式切换落事件流，计划批准落事件流（恢复视图与回放都靠它们）。
  'interaction_mode.changed',
  'plan.approved',
  // 提问与解决都落事件流（决策中心、恢复视图与回放都靠它们）。
  'user_question.asked',
  'user_question.resolved',
  // 场景 / 工作区配置变更各一条；策略快照固化（take）与显式应用（apply）分两条——
  // 本包的 take = 「解析 + 固化 + 当前任务生效」合一，同一事务里两条都发（报告已说明映射）。
  'scenario.config.changed',
  'workspace.config.changed',
  'policy.snapshot.taken',
  'policy.applied',
  'evidence_conflict.created',
  'evidence_conflict.resolved',
  // 纠偏案例不是资产状态迁移，单独一条事实事件（不伪装成 state.changed）。
  'memory.asset.state.changed',
  'correction.case.recorded',
  'step.rule_snapshot.recorded',
  'rule.enforcement.evaluated',
  'memory.scope.cross_region_read',
  'memory.experience.declined',
  'data.purge.requested',
  'data.purge.confirmed',
  'data.exported',
  'search.scope.cross_region_read',
  'artifact.version.recorded',
] as const

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number]

// ───────────────────────── payload 读取小工具 ─────────────────────────

function payloadOf(command: DomainCommand): Record<string, unknown> {
  const payload = command.payload ?? {}
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new DomainError('EXIT_INVALID_COMMAND', '命令 payload 必须是对象')
  }
  return payload
}

function requiredText(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是非空字符串`)
  }
  return value
}

function optionalText(value: unknown, what: string): string | undefined {
  if (value === undefined) return undefined
  if (value === null) return undefined
  if (typeof value !== 'string') throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是字符串`)
  return value
}

/**
 * 可选但**给了就必须非空**的文本（P2-13）：显式 id / 引用为空串等于把主键写成 ""，
 * 会制造一条读不回来的幽灵记录；这里在信封之后、handler 之前就拒绝。
 */
function optionalNonEmptyText(value: unknown, what: string): string | undefined {
  const text = optionalText(value, what)
  if (text !== undefined && text.trim().length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 不能是空字符串（可省略）`)
  }
  return text
}

function optionalInteger(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是整数`)
  }
  return value
}

function requiredInteger(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是整数`)
  }
  return value
}

// ───────────────────────── 读取投影 / 摘要 ─────────────────────────

export interface TaskSummary {
  taskId: string
  title: string
  status: TaskStatus
  taskVersion: number
  planVersion: number
  contractVersion: number
  updatedAt: number
  scheduleKind: ScheduleKind | null
  scheduledAt: number | null
  lastTriggerAt: number | null
  pollIntervalMs: number | null
  missedSchedulePolicy: MissedSchedulePolicy | null
  scheduleEnabled: boolean
  cronExpression: string | null
  scheduleTimeZone: string | null
  /** 定时默认路由（不是执行认领）。 */
  scheduleSessionId: string | null
  /** 创建来源 Session（仅 provenance；旧任务可能为空）。 */
  createdSessionId: string | null
  /** 取消宽限期起点（进 CANCELLING 时记，离开即清空）。 */
  cancellingSince: number | null
}

export interface ResolvedWorkspacePolicy {
  workspaceId: string
  scenarioId: string
  scenarioName: string
  scenarioVersion: number
  workspaceVersion: number
  workspaceState: WorkspaceState
  scenarioState: ScenarioState
  builtin: boolean
  /** 工作区目录（惰性创建；任务 `origin_workspace` 取它）。 */
  workdir: string
  memoryScopeId: string
  config: ScenarioConfig
  configHash: string
}

/**
 * 一次渐进披露的结果（`takeApplicableRuleSet` 的返回）。
 * `applicableRuleSetId = null` 表示当前没有适用规则（不落库、不改任务指针）。
 * `lines` 只含精简要求文本（原始案例永不进上下文）。
 */
export interface ApplicableRuleSnapshot {
  taskId: string
  applicableRuleSetId: string | null
  ruleSnapshotId: string | null
  items: ApplicableRuleItem[]
  lines: ApplicableRuleLine[]
  caseRefs: Array<{ correctionId: string; reason: string }>
  preview: MemoryRulePreview
  created: boolean
}

/** enforcement 评估结果（运行时 / 领域测试共用）。 */
export interface RuleEnforcementEvaluationInput {
  enforcementId: string
  outcome: 'PASS' | 'FAIL' | 'ERROR' | 'NOT_RUN'
  evidence?: unknown
}

export interface RuleEnforcementBlock {
  resultId: string
  enforcementId: string
  assetId: string
  stepId: string | null
  outcome: string
  failureAction: string | null
  reason: string
  questionId: string | null
}

/** 纠偏案例的写入输入（`correction.record` 的 camelCase 面）。 */
export interface CorrectionRecordInput {
  correctionId?: string
  taskId?: string
  runId?: string
  stepId?: string
  turnId?: string
  toolCallIds?: string[]
  context?: unknown
  beforeRef?: string
  userInstructionRef: string
  afterRef?: string
  diffRef?: string
  verificationRefs?: string[]
}

/** 三入口统一提议的 camelCase 面（`memory.propose` 的扩展；全部只产 DRAFT）。 */
export interface ProposeMemoryCommandInput {
  assetKind: MemoryAssetKind | string
  content: unknown
  idempotencyKey: string
  sourceRefs?: string[]
  memoryScopeId?: string
  /** 显式 DRAFT scope（global / workspace / project / task）；与 memoryScopeId 互斥。 */
  scope?: string
  supersedes?: string
  createdBy?: string
  enforcements?: MemoryEnforcementInput[]
  assetId?: string
  /** 入口二：完成后的来源任务（必须真实存在且已 COMPLETED）。 */
  taskId?: string
  /** 入口一：来源纠偏案例（必须真实存在；自动进 source_refs / content.source_case_ids）。 */
  correctionId?: string
  /** 入口三：A/B/C 来源任务引用（必须真实存在；自动进 source_refs）。 */
  sourceTaskIds?: string[]
  /** 入口三 / 一：来源案例引用（必须真实存在）。 */
  sourceCaseIds?: string[]
}

/** 日 / 周 / 月维持运行输入。 */
export interface RunMemoryMaintenanceInput {
  kind: MemoryMaintenanceKind | string
  /** 本周期时间（epoch ms）；缺省 `now`。 */
  scheduledFor?: number
  /** 本周期日期键（YYYY-MM-DD，生产由 Watchdog 按 IANA 时区算好传入）。 */
  scheduledDate?: string
  /** Watchdog 来源触发 id（只有 Watchdog 回调给）。 */
  triggerId?: string | null
  /** 显式语义整理结果（只有用户显式触发 + 预算门通过后才会出现）。 */
  semantic?: {
    status: 'COMPLETED' | 'NOT_RUN' | 'BLOCKED'
    summary?: string
    model?: string
    usageId?: string
    memoryCheckId?: string
    reason?: string
  }
}

/** 完成后「固化经验」的用户决定（拒绝也要留痕；不做隐式画像）。 */
export interface ExperienceDecisionInput {
  taskId: string
  declined: boolean
  reason?: string
}

/** 计划修订的操作回执（result 里的形状，便于测试与未来的 AgentLoop 消费）。 */
export interface PlanRevisionReceipt {
  planVersion: number
  basePlanVersion: number
  structural: boolean
  addedStepIds: string[]
  operations: string[]
  replanRequested: boolean
}

/**
 * 任务域门面。**只有它能写任务域的表**：外部拿到 store 也只能调这里的命令方法。
 */
export class TaskDomain {
  private readonly store: EngineStore
  /**
   * 时钟（A2）：**全部时间语义都走它**，测试注入 FakeClock 后零真实 sleep。
   * 默认 `Date.now`，所以 `new TaskDomain(store)` 的既有调用行为完全不变。
   */
  private readonly now: () => number
  /** COMPLETED 门是否激活（见 {@link TaskDomainOptions.requireCompletionProposal}）。 */
  private readonly requireCompletionProposal: boolean
  private readonly notificationOutbox: DomainNotificationOutbox | undefined
  private readonly onWatchdogTriggerCommitted: TaskDomainOptions['onWatchdogTriggerCommitted']
  private readonly workspaceRootFallback: string

  constructor(store: EngineStore, options: TaskDomainOptions = {}) {
    this.store = store
    this.now = options.now ?? Date.now
    this.requireCompletionProposal = options.requireCompletionProposal ?? true
    this.notificationOutbox = options.notificationOutbox
    this.onWatchdogTriggerCommitted = options.onWatchdogTriggerCommitted
    this.workspaceRootFallback = options.workspaceRoot ?? DEFAULT_WORKSPACE_ROOT
  }

  // ───────────────────── 命令入口 ─────────────────────

  private recordWatchdogCompletionTriggers(
    store: EngineStore,
    envelope: unknown,
    result: Record<string, unknown>,
  ): Array<{ triggerId: string; kind: WatchdogTriggerKind; taskId: string | null }> {
    const command = envelope as { type?: unknown; task_id?: unknown }
    const type = typeof command.type === 'string' ? command.type : ''
    let eventType: string | null = null
    if (type === 'task.transition' && String(result.to ?? '').toUpperCase() === 'COMPLETED') {
      eventType = 'task.transitioned'
    } else if (type === 'step.transition' && String(result.to ?? '').toUpperCase() === 'CHECKED') {
      eventType = 'step.transitioned'
    } else if (type === 'schedule.occurrence.transition') {
      const status = String(result.status ?? result.to ?? '').toUpperCase()
      if (status === 'SUCCEEDED' || status === 'FAILED') eventType = 'schedule.occurrence.transitioned'
    }
    if (eventType === null) return []
    const taskId = typeof result.taskId === 'string' && result.taskId.length > 0
      ? result.taskId
      : (typeof command.task_id === 'string' && command.task_id.length > 0 ? command.task_id : null)
    if (taskId === null) return []
    // 当前命令刚写过该类事件；按 id DESC 取到的就是它（不会误用历史事件）。
    const event = latestDomainEventRecord(store, taskId, eventType)
    if (event === undefined) return []
    const sourceEventId = String(event.id)
    const triggerId = watchdogTriggerIdOf('COMPLETION', { sourceEventId })
    const now = this.now()
    const inserted = insertWatchdogTriggerRecordIfAbsent(store, {
      triggerId,
      kind: 'COMPLETION',
      scheduledAt: now,
      sourceEventId,
      taskId,
      status: 'PENDING',
      reportId: null,
      attemptCount: 0,
      version: 1,
      lastError: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
    })
    return inserted ? [{ triggerId, kind: 'COMPLETION', taskId }] : []
  }

  /**
   * 执行一条领域命令。
   *
   * **fail-closed 边界**：`execute()` 是公开入口，命令信封来自模型提议（不可信输入），
   * 所以入口第一步就是信封形状校验——畸形信封（缺 task_id / 类型错 / 未知命令 / payload 不是对象）
   * 一律转成 `DomainError('EXIT_INVALID_COMMAND')` 走同一条拒绝路径，返回 `{ok:false}` 并留痕，
   * **绝不把 TypeError 抛给调用方**（裸信封崩溃 = 命令层失守）。
   *
   * 可判定的拒绝返回 `{ok:false}` 且不抛异常；只有库内数据不可信 / 编程错误才抛
   * （{@link DomainIntegrityError} 等）——这两类边界不得混。
   */
  execute(command: DomainCommand): CommandResult {
    if (this.store.readOnly) throw new Error('只读打开的库不能执行领域命令')
    const envelope: unknown = command
    let occurrenceChanges: DomainOccurrenceChangedFact[] = []
    let watchdogFacts: Array<{ triggerId: string; kind: WatchdogTriggerKind; taskId: string | null }> = []
    let wroteNotification = false
    try {
      validateCommandEnvelope(envelope)
      const result = this.store.transaction((store) => {
        const dispatched = this.dispatch(store, envelope)
        if (this.notificationOutbox !== undefined && dispatched.ok) {
          // 来源事实 → 通知事实；`notification()` 与领域写入同属这个事务（outbox 语义）。
          const batch = collectDomainOutbox(store, envelope as { type: string; task_id?: string | null; payload?: unknown }, dispatched.result)
          for (const fact of batch.notifications) this.notificationOutbox.notification(store, fact)
          if (batch.notifications.length > 0) wroteNotification = true
          occurrenceChanges = batch.occurrences
        }
        if (dispatched.ok) {
          watchdogFacts = this.recordWatchdogCompletionTriggers(store, envelope, dispatched.result)
        }
        return dispatched
      })
      // 提交后：瞬态事件与通知投影。两者都是旁路，失败不得改写已提交的领域结果。
      if (this.notificationOutbox !== undefined) {
        for (const change of occurrenceChanges) {
          try {
            this.notificationOutbox.occurrenceChanged?.(change)
          } catch {
            // 事件是提示；重连以持久表为准。
          }
        }
        if (wroteNotification) {
          try {
            this.notificationOutbox.afterCommit?.()
          } catch {
            // 投影失败保留 GENERATED，下一次 drain / 启动恢复会重试。
          }
        }
      }
      for (const fact of watchdogFacts) {
        try {
          this.onWatchdogTriggerCommitted?.(fact)
        } catch {
          // 触发已提交；重挂失败由下一次 arm / 重启从库重建。
        }
      }
      return result
    } catch (error) {
      if (isDomainError(error)) {
        this.recordRejection(envelope, error)
        return { ok: false, error: { code: error.code, message: error.message } }
      }
      throw error
    }
  }

  private dispatch(store: EngineStore, command: DomainCommand): CommandResult {
    switch (command.type) {
      case 'task.create':
        return this.handleCreateTask(store, command)
      case 'task.transition':
        return this.handleTaskTransition(store, command)
      case 'step.transition':
        return this.handleStepTransition(store, command)
      case 'step.compensation':
        return this.handleStepCompensation(store, command)
      case 'run.start':
        return this.handleRunStart(store, command)
      case 'run.finish':
        return this.handleRunFinish(store, command)
      case 'turn.create':
        return this.handleTurnCreate(store, command)
      case 'turn.finish':
        return this.handleTurnFinish(store, command)
      case 'tool_call.record':
        return this.handleToolCallRecord(store, command)
      case 'tool_call.finish':
        return this.handleToolCallFinish(store, command)
      case 'plan.revise':
        return this.handlePlanRevise(store, command)
      case 'contract.revise':
        return this.handleContractRevise(store, command)
      case 'lease.claim':
        return this.handleLeaseClaim(store, command)
      case 'lease.renew':
        return this.handleLeaseRenew(store, command)
      case 'lease.release':
        return this.handleLeaseRelease(store, command)
      case 'run.force_terminate':
        return this.handleRunForceTerminate(store, command)
      case 'checkpoint.write':
        return this.handleCheckpointWrite(store, command)
      case 'side_effect.intent':
        return this.handleSideEffectIntent(store, command)
      case 'side_effect.sent':
        return this.handleSideEffectSent(store, command)
      case 'side_effect.result':
        return this.handleSideEffectResult(store, command)
      case 'task.schedule':
        return this.handleTaskSchedule(store, command)
      case 'schedule.create':
        return this.handleScheduleCreate(store, command)
      case 'schedule.rearm':
        return this.handleScheduleRearm(store, command)
      case 'schedule.delete':
        return this.handleScheduleDelete(store, command)
      case 'schedule.test':
        return this.handleScheduleTest(store, command)
      case 'schedule.occurrence.transition':
        return this.handleScheduleOccurrenceTransition(store, command)
      case 'schedule.occurrence.wait':
        return this.handleScheduleOccurrenceWait(store, command)
      case 'schedule.occurrence.resume':
        return this.handleScheduleOccurrenceResume(store, command)
      case 'schedule.occurrence.reconcile':
        return this.handleScheduleOccurrenceReconcile(store, command)
      case 'schedule.scan':
        return this.handleScheduleScan(store, command)
      case 'schedule.wake':
        return this.handleScheduleWake(store, command)
      case 'recovery.scan':
        return this.handleRecoveryScan(store, command)
      case 'verifier.result':
        return this.handleVerifierResult(store, command)
      case 'verifier.human_resolve':
        return this.handleVerifierHumanResolve(store, command)
      case 'completion.propose':
        return this.handleCompletionPropose(store, command)
      case 'failure.record':
        return this.handleFailureRecord(store, command)
      case 'usage.record':
        return this.handleUsageRecord(store, command)
      case 'circuit.break':
        return this.handleCircuitBreak(store, command)
      case 'guardrail.config.revise':
        return this.handleGuardrailConfigRevise(store, command)
      case 'guardrail.config.apply':
        return this.handleGuardrailConfigApply(store, command)
      case 'model.degrade':
        return this.handleModelDegrade(store, command)
      case 'provider.capability.declare':
        return this.handleProviderCapabilityDeclare(store, command)
      case 'authorization.grant':
        return this.handleAuthorizationGrant(store, command)
      case 'authorization.revoke':
        return this.handleAuthorizationRevoke(store, command)
      case 'plan.approve':
        return this.handlePlanApprove(store, command)
      case 'mode.change':
        return this.handleModeChange(store, command)
      case 'question.ask':
        return this.handleQuestionAsk(store, command)
      case 'question.answer':
        return this.handleQuestionAnswer(store, command)
      case 'question.cancel':
        return this.handleQuestionCancel(store, command)
      case 'question.resolve_expired':
        return this.handleQuestionResolveExpired(store, command)
      case 'scenario.seed':
        return this.handleScenarioSeed(store, command)
      case 'scenario.create':
        return this.handleScenarioCreate(store, command)
      case 'scenario.update':
        return this.handleScenarioUpdate(store, command)
      case 'workspace.create':
        return this.handleWorkspaceCreate(store, command)
      case 'workspace.update_config':
        return this.handleWorkspaceUpdateConfig(store, command)
      case 'policy.take':
        return this.handlePolicyTake(store, command)
      case 'memory.propose':
        return this.handleMemoryPropose(store, command)
      case 'memory.approve':
        return this.handleMemoryApprove(store, command)
      case 'memory.reject':
        return this.handleMemoryTransitionCommand(store, command, 'REJECTED')
      case 'memory.suspect':
        return this.handleMemoryTransitionCommand(store, command, 'SUSPECT')
      case 'memory.disable':
        return this.handleMemoryTransitionCommand(store, command, 'DISABLED')
      case 'memory.retire':
        return this.handleMemoryTransitionCommand(store, command, 'RETIRED')
      case 'memory.rollback':
        return this.handleMemoryRollback(store, command)
      case 'correction.record':
        return this.handleCorrectionRecord(store, command)
      case 'memory.experience.record':
        return this.handleExperienceDecision(store, command)
      case 'memory.maintenance':
        return this.handleMemoryMaintenance(store, command)
      case 'evidence.conflict.create':
        return this.handleEvidenceConflictCreate(store, command)
      case 'evidence.conflict.resolve':
        return this.handleEvidenceConflictResolve(store, command)
      case 'artifact.version.record':
        return this.handleArtifactVersionRecord(store, command)
      default:
        throw new DomainError('EXIT_INVALID_COMMAND', `未知命令类型 ${JSON.stringify((command as { type: string }).type)}`)
    }
  }

  /**
   * 拒绝留痕（D6）：实体事务已经回滚，这里**单独提交**一条 command.rejected。
   * 入参是 `unknown`：畸形信封也要能留痕，所以快照必须防御性构造（不能假设是合法命令）。
   * 审计写失败不覆盖原始拒绝结论（否则用户会看到一个「莫名成功」的命令）。
   */
  private recordRejection(command: unknown, error: DomainError): void {
    const taskId = commandTaskIdOrEmpty(command)
    const snapshot = commandSnapshot(command)
    try {
      this.store.transaction((store) => {
        appendDomainEventRecord(store, {
          taskId,
          type: 'command.rejected',
          createdAt: this.now(),
          payload: { command: snapshot, error: { code: error.code, message: error.message } },
        })
      })
    } catch {
      // 审计写不进去（例如库忙 / 命令快照无法序列化）只能吞：原拒绝结论已经成立。
    }
  }

  // ───────────────────── 便捷方法（同一命令路径的语法糖） ─────────────────────

  createTaskCommand(input: {
    taskId: string
    title: string
    objective?: string
    contract: TaskContractContent | Record<string, unknown>
    steps?: PlanStepSpec[]
    originWorkspace?: string
    /** A8：终态重开时指向旧任务。 */
    originTaskId?: string
    ruleSnapshotId?: string
    compositionSnapshotId?: string
    policySnapshotId?: string
    interactionMode?: InteractionMode | string
    createdSessionId?: string | null
    scheduleSessionId?: string | null
    taskType?: string
  }): DomainCommand {
    return {
      type: 'task.create',
      task_id: input.taskId,
      expected_task_version: 0,
      payload: {
        title: input.title,
        ...(input.objective === undefined ? {} : { objective: input.objective }),
        contract: input.contract,
        ...(input.steps === undefined ? {} : { steps: input.steps }),
        ...(input.originWorkspace === undefined ? {} : { origin_workspace: input.originWorkspace }),
        ...(input.originTaskId === undefined ? {} : { origin_task_id: input.originTaskId }),
        ...(input.ruleSnapshotId === undefined ? {} : { rule_snapshot_id: input.ruleSnapshotId }),
        ...(input.compositionSnapshotId === undefined ? {} : { composition_snapshot_id: input.compositionSnapshotId }),
        ...(input.policySnapshotId === undefined ? {} : { policy_snapshot_id: input.policySnapshotId }),
        ...(input.interactionMode === undefined ? {} : { interaction_mode: input.interactionMode }),
        ...(input.createdSessionId === undefined ? {} : { created_session_id: input.createdSessionId }),
        ...(input.scheduleSessionId === undefined ? {} : { schedule_session_id: input.scheduleSessionId }),
        ...(input.taskType === undefined ? {} : { task_type: input.taskType }),
      },
    }
  }

  createTask(input: Parameters<TaskDomain['createTaskCommand']>[0]): CommandResult {
    return this.execute(this.createTaskCommand(input))
  }

  transitionTask(
    taskId: string,
    expectedTaskVersion: number,
    to: TaskStatus | string,
    options: { note?: string } = {},
  ): CommandResult {
    return this.execute({
      type: 'task.transition',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { to, ...(options.note === undefined ? {} : { note: options.note }) },
    })
  }

  transitionStep(
    taskId: string,
    expectedTaskVersion: number,
    stepId: string,
    to: StepStatus | string,
    options: {
      note?: string
      summary?: string | null
      artifactPath?: string | null
      humanPrompt?: string | null
      scheduleResumeAt?: number | null
      runId?: string
      /** 来源 Run 的租约持有者；与 `runId` 一起用于证明「这次完成是当前写者做的」。 */
      leaseOwner?: string
    } = {},
  ): CommandResult {
    return this.execute({
      type: 'step.transition',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        step_id: stepId,
        to,
        ...(options.note === undefined ? {} : { note: options.note }),
        ...(options.summary === undefined ? {} : { summary: options.summary }),
        ...(options.artifactPath === undefined ? {} : { artifact_path: options.artifactPath }),
        ...(options.humanPrompt === undefined ? {} : { human_prompt: options.humanPrompt }),
        ...(options.scheduleResumeAt === undefined ? {} : { schedule_resume_at: options.scheduleResumeAt }),
        ...(options.runId === undefined ? {} : { run_id: options.runId }),
        ...(options.leaseOwner === undefined ? {} : { lease_owner: options.leaseOwner }),
      },
    })
  }

  mirrorCompensation(
    taskId: string,
    expectedTaskVersion: number,
    input: { stepId: string; compensatingAction: Record<string, unknown>; note?: string },
  ): CommandResult {
    return this.execute({
      type: 'step.compensation',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        step_id: input.stepId,
        compensating_action: input.compensatingAction,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  startRun(
    taskId: string,
    expectedTaskVersion: number,
    stepId: string,
    options: {
      runId?: string
      note?: string
      retryBasis?: RetryBasisInput
      guardrailConfigVersion?: number
      inFlightEstimateTokens?: number
      occurrenceKey?: string
      claimId?: string
      toolsSnapshotId?: string
      compositionSnapshotId?: string
    } = {},
  ): CommandResult {
    return this.execute({
      type: 'run.start',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        step_id: stepId,
        ...(options.runId === undefined ? {} : { run_id: options.runId }),
        ...(options.note === undefined ? {} : { note: options.note }),
        ...(options.retryBasis === undefined ? {} : { retry_basis: retryBasisPayload(options.retryBasis) }),
        ...(options.guardrailConfigVersion === undefined
          ? {}
          : { guardrail_config_version: options.guardrailConfigVersion }),
        ...(options.inFlightEstimateTokens === undefined
          ? {}
          : { in_flight_estimate_tokens: options.inFlightEstimateTokens }),
        ...(options.occurrenceKey === undefined ? {} : { occurrence_key: options.occurrenceKey }),
        ...(options.claimId === undefined ? {} : { claim_id: options.claimId }),
        ...(options.toolsSnapshotId === undefined ? {} : { tools_snapshot_id: options.toolsSnapshotId }),
        ...(options.compositionSnapshotId === undefined
          ? {}
          : { composition_snapshot_id: options.compositionSnapshotId }),
      },
    })
  }

  finishRun(
    taskId: string,
    expectedTaskVersion: number,
    runId: string,
    status: RunStatus | string,
    options: { error?: string; note?: string; leaseOwner?: string } = {},
  ): CommandResult {
    return this.execute({
      type: 'run.finish',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        run_id: runId,
        status,
        ...(options.error === undefined ? {} : { error: options.error }),
        ...(options.note === undefined ? {} : { note: options.note }),
        ...(options.leaseOwner === undefined ? {} : { lease_owner: options.leaseOwner }),
      },
    })
  }

  recordToolCall(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      runId: string
      name: string
      argsDigest: string
      callId?: string
      idempotencyKey?: string
      usage?: unknown
      leaseOwner?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'tool_call.record',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        run_id: input.runId,
        name: input.name,
        args_digest: input.argsDigest,
        ...(input.callId === undefined ? {} : { call_id: input.callId }),
        ...(input.idempotencyKey === undefined ? {} : { idempotency_key: input.idempotencyKey }),
        ...(input.usage === undefined ? {} : { usage: input.usage }),
        ...(input.leaseOwner === undefined ? {} : { lease_owner: input.leaseOwner }),
      },
    })
  }

  finishToolCall(
    taskId: string,
    expectedTaskVersion: number,
    callId: string,
    status: ToolCallStatus | string,
    options: {
      resultRef?: string
      exitCode?: number
      usage?: unknown
      leaseOwner?: string
      reconciled?: boolean
      /** 对账原因（`reconciled=true` 时必填）。 */
      reconciledReason?: string
      /** 对账发起者标记（可省略；缺省 runtime）。 */
      reconciledBy?: string
    } = {},
  ): CommandResult {
    return this.execute({
      type: 'tool_call.finish',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        call_id: callId,
        status,
        ...(options.resultRef === undefined ? {} : { result_ref: options.resultRef }),
        ...(options.exitCode === undefined ? {} : { exit_code: options.exitCode }),
        ...(options.usage === undefined ? {} : { usage: options.usage }),
        ...(options.leaseOwner === undefined ? {} : { lease_owner: options.leaseOwner }),
        ...(options.reconciled === undefined ? {} : { reconciled: options.reconciled }),
        ...(options.reconciledReason === undefined ? {} : { reconciled_reason: options.reconciledReason }),
        ...(options.reconciledBy === undefined ? {} : { reconciled_by: options.reconciledBy }),
      },
    })
  }

  recordExternalToolCall(input: {
    sessionId: string
    name: string
    argsDigest: string
    callId?: string
    idempotencyKey?: string
  }): CommandResult {
    return this.execute({
      type: 'tool_call.record',
      task_id: null,
      expected_task_version: 0,
      payload: {
        session_id: input.sessionId,
        name: input.name,
        args_digest: input.argsDigest,
        ...(input.callId === undefined ? {} : { call_id: input.callId }),
        ...(input.idempotencyKey === undefined ? {} : { idempotency_key: input.idempotencyKey }),
      },
    })
  }

  finishExternalToolCall(
    callId: string,
    status: ToolCallStatus | string,
    options: {
      resultRef?: string
      exitCode?: number
      reconciled?: boolean
      reconciledReason?: string
      reconciledBy?: string
    } = {},
  ): CommandResult {
    return this.execute({
      type: 'tool_call.finish',
      task_id: null,
      expected_task_version: 0,
      payload: {
        call_id: callId,
        status,
        ...(options.resultRef === undefined ? {} : { result_ref: options.resultRef }),
        ...(options.exitCode === undefined ? {} : { exit_code: options.exitCode }),
        ...(options.reconciled === undefined ? {} : { reconciled: options.reconciled }),
        ...(options.reconciledReason === undefined ? {} : { reconciled_reason: options.reconciledReason }),
        ...(options.reconciledBy === undefined ? {} : { reconciled_by: options.reconciledBy }),
      },
    })
  }

  createTurn(
    taskId: string | null,
    expectedTaskVersion: number,
    input: { turnId?: string; inputRef: string; occurrenceKey?: string; claimId?: string },
  ): CommandResult {
    return this.execute({
      type: 'turn.create',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        input_ref: input.inputRef,
        ...(input.turnId === undefined ? {} : { turn_id: input.turnId }),
        ...(input.occurrenceKey === undefined ? {} : { occurrence_key: input.occurrenceKey }),
        ...(input.claimId === undefined ? {} : { claim_id: input.claimId }),
      },
    })
  }

  finishTurn(
    taskId: string | null,
    expectedTaskVersion: number,
    turnId: string,
    finishReason: string,
  ): CommandResult {
    return this.execute({
      type: 'turn.finish',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { turn_id: turnId, finish_reason: finishReason },
    })
  }

  revisePlan(
    taskId: string,
    expectedTaskVersion: number,
    basePlanVersion: number,
    operations: PlanOperation[],
    input: { reason: string; idempotencyKey: string },
  ): CommandResult {
    return this.execute({
      type: 'plan.revise',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      base_plan_version: basePlanVersion,
      idempotency_key: input.idempotencyKey,
      payload: {
        base_plan_version: basePlanVersion,
        reason: input.reason,
        operations,
        idempotency_key: input.idempotencyKey,
      },
    })
  }

  reviseContract(
    taskId: string,
    expectedTaskVersion: number,
    contract: TaskContractContent | Record<string, unknown>,
    reason?: string,
  ): CommandResult {
    return this.execute({
      type: 'contract.revise',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { contract, ...(reason === undefined ? {} : { reason }) },
    })
  }


  claimLease(
    taskId: string,
    expectedTaskVersion: number,
    input: { runId: string; owner: string; ttlMs: number },
  ): CommandResult {
    return this.execute({
      type: 'lease.claim',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { run_id: input.runId, owner: input.owner, ttl_ms: input.ttlMs },
    })
  }

  renewLease(
    taskId: string,
    expectedTaskVersion: number,
    input: { runId: string; owner: string; ttlMs?: number },
  ): CommandResult {
    return this.execute({
      type: 'lease.renew',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        run_id: input.runId,
        owner: input.owner,
        ...(input.ttlMs === undefined ? {} : { ttl_ms: input.ttlMs }),
      },
    })
  }

  releaseLease(
    taskId: string,
    expectedTaskVersion: number,
    input: { runId: string; owner: string },
  ): CommandResult {
    return this.execute({
      type: 'lease.release',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { run_id: input.runId, owner: input.owner },
    })
  }

  forceTerminateRun(
    taskId: string,
    expectedTaskVersion: number,
    input: { runId: string; note?: string },
  ): CommandResult {
    return this.execute({
      type: 'run.force_terminate',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { run_id: input.runId, ...(input.note === undefined ? {} : { note: input.note }) },
    })
  }

  writeCheckpoint(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      runId: string
      leaseOwner?: string
      stepId?: string
      cursor: Record<string, unknown>
      artifactManifest: Record<string, unknown>
      verifierEvidence?: Record<string, unknown>
      note?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'checkpoint.write',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        run_id: input.runId,
        cursor: input.cursor,
        artifact_manifest: input.artifactManifest,
        ...(input.leaseOwner === undefined ? {} : { lease_owner: input.leaseOwner }),
        ...(input.stepId === undefined ? {} : { step_id: input.stepId }),
        ...(input.verifierEvidence === undefined ? {} : { verifier_evidence: input.verifierEvidence }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  declareSideEffect(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      stepId: string
      operation: string
      argsDigest: string
      runId?: string
      leaseOwner?: string
      idempotencyKey?: string
      evidence?: Record<string, unknown>
    },
  ): CommandResult {
    return this.execute({
      type: 'side_effect.intent',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        step_id: input.stepId,
        operation: input.operation,
        args_digest: input.argsDigest,
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.leaseOwner === undefined ? {} : { lease_owner: input.leaseOwner }),
        ...(input.idempotencyKey === undefined ? {} : { idempotency_key: input.idempotencyKey }),
        ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      },
    })
  }

  markSideEffectSent(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      intentId?: string
      idempotencyKey?: string
      externalRequestId?: string
      leaseOwner?: string
      reconciled?: boolean
    },
  ): CommandResult {
    return this.execute({
      type: 'side_effect.sent',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        ...(input.intentId === undefined ? {} : { intent_id: input.intentId }),
        ...(input.idempotencyKey === undefined ? {} : { idempotency_key: input.idempotencyKey }),
        ...(input.externalRequestId === undefined ? {} : { external_request_id: input.externalRequestId }),
        ...(input.leaseOwner === undefined ? {} : { lease_owner: input.leaseOwner }),
        ...(input.reconciled === undefined ? {} : { reconciled: input.reconciled }),
      },
    })
  }

  recordSideEffectResult(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      status: SideEffectStatus | string
      intentId?: string
      idempotencyKey?: string
      externalResultRef?: string
      evidence?: Record<string, unknown>
    },
  ): CommandResult {
    return this.execute({
      type: 'side_effect.result',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        status: input.status,
        ...(input.intentId === undefined ? {} : { intent_id: input.intentId }),
        ...(input.idempotencyKey === undefined ? {} : { idempotency_key: input.idempotencyKey }),
        ...(input.externalResultRef === undefined ? {} : { external_result_ref: input.externalResultRef }),
        ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
      },
    })
  }

  setTaskSchedule(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      scheduleKind: ScheduleKind | null
      scheduledAt?: number
      pollIntervalMs?: number
      missedSchedulePolicy?: MissedSchedulePolicy
      cronExpression?: string | null
      scheduleTimeZone?: string | null
      scheduleSessionId?: string | null
      scheduleEnabled?: boolean
    },
  ): CommandResult {
    return this.execute({
      type: 'task.schedule',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        schedule_kind: input.scheduleKind,
        ...(input.scheduledAt === undefined ? {} : { scheduled_at: input.scheduledAt }),
        ...(input.pollIntervalMs === undefined ? {} : { poll_interval_ms: input.pollIntervalMs }),
        ...(input.missedSchedulePolicy === undefined
          ? {}
          : { missed_schedule_policy: input.missedSchedulePolicy }),
        ...(input.cronExpression === undefined ? {} : { cron_expression: input.cronExpression }),
        ...(input.scheduleTimeZone === undefined ? {} : { schedule_time_zone: input.scheduleTimeZone }),
        ...(input.scheduleSessionId === undefined ? {} : { schedule_session_id: input.scheduleSessionId }),
        ...(input.scheduleEnabled === undefined ? {} : { schedule_enabled: input.scheduleEnabled }),
      },
    })
  }

  /**
   * 调度专用建链（冻结契约 §2.3）：独立 `sched-<uuid>` Task，**零可执行初始 Step**，
   * 同事务走完 PENDING → RUNNING → SCHEDULED_ONCE / SCHEDULED_POLL（无 Run / ToolCall）。
   *
   * 为什么不用 `task.create`：通用建链会造隐式 `step-1`，让它出现在用户计划里 =
   * 一个永远不执行的死步骤；occurrence 专用 Step 归 T02，在每次触发时新建。
   */
  scheduleTaskCreate(input: {
    taskId: string
    title: string
    objective?: string
    contract: TaskContractContent | Record<string, unknown>
    scheduleKind: ScheduleKind | string
    scheduledAt?: number
    pollIntervalMs?: number
    cronExpression?: string
    scheduleTimeZone?: string
    missedSchedulePolicy?: MissedSchedulePolicy
    scheduleEnabled?: boolean
    /** 显式选择（可 null）：创建来源 Session 只做 provenance；路由不是永久认领。 */
    createdSessionId?: string | null
    scheduleSessionId: string | null
    originWorkspace?: string
    ruleSnapshotId?: string
    compositionSnapshotId?: string
    policySnapshotId?: string
    interactionMode?: InteractionMode | string
  }): CommandResult {
    return this.execute({
      type: 'schedule.create',
      task_id: input.taskId,
      expected_task_version: 0,
      payload: {
        title: input.title,
        ...(input.objective === undefined ? {} : { objective: input.objective }),
        contract: input.contract,
        schedule_kind: input.scheduleKind,
        ...(input.scheduledAt === undefined ? {} : { scheduled_at: input.scheduledAt }),
        ...(input.pollIntervalMs === undefined ? {} : { poll_interval_ms: input.pollIntervalMs }),
        ...(input.cronExpression === undefined ? {} : { cron_expression: input.cronExpression }),
        ...(input.scheduleTimeZone === undefined ? {} : { schedule_time_zone: input.scheduleTimeZone }),
        ...(input.missedSchedulePolicy === undefined
          ? {}
          : { missed_schedule_policy: input.missedSchedulePolicy }),
        ...(input.scheduleEnabled === undefined ? {} : { schedule_enabled: input.scheduleEnabled }),
        ...(input.createdSessionId === undefined ? {} : { created_session_id: input.createdSessionId }),
        schedule_session_id: input.scheduleSessionId,
        ...(input.originWorkspace === undefined ? {} : { origin_workspace: input.originWorkspace }),
        ...(input.ruleSnapshotId === undefined ? {} : { rule_snapshot_id: input.ruleSnapshotId }),
        ...(input.compositionSnapshotId === undefined ? {} : { composition_snapshot_id: input.compositionSnapshotId }),
        ...(input.policySnapshotId === undefined ? {} : { policy_snapshot_id: input.policySnapshotId }),
        ...(input.interactionMode === undefined ? {} : { interaction_mode: input.interactionMode }),
      },
    })
  }

  /**
   * G2（2026-11-08 用户批准）：定时规则软删除。
   *
   * 语义（不是物理删行）：清空规则身份 + 关调度开关，任务行与 occurrence 历史保留；
   * 任务进入 CANCELLED 终态（或在途 Run 未结束时先 CANCELLING，等结算后由运行时收敛）。
   * 已暂停 / occurrence UNKNOWN 状态也可删；在途 occurrence 不中断，只不再产生新 occurrence。
   */
  scheduleTaskDelete(input: { taskId: string; expectedTaskVersion: number }): CommandResult {
    return this.execute({
      type: 'schedule.delete',
      task_id: input.taskId,
      expected_task_version: input.expectedTaskVersion,
      payload: {},
    })
  }

  /**
   * 内部 rearm（冻结契约 §4.2）：**没有 active Run / lease** 时，按当前规则重算 next，
   * 复用 `task.transition` 的同一白名单 / 完成门 / 写者，在一个领域事务里原子写
   * 状态 + next + enabled + 规则身份。
   *
   * 不传规则字段时按库内现有规则重算：
   * - CRON：严格晚于 `now` 的下一次（已提交 UTC 不按表达式重放）；
   * - POLL：从当前 next 起推进到未来（缺 next 时用 now + interval）；
   * - ONCE：必须显式给 `scheduledAt`（过期的一次性不能猜）。
   */
  rearmSchedule(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      to?: TaskStatus | string
      scheduleKind?: ScheduleKind | string
      scheduledAt?: number
      pollIntervalMs?: number
      cronExpression?: string
      scheduleTimeZone?: string
      missedSchedulePolicy?: MissedSchedulePolicy
      scheduleEnabled?: boolean
      scheduleSessionId?: string | null
      note?: string
    } = {},
  ): CommandResult {
    return this.execute({
      type: 'schedule.rearm',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(input.scheduleKind === undefined ? {} : { schedule_kind: input.scheduleKind }),
        ...(input.scheduledAt === undefined ? {} : { scheduled_at: input.scheduledAt }),
        ...(input.pollIntervalMs === undefined ? {} : { poll_interval_ms: input.pollIntervalMs }),
        ...(input.cronExpression === undefined ? {} : { cron_expression: input.cronExpression }),
        ...(input.scheduleTimeZone === undefined ? {} : { schedule_time_zone: input.scheduleTimeZone }),
        ...(input.missedSchedulePolicy === undefined
          ? {}
          : { missed_schedule_policy: input.missedSchedulePolicy }),
        ...(input.scheduleEnabled === undefined ? {} : { schedule_enabled: input.scheduleEnabled }),
        ...(input.scheduleSessionId === undefined ? {} : { schedule_session_id: input.scheduleSessionId }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** 跨任务扫描：`task_id=null` + `expected_task_version=0`（不是单任务命令）。 */
  scanSchedule(options: { graceMs?: number; dryRun?: boolean } = {}): CommandResult {
    return this.execute({
      type: 'schedule.scan',
      task_id: null,
      expected_task_version: 0,
      payload: {
        ...(options.graceMs === undefined ? {} : { grace_ms: options.graceMs }),
        ...(options.dryRun === undefined ? {} : { dry_run: options.dryRun }),
      },
    })
  }

  wakeSchedule(
    taskId: string,
    expectedTaskVersion: number,
    input: { kind: ScheduleKind; scheduledAt: number; action: 'TRIGGER' | 'SKIP' | 'ASK' },
  ): CommandResult {
    return this.execute({
      type: 'schedule.wake',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        idempotency_key: scheduleWakeKeyOf(taskId, input.kind, input.scheduledAt),
        kind: input.kind,
        scheduled_at: input.scheduledAt,
        action: input.action,
      },
    })
  }

  scheduleTest(
    taskId: string,
    expectedTaskVersion: number,
    input: { commandId: string; routeSessionId?: string | null },
  ): CommandResult {
    return this.execute({
      type: 'schedule.test',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        command_id: input.commandId,
        ...(input.routeSessionId === undefined ? {} : { route_session_id: input.routeSessionId }),
      },
    })
  }

  /**
   * occurrence 状态迁移（唯一写者）：执行 / 结算 / 等待人工 / UNKNOWN 都走这里。
   *
   * `to = SUCCEEDED` 只表示本次 occurrence 的模型轮 / 工具 / 声明验证已结算；
   * 是否 COMPLETE Task 由调用方另走既有完成门（ONCE）——本命令不做任务完成判定。
   */
  transitionScheduleOccurrence(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      occurrenceKey: string
      expectedOccurrenceVersion: number
      to: OccurrenceStatus | string
      runId?: string
      executedSessionId?: string | null
      error?: string | null
      failureKind?: 'ROUTE' | 'EXECUTION' | 'UNRETRYABLE'
      note?: string
      claimId?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'schedule.occurrence.transition',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        occurrence_key: input.occurrenceKey,
        expected_occurrence_version: input.expectedOccurrenceVersion,
        to: input.to,
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.executedSessionId === undefined ? {} : { executed_session_id: input.executedSessionId }),
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.failureKind === undefined ? {} : { failure_kind: input.failureKind }),
        ...(input.note === undefined ? {} : { note: input.note }),
        ...(input.claimId === undefined ? {} : { claim_id: input.claimId }),
      },
    })
  }

  /**
   * 路由 Session 忙导致 occurrence 等待：**ACCEPTED 不变**，只持久化等待原因
   * （`last_error=SESSION_BUSY`）。同一 occurrence 已记录过同一原因时返回 `changed:false`，
   * 不重复写库 / 不发第二条通知。不改变 Task 状态、enabled、occupancy 规则。
   */
  markScheduleOccurrenceWaiting(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      occurrenceKey: string
      expectedOccurrenceVersion: number
      reason?: 'SESSION_BUSY' | string
    },
  ): CommandResult {
    return this.execute({
      type: 'schedule.occurrence.wait',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        occurrence_key: input.occurrenceKey,
        expected_occurrence_version: input.expectedOccurrenceVersion,
        reason: input.reason ?? 'SESSION_BUSY',
      },
    })
  }

  /** WAITING_HUMAN 的来源解决后，显式恢复**同一 occurrence / Step**（不产生新历史）。 */
  resumeScheduleOccurrence(
    taskId: string,
    expectedTaskVersion: number,
    input: { occurrenceKey: string; expectedOccurrenceVersion: number; note?: string },
  ): CommandResult {
    return this.execute({
      type: 'schedule.occurrence.resume',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        occurrence_key: input.occurrenceKey,
        expected_occurrence_version: input.expectedOccurrenceVersion,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** UNKNOWN 对账：只有证据支持才允许 `RESUME`；`ABANDON` 放弃本次 occurrence。 */
  reconcileScheduleOccurrence(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      occurrenceKey: string
      expectedOccurrenceVersion: number
      decision: 'RESUME' | 'ABANDON' | string
      evidence: Record<string, unknown>
      note?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'schedule.occurrence.reconcile',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        occurrence_key: input.occurrenceKey,
        expected_occurrence_version: input.expectedOccurrenceVersion,
        decision: input.decision,
        evidence: input.evidence,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** occurrence 历史读面（某任务 / 某状态，稳定排序）。 */
  listScheduleOccurrences(filter: { taskId?: string; status?: string; limit?: number } = {}): ScheduleOccurrenceRecord[] {
    const history = filter.taskId !== undefined && filter.status === undefined
    return listScheduleOccurrenceRecords(this.store, filter, history ? 'history' : 'execution')
  }

  /** 单条 occurrence（恢复 / 对账的持久事实入口）。 */
  getScheduleOccurrence(occurrenceKey: string): ScheduleOccurrenceRecord | undefined {
    return getScheduleOccurrenceRecord(this.store, occurrenceKey)
  }

  /** 该任务是否已有任何 occurrence（旧调度器 compensate 必须跳过这类任务）。 */
  hasScheduleOccurrence(taskId: string): boolean {
    return listScheduleOccurrenceRecords(this.store, { taskId, limit: 1 }).length > 0
  }


  /** 获取 / 复用执行占用。运行时的隐式 SESSION 与显式 MANUAL / SCHEDULED 都走这一条。 */
  acquireClaim(input: AcquireClaimInput): ClaimMutationResult {
    return acquireTaskClaim(this.store, { ...input, now: input.now ?? this.now() })
  }

  /** claim authority 判定（总线 / 运行时共用；执行写入无 claim 一律拒绝）。 */
  authorizeClaim(input: ClaimAuthorityInput) {
    return authorizeTaskWrite(this.store, input)
  }

  heartbeatClaim(input: HeartbeatClaimInput) {
    return heartbeatTaskClaim(this.store, { ...input, now: input.now ?? this.now() })
  }

  releaseClaim(input: ReleaseClaimInput) {
    return releaseTaskClaim(this.store, { ...input, now: input.now ?? this.now() })
  }

  upgradeClaim(claimId: string, kind: TaskClaimKind, expectedVersion: number) {
    return upgradeClaimKind(this.store, claimId, kind, expectedVersion, this.now())
  }

  /** RECONCILE_REQUIRED 的唯一出口；RESUME 的 Run 由调用方先创建并在同一外层事务里绑定。 */
  reconcileClaim(input: ReconcileClaimInput) {
    return reconcileTaskClaim(this.store, { ...input, now: input.now ?? this.now() })
  }

  /** 启动恢复：孤儿 ACTIVE → EXPIRED_SAFE / RECONCILE_REQUIRED（先于 occurrence / generic recovery）。 */
  recoverClaims(input: { now?: number; instanceId?: string } = {}): ClaimRecoveryReport {
    return recoverTaskClaims(this.store, { ...input, now: input.now ?? this.now() })
  }

  getTaskClaim(claimId: string) {
    return getClaim(this.store, claimId)
  }

  listTaskClaims(filter: { taskId?: string; sessionId?: string; status?: string | readonly string[]; limit?: number } = {}) {
    return listClaims(this.store, filter)
  }

  occupyingClaim(taskId: string) {
    return occupyingClaimOf(this.store, taskId)
  }

  activeClaimForSession(sessionId: string) {
    return activeClaimOfSession(this.store, sessionId)
  }

  /**
   * 对账 RESUME 的原子入口：创建新 Run（绑定 claim）→ 把 claim 转移给 actor。
   *
   * 外层 `store.transaction` 让「Run 行 + run.started 事件 + claim 转移」同一次提交；
   * 内层领域命令复用既有 `startRun`（不复制状态机）。任何一步失败整体回滚，
   * 不会留下「claim 已转移但 Run 不存在」或「Run 已建但 claim 未转移」的半截状态。
   */
  resumeClaimWithNewRun(input: {
    claimId: string
    actorSessionId: string
    instanceId: string
    stepId: string
    expectedClaimVersion?: number
    evidence?: Record<string, unknown>
    ttlMs?: number
  }): { ok: true; claim: ReturnType<typeof reconcileTaskClaim>; runId: string } | { ok: false; error: { code: string; message: string } } {
    try {
      return this.store.transaction(() => {
        const claim = getClaim(this.store, input.claimId)
        if (claim === undefined) return { ok: false as const, error: { code: 'task/claim-not-found', message: `claim 不存在：${input.claimId}` } }
        const task = getTaskRecord(this.store, claim.taskId)
        if (task === undefined) return { ok: false as const, error: { code: 'EXIT_NOT_FOUND', message: `任务不存在：${claim.taskId}` } }
        const started = this.startRun(task.id, task.taskVersion, input.stepId, {
          claimId: input.claimId,
          note: '对账 RESUME：认领转移并创建新 Run（不重放旧 Run）',
        })
        if (!started.ok) return { ok: false as const, error: started.error }
        const runId = String(started.result.runId ?? '')
        const reconciled = reconcileTaskClaim(this.store, {
          claimId: input.claimId,
          actorSessionId: input.actorSessionId,
          instanceId: input.instanceId,
          decision: 'RESUME',
          newRunId: runId,
          evidence: input.evidence ?? { decision: 'RESUME' },
          ...(input.expectedClaimVersion === undefined ? {} : { expectedVersion: input.expectedClaimVersion }),
          ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
          now: this.now(),
        })
        return { ok: true as const, claim: reconciled, runId }
      })
    } catch (error) {
      if (error instanceof Error && 'code' in error) {
        return { ok: false, error: { code: String((error as { code: unknown }).code), message: error.message } }
      }
      throw error
    }
  }

  listScheduledTasks(): TaskRecord[] {
    return listTaskRecords(this.store, this.scanLimit).filter((task) => {
      if (task.scheduleEnabled === false) return false
      const status = readTaskStatus(task.status)
      return status === 'SCHEDULED_POLL' || status === 'SCHEDULED_ONCE'
    })
  }

  listRunningTasks(): TaskRecord[] {
    return listTaskRecords(this.store, this.scanLimit).filter((task) => readTaskStatus(task.status) === 'RUNNING')
  }

  latestEvent(taskId: string, type: string): DomainEventRecord | undefined {
    return latestDomainEventRecord(this.store, taskId, type)
  }

  /** 跨任务扫描：崩溃协调 + 取消超期报告。 */
  scanRecovery(options: { cancellationGraceMs?: number; dryRun?: boolean } = {}): CommandResult {
    return this.execute({
      type: 'recovery.scan',
      task_id: null,
      expected_task_version: 0,
      payload: {
        ...(options.cancellationGraceMs === undefined
          ? {}
          : { cancellation_grace_ms: options.cancellationGraceMs }),
        ...(options.dryRun === undefined ? {} : { dry_run: options.dryRun }),
      },
    })
  }


  recordVerifierResult(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      stepId: string
      verifierType: VerifierType | string
      verifierVersion: string
      inputHash: string
      status: string
      evidence: Record<string, unknown>
      runId?: string
      leaseOwner?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'verifier.result',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        step_id: input.stepId,
        verifier_type: input.verifierType,
        verifier_version: input.verifierVersion,
        input_hash: input.inputHash,
        status: input.status,
        evidence: input.evidence,
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.leaseOwner === undefined ? {} : { lease_owner: input.leaseOwner }),
      },
    })
  }

  /** 人工核验决断：把一条 PENDING_HUMAN 记录**一次性**原位闭合（A5）。 */
  resolveHumanVerification(
    taskId: string,
    expectedTaskVersion: number,
    input: { resultId: string; decision: 'PASS' | 'FAIL' | string; user?: string; note?: string },
  ): CommandResult {
    return this.execute({
      type: 'verifier.human_resolve',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        result_id: input.resultId,
        decision: input.decision,
        ...(input.user === undefined ? {} : { user: input.user }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** 完成提议：逐验收项 MET 证据 + 残余风险；必须与当前契约版本的验收项**精确覆盖**。 */
  proposeCompletion(
    taskId: string,
    expectedTaskVersion: number,
    input: { items: CompletionItemInput[]; residualRisks?: string[]; note?: string },
  ): CommandResult {
    return this.execute({
      type: 'completion.propose',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        items: input.items.map((item) => ({
          acceptance: item.acceptance,
          status: item.status,
          evidence_refs: item.evidenceRefs ?? [],
        })),
        ...(input.residualRisks === undefined ? {} : { residual_risks: input.residualRisks }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** 失败分类记录（七类之一 + 「相对上次改了什么」）。 */
  recordFailure(
    taskId: string,
    expectedTaskVersion: number,
    input: {
      category: FailureCategory | string
      changeNote: string
      stepId?: string
      runId?: string
      attempt?: number
      expectedNewInfo?: string
      note?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'failure.record',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        category: input.category,
        change_note: input.changeNote,
        ...(input.stepId === undefined ? {} : { step_id: input.stepId }),
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.attempt === undefined ? {} : { attempt: input.attempt }),
        ...(input.expectedNewInfo === undefined ? {} : { expected_new_info: input.expectedNewInfo }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }


  /**
   * 记一次 API 调用的用量（原始 Provider 形状；归一化在域内单源完成）。
   * 终态任务也收（usage 迟到是常态），只记账不转移状态。
   */
  recordUsage(taskId: string, expectedTaskVersion: number, input: UsageRecordInput): CommandResult {
    return this.execute({
      type: 'usage.record',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        provider_id: input.providerId,
        model_id: input.modelId,
        usage: input.usage,
        cost_reporting: input.costReporting,
        ...(input.turnId === undefined ? {} : { turn_id: input.turnId }),
        ...(input.toolCallId === undefined ? {} : { tool_call_id: input.toolCallId }),
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.leaseOwner === undefined ? {} : { lease_owner: input.leaseOwner }),
        ...(input.sessionId === undefined ? {} : { session_id: input.sessionId }),
      },
    })
  }

  recordArtifactVersion(taskId: string, expectedTaskVersion: number, input: ArtifactVersionRecordInput): CommandResult {
    return this.execute({
      type: 'artifact.version.record',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        path: input.path,
        kind: input.kind,
        ...(input.runId === undefined || input.runId === null ? {} : { run_id: input.runId }),
        ...(input.rendererVersion === undefined || input.rendererVersion === null
          ? {}
          : { renderer_version: input.rendererVersion }),
        ...(input.sha256 === undefined ? {} : { sha256: input.sha256 }),
        ...(input.bytes === undefined ? {} : { bytes: input.bytes }),
        ...(input.supersedes === undefined || input.supersedes === null ? {} : { supersedes: input.supersedes }),
      },
    })
  }

  recordSessionUsage(input: Omit<UsageRecordInput, 'runId' | 'leaseOwner'> & { sessionId: string }): CommandResult {
    return this.execute({
      type: 'usage.record',
      task_id: null,
      expected_task_version: 0,
      payload: {
        provider_id: input.providerId,
        model_id: input.modelId,
        usage: input.usage,
        cost_reporting: input.costReporting,
        session_id: input.sessionId,
        ...(input.turnId === undefined ? {} : { turn_id: input.turnId }),
        ...(input.toolCallId === undefined ? {} : { tool_call_id: input.toolCallId }),
      },
    })
  }

  recordWatchdogUsage(input: {
    watchdogCallId: string
    providerId: string
    modelId: string
    usage: unknown
    costReporting: string
  }): { usageId: number; mark: string; inputTokens: number; outputTokens: number } {
    const watchdogCallId = requiredText(input.watchdogCallId, 'watchdogCallId')
    const providerId = requiredText(input.providerId, 'providerId')
    const modelId = requiredText(input.modelId, 'modelId')
    const costReporting = String(input.costReporting).toLowerCase() as UsageMark
    if (costReporting !== 'exact' && costReporting !== 'estimated' && costReporting !== 'unavailable') {
      throw new DomainError('EXIT_INVALID_COMMAND', 'watchdog usage 的 cost_reporting 必须是 exact / estimated / unavailable')
    }
    assertRawUsageSane(input.usage)
    const normalized = normalizeUsage(input.usage, costReporting)
    const now = this.now()
    return this.store.transaction((store) => {
      const usageId = insertUsageLedgerRecord(store, {
        taskId: null,
        // 保留字：Watchdog 不是用户 Session，也不创建内部 Session 行。
        sessionId: '__watchdog__',
        runId: null,
        turnId: null,
        toolCallId: null,
        watchdogCallId,
        providerId,
        modelId,
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
        cachedTokens: normalized.cached_tokens,
        reasoningTokens: normalized.reasoning_tokens,
        extras: Object.keys(normalized.provider_extras).length === 0 ? null : normalized.provider_extras,
        mark: normalized.mark,
        createdAt: now,
      })
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'usage.recorded',
        createdAt: now,
        payload: {
          usage_id: usageId,
          session_id: '__watchdog__',
          watchdog_call_id: watchdogCallId,
          source: 'watchdog',
          provider_id: providerId,
          model_id: modelId,
          input_tokens: normalized.input_tokens,
          output_tokens: normalized.output_tokens,
          cached_tokens: normalized.cached_tokens,
          reasoning_tokens: normalized.reasoning_tokens,
          mark: normalized.mark,
          cost_reporting: costReporting,
        },
      })
      return {
        usageId,
        mark: normalized.mark,
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
      }
    })
  }

  recordDirectSessionUsage(input: {
    sessionId: string
    turnId?: string | null
    providerId: string
    modelId: string
    usage: unknown
    costReporting: string
    extras?: Record<string, unknown>
  }): { usageId: number; mark: string; inputTokens: number; outputTokens: number } {
    const sessionId = requiredText(input.sessionId, 'sessionId')
    const providerId = requiredText(input.providerId, 'providerId')
    const modelId = requiredText(input.modelId, 'modelId')
    const costReporting = String(input.costReporting).toLowerCase() as UsageMark
    if (costReporting !== 'exact' && costReporting !== 'estimated' && costReporting !== 'unavailable') {
      throw new DomainError('EXIT_INVALID_COMMAND', 'assistant usage 的 cost_reporting 必须是 exact / estimated / unavailable')
    }
    assertRawUsageSane(input.usage)
    const normalized = normalizeUsage(input.usage, costReporting)
    const mergedExtras = input.extras === undefined
      ? normalized.provider_extras
      : { ...normalized.provider_extras, ...input.extras }
    const now = this.now()
    return this.store.transaction((store) => {
      const usageId = insertUsageLedgerRecord(store, {
        taskId: null,
        sessionId,
        runId: null,
        turnId: input.turnId ?? null,
        toolCallId: null,
        providerId,
        modelId,
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
        cachedTokens: normalized.cached_tokens,
        reasoningTokens: normalized.reasoning_tokens,
        extras: Object.keys(mergedExtras).length === 0 ? null : mergedExtras,
        mark: normalized.mark,
        createdAt: now,
      })
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'usage.recorded',
        createdAt: now,
        payload: {
          usage_id: usageId,
          session_id: sessionId,
          source: 'assistant',
          provider_id: providerId,
          model_id: modelId,
          input_tokens: normalized.input_tokens,
          output_tokens: normalized.output_tokens,
          cached_tokens: normalized.cached_tokens,
          reasoning_tokens: normalized.reasoning_tokens,
          mark: normalized.mark,
          cost_reporting: costReporting,
        },
      })
      return {
        usageId,
        mark: normalized.mark,
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
      }
    })
  }

  /** Watchdog 深读前的全局预算判定（不含 in-flight 预估；不写断路 / 不改 Task）。 */
  watchdogBudgetVerdict(): ReturnType<typeof evaluateGlobalBudget> {
    const latest = resolveLatestGuardrailConfig(this.store)
    const usageByModel = sumUsageByModelRecords(this.store).map(toUsageSumByModel)
    const costEstimate = estimateCost(usageByModel, latest.config.prices)
    return evaluateGlobalBudget({
      tokensByModel: usageByModel,
      costUsd: costEstimate.usd,
      costCoverage: costEstimate.coverage,
      inFlightTokens: 0,
      config: latest.config,
    })
  }

  /** 运行时报断路（速率窗 / 工具连败超线后上报；域层验状态并转 WAITING_HUMAN）。 */
  breakCircuit(taskId: string, expectedTaskVersion: number, input: CircuitBreakInput): CommandResult {
    return this.execute({
      type: 'circuit.break',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        kind: input.kind,
        evidence: input.evidence,
        ...(input.configVersion === undefined ? {} : { config_version: input.configVersion }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** 保存一版新护栏配置（引擎级命令：全局配置不属于任何单任务）。 */
  reviseGuardrailConfig(input: { config: unknown; note?: string }): CommandResult {
    return this.execute({
      type: 'guardrail.config.revise',
      task_id: null,
      expected_task_version: 0,
      payload: { config: input.config, ...(input.note === undefined ? {} : { note: input.note }) },
    })
  }

  /** 把任务指针显式指到某版配置（缺省 = latest）；**不碰活跃 Run 的快照**（§7.5）。 */
  applyGuardrailConfig(taskId: string, expectedTaskVersion: number, version?: number): CommandResult {
    return this.execute({
      type: 'guardrail.config.apply',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: version === undefined ? {} : { version },
    })
  }

  /** 降级留痕（只记录 from→to + 原因；终止 / 接续用既有命令，D13）。 */
  recordModelDegradation(
    taskId: string,
    expectedTaskVersion: number,
    input: ModelDegradationInput,
  ): CommandResult {
    return this.execute({
      type: 'model.degrade',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        from_provider: input.fromProvider,
        from_model: input.fromModel,
        to_provider: input.toProvider,
        to_model: input.toModel,
        reason_code: input.reasonCode,
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** 声明 Provider 能力快照（引擎级命令；最新一条生效，A6 / D10）。 */
  declareProviderCapability(input: ProviderCapabilityInput): CommandResult {
    return this.execute({
      type: 'provider.capability.declare',
      task_id: null,
      expected_task_version: 0,
      payload: { provider_id: input.providerId, capability: input.capability },
    })
  }


  /** 授予一次执行授权（默认 SINGLE_ACTION + 10 分钟，任务卡 A8）。 */
  grantAuthorization(taskId: string, expectedTaskVersion: number, input: AuthorizationGrantInput): CommandResult {
    return this.execute({
      type: 'authorization.grant',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        tool: input.tool,
        action: input.action,
        resource: input.resource,
        param_digest: input.paramDigest,
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.stepId === undefined ? {} : { step_id: input.stepId }),
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.ttlMs === undefined ? {} : { ttl_ms: input.ttlMs }),
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    })
  }

  /** 撤销一条授权（立刻生效；已过期 / 已用也接受撤销式记账）。 */
  revokeAuthorization(taskId: string, expectedTaskVersion: number, authorizationId: string): CommandResult {
    return this.execute({
      type: 'authorization.revoke',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { authorization_id: authorizationId },
    })
  }


  /**
   * 显式批准当前计划（绑定计划与契约版本）。
   *
   * **版本由域层从任务行快照**，调用方给不了——否则「批准 A 计划、执行 B 计划」
   * 就只差一个伪造字段。
   */
  approvePlan(taskId: string, expectedTaskVersion: number, input: { approvedBy?: string } = {}): CommandResult {
    return this.execute({
      type: 'plan.approve',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { ...(input.approvedBy === undefined ? {} : { approved_by: input.approvedBy }) },
    })
  }

  /** 切换交互模式（写任务行 + 事件；不升 task_version——模式不是任务状态转移）。 */
  changeMode(
    taskId: string,
    expectedTaskVersion: number,
    input: { mode: InteractionMode | string; note?: string },
  ): CommandResult {
    return this.execute({
      type: 'mode.change',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { mode: input.mode, ...(input.note === undefined ? {} : { note: input.note }) },
    })
  }


  askQuestion(taskId: string, expectedTaskVersion: number, input: AskQuestionInput): CommandResult {
    return this.execute({
      type: 'question.ask',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: {
        question_id: input.questionId,
        prompt: input.prompt,
        context: input.context,
        why_now: input.whyNow,
        decision_impact: input.decisionImpact,
        kind: input.kind,
        options: input.options ?? [],
        timeout_action: input.timeoutAction,
        expires_at: input.expiresAt,
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.verificationAttempted === undefined ? {} : { verification_attempted: input.verificationAttempted }),
        ...(input.fallbackIfUnanswered === undefined ? {} : { fallback_if_unanswered: input.fallbackIfUnanswered }),
        ...(input.recommendedOptionIds === undefined ? {} : { recommended_option_ids: input.recommendedOptionIds }),
        ...(input.recommendationReason === undefined ? {} : { recommendation_reason: input.recommendationReason }),
        ...(input.allowCustom === undefined ? {} : { allow_custom: input.allowCustom }),
        ...(input.blocking === undefined ? {} : { blocking: input.blocking }),
        ...(input.risk === undefined ? {} : { risk: input.risk }),
      },
    })
  }

  answerQuestion(
    taskId: string,
    input: {
      questionId: string
      expectedTaskVersion: number
      optionIds?: string[]
      customAnswer?: string
      answeredBy?: string
    },
  ): CommandResult {
    return this.execute({
      type: 'question.answer',
      task_id: taskId,
      expected_task_version: input.expectedTaskVersion,
      payload: {
        question_id: input.questionId,
        expected_task_version: input.expectedTaskVersion,
        ...(input.optionIds === undefined ? {} : { option_ids: input.optionIds }),
        ...(input.customAnswer === undefined ? {} : { custom_answer: input.customAnswer }),
        ...(input.answeredBy === undefined ? {} : { answered_by: input.answeredBy }),
      },
    })
  }

  /** 取消一个仍 OPEN 的问题（已解决 = 幂等返回原结果；blocking 任务照常唤醒）。 */
  cancelQuestion(
    taskId: string,
    input: { questionId: string; expectedTaskVersion: number; cancelledBy?: string },
  ): CommandResult {
    return this.execute({
      type: 'question.cancel',
      task_id: taskId,
      expected_task_version: input.expectedTaskVersion,
      payload: {
        question_id: input.questionId,
        ...(input.cancelledBy === undefined ? {} : { cancelled_by: input.cancelledBy }),
      },
    })
  }

  /**
   * 推进一个问题到过期（**只由时间驱动调用**：定时器 / 轮头清扫 / 启动重挂）。
   *
   * 为什么不校验信封版本：到期判定的是「问题的 expires_at ≤ 域层时钟」，
   * 与任务行版本无关；并发写者改了任务不该让一次合法的超时推进失败。
   * `task_id` 仍必须指向问题归属任务（防串号）。
   */
  resolveExpiredQuestion(taskId: string, expectedTaskVersion: number, questionId: string): CommandResult {
    return this.execute({
      type: 'question.resolve_expired',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { question_id: questionId },
    })
  }


  /**
   * boot 播种内置三场景 + 各一条工作区（幂等：已存在即跳过，不覆盖用户改过的配置）。
   * 引擎级命令：不参与任务乐观并发（`task_id` 必须是 null）。
   */
  seedScenarios(input: { workspaceRoot: string }): CommandResult {
    return this.execute({
      type: 'scenario.seed',
      task_id: null,
      expected_task_version: 0,
      payload: { workspace_root: input.workspaceRoot },
    })
  }

  /**
   * 纯配置创建场景（FR-1-08）：**默认同建 1:1 工作区**（workspace_id = scenario_id），
   * 独立目录 + 独立 `memory_scope_id`。重复 id → EXIT_INVALID_COMMAND（不静默覆盖）。
   */
  createScenario(input: {
    scenarioId: string
    name: string
    config?: unknown
    workspaceRoot: string
  }): CommandResult {
    return this.execute({
      type: 'scenario.create',
      task_id: null,
      expected_task_version: 0,
      payload: {
        scenario_id: input.scenarioId,
        name: input.name,
        workspace_root: input.workspaceRoot,
        ...(input.config === undefined ? {} : { config: input.config }),
      },
    })
  }

  /** 改场景（expected_scenario_version 乐观锁 + version+1；配置校验 fail loud）。 */
  updateScenario(
    scenarioId: string,
    expectedScenarioVersion: number,
    input: { name?: string; state?: string; config?: unknown },
  ): CommandResult {
    return this.execute({
      type: 'scenario.update',
      task_id: null,
      expected_task_version: 0,
      payload: {
        scenario_id: scenarioId,
        expected_scenario_version: expectedScenarioVersion,
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.state === undefined ? {} : { state: input.state }),
        ...(input.config === undefined ? {} : { config: input.config }),
      },
    })
  }

  /** 在某场景下再建一个工作区（多工作区同场景的显式路径；1:1 默认路径是 createScenario）。 */
  createWorkspace(input: {
    workspaceId: string
    scenarioId: string
    overrides?: unknown
    workdir?: string
    workspaceRoot?: string
  }): CommandResult {
    return this.execute({
      type: 'workspace.create',
      task_id: null,
      expected_task_version: 0,
      payload: {
        workspace_id: input.workspaceId,
        scenario_id: input.scenarioId,
        ...(input.overrides === undefined ? {} : { overrides: input.overrides }),
        ...(input.workdir === undefined ? {} : { workdir: input.workdir }),
        ...(input.workspaceRoot === undefined ? {} : { workspace_root: input.workspaceRoot }),
      },
    })
  }

  /**
   * 删除一条**刚创建但绑定失败**的工作区登记（补偿回滚，不是对外删除入口）。
   *
   * 只删除尚无任务引用的半截记录；调用方（云端托管工作区创建）保证时序：
   * 创建目录 → createWorkspace → bind 失败 → 这里回滚 + 删目录。
   */
  discardWorkspace(workspaceId: string): boolean {
    const id = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    if (id.length === 0) return false
    if (getWorkspaceRecord(this.store, id) === undefined) return false
    this.store.transaction(() => {
      deleteWorkspaceRecord(this.store, id)
    })
    return true
  }

  /** 改工作区覆盖项（expected_workspace_version 乐观锁；overrides **整块替换**）。 */
  updateWorkspaceConfig(workspaceId: string, expectedWorkspaceVersion: number, overrides: unknown): CommandResult {
    return this.execute({
      type: 'workspace.update_config',
      task_id: null,
      expected_task_version: 0,
      payload: {
        workspace_id: workspaceId,
        expected_workspace_version: expectedWorkspaceVersion,
        overrides,
      },
    })
  }

  takePolicy(taskId: string, expectedTaskVersion: number, input: { workspaceId: string }): CommandResult {
    return this.execute({
      type: 'policy.take',
      task_id: taskId,
      expected_task_version: expectedTaskVersion,
      payload: { workspace_id: input.workspaceId },
    })
  }


  /**
   * 提议一条记忆资产（三入口统一 → DRAFT）。
   * `memoryScopeId` 给定 = 场景草案（`workspace:<id>`）；`scope` 给定 = 显式草案作用域；
   * 都缺省 = 全局草案（批准时可定稿 scope）。
   */
  proposeMemory(input: ProposeMemoryCommandInput): CommandResult {
    return this.execute({
      type: 'memory.propose',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_kind: input.assetKind,
        content: input.content,
        idempotency_key: input.idempotencyKey,
        ...(input.sourceRefs === undefined ? {} : { source_refs: input.sourceRefs }),
        ...(input.memoryScopeId === undefined ? {} : { memory_scope_id: input.memoryScopeId }),
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.supersedes === undefined ? {} : { supersedes: input.supersedes }),
        ...(input.createdBy === undefined ? {} : { created_by: input.createdBy }),
        ...(input.enforcements === undefined ? {} : { enforcements: input.enforcements }),
        ...(input.assetId === undefined ? {} : { asset_id: input.assetId }),
        ...(input.taskId === undefined ? {} : { task_id: input.taskId }),
        ...(input.correctionId === undefined ? {} : { correction_id: input.correctionId }),
        ...(input.sourceTaskIds === undefined ? {} : { source_task_ids: input.sourceTaskIds }),
        ...(input.sourceCaseIds === undefined ? {} : { source_case_ids: input.sourceCaseIds }),
      },
    })
  }

  /**
   * 入口三：用户指定 A/B/C 任务 → 确定性组装完整 WorkflowSpec DRAFT。
   * 只产 DRAFT；模型归纳不在这里（需要显式触发 + 预算 + 脱敏的服务层端口）。
   */
  proposeWorkflowFromTasks(input: {
    sourceTaskIds: string[]
    idempotencyKey?: string
    scope?: string
    createdBy?: string
    /** 显式模型归纳的脱敏摘要（只进 DRAFT content.notes；永不自动激活）。 */
    notes?: string
    /** 显式模型归纳摘要（只进 DRAFT content.model_summary；永不自动激活）。 */
    modelSummary?: string
  }): CommandResult {
    try {
      const sourceTaskIds = [...new Set(input.sourceTaskIds
        .map((taskId) => requiredText(typeof taskId === 'string' ? taskId.trim() : taskId, 'sourceTaskIds[]')))]
      if (sourceTaskIds.length === 0) {
        throw new DomainError('EXIT_INVALID_COMMAND', 'proposeWorkflowFromTasks 至少需要一个来源任务')
      }
      const tasks: WorkflowSourceTask[] = sourceTaskIds.map((taskId) => {
        const task = getTaskRecord(this.store, taskId)
        if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `来源任务不存在：${taskId}`)
        const steps = listStepRecords(this.store, taskId)
          .slice()
          .sort((left, right) => left.ordinal - right.ordinal || left.id.localeCompare(right.id))
          .map((step) => ({ stepId: step.id, title: step.title, ordinal: step.ordinal, status: step.status }))
        return {
          taskId: task.id,
          title: task.title,
          objective: task.objective,
          steps,
          contract: latestContractRecord(this.store, taskId)?.content ?? null,
        }
      })
      const content = buildWorkflowSpecFromTasks({ tasks })
      const idempotencyKey = input.idempotencyKey
        ?? `workflow:${sha256Hex(sourceTaskIds.slice().sort().join('|')).slice(0, 16)}`
      const notes = input.notes?.trim() ?? ''
      const modelSummary = input.modelSummary?.trim() ?? ''
      return this.proposeMemory({
        assetKind: 'WORKFLOW',
        content: {
          ...content,
          ...(notes.length === 0 ? {} : { notes }),
          ...(modelSummary.length === 0 ? {} : { model_summary: modelSummary }),
        },
        idempotencyKey,
        sourceRefs: sourceTaskIds.map((taskId) => `task:${taskId}`),
        sourceTaskIds,
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        createdBy: input.createdBy ?? 'USER',
      })
    } catch (error) {
      if (isDomainError(error)) {
        return { ok: false, error: { code: error.code, message: error.message } }
      }
      throw error
    }
  }

  /** 入口二的拒绝留痕（append-only 事件；不产资产、不激活、不追问）。 */
  recordExperienceDecision(input: ExperienceDecisionInput): CommandResult {
    const taskId = requiredText(input.taskId, 'taskId')
    return this.execute({
      type: 'memory.experience.record',
      task_id: taskId,
      expected_task_version: 0,
      payload: {
        declined: input.declined,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
    })
  }

  /** 用户批准（唯一激活通道）：`expected_asset_version` + `approved_scope` 必填。 */
  approveMemory(
    assetId: string,
    expectedAssetVersion: number,
    input: { approvedScope: string; approvedBy?: string; recoveryReviewRefs?: string[] },
  ): CommandResult {
    return this.execute({
      type: 'memory.approve',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_id: assetId,
        expected_asset_version: expectedAssetVersion,
        approved_scope: input.approvedScope,
        ...(input.approvedBy === undefined ? {} : { approved_by: input.approvedBy }),
        ...(input.recoveryReviewRefs === undefined ? {} : { recovery_review_refs: input.recoveryReviewRefs }),
      },
    })
  }

  rejectMemory(assetId: string, expectedAssetVersion: number, input: { reason?: string } = {}): CommandResult {
    return this.execute({
      type: 'memory.reject',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_id: assetId,
        expected_asset_version: expectedAssetVersion,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
    })
  }

  /** 反例 → SUSPECT（`reason` 与 `evidenceRefs` 必填：证据必须留下）。 */
  suspectMemory(
    assetId: string,
    expectedAssetVersion: number,
    input: { reason: string; evidenceRefs: string[] },
  ): CommandResult {
    return this.execute({
      type: 'memory.suspect',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_id: assetId,
        expected_asset_version: expectedAssetVersion,
        reason: input.reason,
        evidence_refs: input.evidenceRefs,
      },
    })
  }

  disableMemory(assetId: string, expectedAssetVersion: number, input: { reason?: string } = {}): CommandResult {
    return this.execute({
      type: 'memory.disable',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_id: assetId,
        expected_asset_version: expectedAssetVersion,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
    })
  }

  retireMemory(assetId: string, expectedAssetVersion: number, input: { reason?: string } = {}): CommandResult {
    return this.execute({
      type: 'memory.retire',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_id: assetId,
        expected_asset_version: expectedAssetVersion,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
    })
  }

  /** 回滚 = 以旧版本内容新建 DRAFT 资产（不改旧资产 / 当前指针），再由 approve 激活。 */
  rollbackMemory(
    assetId: string,
    version: number | undefined,
    input: {
      newAssetId?: string
      scope?: string
      idempotencyKey?: string
      createdBy?: string
    } = {},
  ): CommandResult {
    return this.execute({
      type: 'memory.rollback',
      task_id: null,
      expected_task_version: 0,
      payload: {
        asset_id: assetId,
        ...(version === undefined ? {} : { version }),
        ...(input.newAssetId === undefined ? {} : { new_asset_id: input.newAssetId }),
        ...(input.scope === undefined ? {} : { scope: input.scope }),
        ...(input.idempotencyKey === undefined ? {} : { idempotency_key: input.idempotencyKey }),
        ...(input.createdBy === undefined ? {} : { created_by: input.createdBy }),
      },
    })
  }

  /** 入口一：确定性保存纠偏事实（无授权门；不改变任何行为）。 */
  recordCorrection(input: CorrectionRecordInput): CommandResult {
    return this.execute({
      type: 'correction.record',
      task_id: null,
      expected_task_version: 0,
      payload: {
        ...(input.correctionId === undefined ? {} : { correction_id: input.correctionId }),
        ...(input.taskId === undefined ? {} : { task_id: input.taskId }),
        ...(input.runId === undefined ? {} : { run_id: input.runId }),
        ...(input.stepId === undefined ? {} : { step_id: input.stepId }),
        ...(input.turnId === undefined ? {} : { turn_id: input.turnId }),
        ...(input.toolCallIds === undefined ? {} : { tool_call_ids: input.toolCallIds }),
        ...(input.context === undefined ? {} : { context: input.context }),
        ...(input.beforeRef === undefined ? {} : { before_ref: input.beforeRef }),
        user_instruction_ref: input.userInstructionRef,
        ...(input.afterRef === undefined ? {} : { after_ref: input.afterRef }),
        ...(input.diffRef === undefined ? {} : { diff_ref: input.diffRef }),
        ...(input.verificationRefs === undefined ? {} : { verification_refs: input.verificationRefs }),
      },
    })
  }

  /**
   * 整理周期（日 / 周 / 月）：版本化 run + 确定性 GC（冻结契约 §6）。
   * 默认零 LLM；`semantic` 只接受调用方已经过预算 / 脱敏检查的显式结果。
   */
  runMemoryMaintenance(input: RunMemoryMaintenanceInput): CommandResult {
    return this.execute({
      type: 'memory.maintenance',
      task_id: null,
      expected_task_version: 0,
      payload: {
        kind: input.kind,
        ...(input.scheduledFor === undefined ? {} : { scheduled_for: input.scheduledFor }),
        ...(input.scheduledDate === undefined ? {} : { scheduled_date: input.scheduledDate }),
        ...(input.triggerId === undefined ? {} : { trigger_id: input.triggerId }),
        ...(input.semantic === undefined ? {} : { semantic: input.semantic }),
      },
    })
  }

  memoryMaintenance(): CommandResult {
    return this.runMemoryMaintenance({ kind: 'DAILY' })
  }


  getMemoryAsset(assetId: string): MemoryAssetRecord | undefined {
    return getMemoryAssetRecord(this.store, assetId)
  }

  listMemoryAssets(
    filter: { state?: string; scope?: string; assetKind?: string; limit?: number } = {},
  ): MemoryAssetRecord[] {
    return listMemoryAssetRecords(this.store, filter)
  }

  listMemoryEnforcements(assetId: string, version?: number): ReturnType<typeof listRuleEnforcementRecords> {
    return version === undefined
      ? listRuleEnforcementRecords(this.store, { assetId })
      : listRuleEnforcementRecords(this.store, { assetId, version })
  }

  listApplicableRuleSets(taskId: string, limit = 200): ReturnType<typeof listApplicableRuleSetRecords> {
    return listApplicableRuleSetRecords(this.store, { taskId, limit })
  }

  /**
   * 资产详情用：最近引用该资产的生效快照（只读；按创建时间倒序取前 N 条）。
   * 披露集是 append-only 审计行，这里只做内存过滤，不新建查询通道。
   */
  listApplicableRuleSetsForAsset(assetId: string, limit = 20): ReturnType<typeof listApplicableRuleSetRecords> {
    return listApplicableRuleSetRecords(this.store, { limit: 5_000 })
      .filter((set) => set.items.some((item) => item.assetId === assetId))
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, limit)
  }


  /** 资产不可变版本历史（回滚、详情与审计共用）。 */
  listMemoryAssetVersions(assetId: string): MemoryAssetVersionRecord[] {
    return listMemoryAssetVersionRecords(this.store, assetId)
  }

  /** 结构化问题单读（enforcement ASK_USER 的证据 / 决策中心下钻共用）。 */
  getQuestion(questionId: string): QuestionRecordRow | undefined {
    return getQuestionRecord(this.store, questionId)
  }

  /** 版本行单读（回滚源 / 恢复证据检查）。 */
  getMemoryAssetVersion(assetId: string, version: number): MemoryAssetVersionRecord | undefined {
    return getMemoryAssetVersionRecord(this.store, assetId, version)
  }

  /** 纠偏案例单读（入口一 / 案例读面；原始案例只用于本地核查与下钻）。 */
  getCorrectionCase(correctionId: string): CorrectionCaseRecord | undefined {
    return getCorrectionCaseRecord(this.store, correctionId)
  }

  /** 纠偏案例列表（按任务过滤；分页在服务层按 created_at 倒序切）。 */
  listCorrectionCases(filter: { taskId?: string; limit?: number } = {}): CorrectionCaseRecord[] {
    return listCorrectionCaseRecords(this.store, filter)
  }

  /** 整理运行历史（版本化；重跑追加，不覆盖）。 */
  listMemoryMaintenanceRuns(filter: { kind?: string; limit?: number } = {}): MemoryMaintenanceRunRecord[] {
    return listMemoryMaintenanceRunRecords(this.store, filter)
  }

  /** 单次整理运行（报告 / GC 明细 / 失败 before-after）。 */
  getMemoryMaintenanceRun(runId: string): MemoryMaintenanceRunRecord | undefined {
    return getMemoryMaintenanceRunRecord(this.store, runId)
  }

  /** 跨区读审计（只有用户显式选择后才写；默认读面不跨区）。 */
  auditMemoryCrossRegionRead(input: {
    actor: string
    assetIds: string[]
    memoryScopeId?: string | null
    workspaceId?: string | null
  }): void {
    const now = this.now()
    this.store.transaction((store) => {
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'memory.scope.cross_region_read',
        createdAt: now,
        payload: {
          actor: input.actor,
          asset_ids: input.assetIds,
          memory_scope_id: input.memoryScopeId ?? null,
          workspace_id: input.workspaceId ?? null,
        },
      })
    })
  }

  /**
   * 管理读面：默认只返回 global + 当前工作区相关 scope（含 project / task_type / 本工作区任务），
   * 跨区必须显式 `includeCrossScope` 并留审计事件；不默认泄露无关工作区资产。
   */
  listMemoryAssetsForManagement(input: {
    memoryScopeId?: string | null
    workspaceId?: string | null
    taskId?: string | null
    taskType?: string | null
    includeCrossScope?: boolean
    actor?: string
    state?: string
    limit?: number
  } = {}): MemoryAssetRecord[] {
    const all = listMemoryAssetRecords(this.store, {
      ...(input.state === undefined ? {} : { state: input.state }),
      limit: input.limit ?? 10_000,
    })
    if (input.includeCrossScope === true) {
      const now = this.now()
      this.store.transaction((store) => {
        appendDomainEventRecord(store, {
          taskId: '',
          type: 'memory.scope.cross_region_read',
          createdAt: now,
          payload: {
            actor: input.actor ?? 'USER',
            memory_scope_id: input.memoryScopeId ?? null,
            workspace_id: input.workspaceId ?? null,
            asset_count: all.length,
            scopes: [...new Set(all.map((asset) => asset.scope))].sort(),
          },
        })
      })
      return all
    }
    return all.filter((asset) => ruleScopeMatches(asset.scope, input.memoryScopeId ?? null, {
      workspaceId: input.workspaceId ?? null,
      taskType: input.taskType ?? null,
      taskId: input.taskId ?? null,
    }))
  }

  /**
   * `memoryPreview(taskId, injectionPoint)`：与真实注入使用同一纯函数的只读预览。
   * **不写披露记录、不改任务指针**（验收逐项比较预览与真实请求 / 工具结果）。
   */
  memoryPreview(
    taskId: string,
    injectionPoint: InjectionPoint = 'STEP_EXECUTION',
    options: { workspaceId?: string | null; memoryScopeId?: string | null; taskType?: string | null } = {},
  ): { taskId: string; injectionPoint: InjectionPoint; preview: MemoryRulePreview; items: ApplicableRuleItem[] } {
    const task = getTaskRecord(this.store, taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    const workspace = this.workspaceOfTaskRecord(task, options.workspaceId ?? null)
    const selection = buildApplicableRuleSet({
      assets: listMemoryAssetRecords(this.store, { limit: 10_000 }).map((asset) =>
        memoryAssetToApplicable(asset, this.store)),
      memoryScopeId: options.memoryScopeId ?? workspace?.memoryScopeId ?? null,
      workspaceId: workspace?.workspaceId ?? options.workspaceId ?? null,
      taskType: options.taskType ?? task.taskType ?? 'GENERAL',
      taskId: task.id,
      injectionPoint,
    })
    const preview = buildMemoryRulePreview(selection)
    return { taskId, injectionPoint, preview, items: preview.items }
  }

  /** Step 开始时记录本步实际采用的规则快照（不升 task_version；不是状态迁移）。 */
  recordStepRuleSnapshot(stepId: string, ruleSnapshotId: string | null): void {
    if (this.store.readOnly) throw new Error('只读打开的库不能记录规则快照')
    this.store.transaction((store) => {
      const step = getStepRecord(store, stepId)
      if (step === undefined) throw new DomainError('EXIT_NOT_FOUND', `步骤不存在：${stepId}`)
      if ((step.ruleSnapshotId ?? null) === ruleSnapshotId) return
      const now = this.now()
      step.ruleSnapshotId = ruleSnapshotId
      step.updatedAt = now
      saveStepRecord(store, step)
      appendDomainEventRecord(store, {
        taskId: step.taskId,
        type: 'step.rule_snapshot.recorded',
        createdAt: now,
        payload: { step_id: step.id, rule_snapshot_id: ruleSnapshotId },
      })
    })
  }

  /** Run 初始快照（不回溯改写；Step 快照可能后来移动任务指针）。 */
  runRuleSnapshotId(runId: string): string | null {
    return getRunRecord(this.store, runId)?.ruleSnapshotId ?? null
  }

  /**
   * 记录一批 enforcement 评估（append-only）。`evaluation_seq` 在
   * (enforcement, step, snapshot, run) 内递增——REPAIR 后的 PASS 与先前 FAIL 同时保留。
   * `ASK_USER` 失败自动创建 **无到期**（`expires_at=null` + `EXPIRE_ONLY`）的 HIGH 问题。
   */
  recordRuleEnforcementResults(
    taskId: string,
    input: {
      ruleSnapshotId: string
      runId?: string | null
      stepId?: string | null
      evaluations: RuleEnforcementEvaluationInput[]
    },
  ): { results: RuleEnforcementResultRecord[]; blocked: boolean; questions: string[] } {
    if (this.store.readOnly) throw new Error('只读打开的库不能记录 enforcement 结果')
    if (input.evaluations.length === 0) return { results: [], blocked: false, questions: [] }
    return this.store.transaction((store) => {
      const task = getTaskRecord(store, taskId)
      if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
      const now = this.now()
      const created: RuleEnforcementResultRecord[] = []
      const questions: string[] = []
      let blocked = false
      for (const evaluation of input.evaluations) {
        const enforcement = getRuleEnforcementRecord(store, evaluation.enforcementId)
        if (enforcement === undefined) {
          throw new DomainError('EXIT_NOT_FOUND', `enforcement 不存在：${evaluation.enforcementId}`)
        }
        if (enforcement.assetId === '') {
          throw new DomainIntegrityError(`enforcement ${enforcement.enforcementId} 缺少 asset_id`)
        }
        const runId = input.runId ?? null
        const stepId = input.stepId ?? null
        const history = listRuleEnforcementResultRecords(store, {
          taskId,
          enforcementId: enforcement.enforcementId,
          ruleSnapshotId: input.ruleSnapshotId,
        }).filter((record) => (record.runId ?? null) === runId && (record.stepId ?? null) === stepId)
        const evaluationSeq = history.reduce((max, record) => Math.max(max, record.evaluationSeq), 0) + 1
        const failureAction = evaluation.outcome === 'FAIL' ? enforcement.onFailure : null
        let evidence: Record<string, unknown> =
          typeof evaluation.evidence === 'object' && evaluation.evidence !== null && !Array.isArray(evaluation.evidence)
            ? { ...(evaluation.evidence as Record<string, unknown>) }
            : evaluation.evidence === undefined || evaluation.evidence === null
              ? {}
              : { value: evaluation.evidence }
        let questionId: string | null = null
        if (evaluation.outcome === 'FAIL' && enforcement.onFailure === 'ASK_USER') {
          questionId = this.createEnforcementQuestion(store, task, {
            enforcementId: enforcement.enforcementId,
            assetId: enforcement.assetId,
            ruleSnapshotId: input.ruleSnapshotId,
            stepId,
            runId,
            evaluationSeq,
            now,
          })
          questions.push(questionId)
          evidence = { ...evidence, question_id: questionId }
        }
        if (evaluation.outcome === 'FAIL' && enforcement.onFailure === 'BLOCK_COMPLETION') blocked = true
        const resultId = `enf:${enforcement.enforcementId}:${stepId ?? 'task'}:${input.ruleSnapshotId}:${runId ?? 'none'}:${evaluationSeq}`
        insertRuleEnforcementResultRecord(store, {
          resultId,
          enforcementId: enforcement.enforcementId,
          assetId: enforcement.assetId,
          ruleSnapshotId: input.ruleSnapshotId,
          taskId,
          runId,
          stepId,
          evaluationSeq,
          outcome: evaluation.outcome,
          failureAction,
          evidence,
          createdAt: now,
        })
        appendDomainEventRecord(store, {
          taskId,
          type: 'rule.enforcement.evaluated',
          createdAt: now,
          payload: {
            result_id: resultId,
            enforcement_id: enforcement.enforcementId,
            asset_id: enforcement.assetId,
            rule_snapshot_id: input.ruleSnapshotId,
            run_id: runId,
            step_id: stepId,
            evaluation_seq: evaluationSeq,
            outcome: evaluation.outcome,
            failure_action: failureAction,
            question_id: questionId,
          },
        })
        created.push({
          resultId,
          enforcementId: enforcement.enforcementId,
          assetId: enforcement.assetId,
          ruleSnapshotId: input.ruleSnapshotId,
          taskId,
          runId,
          stepId,
          evaluationSeq,
          outcome: evaluation.outcome,
          failureAction,
          evidence,
          createdAt: now,
        })
      }
      return { results: created, blocked, questions }
    })
  }

  /**
   * latest-result-per enforcement/step 读模型（契约 §2.3）：
   * 每个 (enforcement, step) 只返回最后写入的一行；完整历史仍由
   * `listRuleEnforcementResultRecords` 提供，FAIL → REPAIR → PASS 不会被覆盖。
   */
  latestRuleEnforcementResults(taskId: string): RuleEnforcementResultRecord[] {
    const latest = new Map<string, RuleEnforcementResultRecord>()
    // 读模型按 (created_at, rowid) 的 append 顺序取最后一行：evaluation_seq 只在
    // 「同一 enforcement + 步骤 + 快照 + Run」内递增，跨 Run 不能拿数值比大小。
    for (const record of listRuleEnforcementResultRecords(this.store, { taskId })) {
      latest.set(`${record.enforcementId}\u0000${record.stepId ?? ''}`, record)
    }
    return [...latest.values()]
  }

  /** 任务当前所有「最新结果」里阻断完成的项（Step CHECKED / Task COMPLETED 共用）。 */
  ruleEnforcementBlockers(taskId: string): RuleEnforcementBlock[] {
    const blocks: RuleEnforcementBlock[] = []
    for (const record of this.latestRuleEnforcementResults(taskId)) {
      if (record.outcome !== 'FAIL') continue
      // 规则被停用 / 退役 / 反例后不再约束完成门（否则 DISABLED 也解不开旧 FAIL）。
      const asset = getMemoryAssetRecord(this.store, record.assetId)
      if (asset === undefined || asset.state.toUpperCase() !== 'ACTIVE') continue
      if (record.failureAction === 'BLOCK_COMPLETION') {
        blocks.push({
          resultId: record.resultId,
          enforcementId: record.enforcementId,
          assetId: record.assetId,
          stepId: record.stepId,
          outcome: record.outcome,
          failureAction: record.failureAction,
          reason: `规则 ${record.assetId} 的确定性验证未通过（BLOCK_COMPLETION）`,
          questionId: null,
        })
        continue
      }
      if (record.failureAction === 'REPAIR') {
        /**
         * 契约 L125：REPAIR 必须把失败事实交回当前模型、在同一 claim 内返工并递增
         * evaluation_seq；返工出 PASS 之前，步骤不得 CHECKED、任务不得 COMPLETED。
         * 这里与 BLOCK_COMPLETION 一样进完成门——REPAIR 不是「记录后放过」。
         */
        blocks.push({
          resultId: record.resultId,
          enforcementId: record.enforcementId,
          assetId: record.assetId,
          stepId: record.stepId,
          outcome: record.outcome,
          failureAction: record.failureAction,
          reason: `规则 ${record.assetId} 的 enforcement 未通过，等待同一 claim 内返工（REPAIR，evaluation_seq=${record.evaluationSeq}）`,
          questionId: null,
        })
        continue
      }
      if (record.failureAction === 'ASK_USER') {
        const evidence = typeof record.evidence === 'object' && record.evidence !== null
          ? record.evidence as Record<string, unknown>
          : {}
        const questionId = typeof evidence.question_id === 'string' ? evidence.question_id : null
        const question = questionId === null ? undefined : getQuestionRecord(this.store, questionId)
        if (questionId !== null && question !== undefined && question.status === 'OPEN') {
          blocks.push({
            resultId: record.resultId,
            enforcementId: record.enforcementId,
            assetId: record.assetId,
            stepId: record.stepId,
            outcome: record.outcome,
            failureAction: record.failureAction,
            reason: `规则 ${record.assetId} 的 enforcement 等待用户回答（问题 ${questionId} 未解决）`,
            questionId,
          })
        }
      }
    }
    return blocks
  }

  /**
   * 领域完成门：Step CHECKED / Task COMPLETED 前读取本任务所有步骤及任务级（step_id=null）
   * 最新 enforcement 结果；任一 BLOCK_COMPLETION FAIL 或未解决 ASK_USER 都拒绝。
   * 直接领域命令也走这里，不能绕过。
   */
  private assertRuleEnforcementAllows(taskId: string, doing: string): void {
    const blocks = this.ruleEnforcementBlockers(taskId)
    if (blocks.length === 0) return
    throw new DomainError(
      'EXIT_PROTECTED_NODE',
      `${doing}被规则 enforcement 阻断：${blocks.map((block) => block.reason).join('；')}`,
    )
  }

  /** 任务所有非 optional 步骤必须 CHECKED / CANCELLED（Task COMPLETED 的聚合门）。 */
  private assertNonOptionalStepsSettled(taskId: string): void {
    const pending = listStepRecords(this.store, taskId)
      .filter((step) => !step.optional)
      .filter((step) => !['CHECKED', 'CANCELLED'].includes(readStepStatus(step.status)))
    if (pending.length === 0) return
    throw new DomainError(
      'EXIT_PROTECTED_NODE',
      `还有 ${pending.length} 个非 optional 步骤未结算（${pending.map((step) => `${step.id}:${step.status}`).join(', ')}）：`
      + '全部 CHECKED / CANCELLED 后才能 COMPLETED',
    )
  }

  /**
   * `recordMemoryCheckUsage`：记忆语义检查的专用直接插入路径。
   *
   * - 后台整理：`task_id=NULL` + `session_id='__memory__'` → 跳过任务级断路，只受全局预算；
   * - 任务内检查：保留 task / run 归因（step 归因写 extras），仍走任务断路与全局预算；
   * - 两条路都写 `usage_ledger.memory_check_id`，不与普通模型调用混账。
   */
  recordMemoryCheckUsage(input: {
    memoryCheckId: string
    taskId?: string | null
    runId?: string | null
    stepId?: string | null
    sessionId?: string | null
    providerId: string
    modelId: string
    usage: unknown
    costReporting: string
    extras?: Record<string, unknown>
  }): CommandResult {
    if (this.store.readOnly) throw new Error('只读打开的库不能记录用量')
    const memoryCheckId = requiredText(input.memoryCheckId, 'memoryCheckId')
    const costReporting = String(input.costReporting).toLowerCase() as UsageMark
    if (costReporting !== 'exact' && costReporting !== 'estimated' && costReporting !== 'unavailable') {
      throw new DomainError('EXIT_INVALID_COMMAND', `costReporting 必须是 exact / estimated / unavailable，收到 ${String(input.costReporting)}`)
    }
    assertRawUsageSane(input.usage)
    const normalized = normalizeUsage(input.usage, costReporting)
    return this.store.transaction((store) => {
      const now = this.now()
      const taskId = input.taskId ?? null
      const task = taskId === null ? undefined : getTaskRecord(store, taskId)
      if (taskId !== null && task === undefined) {
        throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
      }
      const runId = input.runId ?? null
      if (runId !== null) {
        const run = getRunRecord(store, runId)
        if (run === undefined || (taskId !== null && run.taskId !== taskId)) {
          throw new DomainError('EXIT_NOT_FOUND', `Run 不存在或不属于任务 ${taskId ?? '（后台）'}：${runId}`)
        }
      }
      const sessionId = taskId === null
        ? (input.sessionId ?? MEMORY_BACKGROUND_SESSION_ID)
        : (input.sessionId ?? task?.createdSessionId ?? null)
      const baseExtras = input.extras === undefined
        ? normalized.provider_extras
        : { ...normalized.provider_extras, ...input.extras }
      const extras = input.stepId === undefined || input.stepId === null
        ? (Object.keys(baseExtras).length === 0 ? null : baseExtras)
        : { ...baseExtras, memory_check_step_id: input.stepId }
      const usageId = insertUsageLedgerRecord(store, {
        taskId,
        sessionId,
        runId,
        turnId: null,
        toolCallId: null,
        memoryCheckId,
        providerId: requiredText(input.providerId, 'providerId'),
        modelId: requiredText(input.modelId, 'modelId'),
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
        cachedTokens: normalized.cached_tokens,
        reasoningTokens: normalized.reasoning_tokens,
        extras,
        mark: normalized.mark,
        createdAt: now,
      })
      appendDomainEventRecord(store, {
        taskId: taskId ?? '',
        type: 'usage.recorded',
        createdAt: now,
        payload: {
          usage_id: usageId,
          task_id: taskId,
          session_id: sessionId,
          run_id: runId,
          memory_check_id: memoryCheckId,
          step_id: input.stepId ?? null,
          provider_id: input.providerId,
          model_id: input.modelId,
          input_tokens: normalized.input_tokens,
          output_tokens: normalized.output_tokens,
          mark: normalized.mark,
          cost_reporting: costReporting,
        },
      })
      const latestGuardrail = resolveLatestGuardrailConfig(store)
      let taskCircuitBroken = false
      if (task !== undefined) {
        const guardrail = resolveGuardrailConfig(store, {
          taskId: task.id,
          ...(runId === null ? {} : { runId }),
        })
        const taskSums = sumUsageByTaskRecord(store, task.id)
        const taskCircuit = evaluateTaskCircuit({ taskTokens: taskSums.totalTokens, config: guardrail.config })
        if (taskCircuit.break && readTaskStatus(task.status) === 'RUNNING' && taskCircuit.reason !== null) {
          this.applyCircuitBreak(store, task, {
            kind: 'TASK_TOKENS',
            runId,
            configVersion: guardrail.version,
            evidence: {
              task_tokens: taskCircuit.reason.actual,
              threshold: taskCircuit.reason.limit,
              source: 'memory.check',
              memory_check_id: memoryCheckId,
            },
            note: taskCircuit.reason.message,
          })
          taskCircuitBroken = true
        }
      }
      const usageByModel = sumUsageByModelRecords(store).map(toUsageSumByModel)
      const costEstimate = estimateCost(usageByModel, latestGuardrail.config.prices)
      const global = evaluateGlobalBudget({
        tokensByModel: usageByModel,
        costUsd: costEstimate.usd,
        costCoverage: costEstimate.coverage,
        inFlightTokens: 0,
        config: latestGuardrail.config,
      })
      return {
        ok: true,
        result: {
          usageId,
          memoryCheckId,
          taskId,
          runId,
          stepId: input.stepId ?? null,
          sessionId,
          taskCircuitBroken,
          globalBudgetExceeded: global.exceeded,
          globalGuardrailConfigVersion: latestGuardrail.version,
        },
        versions: task === undefined ? zeroVersions() : versionsOf(task),
      }
    })
  }

  /** 内部：ASK_USER 失败的结构化 HIGH 问题（无到期；保持 OPEN 直到用户回答）。 */
  private createEnforcementQuestion(
    store: EngineStore,
    task: TaskRecord,
    input: {
      enforcementId: string
      assetId: string
      ruleSnapshotId: string
      stepId: string | null
      runId: string | null
      evaluationSeq: number
      now: number
    },
  ): string {
    const questionId = `q_enf_${sha256Hex(`${input.enforcementId}\u0000${input.ruleSnapshotId}\u0000${input.stepId ?? ''}\u0000${String(input.evaluationSeq)}`).slice(0, 20)}`
    const existing = getQuestionRecord(store, questionId)
    if (existing !== undefined) return questionId
    const question: QuestionRecordRow = {
      questionId,
      taskId: task.id,
      runId: input.runId,
      prompt: `规则 ${input.assetId} 的 enforcement 需要你的决定`,
      context: `enforcement ${input.enforcementId} 在规则快照 ${input.ruleSnapshotId} 下未通过，且声明 on_failure=ASK_USER。`,
      whyNow: '继续执行前需要确认该规则是否仍然适用 / 如何处理这次失败。',
      decisionImpact: '未回答前 Step CHECKED 与 Task COMPLETED 都会被阻断；问题无到期，不会自动推进。',
      verificationAttempted: null,
      fallbackIfUnanswered: null,
      kind: 'FREE_TEXT',
      options: [],
      recommendedOptionIds: null,
      recommendationReason: null,
      allowCustom: true,
      blocking: true,
      risk: 'HIGH',
      status: 'OPEN',
      resolutionSource: null,
      resolvedOptionIds: null,
      customAnswer: null,
      answerRef: null,
      expiresAt: null,
      timeoutAction: 'EXPIRE_ONLY',
      createdAt: input.now,
      resolvedAt: null,
      resolvedBy: null,
    }
    insertQuestionRecord(store, question)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'user_question.asked',
      createdAt: input.now,
      payload: {
        question_id: questionId,
        task_id: task.id,
        run_id: input.runId,
        prompt: question.prompt,
        kind: question.kind,
        risk: question.risk,
        blocking: true,
        expires_at: null,
        timeout_action: 'EXPIRE_ONLY',
        enforcement_id: input.enforcementId,
        asset_id: input.assetId,
      },
    })
    if (!task.activeQuestionIds.includes(questionId)) {
      task.activeQuestionIds = [...task.activeQuestionIds, questionId]
      task.updatedAt = input.now
      saveTaskRecord(store, task)
    }
    return questionId
  }

  /** 任务 origin 对应的工作区（preview 与真实注入共用同一反查口径）。 */
  private workspaceOfTaskRecord(
    task: TaskRecord,
    explicitWorkspaceId: string | null,
  ): WorkspaceRecord | undefined {
    if (explicitWorkspaceId !== null) return getWorkspaceRecord(this.store, explicitWorkspaceId)
    if (task.originWorkspace === null) return undefined
    const target = resolve(task.originWorkspace)
    return listWorkspaceRecords(this.store).find((workspace) => resolve(workspace.workdir) === target)
  }


  setStructuredMemory(input: {
    entity: string
    key: string
    value: unknown
    kind?: string
    id?: string
    now?: number
  }): { key: string; entity: string; updatedAt: number } {
    const entity = input.entity.trim()
    const key = input.key.trim()
    if (entity.length === 0 || key.length === 0) {
      throw new DomainIntegrityError('结构化记忆需要非空的 entity 与 key')
    }
    const id = input.id ?? `memory-${randomUUID()}`
    this.store.transaction(() => {
      upsertMemory(this.store, { id, entity, key, value: input.value, kind: input.kind ?? 'fact' })
    })
    const row = this.store.db
      .prepare('SELECT updated_at FROM memories WHERE entity = ? AND key = ?')
      .get(entity, key) as { updated_at: number } | undefined
    return { key, entity, updatedAt: row === undefined ? (input.now ?? Date.now()) : Number(row.updated_at) }
  }

  /** 结构化 KV 读面：按实体列出（用户显式查询用；顺序稳定便于断言）。 */
  listStructuredMemories(entity: string): Array<{ entity: string; key: string; value: unknown; kind: string; updatedAt: number }> {
    const rows = this.store.db
      .prepare('SELECT entity, key, value, kind, updated_at FROM memories WHERE entity = ? ORDER BY key')
      .all(entity.trim()) as Array<{ entity: string; key: string; value: string; kind: string; updated_at: number }>
    return rows.map((row) => ({
      entity: String(row.entity),
      key: String(row.key),
      value: parseStructuredMemoryValue(String(row.value), String(row.key)),
      kind: String(row.kind),
      updatedAt: Number(row.updated_at),
    }))
  }

  // ───────────────────── 读侧（只读库也能用） ─────────────────────

  listTasks(limit = 100): TaskSummary[] {
    return listTaskRecords(this.store, limit).map((task) => ({
      taskId: task.id,
      title: task.title,
      status: readTaskStatus(task.status),
      taskVersion: task.taskVersion,
      planVersion: task.planVersion,
      contractVersion: task.contractVersion,
      updatedAt: task.updatedAt,
      scheduleKind: scheduleKindOf(task),
      scheduledAt: task.scheduledAt,
      lastTriggerAt: task.lastTriggerAt,
      pollIntervalMs: task.pollIntervalMs,
      missedSchedulePolicy: task.missedSchedulePolicy === null ? null : resolveMissedPolicy(task.missedSchedulePolicy),
      scheduleEnabled: task.scheduleEnabled !== false,
      cronExpression: task.cronExpression ?? null,
      scheduleTimeZone: task.scheduleTimeZone ?? null,
      scheduleSessionId: task.scheduleSessionId ?? null,
      createdSessionId: task.createdSessionId ?? null,
      cancellingSince: task.cancellingSince,
    }))
  }

  getTask(taskId: string): TaskRecord | undefined {
    return getTaskRecord(this.store, taskId)
  }

  getSteps(taskId: string): StepRecord[] {
    return listStepRecords(this.store, taskId)
  }

  getRuns(taskId: string): RunRecord[] {
    return listRunRecords(this.store, { taskId })
  }

  getRun(runId: string): RunRecord | undefined {
    return getRunRecord(this.store, runId)
  }


  getScenarioPreset(scenarioId: string): ScenarioPresetRecord | undefined {
    return getScenarioPresetRecord(this.store, scenarioId)
  }

  /** 场景列表（内置在前，其余按 updated_at；领域层不做 I/O，纯读投影）。 */
  listScenarios(): ScenarioPresetRecord[] {
    return listScenarioPresetRecords(this.store)
  }

  getWorkspace(workspaceId: string): WorkspaceRecord | undefined {
    return getWorkspaceRecord(this.store, workspaceId)
  }

  listWorkspaces(scenarioId?: string): WorkspaceRecord[] {
    return listWorkspaceRecords(this.store, scenarioId === undefined ? {} : { scenarioId })
  }

  getPolicySnapshot(policySnapshotId: string): PolicySnapshotRecord | undefined {
    return getPolicySnapshotRecord(this.store, policySnapshotId)
  }

  getPolicySnapshotSources(taskId: string, policySnapshotId: string): Record<string, string> | null {
    const event = findDomainEventByPayloadField(
      this.store,
      taskId,
      'policy.snapshot.taken',
      'policy_snapshot_id',
      policySnapshotId,
    )
    if (event === undefined || event.payload === null || typeof event.payload !== 'object') return null
    const sources = (event.payload as Record<string, unknown>).config_sources
    if (sources === null || typeof sources !== 'object' || Array.isArray(sources)) return null
    return sources as Record<string, string>
  }

  listPolicySnapshots(filter: { taskId?: string; workspaceId?: string; limit?: number } = {}): PolicySnapshotRecord[] {
    return listPolicySnapshotRecords(this.store, filter)
  }

  /**
   * 解析某工作区当前的有效配置（**只读预览**，不固化）。
   *
   * 运行时在建链前用它拿 `default_interaction_mode` / `workdir`；真正的固化和
   * 「当前任务生效」由 `policy.take` 在同一事务里完成（两条路径读同一份解析实现）。
   * 工作区不存在 → EXIT_NOT_FOUND；库内引用破损 / 配置非法 → DomainIntegrityError。
   */
  resolveWorkspacePolicy(workspaceId: string): ResolvedWorkspacePolicy {
    return this.resolveWorkspacePolicyOf(this.store, workspaceId)
  }

  getToolCalls(runId: string): ToolCallRecord[] {
    return listToolCallRecords(this.store, { runId })
  }

  getTurns(taskId: string): ReturnType<typeof listTurnRecords> {
    return listTurnRecords(this.store, { taskId })
  }

  getPlanRevisions(taskId: string): PlanRevisionRecord[] {
    return listPlanRevisions(this.store, taskId)
  }

  getEvents(taskId: string): DomainEventRecord[] {
    return listDomainEventRecords(this.store, taskId)
  }

  hasEventWithIdempotencyKey(taskId: string, type: string, idempotencyKey: string): boolean {
    return findDomainEventByPayloadKey(this.store, taskId, type, idempotencyKey) !== undefined
  }

  /** 某任务的外部副作用意图（按创建顺序）。 */
  getSideEffectIntents(taskId: string): SideEffectIntentRecord[] {
    return listSideEffectIntentRecords(this.store, { taskId, limit: 1000 })
  }

  getSideEffectIntent(intentId: string): SideEffectIntentRecord | undefined {
    return getSideEffectIntentRecord(this.store, intentId)
  }

  /** 某任务的检查点（按创建顺序）。 */
  getCheckpoints(taskId: string): CheckpointRecord[] {
    return listCheckpointRecords(this.store, { taskId, limit: 1000 })
  }

  getCheckpoint(checkpointId: string): CheckpointRecord | undefined {
    return getCheckpointRecord(this.store, checkpointId)
  }


  /** 某任务（或某步骤）的验证结论，按写入顺序（append-only）。 */
  getVerifierResults(filter: { taskId?: string; stepId?: string; limit?: number } = {}): VerifierResultRecord[] {
    return listVerifierResultRecords(this.store, filter)
  }

  getVerifierResult(resultId: string): VerifierResultRecord | undefined {
    return getVerifierResultRecord(this.store, resultId)
  }

  /** 某任务最新的验证结论（CHECKED 门的同一判据，读侧复用）。 */
  getLatestVerifierResult(stepId: string): VerifierResultRecord | undefined {
    return latestVerifierResultRecord(this.store, stepId)
  }

  /** 某任务的完成提议（可按契约版本过滤），按写入顺序（追加式）。 */
  getCompletionProposals(taskId: string, contractVersion?: number): CompletionProposalRecord[] {
    return listCompletionProposalRecords(this.store, {
      taskId,
      ...(contractVersion === undefined ? {} : { contractVersion }),
      limit: 1000,
    })
  }

  /** 某任务某契约版本的最新提议（COMPLETED 门的同一判据）。 */
  getLatestCompletionProposal(
    taskId: string,
    contractVersion: number,
  ): CompletionProposalRecord | undefined {
    return latestCompletionProposalRecord(this.store, taskId, contractVersion)
  }

  getCompletionProposal(proposalId: string): CompletionProposalRecord | undefined {
    return getCompletionProposalRecord(this.store, proposalId)
  }


  /** 某任务的来源冲突（缺省全部状态；`created_at` 升序）。 */
  getEvidenceConflicts(taskId: string, statuses?: readonly EvidenceConflictStatus[]): EvidenceConflictRecord[] {
    return listEvidenceConflictRecords(this.store, {
      taskId,
      ...(statuses === undefined ? {} : { statuses }),
    })
  }

  getEvidenceConflict(conflictId: string): EvidenceConflictRecord | undefined {
    return getEvidenceConflictRecord(this.store, conflictId)
  }

  /** 未决冲突（OPEN / UNRESOLVED）——完成门聚合与报告模板共用。 */
  getUnresolvedEvidenceConflicts(taskId: string): EvidenceConflictRecord[] {
    return this.getEvidenceConflicts(taskId, ['OPEN', 'UNRESOLVED'])
  }

  /**
   * `evidence.conflict.create`（模型显式申明来源冲突）。
   *
   * `expected_task_version` 不参与乐观并发：冲突是任务**从属事实**，不改 tasks 行；
   * 但任务必须存在（不凭空给不存在的任务挂冲突）。
   */
  createEvidenceConflict(input: {
    taskId: string
    expectedTaskVersion?: number
    conflictId?: string
    runId?: string | null
    claim: string
    sourceRefs: readonly string[]
    differences: readonly string[]
    verificationAttempted?: readonly string[]
    decisionImpact: string
    recommendedAction?: string | null
    /** 幂等复用：同任务 / 同 claim / 同来源集合已有 OPEN 冲突时返回它，不再造第二条。 */
    reuseOpen?: boolean
  }): CommandResult {
    return this.execute({
      type: 'evidence.conflict.create',
      task_id: input.taskId,
      expected_task_version: input.expectedTaskVersion ?? 0,
      payload: {
        ...(input.conflictId === undefined ? {} : { conflict_id: input.conflictId }),
        ...(input.runId === undefined || input.runId === null ? {} : { run_id: input.runId }),
        claim: input.claim,
        source_refs: [...input.sourceRefs],
        differences: [...input.differences],
        ...(input.verificationAttempted === undefined ? {} : { verification_attempted: [...input.verificationAttempted] }),
        decision_impact: input.decisionImpact,
        ...(input.recommendedAction === undefined || input.recommendedAction === null
          ? {}
          : { recommended_action: input.recommendedAction }),
        ...(input.reuseOpen === undefined ? {} : { reuse_open: input.reuseOpen }),
      },
    })
  }

  /** `evidence.conflict.resolve`：必须带 `resolution_ref`；只允许 OPEN → RESOLVED / UNRESOLVED。 */
  resolveEvidenceConflict(input: {
    taskId: string
    conflictId: string
    status: 'RESOLVED' | 'UNRESOLVED'
    resolutionRef: string
    expectedTaskVersion?: number
  }): CommandResult {
    return this.execute({
      type: 'evidence.conflict.resolve',
      task_id: input.taskId,
      expected_task_version: input.expectedTaskVersion ?? 0,
      payload: {
        conflict_id: input.conflictId,
        resolution_status: input.status,
        resolution_ref: input.resolutionRef,
      },
    })
  }

  /** 某任务（或某步骤）的失败记录，按写入顺序。 */
  getFailureRecords(filter: { taskId?: string; stepId?: string; limit?: number } = {}): FailureRecord[] {
    return listFailureRecords(this.store, filter)
  }

  getFailureRecord(failureId: string): FailureRecord | undefined {
    return getFailureRecord(this.store, failureId)
  }


  /** 某任务的用量账本（追加式，按写入顺序）。 */
  getUsageEntries(taskId: string): UsageLedgerRecord[] {
    return listUsageLedgerRecords(this.store, { taskId })
  }

  /** 某任务的用量四桶合计 + 条目计数（单任务熔断阈值的同一判据）。 */
  getUsageLedgerSums(taskId: string): UsageTotalsRecord {
    return sumUsageByTaskRecord(this.store, taskId)
  }

  /** 全局账本按 (provider_id, model_id) 分组求和（全局预算与费用估算的输入）。 */
  getGlobalUsageByModel(): UsageModelTotalsRecord[] {
    return sumUsageByModelRecords(this.store)
  }

  getGuardrailConfig(version: number): GuardrailConfigRecord | undefined {
    return getGuardrailConfigRecord(this.store, version)
  }

  /** 最新一版护栏配置（保存即生效：latest 是读时解析的）。 */
  getLatestGuardrailConfig(): GuardrailConfigRecord | undefined {
    return latestGuardrailConfigRecord(this.store)
  }

  listGuardrailConfigs(): GuardrailConfigRecord[] {
    return listGuardrailConfigRecords(this.store)
  }

  /** 某任务的断路审计（自动 token 熔断与运行时上报都在这里）。 */
  getCircuitEvents(taskId: string): CircuitEventRecord[] {
    return listCircuitEventRecords(this.store, { taskId })
  }

  /** 某任务的降级留痕（时间 / from→to / 原因）。 */
  getDegradationLog(taskId: string): DegradationLogRecord[] {
    return listDegradationLogRecords(this.store, { taskId })
  }

  getProviderCapabilities(providerId: string): ProviderCapabilityRecord[] {
    return listProviderCapabilityRecords(this.store, { providerId })
  }

  /** 某 Provider 最新一条能力快照（最新生效）。 */
  getLatestProviderCapability(providerId: string): ProviderCapabilityRecord | undefined {
    return latestProviderCapabilityRecord(this.store, providerId)
  }

  /**
   * 解析「某任务当前生效的护栏配置」的只读投影（D2 三段解析：
   * `run_id` 的 Run 快照 ?? 任务指针 ?? latest）——与命令层评估走同一条链，
   * 读侧给任务卡片 / 调试用。
   */
  getEffectiveGuardrailConfig(taskId: string, runId?: string): GuardrailConfigRecord {
    return resolveGuardrailConfig(this.store, {
      taskId,
      ...(runId === undefined ? {} : { runId }),
    }).record
  }

  /**
   * 崩溃协调的**只读预演**（CLI `--scan` 用；命令层与它共用同一份纯判定）。
   * 只读打开的库也能调用：它不写库、不开事务。
   */
  planRecovery(options: { cancellationGraceMs?: number } = {}): RecoveryPlan {
    return planRecoveryScan({
      ...this.snapshot(),
      ...(options.cancellationGraceMs === undefined
        ? {}
        : { cancellationGraceMs: options.cancellationGraceMs }),
    })
  }

  /** 定时扫描的**只读预演**（同上）。 */
  planSchedule(options: { graceMs?: number } = {}): SchedulePlan {
    return planScheduleScan({
      tasks: listTaskRecords(this.store, this.scanLimit),
      now: this.now(),
      ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
    })
  }

  /** 扫描一次最多处理多少个任务（防御性上限；本机单用户远达不到）。 */
  private readonly scanLimit = 10_000

  /** 库内快照：扫描判定需要的五张表的当期内容（只读）。 */
  private snapshot(): {
    tasks: TaskRecord[]
    steps: StepRecord[]
    runs: RunRecord[]
    toolCalls: ToolCallRecord[]
    sideEffects: SideEffectIntentRecord[]
    now: number
  } {
    const tasks = listTaskRecords(this.store, this.scanLimit)
    const steps: StepRecord[] = []
    const runs: RunRecord[] = []
    const toolCalls: ToolCallRecord[] = []
    const sideEffects: SideEffectIntentRecord[] = []
    for (const task of tasks) {
      steps.push(...listStepRecords(this.store, task.id))
      runs.push(...listRunRecords(this.store, { taskId: task.id, limit: this.scanLimit }))
      sideEffects.push(...listSideEffectIntentRecords(this.store, { taskId: task.id, limit: this.scanLimit }))
    }
    for (const run of runs) toolCalls.push(...listToolCallRecords(this.store, { runId: run.id, limit: this.scanLimit }))
    return { tasks, steps, runs, toolCalls, sideEffects, now: this.now() }
  }

  checklist(taskId: string): TaskChecklist {
    const task = getTaskRecord(this.store, taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    return projectChecklist(task, listStepRecords(this.store, taskId))
  }

  /** 投影后自校：CLI 用它证明「投影器产出的东西自己认得」。 */
  validateTaskChecklist(taskId: string): ChecklistValidation {
    return validateChecklist(this.checklist(taskId))
  }

  /** 某任务当前可执行的步骤（D8；不读 current_step_index）。 */
  readySteps(taskId: string): string[] {
    const steps = listStepRecords(this.store, taskId)
    const input: ReadySetStep[] = steps.map((step) => ({
      step_id: step.id,
      status: step.status,
      depends_on: step.dependsOn,
      optional: step.optional,
    }))
    return readySet(input)
  }

  /** 当前是否为隐式单步骤（plan_version=0 的轻量计划）。 */
  isImplicitPlan(taskId: string): boolean {
    const task = getTaskRecord(this.store, taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    return task.planVersion === 0
  }

  // ───────────────────── 各命令实现（全部在外部事务内执行） ─────────────────────

  private handleCreateTask(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const taskId = requireCommandTaskId(command)
    if (command.expected_task_version !== 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'task.create 的 expected_task_version 必须是 0（任务尚不存在）')
    }
    if (getTaskRecord(store, taskId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `任务已存在：${taskId}`)
    }

    const title = requiredText(payload.title, 'payload.title')
    const objective = optionalText(payload.objective, 'payload.objective') ?? null
    const contract = normalizeContract(payload.contract)
    const originTaskId = optionalText(payload.origin_task_id, 'payload.origin_task_id') ?? null
    const originWorkspace = optionalText(payload.origin_workspace, 'payload.origin_workspace') ?? null
    if (originTaskId !== null && getTaskRecord(store, originTaskId) === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `origin 指向的任务不存在：${originTaskId}`)
    }

    const explicitSteps = payload.steps
    if (explicitSteps !== undefined && !Array.isArray(explicitSteps)) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.steps 必须是步骤数组')
    }
    const stepSpecs = (explicitSteps ?? []) as PlanStepSpec[]

    const rawMode = payload.interaction_mode ?? DEFAULT_INTERACTION_MODE
    if (!isInteractionMode(rawMode)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `payload.interaction_mode 必须是 ${INTERACTION_MODES.join(' / ')} 之一，收到 ${JSON.stringify(rawMode)}`,
      )
    }

    const now = this.now()
    const hasExplicitPlan = Array.isArray(explicitSteps) && explicitSteps.length > 0
    const task: TaskRecord = {
      id: taskId,
      title,
      objective,
      status: 'PENDING',
      createdAt: now,
      updatedAt: now,
      durationMs: 0,
      tokenInput: 0,
      tokenOutput: 0,
      costMicroUsd: 0,
      artifact: null,
      taskVersion: 1,
      contractVersion: 1,
      planVersion: hasExplicitPlan ? 1 : 0,
      activeQuestionIds: [],
      originWorkspace,
      originTaskId,
      currentStepIndex: null,
      scheduleKind: null,
      scheduledAt: null,
      lastTriggerAt: null,
      missedSchedulePolicy: null,
      pollIntervalMs: null,
      cancellingSince: null,
      ruleSnapshotId: optionalText(payload.rule_snapshot_id, 'payload.rule_snapshot_id') ?? null,
      compositionSnapshotId: optionalText(payload.composition_snapshot_id, 'payload.composition_snapshot_id') ?? null,
      policySnapshotId: optionalText(payload.policy_snapshot_id, 'payload.policy_snapshot_id') ?? null,
      guardrailConfigVersion: latestGuardrailConfigRecord(store)?.version ?? null,
      interactionMode: String(rawMode).toUpperCase(),
      approvedPlanVersion: null,
      approvedContractVersion: null,
      approvedAt: null,
      createdSessionId: optionalText(payload.created_session_id, 'payload.created_session_id') ?? null,
      scheduleSessionId: optionalText(payload.schedule_session_id, 'payload.schedule_session_id') ?? null,
      cronExpression: null,
      scheduleTimeZone: null,
      scheduleEnabled: true,
      taskType: taskTypeFromOrigin(
        store,
        originWorkspace,
        optionalNonEmptyText(payload.task_type, 'payload.task_type'),
      ),
    }

    insertTaskRecord(store, task)
    insertContractRecord(store, {
      id: `${taskId}#contract-v1`,
      taskId,
      contractVersion: 1,
      content: contract,
      reason: '创建任务时的初始契约',
      createdAt: now,
    })

    let stepIds: string[] = []
    if (hasExplicitPlan) {
      // 正式计划首次持久化：plan_version=1（D2 / §4.11 末段），不建隐式步骤。
      const operations: PlanOperation[] = stepSpecs.map((step) => ({ op: 'ADD_STEP', step }))
      const edit = applyPlanOperations({ task, steps: [], operations, now })
      for (const step of edit.steps.values()) insertStepRecord(store, step)
      stepIds = [...edit.added]
    } else {
      const implicit: StepRecord = {
        id: `${taskId}#step-1`,
        taskId,
        title,
        status: 'PENDING',
        ordinal: 0,
        createdAt: now,
        updatedAt: now,
        artifact: null,
        dependsOn: [],
        verifier: null,
        sideEffectClass: 'NONE',
        activeRunId: null,
        idempotencyKey: null,
        artifactPath: null,
        summary: null,
        humanPrompt: null,
        scheduleResumeAt: null,
        optional: false,
        implicit: true,
        compensatingAction: null,
      }
      insertStepRecord(store, implicit)
      stepIds = [implicit.id]
    }

    task.currentStepIndex = recomputeCurrentStepIndex(listStepRecords(store, taskId))
    saveTaskRecord(store, task)

    appendDomainEventRecord(store, {
      taskId,
      type: 'task.created',
      createdAt: now,
      payload: {
        task_id: taskId,
        title,
        task_version: task.taskVersion,
        contract_version: task.contractVersion,
        plan_version: task.planVersion,
        implicit_plan: !hasExplicitPlan,
        origin_task_id: originTaskId,
        step_ids: stepIds,
        interaction_mode: task.interactionMode,
      },
    })
    appendDomainEventRecord(store, {
      taskId,
      type: 'step.created',
      createdAt: now,
      payload: { step_ids: stepIds },
    })

    return {
      ok: true,
      result: {
        taskId,
        title,
        status: 'PENDING',
        stepIds,
        implicitPlan: !hasExplicitPlan,
      },
      versions: versionsOf(task),
    }
  }

  private handleTaskTransition(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const to = parseTargetStatus(TASK_STATUSES, payload.to ?? payload.status, 'payload.to')
    return this.applyTaskTransition(store, task, to, {
      note: optionalText(payload.note, 'payload.note') ?? null,
    })
  }

  /**
   * 任务状态转移的**唯一写者实现**：`task.transition` 与内部 `schedule.rearm`
   * 复用同一份白名单 / 收口保护 / COMPLETED 门 / 版本递增 / 事件。
   *
   * 调用方必须先 `loadTaskForCommand`（乐观锁）并（若适用）把规则字段改在同一个
   * `task` 对象上——这样一次 `bumpTask` 就把状态 + 规则 + next 原子落库。
   */
  private applyTaskTransition(
    store: EngineStore,
    task: TaskRecord,
    to: TaskStatus,
    options: { note?: string | null; reason?: string },
  ): CommandResult {
    const from = readTaskStatus(task.status)

    if (!canTransition(TASK_TRANSITIONS, from, to)) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `任务非法转移 ${from} → ${to}；白名单允许：${formatTargets(allowedTargets(TASK_TRANSITIONS, from))}`,
      )
    }

    // 保护：任务收口前不能还有步骤在跑（否则清单会自相矛盾，见 checklist 的取消态校验）。
    if (to === 'COMPLETED' || to === 'CANCELLED') {
      const running = listStepRecords(store, task.id).filter((step) => {
        const status = readStepStatus(step.status)
        return status === 'RUNNING' || status === 'WAITING_HUMAN'
      })
      if (running.length > 0) {
        throw new DomainError(
          'EXIT_PROTECTED_NODE',
          `还有 ${running.length} 个步骤在运行（${running.map((step) => step.id).join(', ')}），先收口再标 ${to}`,
        )
      }
    }

    if (to === 'COMPLETED') this.assertCompletionProposed(store, task)

    if (to === 'COMPLETED') {
      this.assertNonOptionalStepsSettled(task.id)
      this.assertRuleEnforcementAllows(task.id, '任务 COMPLETED')
    }

    const now = this.now()
    task.status = to
    task.scheduleKind = nextScheduleKindForTransition(task, from, to)
    // 取消宽限期起点（D9）：进 CANCELLING 记 since，离开即清空（没取消中的任务不该留着旧时间戳）。
    if (to === 'CANCELLING') task.cancellingSince = now
    else if (from === 'CANCELLING') task.cancellingSince = null
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'task.transitioned',
      createdAt: now,
      payload: {
        task_id: task.id,
        from,
        to,
        note: options.note ?? null,
        ...(options.reason === undefined ? {} : { reason: options.reason }),
      },
    })
    if (to === 'CANCELLING') {
      // 取消宽限的起点单独留痕：recovery.scan 按它算「超期未退出」（本包只报告，不自动强杀）。
      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'task.cancelling',
        createdAt: now,
        payload: { task_id: task.id, since: now, from },
      })
    }

    return { ok: true, result: { taskId: task.id, from, to }, versions: versionsOf(task) }
  }

  private handleStepTransition(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '步骤状态变更')
    const step = loadStepForCommand(store, task, payload.step_id)
    const to = parseTargetStatus(STEP_STATUSES, payload.to ?? payload.status, 'payload.to')
    const from = readStepStatus(step.status)

    if (!canTransition(STEP_TRANSITIONS, from, to)) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `步骤非法转移 ${from} → ${to}；白名单允许：${formatTargets(allowedTargets(STEP_TRANSITIONS, from))}`,
      )
    }

    // CHECKED 依赖门（A6）：依赖步骤必须全部 CHECKED，否则拒绝。
    if (to === 'CHECKED') assertDependenciesChecked(store, task.id, step)

    if (to === 'CHECKED') assertVerifierPassed(store, step)

    if (to === 'CHECKED') this.assertRuleEnforcementAllows(task.id, '步骤 CHECKED')

    if (to === 'CHECKED' && payload.run_id !== undefined && payload.run_id !== null) {
      const sourceRunId = requiredText(payload.run_id, 'payload.run_id')
      const sourceRun = getRunRecord(store, sourceRunId)
      if (sourceRun === undefined || sourceRun.taskId !== task.id) {
        throw new DomainError('EXIT_NOT_FOUND', `CHECKED 来源 Run 不存在或不属于任务 ${task.id}：${sourceRunId}`)
      }
      assertCheckedSource(
        sourceRun,
        step,
        optionalText(payload.lease_owner, 'payload.lease_owner'),
        this.now(),
      )
    }

    const now = this.now()
    step.status = to
    if (payload.compensating_action !== undefined) {
      step.compensatingAction =
        payload.compensating_action === null
          ? null
          : requireJsonObject(payload.compensating_action, 'payload.compensating_action')
    }
    if (payload.summary !== undefined) step.summary = optionalText(payload.summary, 'payload.summary') ?? null
    if (payload.artifact_path !== undefined) {
      step.artifactPath = optionalText(payload.artifact_path, 'payload.artifact_path') ?? null
    }
    if (payload.human_prompt !== undefined) {
      step.humanPrompt = optionalText(payload.human_prompt, 'payload.human_prompt') ?? null
    }
    if (payload.schedule_resume_at !== undefined) {
      step.scheduleResumeAt = optionalInteger(payload.schedule_resume_at, 'payload.schedule_resume_at') ?? null
    }
    step.updatedAt = now
    saveStepRecord(store, step)
    bumpTask(store, task, now, { recomputeIndex: true })

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'step.transitioned',
      createdAt: now,
      payload: {
        step_id: step.id,
        from,
        to,
        note: optionalText(payload.note, 'payload.note') ?? null,
        // 交付路径属于行动级变化（D2）：只记录，不算计划修订。
        artifact_path: step.artifactPath,
        active_run_id: step.activeRunId,
      },
    })

    return { ok: true, result: { stepId: step.id, from, to }, versions: versionsOf(task) }
  }

  private handleStepCompensation(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '补偿状态镜像写入')
    const step = loadStepForCommand(store, task, payload.step_id)
    const compensatingAction = requireJsonObject(payload.compensating_action, 'payload.compensating_action')
    const note = optionalText(payload.note, 'payload.note') ?? null
    const now = this.now()
    step.compensatingAction = compensatingAction
    step.updatedAt = now
    saveStepRecord(store, step)
    bumpTask(store, task, now, { recomputeIndex: true })
    // 镜像里的状态（缺省 null = 载荷没带状态块，如实记 null，不猜一个状态出来）。
    const mirrored = compensatingAction.compensation
    const compensationStatus = mirrored !== null && typeof mirrored === 'object' && !Array.isArray(mirrored)
      && typeof (mirrored as Record<string, unknown>).status === 'string'
      ? String((mirrored as Record<string, unknown>).status)
      : null
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'step.compensation_mirrored',
      createdAt: now,
      payload: {
        step_id: step.id,
        compensation_status: compensationStatus,
        // 事件 note 固定写成 `compensation:<status>`（状态机口径，不由调用方自由发挥）。
        note: compensationStatus === null ? note : `compensation:${compensationStatus}`,
        ...(note === null ? {} : { request_note: note }),
      },
    })
    return {
      ok: true,
      result: { stepId: step.id, compensationStatus },
      versions: versionsOf(task),
    }
  }

  private handleRunStart(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '启动 Run')
    const step = loadStepForCommand(store, task, payload.step_id)
    const from = readStepStatus(step.status)

    if (!canTransition(STEP_TRANSITIONS, from, 'RUNNING')) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `步骤 ${step.id} 当前 ${from}，不能启动新 Run；白名单允许从 ${from} 去：${formatTargets(allowedTargets(STEP_TRANSITIONS, from))}`,
      )
    }

    const now = this.now()
    const attempt = maxRunAttempt(store, step.id) + 1
    const runId = optionalText(payload.run_id, 'payload.run_id') ?? `${step.id}#run-${attempt}`
    if (getRunRecord(store, runId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `Run 已存在：${runId}`)
    }

    const retryBasis = parseRetryBasis(payload.retry_basis)
    if (attempt >= RETRY_BASIS_REQUIRED_FROM_ATTEMPT && retryBasis === undefined) {
      throw new DomainError(
        'EXIT_RETRY_UNJUSTIFIED',
        `步骤 ${step.id} 的第 ${attempt} 次尝试被拒绝：同一失败已经连续出现两次，`
        + `重试必须携带 payload.retry_basis {category, change_note, expected_new_info?}`
        + `（category ∈ ${FAILURE_CATEGORIES.join(' / ')}，change_note 说明这次相对上次改了什么）。`
        + '无信息增量的重试只会烧钱，先想清楚再重试。',
      )
    }

    const explicitConfigVersion = optionalNonNegativeInteger(
      payload.guardrail_config_version,
      'payload.guardrail_config_version',
    )
    const inFlightTokens =
      optionalNonNegativeInteger(payload.in_flight_estimate_tokens, 'payload.in_flight_estimate_tokens') ?? 0
    const guardrail = resolveGuardrailConfig(store, {
      taskId: task.id,
      ...(explicitConfigVersion === undefined ? {} : { explicitVersion: explicitConfigVersion }),
    })
    const latestGuardrail = resolveLatestGuardrailConfig(store)
    const usageByModel = sumUsageByModelRecords(store).map(toUsageSumByModel)
    const costEstimate = estimateCost(usageByModel, latestGuardrail.config.prices)
    const budget = evaluateGlobalBudget({
      tokensByModel: usageByModel,
      costUsd: costEstimate.usd,
      costCoverage: costEstimate.coverage,
      inFlightTokens,
      config: latestGuardrail.config,
    })
    if (budget.exceeded) {
      throw new DomainError(
        'EXIT_GLOBAL_BUDGET_EXCEEDED',
        `全局预算超线，拒绝为任务 ${task.id} 启动新 Run：${describeBudgetReasons(budget.reasons)}。`
        + '任务是「暂停新建 Run」，不是失败：已有 Run 照跑，可调高阈值（guardrail.config.revise）'
        + '或等进行中请求结账后再试。',
      )
    }

    const occurrenceKey = optionalText(payload.occurrence_key, 'payload.occurrence_key')
    const claimId = optionalText(payload.claim_id, 'payload.claim_id')
    if (claimId !== undefined) assertClaimForExecution(store, claimId, task.id)
    if (occurrenceKey !== undefined) {
      const occurrence = getScheduleOccurrenceRecord(store, occurrenceKey)
      if (occurrence === undefined || occurrence.taskId !== task.id) {
        throw new DomainError('EXIT_NOT_FOUND', `occurrence 不存在或不属于任务 ${task.id}：${occurrenceKey}`)
      }
      if (occurrence.occurrenceStepId !== step.id) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `Run 的 occurrence ${occurrenceKey} 必须绑定它自己的专用 Step ${occurrence.occurrenceStepId ?? '（无）'}，收到 ${step.id}`,
        )
      }
      const occurrenceStatus = occurrence.status.toUpperCase()
      if (occurrenceStatus !== 'ACCEPTED' && occurrenceStatus !== 'EXECUTING') {
        throw new DomainError(
          'EXIT_ILLEGAL_TRANSITION',
          `occurrence ${occurrenceKey} 当前 ${occurrenceStatus}，不能为它启动新 Run`,
        )
      }
    }

    const run: RunRecord = {
      id: runId,
      taskId: task.id,
      stepId: step.id,
      attempt,
      status: 'RUNNING',
      startedAt: now,
      endedAt: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      heartbeatAt: null,
      ruleSnapshotId: task.ruleSnapshotId,
      compositionSnapshotId: optionalText(payload.composition_snapshot_id, 'payload.composition_snapshot_id')
        ?? task.compositionSnapshotId,
      policySnapshotId: task.policySnapshotId,
      guardrailConfigVersion: guardrail.version,
      error: null,
      createdAt: now,
      updatedAt: now,
      occurrenceKey: occurrenceKey ?? null,
      claimId: claimId ?? null,
      toolsSnapshotId: optionalText(payload.tools_snapshot_id, 'payload.tools_snapshot_id') ?? null,
    }
    insertRunRecord(store, run)

    step.status = 'RUNNING'
    step.activeRunId = runId
    step.updatedAt = now
    saveStepRecord(store, step)
    bumpTask(store, task, now, { recomputeIndex: true })

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.started',
      createdAt: now,
      payload: {
        run_id: runId,
        step_id: step.id,
        attempt,
        note: optionalText(payload.note, 'payload.note') ?? null,
        // 有重试依据就并入事件：审计里能直接看到「这次为什么不是无脑重试」。
        retry_basis: retryBasis === undefined ? null : retryBasisPayload(retryBasis),
        guardrail_config_version: guardrail.version,
        global_guardrail_config_version: latestGuardrail.version,
        ...(occurrenceKey === undefined ? {} : { occurrence_key: occurrenceKey }),
        ...(claimId === undefined ? {} : { claim_id: claimId }),
      },
    })
    if (retryBasis !== undefined) {
      // 同事务落失败记录：attempt = 本次新 Run 的 attempt（重试依据属于「将要重试」的这次）。
      const failures = listFailureRecords(store, { stepId: step.id, limit: 10_000 })
      const failureId = `${step.id}#fr-${failures.length + 1}`
      insertFailureRecord(store, {
        id: failureId,
        taskId: task.id,
        stepId: step.id,
        runId,
        attempt,
        category: retryBasis.category,
        changeNote: retryBasis.changeNote,
        expectedNewInfo: retryBasis.expectedNewInfo ?? null,
        note: null,
        createdAt: now,
      })
      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'failure.recorded',
        createdAt: now,
        payload: {
          failure_id: failureId,
          step_id: step.id,
          run_id: runId,
          attempt,
          category: retryBasis.category,
          change_note: retryBasis.changeNote,
          expected_new_info: retryBasis.expectedNewInfo ?? null,
          source: 'run.start',
        },
      })
    }
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'step.transitioned',
      createdAt: now,
      payload: { step_id: step.id, from, to: 'RUNNING', active_run_id: runId, via: 'run.start' },
    })

    return { ok: true, result: { runId, stepId: step.id, attempt, status: 'RUNNING' }, versions: versionsOf(task) }
  }

  private handleRunFinish(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, 'Run 状态变更')
    const run = loadRunForCommand(store, task, payload.run_id)
    const now = this.now()
    const step = getStepRecord(store, run.stepId)
    // lease-when-held（D4）：Run 有租约时，结束 Run 也必须由持证人发起（迟到 Worker 不得替别人收尾）。
    assertLeaseAllowsWrite({
      run,
      step,
      owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
      now,
      doing: '结束 Run',
    })
    const to = parseTargetStatus(RUN_STATUSES, payload.status, 'payload.status')
    const from = readRunStatus(run.status)

    if (!canTransition(RUN_TRANSITIONS, from, to)) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `Run 非法转移 ${from} → ${to}；白名单允许：${formatTargets(allowedTargets(RUN_TRANSITIONS, from))}`,
      )
    }

    run.status = to
    run.endedAt = now
    run.updatedAt = now
    if (payload.error !== undefined) run.error = optionalText(payload.error, 'payload.error') ?? null
    // Run 结束后租约自然失效：三列清空（Run 已不会再被推进，谁持有都无意义）。
    clearLease(run, now)
    saveRunRecord(store, run)

    if (step !== undefined && step.activeRunId === run.id) {
      step.activeRunId = null
      step.updatedAt = now
      saveStepRecord(store, step)
    }

    bumpTask(store, task, now, { recomputeIndex: true })

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.transitioned',
      createdAt: now,
      payload: {
        run_id: run.id,
        step_id: run.stepId,
        attempt: run.attempt,
        from,
        to,
        note: optionalText(payload.note, 'payload.note') ?? null,
      },
    })

    return {
      ok: true,
      result: { runId: run.id, status: to, attempt: run.attempt, stepId: run.stepId },
      versions: versionsOf(task),
    }
  }

  private handleTurnCreate(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const now = this.now()
    let task: TaskRecord | undefined
    if (command.task_id !== null) {
      task = loadTaskForCommand(store, command)
    } else if (command.expected_task_version !== 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', '无任务的 Turn 必须传 expected_task_version=0')
    }

    const turnId = optionalText(payload.turn_id, 'payload.turn_id') ?? `turn-${now}-${listTurnRecords(store, {}).length + 1}`
    if (getTurnRecord(store, turnId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `Turn 已存在：${turnId}`)
    }

    const turn = {
      id: turnId,
      taskId: task?.id ?? null,
      inputRef: requiredText(payload.input_ref, 'payload.input_ref'),
      finishReason: null,
      createdAt: now,
      updatedAt: now,
      occurrenceKey: optionalText(payload.occurrence_key, 'payload.occurrence_key') ?? null,
      claimId: optionalText(payload.claim_id, 'payload.claim_id') ?? null,
    }
    if (turn.claimId !== null) {
      if (task === undefined) {
        throw new DomainError('EXIT_CLAIM_REQUIRED', '无任务的 Turn 不能绑定 claim')
      }
      assertClaimForExecution(store, turn.claimId, task.id)
    }
    if (turn.occurrenceKey !== null) {
      const occurrence = getScheduleOccurrenceRecord(store, turn.occurrenceKey)
      if (occurrence === undefined || occurrence.taskId !== task?.id) {
        throw new DomainError('EXIT_NOT_FOUND', `occurrence 不存在或不属于任务 ${task?.id ?? '（无）'}：${turn.occurrenceKey}`)
      }
    }
    insertTurnRecord(store, turn)
    if (task !== undefined) bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task?.id ?? '',
      type: 'turn.created',
      createdAt: now,
      payload: {
        turn_id: turnId,
        task_id: task?.id ?? null,
        input_ref: turn.inputRef,
        ...(turn.occurrenceKey === null ? {} : { occurrence_key: turn.occurrenceKey }),
        ...(turn.claimId === null ? {} : { claim_id: turn.claimId }),
      },
    })

    return {
      ok: true,
      result: { turnId, taskId: task?.id ?? null, inputRef: turn.inputRef },
      versions: task === undefined ? { taskVersion: 0, planVersion: 0, contractVersion: 0 } : versionsOf(task),
    }
  }

  private handleTurnFinish(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const turnId = requiredText(payload.turn_id, 'payload.turn_id')
    const turn = getTurnRecord(store, turnId)
    if (turn === undefined) throw new DomainError('EXIT_NOT_FOUND', `Turn 不存在：${turnId}`)
    if (turn.finishReason !== null) {
      throw new DomainError('EXIT_ILLEGAL_TRANSITION', `Turn 已结束（finish_reason=${turn.finishReason}），不能重复完结`)
    }

    let task: TaskRecord | undefined
    if (turn.taskId !== null) {
      if (command.task_id !== turn.taskId) {
        throw new DomainError('EXIT_INVALID_COMMAND', `Turn ${turnId} 属于任务 ${turn.taskId}，命令指向 ${String(command.task_id)}`)
      }
      task = loadTaskForCommand(store, command)
    } else if (command.expected_task_version !== 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', '无任务的 Turn 必须传 expected_task_version=0')
    }

    const now = this.now()
    turn.finishReason = requiredText(payload.finish_reason, 'payload.finish_reason')
    turn.updatedAt = now
    saveTurnRecord(store, turn)
    if (task !== undefined) bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: turn.taskId ?? '',
      type: 'turn.finished',
      createdAt: now,
      payload: { turn_id: turn.id, finish_reason: turn.finishReason },
    })

    return {
      ok: true,
      result: { turnId: turn.id, finishReason: turn.finishReason },
      versions: task === undefined ? { taskVersion: 0, planVersion: 0, contractVersion: 0 } : versionsOf(task),
    }
  }

  private handleToolCallRecord(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    if (command.task_id === null) {
      if (command.expected_task_version !== 0) {
        throw new DomainError('EXIT_INVALID_COMMAND', '无任务的外部 ToolCall 必须传 expected_task_version=0')
      }
      if (payload.run_id !== undefined && payload.run_id !== null) {
        throw new DomainError('EXIT_INVALID_COMMAND', '外部 ToolCall 不能挂 run_id（它不属于任何任务 Run）')
      }
      const sessionId = requiredText(payload.session_id, 'payload.session_id')
      const idempotencyKey = optionalText(payload.idempotency_key, 'payload.idempotency_key') ?? null
      if (idempotencyKey !== null) {
        const existing = findToolCallByIdempotencyKey(store, idempotencyKey)
        if (existing !== undefined) {
          return {
            ok: true,
            result: { callId: existing.id, status: readToolCallStatus(existing.status), replayed: true },
            versions: zeroVersions(),
          }
        }
      }
      const callId = optionalText(payload.call_id, 'payload.call_id') ?? `external#call-${randomUUID()}`
      if (getToolCallRecord(store, callId) !== undefined) {
        throw new DomainError('EXIT_INVALID_COMMAND', `ToolCall 已存在：${callId}`)
      }
      const now = this.now()
      const record: ToolCallRecord = {
        id: callId,
        runId: null,
        taskId: null,
        sessionId,
        name: requiredText(payload.name, 'payload.name'),
        argsDigest: requiredText(payload.args_digest, 'payload.args_digest'),
        idempotencyKey,
        resultRef: null,
        exitCode: null,
        usage: payload.usage ?? null,
        status: 'RUNNING',
        createdAt: now,
        updatedAt: now,
      }
      insertToolCallRecord(store, record)
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'tool_call.recorded',
        createdAt: now,
        payload: {
          call_id: callId,
          run_id: null,
          task_id: null,
          session_id: sessionId,
          name: record.name,
          args_digest: record.argsDigest,
          idempotency_key: idempotencyKey,
        },
      })
      return { ok: true, result: { callId, status: 'RUNNING', replayed: false }, versions: zeroVersions() }
    }
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '记录 ToolCall')
    const run = loadRunForCommand(store, task, payload.run_id)
    if (readRunStatus(run.status) !== 'RUNNING') {
      throw new DomainError('EXIT_ILLEGAL_TRANSITION', `Run ${run.id} 已结束（${readRunStatus(run.status)}），不能再记 ToolCall`)
    }
    if (run.claimId !== null && run.claimId !== undefined) {
      const claim = getTaskClaimRecord(store, run.claimId)
      if (claim === undefined || claim.taskId !== task.id || claim.status !== 'ACTIVE') {
        throw new DomainError(
          'EXIT_CLAIM_HELD',
          `Run ${run.id} 的执行占用 ${run.claimId} 已失效（${claim?.status ?? 'missing'}）：不能继续记录 ToolCall`,
        )
      }
    }
    const now = this.now()
    // 放在幂等重放之前：旧 Worker 的迟到写入必须被拒，而不是悄悄拿到一次「重放成功」。
    assertLeaseAllowsWrite({
      run,
      step: getStepRecord(store, run.stepId),
      owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
      now,
      doing: '记录 ToolCall',
    })

    const idempotencyKey = optionalText(payload.idempotency_key, 'payload.idempotency_key') ?? null
    if (idempotencyKey !== null) {
      const existing = findToolCallByIdempotencyKey(store, idempotencyKey)
      if (existing !== undefined) {
        if (existing.runId !== run.id) {
          throw new DomainError(
            'EXIT_INVALID_COMMAND',
            `幂等键 ${idempotencyKey} 已被 Run ${existing.runId} 的 ToolCall 占用（外部幂等键必须全局唯一）`,
          )
        }
        // 同一副作用重复登记 = 幂等重放：返回首次记录，不新增行、不递增版本。
        return {
          ok: true,
          result: { callId: existing.id, status: readToolCallStatus(existing.status), replayed: true },
          versions: versionsOf(task),
        }
      }
    }

    const callId =
      optionalText(payload.call_id, 'payload.call_id') ??
      `${run.id}#call-${listToolCallRecords(store, { runId: run.id }).length + 1}`
    if (getToolCallRecord(store, callId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `ToolCall 已存在：${callId}`)
    }

    const record: ToolCallRecord = {
      id: callId,
      runId: run.id,
      taskId: task.id,
      sessionId: null,
      name: requiredText(payload.name, 'payload.name'),
      argsDigest: requiredText(payload.args_digest, 'payload.args_digest'),
      idempotencyKey,
      resultRef: null,
      exitCode: null,
      usage: payload.usage ?? null,
      status: 'RUNNING',
      createdAt: now,
      updatedAt: now,
    }
    insertToolCallRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'tool_call.recorded',
      createdAt: now,
      payload: {
        call_id: callId,
        run_id: run.id,
        name: record.name,
        args_digest: record.argsDigest,
        idempotency_key: idempotencyKey,
      },
    })

    return { ok: true, result: { callId, status: 'RUNNING', replayed: false }, versions: versionsOf(task) }
  }

  private handleToolCallFinish(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const callId = requiredText(payload.call_id, 'payload.call_id')
    const call = getToolCallRecord(store, callId)
    if (call === undefined) throw new DomainError('EXIT_NOT_FOUND', `ToolCall 不存在：${callId}`)
    if (command.task_id === null) {
      if (call.taskId !== null) {
        throw new DomainError('EXIT_INVALID_COMMAND', `ToolCall ${callId} 属于任务 ${call.taskId}，不能用无任务命令收口`)
      }
      const to = parseTargetStatus(TOOL_CALL_STATUSES, payload.status, 'payload.status')
      const from = readToolCallStatus(call.status)
      const reconciled = optionalBoolean(payload.reconciled, 'payload.reconciled') ?? false
      const reconciledReason = reconciled ? requireReconciledReason(payload) : null
      const reconcileEdge = reconciled
        && (from === 'RUNNING' || from === 'UNKNOWN')
        && (to === 'SUCCEEDED' || to === 'FAILED')
      if (!reconcileEdge && !canTransition(TOOL_CALL_TRANSITIONS, from, to)) {
        throw new DomainError(
          'EXIT_ILLEGAL_TRANSITION',
          `ToolCall 非法转移 ${from} → ${to}；白名单允许：${formatTargets(allowedTargets(TOOL_CALL_TRANSITIONS, from))}`,
        )
      }
      const now = this.now()
      call.status = to
      if (payload.result_ref !== undefined) call.resultRef = optionalText(payload.result_ref, 'payload.result_ref') ?? null
      if (payload.exit_code !== undefined) call.exitCode = optionalInteger(payload.exit_code, 'payload.exit_code') ?? null
      call.updatedAt = now
      saveToolCallRecord(store, call)
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'tool_call.transitioned',
        createdAt: now,
        payload: {
          call_id: callId,
          from,
          to,
          result_ref: call.resultRef,
          exit_code: call.exitCode,
          task_id: null,
          session_id: call.sessionId,
          ...(reconcileEdge ? { reconciled: true, reconciled_reason: reconciledReason, reconciled_by: reconciledBy(payload) } : {}),
        },
      })
      return { ok: true, result: { callId, from, to, reconciled: reconcileEdge }, versions: zeroVersions() }
    }
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, 'ToolCall 状态变更')
    const run = call.runId === null ? undefined : getRunRecord(store, call.runId)
    if (run === undefined || run.taskId !== task.id) {
      throw new DomainError('EXIT_NOT_FOUND', `ToolCall ${callId} 不属于任务 ${task.id}`)
    }
    const to = parseTargetStatus(TOOL_CALL_STATUSES, payload.status, 'payload.status')
    const from = readToolCallStatus(call.status)
    const reconciled = optionalBoolean(payload.reconciled, 'payload.reconciled') ?? false
    const reconciledReason = reconciled ? requireReconciledReason(payload) : null
    // RUNNING 的前置条件（租约过期 / 非本进程）由运行时校验；域层只放边 + 豁免租约。
    const reconcileEdge = reconciled
      && (from === 'RUNNING' || from === 'UNKNOWN')
      && (to === 'SUCCEEDED' || to === 'FAILED')
    if (!reconcileEdge) {
      assertLeaseAllowsWrite({
        run,
        step: getStepRecord(store, run.stepId),
        owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
        now: this.now(),
        doing: '结束 ToolCall',
      })
    }
    if (!reconcileEdge && !canTransition(TOOL_CALL_TRANSITIONS, from, to)) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `ToolCall 非法转移 ${from} → ${to}；白名单允许：${formatTargets(allowedTargets(TOOL_CALL_TRANSITIONS, from))}`,
      )
    }

    const now = this.now()
    call.status = to
    call.updatedAt = now
    if (payload.result_ref !== undefined) call.resultRef = optionalText(payload.result_ref, 'payload.result_ref') ?? null
    if (payload.exit_code !== undefined) call.exitCode = optionalInteger(payload.exit_code, 'payload.exit_code') ?? null
    if (payload.usage !== undefined) call.usage = payload.usage
    saveToolCallRecord(store, call)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'tool_call.transitioned',
      createdAt: now,
      payload: {
        call_id: call.id,
        run_id: call.runId,
        name: call.name,
        from,
        to,
        exit_code: call.exitCode,
        ...(reconcileEdge ? { reconciled: true, reconciled_reason: reconciledReason, reconciled_by: reconciledBy(payload) } : {}),
      },
    })

    return {
      ok: true,
      result: { callId: call.id, status: to, runId: call.runId, reconciled: reconcileEdge },
      versions: versionsOf(task),
    }
  }

  private handlePlanRevise(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const idempotencyKey = optionalText(payload.idempotency_key, 'payload.idempotency_key') ?? command.idempotency_key
    if (idempotencyKey === undefined || idempotencyKey.trim().length === 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'plan.revise 必须携带 idempotency_key（重复键 = 幂等重放）')
    }

    // 幂等重放**优先于一切校验**：同一键重提必须拿到首次结果（哪怕版本已经往前走）。
    const recorded = findPlanRevisionByIdempotencyKey(store, idempotencyKey)
    if (recorded !== undefined) {
      const stored = recorded.result as CommandResult | null
      if (stored === null || typeof stored !== 'object' || !('ok' in stored)) {
        throw new DomainIntegrityError(`PlanRevision ${recorded.id} 的 result 快照不可用，无法幂等重放`)
      }
      return stored
    }

    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '计划修订')
    const basePlanVersion = payload.base_plan_version ?? command.base_plan_version
    if (basePlanVersion === undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'plan.revise 必须携带 base_plan_version')
    }
    const base = requiredInteger(basePlanVersion, 'payload.base_plan_version')
    if (base !== task.planVersion) {
      throw new DomainError(
        'EXIT_STALE_VERSION',
        `计划版本过期：base_plan_version=${base}，当前 plan_version=${task.planVersion}；请基于最新版本重提（不覆盖新计划）`,
      )
    }

    const reason = requiredText(payload.reason, 'payload.reason')
    const operations = parsePlanOperations(payload.operations)
    const steps = listStepRecords(store, task.id)
    const now = this.now()
    const edit: PlanEditResult = applyPlanOperations({ task, steps, operations, now })

    for (const stepId of edit.created) {
      const step = edit.steps.get(stepId)
      if (step === undefined) throw new DomainIntegrityError(`内部错误：新增步骤 ${stepId} 不在编辑结果里`)
      insertStepRecord(store, step)
    }
    // 隐式计划第一次结构修订 → 转正（plan_version 0 → 1，implicit 标记清掉）。
    const promotingImplicitPlan = edit.structural && task.planVersion === 0
    for (const stepId of edit.dirty) {
      const step = edit.steps.get(stepId)
      if (step === undefined) continue
      if (promotingImplicitPlan) step.implicit = false
      saveStepRecord(store, step)
    }
    if (promotingImplicitPlan) {
      for (const step of edit.steps.values()) {
        if (!step.implicit) continue
        step.implicit = false
        if (!edit.created.has(step.id) && !edit.dirty.has(step.id)) {
          step.updatedAt = now
          saveStepRecord(store, step)
        }
      }
    }

    const resultPlanVersion = edit.structural ? (task.planVersion === 0 ? 1 : task.planVersion + 1) : task.planVersion
    task.planVersion = resultPlanVersion
    bumpTask(store, task, now, { recomputeIndex: true })

    const replanRequested = operations.some((operation) => operation.op === 'REQUEST_REPLAN')
    const result: CommandResult = {
      ok: true,
      result: {
        planVersion: resultPlanVersion,
        basePlanVersion: base,
        structural: edit.structural,
        addedStepIds: edit.added,
        operations: operations.map((operation) => operation.op),
        replanRequested,
      },
      versions: versionsOf(task),
    }

    const revisionCount = listPlanRevisions(store, task.id).length + 1
    insertPlanRevisionRecord(store, {
      id: `${task.id}#plan-rev-${revisionCount}`,
      taskId: task.id,
      basePlanVersion: base,
      resultPlanVersion,
      structural: edit.structural,
      reason,
      operations,
      result,
      idempotencyKey,
      createdAt: now,
    })

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: edit.structural ? 'plan.revised' : 'plan.replan_requested',
      createdAt: now,
      payload: {
        base_plan_version: base,
        result_plan_version: resultPlanVersion,
        structural: edit.structural,
        reason,
        operations: operations.map((operation) => operation.op),
        added_step_ids: edit.added,
        replan_requested: replanRequested,
        idempotency_key: idempotencyKey,
      },
    })

    return result
  }

  private handleContractRevise(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '契约修订')
    const content = normalizeContract(payload.contract)
    const reason = optionalText(payload.reason, 'payload.reason') ?? null

    const now = this.now()
    const from = task.contractVersion
    const to = from + 1
    insertContractRecord(store, {
      id: `${task.id}#contract-v${to}`,
      taskId: task.id,
      contractVersion: to,
      content,
      reason,
      createdAt: now,
    })
    task.contractVersion = to
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'contract.revised',
      createdAt: now,
      payload: { from, to, reason, goal: content.goal },
    })

    return { ok: true, result: { contractVersion: to, previousVersion: from }, versions: versionsOf(task) }
  }


  private handleLeaseClaim(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const run = loadRunForCommand(store, task, payload.run_id)
    const owner = requiredText(payload.owner, 'payload.owner')
    const ttlMs = positiveInteger(payload.ttl_ms, 'payload.ttl_ms')
    const from = readRunStatus(run.status)
    if (from !== 'RUNNING') {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `Run ${run.id} 已是 ${from}，不能再领取租约（只有 RUNNING 的 Run 需要执行权凭证）。`,
      )
    }

    const now = this.now()
    // 他人有效租约 → EXIT_LEASE_HELD（双 Worker 互斥）；无人持有 / 已过期 → 占有（可接管）。
    const outcome = applyLeaseClaim(run, owner, ttlMs, now)
    saveRunRecord(store, run)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.lease.claimed',
      createdAt: now,
      payload: {
        run_id: run.id,
        step_id: run.stepId,
        attempt: run.attempt,
        owner,
        ttl_ms: ttlMs,
        lease_expires_at: run.leaseExpiresAt,
        heartbeat_at: run.heartbeatAt,
        taken_over: outcome.takenOver,
        refreshed: outcome.refreshed,
        previous_owner: outcome.previousOwner,
      },
    })

    return {
      ok: true,
      result: {
        runId: run.id,
        owner,
        ttlMs,
        leaseExpiresAt: run.leaseExpiresAt,
        heartbeatAt: run.heartbeatAt,
        takenOver: outcome.takenOver,
        refreshed: outcome.refreshed,
        previousOwner: outcome.previousOwner,
      },
      versions: versionsOf(task),
    }
  }

  private handleLeaseRenew(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const run = loadRunForCommand(store, task, payload.run_id)
    const owner = requiredText(payload.owner, 'payload.owner')
    const ttlMs = optionalPositiveInteger(payload.ttl_ms, 'payload.ttl_ms')

    const now = this.now()
    // owner 不符 / 已过期 → EXIT_LEASE_LOST（不能靠续租把别人的过期租约续回来）。
    const expiresAt = applyLeaseRenew(run, owner, ttlMs, now)
    saveRunRecord(store, run)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.lease.renewed',
      createdAt: now,
      payload: {
        run_id: run.id,
        step_id: run.stepId,
        attempt: run.attempt,
        owner,
        ttl_ms: expiresAt - now,
        lease_expires_at: expiresAt,
        heartbeat_at: run.heartbeatAt,
      },
    })

    return {
      ok: true,
      result: { runId: run.id, owner, ttlMs: expiresAt - now, leaseExpiresAt: expiresAt, heartbeatAt: run.heartbeatAt },
      versions: versionsOf(task),
    }
  }

  private handleLeaseRelease(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const run = loadRunForCommand(store, task, payload.run_id)
    const owner = requiredText(payload.owner, 'payload.owner')

    const now = this.now()
    applyLeaseRelease(run, owner, now)
    saveRunRecord(store, run)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.lease.released',
      createdAt: now,
      payload: { run_id: run.id, step_id: run.stepId, attempt: run.attempt, owner },
    })

    return { ok: true, result: { runId: run.id, owner, released: true }, versions: versionsOf(task) }
  }


  private handleRunForceTerminate(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '强制终止 Run')
    const run = loadRunForCommand(store, task, payload.run_id)
    const from = readRunStatus(run.status)

    if (!canTransition(RUN_TRANSITIONS, from, 'CANCELLED')) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `Run ${run.id} 当前 ${from}，不能强制终止（只有 RUNNING 的 Run 可以被强杀）。`,
      )
    }

    const now = this.now()
    run.status = 'CANCELLED'
    run.endedAt = now
    run.updatedAt = now
    clearLease(run, now)
    saveRunRecord(store, run)

    // 在途 ToolCall → UNKNOWN（A10：结果未知不能被当成完成；被强杀步骤 CHECKED 由写保护拦）。
    const unknownCallIds: string[] = []
    for (const call of listToolCallRecords(store, { runId: run.id, limit: this.scanLimit })) {
      if (readToolCallStatus(call.status) !== 'RUNNING') continue
      call.status = 'UNKNOWN'
      call.updatedAt = now
      saveToolCallRecord(store, call)
      unknownCallIds.push(call.id)
      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'tool_call.transitioned',
        createdAt: now,
        payload: {
          call_id: call.id,
          run_id: call.runId,
          name: call.name,
          from: 'RUNNING',
          to: 'UNKNOWN',
          via: 'run.force_terminate',
        },
      })
    }

    // 只杀 Run：步骤状态不变，收口走既有命令链（D9 / A10）。
    const step = getStepRecord(store, run.stepId)
    if (step !== undefined && step.activeRunId === run.id) {
      step.activeRunId = null
      step.updatedAt = now
      saveStepRecord(store, step)
    }

    bumpTask(store, task, now, { recomputeIndex: true })

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.force_terminated',
      createdAt: now,
      payload: {
        run_id: run.id,
        step_id: run.stepId,
        attempt: run.attempt,
        from,
        to: 'CANCELLED',
        force: true,
        note: optionalText(payload.note, 'payload.note') ?? null,
        tool_calls_unknown: unknownCallIds,
      },
    })

    return {
      ok: true,
      result: {
        runId: run.id,
        stepId: run.stepId,
        from,
        to: 'CANCELLED',
        force: true,
        toolCallsUnknown: unknownCallIds,
      },
      versions: versionsOf(task),
    }
  }


  private handleCheckpointWrite(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '写检查点')
    const run = loadRunForCommand(store, task, payload.run_id)
    const step = getStepRecord(store, run.stepId)
    const now = this.now()

    if (readRunStatus(run.status) !== 'RUNNING') {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `Run ${run.id} 已结束（${readRunStatus(run.status)}），检查点只能在 RUNNING 时写（记录「做到哪了」）。`,
      )
    }
    // 持租约校验（D7）：检查点是恢复的唯一依据，不能让旧 Worker 写进来。
    assertLeaseAllowsWrite({
      run,
      step,
      owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
      now,
      doing: '写检查点',
    })

    const cursor = requireJsonObject(payload.cursor, 'payload.cursor')
    const artifactManifest = requireJsonObject(payload.artifact_manifest, 'payload.artifact_manifest')
    const verifierEvidence = optionalJsonObject(payload.verifier_evidence, 'payload.verifier_evidence')
    const stepId = payload.step_id === undefined || payload.step_id === null
      ? run.stepId
      : loadStepForCommand(store, task, payload.step_id).id
    if (stepId !== run.stepId) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `检查点的步骤与 Run 不符：payload.step_id=${stepId}，Run ${run.id} 属于步骤 ${run.stepId}；`
        + '检查点必须绑定当前 Run 的步骤（否则恢复会在错误的步骤上续跑）。',
      )
    }

    const existingCount = listCheckpointRecords(store, { runId: run.id, limit: this.scanLimit }).length
    const record: CheckpointRecord = {
      id: nextCheckpointId(run.id, existingCount),
      taskId: task.id,
      runId: run.id,
      stepId,
      cursor,
      artifactManifest,
      verifierEvidence,
      planVersion: task.planVersion,
      note: optionalText(payload.note, 'payload.note') ?? null,
      createdAt: now,
    }
    insertCheckpointRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'checkpoint.written',
      createdAt: now,
      payload: {
        checkpoint_id: record.id,
        run_id: run.id,
        step_id: stepId,
        plan_version: record.planVersion,
        cursor_keys: Object.keys(cursor),
        manifest_keys: Object.keys(artifactManifest),
        has_verifier_evidence: verifierEvidence !== null,
        note: record.note,
      },
    })

    return {
      ok: true,
      result: {
        checkpointId: record.id,
        runId: run.id,
        stepId,
        planVersion: record.planVersion,
        createdAt: now,
      },
      versions: versionsOf(task),
    }
  }


  private handleSideEffectIntent(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '登记副作用意图')
    const step = loadStepForCommand(store, task, payload.step_id)
    const operation = requiredText(payload.operation, 'payload.operation')
    const argsDigest = requiredText(payload.args_digest, 'payload.args_digest')
    const runId = optionalText(payload.run_id, 'payload.run_id') ?? null
    const now = this.now()

    const run = runId === null ? undefined : getRunRecord(store, runId)
    if (runId !== null && (run === undefined || run.taskId !== task.id)) {
      throw new DomainError('EXIT_NOT_FOUND', `Run 不存在或不属于任务 ${task.id}：${runId}`)
    }
    if (run !== undefined) {
      // 挂 Run 的意图也受写保护（D6）：意图落库即代表「即将发出」，不能让旧 Worker 抢写。
      assertLeaseAllowsWrite({
        run,
        step: getStepRecord(store, run.stepId),
        owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
        now,
        doing: '登记副作用意图',
      })
    }

    const idempotencyKey =
      optionalText(payload.idempotency_key, 'payload.idempotency_key')
      ?? deriveSideEffectIdempotencyKey({ taskId: task.id, stepId: step.id, operation, argsDigest })

    const existing = findSideEffectIntentByIdempotencyKey(store, idempotencyKey)
    if (existing !== undefined) {
      // 同键 = 同一逻辑操作：幂等返回既有记录（不新建、不改状态、不递增版本）。
      // 同键不同参数 = 键语义矛盾：拒绝（防止把两件事混成一件）。
      assertSameLogicalOperation(existing, { taskId: task.id, stepId: step.id, operation, argsDigest })
      return {
        ok: true,
        result: { ...intentSummary(existing), replayed: true },
        versions: versionsOf(task),
      }
    }

    const existingCount = listSideEffectIntentRecords(store, { taskId: task.id, limit: this.scanLimit }).length
    const evidence = payload.evidence === undefined || payload.evidence === null
      ? null
      : payload.evidence as Record<string, unknown>
    const record: SideEffectIntentRecord = {
      id: nextSideEffectIntentId(task.id, existingCount),
      taskId: task.id,
      stepId: step.id,
      runId,
      idempotencyKey,
      operation,
      argsDigest,
      status: 'INTENDED',
      externalRequestId: null,
      externalResultRef: null,
      evidence,
      createdAt: now,
      updatedAt: now,
    }
    insertSideEffectIntentRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'side_effect.intended',
      createdAt: now,
      payload: {
        intent_id: record.id,
        idempotency_key: idempotencyKey,
        step_id: step.id,
        run_id: runId,
        operation,
        args_digest: argsDigest,
      },
    })

    return { ok: true, result: { ...intentSummary(record), replayed: false }, versions: versionsOf(task) }
  }

  private handleSideEffectSent(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '登记副作用已发出')
    const intent = loadSideEffectIntentForCommand(store, task, payload)
    const from = readSideEffectStatus(intent.status)
    const now = this.now()

    const reconciled = optionalBoolean(payload.reconciled, 'payload.reconciled') ?? false
    if (!reconciled && intent.runId !== null) {
      const run = getRunRecord(store, intent.runId)
      if (run !== undefined && run.taskId === task.id) {
        assertLeaseAllowsWrite({
          run,
          step: getStepRecord(store, run.stepId),
          owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
          now,
          doing: '登记副作用已发出',
        })
      }
    }

    if (!canTransition(SIDE_EFFECT_TRANSITIONS, from, 'SENT')) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `副作用意图 ${intent.id} 不能从 ${from} 变成 SENT；白名单允许：${formatTargets(allowedTargets(SIDE_EFFECT_TRANSITIONS, from))}`,
      )
    }

    intent.status = 'SENT'
    intent.externalRequestId = optionalText(payload.external_request_id, 'payload.external_request_id') ?? intent.externalRequestId
    intent.updatedAt = now
    saveSideEffectIntentRecord(store, intent)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'side_effect.sent',
      createdAt: now,
      payload: {
        intent_id: intent.id,
        idempotency_key: intent.idempotencyKey,
        from,
        to: 'SENT',
        external_request_id: intent.externalRequestId,
      },
    })

    return { ok: true, result: { ...intentSummary(intent), from, to: 'SENT' }, versions: versionsOf(task) }
  }

  private handleSideEffectResult(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    // 对账回填发生在崩溃之后（D6）：**不做租约校验、也不要求任务非终态**
    // （取消后才发现外部操作其实成功了，这条事实仍必须能落库）。
    const task = loadTaskForCommand(store, command)
    const intent = loadSideEffectIntentForCommand(store, task, payload)
    const to = parseSideEffectResultStatus(payload.status)
    const from = readSideEffectStatus(intent.status)

    if (!canTransition(SIDE_EFFECT_TRANSITIONS, from, to)) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `副作用意图 ${intent.id} 不能从 ${from} 变成 ${to}；白名单允许：${formatTargets(allowedTargets(SIDE_EFFECT_TRANSITIONS, from))}`
        + `（UNKNOWN 只能靠对账回填到 SUCCEEDED / FAILED；INTENDED 必须先 SENT 才有结果）。`,
      )
    }

    const externalResultRef = optionalText(payload.external_result_ref, 'payload.external_result_ref')
    const evidence =
      payload.evidence === undefined || payload.evidence === null
        ? undefined
        : requireJsonObject(payload.evidence, 'payload.evidence')
    if (to === 'UNKNOWN' && (externalResultRef !== undefined || evidence !== undefined)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        '结果判为 UNKNOWN 时不能携带 external_result_ref / evidence（「不知道结果」与「有结果证据」自相矛盾）。',
      )
    }

    const now = this.now()
    intent.status = to
    if (externalResultRef !== undefined) intent.externalResultRef = externalResultRef
    if (evidence !== undefined) intent.evidence = evidence
    intent.updatedAt = now
    saveSideEffectIntentRecord(store, intent)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'side_effect.result',
      createdAt: now,
      payload: {
        intent_id: intent.id,
        idempotency_key: intent.idempotencyKey,
        step_id: intent.stepId,
        from,
        to,
        external_result_ref: intent.externalResultRef,
        has_evidence: intent.evidence !== null,
      },
    })

    return { ok: true, result: { ...intentSummary(intent), from, to }, versions: versionsOf(task) }
  }


  private handleTaskSchedule(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '设置调度属性')
    const now = this.now()

    // 只改属性，不改状态（进/出 SCHEDULED_* 仍走 task.transition 白名单）。
    // 规则字段是 patch 语义：暂停 / 改路由不需要重抄 cron / next（重抄会让 next 被重算）。
    applyScheduleRuleToTask(task, payload, now)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'task.scheduled',
      createdAt: now,
      payload: scheduleEventPayload(task, { cleared: task.scheduleKind === null }),
    })

    return {
      ok: true,
      result: { taskId: task.id, ...scheduleResultFields(task) },
      versions: versionsOf(task),
    }
  }

  /**
   * `schedule.create`（冻结契约 §2.3）：调度专用建链。
   *
   * 同一领域事务内：插入 Task + 契约 + **零步骤** → PENDING→RUNNING → rearm
   * → SCHEDULED_ONCE / SCHEDULED_POLL。全过程无 Run / ToolCall；CRON 的规则身份由
   * 最后一步 rearm 原子写入（不以 POLL + 空 interval 离开建链）。
   */
  private handleScheduleCreate(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const taskId = requireCommandTaskId(command)
    if (command.expected_task_version !== 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'schedule.create 的 expected_task_version 必须是 0（任务尚不存在）')
    }
    if (!/^sched-.+/u.test(taskId)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `schedule.create 的任务 ID 必须使用独立命名空间 sched-<uuid>，收到 ${JSON.stringify(taskId)}`,
      )
    }
    if (getTaskRecord(store, taskId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `任务已存在：${taskId}`)
    }

    const title = requiredText(payload.title, 'payload.title')
    const objective = optionalText(payload.objective, 'payload.objective') ?? null
    const contract = normalizeContract(payload.contract)
    const rawMode = payload.interaction_mode ?? DEFAULT_INTERACTION_MODE
    if (!isInteractionMode(rawMode)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `payload.interaction_mode 必须是 ${INTERACTION_MODES.join(' / ')} 之一，收到 ${JSON.stringify(rawMode)}`,
      )
    }
    // 路由必须显式给（允许 null）：迁移把「没有路由」的旧任务暂停，新建链路不得再猜一个。
    if (!hasOwn(payload, 'schedule_session_id')) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'schedule.create 必须显式给 schedule_session_id（可为 null）')
    }
    const rawKind = payload.schedule_kind
    const kind = rawKind === undefined || rawKind === null
      ? null
      : parseTargetStatus(SCHEDULE_KINDS, rawKind, 'payload.schedule_kind')
    if (kind === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'schedule.create 必须给 schedule_kind（ONCE / POLL / CRON）')
    }

    const now = this.now()
    const scheduleOriginWorkspace = optionalText(payload.origin_workspace, 'payload.origin_workspace') ?? null
    const task: TaskRecord = {
      id: taskId,
      title,
      objective,
      status: 'PENDING',
      createdAt: now,
      updatedAt: now,
      durationMs: 0,
      tokenInput: 0,
      tokenOutput: 0,
      costMicroUsd: 0,
      artifact: null,
      taskVersion: 1,
      contractVersion: 1,
      planVersion: 0,
      activeQuestionIds: [],
      originWorkspace: scheduleOriginWorkspace,
      originTaskId: null,
      currentStepIndex: null,
      scheduleKind: null,
      scheduledAt: null,
      lastTriggerAt: null,
      missedSchedulePolicy: null,
      pollIntervalMs: null,
      cancellingSince: null,
      ruleSnapshotId: optionalText(payload.rule_snapshot_id, 'payload.rule_snapshot_id') ?? null,
      compositionSnapshotId: optionalText(payload.composition_snapshot_id, 'payload.composition_snapshot_id') ?? null,
      policySnapshotId: optionalText(payload.policy_snapshot_id, 'payload.policy_snapshot_id') ?? null,
      guardrailConfigVersion: latestGuardrailConfigRecord(store)?.version ?? null,
      interactionMode: String(rawMode).toUpperCase(),
      approvedPlanVersion: null,
      approvedContractVersion: null,
      approvedAt: null,
      createdSessionId: optionalText(payload.created_session_id, 'payload.created_session_id') ?? null,
      scheduleSessionId: optionalText(payload.schedule_session_id, 'payload.schedule_session_id') ?? null,
      cronExpression: null,
      scheduleTimeZone: null,
      scheduleEnabled: payload.schedule_enabled === false ? false : true,
    }
    // 先把规则写进 PENDING 行（同事务内不可见）；状态转移仍由 rearm 统一完成。
    applyScheduleRuleToTask(task, payload, now)
    insertTaskRecord(store, task)
    insertContractRecord(store, {
      id: `${taskId}#contract-v1`,
      taskId,
      contractVersion: 1,
      content: contract,
      reason: '创建定时任务时的初始契约',
      createdAt: now,
    })
    appendDomainEventRecord(store, {
      taskId,
      type: 'task.created',
      createdAt: now,
      payload: {
        task_id: taskId,
        title,
        task_version: task.taskVersion,
        contract_version: task.contractVersion,
        plan_version: task.planVersion,
        implicit_plan: true,
        origin_task_id: null,
        step_ids: [],
        interaction_mode: task.interactionMode,
        schedule_task: true,
      },
    })

    const running = this.applyTaskTransition(store, task, 'RUNNING', {
      note: '定时任务建链',
      reason: 'schedule.create',
    })
    if (!running.ok) return running
    const fresh = getTaskRecord(store, taskId)
    if (fresh === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    const target = kind === 'ONCE' ? 'SCHEDULED_ONCE' : 'SCHEDULED_POLL'
    const rearmed = this.applyRearm(store, fresh, payload, {
      to: target,
      note: '定时规则 rearm（建链同事务）',
      reason: 'schedule.create',
    })
    if (!rearmed.ok) return rearmed
    return {
      ok: true,
      result: {
        ...rearmed.result,
        taskId,
        stepIds: [],
        createdSessionId: fresh.createdSessionId ?? null,
        scheduleSessionId: fresh.scheduleSessionId ?? null,
        scheduleEnabled: fresh.scheduleEnabled !== false,
        fromStatus: 'PENDING',
        runningVersion: running.versions.taskVersion,
      },
      versions: rearmed.versions,
    }
  }

  /**
   * `schedule.rearm`：内部调度专用状态写者（冻结契约 §4.2）。
   *
   * 只允许 SCHEDULED_POLL / SCHEDULED_ONCE 两个落点；复用 `applyTaskTransition` 的
   * 白名单 / 收口保护 / COMPLETED 门 / 版本递增 / 事件。调用方必须在同一事务内
   * 已完成规则 patch（`task` 对象上），本方法只负责「算 next + 原子转移」。
   */
  private handleScheduleRearm(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '定时 rearm')
    return this.applyRearm(store, task, payload, {
      ...(payload.note === undefined ? {} : { note: optionalText(payload.note, 'payload.note') ?? null }),
      reason: 'schedule.rearm',
      usePayloadTo: true,
    })
  }

  /**
   * rearm 的共享实现（`schedule.create` 与 `schedule.rearm` 同一写者）。
   *
   * 顺序：active Run 闸门 → 规则 patch（有字段时）或按当前规则重算 next → 规则/状态一致性
   * → `task.scheduled` 事件 → 状态转移（同一次 bumpTask 落库）。任何一步失败整体回滚。
   */
  private applyRearm(
    store: EngineStore,
    task: TaskRecord,
    payload: Record<string, unknown>,
    options: { to?: TaskStatus; note?: string | null; reason: string; usePayloadTo?: boolean },
  ): CommandResult {
    const now = this.now()

    const activeRun = listRunRecords(store, { taskId: task.id, limit: this.scanLimit }).find(
      (run) => readRunStatus(run.status) === 'RUNNING',
    )
    if (activeRun !== undefined) {
      throw new DomainError(
        'EXIT_PROTECTED_NODE',
        `任务 ${task.id} 还有在途 Run ${activeRun.id}；不得 rearm 到调度态（先结算或强杀 Run）`,
      )
    }

    const requested = options.to
      ?? (options.usePayloadTo === true ? parseScheduleTarget(payload.to) : undefined)
      ?? defaultScheduleTarget(task)
    if (requested === undefined) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `任务 ${task.id} 没有定时规则，rearm 必须显式指定 to = SCHEDULED_POLL / SCHEDULED_ONCE`,
      )
    }

    const hasRuleFields = SCHEDULE_RULE_PAYLOAD_KEYS.some((key) => hasOwn(payload, key))
    if (hasRuleFields) applyScheduleRuleToTask(task, payload, now)
    else recomputeScheduledAtFromRule(task, now)

    const kind = scheduleKindOf(task)
    if (kind === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', `任务 ${task.id} 没有可用的调度规则，不能 rearm`)
    }
    if (requested === 'SCHEDULED_ONCE' && kind !== 'ONCE') {
      throw new DomainError('EXIT_INVALID_COMMAND', `rearm 到 SCHEDULED_ONCE 只能是 ONCE 规则，当前是 ${kind}`)
    }
    if (requested === 'SCHEDULED_POLL' && kind === 'ONCE') {
      throw new DomainError('EXIT_INVALID_COMMAND', 'rearm 到 SCHEDULED_POLL 需要 POLL / CRON 规则，当前是 ONCE')
    }
    if (task.scheduledAt === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', `任务 ${task.id} 的调度规则没有下一次到期，不能 rearm`)
    }

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'task.scheduled',
      createdAt: now,
      payload: scheduleEventPayload(task, { cleared: false, reason: options.reason }),
    })
    const transitioned = this.applyTaskTransition(store, task, requested, {
      note: options.note ?? null,
      reason: options.reason,
    })
    if (!transitioned.ok) return transitioned
    return {
      ok: true,
      result: {
        ...transitioned.result,
        status: requested,
        ...scheduleResultFields(task),
      },
      versions: transitioned.versions,
    }
  }

  /**
   * `schedule.delete`（G2，2026-11-08 用户批准）：定时规则**软删除**。
   *
   * 三条边界：
   * 1. 规则身份清空 + `schedule_enabled=0`，任务行与 occurrence 历史保留（不物理删行，
   *    所以执行历史 / 审计仍可查）；任务进入终态（CANCELLED）后规则不可恢复。
   * 2. 在途 occurrence（EXECUTING / 有 RUNNING Run）**不中断**：任务先落 CANCELLING，
   *    由运行时在 occurrence 结算后走既有取消收口；删除只阻止**后续** occurrence。
   * 3. 已排队 / 等待 / UNKNOWN 的 occurrence 直接 SKIPPED（专用 Step 取消）——否则任务
   *    已取消后它们还会尝试执行，制造「取消后仍产生新事实」的裂缝。
   */
  private handleScheduleDelete(store: EngineStore, command: DomainCommand): CommandResult {
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '删除定时规则')
    const kind = scheduleKindOf(task)
    if (kind === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', `任务 ${task.id} 没有调度规则，不能删除定时规则`)
    }
    const now = this.now()
    const ruleSnapshot = {
      scheduleKind: kind,
      scheduledAt: task.scheduledAt,
      pollIntervalMs: task.pollIntervalMs,
      cronExpression: task.cronExpression ?? null,
      scheduleTimeZone: task.scheduleTimeZone ?? null,
      scheduleEnabled: task.scheduleEnabled !== false,
    }
    const activeRun = listRunRecords(store, { taskId: task.id, limit: this.scanLimit }).find(
      (run) => readRunStatus(run.status) === 'RUNNING',
    )
    let activeOccurrenceKey: string | null = null
    let skippedOccurrences = 0
    for (const occurrence of listScheduleOccurrenceRecords(store, { taskId: task.id, limit: this.scanLimit })) {
      const status = occurrence.status.toUpperCase()
      if (status === 'SUCCEEDED' || status === 'FAILED' || status === 'SKIPPED') continue
      if (status === 'EXECUTING'
        || (activeRun !== undefined && activeRun.occurrenceKey === occurrence.occurrenceKey)) {
        activeOccurrenceKey = occurrence.occurrenceKey
        continue
      }
      // ACCEPTED（排队 / 等待资源）/ WAITING_HUMAN / UNKNOWN：规则删除后不再有执行意义。
      if (status === 'ACCEPTED' || status === 'WAITING_HUMAN' || status === 'UNKNOWN') {
        this.skipOccurrenceForRuleDelete(store, task.id, occurrence.occurrenceKey, now)
        skippedOccurrences += 1
      }
    }

    // 清空规则身份 + 关开关（先落库，再按状态收口；版本由 bumpTask 统一递增一次）。
    let fresh = getTaskRecord(store, task.id) ?? task
    fresh.scheduleKind = null
    fresh.scheduledAt = null
    fresh.pollIntervalMs = null
    fresh.cronExpression = null
    fresh.scheduleTimeZone = null
    fresh.scheduleEnabled = false
    bumpTask(store, fresh, now)
    appendDomainEventRecord(store, {
      taskId: fresh.id,
      type: 'schedule.rule.deleted',
      createdAt: now,
      payload: {
        task_id: fresh.id,
        rule_kind: ruleSnapshot.scheduleKind,
        deleted_at: now,
        history_retained: true,
        in_flight: activeOccurrenceKey !== null,
        active_occurrence_key: activeOccurrenceKey,
        skipped_occurrences: skippedOccurrences,
        previous_rule: ruleSnapshot,
      },
    })

    fresh = getTaskRecord(store, task.id) ?? fresh
    const inFlight = activeOccurrenceKey !== null || activeRun !== undefined
    if (inFlight) {
      // 不中断在途：只把任务停在 CANCELLING；occurrence 结算后由运行时收口到 CANCELLED。
      const status = readTaskStatus(fresh.status)
      if (status === 'RUNNING' || status === 'WAITING_HUMAN'
        || status === 'SCHEDULED_POLL' || status === 'SCHEDULED_ONCE') {
        this.applyTaskTransition(store, fresh, 'CANCELLING', {
          note: '删除定时规则：在途执行不中断，结算后自动取消',
          reason: 'schedule.delete',
        })
      }
    } else {
      this.finalizeDeletedSchedule(store, fresh, now)
    }

    const finalTask = getTaskRecord(store, task.id) ?? fresh
    return {
      ok: true,
      result: {
        taskId: finalTask.id,
        deleted: true,
        ruleKind: ruleSnapshot.scheduleKind,
        historyRetained: true,
        inFlight,
        activeOccurrenceKey,
        skippedOccurrences,
        status: readTaskStatus(finalTask.status),
        scheduleEnabled: false,
        scheduleKind: finalTask.scheduleKind,
        scheduledAt: finalTask.scheduledAt,
      },
      versions: versionsOf(finalTask),
    }
  }

  /** 删除规则时把排队 / 等待 / 未知 occurrence 直接 SKIPPED（专用 Step 同步取消）。 */
  private skipOccurrenceForRuleDelete(store: EngineStore, taskId: string, occurrenceKey: string, now: number): void {
    const task = getTaskRecord(store, taskId)
    const occurrence = getScheduleOccurrenceRecord(store, occurrenceKey)
    if (task === undefined || occurrence === undefined) return
    const status = occurrence.status.toUpperCase()
    if (status !== 'ACCEPTED' && status !== 'WAITING_HUMAN' && status !== 'UNKNOWN') return
    this.settleOccurrenceStep(store, task, occurrence, 'SKIPPED', undefined, now)
    const freshOccurrence = getScheduleOccurrenceRecord(store, occurrenceKey) ?? occurrence
    const updated = {
      ...freshOccurrence,
      status: 'SKIPPED',
      version: freshOccurrence.version + 1,
      updatedAt: now,
      finishedAt: now,
    }
    saveScheduleOccurrenceRecord(store, updated)
    appendDomainEventRecord(store, {
      taskId,
      type: 'schedule.occurrence.transitioned',
      createdAt: now,
      payload: {
        occurrence_key: occurrenceKey,
        task_id: taskId,
        from: status,
        to: 'SKIPPED',
        status: 'SKIPPED',
        version: updated.version,
        trigger_kind: freshOccurrence.triggerKind,
        run_id: null,
        executed_session_id: freshOccurrence.executedSessionId,
        claim_id: freshOccurrence.claimId ?? null,
        error: null,
        note: '定时规则已删除：该 occurrence 不再执行',
      },
    })
  }

  /**
   * 规则删除后的任务收口：先取消未结算步骤，再走状态机
   * （PENDING / FAILED_HALT 直边；其余经 CANCELLING → CANCELLED）。
   * 只在没有活跃 Run 时调用。
   */
  private finalizeDeletedSchedule(store: EngineStore, task: TaskRecord, now: number): void {
    let current = getTaskRecord(store, task.id) ?? task
    const status = readTaskStatus(current.status)
    if (status === 'COMPLETED' || status === 'CANCELLED') return
    for (const step of listStepRecords(store, current.id)) {
      const from = readStepStatus(step.status)
      if (from === 'CHECKED' || from === 'CANCELLED') continue
      if (!canTransition(STEP_TRANSITIONS, from, 'CANCELLED')) continue
      current = getTaskRecord(store, current.id) ?? current
      const freshStep = getStepRecord(store, step.id) ?? step
      freshStep.status = 'CANCELLED'
      freshStep.activeRunId = null
      freshStep.updatedAt = now
      saveStepRecord(store, freshStep)
      bumpTask(store, current, now, { recomputeIndex: true })
      appendDomainEventRecord(store, {
        taskId: current.id,
        type: 'step.transitioned',
        createdAt: now,
        payload: {
          step_id: freshStep.id,
          from,
          to: 'CANCELLED',
          note: '定时规则已删除：未结算步骤取消',
          active_run_id: null,
        },
      })
      current = getTaskRecord(store, current.id) ?? current
    }
    const currentStatus = readTaskStatus(current.status)
    if (currentStatus === 'PENDING' || currentStatus === 'FAILED_HALT') {
      this.applyTaskTransition(store, current, 'CANCELLED', {
        note: '删除定时规则（无在途执行）',
        reason: 'schedule.delete',
      })
      return
    }
    if (currentStatus === 'CANCELLING') {
      this.applyTaskTransition(store, current, 'CANCELLED', {
        note: '删除定时规则：在途执行已结算',
        reason: 'schedule.delete',
      })
      return
    }
    const cancelling = this.applyTaskTransition(store, current, 'CANCELLING', {
      note: '删除定时规则',
      reason: 'schedule.delete',
    })
    if (!cancelling.ok) return
    const fresh = getTaskRecord(store, current.id) ?? current
    this.applyTaskTransition(store, fresh, 'CANCELLED', {
      note: '删除定时规则（任务已取消；历史 occurrence 保留）',
      reason: 'schedule.delete',
    })
  }

  /**
   * 创建一条 occurrence（scan / test 的**唯一写者**）。
   *
   * 纪律（冻结契约 §2.2）：
   * - 只有真正新建 occurrence 时才创建专用 Step（`implicit=1` / `ordinal=-1`）；
   * - 已存在同键 occurrence 时原样返回，不重复建 Step / 事件；
   * - 创建 occurrence 本身不 bump task_version（scan / test 的状态变更各自负责）；
   * - `dry_run` 根本不会进到这里。
   */
  private createOccurrence(
    store: EngineStore,
    task: TaskRecord,
    input: {
      kind: ScheduleKind
      scheduledAt: number | null
      occurrenceAt?: number
      scheduledLocal?: string | null
      policy?: MissedSchedulePolicy
      nextScheduledAt?: number | null
    },
    options: {
      triggerKind: OccurrenceTriggerKind
      status: OccurrenceStatus
      createStep: boolean
      now: number
      occurrenceKey?: string
      routeSessionId?: string | null
    },
  ): ScheduleOccurrenceRecord | undefined {
    const occurrenceKey = options.occurrenceKey
      ?? scheduleWakeKeyOf(task.id, input.kind, Number(input.scheduledAt ?? options.now))
    const existing = getScheduleOccurrenceRecord(store, occurrenceKey)
    if (existing !== undefined) return existing

    let stepId: string | null = null
    if (options.createStep) {
      stepId = occurrenceStepIdOf(occurrenceKey)
      const step: StepRecord = {
        id: stepId,
        taskId: task.id,
        title: options.triggerKind === 'MANUAL_TEST' ? '试运行执行' : '定时执行',
        status: 'PENDING',
        ordinal: -1,
        createdAt: options.now,
        updatedAt: options.now,
        artifact: null,
        dependsOn: [],
        verifier: null,
        sideEffectClass: 'NONE',
        activeRunId: null,
        idempotencyKey: occurrenceKey,
        artifactPath: null,
        summary: null,
        humanPrompt: null,
        scheduleResumeAt: null,
        optional: false,
        implicit: true,
        compensatingAction: null,
      }
      insertStepRecord(store, step)
      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'step.created',
        createdAt: options.now,
        payload: {
          step_ids: [stepId],
          occurrence_key: occurrenceKey,
          implicit_occurrence_step: true,
        },
      })
    }

    const rule = {
      schedule_kind: input.kind,
      scheduled_at: input.scheduledAt,
      occurrence_at: input.occurrenceAt ?? input.scheduledAt,
      scheduled_local: input.scheduledLocal ?? null,
      schedule_time_zone: task.scheduleTimeZone ?? null,
      cron_expression: task.cronExpression ?? null,
      poll_interval_ms: task.pollIntervalMs ?? null,
      missed_schedule_policy: input.policy ?? null,
      next_scheduled_at: input.nextScheduledAt ?? null,
    }
    const occurrence: ScheduleOccurrenceRecord = {
      occurrenceKey,
      taskId: task.id,
      occurrenceStepId: stepId,
      triggerKind: options.triggerKind,
      scheduleKind: input.kind,
      scheduledFor: input.scheduledAt,
      scheduledLocal: input.scheduledLocal ?? null,
      scheduleTimeZone: task.scheduleTimeZone ?? null,
      rule,
      routeSessionId: options.routeSessionId === undefined ? (task.scheduleSessionId ?? null) : options.routeSessionId,
      executedSessionId: null,
      status: options.status,
      attemptCount: 0,
      version: 1,
      lastError: null,
      requestedAt: options.now,
      createdAt: options.now,
      updatedAt: options.now,
      finishedAt: options.status === 'SKIPPED' ? options.now : null,
    }
    insertScheduleOccurrenceRecord(store, occurrence)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'schedule.occurrence.created',
      createdAt: options.now,
      payload: {
        occurrence_key: occurrenceKey,
        task_id: task.id,
        trigger_kind: options.triggerKind,
        schedule_kind: input.kind,
        scheduled_for: input.scheduledAt,
        status: options.status,
        occurrence_step_id: stepId,
        route_session_id: occurrence.routeSessionId,
        version: occurrence.version,
      },
    })
    return occurrence
  }

  private occurrenceTaskToRunning(store: EngineStore, task: TaskRecord, now: number): void {
    const from = readTaskStatus(task.status)
    if (from === 'RUNNING') return
    if (!canTransition(TASK_TRANSITIONS, from, 'RUNNING')) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `任务 ${task.id} 当前 ${from}，occurrence 不能把它拉回 RUNNING`,
      )
    }
    task.status = 'RUNNING'
    bumpTask(store, task, now)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'task.transitioned',
      createdAt: now,
      payload: { task_id: task.id, from, to: 'RUNNING', note: 'occurrence 执行', reason: 'schedule.occurrence' },
    })
  }

  /** 结算 occurrence 关联的 Run（只处理 RUNNING；同目标幂等跳过）。 */
  private settleOccurrenceRun(
    store: EngineStore,
    task: TaskRecord,
    occurrence: ScheduleOccurrenceRecord,
    runId: string | undefined,
    to: RunStatus,
    error: string | null,
    now: number,
    options: { onlyIfRunning: boolean },
  ): void {
    if (runId === undefined) return
    const run = getRunRecord(store, runId)
    if (run === undefined || run.taskId !== task.id) {
      throw new DomainError('EXIT_NOT_FOUND', `Run 不存在或不属于任务 ${task.id}：${runId}`)
    }
    if (run.occurrenceKey !== null && run.occurrenceKey !== undefined && run.occurrenceKey !== occurrence.occurrenceKey) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `Run ${runId} 属于 occurrence ${run.occurrenceKey}，不能替 ${occurrence.occurrenceKey} 结算`,
      )
    }
    const from = readRunStatus(run.status)
    if (from === to) {
      if (run.endedAt === null) {
        run.endedAt = now
        run.updatedAt = now
        saveRunRecord(store, run)
      }
      return
    }
    if (from !== 'RUNNING') return
    if (!canTransition(RUN_TRANSITIONS, from, to)) return
    run.status = to
    run.endedAt = now
    run.updatedAt = now
    if (error !== null) run.error = error
    clearLease(run, now)
    saveRunRecord(store, run)
    const step = getStepRecord(store, run.stepId)
    if (step !== undefined && step.activeRunId === run.id) {
      step.activeRunId = null
      step.updatedAt = now
      saveStepRecord(store, step)
    }
    bumpTask(store, task, now, { recomputeIndex: true })
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'run.transitioned',
      createdAt: now,
      payload: {
        run_id: run.id,
        step_id: run.stepId,
        attempt: run.attempt,
        from,
        to,
        note: 'occurrence 结算',
        occurrence_key: occurrence.occurrenceKey,
      },
    })
  }

  /** 结算 occurrence 专用 Step（不进入用户计划；UNKNOWN 落到 WAITING_HUMAN 等人工对账）。 */
  private settleOccurrenceStep(
    store: EngineStore,
    task: TaskRecord,
    occurrence: ScheduleOccurrenceRecord,
    outcome: OccurrenceStatus,
    runId: string | undefined,
    now: number,
  ): void {
    const stepId = occurrence.occurrenceStepId
    if (stepId === null) return
    const step = getStepRecord(store, stepId)
    if (step === undefined) return
    const target: StepStatus | null = outcome === 'SUCCEEDED'
      ? 'CHECKED'
      : outcome === 'FAILED'
        ? 'FAILED'
        : outcome === 'SKIPPED'
          ? 'CANCELLED'
          : outcome === 'WAITING_HUMAN' || outcome === 'UNKNOWN'
            ? 'WAITING_HUMAN'
            : null
    if (target === null) return
    const from = readStepStatus(step.status)
    if (from === target) {
      if (step.activeRunId !== null && runId !== undefined && step.activeRunId === runId) {
        step.activeRunId = null
        step.updatedAt = now
        saveStepRecord(store, step)
      }
      return
    }
    if (!canTransition(STEP_TRANSITIONS, from, target)) return
    step.status = target
    step.activeRunId = null
    step.updatedAt = now
    if (target === 'CHECKED') step.summary = '定时 occurrence 执行完成（隐式步骤，不进入用户计划）'
    if (target === 'WAITING_HUMAN' && step.humanPrompt === null) {
      step.humanPrompt = outcome === 'UNKNOWN' ? '结果未知：先对账再恢复' : '定时执行等待人工处理'
    }
    saveStepRecord(store, step)
    bumpTask(store, task, now)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'step.transitioned',
      createdAt: now,
      payload: {
        step_id: step.id,
        from,
        to: target,
        occurrence_key: occurrence.occurrenceKey,
        ...(runId === undefined ? {} : { run_id: runId }),
        implicit_occurrence_step: true,
      },
    })
  }

  /**
   * occurrence → Task 状态落点（冻结契约 §3）。
   *
   * MANUAL_TEST 永远不改正式 Task.status / next / enabled；正式触发才按结果映射。
   * 暂停（enabled=0）不被成功结算撤销：rearm 只写状态 / next，enabled 保持当前值。
   */
  private applyOccurrenceTaskOutcome(
    store: EngineStore,
    task: TaskRecord,
    occurrence: ScheduleOccurrenceRecord,
    outcome: OccurrenceStatus,
    failureKind: 'ROUTE' | 'EXECUTION' | 'UNRETRYABLE' | undefined,
    now: number,
  ): void {
    if (occurrence.triggerKind !== 'SCHEDULED') return
    const kind = occurrence.scheduleKind === null ? null : String(occurrence.scheduleKind).toUpperCase()
    const status = readTaskStatus(task.status)

    if (outcome === 'ACCEPTED') {
      if (status === 'WAITING_HUMAN' || status === 'FAILED_HALT' || status === 'SCHEDULED_POLL' || status === 'SCHEDULED_ONCE') {
        this.occurrenceTaskToRunning(store, task, now)
      }
      if (!task.scheduleEnabled) {
        task.scheduleEnabled = true
        bumpTask(store, task, now)
      }
      return
    }

    if (outcome === 'SUCCEEDED') {
      if (kind === 'POLL' || kind === 'CRON') this.rearmOccurrenceTask(store, task, now)
      return
    }

    if (outcome === 'FAILED') {
      const retryable = (kind === 'POLL' || kind === 'CRON') && failureKind !== 'ROUTE' && failureKind !== 'UNRETRYABLE'
      if (retryable) {
        this.rearmOccurrenceTask(store, task, now)
        return
      }
      // 路由 / 配置类失败：不留在 RUNNING 悬空，也不当可重试执行失败；等用户修复后显式恢复。
      if (failureKind === 'ROUTE' && status === 'RUNNING') {
        task.scheduleEnabled = false
        task.status = 'WAITING_HUMAN'
        bumpTask(store, task, now)
        appendDomainEventRecord(store, {
          taskId: task.id,
          type: 'task.transitioned',
          createdAt: now,
          payload: {
            task_id: task.id,
            from: status,
            to: 'WAITING_HUMAN',
            note: 'occurrence 路由 / 配置失败',
            reason: 'schedule.occurrence',
            occurrence_key: occurrence.occurrenceKey,
          },
        })
        return
      }
      task.scheduleEnabled = false
      if (status === 'RUNNING') {
        task.status = 'FAILED_HALT'
        bumpTask(store, task, now)
        appendDomainEventRecord(store, {
          taskId: task.id,
          type: 'task.transitioned',
          createdAt: now,
          payload: {
            task_id: task.id,
            from: status,
            to: 'FAILED_HALT',
            note: 'occurrence 失败（不可重试）',
            reason: 'schedule.occurrence',
            occurrence_key: occurrence.occurrenceKey,
          },
        })
      } else {
        bumpTask(store, task, now)
      }
      return
    }

    if (outcome === 'WAITING_HUMAN' || outcome === 'UNKNOWN') {
      // WAITING_HUMAN / UNKNOWN 都暂停后续 occurrence，保留规则身份与已提交的 next。
      task.scheduleEnabled = false
      if (status === 'RUNNING') {
        task.status = 'WAITING_HUMAN'
        bumpTask(store, task, now)
        appendDomainEventRecord(store, {
          taskId: task.id,
          type: 'task.transitioned',
          createdAt: now,
          payload: {
            task_id: task.id,
            from: status,
            to: 'WAITING_HUMAN',
            note: outcome === 'UNKNOWN' ? 'occurrence 结果未知：先对账' : 'occurrence 等待人工处理',
            reason: 'schedule.occurrence',
            occurrence_key: occurrence.occurrenceKey,
          },
        })
      } else if (!task.scheduleEnabled) {
        bumpTask(store, task, now)
      }
      return
    }
  }

  /**
   * 正式周期 occurrence 结算后的 rearm（POLL / CRON → SCHEDULED_POLL）。
   *
   * 不重置 enabled（执行期间暂停保持 0）；不主动跳过错过的 next——scan 会按错过策略
   * 最多补一次，然后推进到未来。
   */
  private rearmOccurrenceTask(store: EngineStore, task: TaskRecord, now: number): void {
    if (readTaskStatus(task.status) !== 'RUNNING') return
    const activeRun = listRunRecords(store, { taskId: task.id, limit: this.scanLimit }).find(
      (run) => readRunStatus(run.status) === 'RUNNING',
    )
    if (activeRun !== undefined) return
    const kind = scheduleKindOf(task)
    if (kind !== 'POLL' && kind !== 'CRON') return
    if (task.scheduledAt === null) {
      if (kind === 'POLL') {
        if (task.pollIntervalMs === null) return
        task.scheduledAt = now + task.pollIntervalMs
      } else {
        try {
          task.scheduledAt = firstCronOccurrence(cronRuleOf(task), now)
        } catch {
          return
        }
      }
    }
    const from = readTaskStatus(task.status)
    task.status = 'SCHEDULED_POLL'
    bumpTask(store, task, now)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'task.transitioned',
      createdAt: now,
      payload: {
        task_id: task.id,
        from,
        to: 'SCHEDULED_POLL',
        note: 'occurrence 结算 rearm',
        reason: 'schedule.occurrence',
        schedule_kind: task.scheduleKind,
        scheduled_at: task.scheduledAt,
        schedule_enabled: task.scheduleEnabled !== false,
      },
    })
  }

  private handleScheduleScan(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const graceMs = optionalNonNegativeInteger(payload.grace_ms, 'payload.grace_ms') ?? 0
    const dryRun = optionalBoolean(payload.dry_run, 'payload.dry_run') ?? false
    const now = this.now()
    const tasks = listTaskRecords(store, this.scanLimit)
    const plan = planScheduleScan({ tasks, now, graceMs })
    const byId = new Map(tasks.map((task) => [task.id, task]))
    /**
     * 每个候选先查 `schedule.woken` / 已有 occurrence：
     * - 已受理（woken）→ 不创建 occurrence / Step，也不重复写 triggered / skipped；
     * - occurrence 已存在但 woken 缺失（scan→wake 崩溃窗口）→ 本次不重复 scan，
     *   由 `recoverScheduledOccurrences()` 补 woken 后继续。
     */
    const settled = (candidate: { taskId: string; kind: ScheduleKind; scheduledAt: number }): boolean => {
      const key = scheduleWakeKeyOf(candidate.taskId, candidate.kind, candidate.scheduledAt)
      if (findDomainEventByPayloadKey(store, candidate.taskId, 'schedule.woken', key) !== undefined) return true
      return getScheduleOccurrenceRecord(store, key) !== undefined
    }
    const actionable = {
      triggered: plan.triggered.filter((candidate) => !settled(candidate)),
      skipped: plan.skipped.filter((candidate) => !settled(candidate)),
      ask: plan.ask.filter((candidate) => !settled(candidate)),
    }

    const triggered = actionable.triggered.map((candidate) => ({
      task_id: candidate.taskId,
      from: candidate.from,
      kind: candidate.kind,
      scheduled_at: candidate.scheduledAt,
      occurrence_at: candidate.occurrenceAt,
      scheduled_local: candidate.scheduledLocal,
      next_scheduled_at: candidate.nextScheduledAt,
      missed: candidate.missed,
      task_version: byId.get(candidate.taskId)?.taskVersion ?? 0,
      idempotency_key: scheduleWakeKeyOf(candidate.taskId, candidate.kind, candidate.scheduledAt),
      occurrence_key: null as string | null,
      occurrence_step_id: null as string | null,
    }))
    const skipped = actionable.skipped.map((candidate) => ({
      task_id: candidate.taskId,
      kind: candidate.kind,
      scheduled_at: candidate.scheduledAt,
      occurrence_at: candidate.occurrenceAt,
      scheduled_local: candidate.scheduledLocal,
      next_scheduled_at: candidate.nextScheduledAt,
      missed: candidate.missed,
      advanced: (candidate.kind === 'POLL' || candidate.kind === 'CRON') && candidate.nextScheduledAt !== null,
      task_version: byId.get(candidate.taskId)?.taskVersion ?? 0,
      idempotency_key: scheduleWakeKeyOf(candidate.taskId, candidate.kind, candidate.scheduledAt),
      occurrence_key: null as string | null,
      occurrence_step_id: null as string | null,
    }))
    const ask = actionable.ask.map((candidate) => ({
      task_id: candidate.taskId,
      kind: candidate.kind,
      scheduled_at: candidate.scheduledAt,
      occurrence_at: candidate.occurrenceAt,
      scheduled_local: candidate.scheduledLocal,
      missed: candidate.missed,
      suggestion: '需要向用户确认：补发（RESCHEDULE）或跳过（SKIP）；本命令把任务停在 WAITING_HUMAN，等人工处置。',
      task_version: byId.get(candidate.taskId)?.taskVersion ?? 0,
      to: 'WAITING_HUMAN',
      idempotency_key: scheduleWakeKeyOf(candidate.taskId, candidate.kind, candidate.scheduledAt),
      occurrence_key: null as string | null,
      occurrence_step_id: null as string | null,
    }))
    const report = { triggered, skipped, ask, dry_run: dryRun }
    if (dryRun) return { ok: true, result: report, versions: zeroVersions() }

    for (const candidate of actionable.triggered) {
      const task = getTaskRecord(store, candidate.taskId)
      if (task === undefined) continue
      const from = readTaskStatus(task.status)
      if (!canTransition(TASK_TRANSITIONS, from, 'RUNNING')) continue
      const occurrence = this.createOccurrence(store, task, candidate, {
        triggerKind: 'SCHEDULED',
        status: 'ACCEPTED',
        createStep: true,
        now,
      })
      if (occurrence === undefined) continue
      task.status = 'RUNNING'
      // 冻结契约 §4.3：POLL / CRON 在 RUNNING 期间保留为规则事实；ONCE 触发后清空。
      task.scheduleKind = candidate.kind === 'ONCE' ? null : candidate.kind
      task.lastTriggerAt = now
      if (candidate.kind === 'ONCE') {
        task.scheduledAt = null
      } else {
        // 无法推进（缺周期 / 规则耗尽）时保留原到期时间，下次扫描会再判一次，不会静默丢唤醒。
        task.scheduledAt = candidate.nextScheduledAt ?? candidate.scheduledAt
      }
      bumpTask(store, task, now)

      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'schedule.triggered',
        createdAt: now,
        payload: {
          task_id: task.id,
          from,
          to: 'RUNNING',
          kind: candidate.kind,
          scheduled_at: candidate.scheduledAt,
          occurrence_at: candidate.occurrenceAt,
          scheduled_local: candidate.scheduledLocal,
          schedule_time_zone: task.scheduleTimeZone ?? null,
          next_scheduled_at: task.scheduledAt,
          missed: candidate.missed,
          policy: candidate.policy,
          last_trigger_at: now,
          idempotency_key: scheduleWakeKeyOf(task.id, candidate.kind, candidate.scheduledAt),
          occurrence_key: occurrence.occurrenceKey,
          occurrence_status: occurrence.status,
        },
      })
      const entry = triggered.find((item) => item.task_id === task.id)
      if (entry !== undefined) {
        entry.task_version = task.taskVersion
        entry.occurrence_key = occurrence.occurrenceKey
        entry.occurrence_step_id = occurrence.occurrenceStepId
      }
    }

    for (const candidate of actionable.skipped) {
      const task = getTaskRecord(store, candidate.taskId)
      if (task === undefined) continue
      const occurrence = this.createOccurrence(store, task, candidate, {
        triggerKind: 'SCHEDULED',
        status: 'SKIPPED',
        createStep: false,
        now,
      })
      if (occurrence === undefined) continue
      const advanced = (candidate.kind === 'POLL' || candidate.kind === 'CRON') && candidate.nextScheduledAt !== null
      if (advanced) {
        task.scheduledAt = candidate.nextScheduledAt
        bumpTask(store, task, now)
      }
      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'schedule.skipped',
        createdAt: now,
        payload: {
          task_id: task.id,
          kind: candidate.kind,
          scheduled_at: candidate.scheduledAt,
          occurrence_at: candidate.occurrenceAt,
          scheduled_local: candidate.scheduledLocal,
          next_scheduled_at: task.scheduledAt,
          missed: candidate.missed,
          policy: candidate.policy,
          advanced,
          idempotency_key: scheduleWakeKeyOf(task.id, candidate.kind, candidate.scheduledAt),
          occurrence_key: occurrence.occurrenceKey,
          occurrence_status: occurrence.status,
        },
      })
      const entry = skipped.find((item) => item.task_id === task.id)
      if (entry !== undefined) {
        entry.task_version = task.taskVersion
        entry.occurrence_key = occurrence.occurrenceKey
        entry.occurrence_step_id = occurrence.occurrenceStepId
      }
    }

    for (const candidate of actionable.ask) {
      const task = getTaskRecord(store, candidate.taskId)
      if (task === undefined) continue
      const statusFrom = readTaskStatus(task.status)
      if (!canTransition(TASK_TRANSITIONS, statusFrom, 'WAITING_HUMAN')) continue
      const occurrence = this.createOccurrence(store, task, candidate, {
        triggerKind: 'SCHEDULED',
        status: 'WAITING_HUMAN',
        createStep: false,
        now,
      })
      if (occurrence === undefined) continue
      const from = statusFrom
      task.status = 'WAITING_HUMAN'
      task.scheduledAt = null
      task.scheduleEnabled = false
      bumpTask(store, task, now)

      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'schedule.missed',
        createdAt: now,
        payload: {
          task_id: task.id,
          kind: candidate.kind,
          scheduled_at: candidate.scheduledAt,
          occurrence_at: candidate.occurrenceAt,
          scheduled_local: candidate.scheduledLocal,
          missed: candidate.missed,
          policy: candidate.policy,
          from,
          to: 'WAITING_HUMAN',
          schedule_kind: task.scheduleKind,
          schedule_enabled: false,
          suggestion: '补发或跳过，等用户选择（补发 = 重新排程；跳过 = 保持人工处置）',
          idempotency_key: scheduleWakeKeyOf(task.id, candidate.kind, candidate.scheduledAt),
          occurrence_key: occurrence.occurrenceKey,
          occurrence_status: occurrence.status,
        },
      })
      const entry = ask.find((item) => item.task_id === task.id)
      if (entry !== undefined) {
        entry.task_version = task.taskVersion
        entry.occurrence_key = occurrence.occurrenceKey
        entry.occurrence_step_id = occurrence.occurrenceStepId
      }
    }

    return { ok: true, result: report, versions: zeroVersions() }
  }

  private handleScheduleTest(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '试运行定时任务')
    const now = this.now()
    const commandId = requiredText(payload.command_id, 'payload.command_id')
    const kind = scheduleKindOf(task) ?? (task.scheduleKind === null ? null : String(task.scheduleKind).toUpperCase() as ScheduleKind)
    if (kind === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', `任务 ${task.id} 没有调度规则，不能试运行`)
    }
    const occurrenceKey = scheduleManualTestKeyOf(task.id, commandId)
    const existing = getScheduleOccurrenceRecord(store, occurrenceKey)
    if (existing !== undefined) {
      return {
        ok: true,
        result: {
          occurrenceKey,
          taskId: task.id,
          status: existing.status,
          occurrenceStepId: existing.occurrenceStepId,
          deduplicated: true,
        },
        versions: versionsOf(task),
      }
    }
    const route = hasOwn(payload, 'route_session_id')
      ? (optionalText(payload.route_session_id, 'payload.route_session_id') ?? null)
      : task.scheduleSessionId
    const occurrence = this.createOccurrence(store, task, {
      kind,
      scheduledAt: null,
      occurrenceAt: undefined,
      scheduledLocal: null,
    }, {
      triggerKind: 'MANUAL_TEST',
      status: 'ACCEPTED',
      createStep: true,
      now,
      occurrenceKey,
      routeSessionId: route,
    })
    if (occurrence === undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `试运行 occurrence 创建失败：${occurrenceKey}`)
    }
    return {
      ok: true,
      result: {
        occurrenceKey,
        taskId: task.id,
        status: occurrence.status,
        occurrenceStepId: occurrence.occurrenceStepId,
        routeSessionId: occurrence.routeSessionId,
        deduplicated: false,
      },
      versions: versionsOf(task),
    }
  }

  private handleScheduleOccurrenceTransition(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const occurrence = loadOccurrenceForCommand(store, task, payload.occurrence_key)
    assertOccurrenceVersion(occurrence, payload.expected_occurrence_version)
    const to = parseTargetStatus(OCCURRENCE_STATUSES, payload.to, 'payload.to')
    const from = occurrence.status.toUpperCase() as OccurrenceStatus
    if (!canTransition(OCCURRENCE_TRANSITIONS, from, to)) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `occurrence ${occurrence.occurrenceKey} 非法转移 ${from} → ${to}；白名单允许：${formatTargets(allowedTargets(OCCURRENCE_TRANSITIONS, from))}`,
      )
    }
    const now = this.now()
    const runId = optionalText(payload.run_id, 'payload.run_id')
    const failureKind = optionalText(payload.failure_kind, 'payload.failure_kind') as
      | 'ROUTE'
      | 'EXECUTION'
      | 'UNRETRYABLE'
      | undefined
    const error = payload.error === undefined || payload.error === null
      ? null
      : optionalText(payload.error, 'payload.error') ?? null

    if (to === 'EXECUTING') {
      if (occurrence.triggerKind === 'SCHEDULED') this.occurrenceTaskToRunning(store, task, now)
    }
    if (to === 'SUCCEEDED' || to === 'FAILED' || to === 'UNKNOWN') {
      const runStatus = to === 'SUCCEEDED' ? 'SUCCEEDED' : to === 'UNKNOWN' ? 'UNKNOWN' : 'FAILED'
      this.settleOccurrenceRun(store, task, occurrence, runId, runStatus, error, now, { onlyIfRunning: true })
      this.settleOccurrenceStep(store, task, occurrence, to, runId, now)
      this.applyOccurrenceTaskOutcome(store, task, occurrence, to, failureKind, now)
    }
    if (to === 'WAITING_HUMAN') {
      this.settleOccurrenceStep(store, task, occurrence, to, runId, now)
      this.applyOccurrenceTaskOutcome(store, task, occurrence, to, failureKind, now)
    }
    if (to === 'SKIPPED') {
      this.settleOccurrenceStep(store, task, occurrence, to, undefined, now)
    }
    if (to === 'ACCEPTED') {
      this.applyOccurrenceTaskOutcome(store, task, occurrence, to, failureKind, now)
    }

    const fresh = getTaskRecord(store, task.id) ?? task
    const updated: ScheduleOccurrenceRecord = {
      ...occurrence,
      status: to,
      version: occurrence.version + 1,
      updatedAt: now,
      lastError: error,
      executedSessionId: to === 'EXECUTING'
        ? (optionalText(payload.executed_session_id, 'payload.executed_session_id') ?? occurrence.executedSessionId)
        : occurrence.executedSessionId,
      attemptCount: to === 'EXECUTING' ? occurrence.attemptCount + 1 : occurrence.attemptCount,
      finishedAt: to === 'SUCCEEDED' || to === 'FAILED' || to === 'SKIPPED' ? now : occurrence.finishedAt,
      claimId: to === 'EXECUTING'
        ? (optionalText(payload.claim_id, 'payload.claim_id') ?? occurrence.claimId ?? null)
        : occurrence.claimId ?? null,
    }
    if (to === 'EXECUTING' && updated.claimId !== null && updated.claimId !== undefined) {
      assertClaimForExecution(store, updated.claimId, task.id)
    }
    saveScheduleOccurrenceRecord(store, updated)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'schedule.occurrence.transitioned',
      createdAt: now,
      payload: {
        occurrence_key: occurrence.occurrenceKey,
        task_id: task.id,
        from,
        to,
        status: to,
        version: updated.version,
        trigger_kind: occurrence.triggerKind,
        run_id: runId ?? null,
        executed_session_id: updated.executedSessionId,
        claim_id: updated.claimId ?? null,
        error,
        ...(optionalText(payload.note, 'payload.note') === undefined
          ? {}
          : { note: optionalText(payload.note, 'payload.note') }),
      },
    })
    return {
      ok: true,
      result: {
        occurrenceKey: occurrence.occurrenceKey,
        taskId: task.id,
        from,
        to,
        status: to,
        version: updated.version,
        occurrenceStepId: occurrence.occurrenceStepId,
        taskVersion: fresh.taskVersion,
        taskStatus: readTaskStatus(fresh.status),
      },
      versions: versionsOf(fresh),
    }
  }

  /**
   * `schedule.occurrence.wait`：等待资源（当前仅 SESSION_BUSY）的持久事实。
   *
   * 状态保持 ACCEPTED，不推进 task_version、不碰 Task.status / enabled / occupancy。
   * 同一 occurrence 已带同一 `last_error` 时幂等返回 `changed:false`（不重写、不发通知）。
   */
  private handleScheduleOccurrenceWait(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const occurrence = loadOccurrenceForCommand(store, task, payload.occurrence_key)
    assertOccurrenceVersion(occurrence, payload.expected_occurrence_version)
    const reason = requiredText(payload.reason, 'payload.reason')
    if (reason !== 'SESSION_BUSY') {
      throw new DomainError('EXIT_INVALID_COMMAND', `payload.reason 只支持 SESSION_BUSY，收到 ${JSON.stringify(reason)}`)
    }
    const status = occurrence.status.toUpperCase()
    const taskStatus = readTaskStatus(task.status)
    if (status !== 'ACCEPTED' || taskStatus === 'COMPLETED' || taskStatus === 'CANCELLED') {
      return {
        ok: true,
        result: {
          occurrenceKey: occurrence.occurrenceKey,
          taskId: task.id,
          status,
          version: occurrence.version,
          changed: false,
        },
        versions: versionsOf(task),
      }
    }
    if (occurrence.lastError === reason) {
      return {
        ok: true,
        result: {
          occurrenceKey: occurrence.occurrenceKey,
          taskId: task.id,
          status,
          version: occurrence.version,
          changed: false,
        },
        versions: versionsOf(task),
      }
    }
    const now = this.now()
    const updated: ScheduleOccurrenceRecord = {
      ...occurrence,
      lastError: reason,
      version: occurrence.version + 1,
      updatedAt: now,
    }
    saveScheduleOccurrenceRecord(store, updated)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'schedule.occurrence.waiting',
      createdAt: now,
      payload: {
        occurrence_key: occurrence.occurrenceKey,
        task_id: task.id,
        status: 'ACCEPTED',
        version: updated.version,
        reason,
      },
    })
    return {
      ok: true,
      result: {
        occurrenceKey: occurrence.occurrenceKey,
        taskId: task.id,
        status: 'ACCEPTED',
        version: updated.version,
        changed: true,
        reason,
      },
      versions: versionsOf(task),
    }
  }

  private handleScheduleOccurrenceResume(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const occurrence = loadOccurrenceForCommand(store, task, payload.occurrence_key)
    assertOccurrenceVersion(occurrence, payload.expected_occurrence_version)
    if (occurrence.status.toUpperCase() !== 'WAITING_HUMAN') {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `occurrence ${occurrence.occurrenceKey} 当前 ${occurrence.status}；只有 WAITING_HUMAN 可以显式恢复`,
      )
    }
    if (occurrence.occurrenceStepId === null) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `occurrence ${occurrence.occurrenceKey} 是策略 ASK / SKIP（没有执行 Step）：请用 rearm 重新排程，不按执行失败恢复`,
      )
    }
    const now = this.now()
    if (occurrence.triggerKind === 'SCHEDULED') {
      this.occurrenceTaskToRunning(store, task, now)
      if (!task.scheduleEnabled) {
        task.scheduleEnabled = true
        bumpTask(store, task, now)
      }
    }
    const updated: ScheduleOccurrenceRecord = {
      ...occurrence,
      status: 'ACCEPTED',
      version: occurrence.version + 1,
      updatedAt: now,
      lastError: null,
      finishedAt: null,
    }
    saveScheduleOccurrenceRecord(store, updated)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'schedule.occurrence.transitioned',
      createdAt: now,
      payload: {
        occurrence_key: occurrence.occurrenceKey,
        task_id: task.id,
        from: 'WAITING_HUMAN',
        to: 'ACCEPTED',
        status: 'ACCEPTED',
        version: updated.version,
        trigger_kind: occurrence.triggerKind,
        note: optionalText(payload.note, 'payload.note') ?? null,
        resumed: true,
      },
    })
    const fresh = getTaskRecord(store, task.id) ?? task
    return {
      ok: true,
      result: {
        occurrenceKey: occurrence.occurrenceKey,
        taskId: task.id,
        status: 'ACCEPTED',
        version: updated.version,
        occurrenceStepId: occurrence.occurrenceStepId,
        taskVersion: fresh.taskVersion,
      },
      versions: versionsOf(fresh),
    }
  }

  private handleScheduleOccurrenceReconcile(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const occurrence = loadOccurrenceForCommand(store, task, payload.occurrence_key)
    assertOccurrenceVersion(occurrence, payload.expected_occurrence_version)
    if (occurrence.status.toUpperCase() !== 'UNKNOWN') {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `occurrence ${occurrence.occurrenceKey} 当前 ${occurrence.status}；只有 UNKNOWN 需要对账`,
      )
    }
    const decision = requiredText(payload.decision, 'payload.decision').toUpperCase()
    if (decision !== 'RESUME' && decision !== 'ABANDON') {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.decision 必须是 RESUME / ABANDON')
    }
    const evidence = payload.evidence
    if (typeof evidence !== 'object' || evidence === null || Array.isArray(evidence) || Object.keys(evidence).length === 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.evidence 必须是非空对象（对账证据不能为空）')
    }
    const now = this.now()
    const to = decision === 'RESUME' ? 'ACCEPTED' : 'FAILED'
    if (decision === 'RESUME') {
      if (occurrence.triggerKind === 'SCHEDULED') {
        this.occurrenceTaskToRunning(store, task, now)
        if (!task.scheduleEnabled) {
          task.scheduleEnabled = true
          bumpTask(store, task, now)
        }
      }
    } else if (occurrence.triggerKind === 'SCHEDULED') {
      this.applyOccurrenceTaskOutcome(store, task, occurrence, 'FAILED', 'UNRETRYABLE', now)
    }
    const updated: ScheduleOccurrenceRecord = {
      ...occurrence,
      status: to,
      version: occurrence.version + 1,
      updatedAt: now,
      lastError: decision === 'ABANDON' ? 'reconciled_abandoned' : null,
      finishedAt: decision === 'ABANDON' ? now : null,
    }
    saveScheduleOccurrenceRecord(store, updated)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'schedule.occurrence.transitioned',
      createdAt: now,
      payload: {
        occurrence_key: occurrence.occurrenceKey,
        task_id: task.id,
        from: 'UNKNOWN',
        to,
        status: to,
        version: updated.version,
        trigger_kind: occurrence.triggerKind,
        decision,
        evidence,
        note: optionalText(payload.note, 'payload.note') ?? null,
        reconciled: true,
      },
    })
    const fresh = getTaskRecord(store, task.id) ?? task
    return {
      ok: true,
      result: {
        occurrenceKey: occurrence.occurrenceKey,
        taskId: task.id,
        status: to,
        version: updated.version,
        decision,
        taskVersion: fresh.taskVersion,
        taskStatus: readTaskStatus(fresh.status),
      },
      versions: versionsOf(fresh),
    }
  }

  private handleScheduleWake(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '登记定时唤醒')
    const idempotencyKey = requiredText(payload.idempotency_key, 'payload.idempotency_key')
    const kind = parseTargetStatus(SCHEDULE_KINDS, payload.kind, 'payload.kind')
    const scheduledAt = requiredInteger(payload.scheduled_at, 'payload.scheduled_at')
    const action = parseTargetStatus(SCHEDULE_WAKE_ACTIONS, payload.action, 'payload.action')
    const expectedKey = scheduleWakeKeyOf(task.id, kind, scheduledAt)
    if (idempotencyKey !== expectedKey) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `定时唤醒幂等键不匹配：应为 ${expectedKey}，收到 ${idempotencyKey}`
        + '（键必须由 task_id / kind / scheduled_at 稳定派生，不得含 attempt）。',
      )
    }

    const existing = findDomainEventByPayloadKey(store, task.id, 'schedule.woken', idempotencyKey)
    const summary = {
      taskId: task.id,
      idempotencyKey,
      kind,
      scheduledAt,
      action,
    }
    if (existing !== undefined) {
      return {
        ok: true,
        result: { ...summary, woken: false, deduplicated: true, wokenAt: existing.createdAt },
        versions: versionsOf(task),
      }
    }

    const now = this.now()
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'schedule.woken',
      createdAt: now,
      payload: {
        task_id: task.id,
        idempotency_key: idempotencyKey,
        kind,
        scheduled_at: scheduledAt,
        action,
        woken_at: now,
      },
    })
    return {
      ok: true,
      result: { ...summary, woken: true, deduplicated: false, wokenAt: now },
      versions: versionsOf(task),
    }
  }


  private handleRecoveryScan(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const cancellationGraceMs =
      optionalNonNegativeInteger(payload.cancellation_grace_ms, 'payload.cancellation_grace_ms') ?? 0
    const dryRun = optionalBoolean(payload.dry_run, 'payload.dry_run') ?? false
    const snapshot = this.snapshot()
    const plan = planRecoveryScan({ ...snapshot, cancellationGraceMs })
    const externalUnknown: Array<{ call_id: string; session_id: string | null; name: string }> = []

    const buildReport = (): Record<string, unknown> => ({
      reaped: plan.reaps.map((candidate) => {
        const task = getTaskRecord(store, candidate.taskId)
        return {
          task_id: candidate.taskId,
          step_id: candidate.stepId,
          run_id: candidate.runId,
          verdict: candidate.verdict,
          run_from: candidate.runFrom,
          step_from: candidate.stepFrom,
          step_to: candidate.verdict === 'UNKNOWN' ? 'WAITING_HUMAN' : 'FAILED',
          evidence: candidate.evidence,
          task_version: task?.taskVersion ?? 0,
        }
      }),
      external_unknown: dryRun
        ? listToolCallRecords(store, { limit: this.scanLimit })
          .filter((call) => call.taskId === null && readToolCallStatus(call.status) === 'RUNNING')
          .map((call) => ({ call_id: call.id, session_id: call.sessionId, name: call.name }))
        : externalUnknown,
      completed: plan.completedRuns.map((candidate) => ({
        task_id: candidate.taskId,
        step_id: candidate.stepId,
        run_id: candidate.runId,
        verdict: 'SUCCEEDED',
        run_from: candidate.runFrom,
        step_from: candidate.stepFrom,
        step_to: 'CHECKED',
        evidence: candidate.evidence,
      })),
      cancelling_overdue: plan.cancellingOverdue.map((entry) => ({
        task_id: entry.taskId,
        since_ms: entry.sinceMs,
        overdue_ms: entry.overdueMs,
      })),
      dry_run: dryRun,
    })

    if (dryRun) return { ok: true, result: buildReport(), versions: zeroVersions() }

    const now = snapshot.now
    const affected = new Set<string>()
    for (const candidate of plan.reaps) {
      const run = getRunRecord(store, candidate.runId)
      const step = getStepRecord(store, candidate.stepId)
      if (run === undefined || step === undefined) continue
      const runFrom = readRunStatus(run.status)
      const stepFrom = readStepStatus(step.status)
      if (!canTransition(RUN_TRANSITIONS, runFrom, candidate.verdict)) continue
      const stepTo = candidate.verdict === 'UNKNOWN' ? 'WAITING_HUMAN' : 'FAILED'
      if (!canTransition(STEP_TRANSITIONS, stepFrom, stepTo)) continue

      run.status = candidate.verdict
      run.endedAt = now
      run.updatedAt = now
      if (candidate.verdict === 'FAILED') run.error = '租约过期，无在途副作用（可安全重试）'
      clearLease(run, now)
      saveRunRecord(store, run)
      if (candidate.verdict === 'UNKNOWN') {
        // 否则同进程 / 重启后的同参重试只能从 Run 状态间接推断。
        for (const call of listToolCallRecords(store, { runId: run.id })) {
          if (readToolCallStatus(call.status) !== 'RUNNING') continue
          call.status = 'UNKNOWN'
          call.resultRef = call.resultRef ?? 'runtime:crash-recovery'
          call.updatedAt = now
          saveToolCallRecord(store, call)
        }
      }

      step.status = stepTo
      step.activeRunId = null
      step.updatedAt = now
      saveStepRecord(store, step)
      affected.add(candidate.taskId)

      appendDomainEventRecord(store, {
        taskId: candidate.taskId,
        type: 'run.recovered',
        createdAt: now,
        payload: {
          run_id: run.id,
          step_id: step.id,
          attempt: run.attempt,
          run_from: runFrom,
          run_to: candidate.verdict,
          step_from: stepFrom,
          step_to: stepTo,
          verdict: candidate.verdict,
          evidence: candidate.evidence,
        },
      })
    }

    // F4：完成窗口（release→finish 之间崩溃）——CHECKED 步骤的僵尸 Run 收尾为 SUCCEEDED。
    // 不回退步骤、不重放、不改写历史：只把「收尾漏了一步」补上。
    for (const candidate of plan.completedRuns) {
      const run = getRunRecord(store, candidate.runId)
      const step = getStepRecord(store, candidate.stepId)
      if (run === undefined || step === undefined) continue
      const runFrom = readRunStatus(run.status)
      if (!canTransition(RUN_TRANSITIONS, runFrom, 'SUCCEEDED')) continue
      run.status = 'SUCCEEDED'
      run.endedAt = now
      run.updatedAt = now
      run.error = null
      clearLease(run, now)
      saveRunRecord(store, run)
      if (step.activeRunId === run.id) {
        step.activeRunId = null
        step.updatedAt = now
        saveStepRecord(store, step)
      }
      affected.add(candidate.taskId)
      appendDomainEventRecord(store, {
        taskId: candidate.taskId,
        type: 'run.recovered',
        createdAt: now,
        payload: {
          run_id: run.id,
          step_id: step.id,
          attempt: run.attempt,
          run_from: runFrom,
          run_to: 'SUCCEEDED',
          step_from: 'CHECKED',
          step_to: 'CHECKED',
          verdict: 'SUCCEEDED',
          evidence: candidate.evidence,
        },
      })
    }

    for (const call of listToolCallRecords(store, { limit: this.scanLimit })) {
      if (call.taskId !== null || readToolCallStatus(call.status) !== 'RUNNING') continue
      call.status = 'UNKNOWN'
      call.resultRef = call.resultRef ?? 'runtime:crash-recovery'
      call.updatedAt = now
      saveToolCallRecord(store, call)
      externalUnknown.push({ call_id: call.id, session_id: call.sessionId, name: call.name })
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'tool_call.transitioned',
        createdAt: now,
        payload: {
          call_id: call.id,
          from: 'RUNNING',
          to: 'UNKNOWN',
          task_id: null,
          session_id: call.sessionId,
          name: call.name,
        },
      })
    }
    // 每个被处置的任务各 +1（一个 scan 命令算一条命令；任务内多个 Run 只升一次版本）。
    for (const taskId of affected) {
      const task = getTaskRecord(store, taskId)
      if (task !== undefined) bumpTask(store, task, now, { recomputeIndex: true })
    }

    return { ok: true, result: buildReport(), versions: zeroVersions() }
  }


  private assertCompletionProposed(store: EngineStore, task: TaskRecord): void {
    if (!this.requireCompletionProposal) return
    const contract = getContractRecord(store, task.id, task.contractVersion)
    if (contract === undefined) {
      throw new DomainError(
        'EXIT_NOT_FOUND',
        `任务 ${task.id} 缺少当前契约版本 v${task.contractVersion} 的记录；无法判定验收项是否闭合`,
      )
    }
    // 契约里的重复条目按集合语义去重（「精确覆盖」比的是集合，不是出现次数）。
    const acceptance = [...new Set(normalizeContract(contract.content).acceptance)]
    if (acceptance.length === 0) return
    const latest = latestCompletionProposalRecord(store, task.id, task.contractVersion)
    if (latest === undefined) {
      throw new DomainError(
        'EXIT_COMPLETION_INCOMPLETE',
        `任务 ${task.id} 的契约 v${task.contractVersion} 声明了 ${acceptance.length} 条验收项，`
        + `但还没有该契约版本的完成提议；先 completion.propose 逐项给 MET 证据，再标 COMPLETED。`,
      )
    }
    if (!latest.complete) {
      throw new DomainError(
        'EXIT_COMPLETION_INCOMPLETE',
        `任务 ${task.id} 的最新完成提议 ${latest.id} 未闭合：`
        + `${latest.unmet.length === 0 ? '（unmet 清单为空但 complete=0，记录自相矛盾）' : latest.unmet.join('、')}`
        + ' 仍未 MET；补齐证据后重新提议，或如实继续 / 阻塞，不得标 COMPLETED。',
      )
    }
  }

  /**
   * `verifier.result`：记录一次验证结论（D1：执行器只产出 Outcome，落库是命令层的事）。
   *
   * 三条硬校验：
   * 1. `verifier_type` 必须与步骤**当前声明**的类型一致；
   * 2. `input_hash` 必须等于当前声明的规范化哈希（防「记录与声明脱钩」——
   *    否则改完声明拿旧 PASS 冒充新验证）；
   * 3. 带 `run_id` 且该 Run 持租约时走 lease-when-held（旧 Worker 的迟到写入一律拒）。
   */
  private handleVerifierResult(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '记录验证结果')
    const step = loadStepForCommand(store, task, payload.step_id)
    const status = parseTargetStatus(VERIFIER_RESULT_STATUSES, payload.status, 'payload.status')
    const verifierType = parseTargetStatus(VERIFIER_TYPES, payload.verifier_type, 'payload.verifier_type')
    const verifierVersion = requiredText(payload.verifier_version, 'payload.verifier_version')
    const inputHash = requiredText(payload.input_hash, 'payload.input_hash')
    const evidence = requireJsonObject(payload.evidence, 'payload.evidence')

    if (step.verifier === null || step.verifier === undefined) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `步骤 ${step.id} 没有声明验证器，不能记录验证结果；验证声明属于计划修订（plan.revise / 建步骤）`,
      )
    }
    const declarationType = verifierTypeOf(step.verifier)
    if (declarationType !== verifierType) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `验证器类型与声明不符：步骤 ${step.id} 声明的是 ${declarationType}，记录的是 ${verifierType}`,
      )
    }
    const declaredHash = verifierDeclarationHash(step.verifier)
    if (inputHash !== declaredHash) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `input_hash 与步骤当前声明不符（声明哈希 ${declaredHash}，收到 ${inputHash}）：`
        + '结果必须绑当前声明，否则「改了声明拿旧结论冒充新验证」。',
      )
    }

    const runId = optionalText(payload.run_id, 'payload.run_id')
    if (runId !== undefined) {
      const run = loadRunForCommand(store, task, runId)
      assertLeaseAllowsWrite({
        run,
        step,
        owner: optionalText(payload.lease_owner, 'payload.lease_owner'),
        now: this.now(),
        doing: '记录验证器结果',
      })
    }

    const now = this.now()
    const existing = listVerifierResultRecords(store, { stepId: step.id, limit: 10_000 })
    const record: VerifierResultRecord = {
      id: `${step.id}#vr-${existing.length + 1}`,
      taskId: task.id,
      stepId: step.id,
      runId: runId ?? null,
      verifierType,
      verifierVersion,
      inputHash,
      status,
      evidence,
      humanDecision: null,
      createdAt: now,
      updatedAt: now,
    }
    insertVerifierResultRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'verifier.recorded',
      createdAt: now,
      payload: {
        result_id: record.id,
        step_id: step.id,
        run_id: record.runId,
        verifier_type: verifierType,
        verifier_version: verifierVersion,
        status,
        input_hash: inputHash,
      },
    })

    return {
      ok: true,
      result: {
        resultId: record.id,
        stepId: step.id,
        status,
        verifierType,
        verifierVersion,
        inputHash,
        pendingHuman: status === 'PENDING_HUMAN',
      },
      versions: versionsOf(task),
    }
  }

  /**
   * `verifier.human_resolve`：把一条 PENDING_HUMAN 记录**一次性**原位闭合（A5）。
   *
   * 为什么不是 append-only：pending 是「还没闭合的请求」，不是结论；
   * 闭合后再改就是篡改结论 → EXIT_INVALID_COMMAND（重新验证要生成新记录）。
   */
  private handleVerifierHumanResolve(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '人工闭合验证请求')
    const resultId = requiredText(payload.result_id, 'payload.result_id')
    const record = getVerifierResultRecord(store, resultId)
    if (record === undefined || record.taskId !== task.id) {
      throw new DomainError('EXIT_NOT_FOUND', `验证记录不存在或不属于任务 ${task.id}：${resultId}`)
    }
    const current = readVerifierResultStatus(record.status)
    if (current !== 'PENDING_HUMAN') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `验证记录 ${resultId} 当前是 ${current}，只有待决（PENDING_HUMAN）记录可以一次性闭合；`
        + '已闭合的结论不可改写——重新验证请记录新的验证结果。',
      )
    }
    const decision = parseTargetStatus(['PASS', 'FAIL'] as const, payload.decision, 'payload.decision')
    const user = optionalText(payload.user, 'payload.user') ?? null
    const note = optionalText(payload.note, 'payload.note') ?? null

    const now = this.now()
    const humanDecision = { decision, user, note, at: now }
    const priorEvidence =
      record.evidence !== null && typeof record.evidence === 'object' && !Array.isArray(record.evidence)
        ? (record.evidence as Record<string, unknown>)
        : {}
    record.status = decision
    record.evidence = { ...priorEvidence, human_decision: humanDecision }
    record.humanDecision = humanDecision
    record.updatedAt = now
    saveVerifierResultRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'verifier.human_resolved',
      createdAt: now,
      payload: {
        result_id: resultId,
        step_id: record.stepId,
        decision,
        user,
        note,
      },
    })

    return {
      ok: true,
      result: { resultId, stepId: record.stepId, status: decision, verifierType: record.verifierType },
      versions: versionsOf(task),
    }
  }

  private handleEvidenceConflictCreate(store: EngineStore, command: DomainCommand): CommandResult {
    const taskId = requireCommandTaskId(command)
    const task = getTaskRecord(store, taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    const payload = payloadOf(command)
    const claim = String(payload.claim).trim()
    const decisionImpact = String(payload.decision_impact).trim()
    if (claim.length === 0) throw new DomainError('EXIT_CONFLICT_INVALID', '冲突 claim 必须是非空字符串')
    if (decisionImpact.length === 0) throw new DomainError('EXIT_CONFLICT_INVALID', '冲突 decision_impact 必须是非空字符串')
    const sourceRefs = [...new Set((payload.source_refs as string[]).map((item) => item.trim()).filter((item) => item.length > 0))]
    if (sourceRefs.length === 0) {
      throw new DomainError('EXIT_CONFLICT_INVALID', '冲突至少需要一个非空 source_ref（来源引用）')
    }
    const differences = (payload.differences as string[]).map((item) => item.trim()).filter((item) => item.length > 0)
    const verificationAttempted = Array.isArray(payload.verification_attempted)
      ? (payload.verification_attempted as unknown[]).map((item) => String(item))
      : []
    const recommendedAction = typeof payload.recommended_action === 'string' && payload.recommended_action.trim().length > 0
      ? payload.recommended_action.trim()
      : null
    const runId = typeof payload.run_id === 'string' && payload.run_id.length > 0 ? payload.run_id : null
    const reuseOpen = payload.reuse_open !== false
    if (reuseOpen) {
      const existing = findOpenEvidenceConflictByClaim(store, { taskId, claim, sourceRefs })
      if (existing !== undefined) {
        return {
          ok: true,
          result: {
            conflictId: existing.conflictId,
            status: existing.status,
            reused: true,
            createdAt: existing.createdAt,
            sourceRefs: [...existing.sourceRefs],
            differences: [...existing.differences],
          },
          versions: versionsOf(task),
        }
      }
    }
    const conflictId = typeof payload.conflict_id === 'string' && payload.conflict_id.trim().length > 0
      ? payload.conflict_id.trim()
      : `evc_${randomUUID()}`
    if (getEvidenceConflictRecord(store, conflictId) !== undefined) {
      throw new DomainError('EXIT_CONFLICT_INVALID', `冲突 ${conflictId} 已存在（conflict_id 必须唯一）`)
    }
    const now = this.now()
    const record: EvidenceConflictRecord = {
      conflictId,
      taskId,
      runId,
      claim,
      sourceRefs,
      differences,
      verificationAttempted,
      decisionImpact,
      recommendedAction,
      status: 'OPEN',
      resolutionRef: null,
      createdAt: now,
      resolvedAt: null,
    }
    insertEvidenceConflictRecord(store, record)
    appendDomainEventRecord(store, {
      taskId,
      type: 'evidence_conflict.created',
      createdAt: now,
      payload: {
        conflict_id: conflictId,
        task_id: taskId,
        run_id: runId,
        claim,
        source_refs: [...sourceRefs],
        differences: [...differences],
        verification_attempted: [...verificationAttempted],
        decision_impact: decisionImpact,
        recommended_action: recommendedAction,
        status: 'OPEN',
      },
    })
    return {
      ok: true,
      result: {
        conflictId,
        status: 'OPEN',
        reused: false,
        createdAt: now,
        sourceRefs,
        differences,
      },
      versions: versionsOf(task),
    }
  }

  private handleEvidenceConflictResolve(store: EngineStore, command: DomainCommand): CommandResult {
    const taskId = requireCommandTaskId(command)
    const task = getTaskRecord(store, taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    const payload = payloadOf(command)
    const conflictId = String(payload.conflict_id).trim()
    const status = String(payload.resolution_status).toUpperCase()
    if (status !== 'RESOLVED' && status !== 'UNRESOLVED') {
      throw new DomainError('EXIT_CONFLICT_INVALID', `resolution_status 只允许 RESOLVED / UNRESOLVED，收到 ${JSON.stringify(payload.resolution_status)}`)
    }
    const resolutionRef = typeof payload.resolution_ref === 'string' ? payload.resolution_ref.trim() : ''
    if (resolutionRef.length === 0) {
      throw new DomainError('EXIT_CONFLICT_INVALID', '解决来源冲突必须携带非空 resolution_ref（不自动选边）')
    }
    const conflict = getEvidenceConflictRecord(store, conflictId)
    if (conflict === undefined) throw new DomainError('EXIT_NOT_FOUND', `来源冲突不存在：${conflictId}`)
    if (conflict.taskId !== taskId) {
      throw new DomainError('EXIT_CONFLICT_INVALID', `冲突 ${conflictId} 属于任务 ${conflict.taskId}，不是 ${taskId}`)
    }
    if (conflict.status !== 'OPEN') {
      throw new DomainError(
        'EXIT_CONFLICT_ALREADY_RESOLVED',
        `冲突 ${conflictId} 已经是 ${conflict.status}（单次解决：不改写已解决事实）`,
      )
    }
    const now = this.now()
    const changed = resolveEvidenceConflictRecord(store, {
      conflictId,
      status,
      resolutionRef,
      resolvedAt: now,
    })
    if (!changed) {
      const fresh = getEvidenceConflictRecord(store, conflictId)
      throw new DomainError(
        'EXIT_CONFLICT_ALREADY_RESOLVED',
        `冲突 ${conflictId} 已被并发解决（当前 ${fresh?.status ?? 'UNKNOWN'}）`,
      )
    }
    appendDomainEventRecord(store, {
      taskId,
      type: 'evidence_conflict.resolved',
      createdAt: now,
      payload: {
        conflict_id: conflictId,
        task_id: taskId,
        status,
        resolution_ref: resolutionRef,
        resolved_at: now,
      },
    })
    return {
      ok: true,
      result: {
        conflictId,
        status,
        resolutionRef,
        resolvedAt: now,
      },
      versions: versionsOf(task),
    }
  }

  /**
   * `completion.propose`：逐验收项给结论与证据，绑**当前契约版本**追加落库（D7）。
   *
   * 精确覆盖（缺项 / 多项 / 重复都拒）的理由：完成判定要能回答「每一条验收项都被看过了吗」；
   * 允许漏项就等于允许模型只挑自己做到的说。MET 必须至少一条非空 `evidence_refs`（A7：不查存在性）。
   */
  private handleCompletionPropose(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '提交完成提议')
    const contract = getContractRecord(store, task.id, task.contractVersion)
    if (contract === undefined) {
      throw new DomainError(
        'EXIT_NOT_FOUND',
        `任务 ${task.id} 缺少当前契约版本 v${task.contractVersion} 的记录，无法核对验收项`,
      )
    }
    const acceptance = [...new Set(normalizeContract(contract.content).acceptance)]
    const rawItems = payload.items
    if (!Array.isArray(rawItems)) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.items 必须是数组')
    }
    const items = rawItems.map((raw, index) => parseCompletionItem(raw, index))

    const seen = new Set<string>()
    for (const item of items) {
      if (seen.has(item.acceptance)) {
        throw new DomainError('EXIT_INVALID_COMMAND', `完成提议里验收项重复：${item.acceptance}`)
      }
      seen.add(item.acceptance)
    }
    const missing = acceptance.filter((entry) => !seen.has(entry))
    const extra = items.map((item) => item.acceptance).filter((entry) => !acceptance.includes(entry))
    if (missing.length > 0 || extra.length > 0) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `完成提议必须与当前契约 v${task.contractVersion} 的验收项精确覆盖；`
        + `${missing.length > 0 ? `缺项：${missing.join('、')}；` : ''}`
        + `${extra.length > 0 ? `多项（不在契约里）：${extra.join('、')}` : ''}`,
      )
    }

    const complete = items.every((item) => item.status === 'MET')
    const unmet = items.filter((item) => item.status !== 'MET').map((item) => item.acceptance)
    const residualRisks = [...(optionalStringArray(payload.residual_risks, 'payload.residual_risks') ?? [])]
    for (const conflict of this.getUnresolvedEvidenceConflicts(task.id)) {
      if (!residualRisks.some((existing) => existing.includes(conflict.conflictId))) {
        residualRisks.push(`未解决来源冲突 ${conflict.conflictId}（${conflict.status}）：${conflict.claim}`)
      }
    }
    const note = optionalText(payload.note, 'payload.note') ?? null

    const now = this.now()
    const existing = listCompletionProposalRecords(store, {
      taskId: task.id,
      contractVersion: task.contractVersion,
      limit: 10_000,
    })
    const record: CompletionProposalRecord = {
      id: `${task.id}#cp-v${task.contractVersion}-${existing.length + 1}`,
      taskId: task.id,
      contractVersion: task.contractVersion,
      items,
      residualRisks,
      complete,
      unmet,
      note,
      createdAt: now,
    }
    insertCompletionProposalRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'completion.proposed',
      createdAt: now,
      payload: {
        proposal_id: record.id,
        contract_version: task.contractVersion,
        complete,
        unmet,
        residual_risks: residualRisks,
        item_count: items.length,
      },
    })

    return {
      ok: true,
      result: {
        proposalId: record.id,
        contractVersion: task.contractVersion,
        complete,
        unmet,
        residualRisks,
        itemCount: items.length,
      },
      versions: versionsOf(task),
    }
  }

  /**
   * `failure.record`：失败七类 + 「相对上次改了什么」（D9）。
   * 越类（不在七类词表内）与空 change_note 都拒；记录可查，作为后续恢复的结构化依据。
   */
  private handleFailureRecord(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '记录失败')
    const stepId = optionalText(payload.step_id, 'payload.step_id')
    const step = stepId === undefined ? undefined : loadStepForCommand(store, task, stepId)
    const runId = optionalText(payload.run_id, 'payload.run_id')
    if (runId !== undefined) loadRunForCommand(store, task, runId)
    const category = parseTargetStatus(FAILURE_CATEGORIES, payload.category, 'payload.category')
    const changeNote = requiredText(payload.change_note, 'payload.change_note')
    const expectedNewInfo = optionalText(payload.expected_new_info, 'payload.expected_new_info') ?? null
    const note = optionalText(payload.note, 'payload.note') ?? null

    const latestAttempt = step === undefined ? 0 : maxRunAttempt(store, step.id)
    const attempt =
      optionalNonNegativeInteger(payload.attempt, 'payload.attempt') ?? (latestAttempt > 0 ? latestAttempt : null)

    const now = this.now()
    const existing = listFailureRecords(store, { taskId: task.id, limit: 10_000 })
    const record: FailureRecord = {
      id: `${task.id}#failure-${existing.length + 1}`,
      taskId: task.id,
      stepId: stepId ?? null,
      runId: runId ?? null,
      attempt,
      category,
      changeNote,
      expectedNewInfo,
      note,
      createdAt: now,
    }
    insertFailureRecord(store, record)
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'failure.recorded',
      createdAt: now,
      payload: {
        failure_id: record.id,
        step_id: record.stepId,
        run_id: record.runId,
        attempt,
        category,
        change_note: changeNote,
        expected_new_info: expectedNewInfo,
        source: 'failure.record',
      },
    })

    return {
      ok: true,
      result: {
        failureId: record.id,
        stepId: record.stepId,
        attempt,
        category,
        changeNote,
      },
      versions: versionsOf(task),
    }
  }


  /**
   * `usage.record`：归一化落账 + **单任务阈值自动断路**（D3：域内强制，不依赖调用方自觉）。
   *
   * 三条刻意的例外：
   * 1. **不要求任务可变更**：usage 响应迟到是常态，终态任务也照记账（只记账不转移）；
   * 2. **不递增 task_version**（除非触发断路改了任务状态）：账本是追加表，不改任务行——
   *    否则运行时每报一次 usage 都得先重读版本，迟到账会被乐观并发挡住；
   * 3. 不做租约校验：账是既成事实，与「谁有权推进任务」无关。
   */
  private handleUsageRecord(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = command.task_id === null ? undefined : loadTaskForCommand(store, command)
    const turnId = optionalText(payload.turn_id, 'payload.turn_id') ?? null
    const toolCallId = optionalText(payload.tool_call_id, 'payload.tool_call_id') ?? null
    if (turnId === null && toolCallId === null) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        'usage.record 需要 turn_id 或 tool_call_id 至少一个（账必须能关联到「谁花的」）',
      )
    }
    const providerId = requiredText(payload.provider_id, 'payload.provider_id')
    const modelId = requiredText(payload.model_id, 'payload.model_id')
    // 标记是小写词表（exact / estimated / unavailable），不吃 parseTargetStatus 的大写归一。
    const costReporting = String(payload.cost_reporting).toLowerCase() as UsageMark
    if (costReporting !== 'exact' && costReporting !== 'estimated' && costReporting !== 'unavailable') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `payload.cost_reporting 必须是 exact / estimated / unavailable，收到 ${JSON.stringify(payload.cost_reporting)}`,
      )
    }
    // 畸形用量（负数 / 非整数 / 非对象）在归一化**之前**拒：不落半截账。
    assertRawUsageSane(payload.usage)

    if (task === undefined) {
      if (command.expected_task_version !== 0) {
        throw new DomainError('EXIT_INVALID_COMMAND', '无任务的 usage.record 必须传 expected_task_version=0')
      }
      const sessionId = requiredText(payload.session_id, 'payload.session_id')
      if (optionalText(payload.run_id, 'payload.run_id') !== undefined) {
        throw new DomainError('EXIT_INVALID_COMMAND', '纯聊天 usage 不能带 run_id（没有任务 Run）')
      }
      if (toolCallId !== null) {
        const call = getToolCallRecord(store, toolCallId)
        if (call === undefined) throw new DomainError('EXIT_NOT_FOUND', `ToolCall 不存在：${toolCallId}`)
        if (call.taskId !== null || call.sessionId !== sessionId) {
          throw new DomainError('EXIT_INVALID_COMMAND', `ToolCall ${toolCallId} 不属于会话 ${sessionId} 的外部执行事实`)
        }
      }
      if (turnId !== null) {
        const turn = getTurnRecord(store, turnId)
        if (turn === undefined) throw new DomainError('EXIT_NOT_FOUND', `Turn 不存在：${turnId}`)
        if (turn.taskId !== null) {
          throw new DomainError('EXIT_INVALID_COMMAND', `Turn ${turnId} 属于任务 ${turn.taskId}，不能用无任务账记账`)
        }
      }
      const normalized = normalizeUsage(payload.usage, costReporting)
      const now = this.now()
      const usageId = insertUsageLedgerRecord(store, {
        taskId: null,
        sessionId,
        runId: null,
        turnId,
        toolCallId,
        providerId,
        modelId,
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
        cachedTokens: normalized.cached_tokens,
        reasoningTokens: normalized.reasoning_tokens,
        extras: Object.keys(normalized.provider_extras).length === 0 ? null : normalized.provider_extras,
        mark: normalized.mark,
        createdAt: now,
      })
      const latestGuardrail = resolveLatestGuardrailConfig(store)
      appendDomainEventRecord(store, {
        taskId: '',
        type: 'usage.recorded',
        createdAt: now,
        payload: {
          usage_id: usageId,
          session_id: sessionId,
          run_id: null,
          turn_id: turnId,
          tool_call_id: toolCallId,
          provider_id: providerId,
          model_id: modelId,
          input_tokens: normalized.input_tokens,
          output_tokens: normalized.output_tokens,
          cached_tokens: normalized.cached_tokens,
          reasoning_tokens: normalized.reasoning_tokens,
          mark: normalized.mark,
          cost_reporting: costReporting,
          guardrail_config_version: latestGuardrail.version,
        },
      })
      const usageByModel = sumUsageByModelRecords(store).map(toUsageSumByModel)
      const costEstimate = estimateCost(usageByModel, latestGuardrail.config.prices)
      const global = evaluateGlobalBudget({
        tokensByModel: usageByModel,
        costUsd: costEstimate.usd,
        costCoverage: costEstimate.coverage,
        inFlightTokens: 0,
        config: latestGuardrail.config,
      })
      return {
        ok: true,
        result: {
          usageId,
          mark: normalized.mark,
          inputTokens: normalized.input_tokens,
          outputTokens: normalized.output_tokens,
          cachedTokens: normalized.cached_tokens,
          reasoningTokens: normalized.reasoning_tokens,
          taskTokens: 0,
          taskCircuitBroken: false,
          globalBudgetExceeded: global.exceeded,
          suspendedTaskIds: [],
          guardrailConfigVersion: latestGuardrail.version,
          globalGuardrailConfigVersion: latestGuardrail.version,
        },
        versions: zeroVersions(),
      }
    }

    // 关联：显式 run_id，或经 ToolCall 反查（ToolCall 必须属于本任务）。
    let runId = optionalText(payload.run_id, 'payload.run_id') ?? null
    if (toolCallId !== null) {
      const call = getToolCallRecord(store, toolCallId)
      if (call === undefined) throw new DomainError('EXIT_NOT_FOUND', `ToolCall 不存在：${toolCallId}`)
      const callRun = call.runId === null ? undefined : getRunRecord(store, call.runId)
      if (callRun === undefined || callRun.taskId !== task.id) {
        throw new DomainError('EXIT_NOT_FOUND', `ToolCall ${toolCallId} 不属于任务 ${task.id}`)
      }
      if (runId !== null && runId !== call.runId) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `run_id=${runId} 与 ToolCall ${toolCallId} 实际所属 Run ${call.runId} 不一致（关联不能自相矛盾）`,
        )
      }
      runId = call.runId
    }
    if (runId !== null) {
      const run = getRunRecord(store, runId)
      if (run === undefined || run.taskId !== task.id) {
        throw new DomainError('EXIT_NOT_FOUND', `Run 不存在或不属于任务 ${task.id}：${runId}`)
      }
    }

    const normalized = normalizeUsage(payload.usage, costReporting)
    const now = this.now()
    const sessionId = optionalText(payload.session_id, 'payload.session_id') ?? null
    const guardrail = resolveGuardrailConfig(store, {
      taskId: task.id,
      ...(runId === null ? {} : { runId }),
    })

    const usageId = insertUsageLedgerRecord(store, {
      taskId: task.id,
      sessionId,
      runId,
      turnId,
      toolCallId,
      providerId,
      modelId,
      inputTokens: normalized.input_tokens,
      outputTokens: normalized.output_tokens,
      cachedTokens: normalized.cached_tokens,
      reasoningTokens: normalized.reasoning_tokens,
      extras: Object.keys(normalized.provider_extras).length === 0 ? null : normalized.provider_extras,
      mark: normalized.mark,
      createdAt: now,
    })

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'usage.recorded',
      createdAt: now,
      payload: {
        usage_id: usageId,
        session_id: sessionId,
        run_id: runId,
        turn_id: turnId,
        tool_call_id: toolCallId,
        provider_id: providerId,
        model_id: modelId,
        input_tokens: normalized.input_tokens,
        output_tokens: normalized.output_tokens,
        cached_tokens: normalized.cached_tokens,
        reasoning_tokens: normalized.reasoning_tokens,
        mark: normalized.mark,
        cost_reporting: costReporting,
        guardrail_config_version: guardrail.version,
      },
    })

    // 单任务门（T_task）：超线且任务正在跑 → 自动转 WAITING_HUMAN（到线必断）。
    const taskSums = sumUsageByTaskRecord(store, task.id)
    const taskCircuit = evaluateTaskCircuit({ taskTokens: taskSums.totalTokens, config: guardrail.config })
    let taskCircuitBroken = false
    if (taskCircuit.break && readTaskStatus(task.status) === 'RUNNING' && taskCircuit.reason !== null) {
      this.applyCircuitBreak(store, task, {
        kind: 'TASK_TOKENS',
        runId,
        configVersion: guardrail.version,
        evidence: {
          task_tokens: taskCircuit.reason.actual,
          threshold: taskCircuit.reason.limit,
          entry_count: taskSums.entryCount,
          source: 'usage.record',
        },
        note: taskCircuit.reason.message,
      })
      taskCircuitBroken = true
    }

    // 全局门（T_global）：token 或估算费用任一超线 → 记 GLOBAL_BUDGET 事件并按策略挂起。
    // 任务级门（TASK_TOKENS）仍按 Run / 任务快照，见上面的 `guardrail`。
    const latestGuardrail = resolveLatestGuardrailConfig(store)
    const usageByModel = sumUsageByModelRecords(store).map(toUsageSumByModel)
    const costEstimate = estimateCost(usageByModel, latestGuardrail.config.prices)
    const global = evaluateGlobalBudget({
      tokensByModel: usageByModel,
      costUsd: costEstimate.usd,
      costCoverage: costEstimate.coverage,
      inFlightTokens: 0,
      config: latestGuardrail.config,
    })
    const suspendedTaskIds: string[] = []
    if (global.exceeded) {
      const strategy = latestGuardrail.config.thresholds.global_suspend_strategy
      suspendedTaskIds.push(
        ...this.suspendForGlobalBudget(store, task, {
          runId,
          configVersion: latestGuardrail.version,
          strategy,
          reasons: global.reasons,
          costUsd: costEstimate.usd,
          costCoverage: costEstimate.coverage,
        }),
      )
    }

    return {
      ok: true,
      result: {
        usageId,
        mark: normalized.mark,
        inputTokens: normalized.input_tokens,
        outputTokens: normalized.output_tokens,
        cachedTokens: normalized.cached_tokens,
        reasoningTokens: normalized.reasoning_tokens,
        taskTokens: taskSums.totalTokens,
        taskCircuitBroken,
        globalBudgetExceeded: global.exceeded,
        suspendedTaskIds,
        guardrailConfigVersion: guardrail.version,
        globalGuardrailConfigVersion: latestGuardrail.version,
      },
      versions: versionsOf(task),
    }
  }

  /**
   * `circuit.break`：运行时观察类断路（速率窗 / 工具连败）**上报**。
   *
   * 一次性口径：任务已 WAITING_HUMAN 再报 → `EXIT_INVALID_COMMAND`
   * （重复上报说明运行时状态错乱，静默接受等于掩盖 bug）；其他非 RUNNING 状态 → 非法转移。
   */
  private handleCircuitBreak(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const kind = parseTargetStatus(RUNTIME_CIRCUIT_KINDS, payload.kind, 'payload.kind')
    const status = readTaskStatus(task.status)
    if (status === 'WAITING_HUMAN') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `任务 ${task.id} 已因断路暂停（WAITING_HUMAN），不能重复上报 ${kind}：`
        + '断路是一次性动作，重复上报说明运行时状态错乱（先人工恢复再继续）。',
      )
    }
    if (status !== 'RUNNING') {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `任务 ${task.id} 当前 ${status}，只有 RUNNING 的任务能上报运行时断路 ${kind}。`,
      )
    }
    const evidence = requireJsonObject(payload.evidence, 'payload.evidence')
    const runId = optionalText(payload.run_id, 'payload.run_id') ?? null
    if (runId !== null) loadRunForCommand(store, task, runId)
    const configVersion =
      optionalNonNegativeInteger(payload.config_version, 'payload.config_version')
      ?? resolveGuardrailConfig(store, { taskId: task.id }).version

    const applied = this.applyCircuitBreak(store, task, {
      kind,
      runId,
      configVersion,
      evidence: { ...evidence, source: 'runtime' },
      note: optionalText(payload.note, 'payload.note') ?? `运行时上报断路 ${kind}`,
    })

    return {
      ok: true,
      result: {
        circuitEventId: applied.circuitEventId,
        taskId: task.id,
        kind,
        from: applied.from,
        to: applied.to,
        configVersion,
      },
      versions: versionsOf(task),
    }
  }

  /** `guardrail.config.revise`：保存一版新配置（引擎级命令；latest 读时解析 → 无需重启）。 */
  private handleGuardrailConfigRevise(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const config = payload.config
    const errors = validateGuardrailConfig(config)
    if (errors.length > 0) {
      throw new DomainError(
        'EXIT_GUARDRAIL_CONFIG_INVALID',
        `护栏配置不合法（${errors.length} 处）：${errors.join('；')}`,
      )
    }
    const latest = latestGuardrailConfigRecord(store)
    const version = (latest?.version ?? 0) + 1
    const note = optionalText(payload.note, 'payload.note') ?? null
    const now = this.now()
    insertGuardrailConfigRecord(store, { version, content: config, note, createdAt: now })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'guardrail.config.revised',
      createdAt: now,
      payload: {
        version,
        previous_version: latest?.version ?? null,
        note,
        thresholds: (config as Record<string, unknown>).thresholds,
      },
    })
    return {
      ok: true,
      result: { version, previousVersion: latest?.version ?? null, note },
      versions: zeroVersions(),
    }
  }

  /**
   * `guardrail.config.apply`：把**任务指针**显式指到某版（缺省 latest）。
   * 活跃 Run 的快照**不动**（§7.5）：效果 = 该任务后续新 Run 用新版本（接续）。
   */
  private handleGuardrailConfigApply(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '应用护栏配置版本')
    const latest = latestGuardrailConfigRecord(store)
    const requested = optionalNonNegativeInteger(payload.version, 'payload.version') ?? latest?.version
    if (requested === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', '库里没有任何护栏配置版本（schema v5 的默认种子缺失），无法应用')
    }
    const record = getGuardrailConfigRecord(store, requested)
    if (record === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `护栏配置版本不存在：v${requested}`)
    }
    const previous = task.guardrailConfigVersion
    task.guardrailConfigVersion = requested
    const now = this.now()
    bumpTask(store, task, now)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'guardrail.config.applied',
      createdAt: now,
      payload: {
        version: requested,
        previous_version: previous,
        active_runs_untouched: true,
      },
    })
    return {
      ok: true,
      result: {
        taskId: task.id,
        guardrailConfigVersion: requested,
        previousVersion: previous,
        activeRunsUntouched: true,
      },
      versions: versionsOf(task),
    }
  }

  /**
   * `model.degrade`：降级留痕（from→to + 原因词表）。
   * **只留痕不终止 Run**（D13）：终止走 `run.force_terminate`、接续走 `run.start`，
   * 半截流不跨 Provider 拼接（§2.7）。
   */
  private handleModelDegrade(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '记录模型降级')
    const fromProvider = requiredText(payload.from_provider, 'payload.from_provider')
    const fromModel = requiredText(payload.from_model, 'payload.from_model')
    const toProvider = requiredText(payload.to_provider, 'payload.to_provider')
    const toModel = requiredText(payload.to_model, 'payload.to_model')
    const reasonCode = parseTargetStatus(DEGRADATION_REASONS, payload.reason_code, 'payload.reason_code')
    const runId = optionalText(payload.run_id, 'payload.run_id') ?? null
    if (runId !== null) loadRunForCommand(store, task, runId)
    const note = optionalText(payload.note, 'payload.note') ?? null

    const now = this.now()
    const degradationId = insertDegradationLogRecord(store, {
      taskId: task.id,
      runId,
      fromProvider,
      fromModel,
      toProvider,
      toModel,
      reasonCode,
      note,
      createdAt: now,
    })
    bumpTask(store, task, now)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'model.degraded',
      createdAt: now,
      payload: {
        degradation_id: degradationId,
        run_id: runId,
        from: { provider_id: fromProvider, model_id: fromModel },
        to: { provider_id: toProvider, model_id: toModel },
        reason_code: reasonCode,
        note,
      },
    })

    return {
      ok: true,
      result: {
        degradationId,
        taskId: task.id,
        runId,
        fromProvider,
        fromModel,
        toProvider,
        toModel,
        reasonCode,
      },
      versions: versionsOf(task),
    }
  }

  /** `provider.capability.declare`：能力快照追加（引擎级命令；最新一条生效，A6 / D10）。 */
  private handleProviderCapabilityDeclare(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const providerId = requiredText(payload.provider_id, 'payload.provider_id')
    const capability = payload.capability
    const errors = validateCapability(capability)
    if (errors.length > 0) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `Provider 能力快照不合法（${errors.length} 处）：${errors.join('；')}`,
      )
    }
    const adapterContractVersion = String((capability as Record<string, unknown>).adapter_contract_version)
    const now = this.now()
    const snapshotId = insertProviderCapabilityRecord(store, {
      providerId,
      capability,
      adapterContractVersion,
      createdAt: now,
    })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'provider.capability.declared',
      createdAt: now,
      payload: {
        snapshot_id: snapshotId,
        provider_id: providerId,
        adapter_contract_version: adapterContractVersion,
      },
    })
    return {
      ok: true,
      result: { snapshotId, providerId, adapterContractVersion },
      versions: zeroVersions(),
    }
  }


  private handleAuthorizationGrant(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '授予执行授权')

    const tool = requiredText(payload.tool, 'payload.tool')
    const action = payload.action
    if (!isActionKind(action)) {
      throw new DomainError(
        'EXIT_AUTHORIZATION_INVALID',
        `payload.action 必须是 ${ACTION_KINDS.join(' / ')} 之一，收到 ${JSON.stringify(action)}`,
      )
    }
    const resource = requiredText(payload.resource, 'payload.resource')
    const paramDigest = requiredText(payload.param_digest, 'payload.param_digest')
    const scopeRaw = payload.scope ?? 'SINGLE_ACTION'
    if (!isAuthorizationScope(scopeRaw)) {
      throw new DomainError(
        'EXIT_AUTHORIZATION_INVALID',
        `payload.scope 必须是 ${AUTHORIZATION_SCOPES.join(' / ')} 之一，收到 ${JSON.stringify(scopeRaw)}`,
      )
    }
    const ttlMs = optionalPositiveInteger(payload.ttl_ms, 'payload.ttl_ms') ?? DEFAULT_AUTHORIZATION_TTL_MS
    const note = optionalText(payload.note, 'payload.note') ?? null
    const runId = optionalText(payload.run_id, 'payload.run_id') ?? null
    if (runId !== null) loadRunForCommand(store, task, runId)
    // STEP 绑步骤（必须属于本任务）；RUN 必须有 Run；SINGLE_ACTION 两列都可空。
    const stepId = optionalNonEmptyText(payload.step_id, 'payload.step_id') ?? null
    if (scopeRaw === 'STEP') {
      if (stepId === null) {
        throw new DomainError(
          'EXIT_AUTHORIZATION_INVALID',
          'payload.scope=STEP 必须提供 payload.step_id（步骤内多次有效，必须绑定具体步骤）',
        )
      }
      loadStepForCommand(store, task, stepId)
    } else if (scopeRaw === 'RUN' && runId === null) {
      throw new DomainError(
        'EXIT_AUTHORIZATION_INVALID',
        'payload.scope=RUN 必须提供 payload.run_id（Run 内多次有效，必须绑定具体 Run）',
      )
    }
    if (stepId !== null && scopeRaw !== 'STEP') loadStepForCommand(store, task, stepId)

    const now = this.now()
    const record = {
      id: `authz-${randomUUID()}`,
      taskId: task.id,
      runId,
      tool,
      action,
      resource,
      paramDigest,
      scope: scopeRaw,
      grantedAt: now,
      expiresAt: now + ttlMs,
      usedAt: null,
      revokedAt: null,
      note,
      stepId,
      usesCount: 0,
    }
    insertAuthorizationRecord(store, record)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'authorization.granted',
      createdAt: now,
      payload: {
        authorization_id: record.id,
        run_id: runId,
        step_id: stepId,
        tool,
        action,
        resource,
        param_digest: paramDigest,
        scope: record.scope,
        uses_count: record.usesCount,
        expires_at: record.expiresAt,
      },
    })

    return {
      ok: true,
      result: {
        authorizationId: record.id,
        taskId: task.id,
        runId,
        stepId,
        tool,
        action,
        resource,
        scope: record.scope,
        usesCount: record.usesCount,
        grantedAt: record.grantedAt,
        expiresAt: record.expiresAt,
      },
      // 授权不改任务行：版本原样返回（D8）。
      versions: versionsOf(task),
    }
  }

  /**
   * `authorization.revoke`：撤销一条授权（D8：已过期 / 已用也接受撤销式记账）。
   *
   * 撤销是「立刻生效」的动作：`matchesAuthorization` 见到 `revoked_at != null` 即不匹配，
   * 不需要等下一次重跑才发现。记录必须属于本任务（否则 `EXIT_AUTHORIZATION_INVALID`）。
   */
  private handleAuthorizationRevoke(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const authorizationId = requiredText(payload.authorization_id, 'payload.authorization_id')
    const record = getAuthorizationRecord(store, authorizationId)
    if (record === undefined || record.taskId !== task.id) {
      throw new DomainError(
        'EXIT_AUTHORIZATION_INVALID',
        `授权记录不存在或不属于任务 ${task.id}：${authorizationId}`,
      )
    }
    if (record.revokedAt !== null) {
      throw new DomainError(
        'EXIT_AUTHORIZATION_INVALID',
        `授权记录 ${authorizationId} 已于 ${record.revokedAt} 撤销，不能重复撤销`,
      )
    }

    const now = this.now()
    markAuthorizationRevoked(store, record.id, now)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'authorization.revoked',
      createdAt: now,
      payload: {
        authorization_id: record.id,
        tool: record.tool,
        action: record.action,
        resource: record.resource,
        step_id: record.stepId ?? null,
        uses_count: record.usesCount ?? 0,
        used_at: record.usedAt,
        expires_at: record.expiresAt,
      },
    })

    return {
      ok: true,
      result: {
        authorizationId: record.id,
        taskId: task.id,
        revokedAt: now,
        usedAt: record.usedAt,
        expiresAt: record.expiresAt,
      },
      versions: versionsOf(task),
    }
  }

  private handlePlanApprove(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const earlyTask = getTaskRecord(store, requireCommandTaskId(command))
    if (earlyTask === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${String(command.task_id)}`)
    }
    if (
      readInteractionMode(earlyTask.interactionMode) === 'EXECUTE'
      && earlyTask.approvedAt !== null
      && earlyTask.approvedPlanVersion === earlyTask.planVersion
      && earlyTask.approvedContractVersion === earlyTask.contractVersion
    ) {
      // 「返回首次结果」：批准人从 plan.approved 事件读回，不用本次请求的 approved_by 冒充。
      const approvedEvent = latestDomainEventRecord(store, earlyTask.id, 'plan.approved')
      const approvedPayload = (approvedEvent?.payload ?? {}) as Record<string, unknown>
      const originalApprovedBy = typeof approvedPayload.approved_by === 'string'
        ? approvedPayload.approved_by
        : undefined
      return {
        ok: true,
        result: {
          taskId: earlyTask.id,
          mode: 'EXECUTE',
          alreadyResolved: true,
          approvedPlanVersion: earlyTask.approvedPlanVersion,
          approvedContractVersion: earlyTask.approvedContractVersion,
          approvedBy: originalApprovedBy
            ?? optionalText(payload.approved_by, 'payload.approved_by')
            ?? 'user',
          approvedAt: earlyTask.approvedAt,
        },
        versions: versionsOf(earlyTask),
      }
    }

    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '批准计划')

    const from = readInteractionMode(task.interactionMode)
    if (from !== 'PLAN') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `任务 ${task.id} 当前模式是 ${from}，没有待批准的执行门（批准只在 PLAN 模式下有意义）`,
      )
    }

    const approvedBy = optionalText(payload.approved_by, 'payload.approved_by') ?? 'user'
    const now = this.now()
    const approvedPlanVersion = task.planVersion
    const approvedContractVersion = task.contractVersion
    // 直接改行 + saveTaskRecord（**不走 bumpTask**）：与 authorization.grant 同口径。
    task.interactionMode = 'EXECUTE'
    task.approvedPlanVersion = approvedPlanVersion
    task.approvedContractVersion = approvedContractVersion
    task.approvedAt = now
    task.updatedAt = now
    saveTaskRecord(store, task)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'interaction_mode.changed',
      createdAt: now,
      payload: { task_id: task.id, from_mode: from, to_mode: 'EXECUTE', reason: '计划已批准，执行门打开' },
    })
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'plan.approved',
      createdAt: now,
      payload: {
        task_id: task.id,
        approved_plan_version: approvedPlanVersion,
        approved_contract_version: approvedContractVersion,
        approved_by: approvedBy,
        approved_at: now,
      },
    })

    return {
      ok: true,
      result: {
        taskId: task.id,
        mode: 'EXECUTE',
        approvedPlanVersion,
        approvedContractVersion,
        approvedBy,
        approvedAt: now,
      },
      // 批准不改 task_version / plan_version / contract_version：原样返回。
      versions: versionsOf(task),
    }
  }

  /**
   * `mode.change`：切换交互模式（写任务行 + `interaction_mode.changed`，不升 task_version）。
   *
   * 为什么与 `task.transition` 分开：模式是**交互语义**（Agent 何时可以动手），
   * 不是任务状态机的边；把它塞进 TASK_TRANSITIONS 会让「PLAN ↔ EXECUTE」变成状态转移，
   * 从而错误地递增 task_version、影响依赖门与完成门。
   *
   * 同模式重复切换不写事件（`changed:false`）：事件流只记真实变化，
   * 否则反复 `/mode EXECUTE` 会把审计流刷成噪声。
   */
  private handleModeChange(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '切换交互模式')

    const raw = payload.mode
    if (!isInteractionMode(raw)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `payload.mode 必须是 ${INTERACTION_MODES.join(' / ')} 之一，收到 ${JSON.stringify(raw)}`,
      )
    }
    const to = raw.toUpperCase() as InteractionMode
    const note = optionalText(payload.note, 'payload.note') ?? null
    const from = readInteractionMode(task.interactionMode)
    if (from === to) {
      return {
        ok: true,
        result: { taskId: task.id, mode: to, previousMode: from, changed: false },
        versions: versionsOf(task),
      }
    }

    const now = this.now()
    task.interactionMode = to
    task.updatedAt = now
    saveTaskRecord(store, task)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'interaction_mode.changed',
      createdAt: now,
      // 否则回放侧要处理「同一字段两种类型」。
      payload: { task_id: task.id, from_mode: from, to_mode: to, reason: note ?? 'unspecified' },
    })

    return {
      ok: true,
      result: { taskId: task.id, mode: to, previousMode: from, changed: true },
      versions: versionsOf(task),
    }
  }


  private handleQuestionAsk(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '提出问题')
    const taskStatus = readTaskStatus(task.status)
    if (taskStatus === 'WAITING_HUMAN') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `任务 ${task.id} 已在等人工（WAITING_HUMAN）：先解决当前的阻塞等待点再提问`
        + '（一个任务同时只有一个阻塞等待点，避免嵌套暂停）',
      )
    }

    const question = parseQuestionAskPayload(payload, { taskId: task.id, now: this.now() })
    if (getQuestionRecord(store, question.questionId) !== undefined) {
      throw questionInvalid(
        `question_id 已存在：${question.questionId}`
        + '（同一问题不要重复提交；出现新决策点请用新的 question_id）',
      )
    }

    insertQuestionRecord(store, question)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'user_question.asked',
      createdAt: question.createdAt,
      payload: questionContract(question),
    })

    // 索引维护：**不升版本**（照 plan.approve 的 saveTaskRecord 先例）。
    if (!task.activeQuestionIds.includes(question.questionId)) {
      task.activeQuestionIds = [...task.activeQuestionIds, question.questionId]
    }
    task.updatedAt = question.createdAt
    saveTaskRecord(store, task)

    let taskView: Record<string, unknown> | undefined
    const pausable = taskStatus === 'RUNNING' || taskStatus === 'PENDING'
    if (question.blocking && pausable) {
      const paused = this.execute({
        type: 'task.transition',
        task_id: task.id,
        expected_task_version: task.taskVersion,
        payload: {
          to: 'WAITING_HUMAN',
          note: `问题 ${question.questionId} 等待用户回答（blocking）：${question.prompt.slice(0, 60)}`,
        },
      })
      if (!paused.ok) throw new DomainError(paused.error.code, paused.error.message)
      taskView = { taskId: task.id, taskVersion: paused.versions.taskVersion, status: 'WAITING_HUMAN' }
    }

    const fresh = getTaskRecord(store, task.id) ?? task
    return {
      ok: true,
      result: {
        question: questionContract(question),
        ...(taskView === undefined ? {} : { task: taskView }),
      },
      versions: versionsOf(fresh),
    }
  }

  /**
   * `question.answer`：用户回答（单次解决 + 幂等 + 版本冲突）。
   *
   * **幂等判定先于版本校验**：双击 / 双终端回答会带着「上一次回答前读到的版本」到达，
   * 而第一次回答已经把任务版本推高了——若先判版本，第二次必然 `EXIT_STALE_VERSION`，
   * 用户看到的就不是「已解决」而是「版本过期」，这与 §5「重复回答幂等返回」矛盾。
   *
   * **回答不写任何授权记录**（FR-9-08）：这里解决的是业务分支选哪个，
   * 权限是另一条独立审批链（`authorization_records`），两者在数据面上不相通。
   */
  private handleQuestionAnswer(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const question = loadQuestionForCommand(store, command, payload.question_id)
    const task = loadQuestionTask(store, question)
    const status = readQuestionStatus(question.status)

    // ① 幂等：已经解决过 → 读回原记录原样返回，不写事件、不唤醒、不改任务行。
    if (status !== 'OPEN') {
      return {
        ok: true,
        result: { alreadyResolved: true, resolution: resolutionProjection(question) },
        versions: versionsOf(task),
      }
    }

    // ② 版本冲突：用户是基于某张卡片上的任务版本作答的，版本变了就该重读再答。
    const expected = requiredInteger(payload.expected_task_version, 'payload.expected_task_version')
    if (expected !== command.expected_task_version) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `question.answer 的信封 expected_task_version（${command.expected_task_version}）`
        + ` 与 payload.expected_task_version（${expected}）不一致`,
      )
    }
    if (expected !== task.taskVersion) {
      throw new DomainError(
        'EXIT_STALE_VERSION',
        `任务版本过期：answering expected_task_version=${expected}，库内 task_version=${task.taskVersion}；`
        + '问题仍是 OPEN，请重读后重答',
      )
    }

    // ③ 答案形状：选项必须在选项集内、与 kind 相容；自由文本只在 allow_custom 时接受。
    const answered = parseQuestionAnswer(payload, question)
    const now = this.now()
    const answeredBy = optionalText(payload.answered_by, 'payload.answered_by') ?? 'user'
    const changed = resolveQuestionRecord(store, question.questionId, {
      status: 'ANSWERED',
      resolutionSource: 'USER',
      resolvedOptionIds: answered.optionIds,
      customAnswer: answered.customAnswer,
      answerRef: answered.answerRef,
      resolvedAt: now,
      resolvedBy: answeredBy,
    })
    if (changed === 0) {
      // 竞态（另一条连接刚刚解决）：读回原记录走幂等路径。
      const current = loadQuestionForCommand(store, command, question.questionId)
      return {
        ok: true,
        result: { alreadyResolved: true, resolution: resolutionProjection(current) },
        versions: versionsOf(getTaskRecord(store, task.id) ?? task),
      }
    }

    const resolved = loadQuestionForCommand(store, command, question.questionId)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'user_question.resolved',
      createdAt: now,
      payload: resolvedEventPayload(resolved, { usedRecommendation: false }),
    })
    const afterIndex = removeActiveQuestion(store, task, question.questionId, now)

    // ④ 唤醒：blocking 且任务确实停在 WAITING_HUMAN → 走既有白名单边回 RUNNING。
    const taskView = this.wakeAfterQuestion(task.id, resolved.blocking, `问题 ${question.questionId} 已回答，唤醒继续`)
    return {
      ok: true,
      result: {
        resolution: resolutionProjection(resolved),
        ...(taskView === undefined ? {} : { task: taskView }),
      },
      versions: versionsOf(getTaskRecord(store, task.id) ?? afterIndex),
    }
  }

  /** `question.cancel`：取消一个仍 OPEN 的问题（已解决 = 幂等返回；blocking 任务照常唤醒）。 */
  private handleQuestionCancel(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const question = loadQuestionForCommand(store, command, payload.question_id)
    const task = loadQuestionTask(store, question)
    if (readQuestionStatus(question.status) !== 'OPEN') {
      return {
        ok: true,
        result: { alreadyResolved: true, resolution: resolutionProjection(question) },
        versions: versionsOf(task),
      }
    }
    if (command.expected_task_version !== task.taskVersion) {
      throw new DomainError(
        'EXIT_STALE_VERSION',
        `任务版本过期：取消 expected_task_version=${command.expected_task_version}，`
        + `库内 task_version=${task.taskVersion}；问题仍是 OPEN，请重读后重试`,
      )
    }

    const now = this.now()
    const cancelledBy = optionalText(payload.cancelled_by, 'payload.cancelled_by') ?? 'user'
    const changed = resolveQuestionRecord(store, question.questionId, {
      status: 'CANCELLED',
      resolutionSource: 'SYSTEM',
      resolvedOptionIds: null,
      customAnswer: null,
      answerRef: null,
      resolvedAt: now,
      resolvedBy: cancelledBy,
    })
    if (changed === 0) {
      const current = loadQuestionForCommand(store, command, question.questionId)
      return {
        ok: true,
        result: { alreadyResolved: true, resolution: resolutionProjection(current) },
        versions: versionsOf(getTaskRecord(store, task.id) ?? task),
      }
    }

    const resolved = loadQuestionForCommand(store, command, question.questionId)
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'user_question.resolved',
      createdAt: now,
      payload: resolvedEventPayload(resolved, { usedRecommendation: false }),
    })
    const afterIndex = removeActiveQuestion(store, task, question.questionId, now)
    const taskView = this.wakeAfterQuestion(
      task.id,
      resolved.blocking,
      `问题 ${question.questionId} 已取消，唤醒继续（原阻塞等待点已解除）`,
    )
    return {
      ok: true,
      result: {
        resolution: resolutionProjection(resolved),
        ...(taskView === undefined ? {} : { task: taskView }),
      },
      versions: versionsOf(getTaskRecord(store, task.id) ?? afterIndex),
    }
  }

  private handleQuestionResolveExpired(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const question = loadQuestionForCommand(store, command, payload.question_id)
    const task = loadQuestionTask(store, question)
    if (readQuestionStatus(question.status) !== 'OPEN') {
      return {
        ok: true,
        result: { alreadyResolved: true, resolution: resolutionProjection(question) },
        versions: versionsOf(task),
      }
    }

    const now = this.now()
    if (question.expiresAt === null || now < question.expiresAt) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `问题 ${question.questionId} 尚未到期（expires_at=${String(question.expiresAt)}，now=${now}）：`
        + '超时推进由域层时钟判定，不接受调用方自报过期',
      )
    }

    const action = readTimeoutAction(question.timeoutAction)
    /**
     * A2：HIGH 风险绝不允许超时自动选择推荐项。
     * 用 `HIGH_RISK_TIMEOUT_ACTIONS.includes` 而不是只挡 CONTINUE_RECOMMENDED：
     * 未来新增的到期动作默认也进不了高风险清单（白名单思维，与状态机同一纪律）。
     */
    if (readQuestionRisk(question.risk) === 'HIGH' && !HIGH_RISK_TIMEOUT_ACTIONS.includes(action)) {
      throw new DomainError(
        'EXIT_QUESTION_INVALID',
        `问题 ${question.questionId} 风险为 HIGH，却配置了 timeout_action=${action}：`
        + `高风险提问只允许 ${HIGH_RISK_TIMEOUT_ACTIONS.join(' / ')}（不得超时自动选择推荐项）；`
        + '问题保持 OPEN，等用户显式回答或取消',
      )
    }
    const recommended = question.recommendedOptionIds ?? []
    const source = action === 'CONTINUE_RECOMMENDED' ? 'TIMEOUT_RECOMMENDED' : 'SYSTEM'
    const resolvedOptionIds = action === 'CONTINUE_RECOMMENDED' ? recommended : null
    const changed = resolveQuestionRecord(store, question.questionId, {
      status: 'EXPIRED',
      resolutionSource: source,
      resolvedOptionIds,
      customAnswer: null,
      answerRef: null,
      resolvedAt: now,
      resolvedBy: 'system',
    })
    if (changed === 0) {
      const current = loadQuestionForCommand(store, command, question.questionId)
      return {
        ok: true,
        result: { alreadyResolved: true, resolution: resolutionProjection(current) },
        versions: versionsOf(getTaskRecord(store, task.id) ?? task),
      }
    }

    const resolved = loadQuestionForCommand(store, command, question.questionId)
    // 先摘索引再取消步骤：万一步骤转移失败，索引状态也已与「问题已解决」一致。
    const afterIndex = removeActiveQuestion(store, task, question.questionId, now)
    let stepCancel: { stepId: string; skipped: boolean; reason?: string } | undefined
    if (action === 'CANCEL_STEP') stepCancel = this.cancelStepForExpiredQuestion(task.id, resolved)

    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'user_question.resolved',
      createdAt: now,
      payload: {
        ...resolvedEventPayload(resolved, {
          usedRecommendation: action === 'CONTINUE_RECOMMENDED',
          extra: stepCancel === undefined
            ? {}
            : {
                step_cancel_skipped: stepCancel.skipped,
                ...(stepCancel.stepId.length === 0 ? {} : { step_id: stepCancel.stepId }),
                ...(stepCancel.reason === undefined ? {} : { step_cancel_skipped_reason: stepCancel.reason }),
              },
        }),
      },
    })

    /**
     * 唤醒口径（任务卡 V5 / V7 / V8）：
     * - **CONTINUE_RECOMMENDED**：按推荐项继续 = 任务可以往下跑了 → blocking 任务唤醒（V5）；
     * - **EXPIRE_ONLY**：只标过期，没有任何推进依据 → 保持 WAITING_HUMAN（V7）；
     * - **CANCEL_STEP**：步骤被取消，「接下来做什么」要人决断 → 不自动唤醒（V8 / §8 取舍）。
     */
    const taskView = action === 'CONTINUE_RECOMMENDED'
      ? this.wakeAfterQuestion(
          task.id,
          resolved.blocking,
          `问题 ${question.questionId} 到期，已按推荐项继续（TIMEOUT_RECOMMENDED），任务唤醒`,
        )
      : undefined

    const fresh = getTaskRecord(store, task.id) ?? afterIndex
    return {
      ok: true,
      result: {
        resolution: resolutionProjection(resolved),
        ...(taskView === undefined ? {} : { task: taskView }),
        ...(stepCancel === undefined
          ? {}
          : {
              step: {
                stepId: stepCancel.stepId,
                cancelled: !stepCancel.skipped,
                ...(stepCancel.reason === undefined ? {} : { reason: stepCancel.reason }),
              },
            }),
      },
      versions: versionsOf(fresh),
    }
  }

  private wakeAfterQuestion(
    taskId: string,
    blocking: boolean,
    note: string,
  ): { taskId: string; taskVersion: number; status: string } | undefined {
    if (!blocking) return undefined
    const task = getTaskRecord(this.store, taskId)
    if (task === undefined || readTaskStatus(task.status) !== 'WAITING_HUMAN') return undefined
    const resumed = this.execute({
      type: 'task.transition',
      task_id: taskId,
      expected_task_version: task.taskVersion,
      payload: { to: 'RUNNING', note },
    })
    if (!resumed.ok) throw new DomainError(resumed.error.code, resumed.error.message)
    return { taskId, taskVersion: resumed.versions.taskVersion, status: 'RUNNING' }
  }

  /**
   * CANCEL_STEP 的步骤取消（**best-effort**，任务卡 §5 / §8 重要取舍）。
   *
   * 只有「有 run_id → Run 仍在 → 步骤仍是 RUNNING / WAITING_HUMAN」才真的取消；
   * 其余（无 Run、Run 不属于本任务、步骤已终态）一律如实记录跳过原因，
   * **不强行改状态**——问题照常 EXPIRED，跳过的原因进事件 payload。
   */
  private cancelStepForExpiredQuestion(
    taskId: string,
    question: QuestionRecordRow,
  ): { stepId: string; skipped: boolean; reason?: string } {
    if (question.runId === null) return { stepId: '', skipped: true, reason: 'run_missing' }
    const run = getRunRecord(this.store, question.runId)
    if (run === undefined || run.taskId !== taskId) {
      return { stepId: '', skipped: true, reason: 'run_not_found' }
    }
    const step = getStepRecord(this.store, run.stepId)
    if (step === undefined || step.taskId !== taskId) {
      return { stepId: run.stepId, skipped: true, reason: 'step_not_found' }
    }
    const stepStatus = readStepStatus(step.status)
    if (stepStatus !== 'RUNNING' && stepStatus !== 'WAITING_HUMAN') {
      return { stepId: step.id, skipped: true, reason: `step_${stepStatus}` }
    }
    const current = getTaskRecord(this.store, taskId)
    if (current === undefined) return { stepId: step.id, skipped: true, reason: 'task_missing' }
    const cancelled = this.execute({
      type: 'step.transition',
      task_id: taskId,
      expected_task_version: current.taskVersion,
      payload: {
        step_id: step.id,
        to: 'CANCELLED',
        note: `问题 ${question.questionId} 到期（CANCEL_STEP）：该步骤被取消，后续走向待人工决定`,
      },
    })
    if (!cancelled.ok) return { stepId: step.id, skipped: true, reason: `rejected_${cancelled.error.code}` }
    return { stepId: step.id, skipped: false }
  }


  private handleScenarioSeed(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const workspaceRoot = requireAbsolutePath(payload.workspace_root, 'payload.workspace_root')
    const now = this.now()
    const created: string[] = []
    const skipped: string[] = []
    /** 目录被别的工作区占用（用户显式配过同一路径）：跳过该内置工作区，**不中断 boot**。 */
    const conflicts: string[] = []
    for (const seed of BUILTIN_SCENARIOS) {
      assertPathSafeId(seed.scenarioId, '内置场景 id')
      const preset = getScenarioPresetRecord(store, seed.scenarioId)
      let touched = false
      if (preset === undefined) {
        insertScenarioPresetRecord(store, {
          scenarioId: seed.scenarioId,
          version: 1,
          name: seed.name,
          state: 'ACTIVE',
          builtin: true,
          config: normalizeScenarioConfig(seed.config),
          createdBy: 'SYSTEM',
          createdAt: now,
          updatedAt: now,
        })
        touched = true
      }
      if (getWorkspaceRecord(store, seed.scenarioId) === undefined) {
        const workdir = join(workspaceRoot, seed.scenarioId)
        if (workdirOwner(store, workdir, seed.scenarioId) === undefined) {
          insertWorkspaceRecord(store, {
            workspaceId: seed.scenarioId,
            scenarioId: seed.scenarioId,
            workspaceVersion: 1,
            state: 'ACTIVE',
            overrides: {},
            memoryScopeId: memoryScopeIdOf(seed.scenarioId),
            workdir,
            createdAt: now,
          })
          touched = true
        } else {
          conflicts.push(seed.scenarioId)
        }
      }
      // 每个内置场景在结果里恰好出现一次（部分缺失也算 created：补上了就是新建）。
      if (touched) created.push(seed.scenarioId)
      else skipped.push(seed.scenarioId)
    }
    return {
      ok: true,
      result: { created, skipped, conflicts, workspaceRoot },
      versions: zeroVersions(),
    }
  }

  /**
   * `scenario.create`：纯配置创建场景（FR-1-08），**默认同建 1:1 工作区**。
   *
   * 为什么 workspace_id 就用 scenario_id：1:1 起步只需要一个稳定可预测的目录 / 作用域，
   * 多工作区同场景走显式的 `workspace.create`（不在这里猜「要不要再建一条」）。
   */
  private handleScenarioCreate(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const scenarioId = assertPathSafeId(requiredText(payload.scenario_id, 'payload.scenario_id'), 'payload.scenario_id')
    const workspaceRoot = requireAbsolutePath(payload.workspace_root, 'payload.workspace_root')
    if (getScenarioPresetRecord(store, scenarioId) !== undefined) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `场景已存在：${scenarioId}（创建不覆盖既有配置；改配置走 scenario.update）`,
      )
    }
    if (getWorkspaceRecord(store, scenarioId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `工作区 id 已被占用：${scenarioId}（1:1 同建要求两者同名）`)
    }
    const name = requiredText(payload.name, 'payload.name')
    const config = normalizeScenarioConfig(payload.config ?? {})
    const now = this.now()
    const memoryScopeId = memoryScopeIdOf(scenarioId)
    insertScenarioPresetRecord(store, {
      scenarioId,
      version: 1,
      name,
      state: 'ACTIVE',
      builtin: false,
      config,
      createdBy: 'USER',
      createdAt: now,
      updatedAt: now,
    })
    const workdir = join(workspaceRoot, scenarioId)
    // 修单 G2：同一目录不能挂两个工作区（产物 / 记忆目录会混在一起，隔离被静默破坏）。
    assertWorkdirAvailable(store, workdir, scenarioId)
    insertWorkspaceRecord(store, {
      workspaceId: scenarioId,
      scenarioId,
      workspaceVersion: 1,
      state: 'ACTIVE',
      overrides: {},
      memoryScopeId,
      workdir,
      createdAt: now,
    })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'scenario.config.changed',
      createdAt: now,
      payload: { scenario_id: scenarioId, version: 1, previous_version: null, name, state: 'ACTIVE', created: true },
    })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'workspace.config.changed',
      createdAt: now,
      payload: {
        workspace_id: scenarioId,
        scenario_id: scenarioId,
        workspace_version: 1,
        previous_version: null,
        memory_scope_id: memoryScopeId,
        workdir,
        created: true,
      },
    })
    return {
      ok: true,
      result: {
        scenarioId,
        version: 1,
        name,
        state: 'ACTIVE',
        builtin: false,
        config,
        workspaceId: scenarioId,
        memoryScopeId,
        workdir,
      },
      versions: zeroVersions(),
    }
  }

  /** `scenario.update`：改名字 / 状态 / 配置（expected_scenario_version 乐观锁，version+1）。 */
  private handleScenarioUpdate(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const scenarioId = requiredText(payload.scenario_id, 'payload.scenario_id')
    const expected = requiredInteger(payload.expected_scenario_version, 'payload.expected_scenario_version')
    const record = getScenarioPresetRecord(store, scenarioId)
    if (record === undefined) throw new DomainError('EXIT_NOT_FOUND', `场景不存在：${scenarioId}`)
    if (record.version !== expected) {
      throw new DomainError(
        'EXIT_STALE_VERSION',
        `场景版本过期：expected_scenario_version=${expected}，库内 version=${record.version}；请重读后重提`,
      )
    }
    const name = optionalText(payload.name, 'payload.name')
    if (name !== undefined && name.trim().length === 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.name 必须是非空字符串（可省略）')
    }
    const state = payload.state === undefined ? undefined : parseScenarioState(payload.state)
    const config = payload.config === undefined ? undefined : normalizeScenarioConfig(payload.config)
    if (name === undefined && state === undefined && config === undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'scenario.update 至少需要 name / state / config 之一')
    }
    // 库内旧配置先过完整性校验：破损的旧值不能当成「合法的差异」被静默覆盖。
    const previousConfig = checkedScenarioConfig(record.config, '库内场景配置')
    const configChanged = config !== undefined && canonicalConfigJson(config) !== canonicalConfigJson(previousConfig)
    const nameChanged = name !== undefined && name !== record.name
    const stateChanged = state !== undefined && state !== record.state
    if (!configChanged && !nameChanged && !stateChanged) {
      return {
        ok: true,
        result: { scenarioId, version: record.version, previousVersion: record.version, changed: false },
        versions: zeroVersions(),
      }
    }
    const previousVersion = record.version
    const now = this.now()
    record.version = previousVersion + 1
    if (name !== undefined) record.name = name
    if (state !== undefined) record.state = state
    if (config !== undefined) record.config = config
    record.updatedAt = now
    // 库内配置必须继续合法：写入前已经 normalizeScenarioConfig 校验；这里读回时也会再校验。
    readScenarioState(record.state)
    saveScenarioPresetRecord(store, record)
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'scenario.config.changed',
      createdAt: now,
      payload: {
        scenario_id: scenarioId,
        version: record.version,
        previous_version: previousVersion,
        name: record.name,
        state: record.state,
        fields: [
          ...(nameChanged ? ['name'] : []),
          ...(stateChanged ? ['state'] : []),
          ...(configChanged ? ['config'] : []),
        ],
        created: false,
      },
    })
    return {
      ok: true,
      result: {
        scenarioId,
        version: record.version,
        previousVersion,
        name: record.name,
        state: record.state,
        changed: true,
      },
      versions: zeroVersions(),
    }
  }

  /** `workspace.create`：在某场景下建第二个工作区（显式路径；1:1 默认由 scenario.create 同建）。 */
  private handleWorkspaceCreate(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const workspaceId = assertPathSafeId(requiredText(payload.workspace_id, 'payload.workspace_id'), 'payload.workspace_id')
    const scenarioId = requiredText(payload.scenario_id, 'payload.scenario_id')
    const scenario = getScenarioPresetRecord(store, scenarioId)
    if (scenario === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `场景不存在：${scenarioId}（工作区必须挂在一个已存在的场景下）`)
    }
    // G1 残余：停用场景下不新建工作区（新工作区一出生就不可用，只会制造困惑）。
    if (readScenarioState(scenario.state) !== 'ACTIVE') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `场景 ${scenarioId} 已停用（${scenario.state}）：不能在其下新建工作区；先恢复 ACTIVE`,
      )
    }
    if (getWorkspaceRecord(store, workspaceId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `工作区已存在：${workspaceId}`)
    }
    const overrides = normalizeScenarioConfig(payload.overrides ?? {})
    /**
     * 修单 G2：`workdir` / `workspace_root` 必须是**非空绝对路径**。
     * 空串过去会 join 出一个相对路径（`ws_id`），执行时被沙箱当越界拒绝——晚失败且难解释；
     * 这里在写入时就拒绝（fail loud），不把畸形路径存进库。
     */
    const explicitWorkdir = optionalText(payload.workdir, 'payload.workdir')
    const workspaceRoot = optionalText(payload.workspace_root, 'payload.workspace_root')
    if (explicitWorkdir === undefined && workspaceRoot === undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'workspace.create 需要 workdir 或 workspace_root 之一（决定工作目录）')
    }
    if (explicitWorkdir !== undefined) requireAbsolutePath(explicitWorkdir, 'payload.workdir')
    if (workspaceRoot !== undefined) requireAbsolutePath(workspaceRoot, 'payload.workspace_root')
    const workdir = explicitWorkdir ?? join(workspaceRoot as string, workspaceId)
    assertWorkdirAvailable(store, workdir, workspaceId)
    const memoryScopeId = memoryScopeIdOf(workspaceId)
    const now = this.now()
    insertWorkspaceRecord(store, {
      workspaceId,
      scenarioId,
      workspaceVersion: 1,
      state: 'ACTIVE',
      overrides,
      memoryScopeId,
      workdir,
      createdAt: now,
    })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'workspace.config.changed',
      createdAt: now,
      payload: {
        workspace_id: workspaceId,
        scenario_id: scenarioId,
        workspace_version: 1,
        previous_version: null,
        memory_scope_id: memoryScopeId,
        workdir,
        created: true,
      },
    })
    return {
      ok: true,
      result: { workspaceId, scenarioId, workspaceVersion: 1, state: 'ACTIVE', memoryScopeId, workdir, overrides },
      versions: zeroVersions(),
    }
  }

  private handleWorkspaceUpdateConfig(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const workspaceId = requiredText(payload.workspace_id, 'payload.workspace_id')
    const expected = requiredInteger(payload.expected_workspace_version, 'payload.expected_workspace_version')
    const record = getWorkspaceRecord(store, workspaceId)
    if (record === undefined) throw new DomainError('EXIT_NOT_FOUND', `工作区不存在：${workspaceId}`)
    if (record.workspaceVersion !== expected) {
      throw new DomainError(
        'EXIT_STALE_VERSION',
        `工作区版本过期：expected_workspace_version=${expected}，库内 workspace_version=${record.workspaceVersion}；请重读后重提`,
      )
    }
    const overrides = normalizeScenarioConfig(payload.overrides)
    readWorkspaceState(record.state)
    const previous = checkedScenarioConfig(record.overrides, '库内工作区覆盖配置')
    if (canonicalConfigJson(overrides) === canonicalConfigJson(previous)) {
      return {
        ok: true,
        result: { workspaceId, workspaceVersion: record.workspaceVersion, previousVersion: record.workspaceVersion, changed: false },
        versions: zeroVersions(),
      }
    }
    const previousVersion = record.workspaceVersion
    const now = this.now()
    record.workspaceVersion = previousVersion + 1
    record.overrides = overrides
    saveWorkspaceRecord(store, record)
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'workspace.config.changed',
      createdAt: now,
      payload: {
        workspace_id: workspaceId,
        scenario_id: record.scenarioId,
        workspace_version: record.workspaceVersion,
        previous_version: previousVersion,
        fields: ['overrides'],
        created: false,
      },
    })
    return {
      ok: true,
      result: {
        workspaceId,
        workspaceVersion: record.workspaceVersion,
        previousVersion,
        overrides,
        changed: true,
      },
      versions: zeroVersions(),
    }
  }

  private handlePolicyTake(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    assertTaskMutable(task, '固化策略快照')
    const workspaceId = requiredText(payload.workspace_id, 'payload.workspace_id')
    const activeRun = listRunRecords(store, { taskId: task.id, limit: 10_000 }).find(
      (run) => readRunStatus(run.status) === 'RUNNING',
    )
    if (activeRun !== undefined) {
      throw new DomainError(
        'EXIT_PROTECTED_NODE',
        `任务 ${task.id} 还有活跃 Run ${activeRun.id}（RUNNING）：策略快照不可原地改写。`
        + '先让 Run 结束（或在安全点 checkpoint 后取消它），再显式应用新策略；'
        + '「安全点接续编排」登记在后续工作包。',
      )
    }
    const resolved = this.resolveWorkspacePolicyOf(store, workspaceId)
    if (resolved.scenarioState !== 'ACTIVE') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `场景 ${resolved.scenarioId} 已停用（${resolved.scenarioState}）：停用的场景不再用于新任务，`
        + '先 scenario.update 恢复 ACTIVE（或换一个工作区）',
      )
    }
    // G1 残余：归档工作区同样不能承载新任务（归档不删任务，但不再是新任务的执行环境）。
    if (resolved.workspaceState !== 'ACTIVE') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `工作区 ${resolved.workspaceId} 已归档（${resolved.workspaceState}）：不能作为新任务的执行环境；`
        + '换一个工作区，或先恢复其状态',
      )
    }
    const workspaceRecord = getWorkspaceRecord(store, workspaceId)
    const scenarioRecord = workspaceRecord === undefined
      ? undefined
      : getScenarioPresetRecord(store, workspaceRecord.scenarioId)
    const presetConfig = scenarioRecord === undefined
      ? {}
      : checkedScenarioConfig(scenarioRecord.config, '场景预设配置')
    const workspaceConfig = workspaceRecord === undefined
      ? {}
      : checkedScenarioConfig(workspaceRecord.overrides, '工作区覆盖配置')
    const layerOf = (key: keyof ScenarioConfig): 'workspace' | 'preset' | 'builtin' => {
      if (workspaceConfig[key] !== undefined) return 'workspace'
      if (presetConfig[key] !== undefined) return 'preset'
      return 'builtin'
    }
    const configSources = {
      autonomy: layerOf('autonomy_policy_id'),
      model_route: layerOf('model_route_id'),
      reasoning: layerOf('reasoning_mode'),
      interaction: layerOf('default_interaction_mode'),
    }

    // 修单 G5：幂等键含 workspace_id（同配置不同工作区的 provenance 不能互相顶替）。
    const snapshotId = policySnapshotIdOf(task.id, resolved.workspaceId, resolved.configHash, task.taskVersion)
    const existing = getPolicySnapshotRecord(store, snapshotId)
    const previousSnapshotId = task.policySnapshotId
    const moved = previousSnapshotId !== snapshotId
    if (existing !== undefined && !moved) {
      return {
        ok: true,
        result: {
          taskId: task.id,
          policySnapshotId: snapshotId,
          configHash: resolved.configHash,
          scenarioId: resolved.scenarioId,
          scenarioVersion: resolved.scenarioVersion,
          workspaceVersion: resolved.workspaceVersion,
          taskContractVersion: task.contractVersion,
          created: false,
        },
        versions: versionsOf(task),
      }
    }
    const now = this.now()
    if (existing === undefined) {
      insertPolicySnapshotRecord(store, {
        policySnapshotId: snapshotId,
        taskId: task.id,
        workspaceId: resolved.workspaceId,
        scenarioId: resolved.scenarioId,
        scenarioVersion: resolved.scenarioVersion,
        workspaceVersion: resolved.workspaceVersion,
        taskContractVersion: task.contractVersion,
        resolvedConfig: resolved.config,
        configHash: resolved.configHash,
        createdAt: now,
      })
    }
    task.policySnapshotId = snapshotId
    task.updatedAt = now
    saveTaskRecord(store, task)
    if (existing === undefined) {
      appendDomainEventRecord(store, {
        taskId: task.id,
        type: 'policy.snapshot.taken',
        createdAt: now,
        payload: {
          task_id: task.id,
          policy_snapshot_id: snapshotId,
          workspace_id: resolved.workspaceId,
          scenario_id: resolved.scenarioId,
          scenario_version: resolved.scenarioVersion,
          workspace_version: resolved.workspaceVersion,
          task_contract_version: task.contractVersion,
          config_hash: resolved.configHash,
          // 解析结果进事件（面板与复盘不必回查快照表就能看到「当时是什么」）。
          resolved_config: resolved.config,
          config_sources: configSources,
        },
      })
    }
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'policy.applied',
      createdAt: now,
      payload: {
        task_id: task.id,
        policy_snapshot_id: snapshotId,
        previous_snapshot_id: previousSnapshotId,
        workspace_id: resolved.workspaceId,
        // 活跃 Run 没有被这次应用改写（与 guardrail.config.applied 同一口径）。
        active_runs_untouched: true,
      },
    })
    return {
      ok: true,
      result: {
        taskId: task.id,
        policySnapshotId: snapshotId,
        configHash: resolved.configHash,
        scenarioId: resolved.scenarioId,
        scenarioVersion: resolved.scenarioVersion,
        workspaceVersion: resolved.workspaceVersion,
        taskContractVersion: task.contractVersion,
        created: existing === undefined,
      },
      versions: versionsOf(task),
    }
  }


  /**
   * `memory.propose`：三入口统一落 **DRAFT**（LLM 建议 / 纠正派生 / 用户主动）。
   *
   * 三条口径：
   * 1. **DRAFT 不约束**：不进入 ApplicableRuleSet，只有 `memory.approve` 能激活；
   * 2. **幂等**：`idempotency_key` UNIQUE；重复提议返回既有行（`deduplicated: true`），不重复插；
   * 3. **场景隔离**：`memory_scope_id` 给定 → `scope = workspace:<id>`；缺省 → `global` 草案
   *    （批准时可用 `memory.approve` 的 `approved_scope` 定稿 / 晋升）。
   *
   * 执行绑定（`enforcements`）拆入 `rule_enforcements`，资产行只存 id 引用数组。
   */
  private handleMemoryPropose(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const idempotencyKey = requiredText(payload.idempotency_key, 'payload.idempotency_key')
    const existing = getMemoryAssetRecordByIdempotencyKey(store, idempotencyKey)
    if (existing !== undefined) {
      return {
        ok: true,
        result: { ...memoryAssetView(existing), deduplicated: true },
        versions: zeroVersions(),
      }
    }

    const kind = readMemoryAssetKind(payload.asset_kind)
    const errors = validateMemoryContent(kind, payload.content)
    if (errors.length > 0) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `memory.propose 的 content 不合法（${kind}，${errors.length} 处）：${errors.join('；')}`,
      )
    }
    const sourceRefs = [...(optionalStringArray(payload.source_refs, 'payload.source_refs') ?? [])]
    const memoryScopeId = optionalText(payload.memory_scope_id, 'payload.memory_scope_id') ?? null
    const explicitScope = optionalText(payload.scope, 'payload.scope')
    if (explicitScope !== undefined && memoryScopeId !== null) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.scope 与 payload.memory_scope_id 只能给一个')
    }
    const scope = explicitScope !== undefined
      ? requireRuleScope(explicitScope)
      : memoryScopeId === null ? 'global' : workspaceRuleScope(memoryScopeId)

    // 入口二：完成后「固化经验」必须指向真实且已完成的任务；来源任务自动进 refs。
    const sourceTaskId = optionalText(payload.task_id, 'payload.task_id')
    if (sourceTaskId !== undefined) {
      const task = getTaskRecord(store, sourceTaskId)
      if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `来源任务不存在：${sourceTaskId}`)
      if (readTaskStatus(task.status) !== 'COMPLETED') {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `「固化经验」只接受已完成任务：${sourceTaskId} 当前 ${readTaskStatus(task.status)}`,
        )
      }
      const ref = `task:${sourceTaskId}`
      if (!sourceRefs.includes(ref)) sourceRefs.push(ref)
    }

    // 入口一：纠偏案例必须真实存在，案例引用与 source_case_ids 一起落库（可回溯）。
    const correctionId = optionalText(payload.correction_id, 'payload.correction_id')
    let content = payload.content
    if (correctionId !== undefined) {
      const record = getCorrectionCaseRecord(store, correctionId)
      if (record === undefined) throw new DomainError('EXIT_NOT_FOUND', `纠偏案例不存在：${correctionId}`)
      const ref = `case:${correctionId}`
      if (!sourceRefs.includes(ref)) sourceRefs.push(ref)
      if (record.userInstructionRef.length > 0 && !sourceRefs.includes(record.userInstructionRef)) {
        sourceRefs.push(record.userInstructionRef)
      }
      if (kind === 'CORRECTION' && isPlainRecordValue(content)) {
        const recordContent = { ...content }
        const cases = Array.isArray(recordContent.source_case_ids)
          ? recordContent.source_case_ids.filter((item): item is string => typeof item === 'string')
          : []
        if (!cases.includes(correctionId)) cases.push(correctionId)
        recordContent.source_case_ids = cases
        content = recordContent
      }
    }

    // 入口三 / 入口一：来源任务 / 案例引用必须可解析（不存在的引用不静默落库）。
    const sourceTaskIds = optionalStringArray(payload.source_task_ids, 'payload.source_task_ids') ?? []
    for (const taskId of sourceTaskIds) {
      if (getTaskRecord(store, taskId) === undefined) {
        throw new DomainError('EXIT_NOT_FOUND', `来源任务不存在：${taskId}`)
      }
      const ref = `task:${taskId}`
      if (!sourceRefs.includes(ref)) sourceRefs.push(ref)
    }
    const sourceCaseIds = optionalStringArray(payload.source_case_ids, 'payload.source_case_ids') ?? []
    for (const caseId of sourceCaseIds) {
      if (getCorrectionCaseRecord(store, caseId) === undefined) {
        throw new DomainError('EXIT_NOT_FOUND', `来源案例不存在：${caseId}`)
      }
      const ref = `case:${caseId}`
      if (!sourceRefs.includes(ref)) sourceRefs.push(ref)
    }
    if (kind === 'WORKFLOW' && isPlainRecordValue(content)) {
      const declared = Array.isArray(content.source_task_ids)
        ? content.source_task_ids.filter((item): item is string => typeof item === 'string')
        : []
      const merged = [...new Set([...declared, ...sourceTaskIds])]
      if (merged.length > 0) content = { ...content, source_task_ids: merged }
    }

    const supersedes = optionalText(payload.supersedes, 'payload.supersedes') ?? null
    const createdBy = readMemoryActor(payload.created_by, 'SYSTEM')
    const assetId = optionalNonEmptyText(payload.asset_id, 'payload.asset_id') ?? `asset_${randomUUID()}`
    if (getMemoryAssetRecord(store, assetId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `记忆资产已存在：${assetId}`)
    }

    const enforcementInputs = normalizeEnforcements(payload.enforcements)
    const now = this.now()
    const enforcementRecords = enforcementInputs.map((input, index) => ({
      enforcementId: `enf_${sha256Hex(`${assetId}\u0000${String(index)}\u0000${input.kind}`).slice(0, 16)}`,
      assetId,
      version: 1,
      kind: input.kind,
      validatorRef: input.validatorRef ?? null,
      workflowStepId: input.workflowStepId ?? null,
      onFailure: input.onFailure,
      createdAt: now,
    }))
    for (const record of enforcementRecords) insertRuleEnforcementRecord(store, record)

    const asset: MemoryAssetRecord = {
      assetId,
      assetKind: kind,
      version: 1,
      state: 'DRAFT',
      scope,
      content,
      sourceRefs,
      supersedes,
      memoryScopeId: scope.startsWith('workspace:') ? scope.slice('workspace:'.length) : null,
      enforcementIds: enforcementRecords.map((record) => record.enforcementId),
      idempotencyKey,
      approvedBy: null,
      approvedAt: null,
      createdBy,
      createdAt: now,
      updatedAt: now,
    }
    insertMemoryAssetRecord(store, asset)
    recordMemoryAssetVersion(store, asset, { now, reason: 'proposed' })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'memory.asset.state.changed',
      createdAt: now,
      payload: {
        asset_id: assetId,
        asset_kind: kind,
        version: 1,
        from_state: null,
        to_state: 'DRAFT',
        scope,
        actor: createdBy,
        reason: 'proposed',
        source_refs: sourceRefs,
      },
    })
    return {
      ok: true,
      result: { ...memoryAssetView(asset), deduplicated: false },
      versions: zeroVersions(),
    }
  }

  private handleMemoryApprove(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const asset = loadMemoryAssetForCommand(store, payload)
    const from = readMemoryAssetState(asset.state)
    assertMemoryTransition(from, 'ACTIVE')
    const approvedScope = requireRuleScope(payload.approved_scope)
    assertMemoryScopeExists(store, approvedScope)
    const approvedBy = readMemoryActor(payload.approved_by, 'USER')
    const recoveryReviewRefs = optionalStringArray(payload.recovery_review_refs, 'payload.recovery_review_refs') ?? []
    if (from === 'SUSPECT') assertRecoveryReviewRefs(store, asset.assetId, recoveryReviewRefs)
    const now = this.now()
    const previousVersion = asset.version
    asset.state = 'ACTIVE'
    asset.version = previousVersion + 1
    asset.scope = approvedScope
    asset.approvedBy = approvedBy
    asset.approvedAt = now
    asset.updatedAt = now
    saveMemoryAssetRecord(store, asset)
    recordMemoryAssetVersion(store, asset, {
      now,
      reason: from === 'ACTIVE'
        ? 're-scoped'
        : from === 'SUSPECT' ? 're-approved after new verification' : 'approved by user',
      recoveryReviewRefs,
    })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'memory.asset.state.changed',
      createdAt: now,
      payload: {
        asset_id: asset.assetId,
        asset_kind: asset.assetKind,
        version: asset.version,
        from_state: from,
        to_state: 'ACTIVE',
        scope: approvedScope,
        actor: approvedBy,
        reason: from === 'ACTIVE'
          ? 're-scoped'
          : from === 'SUSPECT' ? 're-approved after new verification' : 'approved by user',
        recovery_review_refs: recoveryReviewRefs,
      },
    })
    return {
      ok: true,
      result: {
        ...memoryAssetView(asset),
        previousState: from,
        previousVersion,
        approvedBy,
        approvedAt: now,
        recoveryReviewRefs,
      },
      versions: zeroVersions(),
    }
  }

  private handleMemoryTransitionCommand(
    store: EngineStore,
    command: DomainCommand,
    to: MemoryAssetState,
  ): CommandResult {
    const payload = payloadOf(command)
    const asset = loadMemoryAssetForCommand(store, payload)
    const from = readMemoryAssetState(asset.state)
    assertMemoryTransition(from, to)
    const reason = to === 'SUSPECT'
      ? requiredText(payload.reason, 'payload.reason')
      : optionalText(payload.reason, 'payload.reason') ?? `memory.${to.toLowerCase()}`
    const suspectEvidenceRefs = to === 'SUSPECT'
      ? optionalStringArray(payload.evidence_refs, 'payload.evidence_refs') ?? []
      : []
    if (to === 'SUSPECT' && suspectEvidenceRefs.length === 0) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        'memory.suspect 必须提供 evidence_refs（反例证据不能只留一句 reason）',
      )
    }
    const now = this.now()
    const previousVersion = asset.version
    asset.state = to
    asset.version = previousVersion + 1
    asset.updatedAt = now
    saveMemoryAssetRecord(store, asset)
    recordMemoryAssetVersion(store, asset, {
      now,
      reason,
      suspectEvidenceRefs,
    })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'memory.asset.state.changed',
      createdAt: now,
      payload: {
        asset_id: asset.assetId,
        asset_kind: asset.assetKind,
        version: asset.version,
        from_state: from,
        to_state: to,
        scope: asset.scope,
        actor: 'USER',
        reason,
        ...(to === 'SUSPECT' ? { evidence_refs: suspectEvidenceRefs } : {}),
      },
    })
    return {
      ok: true,
      result: {
        ...memoryAssetView(asset),
        previousState: from,
        previousVersion,
        reason,
        ...(to === 'SUSPECT' ? { evidenceRefs: suspectEvidenceRefs } : {}),
      },
      versions: zeroVersions(),
    }
  }

  /**
   * `memory.rollback`：以旧 asset/version 的**内容快照**新建一个 DRAFT 资产，并建立
   * `supersedes` 链。旧资产与当前指针一律不改；再次 `memory.approve` 才产生新的 ACTIVE。
   */
  private handleMemoryRollback(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const sourceAssetId = requiredText(payload.asset_id, 'payload.asset_id')
    const sourceAsset = getMemoryAssetRecord(store, sourceAssetId)
    if (sourceAsset === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `回滚源资产不存在：${sourceAssetId}`)
    }
    const sourceVersion = payload.version === undefined || payload.version === null
      ? sourceAsset.version
      : requiredInteger(payload.version, 'payload.version')
    const versionRow = getMemoryAssetVersionRecord(store, sourceAssetId, sourceVersion)
    if (versionRow === undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `回滚源版本不存在：${sourceAssetId}@v${sourceVersion}`)
    }
    const newAssetId = optionalNonEmptyText(payload.new_asset_id, 'payload.new_asset_id') ?? `asset_${randomUUID()}`
    if (getMemoryAssetRecord(store, newAssetId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `回滚目标资产已存在：${newAssetId}`)
    }
    const idempotencyKey = optionalText(payload.idempotency_key, 'payload.idempotency_key')
      ?? `rollback:${sourceAssetId}@v${sourceVersion}`
    const existing = getMemoryAssetRecordByIdempotencyKey(store, idempotencyKey)
    if (existing !== undefined) {
      return {
        ok: true,
        result: { ...memoryAssetView(existing), deduplicated: true },
        versions: zeroVersions(),
      }
    }
    const scope = requireRuleScope(payload.scope ?? versionRow.scope)
    assertMemoryScopeExists(store, scope)
    const now = this.now()
    const supersedes = `${sourceAssetId}@v${sourceVersion}`
    const sourceEnforcements = Array.isArray(versionRow.enforcement) ? versionRow.enforcement : []
    const enforcementRecords = sourceEnforcements.map((item, index) => {
      const record = typeof item === 'object' && item !== null && !Array.isArray(item)
        ? item as Record<string, unknown>
        : {}
      const kind = readEnforcementKind(record.kind)
      const onFailure = readEnforcementOnFailure(record.on_failure ?? record.onFailure)
      const validatorRef = record.validator_ref ?? record.validatorRef
      const workflowStepId = record.workflow_step_id ?? record.workflowStepId
      return {
        enforcementId: `enf_${sha256Hex(`${newAssetId}\u0000${String(index)}\u0000${kind}`).slice(0, 16)}`,
        assetId: newAssetId,
        version: 1,
        kind,
        validatorRef: typeof validatorRef === 'string' && validatorRef.trim().length > 0 ? validatorRef : null,
        workflowStepId: typeof workflowStepId === 'string' && workflowStepId.trim().length > 0 ? workflowStepId : null,
        onFailure,
        createdAt: now,
      }
    })
    for (const record of enforcementRecords) insertRuleEnforcementRecord(store, record)
    const asset: MemoryAssetRecord = {
      assetId: newAssetId,
      assetKind: sourceAsset.assetKind,
      version: 1,
      state: 'DRAFT',
      scope,
      content: versionRow.content,
      sourceRefs: [...versionRow.sourceRefs, `rollback:${supersedes}`],
      supersedes,
      memoryScopeId: scope.startsWith('workspace:') ? scope.slice('workspace:'.length) : null,
      enforcementIds: enforcementRecords.map((record) => record.enforcementId),
      idempotencyKey,
      approvedBy: null,
      approvedAt: null,
      createdBy: readMemoryActor(payload.created_by, 'USER'),
      createdAt: now,
      updatedAt: now,
    }
    insertMemoryAssetRecord(store, asset)
    recordMemoryAssetVersion(store, asset, { now, reason: `rollback from ${supersedes}` })
    appendDomainEventRecord(store, {
      taskId: '',
      type: 'memory.asset.state.changed',
      createdAt: now,
      payload: {
        asset_id: newAssetId,
        asset_kind: asset.assetKind,
        version: 1,
        from_state: null,
        to_state: 'DRAFT',
        scope,
        actor: asset.createdBy,
        reason: 'rollback',
        supersedes,
        source_asset_id: sourceAssetId,
        source_version: sourceVersion,
      },
    })
    return {
      ok: true,
      result: {
        ...memoryAssetView(asset),
        deduplicated: false,
        sourceAssetId,
        sourceVersion,
        supersedes,
      },
      versions: zeroVersions(),
    }
  }

  private handleCorrectionRecord(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const correctionId = optionalNonEmptyText(payload.correction_id, 'payload.correction_id') ?? `corr_${randomUUID()}`
    if (getCorrectionCaseRecord(store, correctionId) !== undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `纠偏案例已存在：${correctionId}`)
    }
    const taskId = optionalText(payload.task_id, 'payload.task_id') ?? null
    const runId = optionalText(payload.run_id, 'payload.run_id') ?? null
    const stepId = optionalText(payload.step_id, 'payload.step_id') ?? null
    const turnId = optionalText(payload.turn_id, 'payload.turn_id') ?? null
    const toolCallIds = optionalStringArray(payload.tool_call_ids, 'payload.tool_call_ids') ?? []
    const verificationRefs = optionalStringArray(payload.verification_refs, 'payload.verification_refs') ?? []
    const context = payload.context === undefined || payload.context === null
      ? {}
      : requireJsonObject(payload.context, 'payload.context')
    const userInstructionRef = requiredText(payload.user_instruction_ref, 'payload.user_instruction_ref')
    const now = this.now()
    insertCorrectionCaseRecord(store, {
      correctionId,
      taskId,
      runId,
      stepId,
      turnId,
      toolCallIds,
      context,
      beforeRef: optionalText(payload.before_ref, 'payload.before_ref') ?? null,
      userInstructionRef,
      afterRef: optionalText(payload.after_ref, 'payload.after_ref') ?? null,
      diffRef: optionalText(payload.diff_ref, 'payload.diff_ref') ?? null,
      verificationRefs,
      createdAt: now,
    })
    appendDomainEventRecord(store, {
      taskId: taskId ?? '',
      type: 'correction.case.recorded',
      createdAt: now,
      payload: {
        correction_id: correctionId,
        task_id: taskId,
        run_id: runId,
        step_id: stepId,
        turn_id: turnId,
        tool_call_ids: toolCallIds,
        user_instruction_ref: userInstructionRef,
        verification_refs: verificationRefs,
      },
    })
    return {
      ok: true,
      result: { correctionId, taskId, runId, turnId, createdAt: now },
      versions: zeroVersions(),
    }
  }

  private handleArtifactVersionRecord(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const task = loadTaskForCommand(store, command)
    const path = requiredText(payload.path, 'payload.path')
    if (!isArtifactVersionKind(payload.kind)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `payload.kind 必须是 source / preview / export，收到 ${JSON.stringify(payload.kind)}`,
      )
    }
    const runId = payload.run_id === undefined || payload.run_id === null
      ? null
      : requiredText(payload.run_id, 'payload.run_id')
    const rendererVersion = payload.renderer_version === undefined || payload.renderer_version === null
      ? null
      : requiredText(payload.renderer_version, 'payload.renderer_version')
    const supersedes = payload.supersedes === undefined || payload.supersedes === null
      ? null
      : requiredText(payload.supersedes, 'payload.supersedes')
    const sha256 = payload.sha256 === undefined || payload.sha256 === null
      ? undefined
      : requiredText(payload.sha256, 'payload.sha256')
    if (sha256 !== undefined && !/^[0-9a-f]{64}$/u.test(sha256)) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.sha256 必须是 64 位小写十六进制')
    }
    const bytes = payload.bytes === undefined || payload.bytes === null
      ? undefined
      : requiredInteger(payload.bytes, 'payload.bytes')
    if (bytes !== undefined && bytes < 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.bytes 必须是非负整数')
    }
    const recorded = recordArtifactVersionCommand(store, {
      taskId: task.id,
      workspaceRoot: this.taskArtifactWorkspaceRoot(task),
      expectedTaskVersion: command.expected_task_version,
      now: this.now(),
      input: {
        path,
        kind: payload.kind,
        runId,
        rendererVersion,
        ...(sha256 === undefined ? {} : { sha256 }),
        ...(bytes === undefined ? {} : { bytes }),
        supersedes,
      },
    })
    const refreshed = getTaskRecord(store, task.id)
    return {
      ok: true,
      result: {
        artifactVersionId: recorded.id,
        taskId: task.id,
        path: recorded.path,
        version: recorded.version,
        supersedes: recorded.supersedes,
        kind: recorded.kind,
        sha256: recorded.sha256,
        bytes: recorded.bytes,
        runId: recorded.runId,
        rendererVersion: recorded.rendererVersion,
        createdAt: recorded.createdAt,
        deduplicated: recorded.deduplicated,
      },
      versions: versionsOf(refreshed ?? task),
    }
  }

  /**
   * 产物工作区根：任务 `originWorkspace` 优先（真实项目目录），否则域层兜底根。
   * 与 `bus/taskFiles` 的 `resolveTaskWorkspaceRoot` 同口径（读面与写面必须解释同一个根）。
   */
  private taskArtifactWorkspaceRoot(task: TaskRecord): string {
    const origin = task.originWorkspace
    return origin !== null && origin.trim().length > 0 ? resolve(origin) : resolve(this.workspaceRootFallback)
  }

  /**
   * `memory.maintenance`：日 / 周 / 月整理运行（冻结契约 §6）。
   *
   * - **版本化**：同周期重跑只追加 `v<version>`，旧报告逐字保留；
   * - **默认零 LLM**：报告全部是确定性统计 / 字面量比较；
   * - **GC 只在 MONTHLY**：以「进入当前状态的版本行 created_at」为年龄起点，
   *   DRAFT>90d / SUSPECT>30d / DISABLED>30d → RETIRED；ACTIVE / 原始案例 / 披露集不碰；
   * - **失败保留 before/after**：单个资产用 SAVEPOINT 包住，失败回滚资产 + 版本行，
   *   但 run 仍记 PARTIAL 与失败原因（不会把失败伪装成已退役）。
   */
  private handleMemoryMaintenance(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const kind: MemoryMaintenanceKind = payload.kind === undefined
      ? 'DAILY'
      : readMemoryMaintenanceKind(payload.kind)
    const now = this.now()
    const scheduledFor = payload.scheduled_for === undefined || payload.scheduled_for === null
      ? now
      : requiredInteger(payload.scheduled_for, 'payload.scheduled_for')
    const scheduledDate = optionalText(payload.scheduled_date, 'payload.scheduled_date')
      ?? new Date(scheduledFor).toISOString().slice(0, 10)
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(scheduledDate)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `scheduled_date 必须是 YYYY-MM-DD，收到 ${JSON.stringify(scheduledDate)}`)
    }
    const triggerId = optionalText(payload.trigger_id, 'payload.trigger_id') ?? null
    const semantic = normalizeSemanticMaintenance(payload.semantic)

    const assets = listMemoryAssetRecords(store, { limit: 10_000 })
    const versionsByAsset = new Map<string, MemoryVersionAgeRow[]>()
    for (const asset of assets) {
      versionsByAsset.set(asset.assetId, listMemoryAssetVersionRecords(store, asset.assetId).map((row) => ({
        version: row.version,
        state: row.state,
        scope: row.scope,
        createdAt: row.createdAt,
        suspectEvidenceRefs: row.suspectEvidenceRefs,
      })))
    }
    const report = buildMemoryMaintenanceReport({
      assets: assets.map((asset) => ({
        ...memoryAssetToApplicable(asset),
        createdAt: asset.createdAt,
        updatedAt: asset.updatedAt,
        approvedAt: asset.approvedAt,
        versions: versionsByAsset.get(asset.assetId) ?? [],
      })),
      now,
      kind,
    })

    const gcActions: Array<Record<string, unknown>> = []
    if (kind === 'MONTHLY') {
      for (const target of report.gcTargets ?? []) {
        const asset = getMemoryAssetRecord(store, target.assetId)
        if (asset === undefined) continue
        const beforeState = readMemoryAssetState(asset.state)
        const beforeVersion = asset.version
        const verdict = memoryGcVerdict(beforeState, target.stateEnteredAt, now)
        if (verdict.action !== 'RETIRE') continue
        const reason = verdict.reason
        const base = {
          assetId: asset.assetId,
          fromState: beforeState,
          fromVersion: beforeVersion,
          toState: 'RETIRED',
          stateEnteredAt: target.stateEnteredAt,
          reason,
        }
        store.db.exec('SAVEPOINT memory_gc_asset')
        try {
          asset.state = 'RETIRED'
          asset.version = beforeVersion + 1
          asset.updatedAt = now
          saveMemoryAssetRecord(store, asset)
          recordMemoryAssetVersion(store, asset, { now, reason: `GC: ${reason}` })
          appendDomainEventRecord(store, {
            taskId: '',
            type: 'memory.asset.state.changed',
            createdAt: now,
            payload: {
              asset_id: asset.assetId,
              asset_kind: asset.assetKind,
              version: asset.version,
              from_state: beforeState,
              to_state: 'RETIRED',
              scope: asset.scope,
              actor: 'SYSTEM',
              reason,
              gc_kind: kind,
            },
          })
          store.db.exec('RELEASE memory_gc_asset')
          gcActions.push({ ...base, toVersion: asset.version, outcome: 'APPLIED' })
        } catch (error) {
          try {
            store.db.exec('ROLLBACK TO memory_gc_asset')
            store.db.exec('RELEASE memory_gc_asset')
          } catch {
            // 回滚点本身失败：交给外层事务整体报错，不继续伪造成功。
            throw error
          }
          gcActions.push({
            ...base,
            toVersion: beforeVersion,
            outcome: 'FAILED',
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }

    const prefix = `maint:${kind}:${scheduledDate}:v`
    const existing = listMemoryMaintenanceRunRecords(store, { kind, limit: 10_000 })
      .filter((run) => run.runId.startsWith(prefix))
    const version = existing.reduce((max, run) => Math.max(max, run.version), 0) + 1
    const runId = memoryMaintenanceRunId(kind, scheduledDate, version)
    const failedActions = gcActions.filter((action) => action.outcome === 'FAILED')
    const semanticIncomplete = semantic !== undefined && semantic.status !== 'COMPLETED'
    const status = failedActions.length > 0 || semanticIncomplete ? 'PARTIAL' : 'COMPLETED'
    const reportWithSemantic: Record<string, unknown> = semantic === undefined
      ? { ...report }
      : { ...report, semantic }
    insertMemoryMaintenanceRunRecord(store, {
      runId,
      kind,
      scheduledFor,
      report: reportWithSemantic,
      gcActions,
      status,
      version,
      triggerId,
      createdAt: now,
    })
    return {
      ok: true,
      result: {
        run: {
          runId,
          kind,
          scheduledFor,
          scheduledDate,
          status,
          version,
          triggerId,
          createdAt: now,
        },
        report: reportWithSemantic,
        gcActions,
      },
      versions: zeroVersions(),
    }
  }

  /** 完成后「固化经验」：拒绝也留痕（append-only 事件），不产资产、不自动激活。 */
  private handleExperienceDecision(store: EngineStore, command: DomainCommand): CommandResult {
    const payload = payloadOf(command)
    const taskId = requiredText(command.task_id, 'task_id')
    const task = getTaskRecord(store, taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
    if (payload.declined !== true && payload.declined !== false) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.declined 必须是布尔值')
    }
    const declined = payload.declined
    if (readTaskStatus(task.status) !== 'COMPLETED') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `「固化经验」只接受已完成任务：${taskId} 当前 ${readTaskStatus(task.status)}`,
      )
    }
    const reason = optionalText(payload.reason, 'payload.reason') ?? (declined ? 'user_declined' : 'user_accepted')
    if (declined) {
      appendDomainEventRecord(store, {
        taskId,
        type: 'memory.experience.declined',
        createdAt: this.now(),
        payload: { task_id: taskId, reason, actor: 'USER' },
      })
    }
    return {
      ok: true,
      result: {
        taskId,
        declined,
        reason,
        draftRequired: !declined,
        message: declined
          ? '已记录拒绝：不生成 DRAFT、不激活、不再次追问'
          : '请通过 memory.propose 生成 DRAFT（仍不激活）',
      },
      versions: zeroVersions(),
    }
  }

  takeApplicableRuleSet(
    taskId: string,
    input: {
      memoryScopeId?: string | null
      workspaceId?: string | null
      taskType?: string | null
      runId?: string | null
      stepId?: string | null
      injectionPoint?: InjectionPoint
    } = {},
  ): ApplicableRuleSnapshot {
    if (this.store.readOnly) throw new Error('只读打开的库不能生成规则快照')
    return this.store.transaction((store) => {
      const task = getTaskRecord(store, taskId)
      if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
      const memoryScopeId = input.memoryScopeId ?? null
      const workspaceId = input.workspaceId ?? null
      const taskType = input.taskType ?? task.taskType ?? 'GENERAL'
      const injectionPoint = input.injectionPoint ?? 'STEP_EXECUTION'
      const selection: ApplicableRuleSelection = buildApplicableRuleSet({
        assets: listMemoryAssetRecords(store, { limit: 10_000 }).map((asset) => memoryAssetToApplicable(asset, store)),
        memoryScopeId,
        workspaceId,
        taskType,
        taskId,
        injectionPoint,
      })
      const preview = buildMemoryRulePreview(selection)
      if (selection.items.length === 0) {
        // 适用集转空（例如唯一规则被 SUSPECT / DISABLE / RETIRE）：指针必须一起清掉，
        // 否则 tasks.rule_snapshot_id 会指向一份已不再生效的旧披露集（审计假象）。
        if (task.ruleSnapshotId !== null) {
          const now = this.now()
          task.ruleSnapshotId = null
          task.updatedAt = now
          saveTaskRecord(store, task)
        }
        return {
          taskId,
          applicableRuleSetId: null,
          ruleSnapshotId: null,
          items: [],
          lines: [],
          caseRefs: [],
          preview,
          created: false,
        }
      }
      const id = `ars_${sha256Hex(
        JSON.stringify({
          taskId,
          memoryScopeId,
          workspaceId,
          taskType,
          runId: input.runId ?? null,
          stepId: input.stepId ?? null,
          injectionPoint,
          items: selection.items.map((item) => ({
            asset_id: item.assetId,
            version: item.version,
            enforcement_ids: item.enforcementIds,
            injection_point: item.injectionPoint,
          })),
        }),
      ).slice(0, 12)}`
      const existing = getApplicableRuleSetRecord(store, id)
      const now = this.now()
      if (existing === undefined) {
        insertApplicableRuleSetRecord(store, {
          applicableRuleSetId: id,
          taskId,
          runId: input.runId ?? null,
          stepId: input.stepId ?? null,
          ruleSnapshotId: id,
          items: selection.items,
          caseRefs: selection.caseRefs.length === 0 ? null : selection.caseRefs,
          createdAt: now,
        })
      }
      if (task.ruleSnapshotId !== id) {
        task.ruleSnapshotId = id
        task.updatedAt = now
        // 不 bump：规则快照不是任务状态迁移（与 policy.take 同一口径）。
        saveTaskRecord(store, task)
      }
      return {
        taskId,
        applicableRuleSetId: id,
        ruleSnapshotId: id,
        items: selection.items,
        lines: selection.lines,
        caseRefs: selection.caseRefs,
        preview,
        created: existing === undefined,
      }
    })
  }

  /** 工作区 → 场景 → 三层解析（`policy.take` 与只读预览共用**同一份实现**）。 */
  private resolveWorkspacePolicyOf(store: EngineStore, workspaceId: string): ResolvedWorkspacePolicy {
    const workspace = getWorkspaceRecord(store, workspaceId)
    if (workspace === undefined) throw new DomainError('EXIT_NOT_FOUND', `工作区不存在：${workspaceId}`)
    const scenario = getScenarioPresetRecord(store, workspace.scenarioId)
    if (scenario === undefined) {
      throw new DomainIntegrityError(
        `工作区 ${workspaceId} 指向的场景不存在：${workspace.scenarioId}（库内引用破损）`,
      )
    }
    // 读边界先校验状态枚举（库被绕过领域层写过时 fail loud，不静默当 ACTIVE）。
    const scenarioState = readScenarioState(scenario.state)
    const workspaceState = readWorkspaceState(workspace.state)
    const config = resolveScenarioConfig({
      builtinDefaults: BUILTIN_SCENARIO_DEFAULTS as ScenarioConfig,
      preset: scenario.config,
      workspace: workspace.overrides,
    })
    return {
      workspaceId: workspace.workspaceId,
      scenarioId: scenario.scenarioId,
      scenarioName: scenario.name,
      scenarioVersion: scenario.version,
      workspaceVersion: workspace.workspaceVersion,
      workspaceState,
      scenarioState,
      builtin: scenario.builtin,
      workdir: workspace.workdir,
      memoryScopeId: workspace.memoryScopeId,
      config,
      configHash: configHashOf(config),
    }
  }

  private applyCircuitBreak(
    store: EngineStore,
    task: TaskRecord,
    options: {
      kind: CircuitEventKind
      runId: string | null
      configVersion: number | null
      evidence: Record<string, unknown>
      note: string
    },
  ): { circuitEventId: number; from: string; to: string } {
    const from = readTaskStatus(task.status)
    if (!canTransition(TASK_TRANSITIONS, from, 'WAITING_HUMAN')) {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `任务 ${task.id} 当前 ${from}，不能因断路转为 WAITING_HUMAN；白名单允许：${formatTargets(
          allowedTargets(TASK_TRANSITIONS, from),
        )}`,
      )
    }
    const now = this.now()
    task.status = 'WAITING_HUMAN'
    if (!isConvergenceCircuitKind(options.kind)) {
      // 离开 SCHEDULED_* 的语义与 task.transition 一致：调度属性随之清掉。
      task.scheduleKind = null
    }
    bumpTask(store, task, now, { recomputeIndex: true })

    const circuitEventId = insertCircuitEventRecord(store, {
      taskId: task.id,
      runId: options.runId,
      kind: options.kind,
      configVersion: options.configVersion,
      evidence: options.evidence,
      createdAt: now,
    })
    appendDomainEventRecord(store, {
      taskId: task.id,
      type: 'circuit.broken',
      createdAt: now,
      payload: {
        circuit_event_id: circuitEventId,
        kind: options.kind,
        run_id: options.runId,
        config_version: options.configVersion,
        from,
        to: 'WAITING_HUMAN',
        note: options.note,
        evidence: options.evidence,
      },
    })
    return { circuitEventId, from, to: 'WAITING_HUMAN' }
  }

  private suspendForGlobalBudget(
    store: EngineStore,
    current: TaskRecord,
    options: {
      runId: string | null
      configVersion: number | null
      strategy: GuardrailConfig['thresholds']['global_suspend_strategy']
      reasons: readonly { code: string; actual: number; limit: number; message: string }[]
      costUsd: number
      costCoverage: string
    },
  ): string[] {
    const evidenceFor = (): Record<string, unknown> => ({
      strategy: options.strategy,
      reasons: options.reasons.map((reason) => ({
        code: reason.code,
        actual: reason.actual,
        limit: reason.limit,
        message: reason.message,
      })),
      estimated_cost_usd: options.costUsd,
      cost_coverage: options.costCoverage,
      source: 'usage.record',
    })

    const targets: TaskRecord[] = []
    if (options.strategy === 'offender') {
      const fresh = getTaskRecord(store, current.id)
      if (fresh !== undefined && readTaskStatus(fresh.status) === 'RUNNING') targets.push(fresh)
    } else if (options.strategy === 'all_active') {
      for (const task of listTaskRecords(store, this.scanLimit)) {
        if (readTaskStatus(task.status) === 'RUNNING') targets.push(task)
      }
    }

    if (targets.length === 0) {
      // none（或 offender 的任务已经不在跑）：只留一条可审计的全局断路记录。
      const now = this.now()
      const circuitEventId = insertCircuitEventRecord(store, {
        taskId: current.id,
        runId: options.runId,
        kind: 'GLOBAL_BUDGET',
        configVersion: options.configVersion,
        evidence: evidenceFor(),
        createdAt: now,
      })
      appendDomainEventRecord(store, {
        taskId: current.id,
        type: 'circuit.broken',
        createdAt: now,
        payload: {
          circuit_event_id: circuitEventId,
          kind: 'GLOBAL_BUDGET',
          strategy: options.strategy,
          suspended: false,
          reasons: options.reasons.map((reason) => reason.message),
          estimated_cost_usd: options.costUsd,
          cost_coverage: options.costCoverage,
        },
      })
      return []
    }

    const suspended: string[] = []
    for (const task of targets) {
      this.applyCircuitBreak(store, task, {
        kind: 'GLOBAL_BUDGET',
        runId: task.id === current.id ? options.runId : null,
        configVersion: options.configVersion,
        evidence: { ...evidenceFor(), task_id: task.id },
        note: `全局预算超线（策略 ${options.strategy}），挂起任务 ${task.id}`,
      })
      suspended.push(task.id)
    }
    return suspended
  }
}

// ───────────────────────── 模块级辅助 ─────────────────────────

function versionsOf(task: TaskRecord): CommandVersions {
  return {
    taskVersion: task.taskVersion,
    planVersion: task.planVersion,
    contractVersion: task.contractVersion,
  }
}

/** 跨任务扫描没有「当前任务」的版本号，返回全零（与无任务 Turn 同口径）。 */
function zeroVersions(): CommandVersions {
  return { taskVersion: 0, planVersion: 0, contractVersion: 0 }
}


/** 资产行的 camelCase 视图（命令结果与 bus 投影共用一份读法）。 */
function memoryAssetView(asset: MemoryAssetRecord): Record<string, unknown> {
  return {
    assetId: asset.assetId,
    assetKind: asset.assetKind,
    version: asset.version,
    state: asset.state,
    scope: asset.scope,
    content: asset.content,
    sourceRefs: asset.sourceRefs,
    supersedes: asset.supersedes,
    memoryScopeId: asset.memoryScopeId,
    enforcementIds: asset.enforcementIds,
    idempotencyKey: asset.idempotencyKey,
    approvedBy: asset.approvedBy,
    approvedAt: asset.approvedAt,
    createdBy: asset.createdBy,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  }
}

/** 任务类型：显式覆盖 > origin workspace 的 scenario_id > GENERAL（旧行 / 未绑定）。 */
function taskTypeFromOrigin(
  store: EngineStore,
  originWorkspace: string | null,
  explicit: string | undefined,
): string {
  if (explicit !== undefined) return explicit
  if (originWorkspace === null) return 'GENERAL'
  const target = resolve(originWorkspace)
  const workspace = listWorkspaceRecords(store).find((candidate) => resolve(candidate.workdir) === target)
  return workspace?.scenarioId ?? 'GENERAL'
}

/** 存储行 → 渐进披露纯函数的输入投影（带 store 时补齐完整 enforcement 与证据 refs）。 */
function memoryAssetToApplicable(asset: MemoryAssetRecord, store?: EngineStore): ApplicableRuleAsset {
  const enforcements = store === undefined
    ? undefined
    : listRuleEnforcementRecords(store, { assetId: asset.assetId }).map((record) => ({
        enforcementId: record.enforcementId,
        version: record.version,
        kind: record.kind,
        validatorRef: record.validatorRef,
        workflowStepId: record.workflowStepId,
        onFailure: record.onFailure,
      }))
  return {
    assetId: asset.assetId,
    assetKind: asset.assetKind,
    version: asset.version,
    state: asset.state,
    scope: asset.scope,
    enforcementIds: asset.enforcementIds,
    content: asset.content,
    supersedes: asset.supersedes,
    ...(enforcements === undefined ? {} : { enforcement: enforcements }),
    evidenceRefs: asset.sourceRefs,
  }
}

/** 版本行里的 enforcement 快照（只取审计必需字段，含每条绑定的生效版本）。 */
function memoryEnforcementSnapshot(store: EngineStore, assetId: string): unknown[] {
  return listRuleEnforcementRecords(store, { assetId }).map((record) => ({
    enforcement_id: record.enforcementId,
    asset_id: record.assetId,
    version: record.version,
    kind: record.kind,
    validator_ref: record.validatorRef,
    workflow_step_id: record.workflowStepId,
    on_failure: record.onFailure,
    created_at: record.createdAt,
  }))
}

/**
 * 追加一条不可变版本行（**调用方必须在同一事务内**：与资产指针更新同生共死）。
 * `version_id` 由 (assetId, version) 确定性派生——重放不会产生同一版本的第二个 id。
 */
function recordMemoryAssetVersion(
  store: EngineStore,
  asset: MemoryAssetRecord,
  options: {
    now: number
    reason: string
    suspectEvidenceRefs?: readonly string[]
    recoveryReviewRefs?: readonly string[]
  },
): void {
  const versionId = `mav_${sha256Hex(`${asset.assetId}\u0000${String(asset.version)}`).slice(0, 24)}`
  const existing = getMemoryAssetVersionRecord(store, asset.assetId, asset.version)
  if (existing !== undefined) return
  insertMemoryAssetVersionRecord(store, {
    versionId,
    assetId: asset.assetId,
    version: asset.version,
    state: asset.state,
    scope: asset.scope,
    content: asset.content,
    sourceRefs: asset.sourceRefs,
    enforcement: memoryEnforcementSnapshot(store, asset.assetId),
    suspectEvidenceRefs: [...(options.suspectEvidenceRefs ?? [])],
    recoveryReviewRefs: [...(options.recoveryReviewRefs ?? [])],
    reason: options.reason,
    approvedBy: asset.approvedBy,
    approvedAt: asset.approvedAt,
    createdAt: options.now,
  })
}

/**
 * scope 存在性 / 可读性校验（冻结契约 §3.2）：不存在就拒绝激活，不生成静默永不生效的规则。
 * `workspace:` 按 memory_scope_id 反查；`project:` 按 workspace_id；`task:` 必须真实存在。
 */
function assertMemoryScopeExists(store: EngineStore, scope: string): void {
  const shape: RuleScopeShape = parseRuleScope(scope)
  if (shape.kind === 'global') return
  if (shape.kind === 'workspace') {
    const workspace = listWorkspaceRecords(store).find(
      (candidate) => candidate.memoryScopeId === shape.memoryScopeId,
    )
    if (workspace === undefined) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `scope ${scope} 指向不存在的记忆作用域：先创建对应工作区，或改用 global / project / task scope`,
      )
    }
    if (readWorkspaceState(workspace.state) !== 'ACTIVE') {
      throw new DomainError('EXIT_INVALID_COMMAND', `scope ${scope} 指向的工作区已归档，不能激活新规则`)
    }
    return
  }
  if (shape.kind === 'project') {
    const workspace = getWorkspaceRecord(store, shape.workspaceId)
    if (workspace === undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `scope ${scope} 指向不存在的工作区：${shape.workspaceId}`)
    }
    if (readWorkspaceState(workspace.state) !== 'ACTIVE') {
      throw new DomainError('EXIT_INVALID_COMMAND', `scope ${scope} 指向的工作区已归档，不能激活新规则`)
    }
    if (shape.taskType !== null && getScenarioPresetRecord(store, shape.taskType) === undefined) {
      throw new DomainError('EXIT_INVALID_COMMAND', `scope ${scope} 的任务类型不存在：${shape.taskType}`)
    }
    return
  }
  if (getTaskRecord(store, shape.taskId) === undefined) {
    throw new DomainError('EXIT_INVALID_COMMAND', `scope ${scope} 指向不存在的任务：${shape.taskId}`)
  }
}

/** SUSPECT 恢复的反例 / 再验证证据校验（不能把反例本身伪装成新验证）。 */
function assertRecoveryReviewRefs(
  store: EngineStore,
  assetId: string,
  recoveryReviewRefs: readonly string[],
): void {
  if (recoveryReviewRefs.length === 0) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `SUSPECT 恢复必须提供 recovery_review_refs（SUSPECT 之后的新验证 / 人工复核证据）：${assetId}`,
    )
  }
  const versions = listMemoryAssetVersionRecords(store, assetId)
  const suspectVersion = [...versions].reverse().find((version) => version.state.toUpperCase() === 'SUSPECT')
  const suspectRefs = new Set(suspectVersion?.suspectEvidenceRefs ?? [])
  const fresh = recoveryReviewRefs.filter((ref) => !suspectRefs.has(ref))
  if (fresh.length === 0) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      'recovery_review_refs 必须包含反例之后的新证据，不能复用 suspect evidence_refs 充当新验证',
    )
  }
}

/** 读资产 + `expected_asset_version` 乐观锁（所有状态迁移命令共用）。 */
function loadMemoryAssetForCommand(store: EngineStore, payload: Record<string, unknown>): MemoryAssetRecord {
  const assetId = requiredText(payload.asset_id, 'payload.asset_id')
  const expected = requiredInteger(payload.expected_asset_version, 'payload.expected_asset_version')
  const asset = getMemoryAssetRecord(store, assetId)
  if (asset === undefined) throw new DomainError('EXIT_NOT_FOUND', `记忆资产不存在：${assetId}`)
  if (asset.version !== expected) {
    throw new DomainError(
      'EXIT_STALE_VERSION',
      `资产版本过期：expected_asset_version=${expected}，库内 version=${asset.version}；请重读后重提`,
    )
  }
  return asset
}

/** 执行绑定的入参归一（形状错在事务内拒绝，事件里留 command.rejected）。 */
function normalizeEnforcements(value: unknown): MemoryEnforcementInput[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new DomainError('EXIT_INVALID_COMMAND', 'payload.enforcements 必须是数组（可省略）')
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `payload.enforcements[${index}] 必须是对象`)
    }
    const record = item as Record<string, unknown>
    const validatorRef = record.validator_ref ?? record.validatorRef
    const workflowStepId = record.workflow_step_id ?? record.workflowStepId
    return {
      kind: readEnforcementKind(record.kind),
      onFailure: readEnforcementOnFailure(record.on_failure ?? record.onFailure),
      ...(validatorRef === undefined || validatorRef === null
        ? {}
        : { validatorRef: requiredText(validatorRef, `payload.enforcements[${index}].validator_ref`) }),
      ...(workflowStepId === undefined || workflowStepId === null
        ? {}
        : { workflowStepId: requiredText(workflowStepId, `payload.enforcements[${index}].workflow_step_id`) }),
    }
  })
}

function readMemoryActor(value: unknown, fallback: 'USER' | 'SYSTEM'): 'USER' | 'SYSTEM' {
  if (value === undefined || value === null) return fallback
  const upper = typeof value === 'string' ? value.toUpperCase() : ''
  if (upper !== 'USER' && upper !== 'SYSTEM') {
    throw new DomainError('EXIT_INVALID_COMMAND', `actor 必须是 USER 或 SYSTEM，收到 ${JSON.stringify(value)}`)
  }
  return upper
}

function isPlainRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 显式语义整理结果（只有调用方已经完成预算 / 脱敏门后才会传入）。 */
function normalizeSemanticMaintenance(value: unknown): {
  status: 'COMPLETED' | 'NOT_RUN' | 'BLOCKED'
  summary?: string
  model?: string
  usageId?: string
  memoryCheckId?: string
  reason?: string
} | undefined {
  if (value === undefined || value === null) return undefined
  if (!isPlainRecordValue(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'payload.semantic 必须是对象（可省略）')
  }
  const status = typeof value.status === 'string' ? value.status.toUpperCase() : ''
  if (status !== 'COMPLETED' && status !== 'NOT_RUN' && status !== 'BLOCKED') {
    throw new DomainError('EXIT_INVALID_COMMAND', 'payload.semantic.status 必须是 COMPLETED / NOT_RUN / BLOCKED')
  }
  const optional = (key: string): string | undefined => {
    const raw = value[key]
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'string') {
      throw new DomainError('EXIT_INVALID_COMMAND', `payload.semantic.${key} 必须是字符串（可省略）`)
    }
    return raw
  }
  return {
    status,
    ...(optional('summary') === undefined ? {} : { summary: optional('summary') }),
    ...(optional('model') === undefined ? {} : { model: optional('model') }),
    ...(optional('usage_id') === undefined ? {} : { usageId: optional('usage_id') }),
    ...(optional('memory_check_id') === undefined ? {} : { memoryCheckId: optional('memory_check_id') }),
    ...(optional('reason') === undefined ? {} : { reason: optional('reason') }),
  }
}


interface ResolvedGuardrailConfig {
  config: GuardrailConfig
  version: number
  record: GuardrailConfigRecord
}

/**
 * 护栏配置版本解析（D2 三段链）：`explicitVersion ?? Run 快照 ?? 任务指针 ?? latest`。
 *
 * 为什么「Run 快照」优先于「任务指针」：活跃 Run 用的是启动时固化的版本（§7.5），
 * 任务指针后来被 APPLY 移动也不能改写它的评估口径。
 *
 * fail loud 的三种情况分开：
 * - 显式钉的版本不存在 → `EXIT_NOT_FOUND`（调用方给错了）；
 * - 库内指针指向不存在的版本 / 配置表为空 → `DomainIntegrityError`（库破损，不是命令错）；
 * - 库内配置内容不合法 → `DomainIntegrityError`（绕过 revise 手改过库）。
 */
function resolveGuardrailConfig(
  store: EngineStore,
  options: { taskId?: string; runId?: string; explicitVersion?: number },
): ResolvedGuardrailConfig {
  const runVersion =
    options.runId === undefined ? undefined : getRunRecord(store, options.runId)?.guardrailConfigVersion ?? undefined
  const taskVersion =
    options.taskId === undefined ? undefined : getTaskRecord(store, options.taskId)?.guardrailConfigVersion ?? undefined
  const latest = latestGuardrailConfigRecord(store)
  const version = options.explicitVersion ?? runVersion ?? taskVersion ?? latest?.version

  if (version === undefined) {
    throw new DomainIntegrityError(
      '护栏配置表为空：schema v5 的默认配置种子（version=1）缺失，库可能被绕过迁移写过',
    )
  }
  const record = getGuardrailConfigRecord(store, version)
  if (record === undefined) {
    if (options.explicitVersion !== undefined) {
      throw new DomainError('EXIT_NOT_FOUND', `护栏配置版本不存在：v${version}`)
    }
    throw new DomainIntegrityError(
      `任务 / Run 的 guardrail_config_version 指向不存在的版本 v${version}（库内引用破损）`,
    )
  }
  return { config: checkedConfig(version, record), version, record }
}

function resolveLatestGuardrailConfig(store: EngineStore): ResolvedGuardrailConfig {
  const latest = latestGuardrailConfigRecord(store)
  if (latest === undefined) {
    throw new DomainIntegrityError(
      '护栏配置表为空：schema v5 的默认配置种子（version=1）缺失，库可能被绕过迁移写过',
    )
  }
  return { config: checkedConfig(latest.version, latest), version: latest.version, record: latest }
}

/** 库内配置内容不合法 → DomainIntegrityError（绕过 revise 手改过库）。 */
function checkedConfig(version: number, record: GuardrailConfigRecord): GuardrailConfig {
  const errors = validateGuardrailConfig(record.content)
  if (errors.length > 0) {
    throw new DomainIntegrityError(`库内护栏配置 v${version} 不合法（${errors.length} 处）：${errors.join('；')}`)
  }
  return asGuardrailConfig(record.content)
}

/** 持久化汇总行 → guardrails 的输入形状（两边的字段名各自对内，映射只此一处）。 */
function toUsageSumByModel(totals: UsageModelTotalsRecord): UsageSumByModel {
  const classified = totals.estimatedEntries + totals.unavailableEntries
  return {
    provider_id: totals.providerId,
    model_id: totals.modelId,
    input_tokens: totals.inputTokens,
    output_tokens: totals.outputTokens,
    cached_tokens: totals.cachedTokens,
    reasoning_tokens: totals.reasoningTokens,
    entry_count: totals.entryCount,
    exact_entries: Math.max(0, totals.entryCount - classified),
    estimated_entries: totals.estimatedEntries,
    unavailable_entries: totals.unavailableEntries,
  }
}

/** 已知的用量数字键（核心 + 附属桶；嵌套 details 里的同名字段单独检查）。 */
const USAGE_NUMERIC_KEYS = [
  'prompt_tokens',
  'completion_tokens',
  'input_tokens',
  'output_tokens',
  'cached_tokens',
  'reasoning_tokens',
  'cache_read_input_tokens',
  'cache_creation_input_tokens',
] as const

const USAGE_DETAIL_KEYS = [
  'prompt_tokens_details',
  'completion_tokens_details',
  'input_tokens_details',
  'output_tokens_details',
] as const

/**
 * 用量形状预检：**负数 / 小数 / 非数字**一律拒绝（不落半截账）。
 *
 * 为什么不在 normalizeUsage 里默认吞掉：归一化会把不可辨认值当缺失（那是「标记降级」的
 * 语义），但「Provider 回了 -1 token」是**畸形输入**，不是「拿不到」——两者不能混为一谈。
 * 未知字段（供应商扩展）不检查，原样进 provider_extras。
 */
function assertRawUsageSane(raw: unknown): void {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'payload.usage 必须是对象（Provider 原始 usage 形状）')
  }
  const record = raw as Record<string, unknown>
  checkUsageNumbers(record, USAGE_NUMERIC_KEYS, 'payload.usage.')
  for (const detail of USAGE_DETAIL_KEYS) {
    const nested = record[detail]
    if (nested === undefined || nested === null) continue
    if (typeof nested !== 'object' || Array.isArray(nested)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `payload.usage.${detail} 必须是对象`)
    }
    checkUsageNumbers(nested as Record<string, unknown>, ['cached_tokens', 'reasoning_tokens'], `payload.usage.${detail}.`)
  }
}

function checkUsageNumbers(
  container: Record<string, unknown>,
  keys: readonly string[],
  prefix: string,
): void {
  for (const key of keys) {
    const value = container[key]
    if (value === undefined || value === null) continue
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `${prefix}${key} 必须是非负整数，收到 ${JSON.stringify(value)}（畸形用量不落账）`,
      )
    }
  }
}

/** 正整数（ttl / 轮询周期）：0 会让租约立刻失效、让调度原地打转，一律拒。 */
function positiveInteger(value: unknown, what: string): number {
  const parsed = requiredInteger(value, what)
  if (parsed <= 0) throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是正整数，收到 ${parsed}`)
  return parsed
}

function optionalPositiveInteger(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined
  return positiveInteger(value, what)
}

/** 非负整数（宽限期 / 时间戳）：0 有明确语义（严格过期即超期）。 */
function optionalNonNegativeInteger(value: unknown, what: string): number | undefined {
  const parsed = optionalInteger(value, what)
  if (parsed === undefined) return undefined
  if (parsed < 0) throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是非负整数，收到 ${parsed}`)
  return parsed
}

/**
 * 非空绝对路径（修单 G2）：目录参数只接受绝对路径，空串 / 相对路径当场拒绝。
 *
 * 为什么不在运行时兜底：存进库的畸形 workdir 会让后续每次执行都失败（或在沙箱层
 * 变成一个难解释的越界），写入时 fail loud 才是正确的失败点。
 */
function requireAbsolutePath(value: unknown, what: string): string {
  const text = requiredText(value, what)
  if (!isAbsolute(text)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是绝对路径，收到 ${JSON.stringify(text)}`)
  }
  return text
}

/**
 * 工作区目录唯一性（修单 G2）：同一目录挂两个工作区 = 产物与记忆目录混在一起，
 * 「独立工作区」的隔离承诺被静默破坏。比较用 `resolve()` 归一（`a/../b` 与 `b` 视为同一目录）。
 */
function workdirOwner(store: EngineStore, workdir: string, selfWorkspaceId: string): string | undefined {
  const target = resolve(workdir)
  for (const existing of listWorkspaceRecords(store)) {
    if (existing.workspaceId === selfWorkspaceId) continue
    if (resolve(existing.workdir) === target) return existing.workspaceId
  }
  return undefined
}

function assertWorkdirAvailable(store: EngineStore, workdir: string, selfWorkspaceId: string): void {
  const owner = workdirOwner(store, workdir, selfWorkspaceId)
  if (owner !== undefined) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `工作区目录已被 ${owner} 占用：${workdir}（同一目录不能挂两个工作区）`,
    )
  }
}

/** 场景状态（参数侧）：大小写不敏感归一，枚举外 → EXIT_INVALID_COMMAND。 */
function parseScenarioState(raw: unknown): ScenarioState {
  const upper = typeof raw === 'string' ? raw.toUpperCase() : ''
  if (!(SCENARIO_STATES as readonly string[]).includes(upper)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `payload.state 必须是 ${SCENARIO_STATES.join(' / ')} 之一，收到 ${JSON.stringify(raw)}`,
    )
  }
  return upper as ScenarioState
}

function optionalBoolean(value: unknown, what: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是布尔值`)
  return value
}

function requireReconciledReason(payload: Record<string, unknown>): string {
  const raw = payload.reconciled_reason
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      '对账收口必须带非空的 reconciled_reason（说明凭什么把 UNKNOWN 判成 SUCCEEDED / FAILED）',
    )
  }
  const by = payload.reconciled_by
  if (by !== undefined && (typeof by !== 'string' || by.trim().length === 0)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'reconciled_by 必须是非空字符串（可省略，缺省 runtime）')
  }
  return raw.trim().slice(0, 500)
}

function reconciledBy(payload: Record<string, unknown>): string {
  const by = payload.reconciled_by
  return typeof by === 'string' && by.trim().length > 0 ? by.trim().slice(0, 100) : 'runtime'
}

/**
 * 定位副作用意图：`intent_id` 优先，其次 `idempotency_key`（对账回填常常只有键，没有 id）。
 * 两种都要求属于当前任务——否则一条命令能改到别的任务的记录。
 */
function loadSideEffectIntentForCommand(
  store: EngineStore,
  task: TaskRecord,
  payload: Record<string, unknown>,
): SideEffectIntentRecord {
  const intentId = optionalText(payload.intent_id, 'payload.intent_id')
  const idempotencyKey = optionalText(payload.idempotency_key, 'payload.idempotency_key')
  if (intentId === undefined && idempotencyKey === undefined) {
    throw new DomainError('EXIT_INVALID_COMMAND', '需要一个 intent_id 或 idempotency_key 来定位副作用意图')
  }
  const intent = intentId === undefined
    ? findSideEffectIntentByIdempotencyKey(store, idempotencyKey as string)
    : getSideEffectIntentRecord(store, intentId)
  if (intent === undefined) {
    const label = intentId === undefined ? `idempotency_key=${String(idempotencyKey)}` : intentId
    throw new DomainError('EXIT_NOT_FOUND', `副作用意图不存在：${label}`)
  }
  if (intent.taskId !== task.id) {
    throw new DomainError('EXIT_NOT_FOUND', `副作用意图 ${intent.id} 不属于任务 ${task.id}`)
  }
  return intent
}

/**
 * 命令信封形状校验（fail-closed 的第一道门）。
 *
 * 为什么必须在这里：`execute()` 的调用方将来是 AgentLoop——信封来自**模型提议**，
 * 属于不可信输入。形状非法是「可判定的拒绝」，必须转成 `DomainError` 走拒绝路径，
 * 而不是让 `command.task_id.length` 这种取值在深处抛 TypeError 把进程带走。
 *
 * 只校验**形状**（类型 / 枚举 / 必填），业务校验（存在性 / 版本 / 白名单）仍在事务里。
 * `turn.create` / `turn.finish` 允许 `task_id: null`（闲聊轮次）；
 * `schedule.scan` / `recovery.scan` 是**跨任务扫描**，要求 `task_id: null` + 版本 0。
 */
function validateCommandEnvelope(command: unknown): asserts command is DomainCommand {
  if (typeof command !== 'object' || command === null || Array.isArray(command)) {
    throw new DomainError('EXIT_INVALID_COMMAND', '命令必须是对象（{type, task_id, expected_task_version, payload?}）')
  }
  const record = command as Record<string, unknown>

  const type = record.type
  if (typeof type !== 'string' || !(COMMAND_TYPES as readonly string[]).includes(type)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `未知命令类型 ${JSON.stringify(type)}（可用：${COMMAND_TYPES.join(' / ')}）`,
    )
  }

  const crossTask = (CROSS_TASK_COMMANDS as readonly string[]).includes(type)
  const taskOptional = NULL_TASK_COMMANDS.includes(type)
  const taskId = record.task_id
  if (taskId === null) {
    if (!taskOptional) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 必须携带 task_id（非空字符串）`)
    }
  } else if (typeof taskId !== 'string' || taskId.length === 0) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `命令 ${type} 的 task_id 必须是${taskOptional ? '非空字符串或 null（无任务 Turn / 跨任务扫描）' : '非空字符串'}，收到 ${JSON.stringify(taskId)}`,
    )
  }

  const expectedVersion = record.expected_task_version
  if (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'expected_task_version 必须是整数')
  }
  if (crossTask) {
    if (taskId !== null) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `命令 ${type} 是跨任务扫描，task_id 必须是 null（它不属于任何单个任务，不参与单任务乐观并发）`,
      )
    }
    if (expectedVersion !== 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 是跨任务扫描，expected_task_version 必须是 0`)
    }
  }

  const basePlanVersion = record.base_plan_version
  if (basePlanVersion !== undefined && (typeof basePlanVersion !== 'number' || !Number.isInteger(basePlanVersion))) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'base_plan_version 必须是整数（可省略）')
  }

  const payload = record.payload
  if (payload !== undefined && (typeof payload !== 'object' || payload === null || Array.isArray(payload))) {
    throw new DomainError('EXIT_INVALID_COMMAND', '命令 payload 必须是对象（可省略）')
  }

  const idempotencyKey = record.idempotency_key
  if (idempotencyKey !== undefined && (typeof idempotencyKey !== 'string' || idempotencyKey.trim().length === 0)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'idempotency_key 必须是非空字符串（可省略）')
  }

  validateCommandPayloadShape(type, (payload ?? {}) as Record<string, unknown>)
}

function validateCommandPayloadShape(type: string, payload: Record<string, unknown>): void {
  const requireText = (key: string): void => {
    if (typeof payload[key] !== 'string' || (payload[key] as string).trim().length === 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是非空字符串`)
    }
  }
  const optionalText = (key: string): void => {
    const value = payload[key]
    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是字符串（可省略）`)
    }
  }
  const optionalBoolean = (key: string): void => {
    const value = payload[key]
    if (value !== undefined && typeof value !== 'boolean') {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是布尔值（可省略）`)
    }
  }
  const positiveInt = (key: string): void => {
    const value = payload[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是正整数`)
    }
  }
  const optionalPositiveInt = (key: string): void => {
    if (payload[key] === undefined) return
    positiveInt(key)
  }
  const optionalNonNegativeInt = (key: string): void => {
    const value = payload[key]
    if (value === undefined) return
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是非负整数（可省略）`)
    }
  }
  const requireNonNegativeInt = (key: string): void => {
    const value = payload[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是非负整数`)
    }
  }
  const requireObject = (key: string): void => {
    const value = payload[key]
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是对象`)
    }
  }
  const requireArray = (key: string): void => {
    if (!Array.isArray(payload[key])) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是数组`)
    }
  }
  const optionalStringList = (key: string): void => {
    const value = payload[key]
    if (value === undefined || value === null) return
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是字符串数组（可省略）`)
    }
  }
  const optionalObject = (key: string): void => {
    const value = payload[key]
    if (value === undefined || value === null) return
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.${key} 必须是对象（可省略）`)
    }
  }
  const requireIntentRef = (): void => {
    const intentId = payload.intent_id
    const key = payload.idempotency_key
    if (typeof intentId === 'string' && intentId.trim().length > 0) return
    if (typeof key === 'string' && key.trim().length > 0) return
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `命令 ${type} 需要 intent_id 或 idempotency_key 之一（至少给一个才能定位意图）`,
    )
  }

  switch (type) {
    case 'step.compensation':
      requireText('step_id')
      requireObject('compensating_action')
      optionalText('note')
      return
    case 'lease.claim':
      requireText('run_id')
      requireText('owner')
      positiveInt('ttl_ms')
      return
    case 'lease.renew':
      requireText('run_id')
      requireText('owner')
      optionalPositiveInt('ttl_ms')
      return
    case 'lease.release':
      requireText('run_id')
      requireText('owner')
      return
    case 'run.force_terminate':
      requireText('run_id')
      optionalText('note')
      return
    case 'checkpoint.write':
      requireText('run_id')
      requireObject('cursor')
      requireObject('artifact_manifest')
      optionalObject('verifier_evidence')
      optionalText('lease_owner')
      optionalText('step_id')
      optionalText('note')
      return
    case 'side_effect.intent':
      requireText('step_id')
      requireText('operation')
      requireText('args_digest')
      optionalText('run_id')
      optionalText('lease_owner')
      optionalText('idempotency_key')
      optionalObject('evidence')
      return
    case 'side_effect.sent':
      requireIntentRef()
      optionalText('external_request_id')
      optionalText('lease_owner')
      return
    case 'side_effect.result':
      requireIntentRef()
      requireText('status')
      optionalText('external_result_ref')
      optionalObject('evidence')
      return
    case 'task.schedule': {
      const kind = payload.schedule_kind
      if (kind !== null && kind !== undefined) {
        const upper = String(kind).toUpperCase()
        if (!(SCHEDULE_KINDS as readonly string[]).includes(upper)) {
          throw new DomainError(
            'EXIT_INVALID_COMMAND',
            `命令 ${type} 的 payload.schedule_kind 必须是 null / ${SCHEDULE_KINDS.join(' / ')}，收到 ${JSON.stringify(kind)}`,
          )
        }
      }
      optionalNonNegativeInt('scheduled_at')
      optionalPositiveInt('poll_interval_ms')
      optionalText('cron_expression')
      optionalText('schedule_time_zone')
      optionalText('schedule_session_id')
      optionalBoolean('schedule_enabled')
      const policy = payload.missed_schedule_policy
      if (policy !== undefined && policy !== null) {
        const upper = String(policy).toUpperCase()
        if (!(MISSED_SCHEDULE_POLICIES as readonly string[]).includes(upper)) {
          throw new DomainError(
            'EXIT_INVALID_COMMAND',
            `命令 ${type} 的 payload.missed_schedule_policy 必须是 ${MISSED_SCHEDULE_POLICIES.join(' / ')}，收到 ${JSON.stringify(policy)}`,
          )
        }
      }
      return
    }
    case 'schedule.create':
      requireText('title')
      requireObject('contract')
      optionalText('objective')
      optionalText('origin_workspace')
      optionalText('rule_snapshot_id')
      optionalText('composition_snapshot_id')
      optionalText('policy_snapshot_id')
      optionalText('interaction_mode')
      optionalText('created_session_id')
      optionalText('schedule_session_id')
      requireText('schedule_kind')
      optionalNonNegativeInt('scheduled_at')
      optionalPositiveInt('poll_interval_ms')
      optionalText('cron_expression')
      optionalText('schedule_time_zone')
      optionalBoolean('schedule_enabled')
      if (payload.missed_schedule_policy !== undefined && payload.missed_schedule_policy !== null) {
        const upper = String(payload.missed_schedule_policy).toUpperCase()
        if (!(MISSED_SCHEDULE_POLICIES as readonly string[]).includes(upper)) {
          throw new DomainError(
            'EXIT_INVALID_COMMAND',
            `命令 ${type} 的 payload.missed_schedule_policy 必须是 ${MISSED_SCHEDULE_POLICIES.join(' / ')}，收到 ${JSON.stringify(payload.missed_schedule_policy)}`,
          )
        }
      }
      return
    case 'schedule.rearm':
      optionalText('to')
      optionalText('schedule_kind')
      optionalNonNegativeInt('scheduled_at')
      optionalPositiveInt('poll_interval_ms')
      optionalText('cron_expression')
      optionalText('schedule_time_zone')
      optionalText('schedule_session_id')
      optionalBoolean('schedule_enabled')
      optionalText('note')
      if (payload.missed_schedule_policy !== undefined && payload.missed_schedule_policy !== null) {
        const upper = String(payload.missed_schedule_policy).toUpperCase()
        if (!(MISSED_SCHEDULE_POLICIES as readonly string[]).includes(upper)) {
          throw new DomainError(
            'EXIT_INVALID_COMMAND',
            `命令 ${type} 的 payload.missed_schedule_policy 必须是 ${MISSED_SCHEDULE_POLICIES.join(' / ')}，收到 ${JSON.stringify(payload.missed_schedule_policy)}`,
          )
        }
      }
      return
    case 'schedule.scan':
      optionalNonNegativeInt('grace_ms')
      optionalBoolean('dry_run')
      return
    case 'schedule.wake':
      requireText('idempotency_key')
      requireText('kind')
      optionalNonNegativeInt('scheduled_at')
      requireText('action')
      if (payload.scheduled_at === undefined) {
        throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 缺少 payload.scheduled_at`)
      }
      return
    case 'recovery.scan':
      optionalNonNegativeInt('cancellation_grace_ms')
      optionalBoolean('dry_run')
      return
    case 'run.start':
      optionalObject('retry_basis')
      optionalNonNegativeInt('guardrail_config_version')
      optionalNonNegativeInt('in_flight_estimate_tokens')
      optionalText('tools_snapshot_id')
      optionalText('composition_snapshot_id')
      return
    case 'verifier.result':
      requireText('step_id')
      requireText('verifier_type')
      requireText('verifier_version')
      requireText('input_hash')
      requireText('status')
      requireObject('evidence')
      optionalText('run_id')
      optionalText('lease_owner')
      return
    case 'verifier.human_resolve':
      requireText('result_id')
      requireText('decision')
      optionalText('user')
      optionalText('note')
      return
    case 'completion.propose':
      requireArray('items')
      optionalStringList('residual_risks')
      optionalText('note')
      return
    case 'failure.record':
      requireText('category')
      requireText('change_note')
      optionalText('step_id')
      optionalText('run_id')
      optionalNonNegativeInt('attempt')
      optionalText('expected_new_info')
      optionalText('note')
      return
    case 'usage.record': {
      requireText('provider_id')
      requireText('model_id')
      requireText('cost_reporting')
      requireObject('usage')
      optionalText('turn_id')
      optionalText('tool_call_id')
      optionalText('run_id')
      optionalText('lease_owner')
      optionalText('session_id')
      // task_id = null 时必须给 session_id：由事务内 handler 校验（校验层拿不到命令信封的 task_id）。
      const hasTurn = typeof payload.turn_id === 'string' && payload.turn_id.trim().length > 0
      const hasToolCall = typeof payload.tool_call_id === 'string' && payload.tool_call_id.trim().length > 0
      if (!hasTurn && !hasToolCall) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 需要 turn_id 或 tool_call_id 至少一个（账必须能关联到「谁花的」）`,
        )
      }
      const costReporting = String(payload.cost_reporting).toLowerCase()
      if (!['exact', 'estimated', 'unavailable'].includes(costReporting)) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 的 payload.cost_reporting 必须是 exact / estimated / unavailable，收到 ${JSON.stringify(payload.cost_reporting)}`,
        )
      }
      return
    }
    case 'circuit.break': {
      requireText('kind')
      requireObject('evidence')
      optionalNonNegativeInt('config_version')
      optionalText('run_id')
      optionalText('note')
      const kind = String(payload.kind).toUpperCase()
      if (!(RUNTIME_CIRCUIT_KINDS as readonly string[]).includes(kind)) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 的 payload.kind 必须是 ${RUNTIME_CIRCUIT_KINDS.join(' / ')}，收到 ${JSON.stringify(payload.kind)}`,
        )
      }
      return
    }
    case 'guardrail.config.revise':
      requireObject('config')
      optionalText('note')
      return
    case 'guardrail.config.apply':
      optionalPositiveInt('version')
      return
    case 'model.degrade': {
      requireText('from_provider')
      requireText('from_model')
      requireText('to_provider')
      requireText('to_model')
      requireText('reason_code')
      optionalText('run_id')
      optionalText('note')
      const reason = String(payload.reason_code).toUpperCase()
      if (!(DEGRADATION_REASONS as readonly string[]).includes(reason)) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 的 payload.reason_code 必须是 ${DEGRADATION_REASONS.join(' / ')}，收到 ${JSON.stringify(payload.reason_code)}`,
        )
      }
      return
    }
    case 'provider.capability.declare':
      requireText('provider_id')
      requireObject('capability')
      return
    case 'authorization.grant': {
      const requireAuthzText = (key: string): void => {
        if (typeof payload[key] !== 'string' || (payload[key] as string).trim().length === 0) {
          throw new DomainError('EXIT_AUTHORIZATION_INVALID', `命令 ${type} 的 payload.${key} 必须是非空字符串`)
        }
      }
      requireAuthzText('tool')
      requireAuthzText('resource')
      requireAuthzText('param_digest')
      const action = payload.action
      if (!isActionKind(action)) {
        throw new DomainError(
          'EXIT_AUTHORIZATION_INVALID',
          `命令 ${type} 的 payload.action 必须是 ${ACTION_KINDS.join(' / ')} 之一，收到 ${JSON.stringify(action)}`,
        )
      }
      const scope = payload.scope
      if (scope !== undefined && scope !== null && !isAuthorizationScope(scope)) {
        throw new DomainError(
          'EXIT_AUTHORIZATION_INVALID',
          `命令 ${type} 的 payload.scope 必须是 ${AUTHORIZATION_SCOPES.join(' / ')} 之一，收到 ${JSON.stringify(scope)}`,
        )
      }
      const ttl = payload.ttl_ms
      if (ttl !== undefined && (typeof ttl !== 'number' || !Number.isInteger(ttl) || ttl <= 0)) {
        throw new DomainError('EXIT_AUTHORIZATION_INVALID', `命令 ${type} 的 payload.ttl_ms 必须是正整数`)
      }
      for (const key of ['run_id', 'note'] as const) {
        const value = payload[key]
        if (value !== undefined && value !== null && typeof value !== 'string') {
          throw new DomainError('EXIT_AUTHORIZATION_INVALID', `命令 ${type} 的 payload.${key} 必须是字符串（可省略）`)
        }
      }
      return
    }
    case 'authorization.revoke': {
      const value = payload.authorization_id
      if (typeof value !== 'string' || value.trim().length === 0) {
        throw new DomainError('EXIT_AUTHORIZATION_INVALID', `命令 ${type} 的 payload.authorization_id 必须是非空字符串`)
      }
      return
    }
    case 'plan.approve':
      optionalText('approved_by')
      return
    case 'mode.change': {
      const mode = payload.mode
      if (!isInteractionMode(mode)) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 的 payload.mode 必须是 ${INTERACTION_MODES.join(' / ')} 之一，收到 ${JSON.stringify(mode)}`,
        )
      }
      optionalText('note')
      return
    }
    // 枚举、选项集、推荐子集、到期时间这些**语义**留在事务内 handler，
    // 用 EXIT_QUESTION_INVALID 拒绝并留 command.rejected 痕迹。
    case 'question.ask':
      requireText('question_id')
      requireText('prompt')
      requireText('why_now')
      requireText('decision_impact')
      optionalText('context')
      optionalText('run_id')
      optionalText('recommendation_reason')
      optionalText('fallback_if_unanswered')
      optionalText('risk')
      requireArray('options')
      optionalStringList('recommended_option_ids')
      optionalStringList('verification_attempted')
      return
    case 'question.answer': {
      requireText('question_id')
      const expected = payload.expected_task_version
      if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 的 payload.expected_task_version 必须是非负整数（渲染卡片时读到的任务版本）`,
        )
      }
      optionalStringList('option_ids')
      optionalText('custom_answer')
      optionalText('answered_by')
      return
    }
    case 'question.cancel':
      requireText('question_id')
      optionalText('cancelled_by')
      return
    case 'question.resolve_expired':
      requireText('question_id')
      return
    case 'scenario.seed':
      requireText('workspace_root')
      return
    case 'scenario.create':
      requireText('scenario_id')
      requireText('name')
      requireText('workspace_root')
      optionalObject('config')
      return
    case 'scenario.update':
      requireText('scenario_id')
      requireNonNegativeInt('expected_scenario_version')
      optionalText('name')
      optionalText('state')
      optionalObject('config')
      return
    case 'workspace.create':
      requireText('workspace_id')
      requireText('scenario_id')
      optionalObject('overrides')
      optionalText('workdir')
      optionalText('workspace_root')
      return
    case 'workspace.update_config':
      requireText('workspace_id')
      requireNonNegativeInt('expected_workspace_version')
      requireObject('overrides')
      return
    case 'policy.take':
      requireText('workspace_id')
      return
    case 'memory.propose':
      requireText('asset_kind')
      requireObject('content')
      requireText('idempotency_key')
      optionalStringList('source_refs')
      optionalText('memory_scope_id')
      optionalText('supersedes')
      optionalText('created_by')
      optionalText('asset_id')
      if (payload.enforcements !== undefined && payload.enforcements !== null && !Array.isArray(payload.enforcements)) {
        throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${type} 的 payload.enforcements 必须是数组（可省略）`)
      }
      return
    case 'memory.approve':
      requireText('asset_id')
      requireNonNegativeInt('expected_asset_version')
      requireText('approved_scope')
      optionalText('approved_by')
      optionalStringList('recovery_review_refs')
      return
    case 'memory.reject':
    case 'memory.disable':
    case 'memory.retire':
      requireText('asset_id')
      requireNonNegativeInt('expected_asset_version')
      optionalText('reason')
      return
    case 'memory.suspect':
      requireText('asset_id')
      requireNonNegativeInt('expected_asset_version')
      requireText('reason')
      optionalStringList('evidence_refs')
      return
    case 'memory.rollback':
      requireText('asset_id')
      optionalNonNegativeInt('version')
      optionalText('new_asset_id')
      optionalText('scope')
      optionalText('idempotency_key')
      optionalText('created_by')
      return
    case 'correction.record':
      requireText('user_instruction_ref')
      optionalText('correction_id')
      optionalText('task_id')
      optionalText('run_id')
      optionalText('step_id')
      optionalText('turn_id')
      optionalStringList('tool_call_ids')
      optionalObject('context')
      optionalText('before_ref')
      optionalText('after_ref')
      optionalText('diff_ref')
      optionalStringList('verification_refs')
      return
    case 'memory.maintenance':
      return
    case 'evidence.conflict.create':
      requireText('claim')
      requireText('decision_impact')
      requireArray('source_refs')
      requireArray('differences')
      optionalStringList('source_refs')
      optionalStringList('differences')
      optionalStringList('verification_attempted')
      optionalText('recommended_action')
      optionalText('run_id')
      optionalText('conflict_id')
      optionalBoolean('reuse_open')
      return
    case 'evidence.conflict.resolve':
      requireText('conflict_id')
      optionalText('resolution_ref')
      requireText('resolution_status')
      return
    // 计算留给事务内 handler（要读库 / 磁盘）。
    case 'artifact.version.record': {
      requireText('path')
      const kind = payload.kind
      if (!isArtifactVersionKind(kind)) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `命令 ${type} 的 payload.kind 必须是 source / preview / export，收到 ${JSON.stringify(kind)}`,
        )
      }
      optionalText('run_id')
      optionalText('renderer_version')
      optionalText('supersedes')
      optionalText('sha256')
      optionalNonNegativeInt('bytes')
      return
    }
    default:
      return
  }
}

/** 拒绝事件归属的 task_id：畸形信封没有可用 id 时退化成空串（事件表 NOT NULL）。 */
function commandTaskIdOrEmpty(command: unknown): string {
  if (typeof command !== 'object' || command === null) return ''
  const taskId = (command as Record<string, unknown>).task_id
  return typeof taskId === 'string' ? taskId : ''
}

/**
 * 拒绝事件里的命令快照：**防御性构造**（畸形信封也要留痕）。
 * 可序列化就原样存（审计能直读）；不可序列化（循环引用 / BigInt）退化为类型摘要，
 * 不让「留痕」本身因为坏输入而失败。
 */
function commandSnapshot(command: unknown): unknown {
  if (command === undefined) return null
  try {
    return JSON.parse(JSON.stringify(command)) as unknown
  } catch {
    return {
      unserializable: true,
      kind: typeof command,
      ...(typeof command === 'object' && command !== null && 'type' in command
        ? { type: String((command as Record<string, unknown>).type) }
        : {}),
    }
  }
}

function requireCommandTaskId(command: DomainCommand): string {
  // 信封校验后不该再被触发；这里是 belt and braces（类型系统之外还要挡住运行时脏值）。
  if (typeof command.task_id !== 'string' || command.task_id.length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', `命令 ${String(command.type)} 必须携带 task_id`)
  }
  return command.task_id
}

/** 读任务 + 乐观并发校验（所有改任务记录的命令都先过这一关）。 */
function loadTaskForCommand(store: EngineStore, command: DomainCommand): TaskRecord {
  if (typeof command.expected_task_version !== 'number' || !Number.isInteger(command.expected_task_version)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'expected_task_version 必须是整数')
  }
  const taskId = requireCommandTaskId(command)
  const task = getTaskRecord(store, taskId)
  if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${taskId}`)
  if (task.taskVersion !== command.expected_task_version) {
    throw new DomainError(
      'EXIT_STALE_VERSION',
      `任务版本过期：expected_task_version=${command.expected_task_version}，库内 task_version=${task.taskVersion}；请重读后重提`,
    )
  }
  return task
}

/**
 * 终态任务不接受任何执行/计划/契约变更（A8：COMPLETED / CANCELLED 无出边，重开 = 新 Task）。
 * 为什么在命令层再拦一道：白名单只约束「task.transition」，而 step / run / plan / contract
 * 命令改的是别的表——不拦的话，已完成任务的节点仍会被悄悄改写。
 * Turn（对话轮次）不在此列：它是交互记录，不是任务状态改写。
 */
function assertTaskMutable(task: TaskRecord, what: string): void {
  const status = readTaskStatus(task.status)
  if (!TASK_TERMINAL_STATUSES.includes(status)) return
  throw new DomainError(
    'EXIT_PROTECTED_NODE',
    `任务 ${task.id} 已是终态 ${status}（COMPLETED / CANCELLED 无出边），不接受 ${what}；需要继续请创建新 Task 并以 origin 关联旧任务`,
  )
}

/**
 * 读取并校验 occurrence 归属（id 缺失 / 不存在 / 不属于该任务都 fail loud）。
 * occurrence 版本由命令的 `expected_occurrence_version` 单独校验。
 */
function loadOccurrenceForCommand(
  store: EngineStore,
  task: TaskRecord,
  rawOccurrenceKey: unknown,
): ScheduleOccurrenceRecord {
  const occurrenceKey = requiredText(rawOccurrenceKey, 'payload.occurrence_key')
  const occurrence = getScheduleOccurrenceRecord(store, occurrenceKey)
  if (occurrence === undefined || occurrence.taskId !== task.id) {
    throw new DomainError('EXIT_NOT_FOUND', `occurrence 不存在或不属于任务 ${task.id}：${occurrenceKey}`)
  }
  return occurrence
}

function assertOccurrenceVersion(occurrence: ScheduleOccurrenceRecord, rawExpected: unknown): void {
  const expected = requiredInteger(rawExpected, 'payload.expected_occurrence_version')
  if (expected !== occurrence.version) {
    throw new DomainError(
      'EXIT_STALE_VERSION',
      `occurrence ${occurrence.occurrenceKey} 版本冲突：期望 ${expected}，当前 ${occurrence.version}`,
    )
  }
}

function loadStepForCommand(store: EngineStore, task: TaskRecord, rawStepId: unknown): StepRecord {
  const stepId = requiredText(rawStepId, 'payload.step_id')
  const step = getStepRecord(store, stepId)
  if (step === undefined || step.taskId !== task.id) {
    throw new DomainError('EXIT_NOT_FOUND', `步骤不存在或不属于任务 ${task.id}：${stepId}`)
  }
  return step
}

function loadRunForCommand(store: EngineStore, task: TaskRecord, rawRunId: unknown): RunRecord {
  const runId = requiredText(rawRunId, 'payload.run_id')
  const run = getRunRecord(store, runId)
  if (run === undefined || run.taskId !== task.id) {
    throw new DomainError('EXIT_NOT_FOUND', `Run 不存在或不属于任务 ${task.id}：${runId}`)
  }
  return run
}


/**
 * 读一个问题 + **归属校验**：`question.*` 四条命令都带 `task_id`，
 * 与问题归属任务不一致说明调用方串了号（不是可恢复状态），直接拒。
 */
function loadQuestionForCommand(
  store: EngineStore,
  command: DomainCommand,
  rawQuestionId: unknown,
): QuestionRecordRow {
  const questionId = requiredText(rawQuestionId, 'payload.question_id')
  const question = getQuestionRecord(store, questionId)
  if (question === undefined) throw new DomainError('EXIT_NOT_FOUND', `问题不存在：${questionId}`)
  if (command.task_id !== question.taskId) {
    throw questionInvalid(
      `命令 task_id（${String(command.task_id)}）与问题 ${questionId} 的归属任务（${question.taskId}）不一致`,
    )
  }
  return question
}

function loadQuestionTask(store: EngineStore, question: QuestionRecordRow): TaskRecord {
  const task = getTaskRecord(store, question.taskId)
  if (task === undefined) {
    throw new DomainError('EXIT_NOT_FOUND', `问题 ${question.questionId} 归属的任务不存在：${question.taskId}`)
  }
  return task
}

/** 摘掉 `active_question_ids` 里的一条（**不升版本**：索引维护，照 plan.approve 先例）。 */
function removeActiveQuestion(
  store: EngineStore,
  task: TaskRecord,
  questionId: string,
  now: number,
): TaskRecord {
  const fresh = getTaskRecord(store, task.id) ?? task
  if (!fresh.activeQuestionIds.includes(questionId)) return fresh
  fresh.activeQuestionIds = fresh.activeQuestionIds.filter((id) => id !== questionId)
  fresh.updatedAt = now
  saveTaskRecord(store, fresh)
  return fresh
}

/** 选项列解析：形状错 = 问题载荷不合法（EXIT_QUESTION_INVALID）。 */
function parseQuestionOptions(raw: unknown, kind: QuestionKind): QuestionOptionRow[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw questionInvalid('payload.options 必须是选项数组')
  if (kind === 'FREE_TEXT' && raw.length > 0) {
    throw questionInvalid('FREE_TEXT 问题不带选项（答案走 custom_answer）')
  }
  const seen = new Set<string>()
  return raw.map((item, index) => {
    const what = `payload.options[${index}]`
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw questionInvalid(`${what} 必须是对象（{option_id, label, description?}）`)
    }
    const record = item as Record<string, unknown>
    const optionId = requiredText(record.option_id, `${what}.option_id`)
    if (seen.has(optionId)) throw questionInvalid(`${what}.option_id 重复：${optionId}`)
    seen.add(optionId)
    const label = requiredText(record.label, `${what}.label`)
    const description = optionalText(record.description, `${what}.description`)
    return {
      option_id: optionId,
      label,
      ...(description === undefined ? {} : { description }),
    }
  })
}

/**
 * 推荐项解析（防伪造默认答案的第一道门）：
 * 必须 ⊆ 选项集、无重复、SINGLE_CHOICE 至多 1 项；FREE_TEXT 没有选项因此不能有推荐。
 */
function parseRecommendedOptionIds(
  raw: unknown,
  options: readonly QuestionOptionRow[],
  kind: QuestionKind,
): string[] | null {
  if (raw === undefined || raw === null) return null
  if (!Array.isArray(raw)) throw questionInvalid('payload.recommended_option_ids 必须是字符串数组')
  const ids = raw.map((item, index) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw questionInvalid(`payload.recommended_option_ids[${index}] 必须是非空字符串`)
    }
    return item
  })
  const allowed = new Set(options.map((option) => option.option_id))
  const unknown = ids.filter((id) => !allowed.has(id))
  if (unknown.length > 0) {
    throw questionInvalid(
      `推荐项必须是选项集内的 option_id；未定义：${unknown.join(', ')}（可用：${[...allowed].join(' / ') || '无'}）`,
    )
  }
  if (new Set(ids).size !== ids.length) throw questionInvalid('payload.recommended_option_ids 有重复项')
  if (kind === 'SINGLE_CHOICE' && ids.length > 1) {
    throw questionInvalid('SINGLE_CHOICE 的推荐项至多 1 个')
  }
  return ids
}

/**
 * `question.ask` 的载荷 → 一行问题记录。
 *
 * 校验细节都在这里（而不是信封校验）：信封只挡「不是字符串 / 不是数组」这类形状，
 * 语义（枚举、选项、推荐合规、到期时间）属于**可判定拒绝**，要留 `command.rejected` 痕迹。
 */
function parseQuestionAskPayload(
  payload: Record<string, unknown>,
  context: { taskId: string; now: number },
): QuestionRecordRow {
  const questionId = requiredText(payload.question_id, 'payload.question_id')
  const prompt = requiredText(payload.prompt, 'payload.prompt')
  const contextText = optionalText(payload.context, 'payload.context') ?? ''
  const whyNow = requiredText(payload.why_now, 'payload.why_now')
  const decisionImpact = requiredText(payload.decision_impact, 'payload.decision_impact')

  const rawKind = payload.kind
  if (!isQuestionKind(rawKind)) {
    throw questionInvalid(
      `payload.kind 必须是 ${QUESTION_KINDS.join(' / ')} 之一，收到 ${JSON.stringify(rawKind)}`,
    )
  }
  const kind = normalizeQuestionEnum(rawKind)
  const options = parseQuestionOptions(payload.options, kind)
  if (kind !== 'FREE_TEXT' && options.length === 0) {
    throw questionInvalid(`${kind} 至少要有 1 个选项`)
  }
  const recommendedOptionIds = parseRecommendedOptionIds(payload.recommended_option_ids, options, kind)
  const recommendationReason = optionalText(payload.recommendation_reason, 'payload.recommendation_reason') ?? null
  const allowCustom = optionalBoolean(payload.allow_custom, 'payload.allow_custom') ?? true
  if (kind === 'FREE_TEXT' && !allowCustom) {
    throw questionInvalid('FREE_TEXT 问题必须允许自由文本回答（allow_custom 不能为 false）')
  }

  const rawAction = payload.timeout_action
  if (!isTimeoutAction(rawAction)) {
    throw questionInvalid(
      `payload.timeout_action 必须是 ${TIMEOUT_ACTIONS.join(' / ')} 之一，收到 ${JSON.stringify(rawAction)}`,
    )
  }
  const timeoutAction = normalizeQuestionEnum(rawAction)

  /**
   * 风险档（A2）：缺省 NORMAL（与库列默认值同口径）；显式给了就必须在词表内。
   * **HIGH 的到期动作只在 EXPIRE_ONLY / CANCEL_STEP 之内**——超时自动按推荐项继续
   * 是「系统替用户拍板」，对高风险 / 不可逆决策不可接受（域层强制，不靠提示词自觉）。
   */
  const rawRisk = payload.risk
  if (rawRisk !== undefined && rawRisk !== null && !isQuestionRisk(rawRisk)) {
    throw questionInvalid(
      `payload.risk 必须是 ${QUESTION_RISKS.join(' / ')} 之一，收到 ${JSON.stringify(rawRisk)}`,
    )
  }
  const risk: QuestionRisk = rawRisk === undefined || rawRisk === null
    ? 'NORMAL'
    : normalizeQuestionEnum(rawRisk)
  if (risk === 'HIGH' && !HIGH_RISK_TIMEOUT_ACTIONS.includes(timeoutAction)) {
    throw questionInvalid(
      `风险为 HIGH 的提问不允许 timeout_action=${timeoutAction}：`
      + `高风险只允许 ${HIGH_RISK_TIMEOUT_ACTIONS.join(' / ')}，`
      + 'CONTINUE_RECOMMENDED 等于到期替用户自动拍板（不可撤销）',
    )
  }

  const expiresAt = optionalInteger(payload.expires_at, 'payload.expires_at') ?? null
  if (expiresAt === null && timeoutAction !== 'EXPIRE_ONLY') {
    throw questionInvalid(
      `timeout_action=${timeoutAction} 必须给 expires_at（只有 EXPIRE_ONLY 允许无到期）`,
    )
  }
  if (expiresAt !== null && expiresAt <= context.now) {
    throw questionInvalid(`payload.expires_at 必须晚于当前时间（now=${context.now}，收到 ${expiresAt}）`)
  }
  if (timeoutAction === 'CONTINUE_RECOMMENDED') {
    if (recommendedOptionIds === null || recommendedOptionIds.length === 0) {
      throw questionInvalid(
        'CONTINUE_RECOMMENDED 必须有推荐项（recommended_option_ids 非空）：'
        + '没有推荐项还按时推进 = 系统伪造一个默认答案',
      )
    }
    if (recommendationReason === null || recommendationReason.trim().length === 0) {
      throw questionInvalid('CONTINUE_RECOMMENDED 必须给推荐理由（recommendation_reason）——用户事后要能看懂为什么这么选')
    }
  }

  return {
    questionId,
    taskId: context.taskId,
    runId: optionalText(payload.run_id, 'payload.run_id') ?? null,
    prompt,
    context: contextText,
    whyNow,
    decisionImpact,
    verificationAttempted: optionalStringArray(payload.verification_attempted, 'payload.verification_attempted') ?? null,
    fallbackIfUnanswered: optionalText(payload.fallback_if_unanswered, 'payload.fallback_if_unanswered') ?? null,
    kind,
    options,
    recommendedOptionIds,
    recommendationReason,
    allowCustom,
    blocking: optionalBoolean(payload.blocking, 'payload.blocking') ?? false,
    risk,
    status: 'OPEN',
    resolutionSource: null,
    resolvedOptionIds: null,
    customAnswer: null,
    answerRef: null,
    expiresAt,
    timeoutAction,
    createdAt: context.now,
    resolvedAt: null,
    resolvedBy: null,
  }
}

/** `question.answer` 的答案解析：选项在集合内、与 kind 相容、自由文本只看 allow_custom。 */
function parseQuestionAnswer(
  payload: Record<string, unknown>,
  question: QuestionRecordRow,
): { optionIds: string[] | null; customAnswer: string | null; answerRef: string | null } {
  const kind = readQuestionKind(question.kind)
  const rawOptions = payload.option_ids
  let optionIds: string[] | null = null
  if (rawOptions !== undefined && rawOptions !== null) {
    if (!Array.isArray(rawOptions)) throw questionInvalid('payload.option_ids 必须是字符串数组')
    const ids = rawOptions.map((item, index) => {
      if (typeof item !== 'string' || item.trim().length === 0) {
        throw questionInvalid(`payload.option_ids[${index}] 必须是非空字符串`)
      }
      return item
    })
    optionIds = ids.length === 0 ? null : ids
  }
  const allowed = new Set(question.options.map((option) => option.option_id))
  if (optionIds !== null) {
    if (kind === 'FREE_TEXT') {
      throw questionInvalid('FREE_TEXT 问题不接受 option_ids（答案走 custom_answer）')
    }
    const unknown = optionIds.filter((id) => !allowed.has(id))
    if (unknown.length > 0) {
      throw questionInvalid(
        `option_ids 含未定义选项：${unknown.join(', ')}（可用：${[...allowed].join(' / ')}）`,
      )
    }
    if (new Set(optionIds).size !== optionIds.length) throw questionInvalid('payload.option_ids 有重复项')
    if (kind === 'SINGLE_CHOICE' && optionIds.length > 1) {
      throw questionInvalid('SINGLE_CHOICE 只能选 1 个选项')
    }
  }

  const rawCustom = optionalText(payload.custom_answer, 'payload.custom_answer') ?? null
  const customAnswer = rawCustom !== null && rawCustom.trim().length > 0 ? rawCustom.trim() : null
  if (customAnswer !== null && !question.allowCustom) {
    throw questionInvalid('该问题不允许自由文本回答（allow_custom=false）')
  }
  if (kind === 'FREE_TEXT' && customAnswer === null) {
    throw questionInvalid('FREE_TEXT 问题必须给 custom_answer（没有选项可选）')
  }
  if (optionIds === null && customAnswer === null) {
    throw questionInvalid('回答必须至少给一个选项（option_ids）或一段补充文本（custom_answer）')
  }
  return { optionIds, customAnswer, answerRef: null }
}

function questionContract(record: QuestionRecordRow): Record<string, unknown> {
  return {
    question_id: record.questionId,
    task_id: record.taskId,
    run_id: record.runId,
    prompt: record.prompt,
    context: record.context,
    why_now: record.whyNow,
    decision_impact: record.decisionImpact,
    verification_attempted: record.verificationAttempted,
    fallback_if_unanswered: record.fallbackIfUnanswered,
    kind: record.kind,
    options: record.options.map((option) => ({ ...option })),
    recommended_option_ids: record.recommendedOptionIds,
    recommendation_reason: record.recommendationReason,
    allow_custom: record.allowCustom,
    blocking: record.blocking,
    risk: record.risk,
    status: record.status,
    resolution_source: record.resolutionSource,
    resolved_option_ids: record.resolvedOptionIds,
    custom_answer: record.customAnswer,
    answer_ref: record.answerRef,
    expires_at: record.expiresAt,
    timeout_action: record.timeoutAction,
    created_at: record.createdAt,
    resolved_at: record.resolvedAt,
    resolved_by: record.resolvedBy,
  }
}

/** 命令结果里的「解决事实」投影（幂等路径原样返回它，迟到回答不会覆盖已落库的结论）。 */
function resolutionProjection(record: QuestionRecordRow): QuestionResolutionProjection {
  return {
    questionId: record.questionId,
    taskId: record.taskId,
    status: record.status,
    resolutionSource: record.resolutionSource,
    resolvedOptionIds: record.resolvedOptionIds,
    customAnswer: record.customAnswer,
    answerRef: record.answerRef,
    resolvedAt: record.resolvedAt,
    resolvedBy: record.resolvedBy,
  }
}

function resolvedEventPayload(
  record: QuestionRecordRow,
  options: { usedRecommendation: boolean; extra?: Record<string, unknown> },
): Record<string, unknown> {
  return {
    question_id: record.questionId,
    task_id: record.taskId,
    status: record.status,
    resolution_source: record.resolutionSource,
    selected_option_ids: record.resolvedOptionIds ?? [],
    custom_answer: record.customAnswer,
    answer_ref: record.answerRef,
    resolved_at: record.resolvedAt,
    resolved_by: record.resolvedBy,
    used_recommendation: options.usedRecommendation,
    recommendation_reason: record.recommendationReason,
    expires_at: record.expiresAt,
    ...(options.extra ?? {}),
  }
}

/**
 * 到期扫描**计划**（纯读、不落库、不校验任务），照 `planScheduleScan` 先例：
 *
 * 只挑 `status = OPEN` 且 `expires_at <= now` 的问题，按到期时刻排序。
 * 真正的到期判定与推进在 `question.resolve_expired` 里再校验一次（双保险：
 * 定时器 / 轮头清扫只是触发器，判定真源永远是域层时钟）。
 */
export function planQuestionExpiry(
  store: EngineStore,
  now: number,
): Array<{ questionId: string; taskId: string; timeoutAction: TimeoutAction }> {
  return listQuestionRecords(store, { status: 'OPEN', limit: Number.MAX_SAFE_INTEGER })
    .filter((question) => question.expiresAt !== null && question.expiresAt <= now)
    .sort((left, right) => (left.expiresAt ?? 0) - (right.expiresAt ?? 0) || left.questionId.localeCompare(right.questionId))
    .map((question) => ({
      questionId: question.questionId,
      taskId: question.taskId,
      timeoutAction: readTimeoutAction(question.timeoutAction),
    }))
}

function assertDependenciesChecked(store: EngineStore, taskId: string, step: StepRecord): void {
  if (step.dependsOn.length === 0) return
  const byId = new Map(listStepRecords(store, taskId).map((candidate) => [candidate.id, candidate]))
  const unmet = step.dependsOn.filter((dependencyId) => {
    const dependency = byId.get(dependencyId)
    if (dependency === undefined) return true
    const status = readStepStatus(dependency.status)
    if (status === 'CHECKED') return false
    return !(status === 'CANCELLED' && dependency.optional)
  })
  if (unmet.length > 0) {
    throw new DomainError(
      'EXIT_DEPS_UNMET',
      `步骤 ${step.id} 的依赖未全部满足（须 CHECKED，或 optional 且 CANCELLED）：${unmet.join(', ')}（依赖门在事务内校验）`,
    )
  }
}

function assertVerifierPassed(store: EngineStore, step: StepRecord): void {
  if (step.verifier === null || step.verifier === undefined) return
  const declarationType = verifierTypeOf(step.verifier)
  const declaredHash = verifierDeclarationHash(step.verifier)
  const latest = latestVerifierResultRecord(store, step.id)

  if (latest === undefined) {
    throw new DomainError(
      'EXIT_VERIFIER_NOT_PASSED',
      `步骤 ${step.id} 声明了 ${declarationType} 验证器，但还没有任何验证结果；`
      + '先执行验证器并记录 verifier.result（声明即门禁：未验证不得 CHECKED）。',
    )
  }
  const status = readVerifierResultStatus(latest.status)
  if (status !== 'PASS') {
    const hint =
      status === 'ERROR'
        ? 'ERROR 是验证器自身异常（不是产物不合格）：修好验证器 / 环境后重新验证。'
        : status === 'NOT_RUN'
          ? 'NOT_RUN 表示预检未过（例如产物缺失），验证器根本没有跑。'
          : status === 'PENDING_HUMAN'
            ? 'PENDING_HUMAN 表示在等人工决断，先 verifier.human_resolve 闭合。'
            : 'FAIL 表示业务上没达标：按证据修产物后重新验证。'
    throw new DomainError(
      'EXIT_VERIFIER_NOT_PASSED',
      `步骤 ${step.id} 的最新验证结果是 ${status}（${latest.verifierType}，记录 ${latest.id}），不是 PASS；`
      + `只有 PASS 才能标 CHECKED。${hint}`,
    )
  }
  if (latest.inputHash !== declaredHash || readVerifierType(latest.verifierType) !== declarationType) {
    throw new DomainError(
      'EXIT_VERIFIER_NOT_PASSED',
      `步骤 ${step.id} 的 PASS 记录绑的是旧声明（记录哈希 ${latest.inputHash.slice(0, 12)}…，`
      + `当前声明哈希 ${declaredHash.slice(0, 12)}…）；声明已变更，必须按当前声明重新验证生成新记录。`,
    )
  }
}

/** 完成提议的一条：验收项 + 三态 + 证据引用（A7：只校验非空字符串，不查引用是否存在）。 */
function parseCompletionItem(
  raw: unknown,
  index: number,
): { acceptance: string; status: CompletionItemStatus; evidence_refs: string[] } {
  const what = `payload.items[${index}]`
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是对象（{acceptance, status, evidence_refs?}）`)
  }
  const record = raw as Record<string, unknown>
  const acceptance = requiredText(record.acceptance, `${what}.acceptance`)
  const status = parseTargetStatus(COMPLETION_ITEM_STATUSES, record.status, `${what}.status`)
  const refs = record.evidence_refs
  if (refs !== undefined && refs !== null) {
    if (!Array.isArray(refs) || refs.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `${what}.evidence_refs 必须是非空字符串数组`)
    }
  }
  const evidenceRefs = (refs ?? []) as string[]
  if (status === 'MET' && evidenceRefs.length === 0) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `${what} 标 MET 必须至少给一条 evidence_refs——完成判定要证据，不接受「我说做到了」`,
    )
  }
  return { acceptance, status, evidence_refs: evidenceRefs }
}

/** 第三次尝试起必须携带重试依据（A3；前两次自由以兼容既有行为）。 */
const RETRY_BASIS_REQUIRED_FROM_ATTEMPT = 3

/** 解析 `run.start` 的可选 `retry_basis`（形状错 = 命令不合法，不是领域异常）。 */
function parseRetryBasis(
  raw: unknown,
): { category: FailureCategory; changeNote: string; expectedNewInfo?: string } | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'payload.retry_basis 必须是对象（{category, change_note, expected_new_info?}）')
  }
  const record = raw as Record<string, unknown>
  const category = parseTargetStatus(FAILURE_CATEGORIES, record.category, 'payload.retry_basis.category')
  const changeNote = requiredText(record.change_note, 'payload.retry_basis.change_note')
  const expectedNewInfo = optionalText(record.expected_new_info, 'payload.retry_basis.expected_new_info')
  return {
    category,
    changeNote,
    ...(expectedNewInfo === undefined ? {} : { expectedNewInfo }),
  }
}

/** 重试依据（camelCase）→ 命令 / 事件载荷里的蛇形形状。 */
function retryBasisPayload(basis: { category: string; changeNote: string; expectedNewInfo?: string }): Record<string, unknown> {
  return {
    category: basis.category,
    change_note: basis.changeNote,
    ...(basis.expectedNewInfo === undefined ? {} : { expected_new_info: basis.expectedNewInfo }),
  }
}

/** 可省略的字符串数组（残余风险清单）：类型错 = 命令不合法。 */
function optionalStringArray(value: unknown, what: string): string[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是字符串数组`)
  return value.map((item, index) => {
    if (typeof item !== 'string') throw new DomainError('EXIT_INVALID_COMMAND', `${what}[${index}] 必须是字符串`)
    return item
  })
}

/**
 * 递增 task_version 并落盘（**每条被接受的修改命令都 +1**，乐观并发的序列号）。
 * `recomputeIndex`：current_step_index 只服务线性 UI，任何步骤集合/状态变化后重算一次。
 */
function bumpTask(
  store: EngineStore,
  task: TaskRecord,
  now: number,
  options: { recomputeIndex?: boolean } = {},
): void {
  task.taskVersion += 1
  task.updatedAt = now
  if (options.recomputeIndex === true) {
    task.currentStepIndex = recomputeCurrentStepIndex(listStepRecords(store, task.id))
  }
  saveTaskRecord(store, task)
}

/** 最早的非终态步骤的 ordinal（无则 null）；**只有展示用途**，调度禁止读它。 */
export function recomputeCurrentStepIndex(steps: readonly StepRecord[]): number | null {
  let earliest: number | null = null
  for (const step of steps) {
    if (step.ordinal === -1 && step.implicit) continue
    const status = readStepStatus(step.status)
    if (STEP_TERMINAL_STATUSES.includes(status)) continue
    if (earliest === null || step.ordinal < earliest) earliest = step.ordinal
  }
  return earliest
}

function formatTargets(targets: readonly string[]): string {
  return targets.length === 0 ? '（终态，无出边）' : targets.join(' / ')
}


/**
 * occurrence 专用 Step 的稳定 id：同一 occurrence 跨恢复复用同一个 Step，
 * 新 occurrence（新 key）一定换新 Step，保证副作用幂等键不跨周期冲突。
 */
export function occurrenceStepIdOf(occurrenceKey: string): string {
  const [taskId] = occurrenceKey.split(':')
  return `${taskId ?? 'sched'}#occ-${sha256Hex(occurrenceKey).slice(0, 16)}`
}

/** `task.schedule` 扩展 payload 里属于「规则 / 路由 / 启停」的键（rearm 判「是否带规则 patch」）。 */
const SCHEDULE_RULE_PAYLOAD_KEYS = [
  'schedule_kind',
  'scheduled_at',
  'poll_interval_ms',
  'cron_expression',
  'schedule_time_zone',
  'missed_schedule_policy',
  'schedule_session_id',
  'schedule_enabled',
] as const

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

/** 读库内调度列（枚举外 fail loud：库被绕过领域层写过）。 */
function currentScheduleKindColumn(task: TaskRecord): ScheduleKind | null {
  if (task.scheduleKind === null || task.scheduleKind === undefined) return null
  const upper = String(task.scheduleKind).toUpperCase()
  if (!(SCHEDULE_KINDS as readonly string[]).includes(upper)) {
    throw new DomainIntegrityError(
      `任务 ${task.id} 的 schedule_kind 取值 ${JSON.stringify(task.scheduleKind)} 不在枚举内（${SCHEDULE_KINDS.join(' / ')}）`,
    )
  }
  return upper as ScheduleKind
}

/**
 * 把调度规则 patch 应用到任务行（**只改属性，不改状态**；调用方负责 bumpTask / 事件）。
 *
 * patch 语义（冻结契约 §4.2 / §4.4）：
 * - `schedule_kind` 缺省 = 保持现有规则，只更新给出的字段（暂停 / 改路由不必重抄 cron / next）；
 * - `schedule_kind: null` = 清空规则（但 SCHEDULED_* 下拒绝：状态会失去规则身份，须先 transition）；
 * - 给了 kind = 按该 kind 校验并补齐字段；同 kind 的暂停 / 改路由不会重算已提交的 next。
 */
function applyScheduleRuleToTask(task: TaskRecord, payload: Record<string, unknown>, now: number): void {
  const status = readTaskStatus(task.status)
  const hasKind = hasOwn(payload, 'schedule_kind')
  const previous = currentScheduleKindColumn(task)
  const requested: ScheduleKind | null | undefined = hasKind
    ? (payload.schedule_kind === null ? null : parseTargetStatus(SCHEDULE_KINDS, payload.schedule_kind, 'payload.schedule_kind'))
    : undefined

  if (requested === null) {
    if (status === 'SCHEDULED_POLL' || status === 'SCHEDULED_ONCE') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `任务处于 ${status} 时不能清空调度规则；请先 task.transition 离开调度态，或用 schedule.rearm 换规则`,
      )
    }
    task.scheduleKind = null
    task.scheduledAt = null
    task.pollIntervalMs = null
    task.cronExpression = null
    task.scheduleTimeZone = null
  } else {
    const kind = requested ?? previous
    if (kind === null) {
      // 没有规则的任务只能更新路由 / 启停；给了规则字段却不给 schedule_kind = 调用方漏字段。
      if (['scheduled_at', 'poll_interval_ms', 'cron_expression', 'schedule_time_zone'].some((key) => hasOwn(payload, key))) {
        throw new DomainError('EXIT_INVALID_COMMAND', '任务没有调度规则：写 scheduled_at / poll_interval_ms / cron 必须同时给 schedule_kind')
      }
    } else {
      if (status === 'SCHEDULED_ONCE' && kind !== 'ONCE') {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `任务处于 SCHEDULED_ONCE，规则只能是 ONCE；收到 ${kind}（先用 schedule.rearm / 显式迁移状态）`,
        )
      }
      if (status === 'SCHEDULED_POLL' && kind === 'ONCE') {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          '任务处于 SCHEDULED_POLL，周期规则只能是 POLL / CRON；ONCE 请显式 rearm 到 SCHEDULED_ONCE',
        )
      }
      const kindChanged = previous !== kind
      if (kind === 'POLL') {
        const next = hasOwn(payload, 'scheduled_at') && payload.scheduled_at !== null
          ? requiredInteger(payload.scheduled_at, 'payload.scheduled_at')
          : task.scheduledAt
        if (next === null) throw new DomainError('EXIT_INVALID_COMMAND', 'POLL 规则需要 scheduled_at')
        const interval = hasOwn(payload, 'poll_interval_ms') && payload.poll_interval_ms !== null
          ? positiveInteger(payload.poll_interval_ms, 'payload.poll_interval_ms')
          : task.pollIntervalMs
        if (interval === null) throw new DomainError('EXIT_INVALID_COMMAND', 'POLL 规则需要 poll_interval_ms（正整数毫秒）')
        task.scheduleKind = 'POLL'
        task.scheduledAt = next
        task.pollIntervalMs = interval
        task.cronExpression = null
        task.scheduleTimeZone = resolveOptionalZone(payload, task, kindChanged)
      } else if (kind === 'ONCE') {
        const next = hasOwn(payload, 'scheduled_at') && payload.scheduled_at !== null
          ? requiredInteger(payload.scheduled_at, 'payload.scheduled_at')
          : task.scheduledAt
        if (next === null) throw new DomainError('EXIT_INVALID_COMMAND', 'ONCE 规则需要 scheduled_at')
        task.scheduleKind = 'ONCE'
        task.scheduledAt = next
        task.pollIntervalMs = null
        task.cronExpression = null
        task.scheduleTimeZone = resolveOptionalZone(payload, task, kindChanged)
      } else {
        const rawExpression = hasOwn(payload, 'cron_expression') && payload.cron_expression !== null
          ? requiredText(payload.cron_expression, 'payload.cron_expression')
          : task.cronExpression ?? null
        const rawZone = hasOwn(payload, 'schedule_time_zone') && payload.schedule_time_zone !== null
          ? requiredText(payload.schedule_time_zone, 'payload.schedule_time_zone')
          : task.scheduleTimeZone ?? null
        if (rawExpression === null || rawZone === null) {
          throw new DomainError('EXIT_INVALID_COMMAND', 'CRON 规则需要 cron_expression 与 schedule_time_zone')
        }
        const rule = createCronRule({ expression: rawExpression, timeZone: rawZone })
        const ruleChanged =
          rule.expression !== (task.cronExpression ?? null) || rule.timeZone !== (task.scheduleTimeZone ?? null)
        task.scheduleKind = 'CRON'
        task.cronExpression = rule.expression
        task.scheduleTimeZone = rule.timeZone
        task.pollIntervalMs = null
        task.scheduledAt = hasOwn(payload, 'scheduled_at') && payload.scheduled_at !== null
          ? requiredInteger(payload.scheduled_at, 'payload.scheduled_at')
          : kindChanged || ruleChanged || task.scheduledAt === null
            ? firstCronOccurrence(rule, now)
            : task.scheduledAt
      }
    }
  }

  if (payload.missed_schedule_policy !== undefined && payload.missed_schedule_policy !== null) {
    task.missedSchedulePolicy = parseTargetStatus(
      MISSED_SCHEDULE_POLICIES,
      payload.missed_schedule_policy,
      'payload.missed_schedule_policy',
    )
  }

  if (hasOwn(payload, 'schedule_session_id')) {
    task.scheduleSessionId = optionalText(payload.schedule_session_id, 'payload.schedule_session_id') ?? null
  }
  if (payload.schedule_enabled !== undefined) {
    if (typeof payload.schedule_enabled !== 'boolean') {
      throw new DomainError('EXIT_INVALID_COMMAND', 'payload.schedule_enabled 必须是布尔值')
    }
    task.scheduleEnabled = payload.schedule_enabled
  }
}

/** POLL / ONCE 的可选时区：显式给了就规范化；同 kind 的 patch 保留原值；换 kind 则清空。 */
function resolveOptionalZone(
  payload: Record<string, unknown>,
  task: TaskRecord,
  kindChanged: boolean,
): string | null {
  if (hasOwn(payload, 'schedule_time_zone')) {
    if (payload.schedule_time_zone === null) return null
    return canonicalizeTimeZone(requiredText(payload.schedule_time_zone, 'payload.schedule_time_zone'))
  }
  return kindChanged ? null : task.scheduleTimeZone ?? null
}

/** 调度事件 payload（`task.scheduled` / rearm 共用同一份字段，便于审计回放）。 */
function scheduleEventPayload(
  task: TaskRecord,
  options: { cleared: boolean; reason?: string },
): Record<string, unknown> {
  return {
    schedule_kind: task.scheduleKind,
    scheduled_at: task.scheduledAt,
    next_scheduled_at: task.scheduledAt,
    poll_interval_ms: task.pollIntervalMs,
    cron_expression: task.cronExpression ?? null,
    schedule_time_zone: task.scheduleTimeZone ?? null,
    schedule_session_id: task.scheduleSessionId ?? null,
    schedule_enabled: task.scheduleEnabled !== false,
    missed_schedule_policy: task.missedSchedulePolicy,
    cleared: options.cleared,
    ...(options.reason === undefined ? {} : { reason: options.reason }),
  }
}

/** 各调度命令的统一结果投影（bus / 测试共用；`next` 与 `scheduledAt` 同一真值）。 */
function scheduleResultFields(task: TaskRecord): Record<string, unknown> {
  return {
    scheduleKind: task.scheduleKind,
    scheduledAt: task.scheduledAt,
    nextScheduledAt: task.scheduledAt,
    pollIntervalMs: task.pollIntervalMs,
    missedSchedulePolicy: task.missedSchedulePolicy,
    cronExpression: task.cronExpression ?? null,
    scheduleTimeZone: task.scheduleTimeZone ?? null,
    scheduleSessionId: task.scheduleSessionId ?? null,
    scheduleEnabled: task.scheduleEnabled !== false,
  }
}

/** 状态转移时的规则身份：ONCE 离开即清；POLL / CRON 保留为规则事实；CRON 不得被改写。 */
function nextScheduleKindForTransition(task: TaskRecord, from: TaskStatus, to: TaskStatus): string | null {
  const current = currentScheduleKindColumn(task)
  if (to === 'SCHEDULED_ONCE') {
    if (current === 'CRON') {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        'CRON 规则不能经 task.transition 改写成 SCHEDULED_ONCE；请用 schedule.rearm（或先 task.schedule 明确改规则）',
      )
    }
    return 'ONCE'
  }
  if (to === 'SCHEDULED_POLL') return current === 'CRON' ? 'CRON' : 'POLL'
  // WAITING_HUMAN / FAILED_HALT 是「停下来等人处理」的落点：规则身份必须保留
  // （冻结契约 §4：暂停 / 等待不得清空规则；恢复时按当前规则重算 next）。
  if (to === 'WAITING_HUMAN' || to === 'FAILED_HALT') return current
  // 终态 / RUNNING / CANCELLING：POLL / CRON 是规则身份，不清；ONCE 按既有语义清理。
  if (current === 'POLL' || current === 'CRON') return current
  if (current === 'ONCE') return null
  return current
}

/** rearm 目标状态解析（只允许两个调度态）。 */
function parseScheduleTarget(raw: unknown): TaskStatus | undefined {
  if (raw === undefined || raw === null) return undefined
  const target = parseTargetStatus(TASK_STATUSES, raw, 'payload.to')
  if (target !== 'SCHEDULED_POLL' && target !== 'SCHEDULED_ONCE') {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `schedule.rearm 的 payload.to 只能是 SCHEDULED_POLL / SCHEDULED_ONCE，收到 ${JSON.stringify(raw)}`,
    )
  }
  return target
}

/** 不带规则字段的 rearm：按库内当前规则把 next 重算到未来（已提交 UTC 绝不按表达式重放）。 */
function recomputeScheduledAtFromRule(task: TaskRecord, now: number): void {
  const kind = scheduleKindOf(task)
  if (kind === null) {
    throw new DomainError('EXIT_INVALID_COMMAND', `任务 ${task.id} 没有调度规则，rearm 必须显式给规则字段`)
  }
  if (kind === 'ONCE') {
    if (task.scheduledAt === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'ONCE 的 next 已被清空，rearm 必须显式给 scheduled_at')
    }
    return
  }
  if (kind === 'POLL') {
    if (task.pollIntervalMs === null) {
      throw new DomainError('EXIT_INVALID_COMMAND', 'POLL 规则缺少 poll_interval_ms，不能 rearm')
    }
    const next = advancePollSchedule(task.scheduledAt ?? now, task.pollIntervalMs, now)
    if (next === null) throw new DomainError('EXIT_INVALID_COMMAND', 'POLL 周期非法，不能推进下一次到期')
    task.scheduledAt = next
    return
  }
  const rule = cronRuleOf(task)
  task.scheduledAt = firstCronOccurrence(rule, now)
}

/** 默认 rearm 落点：ONCE → SCHEDULED_ONCE；POLL / CRON → SCHEDULED_POLL；无规则 = undefined。 */
function defaultScheduleTarget(task: TaskRecord): TaskStatus | undefined {
  const kind = currentScheduleKindColumn(task)
  if (kind === 'ONCE') return 'SCHEDULED_ONCE'
  if (kind === 'POLL' || kind === 'CRON') return 'SCHEDULED_POLL'
  return undefined
}


/** 结构化 KV 的 JSON 值解码：库内文本不可信，坏了 fail loud（不静默当空串）。 */
function parseStructuredMemoryValue(raw: string, key: string): unknown {
  try {
    return JSON.parse(raw) as unknown
  } catch (error) {
    throw new DomainIntegrityError(
      `结构化记忆 ${JSON.stringify(key)} 的值无法解析：${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

function assertClaimForExecution(store: EngineStore, claimId: string, taskId: string): void {
  const claim = getTaskClaimRecord(store, claimId)
  if (claim === undefined) {
    throw new DomainError('EXIT_CLAIM_REQUIRED', `claim 不存在：${claimId}`)
  }
  if (claim.taskId !== taskId) {
    throw new DomainError('EXIT_CLAIM_HELD', `claim ${claimId} 属于任务 ${claim.taskId}，不能用于任务 ${taskId}`)
  }
  if (claim.status === 'RELEASED' || claim.status === 'EXPIRED') {
    throw new DomainError('EXIT_CLAIM_HELD', `claim ${claimId} 已 ${claim.status}：不能启动 / 记录新的执行`)
  }
}
