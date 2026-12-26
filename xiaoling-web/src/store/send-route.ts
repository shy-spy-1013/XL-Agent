import type { ModelCatalogResponse } from '@personal/event-bus/board-contract'
import type { CredentialStatusView, ProviderAdminView } from '@personal/event-bus/credential-contract'


export type ExecutionRouteSource = 'run' | 'selection' | 'workspace' | 'default'

export interface ExecutionRoute {
  routeId: string
  provider: string
  model: string
  source: ExecutionRouteSource
}

export type ExecutionRouteResolution =
  | { kind: 'known'; route: ExecutionRoute }
  | { kind: 'unknown'; reason: string }

/** 只取本判定需要的目录字段（SSR / 单测可传最小对象）。 */
export type ModelCatalogLike = Pick<
  ModelCatalogResponse,
  'available' | 'providers' | 'routes' | 'models' | 'selection' | 'boundWorkspace'
>

function unknown(reason: string): ExecutionRouteResolution {
  return { kind: 'unknown', reason }
}

function matchesRoute(entry: { id?: string; routeId?: string; provider: string; model: string }, routeId: string): boolean {
  return entry.id === routeId || entry.routeId === routeId || `${entry.provider}/${entry.model}` === routeId
}

/**
 * 把 route id（别名或显式 `provider/model`）解析成目录里的真实 provider/model。
 * 目录里找不到 = unknown（不拿名字硬猜）。
 */
function routeInCatalog(catalog: ModelCatalogLike, routeId: string): { routeId: string; provider: string; model: string } | null {
  const route = catalog.routes.find((entry) => matchesRoute(entry, routeId))
  if (route !== undefined) return { routeId, provider: route.provider, model: route.model }
  const model = catalog.models.find((entry) => matchesRoute(entry, routeId))
  if (model !== undefined) return { routeId, provider: model.provider, model: model.model }
  return null
}

/**
 * 解析除「活跃 Run 快照」之外的三层路由。
 *
 * 会话选择失效（目录里已没有）→ unknown（服务端会回落，但前端不假装知道落到哪）；
 * 工作区路由同理。默认路由只在唯一内置 Provider 能被识别时给出。
 */
export function executionRouteOf(catalog: ModelCatalogLike | null | undefined): ExecutionRouteResolution {
  if (catalog === null || catalog === undefined) return unknown('模型目录尚未加载')
  if (catalog.available !== true) return unknown('模型目录不可用')

  const selection = catalog.selection ?? null
  if (selection !== null) {
    if (selection.provider.length === 0 || selection.model.length === 0) {
      return unknown('会话选择的模型缺少 provider/model')
    }
    const resolved = routeInCatalog(catalog, selection.routeId)
    if (resolved !== null) {
      return {
        kind: 'known',
        route: {
          routeId: selection.routeId,
          provider: resolved.provider,
          model: resolved.model,
          source: 'selection',
        },
      }
    }
    // 显式 `provider/model` 形态：目录的 models 里有这对 provider/model 才算可用。
    const explicit = catalog.models.some((entry) => entry.provider === selection.provider && entry.model === selection.model)
    if (!explicit) return unknown('会话选择的模型不在当前目录')
    return {
      kind: 'known',
      route: {
        routeId: selection.routeId.length > 0 ? selection.routeId : `${selection.provider}/${selection.model}`,
        provider: selection.provider,
        model: selection.model,
        source: 'selection',
      },
    }
  }

  const workspaceRouteId = catalog.boundWorkspace?.routeId ?? null
  if (workspaceRouteId !== null && workspaceRouteId.length > 0) {
    const resolved = routeInCatalog(catalog, workspaceRouteId)
    if (resolved === null) return unknown('工作区路由不在当前目录')
    return { kind: 'known', route: { ...resolved, source: 'workspace' } }
  }

  const builtins = catalog.providers.filter((provider) => provider.source === 'builtin')
  if (builtins.length !== 1) return unknown('无法唯一确定部署默认 Provider')
  const builtin = builtins[0]!
  const model = builtin.models[0]
  if (model === undefined) return unknown('部署默认 Provider 没有模型目录')
  const alias = catalog.routes.find((route) => route.provider === builtin.id && route.model === model.id)
  return {
    kind: 'known',
    route: {
      routeId: alias?.id ?? `${builtin.id}/${model.id}`,
      provider: builtin.id,
      model: model.id,
      source: 'default',
    },
  }
}

export interface CredentialBlock {
  /** Provider 声明的凭证引用名（env / Keychain / 文件同一引用）。 */
  ref: string
}

/**
 * 只回答一个问题：这个路由对应 Provider 的凭证是否**明确未配置**。
 *
 * - Provider 不在 `providerList` / 凭证状态缺失 / 没有 `apiKeyEnv` → null（未知或不需要凭证）；
 * - `configured === true` → null；
 * - `configured === false` → 返回引用名（唯一可拦截形态）。
 */
export function credentialBlockForRoute(input: {
  route: ExecutionRoute
  providers: readonly ProviderAdminView[] | null | undefined
  credentials: Readonly<Record<string, CredentialStatusView>>
}): CredentialBlock | null {
  if (input.providers === null || input.providers === undefined) return null
  const provider = input.providers.find((entry) => entry.id === input.route.provider)
  if (provider === undefined) return null
  const ref = provider.apiKeyEnv
  if (ref === undefined || ref.length === 0) return null
  const status = input.credentials[ref] ?? provider.credential
  if (status === undefined || status.configured !== false) return null
  return { ref }
}

export type SendRouteGate =
  | { kind: 'allow'; reason: string }
  | { kind: 'block'; route: ExecutionRoute; credentialRef: string }

/**
 * 发送前置门的唯一判定。
 *
 * 只有「发起会话 = web-default」且 `activeRun === false`（读面已加载且明确没有活跃 Run）、
 * 本会话没有模型失败前科、路由可确定、凭证明确未配置，五条同时成立才拦截；其余全部放行。
 * 非默认会话不启用本门：`bus/modelCatalog` 无参固定读 web-default，不能拿它的会话选择
 * 去判其它对话；由服务端缺凭证类型化错误 + 错误卡人话承接。
 */
export function sendRouteGate(input: {
  /** 只有网页默认会话启用本门；其他会话的路由解析作用域不同（`bus/modelCatalog` 无参固定读 web-default）。 */
  isWebDefaultSession: boolean
  /** `null` = 执行视图尚未加载（未知），同样不拦截。 */
  activeRun: boolean | null
  /** 本会话是否已有错误消息（可能是降级 / override 前科）。 */
  hasModelFailure: boolean
  route: ExecutionRouteResolution
  providers: readonly ProviderAdminView[] | null | undefined
  credentials: Readonly<Record<string, CredentialStatusView>>
}): SendRouteGate {
  if (!input.isWebDefaultSession) {
    return { kind: 'allow', reason: '非网页默认会话：不启用发送前凭证门（目录读面固定读 web-default，不能跨会话判路由）' }
  }
  if (input.activeRun !== false) {
    return { kind: 'allow', reason: '活跃 Run 的路由快照未在前端读面暴露，或执行视图尚未加载' }
  }
  if (input.hasModelFailure) {
    return { kind: 'allow', reason: '本会话已有模型失败前科，降级覆盖可能生效' }
  }
  if (input.route.kind === 'unknown') {
    return { kind: 'allow', reason: `将执行路由不确定：${input.route.reason}` }
  }
  const block = credentialBlockForRoute({
    route: input.route.route,
    providers: input.providers,
    credentials: input.credentials,
  })
  if (block === null) {
    return { kind: 'allow', reason: '凭证已配置 / 不需要凭证 / 状态未知' }
  }
  return { kind: 'block', route: input.route.route, credentialRef: block.ref }
}
