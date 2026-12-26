
export const AGENT_DECISION_KINDS = [
  'ACT',
  'VERIFY',
  'REVISE_PLAN',
  'ASK_USER',
  'ESCALATE',
  'COMPLETE',
  'PROPOSE_MEMORY_ASSET',
  'BLOCK',
] as const

export type AgentDecisionKind = (typeof AGENT_DECISION_KINDS)[number]

/** 决策结局：提议 / 被接受 / 被拒绝 / 被后续决策取代（§5.6）。 */
export const DECISION_OUTCOMES = ['proposed', 'accepted', 'rejected', 'superseded'] as const
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number]

export function isAgentDecisionKind(value: string): value is AgentDecisionKind {
  return (AGENT_DECISION_KINDS as readonly string[]).includes(value)
}

export function isDecisionOutcome(value: string): value is DecisionOutcome {
  return (DECISION_OUTCOMES as readonly string[]).includes(value)
}

/** 一次决策落库的完整行（`agent_decisions` 的领域投影）。 */
export interface AgentDecisionRecord {
  decisionId: string
  kind: AgentDecisionKind
  payload: Record<string, unknown>
  planVersion: number | null
  stepId: string | null
  turnId: string | null
  taskId: string | null
  sessionId: string | null
  createdAt: number
  outcome: DecisionOutcome
  outcomeRef: string | null
}

export interface ActProposal {
  kind: 'ACT'
  plan_version: number
  step_id: string | null
  tool_call: {
    tool: string
    /** run_command / delegate 的 argv（MCP 等没有 argv 的工具省略）。 */
    argv?: string[]
    /** 授权裁决用的动作类别（read / write / delete / network / network_read / network_write / execute / secret）。 */
    action?: string
  }
}

export interface VerifyProposal {
  kind: 'VERIFY'
  step_id: string | null
  verifier_id: string
}

export interface RevisePlanProposal {
  kind: 'REVISE_PLAN'
  revision: {
    base_plan_version: number
    reason: string
    operations: unknown[]
    idempotency_key: string
  }
}

export interface AskUserProposal {
  kind: 'ASK_USER'
  question: {
    question_id?: string
    prompt: string
    kind: string
    blocking: boolean
    why_now: string
    decision_impact: string
  }
}

export interface EscalateProposal {
  kind: 'ESCALATE'
  reason: string
  target_mode: string
}

export interface CompleteProposal {
  kind: 'COMPLETE'
  completion: {
    deliverables: string[]
    criteria_results: Array<{ criterion_id: string; status: string; evidence_ids: string[] }>
    residual_risks: string[]
  }
}

export interface ProposeMemoryAssetProposal {
  kind: 'PROPOSE_MEMORY_ASSET'
  proposal: {
    asset_kind: string
    source_refs: string[]
    idempotency_key: string
  }
}

export interface BlockProposal {
  kind: 'BLOCK'
  reason: string
  missing: string[]
}

export type AgentDecisionProposal =
  | ActProposal
  | VerifyProposal
  | RevisePlanProposal
  | AskUserProposal
  | EscalateProposal
  | CompleteProposal
  | ProposeMemoryAssetProposal
  | BlockProposal

/** 提议 → 落库 payload（去掉判别字段，避免与 kind 列重复）。 */
export function decisionPayload(proposal: AgentDecisionProposal): Record<string, unknown> {
  const { kind: _kind, ...payload } = proposal
  return payload as Record<string, unknown>
}

/** 提议绑定的计划版本（只有 ACT / REVISE_PLAN 有；其余 null）。 */
export function decisionPlanVersion(proposal: AgentDecisionProposal): number | null {
  if (proposal.kind === 'ACT') return proposal.plan_version
  if (proposal.kind === 'REVISE_PLAN') return proposal.revision.base_plan_version
  return null
}

/** 提议绑定的步骤（ACT / VERIFY；REVISE_PLAN 的操作各自带 step，不在此处）。 */
export function decisionStepId(proposal: AgentDecisionProposal): string | null {
  if (proposal.kind === 'ACT' || proposal.kind === 'VERIFY') return proposal.step_id
  return null
}
