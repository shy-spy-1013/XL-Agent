
import type { UsageView } from './board-contract.ts'
import type { TaskPageMark } from './task-page-contract.ts'

/**
 * 逐键来源层（契约 §3 冻结词表）。
 *
 * - `global`：内置全局默认（`BUILTIN_SCENARIO_DEFAULTS`）；
 * - `scenario`：场景预设（`scenario_presets.config`）；
 * - `workspace`：工作区覆盖（`workspaces.overrides`）；
 * - `taskSnapshot`：任务实际快照（既有任务的生效值；或快照内无法还原原始层的键）。
 *
 * 与领域事件 `config_sources` 的历史词表（`builtin` / `preset` / `workspace`）的映射
 * 只在投影层发生一次（builtin→global、preset→scenario），不改写历史事件。
 */
export type ConfigValueSource = 'global' | 'scenario' | 'workspace' | 'taskSnapshot'

/** 动作矩阵的格原值（`policyCell` 原样；CONFIRM 不折叠为 NEED_AUTH）。 */
export type ConfigPolicyCell = 'ALLOW' | 'CONFIRM' | 'NEED_AUTH' | 'DENY'

/**
 * 四档 × 九动作矩阵（只读展示面）。
 *
 * **不是第二张表**：`cells` 逐格来自 `@personal/sandbox` 的 `policyCell`（`POLICY_TABLE`
 * 的唯一访问器），`policies` / `actions` 的次序也来自同一包的词表。
 */
export interface ConfigMatrixView {
  policies: string[]
  actions: string[]
  cells: Record<string, Record<string, ConfigPolicyCell>>
}

/**
 * 六类配置的共同值形状（与 `ScenarioConfig` 结构一致；这里不 import 领域包，
 * 保持契约文件可被 web 安全引用）。
 *
 * `parameters` 的命名空间 / 键集合由领域层校验（未知命名空间 fail loud），
 * 投影只负责原样透出，不在这里另立词表。
 */
export interface ConfigValuesView {
  model_route_id?: string
  reasoning_mode?: string
  default_interaction_mode?: string
  autonomy_policy_id?: string
  parameters?: Record<string, Record<string, unknown>>
}

/** 一组生效值 + 逐键来源（`problemKeys` 只在来源无法确定时出现）。 */
export interface ConfigValuesWithSources {
  values: ConfigValuesView
  /**
   * 扁平逐键来源：顶层键 `model_route_id`；参数键 `parameters.<namespace>.<key>`。
   * **每个出现在 `values` 里的键都有一条**（无法还原原始层时标为 `taskSnapshot`）。
   */
  sources: Record<string, ConfigValueSource>
  /** 所有键的来源都经过可证明的判定（false 时见 `unresolvedSourceKeys`）。 */
  sourcesExact: boolean
  /** 来源无法还原的键（来源值如实标为 `taskSnapshot`，不猜层）。 */
  unresolvedSourceKeys: string[]
}

/** latest 解析值（= 下次建任务会用哪份，不是当前任务实际快照）。 */
export interface ConfigLatestView extends ConfigValuesWithSources {
  configHash: string
  workspaceId: string
  scenarioId: string
  scenarioName: string
  scenarioVersion: number
  workspaceVersion: number
  scenarioState: string
  workspaceState: string
  /** 新任务是否可用（场景 ACTIVE + 工作区 ACTIVE）；不可用时 `blockedReason` 说明原因。 */
  usable: boolean
  blockedReason: string | null
}

/** 任务实际快照（不可变；`sources` 是该快照各键**当时的**来源层）。 */
export interface ConfigTaskSnapshotView extends ConfigValuesWithSources {
  policySnapshotId: string
  configHash: string
  workspaceId: string
  scenarioId: string
  scenarioVersion: number
  workspaceVersion: number
  taskContractVersion: number
  takenAt: number
  /**
   * 来源判定说明：版本/哈希可证明时为空；发生漂移时说明「参数原始层已不可还原」。
   * 前端据此显示提示，不把 `taskSnapshot` 冒充成「确认来自全局/场景/工作区」。
   */
  sourcesNote: string | null
}

/** 护栏配置阈值（wire 形状；字段与 `guardrails` 包的 `GuardrailThresholds` 对齐）。 */
export interface ConfigGuardrailThresholds {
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

export interface ConfigGuardrailVersionView {
  version: number
  thresholds: ConfigGuardrailThresholds
  prices?: Record<string, unknown>
  cost_display?: {
    usd_to_cny_rate?: number
    monthly_budget_cny?: number | null
  }
  note: string | null
  createdAt: number
}

export interface ConfigGuardrailView {
  taskPointer: number | null
  latest: ConfigGuardrailVersionView
  /** 任务唯一活跃 Run 固化的版本；无活跃 Run 为 null（多个 RUNNING 时见 `activeRunCount`）。 */
  runVersion: number | null
  activeRunCount: number
  effective: {
    version: number
    source: 'runSnapshot' | 'taskPointer' | 'latest'
  }
  note: string
}

export interface ConfigUsageContext {
  tokens: UsageView
  costUsd: number | null
  costMark: TaskPageMark
  /** token 与金额里**较差**的一个（不把不可用混成精确）。 */
  mark: TaskPageMark
  budgetContext: {
    guardrailConfigVersion: number | null
    taskTokenMax: number | null
    globalCostMaxUsd: number | null
    /** 该版本取自任务指针还是 latest（与 taskPage 同口径）。 */
    source: 'taskPointer' | 'latest'
  } | null
}

/** 投影范围（含结构化空态；空态不伪造 latest / 来源）。 */
export interface ConfigProjectionScope {
  workspaceId: string | null
  taskId: string | null
  /**
   * - `ready`：latest 可解析（绑定工作区存在）；
   * - `unbound`：没有绑定工作区（无 task 快照可借）；
   * - `workspace-missing`：请求/绑定的工作区不存在（绑定失效；需重新绑定）。
   */
  state: 'ready' | 'unbound' | 'workspace-missing'
  reason: string | null
  workspace: {
    workspaceId: string
    scenarioId: string
    scenarioName: string
    scenarioVersion: number
    workspaceVersion: number
    scenarioState: string
    workspaceState: string
    workdir: string
    memoryScopeId: string
  } | null
  task: {
    taskId: string
    title: string
    status: string
    taskVersion: number
    policySnapshotId: string | null
    guardrailConfigVersion: number | null
  } | null
}

/**
 * `bus/configProjection({workspaceId?, taskId?})` 的响应。
 *
 * 契约 §3 的字段一个不少；`scope` / `sourcesExact` / `sourcesNote` 是**附加的诚实字段**
 * （空态原因、来源可证明性），不改变冻结字段的语义。
 */
export interface ConfigProjectionResponse {
  generatedAt: number
  scope: ConfigProjectionScope
  /** 六类最终生效值（有任务快照时=快照值；否则=latest 解析值）；空态为 null。 */
  finalValues: ConfigValuesWithSources | null
  /** 下次建任务会用哪份；工作区不可解析时为 null。 */
  latest: ConfigLatestView | null
  /** 任务实际快照；无 taskId 或无快照时省略。 */
  taskSnapshot?: ConfigTaskSnapshotView
  matrix: ConfigMatrixView
  guardrail: ConfigGuardrailView
  /** 任务范围的四桶 / 费用置信；无 taskId 时省略。 */
  usageContext?: ConfigUsageContext
}

/**
 * `bus/configApply({workspaceId, expectedWorkspaceVersion?})` 的成功回执。
 *
 * 直接透出 `applyPolicyContinuation` 的编排结果：`applied:false` = hash 未变；
 * `successorRunId:null` = 没有活跃 Run（只移快照）；`emitted` = POLICY_SNAPSHOT_CHANGED
 * 是否真的被总线接受（成功且需接续时才可能为 true）。
 */
export interface ConfigApplyResult {
  taskId: string
  applied: boolean
  fromPolicySnapshotId: string | null
  toPolicySnapshotId: string
  successorRunId: string | null
  oldRunId: string | null
  checkpointId: string | null
  emitAttempted: boolean
  emitted: boolean
  reason: string
  workspaceId: string
  workspaceVersion: number
}

/** `bus/configApply` 的回执：域层/运行时拒绝原样回传（不吞、不重试）。 */
export type ConfigApplyResponse =
  | { ok: true; result: ConfigApplyResult }
  | {
      ok: false
      error: { code: string; message: string }
      /** 工作区版本冲突时读回的最新版本（前端按它重试）。 */
      latestWorkspaceVersion?: number
    }
