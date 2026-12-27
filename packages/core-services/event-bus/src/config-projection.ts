
import {
  getGuardrailConfigRecord,
  getPolicySnapshotRecord,
  getScenarioPresetRecord,
  getTaskRecord,
  getWorkspaceRecord,
  findDomainEventByPayloadField,
  latestGuardrailConfigRecord,
  listRunRecords,
  sumUsageByTaskRecord,
  type EngineStore,
  type PolicySnapshotRecord,
  type RunRecord,
  type ScenarioPresetRecord,
  type TaskRecord,
  type WorkspaceRecord,
} from '@personal/persistence'
import {
  BUILTIN_SCENARIO_DEFAULTS,
  DomainIntegrityError,
  checkedScenarioConfig,
  configHashOf,
  readRunStatus,
  readScenarioState,
  readWorkspaceState,
  resolveScenarioConfig,
  type ScenarioConfig,
} from '@personal/task-domain'
// 矩阵唯一真源在 `@personal/sandbox`（本包没有声明该 workspace 依赖；加依赖需要改
// package.json + lockfile，超出本 Lane 的写入租约。这里用**同仓库相对路径**只读引用
// `policyCell` / 词表；若后续把 sandbox 加进 event-bus 依赖，改回包名即可，语义不变）。
import { ACTION_KINDS, AUTONOMY_POLICIES, policyCell } from '../../sandbox/src/index.ts'
import { usageViewOf } from './board-view.ts'
import {
  latestCostSignalOf,
  readLatestBusinessEvents,
  resolveOriginSession,
  type TaskPageMark,
} from './task-page.ts'
import type {
  ConfigGuardrailThresholds,
  ConfigGuardrailView,
  ConfigLatestView,
  ConfigMatrixView,
  ConfigPolicyCell,
  ConfigProjectionResponse,
  ConfigProjectionScope,
  ConfigTaskSnapshotView,
  ConfigUsageContext,
  ConfigValueSource,
  ConfigValuesView,
  ConfigValuesWithSources,
} from './config-contract.ts'

/** 投影错误（服务层包成 RemoteError；代码与既有数据面同一套 `bus/*` 词表）。 */
export class ConfigProjectionError extends Error {
  readonly code: 'bus/invalid-args' | 'bus/task-not-found' | 'bus/config-invalid'
  readonly detail: Record<string, unknown> | undefined

  constructor(
    code: 'bus/invalid-args' | 'bus/task-not-found' | 'bus/config-invalid',
    message: string,
    detail?: Record<string, unknown>,
  ) {
    super(message)
    this.name = 'ConfigProjectionError'
    this.code = code
    this.detail = detail
  }
}

export interface ReadConfigProjectionInput {
  store: EngineStore
  /** 要预览 latest 的工作区；缺省时从任务快照的 provenance 借用。 */
  workspaceId?: string
  /** 有值 = 投影该任务的实际快照与用量；无值 = 只给 latest + finalValues。 */
  taskId?: string
  now?: number
}

/** 配置顶层键（与 `SCENARIO_CONFIG_KEYS` 的 `parameters` 之外部分一致；不含未知键）。 */
const TOP_LEVEL_KEYS = [
  'model_route_id',
  'reasoning_mode',
  'default_interaction_mode',
  'autonomy_policy_id',
] as const

type TopLevelKey = (typeof TOP_LEVEL_KEYS)[number]

/** 领域事件 `config_sources` 的历史键 → 配置键（映射只此一处，不改历史事件）。 */
const RECORDED_SOURCE_KEYS: Record<string, TopLevelKey> = {
  autonomy: 'autonomy_policy_id',
  model_route: 'model_route_id',
  reasoning: 'reasoning_mode',
  interaction: 'default_interaction_mode',
}

/**
 * `bus/configProjection({workspaceId?, taskId?})` 的实现（契约 §3）。
 *
 * 查询纪律：所有段来自**同一次调用**的同步读（不跨事务拼两份水位）；`generatedAt` 一次取。
 */
export function readConfigProjection(input: ReadConfigProjectionInput): ConfigProjectionResponse {
  try {
    return projectConfig(input)
  } catch (error) {
    if (error instanceof ConfigProjectionError) throw error
    if (error instanceof DomainIntegrityError) {
      // 库内引用 / 配置非法：面板要拿到结构化原因，而不是 gateway/internal。
      throw new ConfigProjectionError('bus/config-invalid', `bus/configProjection: ${error.message}`, {
        reason: 'INTEGRITY',
      })
    }
    throw error
  }
}

// ───────────────────────── 主投影 ─────────────────────────

interface ConfigLayers {
  global: ScenarioConfig
  scenario: ScenarioConfig
  workspace: ScenarioConfig
}

function projectConfig(input: ReadConfigProjectionInput): ConfigProjectionResponse {
  const store = input.store
  const now = input.now ?? Date.now()
  const taskId = textOf(input.taskId)
  const requestedWorkspaceId = textOf(input.workspaceId)

  const task = taskId === '' ? undefined : getTaskRecord(store, taskId)
  if (taskId !== '' && task === undefined) {
    throw new ConfigProjectionError('bus/task-not-found', `bus/configProjection: 任务不存在 ${taskId}`)
  }
  const snapshot = task === undefined || task.policySnapshotId === null
    ? undefined
    : getPolicySnapshotRecord(store, task.policySnapshotId)
  if (task !== undefined && task.policySnapshotId !== null && snapshot === undefined) {
    throw new ConfigProjectionError(
      'bus/config-invalid',
      `bus/configProjection: 任务 ${task.id} 的 policy_snapshot_id 指向不存在的快照 ${task.policySnapshotId}（库内引用破损）`,
      { reason: 'INTEGRITY' },
    )
  }

  // 工作区解析：请求值优先；没有请求时从任务快照的 provenance 借用（任务自己的来源工作区）。
  const effectiveWorkspaceId = requestedWorkspaceId !== '' ? requestedWorkspaceId : snapshot?.workspaceId ?? ''
  const workspaceOrigin = requestedWorkspaceId !== ''
    ? 'requested'
    : snapshot === undefined
      ? 'none'
      : 'snapshot'
  const resolvedWorkspace = resolveLatestScope(store, effectiveWorkspaceId, workspaceOrigin)
  const runs = task === undefined ? [] : listRunRecords(store, { taskId: task.id })

  const taskSnapshot = task === undefined || snapshot === undefined
    ? undefined
    : readTaskSnapshotView(store, task, snapshot)

  const finalValues: ConfigValuesWithSources | null = taskSnapshot !== undefined
    // 有任务：生效值就是任务快照；逐键来源标 taskSnapshot（原始层见 taskSnapshot.sources）。
    ? taskSnapshotSourcesView(taskSnapshot)
    : resolvedWorkspace.latest === null
      ? null
      : {
          values: resolvedWorkspace.latest.values,
          sources: resolvedWorkspace.latest.sources,
          sourcesExact: resolvedWorkspace.latest.sourcesExact,
          unresolvedSourceKeys: resolvedWorkspace.latest.unresolvedSourceKeys,
        }

  const scope: ConfigProjectionScope = {
    workspaceId: effectiveWorkspaceId === '' ? null : effectiveWorkspaceId,
    taskId: task?.id ?? null,
    state: resolvedWorkspace.state,
    reason: resolvedWorkspace.reason,
    workspace: resolvedWorkspace.scopeWorkspace,
    task: task === undefined
      ? null
      : {
          taskId: task.id,
          title: task.title,
          status: task.status,
          taskVersion: task.taskVersion,
          policySnapshotId: task.policySnapshotId,
          guardrailConfigVersion: task.guardrailConfigVersion,
        },
  }

  const guardrail = readGuardrailView(store, task, runs)

  const response: ConfigProjectionResponse = {
    generatedAt: now,
    scope,
    finalValues,
    latest: resolvedWorkspace.latest,
    ...(taskSnapshot === undefined ? {} : { taskSnapshot }),
    matrix: buildMatrixView(),
    guardrail,
  }
  if (task !== undefined) response.usageContext = readUsageContext(store, task, guardrail)
  return response
}

// ───────────────────────── latest（三层解析 + 逐键来源） ─────────────────────────

interface ResolvedLatestScope {
  state: ConfigProjectionScope['state']
  reason: string | null
  scopeWorkspace: ConfigProjectionScope['workspace']
  latest: ConfigLatestView | null
}

/**
 * 解析 latest；**空态不伪造**：工作区不存在 → `latest=null` + `workspace-missing`，
 * 未绑定 → `unbound`。只有工作区存在时才做三层合并与来源判定。
 */
function resolveLatestScope(
  store: EngineStore,
  workspaceId: string,
  origin: 'requested' | 'snapshot' | 'none',
): ResolvedLatestScope {
  if (workspaceId === '') {
    return {
      state: 'unbound',
      reason: origin === 'requested'
        ? '没有可用的工作区：workspaceId 为空'
        : '未绑定工作区：latest 预览不可用（先 /use <workspace_id> 绑定，或在请求里给 workspaceId）',
      scopeWorkspace: null,
      latest: null,
    }
  }
  const workspace = getWorkspaceRecord(store, workspaceId)
  if (workspace === undefined) {
    return {
      state: 'workspace-missing',
      reason: origin === 'snapshot'
        ? `任务快照的来源工作区不存在：${workspaceId}（库内引用破损或工作区被清理；快照值仍可读）`
        : `工作区不存在：${workspaceId}（绑定可能已失效；请重新绑定或换一个工作区）`,
      scopeWorkspace: null,
      latest: null,
    }
  }
  const preset = getScenarioPresetRecord(store, workspace.scenarioId)
  if (preset === undefined) {
    throw new ConfigProjectionError(
      'bus/config-invalid',
      `bus/configProjection: 工作区 ${workspaceId} 指向的场景不存在：${workspace.scenarioId}（库内引用破损）`,
      { reason: 'INTEGRITY' },
    )
  }
  const scenarioState = readScenarioState(preset.state)
  const workspaceState = readWorkspaceState(workspace.state)
  const layers = buildLayers(preset, workspace)
  const values = resolveScenarioConfig({
    builtinDefaults: BUILTIN_SCENARIO_DEFAULTS as ScenarioConfig,
    preset: preset.config,
    workspace: workspace.overrides,
  })
  const usable = scenarioState === 'ACTIVE' && workspaceState === 'ACTIVE'
  const blockedReason = scenarioState !== 'ACTIVE'
    ? `场景 ${preset.scenarioId} 已停用（${scenarioState}）：停用的场景不用于新任务`
    : workspaceState !== 'ACTIVE'
      ? `工作区 ${workspaceId} 已归档（${workspaceState}）：归档工作区不再是新任务的执行环境`
      : null
  return {
    state: 'ready',
    reason: null,
    scopeWorkspace: {
      workspaceId: workspace.workspaceId,
      scenarioId: preset.scenarioId,
      scenarioName: preset.name,
      scenarioVersion: preset.version,
      workspaceVersion: workspace.workspaceVersion,
      scenarioState,
      workspaceState,
      workdir: workspace.workdir,
      memoryScopeId: workspace.memoryScopeId,
    },
    latest: {
      ...layerSourcesOf(values, layers),
      configHash: configHashOf(values),
      workspaceId: workspace.workspaceId,
      scenarioId: preset.scenarioId,
      scenarioName: preset.name,
      scenarioVersion: preset.version,
      workspaceVersion: workspace.workspaceVersion,
      scenarioState,
      workspaceState,
      usable,
      blockedReason,
    },
  }
}

function buildLayers(preset: ScenarioPresetRecord, workspace: WorkspaceRecord): ConfigLayers {
  return {
    global: checkedScenarioConfig(BUILTIN_SCENARIO_DEFAULTS, '内置默认配置'),
    scenario: checkedScenarioConfig(preset.config, '场景预设配置'),
    workspace: checkedScenarioConfig(workspace.overrides, '工作区覆盖配置'),
  }
}

function layerSourcesOf(values: ScenarioConfig, layers: ConfigLayers): ConfigValuesWithSources {
  const sources: Record<string, ConfigValueSource> = {}
  for (const key of TOP_LEVEL_KEYS) {
    if (values[key] === undefined) continue
    const source = topLevelSourceOf(layers, key)
    if (source === undefined) {
      // 不可能：resolveScenarioConfig 的值只可能来自这三层。出现即实现异常，fail loud。
      throw new ConfigProjectionError(
        'bus/config-invalid',
        `bus/configProjection: 解析结果里的 ${key} 不属于任何配置层（解析实现异常）`,
        { reason: 'INTERNAL' },
      )
    }
    sources[key] = source
  }
  for (const [namespace, entries] of Object.entries(values.parameters ?? {})) {
    for (const key of Object.keys(entries ?? {})) {
      const path = `parameters.${namespace}.${key}`
      const source = parameterSourceOf(layers, namespace, key)
      if (source === undefined) {
        throw new ConfigProjectionError(
          'bus/config-invalid',
          `bus/configProjection: 解析结果里的 ${path} 不属于任何配置层（解析实现异常）`,
          { reason: 'INTERNAL' },
        )
      }
      sources[path] = source
    }
  }
  return {
    values: toValuesView(values),
    sources,
    sourcesExact: true,
    unresolvedSourceKeys: [],
  }
}

function topLevelSourceOf(layers: ConfigLayers, key: TopLevelKey): ConfigValueSource | undefined {
  if (layers.workspace[key] !== undefined) return 'workspace'
  if (layers.scenario[key] !== undefined) return 'scenario'
  if (layers.global[key] !== undefined) return 'global'
  return undefined
}

function parameterSourceOf(layers: ConfigLayers, namespace: string, key: string): ConfigValueSource | undefined {
  if (layers.workspace.parameters?.[namespace as keyof NonNullable<ScenarioConfig['parameters']>]?.[key] !== undefined) {
    return 'workspace'
  }
  if (layers.scenario.parameters?.[namespace as keyof NonNullable<ScenarioConfig['parameters']>]?.[key] !== undefined) {
    return 'scenario'
  }
  if (layers.global.parameters?.[namespace as keyof NonNullable<ScenarioConfig['parameters']>]?.[key] !== undefined) {
    return 'global'
  }
  return undefined
}

// ───────────────────────── 任务快照（不可变值 + 当时来源） ─────────────────────────

/**
 * 任务快照投影：值来自不可变行（`policy_snapshots.resolved_config`），来源分两路：
 * 1. 四个顶层键：优先读 `policy.snapshot.taken` 事件里记录的 `config_sources`（快照时事实）；
 * 2. 参数各键：事件没记（历史口径），只有**当前层合并哈希 == 快照 config_hash** 时
 *    才能证明「当前层就是快照时的层」，据此逐键还原；否则来源标 `taskSnapshot` 并明示
 *    「原始层已不可还原」——不按值猜层（值相同 ≠ 同源）。
 */
function readTaskSnapshotView(
  store: EngineStore,
  task: TaskRecord,
  snapshot: PolicySnapshotRecord,
): ConfigTaskSnapshotView {
  const values = checkedScenarioConfig(snapshot.resolvedConfig, `任务 ${task.id} 的策略快照配置`)
  const layers = provableSnapshotLayers(store, snapshot)
  const recorded = recordedSourcesOf(store, task.id, snapshot.policySnapshotId)
  const sources: Record<string, ConfigValueSource> = {}
  const unresolved: string[] = []

  for (const key of TOP_LEVEL_KEYS) {
    if (values[key] === undefined) continue
    const fromEvent = recordedSourceOf(key, recorded)
    if (fromEvent !== undefined) {
      sources[key] = fromEvent
      continue
    }
    const fromLayers = layers === undefined ? undefined : topLevelSourceOf(layers, key)
    if (fromLayers !== undefined) {
      sources[key] = fromLayers
    } else {
      sources[key] = 'taskSnapshot'
      unresolved.push(key)
    }
  }
  for (const [namespace, entries] of Object.entries(values.parameters ?? {})) {
    for (const key of Object.keys(entries ?? {})) {
      const path = `parameters.${namespace}.${key}`
      const fromLayers = layers === undefined ? undefined : parameterSourceOf(layers, namespace, key)
      if (fromLayers !== undefined) {
        sources[path] = fromLayers
      } else {
        sources[path] = 'taskSnapshot'
        unresolved.push(path)
      }
    }
  }

  return {
    policySnapshotId: snapshot.policySnapshotId,
    values: toValuesView(values),
    configHash: snapshot.configHash,
    sources,
    sourcesExact: unresolved.length === 0,
    unresolvedSourceKeys: unresolved,
    workspaceId: snapshot.workspaceId,
    scenarioId: snapshot.scenarioId,
    scenarioVersion: snapshot.scenarioVersion,
    workspaceVersion: snapshot.workspaceVersion,
    taskContractVersion: snapshot.taskContractVersion,
    takenAt: snapshot.createdAt,
    sourcesNote: unresolved.length === 0
      ? null
      : `快照生成后当前配置层已变化、不可读或来源事件缺失：${String(unresolved.length)} 个键的原始层无法证明，`
        + '来源如实标为 taskSnapshot（值仍来自不可变快照，不按值猜层）。',
  }
}

/**
 * 能证明「当前层 == 快照时的层」才返回层；证明方式 = 用当前层重算三层合并，
 * `config_hash` 与快照一致。版本号不同但内容回到同一份（改后又改回）也算可证明。
 * 库内当前层损坏 / 引用缺失 → 返回 undefined（不让它挡住不可变快照的读取）。
 */
function provableSnapshotLayers(store: EngineStore, snapshot: PolicySnapshotRecord): ConfigLayers | undefined {
  const workspace = getWorkspaceRecord(store, snapshot.workspaceId)
  if (workspace === undefined) return undefined
  // provenance 一致性：工作区必须仍指向快照记录的场景（否则「当前层」不是快照时的层）。
  if (workspace.scenarioId !== snapshot.scenarioId) return undefined
  const preset = getScenarioPresetRecord(store, snapshot.scenarioId)
  if (preset === undefined) return undefined
  try {
    const layers = buildLayers(preset, workspace)
    const merged = resolveScenarioConfig({
      builtinDefaults: BUILTIN_SCENARIO_DEFAULTS as ScenarioConfig,
      preset: preset.config,
      workspace: workspace.overrides,
    })
    return configHashOf(merged) === snapshot.configHash ? layers : undefined
  } catch (error) {
    if (error instanceof DomainIntegrityError) return undefined
    throw error
  }
}

function recordedSourcesOf(
  store: EngineStore,
  taskId: string,
  policySnapshotId: string,
): Record<string, string> | null {
  const event = findDomainEventByPayloadField(store, taskId, 'policy.snapshot.taken', 'policy_snapshot_id', policySnapshotId)
  if (event === undefined || event.payload === null || typeof event.payload !== 'object') return null
  const raw = (event.payload as Record<string, unknown>)['config_sources']
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw as Record<string, string>
}

function recordedSourceOf(
  key: TopLevelKey,
  recorded: Record<string, string> | null,
): ConfigValueSource | undefined {
  if (recorded === null) return undefined
  for (const [rawKey, target] of Object.entries(RECORDED_SOURCE_KEYS)) {
    if (target !== key) continue
    const token = recorded[rawKey]
    if (token === 'builtin') return 'global'
    if (token === 'preset') return 'scenario'
    if (token === 'workspace') return 'workspace'
    return undefined
  }
  return undefined
}

/** finalValues 的来源视图：有任务时逐键都是 `taskSnapshot`（原始层见 taskSnapshot.sources）。 */
function taskSnapshotSourcesView(snapshot: ConfigTaskSnapshotView): ConfigValuesWithSources {
  const sources: Record<string, ConfigValueSource> = {}
  for (const key of TOP_LEVEL_KEYS) {
    if (snapshot.values[key as keyof ConfigValuesView] !== undefined) sources[key] = 'taskSnapshot'
  }
  for (const [namespace, entries] of Object.entries(snapshot.values.parameters ?? {})) {
    for (const key of Object.keys(entries ?? {})) sources[`parameters.${namespace}.${key}`] = 'taskSnapshot'
  }
  return { values: snapshot.values, sources, sourcesExact: true, unresolvedSourceKeys: [] }
}

// ───────────────────────── 矩阵（POLICY_TABLE 的只读投影） ─────────────────────────

/**
 * 四档 × 九动作矩阵：逐格读 `policyCell`（`POLICY_TABLE[policy][action]` 的唯一访问器），
 * `CONFIRM` 原样保留（折叠只发生在执行器的 `decideAction`，展示面不折叠）。
 */
export function buildMatrixView(): ConfigMatrixView {
  const cells: Record<string, Record<string, ConfigPolicyCell>> = {}
  for (const policy of AUTONOMY_POLICIES) {
    const row: Record<string, ConfigPolicyCell> = {}
    for (const action of ACTION_KINDS) row[action] = policyCell(policy, action)
    cells[policy] = row
  }
  return {
    policies: [...AUTONOMY_POLICIES],
    actions: [...ACTION_KINDS],
    cells,
  }
}

// ───────────────────────── 护栏版本分工 ─────────────────────────

function readGuardrailView(
  store: EngineStore,
  task: TaskRecord | undefined,
  runs: readonly RunRecord[],
): ConfigGuardrailView {
  const latest = latestGuardrailConfigRecord(store)
  if (latest === undefined) {
    throw new ConfigProjectionError(
      'bus/config-invalid',
      'bus/configProjection: 护栏配置表为空（schema v5 的默认种子缺失，库可能被绕过迁移写过）',
      { reason: 'INTEGRITY' },
    )
  }
  const activeRuns = runs.filter((run) => readRunStatus(run.status) === 'RUNNING')
  // 多个 RUNNING 是异常现场：取最晚启动的那个展示，`activeRunCount` 明示数量。
  const latestActiveRun = [...activeRuns].sort((left, right) => right.startedAt - left.startedAt)[0]
  const runVersion = latestActiveRun?.guardrailConfigVersion ?? null
  const taskPointer = task?.guardrailConfigVersion ?? null
  const effectiveVersion = runVersion ?? taskPointer ?? latest.version
  const source: ConfigGuardrailView['effective']['source'] = runVersion !== null
    ? 'runSnapshot'
    : taskPointer !== null
      ? 'taskPointer'
      : 'latest'
  const rawRecord = typeof latest.content === 'object' && latest.content !== null && !Array.isArray(latest.content)
    ? (latest.content as Record<string, unknown>)
    : undefined
  const rawPrices = rawRecord?.['prices']
  const prices = typeof rawPrices === 'object' && rawPrices !== null && !Array.isArray(rawPrices)
    ? (rawPrices as Record<string, unknown>)
    : undefined
  const rawCostDisplay = rawRecord?.['cost_display']
  const costDisplay = typeof rawCostDisplay === 'object' && rawCostDisplay !== null && !Array.isArray(rawCostDisplay)
    ? (rawCostDisplay as { usd_to_cny_rate?: number; monthly_budget_cny?: number | null })
    : undefined
  return {
    taskPointer,
    latest: {
      version: latest.version,
      thresholds: thresholdsOf(latest.version, latest.content),
      ...(prices === undefined ? {} : { prices }),
      ...(costDisplay === undefined ? {} : { cost_display: costDisplay }),
      note: latest.note,
      createdAt: latest.createdAt,
    },
    runVersion,
    activeRunCount: activeRuns.length,
    effective: { version: effectiveVersion, source },
    note: '版本分工：活跃 Run 的 guardrail_config_version（启动时固化）> 任务指针 > latest；'
      + '显式应用配置不会改写活跃 Run 的版本。全局阈值（global_*）始终按 latest 评估。',
  }
}

function thresholdsOf(version: number, content: unknown): ConfigGuardrailThresholds {
  const record = typeof content === 'object' && content !== null && !Array.isArray(content)
    ? (content as Record<string, unknown>)
    : undefined
  const raw = record?.['thresholds']
  const thresholds = typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined
  if (thresholds === undefined) {
    throw new ConfigProjectionError(
      'bus/config-invalid',
      `bus/configProjection: 护栏配置 v${String(version)} 缺 thresholds（库内内容不合法）`,
      { reason: 'INTEGRITY' },
    )
  }
  const number = (key: string): number => {
    const value = thresholds[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ConfigProjectionError(
        'bus/config-invalid',
        `bus/configProjection: 护栏配置 v${String(version)} 的 thresholds.${key} 不是有限数字`,
        { reason: 'INTEGRITY' },
      )
    }
    return value
  }
  const numberOrNull = (key: string): number | null => {
    const value = thresholds[key]
    if (value === undefined || value === null) return null
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new ConfigProjectionError(
        'bus/config-invalid',
        `bus/configProjection: 护栏配置 v${String(version)} 的 thresholds.${key} 必须是数字或 null`,
        { reason: 'INTEGRITY' },
      )
    }
    return value
  }
  const strategy = thresholds['global_suspend_strategy']
  if (typeof strategy !== 'string' || strategy.length === 0) {
    throw new ConfigProjectionError(
      'bus/config-invalid',
      `bus/configProjection: 护栏配置 v${String(version)} 的 thresholds.global_suspend_strategy 必须是非空字符串`,
      { reason: 'INTEGRITY' },
    )
  }
  return {
    task_token_max: number('task_token_max'),
    global_token_max: numberOrNull('global_token_max'),
    global_cost_max_usd: numberOrNull('global_cost_max_usd'),
    ...(thresholds.unpriced_model_cost_policy === 'warn' || thresholds.unpriced_model_cost_policy === 'block'
      ? { unpriced_model_cost_policy: thresholds.unpriced_model_cost_policy } : {}),
    rate_per_minute: number('rate_per_minute'),
    tool_failure_streak: number('tool_failure_streak'),
    single_request_output_max_tokens: number('single_request_output_max_tokens'),
    unavailable_usage_assumed_tokens: number('unavailable_usage_assumed_tokens'),
    global_suspend_strategy: strategy,
    max_concurrent_requests: numberOrNull('max_concurrent_requests'),
  }
}


function readUsageContext(
  store: EngineStore,
  task: TaskRecord,
  guardrail: ConfigGuardrailView,
): ConfigUsageContext {
  const totals = sumUsageByTaskRecord(store, task.id)
  const tokens = usageViewOf(totals)
  const originSessionId = resolveOriginSession(store, task.id)
  const events = originSessionId === null ? [] : readLatestBusinessEvents(store, originSessionId, 200)
  const costSignal = latestCostSignalOf(events, task.id)
  const costMark: TaskPageMark = costSignal?.mark ?? 'unavailable'
  const costUsd = costSignal?.costUsd ?? null

  // 预算上下文与 taskPage 同口径：任务指针优先，缺失回退 latest（不是活跃 Run 的固化版本）。
  const pointer = task.guardrailConfigVersion
  let record = guardrail.latest
  if (pointer !== null) {
    const found = getGuardrailConfigRecord(store, pointer)
    if (found === undefined) {
      throw new ConfigProjectionError(
        'bus/config-invalid',
        `bus/configProjection: 任务 ${task.id} 的 guardrail_config_version=${String(pointer)} 指向不存在的版本（库内引用破损）`,
        { reason: 'INTEGRITY' },
      )
    }
    record = {
      version: found.version,
      thresholds: thresholdsOf(found.version, found.content),
      note: found.note,
      createdAt: found.createdAt,
    }
  }
  return {
    tokens,
    costUsd,
    costMark,
    mark: worstMark(tokens.mark, costMark),
    budgetContext: {
      guardrailConfigVersion: record.version,
      taskTokenMax: record.thresholds.task_token_max,
      globalCostMaxUsd: record.thresholds.global_cost_max_usd,
      source: pointer === null ? 'latest' : 'taskPointer',
    },
  }
}

function worstMark(left: TaskPageMark, right: TaskPageMark): TaskPageMark {
  const severity: Record<TaskPageMark, number> = { exact: 0, estimated: 1, unavailable: 2 }
  return severity[left] >= severity[right] ? left : right
}

// ───────────────────────── 小工具 ─────────────────────────

function toValuesView(config: ScenarioConfig): ConfigValuesView {
  const view: ConfigValuesView = {}
  if (config.model_route_id !== undefined) view.model_route_id = config.model_route_id
  if (config.reasoning_mode !== undefined) view.reasoning_mode = config.reasoning_mode
  if (config.default_interaction_mode !== undefined) view.default_interaction_mode = config.default_interaction_mode
  if (config.autonomy_policy_id !== undefined) view.autonomy_policy_id = config.autonomy_policy_id
  if (config.parameters !== undefined) {
    const parameters: Record<string, Record<string, unknown>> = {}
    for (const [namespace, entries] of Object.entries(config.parameters)) {
      if (entries === undefined) continue
      parameters[namespace] = { ...entries }
    }
    view.parameters = parameters
  }
  return view
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
