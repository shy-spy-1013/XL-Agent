import type {
  AgentDecisionRecordRow,
  AuthorizationRecordRow,
  EngineStore,
  MemoryAssetRecord,
  QuestionRecordRow,
  StepRecord,
  TaskRecord,
  VerifierResultRecord,
} from '@personal/persistence'
import {
  listAgentDecisionRecords,
  listAuthorizationRecords,
  listMemoryAssetRecords,
  listQuestionRecords,
  listStepRecords,
  listTaskRecords,
  listVerifierResultRecords,
  getTaskRecord,
} from '@personal/persistence'
import {
  listEvidenceConflictRecords,
  ruleScopeMatches,
  ruleTextOf,
  type EvidenceConflictRecord,
} from '@personal/task-domain'
import {
  matchesAuthorization,
  type AuthorizationRecord,
} from '../../sandbox/src/index.ts'
import type {
  DecisionCenterResponse,
  DecisionItem,
  DecisionKind,
} from './board-contract.ts'
import { countDecisions, questionViewOf, taskCardOf } from './board-view.ts'


/** 一次聚合读的任务上限（看板列表 100 不够覆盖历史决策；决策中心要更全）。 */
export const DECISION_TASK_LIMIT = 500

/** OPEN 问题上限（与 bus/board 一致）。 */
export const DECISION_QUESTION_LIMIT = 500

/** 决策记录扫描上限（只用于任务→会话映射与授权缺口识别）。 */
export const DECISION_RECORD_LIMIT = 2000

export const DECISION_EVIDENCE_LIMIT = 2000

const TASK_STATUSES = [
  'PENDING',
  'RUNNING',
  'WAITING_HUMAN',
  'SCHEDULED_POLL',
  'SCHEDULED_ONCE',
  'FAILED_HALT',
  'COMPLETED',
  'CANCELLING',
  'CANCELLED',
] as const

const KIND_ORDER: Record<DecisionKind, number> = {
  question: 0,
  plan: 1,
  authorization: 2,
  verification: 3,
  paused: 4,
  memory: 5,
  evidence: 6,
}

function taskStatusOf(task: TaskRecord): string {
  const status = task.status.toUpperCase()
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`任务 ${task.id} 的状态 ${JSON.stringify(task.status)} 不在九状态枚举内（库被绕过领域层写过）`)
  }
  return status
}

function matchesAuthorizationRow(
  row: AuthorizationRecordRow,
  request: { tool: string; action: string; resource: string; paramDigest: string; now: number; stepId?: string | null; runId?: string | null },
): boolean {
  return matchesAuthorization({
    id: row.id,
    task_id: row.taskId,
    run_id: row.runId,
    tool: row.tool,
    action: row.action as AuthorizationRecord['action'],
    resource: row.resource,
    param_digest: row.paramDigest,
    scope: row.scope as AuthorizationRecord['scope'],
    granted_at: row.grantedAt,
    expires_at: row.expiresAt,
    used_at: row.usedAt,
    revoked_at: row.revokedAt,
    ...(row.note === null ? {} : { note: row.note }),
    step_id: row.stepId ?? null,
    uses_count: row.usesCount ?? 0,
  }, {
    ...request,
    action: request.action as AuthorizationRecord['action'],
  })
}

interface AuthorizationGap {
  decision: AgentDecisionRecordRow
  tool: string
  action: string
  resource: string
  paramDigest: string
  argv: string[]
  auditId: string | null
  stepId: string | null
  runId: string | null
}

/** 是否为「授权缺失」决策（payload.missing 含 authorization；不看字段完整性）。 */
function isAuthorizationDecision(decision: AgentDecisionRecordRow): boolean {
  const payload = decision.payload
  const missing = Array.isArray(payload.missing) ? payload.missing.map(String) : []
  return missing.includes('authorization')
}

/** 读一条「授权缺失」决策的可操作参数；缺字段 = 卡片不可操作（不构造半个授权）。 */
function authorizationGapOf(decision: AgentDecisionRecordRow): AuthorizationGap | null {
  const payload = decision.payload
  if (!isAuthorizationDecision(decision)) return null
  const tool = typeof payload.tool === 'string' ? payload.tool : null
  const action = typeof payload.action === 'string' ? payload.action : null
  const resource = typeof payload.resource === 'string' ? payload.resource : null
  const paramDigest = typeof payload.param_digest === 'string' ? payload.param_digest : null
  if (tool === null || action === null || resource === null || paramDigest === null) return null
  return {
    decision,
    tool,
    action,
    resource,
    paramDigest,
    argv: Array.isArray(payload.argv) ? payload.argv.map(String) : [tool],
    auditId: typeof payload.audit_id === 'string' ? payload.audit_id : null,
    stepId: typeof payload.step_id === 'string' && payload.step_id.length > 0 ? payload.step_id : null,
    runId: typeof payload.run_id === 'string' && payload.run_id.length > 0 ? payload.run_id : null,
  }
}

/** G19：把一条 PENDING_HUMAN 验证记录投影成可操作的核验卡数据（不构造第二条记录）。 */
function humanVerifierViewOf(record: VerifierResultRecord): {
  resultId: string
  stepId: string
  verifierType: string
  verifierVersion: string
  question: string
  acceptanceItems: string[]
  createdAt: number
} {
  const evidence = record.evidence !== null && typeof record.evidence === 'object' && !Array.isArray(record.evidence)
    ? (record.evidence as Record<string, unknown>)
    : {}
  const question = typeof evidence['question'] === 'string' ? evidence['question'] : ''
  const acceptance = Array.isArray(evidence['acceptance_items'])
    ? evidence['acceptance_items'].map(String).filter((item) => item.trim().length > 0)
    : []
  return {
    resultId: record.id,
    stepId: record.stepId,
    verifierType: record.verifierType,
    verifierVersion: String(record.verifierVersion ?? ''),
    question,
    acceptanceItems: acceptance,
    createdAt: record.createdAt,
  }
}

/** 记忆资产 scope 的读取上下文（global 永远可见；其他工作区默认不显示）。 */
export interface DecisionMemoryScope {
  memoryScopeId?: string | null
  workspaceId?: string | null
  taskType?: string | null
  taskId?: string | null
}

export interface DecisionCenterInput {
  tasks: readonly TaskRecord[]
  /** 不在 `tasks` 里、但被 OPEN 问题 / 授权决策关联的任务（真实 taskVersion 用）。 */
  relatedTasks?: readonly TaskRecord[]
  questions: readonly QuestionRecordRow[]
  /** 全部决策记录（只读；用于任务→会话映射，按 created_at 倒序传入时取最新）。 */
  decisions: readonly AgentDecisionRecordRow[]
  /** 授权缺口任务的历史授权（一次性匹配用；键 = taskId）。 */
  authorizationsByTask?: ReadonlyMap<string, readonly AuthorizationRecordRow[]>
  /** WAITING_HUMAN 任务的步骤（验收判定用；键 = taskId）。 */
  stepsByTask?: ReadonlyMap<string, readonly StepRecord[]>
  /** G19：全部验证结论（只投影 PENDING_HUMAN；用于 HUMAN 验证器待决卡）。 */
  verifierResults?: readonly VerifierResultRecord[]
  memoryAssets?: readonly MemoryAssetRecord[]
  memoryScope?: DecisionMemoryScope
  evidenceConflicts?: readonly EvidenceConflictRecord[]
  now: number
  /** 只返回该会话的条目（null 归属的条目不冒充任何会话；memory 条目不受会话过滤丢弃）。 */
  sessionId?: string
}

/**
 * 七类决策的**唯一折叠**（纯函数）。
 *
 * 输出按 kind 优先级 + 创建时间升序 + id 排序：同一固定输入在对话卡、看板、决策中心
 * 拿到逐字节一致的 items（三处一致性的可测基础）。
 */
export function buildDecisionCenter(input: DecisionCenterInput): DecisionCenterResponse {
  const now = input.now
  const openQuestions = input.questions.filter((question) => question.status.toUpperCase() === 'OPEN')
  const taskById = new Map(
    [...input.tasks, ...(input.relatedTasks ?? [])].map((task) => [task.id, task]),
  )

  // 任务 → 会话：优先领域决策记录；若无，按任务自身的 createdSessionId；最后按 task-<sessionId>[-<round>] 模式推导。
  const sessionByTask = new Map<string, string>()
  for (const decision of input.decisions) {
    if (decision.taskId === null || decision.sessionId === null) continue
    if (!sessionByTask.has(decision.taskId)) sessionByTask.set(decision.taskId, decision.sessionId)
  }
  const sessionOf = (taskId: string): string | null => {
    const fromDecision = sessionByTask.get(taskId)
    if (fromDecision) return fromDecision
    const task = taskById.get(taskId)
    if (task && 'createdSessionId' in task && typeof (task as any).createdSessionId === 'string' && (task as any).createdSessionId) {
      return (task as any).createdSessionId
    }
    if (taskId.startsWith('task-')) {
      const rest = taskId.slice(5)
      const lastDash = rest.lastIndexOf('-')
      if (lastDash > 0 && /^\d+$/.test(rest.slice(lastDash + 1))) {
        return rest.slice(0, lastDash)
      }
      return rest
    }
    return null
  }

  const blockingTaskIds = new Set(
    openQuestions.filter((question) => question.blocking).map((question) => question.taskId),
  )

  const items: DecisionItem[] = []

  // ① OPEN 问题
  for (const question of openQuestions) {
    const task = taskById.get(question.taskId)
    const taskVersion = task?.taskVersion ?? 0
    items.push({
      id: `question:${question.questionId}`,
      kind: 'question',
      taskId: question.taskId,
      sessionId: sessionOf(question.taskId),
      taskVersion,
      status: 'OPEN',
      createdAt: question.createdAt,
      summary: question.prompt,
      question: questionViewOf(question, {
        now,
        taskTitle: task?.title ?? question.taskId,
        taskVersion,
      }),
    })
  }

  // ② PLAN 待批准（与看板 pendingApprovals 同一判据）
  for (const task of input.tasks) {
    const status = taskStatusOf(task)
    if (task.interactionMode.toUpperCase() !== 'PLAN') continue
    if (status === 'COMPLETED' || status === 'CANCELLED' || status === 'CANCELLING') continue
    const card = taskCardOf(task, { hasBlockingQuestion: blockingTaskIds.has(task.id) })
    items.push({
      id: `plan:${task.id}`,
      kind: 'plan',
      taskId: task.id,
      sessionId: sessionOf(task.id),
      taskVersion: task.taskVersion,
      status: 'OPEN',
      createdAt: task.updatedAt,
      summary: `计划待批准：${task.title}`,
      plan: card,
    })
  }

  // ③ 待授权：每个任务只看**最新**一条授权缺口决策（与运行时 pendingAuthorization 同序；
  //    最新一条字段残缺 → 该任务按「无可操作缺口」处理，不回退到更旧决策）。
  const latestGapByTask = new Map<string, AuthorizationGap>()
  const latestAuthSeen = new Set<string>()
  for (const decision of input.decisions) {
    if (decision.taskId === null) continue
    if (decision.kind !== 'BLOCK' || decision.outcome !== 'accepted') continue
    if (!isAuthorizationDecision(decision)) continue
    if (latestAuthSeen.has(decision.taskId)) continue
    latestAuthSeen.add(decision.taskId)
    const gap = authorizationGapOf(decision)
    if (gap !== null) latestGapByTask.set(decision.taskId, gap)
  }
  const pendingAuthorizationTasks = new Set<string>()
  for (const [taskId, gap] of latestGapByTask) {
    const task = taskById.get(taskId)
    if (task === undefined) continue
    // 运行时的 pendingAuthorization 只在 WAITING_HUMAN 任务上成立（授权缺口由等待点承载）。
    if (taskStatusOf(task) !== 'WAITING_HUMAN') continue
    const historical = input.authorizationsByTask?.get(taskId) ?? []
    const matched = historical.some((row) => matchesAuthorizationRow(row, {
      tool: gap.tool,
      action: gap.action,
      resource: gap.resource,
      paramDigest: gap.paramDigest,
      now,
      stepId: gap.stepId,
      runId: gap.runId,
    }))
    if (matched) continue
    pendingAuthorizationTasks.add(taskId)
    const prompt = gap.argv.join(' ').trim()
    items.push({
      id: `authorization:${gap.decision.decisionId}`,
      kind: 'authorization',
      taskId,
      sessionId: gap.decision.sessionId ?? sessionOf(taskId),
      taskVersion: task.taskVersion,
      status: 'OPEN',
      createdAt: gap.decision.createdAt,
      summary: prompt.length === 0
        ? `需要授权：${gap.tool} / ${gap.action}（资源 ${gap.resource}）`
        : `需要授权：${prompt}（资源 ${gap.resource}）`,
      authorization: {
        tool: gap.tool,
        action: gap.action,
        resource: gap.resource,
        paramDigest: gap.paramDigest,
        argv: gap.argv,
        auditId: gap.auditId,
      },
    })
  }

  // ④ 人工验收 / ④b HUMAN 验证器待决 / ⑤ 通用暂停：
  //    同一个 WAITING_HUMAN 等待点只给一个入口（验证器待决优先，其次人工验收，最后通用暂停）。
  const humanVerifierTaskIds = new Set<string>()
  for (const result of input.verifierResults ?? []) {
    if (result.status.toUpperCase() !== 'PENDING_HUMAN') continue
    const task = taskById.get(result.taskId)
    if (task === undefined || taskStatusOf(task) !== 'WAITING_HUMAN') continue
    humanVerifierTaskIds.add(task.id)
    const humanVerifier = humanVerifierViewOf(result)
    items.push({
      id: `human-verifier:${result.id}`,
      kind: 'verification',
      taskId: task.id,
      sessionId: sessionOf(task.id),
      taskVersion: task.taskVersion,
      status: 'OPEN',
      createdAt: result.createdAt,
      summary: `等待人工核验：${humanVerifier.question.length === 0 ? task.title : humanVerifier.question}`,
      stepIds: [result.stepId],
      humanVerifier,
    })
  }

  for (const task of input.tasks) {
    if (taskStatusOf(task) !== 'WAITING_HUMAN') continue
    if (humanVerifierTaskIds.has(task.id)) continue
    const steps = input.stepsByTask?.get(task.id) ?? []
    const humanSteps = steps.filter(
      (step) => step.status.toUpperCase() === 'WAITING_HUMAN' && step.humanPrompt !== null,
    )
    if (humanSteps.length > 0) {
      const stepIds = humanSteps.map((step) => step.id)
      items.push({
        id: `verification:${task.id}`,
        kind: 'verification',
        taskId: task.id,
        sessionId: sessionOf(task.id),
        taskVersion: task.taskVersion,
        status: 'OPEN',
        createdAt: Math.max(...humanSteps.map((step) => step.updatedAt)),
        summary: `等待人工验收：${task.title}（${stepIds.length} 个步骤）`,
        stepIds,
      })
      continue
    }
    if (blockingTaskIds.has(task.id)) continue
    if (pendingAuthorizationTasks.has(task.id)) continue
    items.push({
      id: `paused:${task.id}`,
      kind: 'paused',
      taskId: task.id,
      sessionId: sessionOf(task.id),
      taskVersion: task.taskVersion,
      status: 'OPEN',
      createdAt: task.updatedAt,
      summary: `任务已暂停：${task.title}（通用等待点）`,
    })
  }

  // ⑥ 记忆待决：DRAFT / SUSPECT 为 OPEN；ACTIVE / DISABLED / REJECTED / RETIRED 不冒充待决。
  //    稳定 id = `memory:<assetId>`，taskId=null，sessionId=null，不写 agent_decisions。
  const memoryScope = input.memoryScope ?? {}
  for (const asset of input.memoryAssets ?? []) {
    const state = asset.state.toUpperCase()
    if (state !== 'DRAFT' && state !== 'SUSPECT') continue
    let inScope = false
    try {
      inScope = ruleScopeMatches(asset.scope, memoryScope.memoryScopeId ?? null, {
        workspaceId: memoryScope.workspaceId ?? null,
        taskType: memoryScope.taskType ?? null,
        taskId: memoryScope.taskId ?? null,
      })
    } catch {
      // 库内 scope 不可信：不把整张决策中心 / 看板打崩；该资产按不可见处理。
      inScope = false
    }
    if (!inScope) continue
    const requirement = ruleTextOf(asset.assetKind, asset.content)
    items.push({
      id: `memory:${asset.assetId}`,
      kind: 'memory',
      taskId: null,
      sessionId: null,
      taskVersion: 0,
      status: 'OPEN',
      createdAt: asset.updatedAt,
      summary: requirement ?? `记忆${state === 'DRAFT' ? '草案' : '反例'}：${asset.assetId}`,
      assetId: asset.assetId,
      assetVersion: asset.version,
      scope: asset.scope,
      assetKind: asset.assetKind,
      assetState: state === 'SUSPECT' ? 'SUSPECT' : 'DRAFT',
    })
  }

  //    稳定 id = `evidence:<conflictId>`；taskId 必填，sessionId 按任务决策记录推导（推不出为 null）。
  for (const conflict of input.evidenceConflicts ?? []) {
    if (conflict.status.toUpperCase() !== 'OPEN') continue
    const task = taskById.get(conflict.taskId)
    items.push({
      id: `evidence:${conflict.conflictId}`,
      kind: 'evidence',
      taskId: conflict.taskId,
      sessionId: sessionOf(conflict.taskId),
      taskVersion: task?.taskVersion ?? 0,
      status: 'OPEN',
      createdAt: conflict.createdAt,
      summary: `来源冲突：${conflict.claim}`,
      evidenceConflict: {
        conflictId: conflict.conflictId,
        taskId: conflict.taskId,
        runId: conflict.runId,
        claim: conflict.claim,
        sourceRefs: [...conflict.sourceRefs],
        differences: [...conflict.differences],
        verificationAttempted: [...conflict.verificationAttempted],
        decisionImpact: conflict.decisionImpact,
        recommendedAction: conflict.recommendedAction,
        status: conflict.status,
        resolutionRef: conflict.resolutionRef,
        createdAt: conflict.createdAt,
        resolvedAt: conflict.resolvedAt,
      },
    })
  }

  const filtered = input.sessionId === undefined
    ? items
    : items.filter((item) => item.kind === 'memory' || item.sessionId === input.sessionId)

  filtered.sort((left, right) =>
    KIND_ORDER[left.kind] - KIND_ORDER[right.kind]
    || left.createdAt - right.createdAt
    || left.id.localeCompare(right.id))

  return { generatedAt: now, items: filtered, counts: countDecisions(filtered) }
}

/**
 * 从库读出聚合输入并折叠（`bus/decisionCenter` 的实现体；注册点由集成者接线）。
 *
 * 只按需补查：授权历史只查有缺口任务；步骤只查 WAITING_HUMAN 任务。
 * 这不是「第二个事实源」——查询结果只是同一批领域行的投影输入。
 */
export function readDecisionCenter(
  store: EngineStore,
  options: { sessionId?: string; now?: number; taskLimit?: number; memoryScope?: DecisionMemoryScope } = {},
): DecisionCenterResponse {
  const now = options.now ?? Date.now()
  const tasks = listTaskRecords(store, options.taskLimit ?? DECISION_TASK_LIMIT)
  const questions = listQuestionRecords(store, { status: 'OPEN', limit: DECISION_QUESTION_LIMIT })
  const decisions = listAgentDecisionRecords(store, { limit: DECISION_RECORD_LIMIT, order: 'desc' })
  const memoryAssets = listMemoryAssetRecords(store, { limit: 10_000 })
  const evidenceConflicts: EvidenceConflictRecord[] = listEvidenceConflictRecords(store, {
    statuses: ['OPEN'],
    limit: DECISION_EVIDENCE_LIMIT,
  })

  const listedTaskIds = new Set(tasks.map((task) => task.id))
  const relatedTaskIds = new Set<string>()
  for (const conflict of evidenceConflicts) {
    if (!listedTaskIds.has(conflict.taskId)) relatedTaskIds.add(conflict.taskId)
  }
  for (const question of questions) {
    if (!listedTaskIds.has(question.taskId)) relatedTaskIds.add(question.taskId)
  }
  for (const decision of decisions) {
    if (decision.taskId !== null && !listedTaskIds.has(decision.taskId)
      && decision.kind === 'BLOCK' && decision.outcome === 'accepted') {
      relatedTaskIds.add(decision.taskId)
    }
  }
  const relatedTasks = [...relatedTaskIds]
    .map((taskId) => getTaskRecord(store, taskId))
    .filter((task): task is TaskRecord => task !== undefined)

  const waitingTaskIds = [...tasks]
    .filter((task) => task.status.toUpperCase() === 'WAITING_HUMAN')
    .map((task) => task.id)
  const stepsByTask = new Map(waitingTaskIds.map((taskId) => [taskId, listStepRecords(store, taskId)]))
  // G19：HUMAN 验证器待决（只取 PENDING_HUMAN；同一任务多条各是一张独立核验卡）。
  const verifierResults = listVerifierResultRecords(store, { limit: 10_000 })
    .filter((result) => result.status.toUpperCase() === 'PENDING_HUMAN' && waitingTaskIds.includes(result.taskId))

  // 授权历史只查「最新一条 accepted BLOCK 授权缺口决策」的任务（避免全表扫描）。
  const authorizationCandidateIds = new Set<string>()
  const latestAuthSeen = new Set<string>()
  for (const decision of decisions) {
    if (decision.taskId === null || latestAuthSeen.has(decision.taskId)) continue
    if (decision.kind !== 'BLOCK' || decision.outcome !== 'accepted') continue
    if (!isAuthorizationDecision(decision)) continue
    latestAuthSeen.add(decision.taskId)
    if (authorizationGapOf(decision) !== null) authorizationCandidateIds.add(decision.taskId)
  }
  const authorizationsByTask = new Map(
    [...authorizationCandidateIds].map((taskId) => [taskId, listAuthorizationRecords(store, { taskId })]),
  )

  return buildDecisionCenter({
    tasks,
    relatedTasks,
    questions,
    decisions,
    authorizationsByTask,
    stepsByTask,
    verifierResults,
    memoryAssets,
    evidenceConflicts,
    ...(options.memoryScope === undefined ? {} : { memoryScope: options.memoryScope }),
    now,
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
  })
}
