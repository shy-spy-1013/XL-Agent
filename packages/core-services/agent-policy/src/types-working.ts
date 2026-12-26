
export interface BeliefMeta {
  generated_run_id: string
  based_on: string[]
}

export interface KnownGap {
  gap_id: string
  kind:
    | 'MISSING_INPUT'
    | 'UNRESOLVED_QUESTION'
    | 'MISSING_AUTHORIZATION'
    | 'MISSING_DELIVERABLE'
    | 'UNSATISFIED_DEPENDENCY'
  detection_rule: string
  source_ref: string
  blocking: boolean
  resolution_condition: string
}

export interface ProgressItem {
  step_id: string
  title: string
  status: string
  ordinal: number
}

export interface FactualWorkingView {
  goal: string
  constraints: string[]
  progress: ProgressItem[]
  evidence: Array<{ evidence_id: string; kind: string; status: string; ref?: string }>
  known_gaps: KnownGap[]
  recent_failures: Array<{ failure_id: string; category: string; change_note: string; created_at: number }>
  plan_version: number
  plan: {
    implicit: boolean
    steps: Array<{ step_id: string; title: string; status: string; depends_on: string[]; optional: boolean }>
  }
  budget: { tokensUsed: number; tokenLimit: number | null; state: 'OK' | 'EXCEEDED' }
  task_status: string | null
  interaction_mode: string | null
}

export interface BeliefWorkingView {
  unknowns: Array<{ text: string } & BeliefMeta>
  progress_summary?: { text: string } & BeliefMeta
  suggested_next_actions: Array<{ text: string } & BeliefMeta>
  /** 判断层是否来自上一轮（失效时注入必须明确标注，不许冒充当前判断）。 */
  stale: boolean
  stale_reason?: string
  /** 这一版 beliefs 由哪一轮生成（用于跨轮失效判定；缺省 = 无来源）。 */
  generated_turn_id?: string
  /**
   * 已失效轮数：0/缺省 = 当前有效；1 = 上一轮判断（可展示但标注已失效）；
   * ≥2 = 内容不再展示，只留一行「上一轮判断已失效」（P2-3：stale beliefs 最多保留 1 轮）。
   */
  stale_turns?: number
  /** 上次把这份判断载入哪一轮（同一轮内多次重建不重复计失效轮数）。 */
  carried_turn_id?: string
}

export interface SuggestionView extends BeliefMeta {
  suggestion_id: string
  text: string
  valid_for_turn: string
  source: 'MODEL' | 'POLICY'
  status: 'ACTIVE' | 'STALE'
  stale_reason?: string
}

export interface WorkingState {
  state_version: number
  task_id: string | null
  run_id?: string
  factual: FactualWorkingView
  beliefs: BeliefWorkingView
  suggested_next_actions: SuggestionView[]
}

export type WorkingStateProjection = WorkingState
