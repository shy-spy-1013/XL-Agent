import type { AgentDecisionKind } from './types.ts'


export interface PolicyIntent {
  tool?: string
  /** 授权动作类别（read / write / delete / network / network_read / network_write / execute / secret）。 */
  action?: string
  argv?: readonly string[]
  verifierId?: string
}

export interface PolicyFacts {
  taskStatus?: string | null
  knownGaps?: number
  recentFailures?: number
  budgetState?: 'OK' | 'EXCEEDED'
}

export interface PolicyEvaluationInput {
  kind: AgentDecisionKind
  taskId: string | null
  stepId: string | null
  turnId: string | null
  planVersion: number | null
  intent?: PolicyIntent
  facts?: PolicyFacts
  payload?: Record<string, unknown>
}

export interface PolicyVerdict {
  /** false = 策略层额外阻断（不是硬门；原因会写成 BLOCK 决策）。 */
  allow: boolean
  reason?: string
  missing?: string[]
}

export interface PolicySuggestionContext {
  kind: AgentDecisionKind
  outcome: 'proposed' | 'accepted' | 'rejected'
  reason?: string
  basedOn: string[]
}

export interface PolicySuggestionInput {
  text: string
  based_on: string[]
}

export interface DefaultAgentPolicy {
  /** 审计用标识（写进决策 payload；E2E-POLICY 锚点靠它证明策略被替换）。 */
  readonly policyId: string
  /** 决策提交前的评估（只对可执行的提议调用；默认全放行）。 */
  evaluate(input: PolicyEvaluationInput): PolicyVerdict
  /** 决策提交后的下一步建议（确定性；仍带 based_on）。 */
  suggestNextActions(context: PolicySuggestionContext): PolicySuggestionInput[]
  /** 升级判断的附加信号（默认 null = 沿用既有 provider-error 降级链）。 */
  escalationSignal(input: PolicyEvaluationInput): { escalate: boolean; targetMode?: string; reason?: string } | null
}

export function createDefaultAgentPolicy(): DefaultAgentPolicy {
  return {
    policyId: 'default-agent-policy@1',
    evaluate: () => ({ allow: true }),
    suggestNextActions: (context) => suggestionsFor(context),
    escalationSignal: () => null,
  }
}

/** 决策 → 下一步建议的默认映射（纯函数，测试可逐条断言）。 */
export function suggestionsFor(context: PolicySuggestionContext): PolicySuggestionInput[] {
  const based = context.basedOn.length === 0 ? ['policy:default'] : context.basedOn
  const suggestion = (text: string): PolicySuggestionInput => ({ text, based_on: based })
  if (context.kind === 'ACT') {
    return context.outcome === 'rejected'
      ? [suggestion('先读拒绝原因（授权 / 边界 / 策略），再决定是否重试同一动作或换一种做法')]
      : []
  }
  if (context.kind === 'VERIFY') {
    return context.outcome === 'rejected'
      ? [
          suggestion('查看验证器证据（verifier_results），区分「产物不对」与「命令不对」后再修订'),
          suggestion('需要结构变化时走 REVISE_PLAN，不要反复重跑同一验证'),
        ]
      : []
  }
  if (context.kind === 'REVISE_PLAN') {
    return context.outcome === 'accepted' ? [suggestion('按新的 plan_version 继续下一步；已开始的步骤不回溯')] : []
  }
  if (context.kind === 'ASK_USER') {
    return context.outcome === 'accepted' ? [suggestion('等待用户回答；阻塞问题会让任务停在 WAITING_HUMAN，不要嵌套追问')] : []
  }
  if (context.kind === 'ESCALATE') {
    return context.outcome === 'accepted' ? [suggestion('在新 Run / 新模型上继续当前步骤，先核对上一 Run 的 UNKNOWN 调用')] : []
  }
  if (context.kind === 'COMPLETE') {
    return context.outcome === 'rejected'
      ? [suggestion('逐项补齐未满足的验收项（UNMET / UNKNOWN）并留下证据，再重新提议完成')]
      : []
  }
  if (context.kind === 'PROPOSE_MEMORY_ASSET') {
    return context.outcome === 'accepted' ? [suggestion('草案需用户 /memory approve 才生效；不要把它当已生效规则')] : []
  }
  if (context.kind === 'BLOCK') {
    return [suggestion(`按 missing 清单解除阻断后重试：${context.reason ?? '（未给原因）'}`)]
  }
  return []
}
