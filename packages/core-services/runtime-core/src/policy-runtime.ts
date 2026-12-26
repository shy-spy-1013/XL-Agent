import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  activeSuggestions,
  decisionPayload,
  decisionPlanVersion,
  decisionStepId,
  type AgentDecisionProposal,
  type AgentDecisionRecord,
  type AgentDecisionKind,
  type ModelBeliefProposal,
  type PolicySuggestion,
  type WorkingStateEvidenceRecord,
  type WorkingStateProjection,
  type WorkingStateRecords,
} from '@personal/agent-policy'
import { asGuardrailConfig, evaluateTaskCircuit } from '@personal/guardrails'
import {
  getContractRecord,
  listAgentDecisionRecords,
  listAuditRecords,
  listAuthorizationRecords,
  listQuestionRecords,
  listWorkingStateSnapshotRecords,
  deleteSessionSettingRecord,
  setSessionSettingRecord,
  getSessionSettingRecord,
  insertAgentDecisionRecord,
  insertWorkingStateSnapshotRecord,
  updateAgentDecisionOutcome,
  type AgentDecisionRecordRow,
  type EngineStore,
  type TaskRecord,
} from '@personal/persistence'
import type { TaskDomain } from '@personal/task-domain'
import {
  buildRunRouteSnapshot,
  parseRunRouteSnapshot,
  serializeRunRouteSnapshot,
  type RunRouteEndpoint,
  type RunRouteSnapshot,
} from './model-run-route.ts'


// ───────────────────────── 决策账本 ─────────────────────────

export interface DecisionRecordInput {
  proposal: AgentDecisionProposal
  taskId: string | null
  sessionId: string | null
  turnId: string | null
  now: number
  /** 额外审计字段（policy_id / audit_id / action 等），与 proposal 一起进 payload。 */
  extra?: Record<string, unknown>
}

/** 决策账本：插入提议 → 领域命令 → 回填结局。所有方法都只碰 `agent_decisions`。 */
export class DecisionLedger {
  private readonly store: EngineStore
  private readonly now: () => number

  constructor(store: EngineStore, now: () => number) {
    this.store = store
    this.now = now
  }

  /**
   * 落一条提议（默认 outcome=proposed）。**旁路审计**：调用方对异常做 best-effort 处理，
   * 决策记录失败不得改变执行语义（「决策记录不是新闸门」）。
   */
  propose(input: DecisionRecordInput): string {
    const decisionId = `decision-${randomUUID()}`
    const payload = { ...decisionPayload(input.proposal), ...(input.extra ?? {}) }
    insertAgentDecisionRecord(this.store, {
      decisionId,
      kind: input.proposal.kind,
      payload,
      planVersion: decisionPlanVersion(input.proposal),
      stepId: decisionStepId(input.proposal),
      turnId: input.turnId,
      taskId: input.taskId,
      sessionId: input.sessionId,
      createdAt: input.now,
      outcome: 'proposed',
      outcomeRef: null,
    })
    return decisionId
  }

  /** 回填结局；找不到行返回 false（调用方自行决定是否记 warning，不抛）。 */
  resolve(decisionId: string | null, outcome: 'accepted' | 'rejected' | 'superseded', outcomeRef: string | null): boolean {
    if (decisionId === null) return false
    return updateAgentDecisionOutcome(this.store, decisionId, outcome, outcomeRef)
  }

  list(filter: { taskId?: string; sessionId?: string; kind?: AgentDecisionKind; limit?: number } = {}): AgentDecisionRecord[] {
    return listAgentDecisionRecords(this.store, filter).map(toDecisionRecord)
  }
}

function toDecisionRecord(row: AgentDecisionRecordRow): AgentDecisionRecord {
  return {
    decisionId: row.decisionId,
    kind: row.kind as AgentDecisionKind,
    payload: row.payload,
    planVersion: row.planVersion,
    stepId: row.stepId,
    turnId: row.turnId,
    taskId: row.taskId,
    sessionId: row.sessionId,
    createdAt: row.createdAt,
    outcome: row.outcome as AgentDecisionRecord['outcome'],
    outcomeRef: row.outcomeRef,
  }
}

// ───────────────────────── WorkingState 记录收集 ─────────────────────────

export interface WorkingStateCollectInput {
  domain: TaskDomain
  store: EngineStore
  task: TaskRecord | null
  runId: string | null
  /**
   * N2：可注入的资源归一化函数（缺省 realpath 口径）。
   * 测试用它断言「每个去重资源只归一一次」，生产行为不变。
   */
  canonicalizeResource?: (resource: string) => string
}

/** 把确定性记录读成纯投影的输入；任何一项缺失都按「不存在」处理，不编造。 */
export function collectWorkingStateRecords(input: WorkingStateCollectInput): WorkingStateRecords {
  const { domain, store, task } = input
  if (task === null) {
    return {
      task: null,
      contract: null,
      steps: [],
      runs: [],
      toolCalls: [],
      evidence: [],
      failures: [],
      questions: [],
      checkpoints: [],
      pendingAuthorizations: [],
      budget: { tokensUsed: 0, tokenLimit: null, state: 'OK' },
    }
  }

  const contractRecord = getContractRecord(store, task.id, task.contractVersion)
  const contractContent = contractRecord?.content as
    | { goal?: unknown; deliverables?: unknown; constraints?: unknown; acceptance?: unknown }
    | undefined
  const asTextArray = (value: unknown): string[] =>
    Array.isArray(value) ? value.map((item) => String(item)) : []

  const steps = domain.getSteps(task.id).map((step) => ({
    id: step.id,
    title: step.title,
    status: step.status,
    ordinal: step.ordinal,
    dependsOn: [...step.dependsOn],
    optional: step.optional,
    implicit: step.implicit,
  }))
  const runs = domain.getRuns(task.id).map((run) => ({
    id: run.id,
    status: run.status,
    stepId: run.stepId,
    attempt: run.attempt,
  }))
  const toolCalls = runs.flatMap((run) =>
    domain.getToolCalls(run.id).map((call) => ({
      id: call.id,
      name: call.name,
      status: call.status,
      runId: call.runId,
      createdAt: call.createdAt,
    })),
  )
  const verifierEvidence: WorkingStateEvidenceRecord[] = domain
    .getVerifierResults({ taskId: task.id, limit: 100 })
    .map((result) => ({
      id: `verifier:${result.id}`,
      kind: 'VERIFIER',
      status: result.status,
      createdAt: result.createdAt,
      ...(result.stepId.length === 0 ? {} : { ref: `step=${result.stepId}` }),
    }))
  const checkpointEvidence: WorkingStateEvidenceRecord[] = domain.getCheckpoints(task.id).map((checkpoint) => ({
    id: `checkpoint:${checkpoint.id}`,
    kind: 'CHECKPOINT',
    status: 'RECORDED',
    createdAt: checkpoint.createdAt,
    ...(checkpoint.note === null ? {} : { ref: checkpoint.note }),
  }))
  const auditEvidence: WorkingStateEvidenceRecord[] = listAuditRecords(store, { taskId: task.id, limit: 50 }).map((row) => ({
    id: `audit:${row.id}`,
    kind: 'AUDIT',
    status: row.verdict,
    createdAt: row.createdAt,
    ...(row.argv.length === 0 ? {} : { ref: row.argv.join(' ') }),
  }))
  const failures = domain.getFailureRecords({ taskId: task.id, limit: 20 }).map((failure) => ({
    id: failure.id,
    category: failure.category,
    changeNote: failure.changeNote,
    stepId: failure.stepId,
    createdAt: failure.createdAt,
  }))
  const questions = listQuestionRecords(store, { taskId: task.id, limit: 100 }).map((question) => ({
    id: question.questionId,
    status: question.status,
    blocking: question.blocking,
    prompt: question.prompt,
  }))

  const usage = domain.getUsageLedgerSums(task.id)
  const config = asGuardrailConfig(domain.getEffectiveGuardrailConfig(task.id).content)
  const threshold = config.thresholds.task_token_max
  const circuit = evaluateTaskCircuit({ taskTokens: usage.totalTokens, config })

  return {
    task: {
      id: task.id,
      status: task.status,
      planVersion: task.planVersion,
      contractVersion: task.contractVersion,
      interactionMode: task.interactionMode,
    },
    contract: contractRecord === undefined
      ? null
      : {
          goal: typeof contractContent?.goal === 'string' ? contractContent.goal : '',
          deliverables: asTextArray(contractContent?.deliverables),
          constraints: asTextArray(contractContent?.constraints),
          acceptance: asTextArray(contractContent?.acceptance),
        },
    steps,
    runs,
    toolCalls,
    evidence: [...verifierEvidence, ...auditEvidence, ...checkpointEvidence],
    failures,
    questions,
    checkpoints: domain.getCheckpoints(task.id).map((checkpoint) => ({
      id: checkpoint.id,
      note: checkpoint.note ?? '',
      createdAt: checkpoint.createdAt,
    })),
    pendingAuthorizations: collectPendingAuthorizations(
      store,
      task.id,
      input.canonicalizeResource ?? canonicalAuthorizationResource,
    ),
    budget: {
      tokensUsed: usage.totalTokens,
      tokenLimit: threshold > 0 ? threshold : null,
      state: circuit.break ? 'EXCEEDED' : 'OK',
    },
  }
}

/**
 * 授权缺失的确定性来源：最近一条 `BLOCK`（missing 含 authorization）之后，
 * 没有同工具 / 动作的授权记录 → 仍未授权。**不猜「模型以为需要授权」**。
 */
function collectPendingAuthorizations(
  store: EngineStore,
  taskId: string,
  canonicalize: (resource: string) => string,
): Array<{ tool: string; action: string; resource: string; paramDigest?: string }> {
  const blocks = listAgentDecisionRecords(store, { taskId, kind: 'BLOCK', limit: 200 })
  const grants = listAuthorizationRecords(store, { taskId, limit: 200 })
  /**
   * N2：进入循环前先把资源路径归一一次（Map 缓存）——去重后每个 raw 字符串只 realpath 一次，
   * 不再对 50×50 的每个组合重复 syscall。空资源不归一（保持原语义）。
   */
  const canonicalCache = new Map<string, string>()
  const canonicalOf = (resource: string): string => {
    if (resource.length === 0) return ''
    const cached = canonicalCache.get(resource)
    if (cached !== undefined) return cached
    const canonical = canonicalize(resource)
    canonicalCache.set(resource, canonical)
    return canonical
  }
  const grantIndex = grants.map((grant) => ({ grant, canonical: canonicalOf(grant.resource) }))
  const pending: Array<{ tool: string; action: string; resource: string; paramDigest?: string }> = []
  for (const block of blocks) {
    const missing = Array.isArray(block.payload.missing) ? block.payload.missing.map((item) => String(item)) : []
    if (!missing.includes('authorization')) continue
    const tool = typeof block.payload.tool === 'string' ? block.payload.tool : ''
    const action = typeof block.payload.action === 'string' ? block.payload.action : ''
    const resource = typeof block.payload.resource === 'string' ? block.payload.resource : ''
    const paramDigest = typeof block.payload.param_digest === 'string' && block.payload.param_digest.length > 0
      ? block.payload.param_digest
      : undefined
    if (tool.length === 0) continue
    const canonicalResource = canonicalOf(resource)
    const granted = grantIndex.some(({ grant, canonical }) =>
      grant.tool === tool
      && (action.length === 0 || grant.action === action)
      && (resource.length === 0 || canonical === canonicalResource)
      // P3-7：有参数摘要时必须逐字匹配；否则同工具同资源但不同参数会被误判为「已授权」。
      && (paramDigest === undefined || grant.paramDigest === paramDigest)
      && grant.revokedAt === null
      && grant.grantedAt >= block.createdAt)
    if (granted) continue
    pending.push({
      tool,
      action,
      resource,
      ...(paramDigest === undefined ? {} : { paramDigest }),
    })
  }
  return pending
}

/**
 * P3-7：授权资源路径归一（`/var` 与 `/private/var` 是同一目录）。
 * 存在的路径用 realpath；不存在的路径用「最近存在祖先的 realpath + 余下段」。
 */
function canonicalAuthorizationResource(resource: string): string {
  if (resource.length === 0) return ''
  try {
    return resolve(realpathSync(resource))
  } catch {
    // 路径不存在：逐级向上找存在祖先（最多 6 层），避免整条路径原样比较造成假缺口。
    let current = resolve(resource)
    const tail: string[] = []
    for (let depth = 0; depth < 6; depth += 1) {
      const parent = dirname(current)
      tail.unshift(current.slice(parent.length).replace(/^\//u, ''))
      current = parent
      if (existsSync(current)) {
        try {
          return resolve(realpathSync(current), ...tail.reverse())
        } catch {
          return resolve(current, ...tail)
        }
      }
      if (current === dirname(current)) break
    }
    return resolve(resource)
  }
}

// ───────────────────────── 模型 beliefs 提议解析 ─────────────────────────

export const BELIEF_BLOCK_TAG = 'working-state-beliefs'

export interface BeliefParseResult {
  proposal: ModelBeliefProposal | null
  error?: string
}

/**
 * 从助手消息里解析**显式**的 beliefs 提议块：
 *
 * ```text
 * <working-state-beliefs>{"progress_summary":"…","unknowns":["…"],
 *   "suggested_next_actions":["…"],"based_on":["audit:…"]}</working-state-beliefs>
 * ```
 *
 * 为什么用显式块而不是猜正文：判断必须可溯源（generated_run_id / based_on），
 * 自由文本无法可靠区分「事实陈述」与「模型判断」。`generated_run_id` 由运行时补
 * （模型不需要知道内部 id），其余字段必须由模型给。
 */
export function parseBeliefBlock(text: string, generatedRunId: string | null): BeliefParseResult {
  const pattern = new RegExp(`<${BELIEF_BLOCK_TAG}>([\\s\\S]*?)</${BELIEF_BLOCK_TAG}>`, 'u')
  const match = pattern.exec(text)
  if (match === null) return { proposal: null }
  let parsed: unknown
  try {
    parsed = JSON.parse(match[1] ?? '') as unknown
  } catch (error) {
    return { proposal: null, error: `beliefs 块不是合法 JSON：${error instanceof Error ? error.message : String(error)}` }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { proposal: null, error: 'beliefs 块必须是 JSON 对象' }
  }
  const raw = parsed as Record<string, unknown>
  const textArray = (value: unknown): string[] | undefined =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined
  const proposal: ModelBeliefProposal = {
    ...(generatedRunId === null ? {} : { generated_run_id: generatedRunId }),
    ...(raw.generated_run_id === undefined ? {} : { generated_run_id: String(raw.generated_run_id) }),
    ...(raw.based_on === undefined ? {} : { based_on: textArray(raw.based_on) ?? [] }),
    ...(raw.progress_summary === undefined ? {} : { progress_summary: String(raw.progress_summary) }),
    ...(raw.unknowns === undefined ? {} : { unknowns: textArray(raw.unknowns) ?? [] }),
    ...(raw.suggested_next_actions === undefined
      ? {}
      : { suggested_next_actions: textArray(raw.suggested_next_actions) ?? [] }),
  }
  return { proposal }
}

// ───────────────────────── 上下文渲染素材 ─────────────────────────

/** 当前步骤证据的可读行（验证器结论 + 最近执行 + 检查点；按时间倒序取前几条）。 */
export function renderEvidenceLines(records: WorkingStateRecords): string[] {
  const lines: string[] = []
  const verifiers = records.evidence.filter((item) => item.kind === 'VERIFIER').slice(0, 3)
  for (const item of verifiers) lines.push(`验证器 ${item.status}：${item.id}`)
  const audits = records.evidence.filter((item) => item.kind === 'AUDIT').slice(0, 3)
  for (const item of audits) {
    if (item.status === 'EXECUTED') lines.push(`执行：${item.ref ?? item.id}`)
    else lines.push(`执行被拒（${item.status}）：${item.ref ?? item.id}`)
  }
  const checkpoints = records.evidence.filter((item) => item.kind === 'CHECKPOINT').slice(0, 2)
  for (const item of checkpoints) lines.push(`检查点：${item.ref ?? item.id}`)
  return lines
}

/** 最近失败的可读行（分类 + 相对上次改了什么）。 */
export function renderFailureLines(records: WorkingStateRecords): string[] {
  return records.failures.slice(0, 3).map((failure) => `${failure.category}：${failure.changeNote}`)
}

// ───────────────────────── WorkingState 快照与建议 ─────────────────────────

export function persistWorkingStateSnapshot(
  store: EngineStore,
  input: {
    state: WorkingStateProjection
    turnId: string | null
    now: number
    newlyStale?: Array<{ suggestionId: string; reason: string }>
    /** beliefs 提议被丢弃的原因（显式块无效时留痕，避免「静默消失」）。 */
    beliefRejections?: string[]
  },
): void {
  insertWorkingStateSnapshotRecord(store, {
    snapshotId: `ws-${randomUUID()}`,
    taskId: input.state.task_id,
    runId: input.state.run_id ?? null,
    turnId: input.turnId,
    stateVersion: input.state.state_version,
    factual: input.state.factual as unknown as Record<string, unknown>,
    beliefs: {
      ...(input.state.beliefs as unknown as Record<string, unknown>),
      ...(input.beliefRejections === undefined || input.beliefRejections.length === 0
        ? {}
        : { rejected_proposals: [...input.beliefRejections] }),
    },
    suggestions: input.state.suggested_next_actions as unknown as unknown[],
    staleSuggestionIds: (input.newlyStale ?? []).map((item) => item.suggestionId),
    createdAt: input.now,
  })
}

/**
 * 跨 Session 认领后续做的**时效处理**（冻结契约 §3.4）。
 *
 * 旧 beliefs / SuggestedNextActions 不再直接继承：复制最新快照到一条新投影，
 * 以 `SESSION_CLAIMED` 显式标 STALE 并保留原内容（溯源不丢）。随后运行时从权威事实
 * 重新投影当前视图——旧会话的「我以为到哪了」不会变成新 holder 的「事实」。
 */
export function markWorkingStateClaimedStale(
  store: EngineStore,
  taskId: string,
  now = Date.now(),
): { marked: boolean; staleSuggestionIds: string[] } {
  const latest = listWorkingStateSnapshotRecords(store, { taskId, limit: 1 }).at(0)
  if (latest === undefined) return { marked: false, staleSuggestionIds: [] }
  const suggestions = latest.suggestions.map((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return item
    const record = item as Record<string, unknown>
    return { ...record, status: 'STALE', stale_reason: 'SESSION_CLAIMED' }
  })
  const staleIds = suggestions.flatMap((item) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) return []
    const id = (item as Record<string, unknown>).suggestion_id
    return typeof id === 'string' ? [id] : []
  })
  insertWorkingStateSnapshotRecord(store, {
    snapshotId: `ws-${randomUUID()}`,
    taskId,
    runId: null,
    turnId: null,
    stateVersion: latest.stateVersion + 1,
    factual: latest.factual,
    beliefs: { ...latest.beliefs, stale: true, stale_reason: 'SESSION_CLAIMED', claimed_session_marker: true },
    suggestions,
    staleSuggestionIds: [...new Set([...latest.staleSuggestionIds, ...staleIds])],
    createdAt: now,
  })
  return { marked: true, staleSuggestionIds: staleIds }
}

/** 当前视图里仍有效的建议 id（新决策出现时用来标 SUPERSEDED）。 */
export function activeSuggestionIds(state: WorkingStateProjection | null): string[] {
  if (state === null) return []
  return activeSuggestions(state).map((suggestion) => suggestion.suggestion_id)
}

/** 策略建议 → 纯库输入（补上策略 id 依据）。 */
export function policySuggestionsOf(
  suggestions: Array<{ text: string; based_on: string[] }>,
  policyId: string,
): PolicySuggestion[] {
  return suggestions.map((suggestion) => ({
    text: suggestion.text,
    based_on: suggestion.based_on.length === 0 ? [`policy:${policyId}`] : suggestion.based_on,
  }))
}

export function listDecisionRecords(store: EngineStore, filter: { taskId?: string; sessionId?: string; limit?: number } = {}): AgentDecisionRecordRow[] {
  return listAgentDecisionRecords(store, filter)
}

export function listWorkingStateSnapshots(store: EngineStore, taskId: string, limit = 50): ReturnType<typeof listWorkingStateSnapshotRecords> {
  return listWorkingStateSnapshotRecords(store, { taskId, limit })
}

// ───────────────────────── 会话级自主权持久化 ─────────────────────────

export const AUTONOMY_SETTING_KEY = 'autonomy_policy'
/** Run 档位快照的会话设置键前缀（P2-2：不升 schema，复用 session_settings）。 */
export const RUN_POLICY_SETTING_PREFIX = 'run_policy:'
export const WORKSPACE_BINDING_SETTING_KEY = 'workspace_binding'
export const RUN_ROUTE_SETTING_PREFIX = 'run_route:'
export const MODEL_SELECTION_SETTING_KEY = 'model_selection'
export const PENDING_ESCALATION_SETTING_KEY = 'pending_policy_escalation'

/** 脏值的 warn 只打一次（避免每轮刷屏）；返回值仍按「读不到」处理。 */
let warnedDirtySessionSetting = false
function warnDirtySessionSetting(key: string, error: unknown): void {
  if (warnedDirtySessionSetting) return
  warnedDirtySessionSetting = true
  process.stderr.write(
    `[wp22] session_settings.${key} 解析失败，按默认值处理：${error instanceof Error ? error.message : String(error)}\n`,
  )
}

export function persistSessionAutonomy(store: EngineStore, sessionId: string, level: string, now: number): void {
  setSessionSettingRecord(store, { sessionId, key: AUTONOMY_SETTING_KEY, value: { level }, now })
}


export interface StoredWorkspaceBinding {
  workspaceId: string
  boundAt: number
}

/**
 * 写绑定并返回落库后的值。绑定与 `/use` 的内存态由调用方在同一语义下更新
 * （先写库、成功后再改内存，避免「内存已绑定、重启又回来」的假象）。
 */
export function persistWorkspaceBinding(
  store: EngineStore,
  input: { sessionId: string; workspaceId: string; now?: number },
): StoredWorkspaceBinding {
  const boundAt = input.now ?? Date.now()
  const value: StoredWorkspaceBinding = { workspaceId: input.workspaceId, boundAt }
  setSessionSettingRecord(store, {
    sessionId: input.sessionId,
    key: WORKSPACE_BINDING_SETTING_KEY,
    value,
    now: boundAt,
  })
  return value
}

/**
 * 读绑定。脏值 / 半截写入按「读不到」处理（与 autonomy / model_selection 同一口径），
 * 不让一条坏设置把整个会话状态创建打挂。
 */
export function readWorkspaceBinding(store: EngineStore, sessionId: string): StoredWorkspaceBinding | null {
  try {
    const stored = getSessionSettingRecord(store, sessionId, WORKSPACE_BINDING_SETTING_KEY)
    if (stored === undefined) return null
    const raw = stored.value
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
    const record = raw as Record<string, unknown>
    if (typeof record.workspaceId !== 'string' || record.workspaceId.length === 0) return null
    if (typeof record.boundAt !== 'number' || !Number.isFinite(record.boundAt)) return null
    return { workspaceId: record.workspaceId, boundAt: record.boundAt }
  } catch (error) {
    // 脏值 / 半截写入不把会话状态创建打挂，但也不静默：与 autonomy / model_selection 同一 warn 口径。
    warnDirtySessionSetting(WORKSPACE_BINDING_SETTING_KEY, error)
    return null
  }
}

/** 解绑：删除键（不是写 null），重启后读回仍是未绑定。 */
export function clearWorkspaceBinding(store: EngineStore, sessionId: string): void {
  deleteSessionSettingRecord(store, sessionId, WORKSPACE_BINDING_SETTING_KEY)
}

export function readSessionAutonomy(store: EngineStore, sessionId: string): string | null {
  try {
    const stored = getSessionSettingRecord(store, sessionId, AUTONOMY_SETTING_KEY)
    if (stored === undefined) return null
    if (stored.value !== null && typeof stored.value === 'object' && !Array.isArray(stored.value)) {
      const level = (stored.value as { level?: unknown }).level
      return typeof level === 'string' ? level : null
    }
    return typeof stored.value === 'string' ? stored.value : null
  } catch (error) {
    // P3-5：脏值（手改库 / 半截写入）不把整个运行时打挂——回落默认档并 warn 一次。
    warnDirtySessionSetting(AUTONOMY_SETTING_KEY, error)
    return null
  }
}

/** Run 启动时固化档位（键 `run_policy:<run_id>`；重启接管同 Run 时读回）。 */
export function persistRunPolicy(
  store: EngineStore,
  input: { sessionId: string; runId: string; level: string; now: number },
): void {
  setSessionSettingRecord(store, {
    sessionId: input.sessionId,
    key: `${RUN_POLICY_SETTING_PREFIX}${input.runId}`,
    value: { level: input.level },
    now: input.now,
  })
}

export function readRunPolicy(store: EngineStore, sessionId: string, runId: string): string | null {
  const key = `${RUN_POLICY_SETTING_PREFIX}${runId}`
  try {
    const stored = getSessionSettingRecord(store, sessionId, key)
    if (stored === undefined) return null
    if (stored.value !== null && typeof stored.value === 'object' && !Array.isArray(stored.value)) {
      const level = (stored.value as { level?: unknown }).level
      return typeof level === 'string' ? level : null
    }
    return typeof stored.value === 'string' ? stored.value : null
  } catch (error) {
    warnDirtySessionSetting(key, error)
    return null
  }
}

export function persistRunRoute(
  store: EngineStore,
  input: {
    sessionId: string
    runId: string
    route: { routeId: string; provider: string; model: string; reasoningEffort?: string }
    /** Run 启动时冻结的端点层（凭证只记引用名）。 */
    endpoint?: RunRouteEndpoint | null
    now: number
  },
): void {
  const snapshot = buildRunRouteSnapshot({
    route: input.route,
    ...(input.endpoint === undefined ? {} : { endpoint: input.endpoint }),
  })
  setSessionSettingRecord(store, {
    sessionId: input.sessionId,
    key: `${RUN_ROUTE_SETTING_PREFIX}${input.runId}`,
    value: serializeRunRouteSnapshot(snapshot),
    now: input.now,
  })
}

export function persistPendingEscalation(
  store: EngineStore,
  input: { sessionId: string; pending: { from: string; to: string; reason: string } | null; now: number },
): void {
  setSessionSettingRecord(store, {
    sessionId: input.sessionId,
    key: PENDING_ESCALATION_SETTING_KEY,
    value: input.pending,
    now: input.now,
  })
}

export function readPendingEscalation(
  store: EngineStore,
  sessionId: string,
): { from: string; to: string; reason: string } | null {
  try {
    const stored = getSessionSettingRecord(store, sessionId, PENDING_ESCALATION_SETTING_KEY)
    if (stored === undefined || stored.value === null || typeof stored.value !== 'object' || Array.isArray(stored.value)) return null
    const raw = stored.value as Record<string, unknown>
    if (typeof raw.from !== 'string' || typeof raw.to !== 'string') return null
    return { from: raw.from, to: raw.to, reason: typeof raw.reason === 'string' ? raw.reason : '' }
  } catch (error) {
    warnDirtySessionSetting(PENDING_ESCALATION_SETTING_KEY, error)
    return null
  }
}

export interface PersistedModelSelection {
  routeId: string
  provider: string
  model: string
  reasoningMode?: string
  reasoningEffort?: string
}

export function persistModelSelection(
  store: EngineStore,
  input: { sessionId: string; selection: PersistedModelSelection; now: number },
): void {
  setSessionSettingRecord(store, {
    sessionId: input.sessionId,
    key: MODEL_SELECTION_SETTING_KEY,
    value: {
      route_id: input.selection.routeId,
      provider: input.selection.provider,
      model: input.selection.model,
      ...(input.selection.reasoningMode === undefined ? {} : { reasoning_mode: input.selection.reasoningMode }),
      ...(input.selection.reasoningEffort === undefined ? {} : { reasoning_effort: input.selection.reasoningEffort }),
    },
    now: input.now,
  })
}

export function readModelSelection(store: EngineStore, sessionId: string): PersistedModelSelection | null {
  try {
    const stored = getSessionSettingRecord(store, sessionId, MODEL_SELECTION_SETTING_KEY)
    if (stored === undefined) return null
    if (stored.value === null || typeof stored.value !== 'object' || Array.isArray(stored.value)) return null
    const raw = stored.value as Record<string, unknown>
    if (typeof raw.provider !== 'string' || raw.provider.length === 0) return null
    if (typeof raw.model !== 'string' || raw.model.length === 0) return null
    return {
      routeId: typeof raw.route_id === 'string' && raw.route_id.length > 0 ? raw.route_id : `${raw.provider}/${raw.model}`,
      provider: raw.provider,
      model: raw.model,
      ...(typeof raw.reasoning_mode === 'string' ? { reasoningMode: raw.reasoning_mode } : {}),
      ...(typeof raw.reasoning_effort === 'string' && raw.reasoning_effort.length > 0
        ? { reasoningEffort: raw.reasoning_effort }
        : {}),
    }
  } catch (error) {
    warnDirtySessionSetting(MODEL_SELECTION_SETTING_KEY, error)
    return null
  }
}

/** 清除会话级模型选择（回到「跟随工作区 / 部署配置」）。 */
export function clearModelSelection(store: EngineStore, sessionId: string): void {
  deleteSessionSettingRecord(store, sessionId, MODEL_SELECTION_SETTING_KEY)
}

export function readRunRoute(
  store: EngineStore,
  sessionId: string,
  runId: string,
): RunRouteSnapshot | null {
  const key = `${RUN_ROUTE_SETTING_PREFIX}${runId}`
  try {
    const stored = getSessionSettingRecord(store, sessionId, key)
    if (stored === undefined) return null
    return parseRunRouteSnapshot(stored.value)
  } catch (error) {
    warnDirtySessionSetting(key, error)
    return null
  }
}
