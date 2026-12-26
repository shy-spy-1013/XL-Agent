import type { Context } from './composition.ts'
import { DEEPSEEK_MODELS, DEEPSEEK_PROVIDER } from './chat-layers.ts'
import type { ModelProviderTable } from './model-config.ts'
import { ProviderRegistry } from './model-providers.ts'
import {
  buildPiAiProviderRoutes,
  providerRouteBlocker,
  type BuiltProviderRoutes,
  type PiAiProviderRoute,
} from './model-llm-routes.ts'
import {
  activeRunEndpointPins,
  buildPinnedProviderRoutes,
  publishPinnedRouteAliases,
  type RunEndpointPin,
} from './run-endpoint-pinning.ts'


/** llm-pi-ai 的组合行 id（`chatLayers` 插入的那一行）。 */
export const LLM_PI_AI_ENTRY_ID = 'llm-pi-ai'

/** 入口启动时读到的 Provider 面（read 失败 = 表缺省 + 原因；不抛错，不阻断启动）。 */
export interface ConfiguredProviders {
  /** 合并后的 Provider 表（内置 + 自定义）；读取失败时缺省。 */
  table?: ModelProviderTable
  /** 启动 hydrate 用的引用名（去重由 hydrate 自己负责）；读取失败时只有默认 Provider。 */
  refs: Array<{ id: string; apiKeyEnv?: string }>
  /** 读取失败原因（人话；调用方决定只 warn 一次）。 */
  error?: string
}

/**
 * 读一次 `providers.json`（内置 + 自定义），同一份结果同时供「启动 hydrate」与
 * 「llm 路由构建」使用——**只读一次、只 warn 一次**（坏文件不该打印两遍）。
 */
export function readConfiguredProviders(options: { path?: string } = {}): ConfiguredProviders {
  const registry = new ProviderRegistry(options.path === undefined ? {} : { path: options.path })
  try {
    const table = registry.table()
    return { table, refs: Object.values(table) }
  } catch (error) {
    return {
      refs: [{ id: DEEPSEEK_PROVIDER, apiKeyEnv: 'DEEPSEEK_API_KEY' }],
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/** 部署面输出上限（按 provider / model id 查；没有声明 = 不写入，交给 catalog / 路由默认）。 */
export function deploymentMaxTokens(providerId: string, modelId: string): number | undefined {
  if (providerId !== DEEPSEEK_PROVIDER) return undefined
  return DEEPSEEK_MODELS.find((model) => model.id === modelId)?.maxTokens
}

/**
 * `providers.json` 表 → llm-pi-ai `providers` 配置（T01 纯函数 + 部署面输出上限）。
 *
 * 只补**声明过**的输出上限；模型没声明就不写（不猜）。
 */
export function buildProviderRoutes(table: ModelProviderTable): BuiltProviderRoutes {
  const built = buildPiAiProviderRoutes(table)
  const routes: Record<string, PiAiProviderRoute> = {}
  for (const [id, route] of Object.entries(built.routes)) {
    routes[id] = {
      ...route,
      defaultInput: route.defaultInput ?? ['text', 'image'],
      models: route.models.map((model) => {
        const maxTokens = deploymentMaxTokens(id, model.id)
        return maxTokens === undefined ? model : { ...model, maxTokens }
      }),
    }
  }
  return { routes: Object.freeze(routes), diagnostics: built.diagnostics }
}

/** llm-pi-ai 行的 config（`providers` 是唯一字段）。 */
export function providersConfigOf(built: BuiltProviderRoutes): { providers: Readonly<Record<string, PiAiProviderRoute>> } {
  return { providers: built.routes }
}

export interface ProviderRoutesSyncResult {
  /** 是否真的提交给了运行中的 llm-pi-ai 行。false = 组合里没有该行（纯传输夹具 / 已卸载）。 */
  applied: boolean
  /** 本次写入的**基础** route 键（确定性顺序；不含活跃 Run 的端点钉别名）。 */
  routes: string[]
  /** 本次写入的活跃 Run 端点钉别名（P2-1；空 = 没有 Run 需要固定端点）。 */
  pinnedRoutes: string[]
  /** 不能接线的 provider 原因（人话；调用方负责进日志 / 健康原因）。 */
  diagnostics: BuiltProviderRoutes['diagnostics']
  /** 端点钉没建成的如实原因（人话；不阻断，调用方负责进日志）。 */
  pinNotes: string[]
  /** `applied:false` 的原因（人话；不抛错——配置已落盘，重启仍生效）。 */
  reason?: string
}

/**
 * 把当前 `providers.json` 的 routes 提交给运行中的 llm-pi-ai 行（组合重建，非热替换实例）。
 *
 * 语义（契约 §3）：
 * - **活跃 Run 的端点 + 凭证引用不变（P2-1）**：快照端点与当前配置不同的 Run 会拿到一条
 *   **别名路由**（快照 baseURL + 快照凭证引用名），请求路径按别名钉住；配置相同则不建别名，
 *   行为与现状逐字节一致；
 * - **新 Run 用新配置**：新 Run 的快照就是此刻的配置，解析到的是基础路由；
 * - 失败只报告不抛：providers.json 已经写成功，重启后同样生效（不把「重建失败」谎报成「保存失败」）。
 *
 * `options.pins` 只给测试 / 特殊调用方显式指定；默认从 ctx 上 TaskRuntime 发布的来源读
 *（入口的 `/provider` 与网页 CRUD 都走同一个 `syncProviderRoutes(ctx, table)`）。
 */
export async function syncProviderRoutes(
  ctx: Context,
  table: ModelProviderTable,
  options: { pins?: readonly RunEndpointPin[] } = {},
): Promise<ProviderRoutesSyncResult> {
  const built = buildProviderRoutes(table)
  const pinned = buildPinnedProviderRoutes({
    baseRoutes: built.routes,
    table,
    pins: options.pins ?? activeRunEndpointPins(ctx),
  })
  const baseRoutes = Object.keys(built.routes)
  const pinnedRoutes = [...pinned.aliases.values()]
  const loader = (ctx as unknown as { loader?: { entries(): Iterable<{ options: { id: string }; update(options: { config: unknown }): Promise<void> }> } }).loader
  if (loader === undefined) {
    return {
      applied: false,
      routes: [],
      pinnedRoutes: [],
      diagnostics: built.diagnostics,
      pinNotes: [...pinned.notes],
      reason: '当前上下文没有 loader（组合未就绪）',
    }
  }
  const entry = [...loader.entries()].find((candidate) => candidate.options.id === LLM_PI_AI_ENTRY_ID)
  if (entry === undefined) {
    return {
      applied: false,
      routes: [],
      pinnedRoutes: [],
      diagnostics: built.diagnostics,
      pinNotes: [...pinned.notes],
      reason: `组合里没有 ${LLM_PI_AI_ENTRY_ID} 行（纯传输夹具）：routes 只存在 providers.json，重启后接入`,
    }
  }
  try {
    // volatile 字段更新：插件收到 loader/volatile-update 后调用 registerAdapter(...).replace(routes)，
    // 不卸载行、不中断会话（普通字段没变时 cordis 不会重挂插件）。
    // **必须传可变副本**：schemastery 校验会在嵌套 dict 上就地改写键，冻结对象会抛
    // 「Cannot assign to read only property」（配置更新被静默忽略，界面还会以为成功了）。
    await entry.update({ config: structuredClone(providersConfigOf({ routes: pinned.routes, diagnostics: built.diagnostics })) })
    // 校验真的生效：插件在 volatile 更新里自行决定是否报错（loader 只记日志），
    // 这里以 llm 服务实际登记的路由为准，避免把「静默没生效」报成 applied。
    const live = (ctx as unknown as { llm?: { listProviders?(): Array<{ id: string }> } }).llm
    const registered = live?.listProviders === undefined ? [] : live.listProviders().map((provider) => provider.id)
    const missing = Object.keys(pinned.routes).filter((id) => !registered.includes(id))
    if (missing.length > 0) {
      // routes 已被替换但别名没登记：清掉映射（请求按现行路由走，不指向不存在的别名）。
      publishPinnedRouteAliases(ctx, new Map())
      return {
        applied: false,
        routes: [],
        pinnedRoutes: [],
        diagnostics: built.diagnostics,
        pinNotes: [...pinned.notes],
        reason: `llm 组合没有登记 route：${missing.join(', ')}（providers.json 已保存，重启后生效）`,
      }
    }
    publishPinnedRouteAliases(ctx, pinned.aliases)
    return {
      applied: true,
      routes: baseRoutes,
      pinnedRoutes,
      diagnostics: built.diagnostics,
      pinNotes: [...pinned.notes],
    }
  } catch (error) {
    return {
      applied: false,
      routes: [],
      pinnedRoutes: [],
      diagnostics: built.diagnostics,
      pinNotes: [...pinned.notes],
      reason: `组合重建失败（providers.json 已保存，重启后生效）：${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * 诊断 → 人话（日志 / 健康原因共用；同一份 diagnostics 只格式化一次）。
 * `missing_base_url` 只是警告（catalog 路由可用默认端点），不影响接线。
 */
export function providerRouteDiagnosticLines(
  diagnostics: readonly { providerId: string; message: string }[],
): string[] {
  return diagnostics.map((diagnostic) => `provider ${diagnostic.providerId}: ${diagnostic.message}`)
}

/** 某 provider 不能接线的首条硬原因（`missing_base_url` 不算硬原因）。 */
export function providerRouteBlockerMessage(built: BuiltProviderRoutes, providerId: string): string | undefined {
  return providerRouteBlocker(built, providerId)?.message
}
