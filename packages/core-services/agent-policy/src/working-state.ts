import type {
  BeliefMeta,
  BeliefWorkingView,
  FactualWorkingView,
  KnownGap,
  SuggestionView,
  WorkingStateProjection,
} from './types-working.ts'
import { stableId } from './ids.ts'


// ───────────────────────── 确定性记录（输入） ─────────────────────────

export interface WorkingStateTaskRecord {
  id: string
  status: string
  planVersion: number
  contractVersion: number
  interactionMode: string
}

export interface WorkingStateContractRecord {
  goal: string
  deliverables: string[]
  constraints: string[]
  acceptance: string[]
}

export interface WorkingStateStepRecord {
  id: string
  title: string
  status: string
  ordinal: number
  dependsOn: string[]
  optional: boolean
  implicit: boolean
}

export interface WorkingStateRunRecord {
  id: string
  status: string
  stepId: string
  attempt: number
}

export interface WorkingStateToolCallRecord {
  id: string
  name: string
  status: string
  runId: string | null
  createdAt: number
}

/** 证据引用：审计（执行事实）/ 验证器结论 / 检查点。`ref` 是产物或外部引用的可读指针。 */
export interface WorkingStateEvidenceRecord {
  id: string
  kind: 'AUDIT' | 'VERIFIER' | 'CHECKPOINT'
  status: string
  createdAt: number
  ref?: string
}

export interface WorkingStateFailureRecord {
  id: string
  category: string
  changeNote: string
  stepId: string | null
  createdAt: number
}

export interface WorkingStateQuestionRecord {
  id: string
  status: string
  blocking: boolean
  prompt: string
}

export interface WorkingStateCheckpointRecord {
  id: string
  note: string
  createdAt: number
}

export interface WorkingStatePendingAuthorizationRecord {
  tool: string
  action: string
  resource: string
  /** P3-7：参数摘要（有则必须与授权记录逐字匹配；没有时只比工具/动作/资源）。 */
  paramDigest?: string
}

export interface WorkingStateBudgetRecord {
  tokensUsed: number
  tokenLimit: number | null
  state: 'OK' | 'EXCEEDED'
}

/** 一次投影的确定性输入（缺项按「记录不存在」处理，factual 相应字段为空 / null，绝不编造）。 */
export interface WorkingStateRecords {
  task: WorkingStateTaskRecord | null
  contract: WorkingStateContractRecord | null
  steps: WorkingStateStepRecord[]
  runs: WorkingStateRunRecord[]
  toolCalls: WorkingStateToolCallRecord[]
  evidence: WorkingStateEvidenceRecord[]
  failures: WorkingStateFailureRecord[]
  questions: WorkingStateQuestionRecord[]
  checkpoints: WorkingStateCheckpointRecord[]
  pendingAuthorizations: WorkingStatePendingAuthorizationRecord[]
  budget: WorkingStateBudgetRecord
}

// ───────────────────────── 判断提议（输入） ─────────────────────────

/** 模型文本提议（运行时从助手消息里的显式块解析；解析失败的块整条丢弃）。 */
export interface ModelBeliefProposal {
  generated_run_id?: string
  based_on?: string[]
  turn_id?: string
  progress_summary?: string
  unknowns?: string[]
  suggested_next_actions?: string[]
}

/**
 * 策略层生成的下一步建议（确定性）：仍然要带生成它的 Run 与依据，
 * 因为它是「判断」而不是「事实」——新证据出现后同样失效。
 */
export interface PolicySuggestion {
  text: string
  based_on: string[]
}

export interface WorkingStateIdentity {
  taskId: string | null
  runId: string | null
  turnId: string | null
  stateVersion: number
}

export interface BuildWorkingStateInput {
  identity: WorkingStateIdentity
  records: WorkingStateRecords
  modelBeliefs?: ModelBeliefProposal | null
  /**
   * 模型文本提议的下一步建议（**一次性**）：消费后由运行时清空，避免后续重建把
   * 已经 SUPERSEDED 的旧建议重新当成本轮新建议生成（会绕过逐轮失效）。
   */
  modelSuggestions?: string[]
  policySuggestions?: PolicySuggestion[]
  previous?: WorkingStateProjection | null
  /** 本 turn 内被新决策 / 计划版本 / 证据取代的建议 id（SUPERSEDED 留痕）。 */
  supersededSuggestionIds?: string[]
}

export interface WorkingStateBuildResult {
  state: WorkingStateProjection
  /** 被丢弃的 beliefs 提议原因（无效来源不进入投影，避免伪造溯源）。 */
  beliefRejections: string[]
  /** 本 turn 从上一版变成 STALE 的建议（运行时可写快照留痕）。 */
  newlyStale: Array<{ suggestionId: string; reason: string }>
}

const MAX_EVIDENCE = 20
const MAX_FAILURES = 3
const MAX_SUGGESTIONS = 5
/** P2-3：注入上限（模型来源字符串先截断，再交给渲染层的转义/单行化）。 */
export const MAX_BELIEF_UNKNOWNS = 10
export const MAX_BELIEF_UNKNOWN_CHARS = 500
export const MAX_PROGRESS_SUMMARY_CHARS = 2000
export const MAX_SUGGESTION_CHARS = 500

/**
 * beliefs 提议的溯源校验：`generated_run_id` 与 `based_on` 都是硬要求。
 * 没有 Run 的轮（纯对话 / 无任务）不允许注入 beliefs——没有可溯源的生成主体。
 */
export function validateBeliefProposal(
  proposal: ModelBeliefProposal | null | undefined,
  currentRunId: string | null,
  currentTurnId: string | null,
): { ok: boolean; errors: string[] } {
  if (proposal === null || proposal === undefined) return { ok: true, errors: [] }
  const errors: string[] = []
  const runId = typeof proposal.generated_run_id === 'string' ? proposal.generated_run_id.trim() : ''
  if (runId.length === 0) errors.push('generated_run_id 缺失')
  if (currentRunId === null) errors.push('当前没有 Run：beliefs 无生成主体')
  else if (runId.length > 0 && runId !== currentRunId) {
    errors.push(`generated_run_id=${runId} 与当前 Run ${currentRunId} 不一致`)
  }
  const basedOn = proposal.based_on
  if (!Array.isArray(basedOn) || basedOn.length === 0) {
    errors.push('based_on 为空：判断必须能指向依据')
  } else if (basedOn.some((item) => typeof item !== 'string' || item.trim().length === 0)) {
    errors.push('based_on 含空引用')
  }
  const turnId = typeof proposal.turn_id === 'string' ? proposal.turn_id.trim() : ''
  if (currentTurnId !== null && turnId.length > 0 && turnId !== currentTurnId) {
    errors.push(`turn_id=${turnId} 与当前轮 ${currentTurnId} 不一致（跨轮提议不得当成本轮判断）`)
  }
  return { ok: errors.length === 0, errors }
}

/** 构建 WorkingState 投影。factual 只看 `records`；beliefs / 建议只看提议 + 上一版有效性。 */
export function buildWorkingState(input: BuildWorkingStateInput): WorkingStateBuildResult {
  const { identity, records } = input
  const factual = buildFactual(records)
  const beliefRejections: string[] = []
  const validation = validateBeliefProposal(input.modelBeliefs, identity.runId, identity.turnId)
  if (!validation.ok) beliefRejections.push(...validation.errors)

  const beliefs = buildBeliefs(
    validation.ok ? input.modelBeliefs ?? null : null,
    input.previous?.beliefs ?? null,
    identity,
  )

  const suggestions = buildSuggestions({
    previous: input.previous ?? null,
    modelBeliefs: validation.ok ? input.modelBeliefs ?? null : null,
    modelSuggestions: validation.ok ? input.modelSuggestions ?? [] : [],
    policySuggestions: input.policySuggestions ?? [],
    identity,
    superseded: new Set(input.supersededSuggestionIds ?? []),
  })

  const state: WorkingStateProjection = {
    state_version: identity.stateVersion,
    task_id: identity.taskId,
    ...(identity.runId === null ? {} : { run_id: identity.runId }),
    factual,
    beliefs,
    suggested_next_actions: suggestions.items,
  }

  return { state, beliefRejections, newlyStale: suggestions.newlyStale }
}

function emptyBudget(): WorkingStateBudgetRecord {
  return { tokensUsed: 0, tokenLimit: null, state: 'OK' }
}

function buildFactual(records: WorkingStateRecords): FactualWorkingView {
  const task = records.task
  const contract = records.contract
  const steps = [...(records.steps ?? [])].sort((left, right) => left.ordinal - right.ordinal)
  const budget = records.budget ?? emptyBudget()

  const knownGaps: KnownGap[] = []

  // ① 阻塞问题未回答（问题表是唯一真源）。
  for (const question of records.questions ?? []) {
    if (String(question.status).toUpperCase() !== 'OPEN' || !question.blocking) continue
    knownGaps.push({
      gap_id: stableId('gap', ['question', question.id]),
      kind: 'UNRESOLVED_QUESTION',
      detection_rule: 'user_questions.status=OPEN AND blocking=1',
      source_ref: `question:${question.id}`,
      blocking: true,
      resolution_condition: '用户回答该问题（/answer），或问题到期按 timeout_action 处理',
    })
  }

  // ② 依赖未满足（PENDING 步骤依赖的步骤还没 CHECKED / CANCELLED）。
  const byId = new Map(steps.map((step) => [step.id, step]))
  for (const step of steps) {
    if (String(step.status).toUpperCase() !== 'PENDING') continue
    for (const dependency of step.dependsOn) {
      const target = byId.get(dependency)
      const satisfied = target !== undefined && ['CHECKED', 'CANCELLED'].includes(String(target.status).toUpperCase())
      if (satisfied) continue
      knownGaps.push({
        gap_id: stableId('gap', ['dependency', step.id, dependency]),
        kind: 'UNSATISFIED_DEPENDENCY',
        detection_rule: 'task_steps.status=PENDING AND depends_on 目标未 CHECKED/CANCELLED',
        source_ref: `step:${step.id}->step:${dependency}`,
        blocking: true,
        resolution_condition: `依赖步骤 ${dependency} 完成（CHECKED）或取消（CANCELLED）`,
      })
    }
  }

  // ③ 授权缺失（运行时从 NEED_AUTH 审计面收集的待授权动作；纯函数不猜）。
  for (const pending of records.pendingAuthorizations ?? []) {
    knownGaps.push({
      gap_id: stableId('gap', ['auth', pending.tool, pending.action, pending.resource]),
      kind: 'MISSING_AUTHORIZATION',
      detection_rule: '最新审计 verdict=NEED_AUTH 且无匹配的一次性授权',
      source_ref: `authorization:${pending.tool}/${pending.action}/${pending.resource}`,
      blocking: true,
      resolution_condition: '用户按动作 / 资源 / 参数摘要签发一次性授权（authorization.grant）',
    })
  }

  // ④ 验收要求的交付物不存在：契约 deliverables 在证据引用里找不到（确定性字符串匹配）。
  const refs = (records.evidence ?? []).map((item) => item.ref ?? item.id).map((ref) => ref.toLowerCase())
  for (const deliverable of contract?.deliverables ?? []) {
    const needle = deliverable.trim().toLowerCase()
    if (needle.length === 0) continue
    const matched = refs.some((ref) => ref.length > 0 && (ref.includes(needle) || needle.includes(ref)))
    if (matched) continue
    knownGaps.push({
      gap_id: stableId('gap', ['deliverable', deliverable]),
      kind: 'MISSING_DELIVERABLE',
      detection_rule: 'contract.deliverables 未出现在任何证据引用中',
      source_ref: `deliverable:${deliverable}`,
      blocking: true,
      resolution_condition: '产出该交付物并把 ArtifactRef / 验证证据写入 evidence',
    })
  }

  const planVersion = task?.planVersion ?? 0
  return {
    goal: contract?.goal ?? '',
    constraints: [...(contract?.constraints ?? [])],
    progress: steps.map((step) => ({
      step_id: step.id,
      title: step.title,
      status: String(step.status).toUpperCase(),
      ordinal: step.ordinal,
    })),
    evidence: [...(records.evidence ?? [])]
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, MAX_EVIDENCE)
      .map((item) => ({
        evidence_id: item.id,
        kind: item.kind,
        status: String(item.status).toUpperCase(),
        ...(item.ref === undefined ? {} : { ref: item.ref }),
      })),
    known_gaps: knownGaps,
    recent_failures: [...(records.failures ?? [])]
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, MAX_FAILURES)
      .map((failure) => ({
        failure_id: failure.id,
        category: failure.category,
        change_note: failure.changeNote,
        created_at: failure.createdAt,
      })),
    plan_version: planVersion,
    plan: {
      implicit: steps.some((step) => step.implicit),
      steps: steps.map((step) => ({
        step_id: step.id,
        title: step.title,
        status: String(step.status).toUpperCase(),
        depends_on: [...step.dependsOn],
        optional: step.optional,
      })),
    },
    budget: { tokensUsed: budget.tokensUsed, tokenLimit: budget.tokenLimit, state: budget.state },
    task_status: task === null ? null : String(task.status).toUpperCase(),
    interaction_mode: task === null ? null : task.interactionMode,
  }
}

function metaOf(
  proposal: { generated_run_id?: string; based_on?: string[] } | null,
  previous: BeliefWorkingView | null,
): BeliefMeta | null {
  if (proposal !== null && typeof proposal.generated_run_id === 'string' && proposal.generated_run_id.length > 0) {
    return {
      generated_run_id: proposal.generated_run_id,
      based_on: [...(proposal.based_on ?? [])],
    }
  }
  if (previous !== null) {
    const source = previous.progress_summary ?? previous.unknowns[0] ?? previous.suggested_next_actions[0]
    if (source !== undefined) return { generated_run_id: source.generated_run_id, based_on: [...source.based_on] }
  }
  return null
}

function buildBeliefs(
  proposal: ModelBeliefProposal | null,
  previous: BeliefWorkingView | null,
  identity: WorkingStateIdentity,
): BeliefWorkingView {
  const currentTurn = identity.turnId ?? ''
  const meta = metaOf(proposal, previous)
  if (meta === null) return { unknowns: [], suggested_next_actions: [], stale: false }

  if (proposal !== null) {
    const unknowns = (proposal.unknowns ?? [])
      .filter((text) => typeof text === 'string' && text.trim().length > 0)
      .slice(0, MAX_BELIEF_UNKNOWNS)
      .map((text) => ({ text: truncateText(text.trim(), MAX_BELIEF_UNKNOWN_CHARS), ...meta }))
    const summary = typeof proposal.progress_summary === 'string' && proposal.progress_summary.trim().length > 0
      ? { text: truncateText(proposal.progress_summary.trim(), MAX_PROGRESS_SUMMARY_CHARS), ...meta }
      : undefined
    return {
      unknowns,
      ...(summary === undefined ? {} : { progress_summary: summary }),
      suggested_next_actions: [],
      stale: false,
      generated_turn_id: currentTurn,
      stale_turns: 0,
    }
  }

  // 上一轮的判断：最多保留一轮内容；再往后只留「已失效」标记（P2-3）。
  if (previous === null) return { unknowns: [], suggested_next_actions: [], stale: false }
  const previousTurns = previous.stale_turns ?? (previous.stale ? 1 : 0)
  const carriedIntoCurrentTurn = previous.carried_turn_id === currentTurn
  if (!carriedIntoCurrentTurn && previousTurns >= 1) {
    return {
      unknowns: [],
      suggested_next_actions: [],
      stale: true,
      stale_reason: 'EXPIRED',
      stale_turns: previousTurns + 1,
    }
  }
  const stale = previous.stale || (previous.generated_turn_id ?? '') !== currentTurn
  return {
    unknowns: previous.unknowns.map((item) => ({ ...item })),
    ...(previous.progress_summary === undefined ? {} : { progress_summary: { ...previous.progress_summary } }),
    suggested_next_actions: [],
    stale,
    ...(stale ? { stale_reason: 'NEW_TURN' } : {}),
    ...(previous.generated_turn_id === undefined ? {} : { generated_turn_id: previous.generated_turn_id }),
    stale_turns: carriedIntoCurrentTurn ? previousTurns : Math.max(1, previousTurns),
    carried_turn_id: currentTurn,
  }
}

interface BuildSuggestionsInput {
  previous: WorkingStateProjection | null
  modelBeliefs: ModelBeliefProposal | null
  modelSuggestions: string[]
  policySuggestions: PolicySuggestion[]
  identity: WorkingStateIdentity
  superseded: Set<string>
}

function buildSuggestions(input: BuildSuggestionsInput): {
  items: SuggestionView[]
  newlyStale: Array<{ suggestionId: string; reason: string }>
} {
  const turnId = input.identity.turnId ?? ''
  const runId = input.identity.runId ?? ''
  const items: SuggestionView[] = []
  const newlyStale: Array<{ suggestionId: string; reason: string }> = []
  const seen = new Set<string>()

  const add = (text: string, basedOn: string[], source: 'MODEL' | 'POLICY'): void => {
    const trimmed = truncateText(text.trim(), MAX_SUGGESTION_CHARS)
    if (trimmed.length === 0 || runId.length === 0) return
    const id = stableId('sug', [turnId, source, trimmed])
    if (seen.has(id)) return
    seen.add(id)
    items.push({
      suggestion_id: id,
      text: trimmed,
      valid_for_turn: turnId,
      source,
      status: 'ACTIVE',
      generated_run_id: runId,
      based_on: basedOn.length === 0 ? [`turn:${turnId}`] : [...basedOn],
    })
  }

  for (const suggestion of input.modelSuggestions.slice(0, MAX_SUGGESTIONS)) {
    add(suggestion, input.modelBeliefs?.based_on ?? [], 'MODEL')
  }
  for (const suggestion of input.policySuggestions.slice(0, MAX_SUGGESTIONS)) {
    add(suggestion.text, suggestion.based_on, 'POLICY')
  }

  // 上一版建议：跨轮 → NEW_TURN；同轮被新决策取代 → SUPERSEDED。历史保留在视图里（有上限）。
  for (const previous of input.previous?.suggested_next_actions ?? []) {
    if (seen.has(previous.suggestion_id)) continue
    if (items.length >= MAX_SUGGESTIONS * 2) break
    let staleReason: string | undefined
    if (input.superseded.has(previous.suggestion_id)) staleReason = 'SUPERSEDED'
    else if (previous.valid_for_turn !== turnId) staleReason = 'NEW_TURN'
    else if (previous.status === 'STALE') staleReason = previous.stale_reason ?? 'STALE'
    if (staleReason === undefined) {
      // 同轮仍有效：原样保留（模型本轮又提了同一条时上面的 seen 已去重）。
      items.push({ ...previous })
      continue
    }
    items.push({ ...previous, status: 'STALE', stale_reason: staleReason })
    if (previous.status !== 'STALE') newlyStale.push({ suggestionId: previous.suggestion_id, reason: staleReason })
  }
  return { items, newlyStale }
}

/** 单行截断：超长加省略号（字符数按码点，不切坏代理对）。 */
export function truncateText(text: string, max: number): string {
  const chars = [...text]
  if (chars.length <= max) return text
  return `${chars.slice(0, Math.max(0, max - 1)).join('')}…`
}

/** 只取可注入的建议（ACTIVE）；STALE 只作审计，不进上下文。 */
export function activeSuggestions(state: WorkingStateProjection): SuggestionView[] {
  return state.suggested_next_actions.filter((suggestion) => suggestion.status === 'ACTIVE')
}
