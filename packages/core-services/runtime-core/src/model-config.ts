import { DEEPSEEK_MODELS } from './chat-layers.ts'
import {
  BUILTIN_DEEPSEEK_REASONING,
  DSH_REASONING_EFFORTS,
  type ModelRouteTable,
  type RouteReasoningMode,
} from './model-route.ts'


// ───────────────────────── 词表 ─────────────────────────

export const MODEL_REASONING_MODES = ['LOW_LATENCY', 'BALANCED', 'DEEP'] as const

export const PROVIDER_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const
export type ProviderProtocol = (typeof PROVIDER_PROTOCOLS)[number]

/** 输入模态闭集（模型目录的能力字段；缺省 = 未知，不硬塞 text）。 */
export const MODEL_MODALITIES = ['text', 'image'] as const
export type ModelModality = (typeof MODEL_MODALITIES)[number]

/** Provider id：不能含 `/`（显式路由靠第一个 `/` 分段），不能含空白。 */
const PROVIDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u

function isProviderProtocol(value: string): value is ProviderProtocol {
  return (PROVIDER_PROTOCOLS as readonly string[]).includes(value)
}

function isModelModality(value: string): value is ModelModality {
  return (MODEL_MODALITIES as readonly string[]).includes(value)
}

export function providerProtocolOf(
  provider: Pick<ModelProviderConfig, 'protocol' | 'api'>,
): ProviderProtocol | undefined {
  const raw = provider.protocol ?? provider.api
  if (typeof raw !== 'string') return undefined
  const value = raw.trim().toLowerCase()
  return isProviderProtocol(value) ? value : undefined
}

// ───────────────────────── 形状 ─────────────────────────

export interface ModelProviderModel {
  id: string
  name?: string
  /** 语义档位 → dsh effort；缺省 = 该模型不声明推理档位（选择档位会被拒绝）。 */
  reasoning?: Partial<Record<RouteReasoningMode, string>>
  /**
   * 该模型**真实支持**的 dsh 推理档位（能力面，声明给适配器；缺省 = 未知，不硬塞）。
   * 值域是 `DSH_REASONING_EFFORTS`（含 `off`）；路由选择仍走上面的三档语义映射。
   */
  reasoningEfforts?: string[]
  /** 输入模态（text / image）；缺省 = 未知（不算成 text，也不冒充支持 image）。 */
  modalities?: ModelModality[]
  /** 上下文窗口（tokens）；缺省 = 未知（沿用适配器 / 目录默认）。 */
  contextWindow?: number
}

export interface ModelProviderConfig {
  id: string
  displayName?: string
  /** 凭证引用（环境变量名）；缺省 = 该 provider 不需要凭证（例如本地 Ollama）。 */
  apiKeyEnv?: string
  /** 端点（Run 启动时冻结进路由快照；Provider 配置变更只影响新 Run）。 */
  baseURL?: string
  api?: string
  /** 线协议（规范字段；与 `api` 同时出现时必须一致）。 */
  protocol?: ProviderProtocol
  models: ModelProviderModel[]
}

export type ModelProviderTable = Readonly<Record<string, ModelProviderConfig>>

/** 运行时的「当前生效模型」：部署配置里已存在、但可能不在 provider 清单里的那一个。 */
export interface ImplicitModelTarget {
  provider: string
  model: string
}

const BUILTIN_DEEPSEEK_MODALITIES: Readonly<Record<string, readonly ModelModality[]>> = Object.freeze({
  'deepseek-flash': ['text', 'image'],
  'deepseek-v4-pro': ['text'],
})

export const BUILTIN_PROVIDERS: ModelProviderTable = Object.freeze({
  deepseek: {
    id: 'deepseek',
    displayName: 'DeepSeek',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    baseURL: 'https://api.deepseek.com',
    api: 'openai-completions',
    protocol: 'openai-completions',
    models: DEEPSEEK_MODELS.map((model) => ({
      id: model.id,
      name: model.name,
      contextWindow: model.contextWindow,
      modalities: [...(BUILTIN_DEEPSEEK_MODALITIES[model.id] ?? [])],
      reasoningEfforts: Object.keys(model.reasoningEfforts),
      reasoning: { ...BUILTIN_DEEPSEEK_REASONING },
    })),
  },
})

// ───────────────────────── 校验 ─────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isReasoningMode(value: string): value is RouteReasoningMode {
  return (MODEL_REASONING_MODES as readonly string[]).includes(value)
}

/** 单个 provider 条目的形状错误（空数组 = 合法）。 */
export function validateModelProviderConfig(raw: unknown, what = 'provider'): string[] {
  const errors: string[] = []
  if (!isPlainObject(raw)) return [`${what} 必须是对象`]
  const id = raw.id
  if (typeof id !== 'string' || id.trim().length === 0) {
    errors.push(`${what}.id 必须是非空字符串`)
  } else if (!PROVIDER_ID_PATTERN.test(id.trim())) {
    errors.push(`${what}.id ${JSON.stringify(id)} 不能作为 provider 名：只允许字母数字与 . _ -（≤64 字符，不含 /）`)
  }
  for (const key of ['displayName', 'baseURL'] as const) {
    const value = raw[key]
    if (value !== undefined && (typeof value !== 'string' || value.trim().length === 0)) {
      errors.push(`${what}.${key} 必须是非空字符串`)
    }
  }
  // 线协议：`protocol` 是规范值；`api` 是旧别名。两者都写且不一致 → fail loud（不猜哪个生效）。
  for (const key of ['api', 'protocol'] as const) {
    const value = raw[key]
    if (value === undefined) continue
    if (typeof value !== 'string' || !isProviderProtocol(value.trim().toLowerCase())) {
      errors.push(`${what}.${key} 必须是 ${PROVIDER_PROTOCOLS.join(' / ')} 之一`)
    }
  }
  if (
    typeof raw.api === 'string'
    && typeof raw.protocol === 'string'
    && isProviderProtocol(raw.api.trim().toLowerCase())
    && isProviderProtocol(raw.protocol.trim().toLowerCase())
    && raw.api.trim().toLowerCase() !== raw.protocol.trim().toLowerCase()
  ) {
    errors.push(`${what}.api 与 .protocol 不一致（api 是旧别名；同时写时必须相同）`)
  }
  const baseURL = raw.baseURL
  if (typeof baseURL === 'string' && baseURL.trim().length > 0) {
    try {
      const parsed = new URL(baseURL.trim())
      // 安全：凭据只走 apiKeyEnv / Keychain，绝不允许塞进 URL 的 userinfo（会随日志/备份泄漏）。
      if (parsed.username.length > 0 || parsed.password.length > 0) {
        errors.push(`${what}.baseURL 不能包含用户名/密码（凭据走 apiKeyEnv / Keychain）`)
      }
    } catch {
      errors.push(`${what}.baseURL 必须是绝对 URL（http(s)://...）`)
    }
  }
  const apiKeyEnv = raw.apiKeyEnv
  if (apiKeyEnv !== undefined && (typeof apiKeyEnv !== 'string' || !ENV_NAME_PATTERN.test(apiKeyEnv))) {
    errors.push(`${what}.apiKeyEnv 必须是环境变量名（字母 / 数字 / 下划线，不以数字开头）`)
  }
  const models = raw.models
  if (!Array.isArray(models) || models.length === 0) {
    errors.push(`${what}.models 必须是非空数组（每个模型一条）`)
    return errors
  }
  const seen = new Set<string>()
  for (const [index, model] of models.entries()) {
    const at = `${what}.models[${index}]`
    if (!isPlainObject(model)) {
      errors.push(`${at} 必须是对象`)
      continue
    }
    const modelId = model.id
    if (typeof modelId !== 'string' || modelId.trim().length === 0) {
      errors.push(`${at}.id 必须是非空字符串`)
    } else {
      const trimmed = modelId.trim()
      if (/\s/u.test(trimmed)) errors.push(`${at}.id 不能包含空白`)
      if (seen.has(trimmed)) errors.push(`${at}.id ${JSON.stringify(trimmed)} 重复`)
      seen.add(trimmed)
    }
    if (model.name !== undefined && (typeof model.name !== 'string' || model.name.trim().length === 0)) {
      errors.push(`${at}.name 必须是非空字符串`)
    }
    const reasoning = model.reasoning
    if (reasoning !== undefined) {
      if (!isPlainObject(reasoning)) {
        errors.push(`${at}.reasoning 必须是对象（LOW_LATENCY / BALANCED / DEEP → effort）`)
      } else {
        for (const [mode, effort] of Object.entries(reasoning)) {
          if (!isReasoningMode(mode)) errors.push(`${at}.reasoning.${mode} 不是合法推理模式`)
          if (typeof effort !== 'string' || !(DSH_REASONING_EFFORTS as readonly string[]).includes(effort)) {
            errors.push(`${at}.reasoning.${mode} 必须是 ${DSH_REASONING_EFFORTS.join(' / ')} 之一`)
          }
        }
      }
    }
    const reasoningEfforts = model.reasoningEfforts
    const declaredEfforts = new Set<string>()
    if (reasoningEfforts !== undefined) {
      if (!Array.isArray(reasoningEfforts) || reasoningEfforts.length === 0) {
        errors.push(`${at}.reasoningEfforts 必须是非空数组（${DSH_REASONING_EFFORTS.join(' / ')}）`)
      } else {
        for (const effort of reasoningEfforts) {
          if (typeof effort !== 'string' || !(DSH_REASONING_EFFORTS as readonly string[]).includes(effort)) {
            errors.push(`${at}.reasoningEfforts 含非法档位 ${JSON.stringify(effort)}（只认 ${DSH_REASONING_EFFORTS.join(' / ')}）`)
          } else if (declaredEfforts.has(effort)) {
            errors.push(`${at}.reasoningEfforts 重复 ${JSON.stringify(effort)}`)
          } else {
            declaredEfforts.add(effort)
          }
        }
      }
    }
    // 语义映射只能指向「声明支持」的档位：否则路由会下发一个模型不支持的 effort。
    if (declaredEfforts.size > 0 && isPlainObject(reasoning)) {
      for (const [mode, effort] of Object.entries(reasoning)) {
        if (typeof effort === 'string' && (DSH_REASONING_EFFORTS as readonly string[]).includes(effort) && !declaredEfforts.has(effort)) {
          errors.push(`${at}.reasoning.${mode} 映射到 ${effort}，但 ${at}.reasoningEfforts 没有声明该档位`)
        }
      }
    }
    const modalities = model.modalities
    if (modalities !== undefined) {
      if (!Array.isArray(modalities) || modalities.length === 0) {
        errors.push(`${at}.modalities 必须是非空数组（${MODEL_MODALITIES.join(' / ')}）`)
      } else {
        const seenModalities = new Set<string>()
        for (const modality of modalities) {
          if (typeof modality !== 'string' || !isModelModality(modality)) {
            errors.push(`${at}.modalities 含非法模态 ${JSON.stringify(modality)}（只认 ${MODEL_MODALITIES.join(' / ')}）`)
          } else if (seenModalities.has(modality)) {
            errors.push(`${at}.modalities 重复 ${JSON.stringify(modality)}`)
          } else {
            seenModalities.add(modality)
          }
        }
      }
    }
    const contextWindow = model.contextWindow
    if (contextWindow !== undefined && (!Number.isInteger(contextWindow) || (contextWindow as number) <= 0)) {
      errors.push(`${at}.contextWindow 必须是正整数（tokens）`)
    }
  }
  return errors
}

/** provider 表（id → 条目）的形状错误。 */
export function validateModelProviderTable(raw: unknown): string[] {
  if (!isPlainObject(raw)) return ['modelProviders 必须是对象（provider id → 条目）']
  const errors: string[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (!isPlainObject(value)) {
      errors.push(`modelProviders.${key} 必须是对象`)
      continue
    }
    if (value.id !== key) errors.push(`modelProviders.${key}.id 必须与键名一致（收到 ${JSON.stringify(value.id)}）`)
    errors.push(...validateModelProviderConfig(value, `modelProviders.${key}`))
  }
  return errors
}

/** 归一化（已校验）：去空白、排序模型、保留显式字段。 */
export function normalizeModelProviderConfig(raw: unknown): ModelProviderConfig {
  const source = raw as Record<string, unknown>
  const id = String(source.id).trim()
  const models = (source.models as unknown[]).map((model) => {
    const entry = model as Record<string, unknown>
    const reasoning = isPlainObject(entry.reasoning) ? (entry.reasoning as Record<string, string>) : undefined
    const reasoningEfforts = Array.isArray(entry.reasoningEfforts)
      ? DSH_REASONING_EFFORTS.filter((effort) => (entry.reasoningEfforts as unknown[]).includes(effort))
      : undefined
    const modalities = Array.isArray(entry.modalities)
      ? MODEL_MODALITIES.filter((modality) => (entry.modalities as unknown[]).includes(modality))
      : undefined
    return {
      id: String(entry.id).trim(),
      ...(typeof entry.name === 'string' ? { name: entry.name.trim() } : {}),
      ...(reasoning === undefined
        ? {}
        : {
            reasoning: Object.fromEntries(
              MODEL_REASONING_MODES
                .filter((mode) => typeof reasoning[mode] === 'string')
                .map((mode) => [mode, reasoning[mode] as string]),
            ) as Partial<Record<RouteReasoningMode, string>>,
          }),
      ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      ...(modalities === undefined ? {} : { modalities }),
      ...(typeof entry.contextWindow === 'number' && Number.isInteger(entry.contextWindow) && entry.contextWindow > 0
        ? { contextWindow: entry.contextWindow }
        : {}),
    }
  })
  const protocol = typeof source.protocol === 'string' && isProviderProtocol(source.protocol.trim().toLowerCase())
    ? (source.protocol.trim().toLowerCase() as ProviderProtocol)
    : undefined
  const api = typeof source.api === 'string' && isProviderProtocol(source.api.trim().toLowerCase())
    ? source.api.trim().toLowerCase()
    : undefined
  return {
    id,
    ...(typeof source.displayName === 'string' ? { displayName: source.displayName.trim() } : {}),
    ...(typeof source.apiKeyEnv === 'string' ? { apiKeyEnv: source.apiKeyEnv } : {}),
    ...(typeof source.baseURL === 'string' ? { baseURL: source.baseURL.trim() } : {}),
    ...(api === undefined ? {} : { api }),
    ...(protocol === undefined ? {} : { protocol }),
    models,
  }
}

/** 合并 provider 表（后者覆盖前者；内置条目由调用方决定是否可覆盖）。 */
export function mergeProviderTables(base: ModelProviderTable, patch: ModelProviderTable): ModelProviderTable {
  return Object.freeze({ ...base, ...patch })
}

// ───────────────────────── 目录 ─────────────────────────

export interface CatalogModel {
  /** 可直接用于 `/model` / `model_route_id` 的 id：有别名时用别名，否则 `provider/model`。 */
  routeId: string
  provider: string
  model: string
  name: string
  alias: boolean
  reasoning: Partial<Record<RouteReasoningMode, string>>
  modalities?: ModelModality[]
  contextWindow?: number
}

/**
 * 可用模型目录：provider 清单（含部署面当前模型）× 路由别名。
 *
 * 顺序：provider 清单顺序（内置在前），别名条目按 provider/model 对应位置展示；
 * 只有别名、清单里没有对应模型的条目（部署方显式注入的路由）追加在末尾。
 */
export function buildModelCatalog(input: {
  providers: ModelProviderTable
  routes: ModelRouteTable
  implicit?: ImplicitModelTarget
}): CatalogModel[] {
  const providers = input.implicit === undefined
    ? input.providers
    : withImplicitProvider(input.providers, input.implicit)
  const aliases = new Map<string, { routeId: string; reasoning: Partial<Record<RouteReasoningMode, string>> }>()
  for (const [routeId, route] of Object.entries(input.routes)) {
    aliases.set(`${route.provider}/${route.model}`, { routeId, reasoning: route.reasoning ?? {} })
  }
  const catalog: CatalogModel[] = []
  const used = new Set<string>()
  for (const provider of Object.values(providers)) {
    for (const model of provider.models) {
      const key = `${provider.id}/${model.id}`
      const alias = aliases.get(key)
      used.add(key)
      catalog.push({
        routeId: alias?.routeId ?? key,
        provider: provider.id,
        model: model.id,
        name: model.name ?? model.id,
        alias: alias !== undefined,
        reasoning: { ...(model.reasoning ?? {}) },
        ...(model.modalities === undefined ? {} : { modalities: [...model.modalities] }),
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      })
    }
  }
  for (const [key, alias] of aliases) {
    if (used.has(key)) continue
    const slash = key.indexOf('/')
    catalog.push({
      routeId: alias.routeId,
      provider: key.slice(0, slash),
      model: key.slice(slash + 1),
      name: alias.routeId,
      alias: true,
      reasoning: { ...alias.reasoning },
    })
  }
  return catalog
}

function withImplicitProvider(
  providers: ModelProviderTable,
  implicit: ImplicitModelTarget,
): ModelProviderTable {
  const existing = providers[implicit.provider]
  if (existing !== undefined && existing.models.some((model) => model.id === implicit.model)) return providers
  const patched: ModelProviderConfig = existing === undefined
    ? { id: implicit.provider, displayName: implicit.provider, models: [{ id: implicit.model }] }
    : { ...existing, models: [...existing.models, { id: implicit.model }] }
  return { ...providers, [implicit.provider]: patched }
}

// ───────────────────────── 选择解析 ─────────────────────────

export interface ModelTarget {
  /** 用户输入的原值（别名或 provider/model；落库 / 事件里写这个）。 */
  routeId: string
  provider: string
  model: string
  /** 别名或 provider 条目声明的档位映射（可能为空）。 */
  reasoning: Partial<Record<RouteReasoningMode, string>>
  source: 'alias' | 'explicit'
}

export interface ModelSelection extends ModelTarget {
  reasoningMode?: RouteReasoningMode
  reasoningEffort?: string
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

function lookupAlias(routes: ModelRouteTable, routeId: string): { routeId: string; entry: ModelRouteTable[string] } | null {
  if (routes[routeId] !== undefined) return { routeId, entry: routes[routeId]! }
  const lower = routeId.toLowerCase()
  for (const [key, entry] of Object.entries(routes)) {
    if (key.toLowerCase() === lower) return { routeId: key, entry }
  }
  return null
}

/**
 * 解析一个模型目标（别名或 `provider/model`），并做**fail loud** 校验：
 * provider 必须在目录里（或等于部署面当前 provider），model 必须在该 provider 清单里
 * （或等于部署面当前模型）。返回的 `reasoning` 只来自模型 / 别名声明。
 */
export function parseModelTarget(
  raw: string,
  input: { providers: ModelProviderTable; routes: ModelRouteTable; implicit?: ImplicitModelTarget },
): ParseResult<ModelTarget> {
  const target = raw.trim()
  if (target.length === 0) return { ok: false, error: '模型不能为空' }
  const alias = lookupAlias(input.routes, target)
  if (alias !== null) {
    return {
      ok: true,
      value: {
        routeId: alias.routeId,
        provider: alias.entry.provider,
        model: alias.entry.model,
        reasoning: { ...(alias.entry.reasoning ?? {}) },
        source: 'alias',
      },
    }
  }
  const slash = target.indexOf('/')
  if (slash <= 0 || slash === target.length - 1) {
    return {
      ok: false,
      error: `未知模型 ${JSON.stringify(target)}：用路由别名或 provider/model（例：deepseek-flash、deepseek/deepseek-flash）`,
    }
  }
  const provider = target.slice(0, slash).trim()
  const model = target.slice(slash + 1).trim()
  if (provider.length === 0 || model.length === 0 || /\s/u.test(provider) || /\s/u.test(model)) {
    return { ok: false, error: `模型 ${JSON.stringify(target)} 不是合法的 provider/model（段内不能有空白）` }
  }
  const providers = input.implicit === undefined
    ? input.providers
    : withImplicitProvider(input.providers, input.implicit)
  const entry = providers[provider]
  if (entry === undefined) {
    return {
      ok: false,
      error: `未知 provider ${JSON.stringify(provider)}：可用 ${Object.keys(providers).join(' / ')}（新增用 /provider add）`,
    }
  }
  const modelEntry = entry.models.find((candidate) => candidate.id === model)
  if (modelEntry === undefined) {
    const isImplicit = input.implicit?.provider === provider && input.implicit.model === model
    if (!isImplicit) {
      return {
        ok: false,
        error: `provider ${provider} 没有模型 ${JSON.stringify(model)}：可用 ${entry.models.map((candidate) => candidate.id).join(' / ') || '（空）'}`,
      }
    }
  }
  return {
    ok: true,
    value: {
      routeId: target,
      provider,
      model,
      reasoning: { ...(modelEntry?.reasoning ?? {}) },
      source: 'explicit',
    },
  }
}

/** 给目标套上推理档位（未声明该档位 → fail loud，不静默当成「没选」）。 */
export function applyReasoningMode(target: ModelTarget, rawMode: string | undefined): ParseResult<ModelSelection> {
  if (rawMode === undefined || rawMode.trim().length === 0) return { ok: true, value: { ...target } }
  const mode = rawMode.trim().toUpperCase()
  if (!isReasoningMode(mode)) {
    return { ok: false, error: `未知推理档位 ${JSON.stringify(rawMode)}：可用 ${MODEL_REASONING_MODES.join(' / ')}` }
  }
  const effort = target.reasoning[mode]
  if (typeof effort !== 'string') {
    return {
      ok: false,
      error: `模型 ${target.routeId} 没有声明 ${mode} 档位`
        + `（已声明：${Object.keys(target.reasoning).join(' / ') || '无'}）。`
        + '要换模型但不想钉档位，请省略档位（只写路由）；要用深度思考请换一个声明该档位的模型。',
    }
  }
  if (!(DSH_REASONING_EFFORTS as readonly string[]).includes(effort)) {
    return { ok: false, error: `模型 ${target.routeId} 的 ${mode} 档位映射 ${JSON.stringify(effort)} 不是 dsh 合法值` }
  }
  return { ok: true, value: { ...target, reasoningMode: mode, reasoningEffort: effort } }
}

/** 目录里的模型是否声明了任一推理档位（渲染用）。 */
export function reasoningModesOf(model: Pick<CatalogModel, 'reasoning'>): RouteReasoningMode[] {
  return MODEL_REASONING_MODES.filter((mode) => typeof model.reasoning[mode] === 'string')
}

export const HEALTH_LIGHT_LABEL: Readonly<Record<'GREEN' | 'YELLOW' | 'RED', string>> = Object.freeze({
  GREEN: '绿',
  YELLOW: '黄',
  RED: '红',
})
