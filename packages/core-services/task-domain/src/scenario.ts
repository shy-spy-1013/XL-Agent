import { createHash } from 'node:crypto'
import {
  AUTONOMY_POLICIES,
  type AutonomyPolicyId,
} from '@personal/sandbox'
import { DomainError, DomainIntegrityError } from './errors.ts'
import { INTERACTION_MODES, isInteractionMode, type InteractionMode } from './states.ts'
import { canonicalJsonText } from './verifier-declarations.ts'


// ───────────────────────── 词表 ─────────────────────────

export const SCENARIO_STATES = ['ACTIVE', 'DISABLED'] as const
export type ScenarioState = (typeof SCENARIO_STATES)[number]

/** 配置来源：SYSTEM = boot 播种的内置场景；USER = 用户创建。 */
export const SCENARIO_CREATORS = ['SYSTEM', 'USER'] as const
export type ScenarioCreator = (typeof SCENARIO_CREATORS)[number]

export const WORKSPACE_STATES = ['ACTIVE', 'ARCHIVED'] as const
export type WorkspaceState = (typeof WORKSPACE_STATES)[number]

export const CONFIG_NAMESPACES = ['model', 'interaction', 'tool', 'memory', 'verifier', 'budget'] as const
export type ConfigNamespace = (typeof CONFIG_NAMESPACES)[number]

export const REASONING_MODES = ['LOW_LATENCY', 'BALANCED', 'DEEP'] as const
export type ReasoningMode = (typeof REASONING_MODES)[number]

export const SCENARIO_CONFIG_KEYS = [
  'model_route_id',
  'reasoning_mode',
  'default_interaction_mode',
  'autonomy_policy_id',
  'parameters',
] as const

// ───────────────────────── 形状 ─────────────────────────

/** 可 JSON 序列化的值（`parameters` 的叶子只允许这些）。 */
export type ScenarioJsonValue =
  | string
  | number
  | boolean
  | null
  | ScenarioJsonValue[]
  | { [key: string]: ScenarioJsonValue }

export interface ScenarioConfig {
  model_route_id?: string
  reasoning_mode?: ReasoningMode
  default_interaction_mode?: InteractionMode
  autonomy_policy_id?: AutonomyPolicyId | string
  parameters?: Partial<Record<ConfigNamespace, Record<string, ScenarioJsonValue>>>
}

export const BUILTIN_SCENARIO_DEFAULTS: Readonly<ScenarioConfig> = Object.freeze({
  reasoning_mode: 'BALANCED',
  default_interaction_mode: 'EXECUTE',
  autonomy_policy_id: 'SUPERVISED',
})

export interface BuiltinScenarioSeed {
  scenarioId: string
  name: string
  config: ScenarioConfig
}

export const BUILTIN_SCENARIO_MODEL_ROUTES: Readonly<Record<'ws_chat' | 'ws_code' | 'ws_research', string>> = Object.freeze({
  ws_chat: 'deepseek-flash',
  ws_code: 'deepseek-v4-pro',
  ws_research: 'deepseek-v4-pro',
} as const)

export const BUILTIN_SCENARIOS: readonly BuiltinScenarioSeed[] = Object.freeze([
  {
    scenarioId: 'ws_chat',
    name: '日常极速助手',
    config: { model_route_id: BUILTIN_SCENARIO_MODEL_ROUTES.ws_chat, reasoning_mode: 'LOW_LATENCY' },
  },
  {
    scenarioId: 'ws_code',
    name: '极客代码工坊',
    config: { model_route_id: BUILTIN_SCENARIO_MODEL_ROUTES.ws_code, reasoning_mode: 'DEEP' },
  },
  {
    scenarioId: 'ws_research',
    name: '深度长任务研读',
    // 运行时行为接线随模型路由域演进——本包只保证「配置被解析并固化」）。
    config: {
      model_route_id: BUILTIN_SCENARIO_MODEL_ROUTES.ws_research,
      reasoning_mode: 'BALANCED',
      parameters: { model: { context_window_tokens: 1_048_576, long_context: true } },
    },
  },
])

// ───────────────────────── 校验（参数侧：错误列表，由命令层翻译成拒绝码） ─────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** JSON 值的递归校验：`undefined` / 函数 / 符号 / BigInt / 非有限数字一律拒绝（不许被 stringify 悄悄丢掉）。 */
function jsonValueError(value: unknown, path: string): string | undefined {
  if (value === null) return undefined
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return undefined
    case 'number':
      return Number.isFinite(value) ? undefined : `${path} 必须有限数字`
    case 'object': {
      if (Array.isArray(value)) {
        for (const [index, item] of value.entries()) {
          const error = jsonValueError(item, `${path}[${index}]`)
          if (error !== undefined) return error
        }
        return undefined
      }
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        const error = jsonValueError(item, `${path}.${key}`)
        if (error !== undefined) return error
      }
      return undefined
    }
    default:
      return `${path} 必须是 JSON 值（收到 ${typeof value}）`
  }
}

export function validateScenarioConfig(raw: unknown, what = 'config'): string[] {
  if (!isPlainObject(raw)) return [`${what} 必须是对象`]
  const errors: string[] = []
  for (const key of Object.keys(raw)) {
    if (!(SCENARIO_CONFIG_KEYS as readonly string[]).includes(key)) {
      errors.push(`${what}.${key} 不是受支持的配置键（可用：${SCENARIO_CONFIG_KEYS.join(' / ')}）`)
    }
  }
  const routeId = raw.model_route_id
  if (routeId !== undefined) {
    if (typeof routeId !== 'string' || routeId.trim().length === 0) {
      errors.push(`${what}.model_route_id 必须是非空字符串`)
    }
  }
  const reasoning = raw.reasoning_mode
  if (reasoning !== undefined) {
    if (typeof reasoning !== 'string' || !(REASONING_MODES as readonly string[]).includes(reasoning.toUpperCase())) {
      errors.push(`${what}.reasoning_mode 必须是 ${REASONING_MODES.join(' / ')} 之一，收到 ${JSON.stringify(reasoning)}`)
    }
  }
  const mode = raw.default_interaction_mode
  if (mode !== undefined && !isInteractionMode(mode)) {
    errors.push(
      `${what}.default_interaction_mode 必须是 ${INTERACTION_MODES.join(' / ')} 之一，收到 ${JSON.stringify(mode)}`,
    )
  }
  const autonomy = raw.autonomy_policy_id
  if (autonomy !== undefined) {
    if (typeof autonomy !== 'string' || !(AUTONOMY_POLICIES as readonly string[]).includes(autonomy.toUpperCase())) {
      errors.push(
        `${what}.autonomy_policy_id 必须是 ${AUTONOMY_POLICIES.join(' / ')} 之一，收到 ${JSON.stringify(autonomy)}`,
      )
    }
  }
  const parameters = raw.parameters
  if (parameters !== undefined) {
    if (!isPlainObject(parameters)) {
      errors.push(`${what}.parameters 必须是对象（命名空间 → 键值表）`)
    } else {
      for (const [namespace, values] of Object.entries(parameters)) {
        if (!(CONFIG_NAMESPACES as readonly string[]).includes(namespace)) {
          errors.push(
            `${what}.parameters.${namespace} 是未知命名空间（可用：${CONFIG_NAMESPACES.join(' / ')}）`,
          )
          continue
        }
        if (!isPlainObject(values)) {
          errors.push(`${what}.parameters.${namespace} 必须是对象`)
          continue
        }
        const error = jsonValueError(values, `${what}.parameters.${namespace}`)
        if (error !== undefined) errors.push(error)
      }
    }
  }
  return errors
}

/** 参数侧拒绝：场景 / 工作区配置不合法统一走 `EXIT_INVALID_COMMAND`（照 questionInvalid 先例）。 */
export function scenarioInvalid(message: string): DomainError {
  return new DomainError('EXIT_INVALID_COMMAND', message)
}

/** 校验并抛（命令层用）：不合法 → `EXIT_INVALID_COMMAND`，消息带全部问题。 */
export function assertScenarioConfig(raw: unknown, what = 'config'): void {
  const errors = validateScenarioConfig(raw, what)
  if (errors.length > 0) {
    throw scenarioInvalid(`${what} 不合法（${errors.length} 处）：${errors.join('；')}`)
  }
}

/** 归一化：白名单键 + 枚举大写 + 命名空间排序（写库 / 哈希同一份形状）。 */
export function normalizeScenarioConfig(raw: unknown): ScenarioConfig {
  assertScenarioConfig(raw)
  return normalizeValidatedConfig(raw)
}

/** 内部：**已校验**的配置归一化（不再重复校验，避免同一份输入跑两遍）。 */
function normalizeValidatedConfig(raw: unknown): ScenarioConfig {
  const input = raw as Record<string, unknown>
  const output: ScenarioConfig = {}
  const routeId = input.model_route_id
  if (typeof routeId === 'string') output.model_route_id = routeId.trim()
  const reasoning = input.reasoning_mode
  if (typeof reasoning === 'string') output.reasoning_mode = reasoning.toUpperCase() as ReasoningMode
  const mode = input.default_interaction_mode
  if (typeof mode === 'string') output.default_interaction_mode = mode.toUpperCase() as InteractionMode
  const autonomy = input.autonomy_policy_id
  if (typeof autonomy === 'string') output.autonomy_policy_id = autonomy.toUpperCase()
  const parameters = input.parameters
  if (isPlainObject(parameters)) {
    const namespaces: Partial<Record<ConfigNamespace, Record<string, ScenarioJsonValue>>> = {}
    for (const namespace of [...CONFIG_NAMESPACES].sort()) {
      const values = parameters[namespace]
      if (!isPlainObject(values)) continue
      const sorted: Record<string, ScenarioJsonValue> = {}
      for (const key of Object.keys(values).sort()) {
        sorted[key] = values[key] as ScenarioJsonValue
      }
      namespaces[namespace] = sorted
    }
    output.parameters = namespaces
  }
  return output
}

// ───────────────────────── 读边界（库内取值：枚举外 fail loud） ─────────────────────────

export function readScenarioState(raw: unknown): ScenarioState {
  const upper = String(raw ?? '').toUpperCase()
  if (!(SCENARIO_STATES as readonly string[]).includes(upper)) {
    throw new DomainIntegrityError(`库内 scenario_presets.state 取值 ${JSON.stringify(raw)} 不在 ${SCENARIO_STATES.join(' / ')} 内`)
  }
  return upper as ScenarioState
}

export function readWorkspaceState(raw: unknown): WorkspaceState {
  const upper = String(raw ?? '').toUpperCase()
  if (!(WORKSPACE_STATES as readonly string[]).includes(upper)) {
    throw new DomainIntegrityError(`库内 workspaces.state 取值 ${JSON.stringify(raw)} 不在 ${WORKSPACE_STATES.join(' / ')} 内`)
  }
  return upper as WorkspaceState
}

/** 库内配置内容不合法 → 完整性错误（绕过领域层手改过库，不是命令错）。 */
export function checkedScenarioConfig(raw: unknown, what: string): ScenarioConfig {
  const errors = validateScenarioConfig(raw, what)
  if (errors.length > 0) {
    throw new DomainIntegrityError(`${what} 不合法（${errors.length} 处，库可能被绕过领域层写过）：${errors.join('；')}`)
  }
  return normalizeValidatedConfig(raw)
}

// ───────────────────────── 分层解析 ─────────────────────────

function mergeScenarioConfig(base: ScenarioConfig, patch: ScenarioConfig): ScenarioConfig {
  const merged: ScenarioConfig = { ...base }
  if (patch.model_route_id !== undefined) merged.model_route_id = patch.model_route_id
  if (patch.reasoning_mode !== undefined) merged.reasoning_mode = patch.reasoning_mode
  if (patch.default_interaction_mode !== undefined) merged.default_interaction_mode = patch.default_interaction_mode
  if (patch.autonomy_policy_id !== undefined) merged.autonomy_policy_id = patch.autonomy_policy_id
  if (patch.parameters !== undefined) {
    const parameters: Partial<Record<ConfigNamespace, Record<string, ScenarioJsonValue>>> = {}
    for (const namespace of CONFIG_NAMESPACES) {
      const baseValues = base.parameters?.[namespace]
      const patchValues = patch.parameters[namespace]
      if (baseValues === undefined && patchValues === undefined) continue
      parameters[namespace] = { ...(baseValues ?? {}), ...(patchValues ?? {}) }
    }
    merged.parameters = parameters
  }
  return merged
}

/**
 * 分层解析（唯一实现）：内置默认 → ScenarioPreset → Workspace 覆盖。
 *
 * `builtinDefaults` 显式传入（而不是隐式读常量），这样单测能钉死「三层各自都能覆盖上一层」；
 * 生产调用方传 {@link BUILTIN_SCENARIO_DEFAULTS}。preset / workspace 层校验失败一律
 * `DomainIntegrityError`（它们来自库，经过命令层校验才写得进去）。
 */
export function resolveScenarioConfig(layers: {
  builtinDefaults: ScenarioConfig
  preset?: unknown
  workspace?: unknown
}): ScenarioConfig {
  let resolved = checkedScenarioConfig(layers.builtinDefaults, '内置默认配置')
  if (layers.preset !== undefined && layers.preset !== null) {
    resolved = mergeScenarioConfig(resolved, checkedScenarioConfig(layers.preset, '场景预设配置'))
  }
  if (layers.workspace !== undefined && layers.workspace !== null) {
    resolved = mergeScenarioConfig(resolved, checkedScenarioConfig(layers.workspace, '工作区覆盖配置'))
  }
  return resolved
}

// ───────────────────────── 规范化文本与哈希 ─────────────────────────

/**
 * 规范化 JSON（键排序、缺省键不输出）：`config_hash` 的输入。
 * 与验证器声明哈希同一份实现（`canonicalJsonText`）——两处各写一份必然漂移。
 */
export function canonicalConfigJson(config: ScenarioConfig): string {
  return canonicalJsonText(config)
}

/** `config_hash`：沙箱外可审计的「这次执行用的是哪份配置」的指纹（任务卡 §4）。 */
export function configHashOf(config: ScenarioConfig): string {
  return sha256Hex(canonicalConfigJson(config))
}

export function memoryScopeIdOf(scenarioId: string): string {
  return `memscope_${sha256Hex(scenarioId).slice(0, 16)}`
}

/**
 * PolicySnapshot 主键：同任务 + 同工作区 + 同配置 + 同任务版本 → 同一个 id（重复 take 幂等）。
 *
 * 为什么必须含 `workspace_id`（修单 G5）：两个工作区解析出**同一份配置**（同 hash）时，
 * 快照的 provenance（workspace_id / workspace_version）仍不同——不含 workspace 会让第二次 take
 * 命中第一条行的 id，返回一个 workspace_id 张冠李戴的「既有快照」。
 */
export function policySnapshotIdOf(
  taskId: string,
  workspaceId: string,
  configHash: string,
  taskVersion: number,
): string {
  return `pol_${sha256Hex(
    `${taskId}\u0000${workspaceId}\u0000${configHash}\u0000${String(taskVersion)}`,
  ).slice(0, 16)}`
}

/**
 * 路径段白名单（工作区目录名）：`workspace_id` 只允许 `[A-Za-z0-9._-]` 且不以 `.` 开头。
 *
 * 为什么不是「替换非法字符」：替换会让 `a/b` 与 `a_b` 落到同一目录，两个工作区的产物与
 * 记忆目录混在一起——隔离被静默破坏比拒绝创建更糟。所以这里 fail loud。
 */
export function assertPathSafeId(value: string, what: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(value)) {
    throw scenarioInvalid(
      `${what} ${JSON.stringify(value)} 不能作为目录名：只允许字母数字与 . _ -（≤64 字符，且不以 . 开头）`,
    )
  }
  return value
}

// ───────────────────────── 小工具 ─────────────────────────

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
