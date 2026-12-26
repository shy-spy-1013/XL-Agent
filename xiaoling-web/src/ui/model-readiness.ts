import { useEffect, useState } from 'react'
import type { ModelCatalogResponse } from '@personal/event-bus/board-contract'
import type { CredentialStatusView, ProviderAdminView } from '@personal/event-bus/credential-contract'
import { useProviderStore } from '../store/provider-store.ts'
import { credentialBlockForRoute, executionRouteOf } from '../store/send-route.ts'
import { useConversationControls } from '../store/conversation-controls.ts'
import { composerCommandPort } from './ComposerRuntime.ts'

/**
 * 空态「去设置模型」的**只读**模型可用性判定（NOV26-CHAT-POLISH · D3）。
 *
 * 硬口径（沿用 send-route / ComposerScope 的诚实语义）：
 * - 只有**明确不可用**才显示入口：模型目录不可用 / 目录没有可选路由 / 将执行路由的
 *   Provider 凭证明确 `configured === false`；
 * - **unknown 不显示**：目录尚未读取、读取失败、路由无法唯一确定、凭证状态未读到——
 *   都不把「不知道」说成「没模型」。
 *
 * 读面只用既有：`bus/modelCatalog`（经 composer 命令端口）+ `bus/providerList`（Provider
 * store 既有读面）。不新增后端端点、不新建第二事实源。
 */

export type ModelUnavailableCause = 'catalog-unavailable' | 'no-route' | 'missing-credential'

export type ModelReadiness =
  | { kind: 'unknown'; reason: string }
  | { kind: 'available'; routeId: string }
  | { kind: 'unavailable'; cause: ModelUnavailableCause; detail: string }

export const MODEL_READINESS_UNKNOWN: ModelReadiness = { kind: 'unknown', reason: '模型可用性尚未读取' }

/**
 * 该目录的「将执行路由」是否需要读 Provider 凭证表才能判定。
 *
 * 目录本身带 `apiKeyEnv`：没有引用名的 Provider（stub / 本地免鉴权）不需要凭证，
 * 直接按可用处理，省掉一次 `bus/providerList` 读面（也避免测试夹具无该端口时退成 unknown）。
 */
export function needsProviderCredentialRead(catalog: ModelCatalogResponse): boolean {
  if (catalog.available !== true) return false
  const route = executionRouteOf(catalog)
  if (route.kind === 'unknown') return false
  const provider = catalog.providers.find((entry) => entry.id === route.route.provider)
  // 目录没给出该 Provider 的声明：仍按需要凭证处理，让 providerList 给出确定事实（读不到 → unknown）。
  if (provider === undefined) return true
  return provider.apiKeyEnv !== undefined && provider.apiKeyEnv.length > 0
}

/**
 * 纯判定（Node / 单测可传最小对象）。
 *
 * 顺序：目录事实 → 可选路由 → 将执行路由 → 凭证。前两步任一明确不可用就停，
 * 不再依赖 providerList（省一次读面调用，也让「目录不可用」不因凭证读不到而退成 unknown）。
 */
export function modelReadinessOf(input: {
  catalog: ModelCatalogResponse | null
  providers: readonly ProviderAdminView[] | null
  credentials: Readonly<Record<string, CredentialStatusView>>
}): ModelReadiness {
  const { catalog } = input
  if (catalog === null) return { kind: 'unknown', reason: '模型目录尚未读取' }
  if (catalog.available !== true) {
    const reason = catalog.reason === undefined || catalog.reason.length === 0 ? null : `（${catalog.reason}）`
    return {
      kind: 'unavailable',
      cause: 'catalog-unavailable',
      detail: `模型目录不可用${reason ?? ''}：打开「设置 → 模型与思考」检查模型接入`,
    }
  }
  if (catalog.routes.length === 0 && catalog.models.length === 0) {
    return {
      kind: 'unavailable',
      cause: 'no-route',
      detail: '模型目录没有可选路由：打开「设置 → 模型与思考」添加或选择一个模型',
    }
  }
  const route = executionRouteOf(catalog)
  if (route.kind === 'unknown') return { kind: 'unknown', reason: route.reason }
  // 目录声明该 Provider 不需要凭证（没有 apiKeyEnv）：不依赖 providerList。
  if (!needsProviderCredentialRead(catalog)) return { kind: 'available', routeId: route.route.routeId }
  // 凭证状态读不到 ≠ 缺凭证：保留 unknown，不显示入口。
  if (input.providers === null) return { kind: 'unknown', reason: 'Provider 凭证状态尚未读取' }
  const block = credentialBlockForRoute({ route: route.route, providers: input.providers, credentials: input.credentials })
  if (block !== null) {
    return {
      kind: 'unavailable',
      cause: 'missing-credential',
      detail: `「${route.route.routeId}」还没有配置凭证：打开「设置 → 模型与思考」配置`,
    }
  }
  return { kind: 'available', routeId: route.route.routeId }
}

/**
 * 空态用的读面 hook：只有 `enabled`（空对话且非归档只读）时读取。
 *
 * 复用既有读面：
 * - `composerCommandPort().modelCatalog()`（与输入器同一端口，受控桥）；
 * - `useProviderStore`（与发送前置门同一份 Provider / 凭证状态；已加载则直接复用）。
 */
export function useModelReadiness(enabled: boolean): ModelReadiness {
  const revision = useConversationControls((state) => state.revision)
  const [readiness, setReadiness] = useState<ModelReadiness>(MODEL_READINESS_UNKNOWN)
  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    // 重读期间回到 unknown：不把上一轮（可能已过期的）「缺凭证」继续挂在空态上。
    setReadiness(MODEL_READINESS_UNKNOWN)
    void (async () => {
      const port = composerCommandPort()
      if (port.modelCatalog === undefined) {
        setReadiness({ kind: 'unknown', reason: '当前命令端口不支持模型目录读取' })
        return
      }
      let outcome
      try {
        outcome = await port.modelCatalog()
      } catch {
        // 读取失败保留 unknown：不把「读不到」显示成「没模型」。
        return
      }
      if (cancelled) return
      if (!outcome.ok || outcome.value === null) return
      const catalog = outcome.value
      const catalogHasOptions = catalog.available === true && (catalog.routes.length > 0 || catalog.models.length > 0)
      let providerState = useProviderStore.getState()
      if (catalogHasOptions && needsProviderCredentialRead(catalog) && providerState.providers === null) {
        await providerState.fetchProviders()
        if (cancelled) return
        providerState = useProviderStore.getState()
      }
      setReadiness(modelReadinessOf({
        catalog,
        providers: providerState.providers,
        credentials: providerState.credentials,
      }))
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, revision])
  return readiness
}
