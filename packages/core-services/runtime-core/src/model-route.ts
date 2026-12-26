
/** 推理模式 → dsh `reasoningEffort` 的 id（值域见 dsh-llm 的 THINKING_LEVELS）。 */
export type RouteReasoningMode = 'LOW_LATENCY' | 'BALANCED' | 'DEEP'

export interface ModelRoute {
  provider: string
  model: string
  /**
   * 该路由支持的推理档位映射；缺省 = **不下发** `reasoningEffort`（能力未知不硬塞）。
   * 只声明模型真实支持的档位（否则 dsh 适配器会拒绝请求）。
   */
  reasoning?: Partial<Record<RouteReasoningMode, string>>
}

export type ModelRouteTable = Readonly<Record<string, ModelRoute>>

export interface ProviderModelReasoning {
  id: string
  reasoning?: Partial<Record<RouteReasoningMode, string>>
}

export type ProviderModelCatalog = Readonly<Record<string, readonly ProviderModelReasoning[]>>

/** dsh-llm 接受的 thinking level 闭集（pi-ai 的 THINKING_LEVELS；写错会在请求前被拒）。 */
export const DSH_REASONING_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

export const BUILTIN_DEEPSEEK_REASONING: Readonly<Partial<Record<RouteReasoningMode, string>>> = Object.freeze({
  LOW_LATENCY: 'low',
  BALANCED: 'high',
  DEEP: 'max',
})

export const BUILTIN_MODEL_ROUTES: ModelRouteTable = Object.freeze({
  'deepseek-flash': {
    provider: 'deepseek',
    model: 'deepseek-flash',
    reasoning: BUILTIN_DEEPSEEK_REASONING,
  },
  'deepseek-v4-pro': {
    provider: 'deepseek',
    model: 'deepseek-v4-pro',
    reasoning: BUILTIN_DEEPSEEK_REASONING,
  },
})

export interface ResolvedRoute {
  /** 命中的 route id（事件 / 审计里写原值）。 */
  routeId: string
  provider: string
  model: string
  /** 只在路由声明了对应档位时出现。 */
  reasoningEffort?: string
}

export interface RouteResolution {
  /** 配置里没有 route id（或空串）：不覆盖现行模型。 */
  route: ResolvedRoute | null
  /** route id 非空但解析不到：调用方保留现行模型并留痕（不静默当没配）。 */
  unresolvedRouteId: string | null
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 别名匹配大小写不敏感；显式形态原样保留 provider/model（大小写是 provider 的事）。 */
function lookupAlias(table: ModelRouteTable, routeId: string): ModelRoute | undefined {
  const direct = table[routeId]
  if (direct !== undefined) return direct
  const lower = routeId.toLowerCase()
  for (const [key, value] of Object.entries(table)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

/**
 * 解析 route id。
 *
 * - 缺省 / 空串 / 纯空白 → `{ route: null, unresolvedRouteId: null }`（保持现行模型）；
 * - `provider/model`（各段非空、不含空白）→ 直接采用；
 * - 否则查表（内置别名 + 部署方覆盖）；
 * - 仍查不到 → `unresolvedRouteId`（调用方保留现行模型 + MODEL_FALLBACK 留痕）。
 */
export function resolveModelRoute(
  raw: unknown,
  options: {
    table?: ModelRouteTable
    reasoningMode?: unknown
    providerModels?: ProviderModelCatalog
  } = {},
): RouteResolution {
  if (raw === undefined || raw === null) return { route: null, unresolvedRouteId: null }
  if (typeof raw !== 'string') return { route: null, unresolvedRouteId: String(raw) }
  const routeId = raw.trim()
  if (routeId.length === 0) return { route: null, unresolvedRouteId: null }

  const table = options.table ?? BUILTIN_MODEL_ROUTES
  const alias = lookupAlias(table, routeId)
  const entry = alias ?? parseExplicitRoute(routeId) ?? null
  if (entry === null) return { route: null, unresolvedRouteId: routeId }

  const route: ResolvedRoute = { routeId, provider: entry.provider, model: entry.model }
  const mode = options.reasoningMode
  const reasoning = entry.reasoning
    ?? options.providerModels?.[entry.provider]?.find((model) => model.id === entry.model)?.reasoning
  if (typeof mode === 'string' && reasoning !== undefined) {
    const effort = reasoning[mode as RouteReasoningMode]
    if (typeof effort === 'string' && (DSH_REASONING_EFFORTS as readonly string[]).includes(effort)) {
      route.reasoningEffort = effort
    }
  }
  return { route, unresolvedRouteId: null }
}

/** 显式形态 `provider/model`；段内不允许空白（避免把「人话」当路由）。 */
export function parseExplicitRoute(routeId: string): ModelRoute | null {
  const slash = routeId.indexOf('/')
  if (slash <= 0 || slash === routeId.length - 1) return null
  const provider = routeId.slice(0, slash).trim()
  const model = routeId.slice(slash + 1).trim()
  if (provider.length === 0 || model.length === 0) return null
  if (/\s/u.test(provider) || /\s/u.test(model)) return null
  return { provider, model }
}

/** 只读断言：路由表条目形状（部署方注入时 fail loud，不静默用坏配置）。 */
export function validateModelRouteTable(raw: unknown): string[] {
  const errors: string[] = []
  if (!isPlainObject(raw)) return ['modelRoutes 必须是对象（route id → {provider, model}）']
  for (const [key, value] of Object.entries(raw)) {
    if (key.trim().length === 0) errors.push('modelRoutes 的 route id 不能为空')
    // 显式形态 provider/model 不需要注册；注册成别名会和显式解析冲突（优先级不透明）→ fail loud。
    if (key.includes('/')) errors.push(`modelRoutes.${key} 不能包含 "/"（显式 provider/model 不需要注册别名）`)
    if (!isPlainObject(value)) {
      errors.push(`modelRoutes.${key} 必须是对象`)
      continue
    }
    if (typeof value.provider !== 'string' || value.provider.trim().length === 0) {
      errors.push(`modelRoutes.${key}.provider 必须是非空字符串`)
    }
    if (typeof value.model !== 'string' || value.model.trim().length === 0) {
      errors.push(`modelRoutes.${key}.model 必须是非空字符串`)
    }
    if (value.reasoning !== undefined) {
      if (!isPlainObject(value.reasoning)) {
        errors.push(`modelRoutes.${key}.reasoning 必须是对象（LOW_LATENCY/BALANCED/DEEP → effort）`)
      } else {
        for (const [mode, effort] of Object.entries(value.reasoning)) {
          if (!['LOW_LATENCY', 'BALANCED', 'DEEP'].includes(mode)) {
            errors.push(`modelRoutes.${key}.reasoning.${mode} 不是合法推理模式`)
          }
          if (typeof effort !== 'string' || effort.trim().length === 0) {
            errors.push(`modelRoutes.${key}.reasoning.${mode} 必须是非空字符串`)
          } else if (!(DSH_REASONING_EFFORTS as readonly string[]).includes(effort)) {
            errors.push(
              `modelRoutes.${key}.reasoning.${mode} 必须是 ${DSH_REASONING_EFFORTS.join(' / ')} 之一，收到 ${JSON.stringify(effort)}`,
            )
          }
        }
      }
    }
  }
  return errors
}
