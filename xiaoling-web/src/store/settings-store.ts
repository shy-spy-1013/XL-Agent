import type {
  MemoryListResponse,
  MemoryMutationResponse,
  ModelCatalogResponse,
  ModelRouteSetResponse,
  ModelSelectResponse,
  SettingsExecutionResponse,
  SettingsGuardrailResponse,
  SettingsGuardrailThresholdsView,
  SettingsOverviewResponse,
} from '@personal/event-bus/board-contract'
import type { SetFallbackModelResponse, SetCrossProviderFailoverResponse } from '../protocol/failover-contract.ts'
import { create } from 'zustand'
import { rpc, type RpcOutcome } from '../protocol/rpc.ts'
import { redactSecretText, registerSecretDigests } from '../ui/secret-redaction.ts'
import { actorSessionArg, currentActorSessionId, sessionActorArg } from './actor-session.ts'


export type SettingsNotice = { kind: 'ok' | 'error'; text: string; code?: string }
export type SettingsBusy = 'execution' | 'model' | 'fallback' | 'route' | 'guardrail' | 'memory' | null
export type SettingsSectionError = { code: string; message: string } | null

export type CatalogRefreshStatus = 'ok' | 'failed' | 'superseded'

export interface SettingsStore {
  overview: SettingsOverviewResponse | null
  catalog: ModelCatalogResponse | null
  memory: MemoryListResponse | null
  loading: boolean
  overviewError: SettingsSectionError
  catalogError: SettingsSectionError
  memoryError: SettingsSectionError
  notice: SettingsNotice | null
  busy: SettingsBusy
  fetchAll(): Promise<void>
  /** 只重取模型目录（Provider 增删成功后复用既有 `bus/modelCatalog` 读面）。 */
  fetchCatalog(redactSecrets?: readonly string[]): Promise<CatalogRefreshStatus>
  applyExecution(input: { interactionMode?: string; autonomy?: string }): Promise<boolean>
  selectModel(routeId: string, reasoningMode?: string, sessionId?: string): Promise<boolean>
  setFallbackModel(routeId: string | null, sessionId: string): Promise<SettingsSectionError>
  setCrossProviderFailover(enabled: boolean, sessionId: string): Promise<SettingsSectionError>
  setWorkspaceRoute(routeId: string, reasoningMode?: string): Promise<boolean>
  saveGuardrail(thresholds: SettingsGuardrailThresholdsView, expectedVersion: number): Promise<boolean>
  approveMemory(assetId: string, expectedVersion?: number, scope?: string): Promise<boolean>
  rejectMemory(assetId: string, expectedVersion?: number): Promise<boolean>
  setNotice(notice: SettingsNotice | null): void
}

async function safeRpc<T>(endpoint: string, args: Record<string, unknown> = {}): Promise<RpcOutcome<T>> {
  try {
    return await rpc<T>(endpoint, args)
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: { code: 'settings/unreachable', message: error instanceof Error ? error.message : String(error) },
    }
  }
}

function failureOf(outcome: { status: number; error?: { code: string; message: string } }, fallback: string): { code: string; message: string } {
  return outcome.error ?? { code: `${fallback}-http-${outcome.status}`, message: `${fallback}（HTTP ${outcome.status}）` }
}

function sanitizeSectionError(error: { code: string; message: string }, secrets: readonly string[]): { code: string; message: string } {
  return {
    code: redactSecretText(error.code, secrets),
    message: redactSecretText(error.message, secrets),
  }
}

function sanitizeCatalog(catalog: ModelCatalogResponse, secrets: readonly string[]): ModelCatalogResponse {
  return {
    ...catalog,
    ...(catalog.reason === undefined ? {} : { reason: redactSecretText(catalog.reason, secrets) }),
    models: catalog.models.map((model) => (
      model.light?.reason === undefined
        ? model
        : { ...model, light: { ...model.light, reason: redactSecretText(model.light.reason, secrets) } }
    )),
  }
}

function lightText(light: 'GREEN' | 'YELLOW' | 'RED'): string {
  return light === 'GREEN' ? '绿' : light === 'YELLOW' ? '黄' : '红'
}

/** 设置页的一次性命令 id：跨端 / 双击由服务端回执去重（UI 只负责给稳定 id）。 */
function memoryCommandId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `mem_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/** 模型目录请求代际：切会话 / 并发刷新时只允许最新一次响应落库。 */
let catalogRequestSeq = 0
/** 全量刷新请求代际：防止慢响应在切会话或新刷新后倒灌 overview / loading 状态。 */
let fetchAllRequestSeq = 0

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  overview: null,
  catalog: null,
  memory: null,
  loading: false,
  overviewError: null,
  catalogError: null,
  memoryError: null,
  notice: null,
  busy: null,

  async fetchAll() {
    const allSeq = fetchAllRequestSeq + 1
    fetchAllRequestSeq = allSeq
    const seq = catalogRequestSeq + 1
    catalogRequestSeq = seq
    const targetSessionId = currentActorSessionId()
    const actor = sessionActorArg()
    set({ loading: true })
    const [overview, catalog, memory] = await Promise.all([
      safeRpc<SettingsOverviewResponse>('bus/settingsOverview', { ...actor }),
      safeRpc<ModelCatalogResponse>('bus/modelCatalog', { ...actor }),
      safeRpc<MemoryListResponse>('bus/memoryList'),
    ])
    const sameSession = currentActorSessionId() === targetSessionId
    const overviewFresh = allSeq === fetchAllRequestSeq && sameSession
    const catalogFresh = seq === catalogRequestSeq && sameSession
    const memoryFresh = allSeq === fetchAllRequestSeq
    set((state) => ({
      overview: overviewFresh ? (overview.ok ? overview.value : null) : state.overview,
      overviewError: overviewFresh ? (overview.ok ? null : failureOf(overview, 'bus/settingsOverview')) : state.overviewError,
      catalog: catalogFresh ? (catalog.ok ? sanitizeCatalog(catalog.value, []) : null) : state.catalog,
      catalogError: catalogFresh ? (catalog.ok ? null : sanitizeSectionError(failureOf(catalog, 'bus/modelCatalog'), [])) : state.catalogError,
      memory: memoryFresh ? (memory.ok ? memory.value : null) : state.memory,
      memoryError: memoryFresh ? (memory.ok ? null : failureOf(memory, 'bus/memoryList')) : state.memoryError,
      loading: allSeq === fetchAllRequestSeq ? false : state.loading,
    }))
  },

  async fetchCatalog(redactSecrets = []) {
    /**
     * P1-4：目录读面按**当前会话**（`sessionActorArg`）取模型选择。
     * 切会话后迟到的旧响应绝不能覆盖新会话的模型选择，否则顶栏会显示别人的模型。
     * 若被更新请求覆盖（superseded），必须明确告知调用方，不能误按共享状态宣告成功。
     */
    registerSecretDigests(redactSecrets)
    const seq = catalogRequestSeq + 1
    catalogRequestSeq = seq
    const targetSessionId = currentActorSessionId()
    const catalog = await safeRpc<ModelCatalogResponse>('bus/modelCatalog', { ...sessionActorArg() })
    if (seq !== catalogRequestSeq || currentActorSessionId() !== targetSessionId) return 'superseded'
    set((state) => ({
      // 刷新失败保留上一份目录（不把「读不到」显示成「没有模型」），只报告错误。
      catalog: catalog.ok ? sanitizeCatalog(catalog.value, redactSecrets) : state.catalog,
      catalogError: catalog.ok ? null : sanitizeSectionError(failureOf(catalog, 'bus/modelCatalog'), redactSecrets),
    }))
    return catalog.ok ? 'ok' : 'failed'
  },

  async applyExecution(input) {
    if (get().busy !== null) return false
    set({ busy: 'execution' })
    try {
      // 读面（fetchAll → settingsOverview）按当前会话，写面也必须落到同一会话，不能读 A 写 B。
      const outcome = await safeRpc<SettingsExecutionResponse>('bus/settingsExecution', { ...input, ...sessionActorArg() })
      if (!outcome.ok) {
        const failure = failureOf(outcome, 'bus/settingsExecution')
        set({ notice: { kind: 'error', text: `执行设置没有保存：${failure.message}`, code: failure.code } })
        return false
      }
      const value = outcome.value
      const parts = [
        input.interactionMode === undefined ? null : `交互模式 ${value.mode}`,
        input.autonomy === undefined ? null : `自主权 ${value.autonomy}`,
      ].filter((part): part is string => part !== null)
      set({
        notice: {
          kind: 'ok',
          text: `${parts.join('，') || '设置已保存'}。${value.note}`,
        },
      })
      await get().fetchAll()
      return true
    } finally {
      set({ busy: null })
    }
  },

  async selectModel(routeId, reasoningMode, sessionId) {
    if (get().busy !== null) return false
    if (sessionId !== undefined && sessionId !== currentActorSessionId()) {
      set({ notice: { kind: 'error', text: '当前对话已切换，请重新选择。', code: 'session/changed' } })
      return false
    }
    set({ busy: 'model', notice: null })
    try {
      const outcome = await safeRpc<ModelSelectResponse>('bus/modelSelect', {
        routeId,
        ...(reasoningMode === undefined ? {} : { reasoningMode }),
        ...(sessionId === undefined ? sessionActorArg() : { sessionId }),
      })
      if (!outcome.ok) {
        const failure = sanitizeSectionError(failureOf(outcome, 'bus/modelSelect'), [])
        set({ notice: { kind: 'error', text: `模型选择没有保存：${failure.message}`, code: failure.code } })
        return false
      }
      const value = outcome.value
      set({
        notice: {
          kind: 'ok',
          text: `会话模型已切到 ${value.selection.routeId}（健康灯：${lightText(value.health.light)}）。`
            + (value.activeRunUnchanged ? '活跃 Run 保持启动时的模型，新 Run 生效。' : '下一次 Run 按新模型启动。'),
        },
      })
      // 晓灵切换仅刷新当前会话目录，朋友版不请求无权读取的设置总览。
      if (sessionId === undefined) await get().fetchAll()
      else await get().fetchCatalog()
      return true
    } finally {
      set({ busy: null })
    }
  },

  async setFallbackModel(routeId, sessionId) {
    const changed = { code: 'session/changed', message: '当前对话已切换，请重新选择。' }
    if (sessionId !== currentActorSessionId()) return changed
    if (get().busy !== null) return { code: 'settings/busy', message: '另一项设置正在保存。' }
    set({ busy: 'fallback' })
    try {
      const outcome = await safeRpc<SetFallbackModelResponse>('bus/setFallbackModel', { routeId, sessionId })
      if (currentActorSessionId() !== sessionId) return changed
      if (!outcome.ok) return sanitizeSectionError(failureOf(outcome, 'bus/setFallbackModel'), [])
      if (!outcome.value?.ok) return { code: 'bus/model-invalid', message: '服务未确认保存。' }
      // 写回执已生效。后续目录读取失败时也保留回执值，避免误导用户再次提交。
      const { fallbackRouteId } = outcome.value
      set(({ catalog }) => ({ catalog: catalog && { ...catalog, fallbackRouteId } }))
      await get().fetchCatalog()
      return currentActorSessionId() === sessionId ? null : changed
    } finally {
      set({ busy: null })
    }
  },

  async setCrossProviderFailover(enabled, sessionId) {
    const changed = { code: 'session/changed', message: '当前对话已切换，请重新选择。' }
    if (sessionId !== currentActorSessionId()) return changed
    if (get().busy !== null) return { code: 'settings/busy', message: '另一项设置正在保存。' }
    set({ busy: 'fallback' })
    try {
      const outcome = await safeRpc<SetCrossProviderFailoverResponse>('bus/setCrossProviderFailover', { enabled, sessionId })
      if (currentActorSessionId() !== sessionId) return changed
      if (!outcome.ok) return sanitizeSectionError(failureOf(outcome, 'bus/setCrossProviderFailover'), [])
      if (!outcome.value?.ok) return { code: 'bus/model-invalid', message: '服务未确认保存。' }
      // 写回执已生效。后续目录读取失败时也保留回执值，避免误导用户再次提交。
      const { allowCrossProviderSameModel } = outcome.value
      set(({ catalog }) => ({ catalog: catalog && { ...catalog, allowCrossProviderSameModel } }))
      await get().fetchCatalog()
      return currentActorSessionId() === sessionId ? null : changed
    } finally {
      set({ busy: null })
    }
  },

  async setWorkspaceRoute(routeId, reasoningMode) {
    const workspaceId = get().catalog?.boundWorkspace?.workspaceId
    if (workspaceId === undefined) {
      set({ notice: { kind: 'error', text: '当前网页会话没有绑定工作区：先在终端 /use 一个工作区再设默认路由' } })
      return false
    }
    if (get().busy !== null) return false
    set({ busy: 'route' })
    try {
      const outcome = await safeRpc<ModelRouteSetResponse>('bus/modelRouteSet', {
        workspaceId,
        routeId,
        ...(reasoningMode === undefined ? {} : { reasoningMode }),
      })
      if (!outcome.ok) {
        const failure = failureOf(outcome, 'bus/modelRouteSet')
        set({ notice: { kind: 'error', text: `工作区默认路由没有保存：${failure.message}`, code: failure.code } })
        return false
      }
      const value = outcome.value
      set({
        notice: {
          kind: 'ok',
          text: `工作区 ${value.workspaceId} 默认路由已保存为 ${value.routeId}${value.reasoningMode === undefined ? '' : ` / ${value.reasoningMode}`}。`
            + (value.reasoningModeOmitted ? '目标模型未声明该档位，只写路由、不钉档位。' : '')
            + (value.clearedSelection ? '已清除会话级 /model 选择。' : '')
            + (value.applied === null ? ` ${value.applyNote ?? ''}` : ' 已按显式应用语义接续。')
            + (value.applyError === undefined ? '' : ` 接续失败：${value.applyError}`),
        },
      })
      await get().fetchAll()
      return true
    } finally {
      set({ busy: null })
    }
  },

  async saveGuardrail(thresholds, expectedVersion) {
    if (get().busy !== null) return false
    set({ busy: 'guardrail' })
    try {
      const outcome = await safeRpc<SettingsGuardrailResponse>('bus/settingsGuardrail', { thresholds, expectedVersion })
      if (!outcome.ok) {
        const failure = failureOf(outcome, 'bus/settingsGuardrail')
        if (failure.code === 'bus/guardrail-stale') {
          set({
            notice: {
              kind: 'error',
              text: `版本冲突：${failure.message}（已刷新，请确认最新值后重试）`,
              code: failure.code,
            },
          })
          await get().fetchAll()
          return false
        }
        set({ notice: { kind: 'error', text: `护栏配置没有保存：${failure.message}`, code: failure.code } })
        return false
      }
      const value = outcome.value
      set({
        notice: {
          kind: 'ok',
          text: `护栏配置已保存为 v${value.version}（上一版 v${value.previousVersion ?? '—'}）。并发上限立即生效；单任务上限按任务计，其余上限从最新设置读取；已开始的执行轮次沿用旧版本。`,
        },
      })
      await get().fetchAll()
      return true
    } finally {
      set({ busy: null })
    }
  },

  async approveMemory(assetId, expectedVersion, scope) {
    return mutateMemory(set, get, 'bus/memoryApprove', assetId, '已批准记忆资产：同任务的后续步骤即可看到生效规则', expectedVersion, scope)
  },

  async rejectMemory(assetId, expectedVersion) {
    return mutateMemory(set, get, 'bus/memoryReject', assetId, '已拒绝记忆草案（不生效）', expectedVersion)
  },

  setNotice(notice) {
    set({ notice })
  },
}))

async function mutateMemory(
  set: (partial: Partial<SettingsStore>) => void,
  get: () => SettingsStore,
  endpoint: 'bus/memoryApprove' | 'bus/memoryReject',
  assetId: string,
  okText: string,
  expectedVersion?: number,
  scope?: string,
): Promise<boolean> {
  if (get().busy !== null) return false
  set({ busy: 'memory' })
  try {
    const outcome = await safeRpc<MemoryMutationResponse>(endpoint, {
      assetId,
      commandId: memoryCommandId(),
      ...(expectedVersion === undefined ? {} : { expectedAssetVersion: expectedVersion }),
      ...(scope === undefined || scope.length === 0 ? {} : { approvedScope: scope }),
      ...actorSessionArg(),
    })
    if (!outcome.ok) {
      const failure = failureOf(outcome, endpoint)
      set({ notice: { kind: 'error', text: `${failure.code}：${failure.message}` } })
      return false
    }
    const value = outcome.value
    if (!value.ok) {
      set({
        notice: {
          kind: 'error',
          text: `${value.error?.code ?? 'memory-rejected'}：${value.error?.message ?? '记忆操作没有被受理'}`,
        },
      })
      return false
    }
    set({ notice: { kind: 'ok', text: okText } })
    await get().fetchAll()
    return true
  } finally {
    set({ busy: null })
  }
}
