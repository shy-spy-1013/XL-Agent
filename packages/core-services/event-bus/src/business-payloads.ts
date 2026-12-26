/**
 * 业务事件 payload 的**纯构造器**（P1-1 的 5 类事件）。
 *
 * 为什么单独成模块：同一事实有两条写入路径——REPL/运行时（`TaskRuntime`）与 web 数据面
 * （`EventBusService` 的 `bus/*` 薄壳）。两处若各写一份对象字面量，字段迟早漂移；
 * 这里用结构化入参（不依赖 persistence 类型），两边共用同一份投影。
 *
 * 纪律：只做字段归一（数组拷贝 / null 保持），不读时钟、不查库、不判定语义。
 */

export interface UserQuestionResolvedInput {
  questionId: string
  taskId: string
  status: string
  resolutionSource: string | null
  selectedOptionIds?: string[] | null
  customAnswer?: string | null
  answerRef?: string | null
  resolvedAt?: number | null
  resolvedBy?: string | null
  recommendationReason?: string | null
  expiresAt?: number | null
  usedRecommendation: boolean
}

export function userQuestionResolvedPayload(input: UserQuestionResolvedInput): Record<string, unknown> {
  return {
    question_id: input.questionId,
    task_id: input.taskId,
    status: input.status,
    resolution_source: input.resolutionSource ?? 'SYSTEM',
    selected_option_ids: [...(input.selectedOptionIds ?? [])],
    custom_answer: input.customAnswer ?? null,
    answer_ref: input.answerRef ?? null,
    resolved_at: input.resolvedAt ?? null,
    resolved_by: input.resolvedBy ?? null,
    used_recommendation: input.usedRecommendation,
    recommendation_reason: input.recommendationReason ?? null,
    expires_at: input.expiresAt ?? null,
  }
}

export interface InteractionModeChangedInput {
  taskId: string | null
  fromMode: string
  toMode: string
  reason: string
}

export function interactionModeChangedPayload(input: InteractionModeChangedInput): Record<string, unknown> {
  return {
    task_id: input.taskId,
    from_mode: input.fromMode,
    to_mode: input.toMode,
    reason: input.reason,
  }
}

export interface PlanApprovedInput {
  taskId: string
  approvedPlanVersion: number
  approvedContractVersion: number
  approvedBy: string
  approvedAt: number
}

export function planApprovedPayload(input: PlanApprovedInput): Record<string, unknown> {
  return {
    task_id: input.taskId,
    approved_plan_version: input.approvedPlanVersion,
    approved_contract_version: input.approvedContractVersion,
    approved_by: input.approvedBy,
    approved_at: input.approvedAt,
  }
}

export interface MemoryAssetStateChangedInput {
  assetKind: string
  assetId: string
  version: number
  fromState: string | null
  toState: string
  actor: string
  reason: string
}

export function memoryAssetStateChangedPayload(input: MemoryAssetStateChangedInput): Record<string, unknown> {
  return {
    asset_kind: input.assetKind,
    asset_id: input.assetId,
    version: input.version,
    from_state: input.fromState,
    to_state: input.toState,
    actor: input.actor,
    reason: input.reason,
  }
}

export interface ScenarioConfigChangedInput {
  scenarioId: string
  scenarioVersion: number
  workspaceId?: string | null
  workspaceVersion?: number | null
  actor?: string
  reason: string
}

export function scenarioConfigChangedPayload(input: ScenarioConfigChangedInput): Record<string, unknown> {
  return {
    scenario_id: input.scenarioId,
    scenario_version: input.scenarioVersion,
    ...(input.workspaceId === undefined ? {} : { workspace_id: input.workspaceId }),
    ...(input.workspaceVersion === undefined ? {} : { workspace_version: input.workspaceVersion }),
    actor: input.actor ?? 'USER',
    reason: input.reason,
  }
}

export interface EvidenceConflictInput {
  conflictId: string
  taskId: string
  runId?: string | null
  claim: string
  sourceRefs: readonly string[]
  differences: readonly string[]
  verificationAttempted?: readonly string[]
  decisionImpact: string
  recommendedAction?: string | null
  status: 'OPEN' | 'RESOLVED' | 'UNRESOLVED'
  resolutionRef?: string | null
  createdAt: number
  resolvedAt?: number | null
}

export function evidenceConflictPayload(input: EvidenceConflictInput): Record<string, unknown> {
  return {
    conflict_id: input.conflictId,
    task_id: input.taskId,
    ...(input.runId === undefined ? {} : { run_id: input.runId }),
    claim: input.claim,
    source_refs: [...input.sourceRefs],
    differences: [...input.differences],
    verification_attempted: [...(input.verificationAttempted ?? [])],
    decision_impact: input.decisionImpact,
    ...(input.recommendedAction === undefined ? {} : { recommended_action: input.recommendedAction }),
    status: input.status,
    ...(input.resolutionRef === undefined ? {} : { resolution_ref: input.resolutionRef }),
    created_at: input.createdAt,
    ...(input.resolvedAt === undefined ? {} : { resolved_at: input.resolvedAt }),
  }
}
