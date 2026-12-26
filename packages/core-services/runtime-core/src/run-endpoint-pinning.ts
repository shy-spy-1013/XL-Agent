import { createHash } from 'node:crypto'
import type { PiAiProviderRoute } from './model-llm-routes.ts'
import { providerProtocolOf, type ModelProviderTable } from './model-config.ts'
import { runRouteEndpointOf, sameRunRouteEndpoint, type RunRouteEndpoint } from './model-run-route.ts'


/** 别名路由键的保留标记：`providers.json` 的 provider id 词表（`[A-Za-z0-9._-]`）不允许 `~`。 */
export const PINNED_ROUTE_MARKER = '~pinned~'

/** 一个活跃 Run 的端点钉（endpoint 来自 `run_route:<runId>` 的 v2 快照）。 */
export interface RunEndpointPin {
  sessionId: string
  runId: string
  /** 逻辑 provider id（快照里的值，也是 session log / 用量账本里的值）。 */
  provider: string
  endpoint: RunRouteEndpoint
}

/** 钉的唯一键（会话 + Run + provider；同一 Run 的同一 provider 只有一个端点）。 */
export function runEndpointPinKey(pin: Pick<RunEndpointPin, 'sessionId' | 'runId' | 'provider'>): string {
  return `${pin.sessionId}\u0000${pin.runId}\u0000${pin.provider}`
}

/**
 * 别名路由 id：确定性（同会话同 Run 同 provider 永远得到同一个 id），
 * 且带保留标记（不与用户配置的 provider id 撞名）。
 */
export function pinnedRouteIdOf(pin: Pick<RunEndpointPin, 'sessionId' | 'runId' | 'provider'>): string {
  const digest = createHash('sha256').update(`${pin.sessionId}\u0000${pin.runId}`).digest('hex').slice(0, 16)
  return `${pin.provider}${PINNED_ROUTE_MARKER}${digest}`
}

/** 该 pin 的端点是否与当前 provider 配置不同（不同才需要别名；相等 = 全局路由本来就对）。 */
export function runEndpointNeedsAlias(table: ModelProviderTable, pin: RunEndpointPin): boolean {
  const provider = table[pin.provider]
  if (provider === undefined) return false
  if (providerProtocolOf(provider) === undefined || provider.models.length === 0) return false
  return !sameRunRouteEndpoint(pin.endpoint, runRouteEndpointOf(table, pin.provider))
}

export interface BuildPinnedProviderRoutesInput {
  /** 当前可接线的 provider routes（键 = 逻辑 provider id）。 */
  baseRoutes: Readonly<Record<string, PiAiProviderRoute>>
  table: ModelProviderTable
  pins: readonly RunEndpointPin[]
}

export interface BuiltPinnedProviderRoutes {
  /** baseRoutes + 差异别名（可直接提交给 llm-pi-ai 的 `providers`）。 */
  routes: Readonly<Record<string, PiAiProviderRoute>>
  /** pinKey → 别名路由 id（只含**真的加了别名**的 pin）。 */
  aliases: ReadonlyMap<string, string>
  /** 没能建别名的原因（人话；不抛错——请求按现状可解释地失败，不静默换端点）。 */
  notes: readonly string[]
}

/**
 * 把活跃 Run 的端点钉合并进 routes（纯函数）。
 *
 * 规则：
 * - 端点与当前配置相同 → 不加别名（全局路由已经是快照端点）；
 * - provider 不在可接线清单（被删 / 协议坏 / 无模型）→ 不加（记 note）；
 * - 只覆盖快照里**存在**的字段（快照只有凭证引用名 / baseURL 时，另一个字段沿用当前配置）。
 */
export function buildPinnedProviderRoutes(input: BuildPinnedProviderRoutesInput): BuiltPinnedProviderRoutes {
  const routes: Record<string, PiAiProviderRoute> = { ...input.baseRoutes }
  const aliases = new Map<string, string>()
  const notes: string[] = []
  for (const pin of input.pins) {
    const base = input.baseRoutes[pin.provider]
    if (base === undefined) {
      notes.push(
        `Run ${pin.runId} 的 Provider ${pin.provider} 不在可接线清单（已删除 / 协议未声明 / 没有模型）：`
        + '无法固定端点，该 Run 的后续调用按现行组合处理（不会静默换到别的 provider）',
      )
      continue
    }
    if (!runEndpointNeedsAlias(input.table, pin)) continue
    const aliasId = pinnedRouteIdOf(pin)
    routes[aliasId] = Object.freeze({
      ...base,
      ...(pin.endpoint.baseURL === undefined ? {} : { baseURL: pin.endpoint.baseURL }),
      ...(pin.endpoint.credentialRef === undefined ? {} : { apiKeyEnv: pin.endpoint.credentialRef }),
      models: base.models,
      displayName: base.displayName ?? `Run 端点钉（${pin.provider}）`,
    })
    aliases.set(runEndpointPinKey(pin), aliasId)
  }
  return { routes: Object.freeze(routes), aliases, notes: Object.freeze(notes) }
}

// ───────────────────── 组合上下文上的发布面（不新增服务） ─────────────────────

/**
 * 活跃 pin 的来源与已生效的别名映射挂在 ctx 上（WeakMap，不新增 cordis 服务、不进组合快照）。
 *
 * 为什么用 WeakMap 而不是新服务：
 * - 别名映射是**运行时真相**（`syncProviderRoutes` 成功提交后才写），不是可配置项；
 * - 入口 / CLI / 测试都调用同一个 `syncProviderRoutes(ctx, table)`，不需要到处传 runtime；
 * - ctx 销毁后条目自动回收，不留全局状态。
 */
const PIN_SOURCES = new WeakMap<object, () => readonly RunEndpointPin[]>()
const PIN_ALIASES = new WeakMap<object, ReadonlyMap<string, string>>()
const EMPTY_ALIASES: ReadonlyMap<string, string> = new Map()

/** TaskRuntime 构造时发布「当前活跃 Run 的 pin 来源」。 */
export function publishRunEndpointPins(ctx: object, source: () => readonly RunEndpointPin[]): void {
  PIN_SOURCES.set(ctx, source)
}

/** 运行时销毁时摘掉来源（避免迟到 sync 读到已释放的 runtime）。 */
export function unpublishRunEndpointPins(ctx: object): void {
  PIN_SOURCES.delete(ctx)
  PIN_ALIASES.delete(ctx)
}

export function activeRunEndpointPins(ctx: object): readonly RunEndpointPin[] {
  const source = PIN_SOURCES.get(ctx)
  if (source === undefined) return []
  try {
    return source()
  } catch {
    return []
  }
}

/** 已生效的 pinKey → 别名路由 id（`syncProviderRoutes` 成功提交后写入）。 */
export function pinnedRouteAliases(ctx: object): ReadonlyMap<string, string> {
  return PIN_ALIASES.get(ctx) ?? EMPTY_ALIASES
}

export function publishPinnedRouteAliases(ctx: object, aliases: ReadonlyMap<string, string>): void {
  PIN_ALIASES.set(ctx, aliases)
}
