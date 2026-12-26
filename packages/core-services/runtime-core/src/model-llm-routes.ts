import {
  PROVIDER_PROTOCOLS,
  providerProtocolOf,
  type ModelProviderConfig,
  type ModelProviderModel,
  type ModelProviderTable,
  type ProviderProtocol,
} from './model-config.ts'
import type { PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'


/** 一个模型的 llm-pi-ai 声明（只含我们敢声明的字段）。 */
export interface PiAiModelRoute {
  id: string
  name?: string
  contextWindow?: number
  /**
   * 输出上限（tokens）。**不从 `providers.json` 来**（不在可持久化能力字段里）：
   * 集成层把部署面声明的上限补进来（`provider-wiring.ts`），保持旧组合的请求体不变。
   */
  maxTokens?: number
  /** 请求模态；缺省 = 未知（交给 catalog 默认，**不**硬塞 text）。 */
  input?: Array<'text' | 'image'>
  /** dsh thinking level → 线协议拼写；只含模型真实声明的档位。 */
  reasoningEfforts?: Record<string, string>
}

/** 一个 provider 的 llm-pi-ai 声明（`providers` 字典值，键 = provider 路由名）。 */
export interface PiAiProviderRoute {
  displayName?: string
  apiKeyEnv?: string
  api?: ProviderProtocol
  baseURL?: string
  /** 缺省模态（未显式声明 modalities 的自定义模型按文本+图片先尝试直发）。 */
  defaultInput?: Array<'text' | 'image'>
  models: PiAiModelRoute[]
}

/**
 * 编译期兼容断言：本文件的 route 形状可以直接作为 dsh `PiAiProviderProfile`
 * （集成者零转换地塞进 llm-pi-ai 的 `providers` 配置 / `PiAiAdapter` 的 profiles）。
 * dsh 升级把 profile 字段名改坏时，这里先失败，而不是等运行期路由静默丢掉。
 */
type AssertRouteProfileCompatible<T extends PiAiProviderProfile> = T
export type PiAiRouteProfileCompatibility = AssertRouteProfileCompatible<PiAiProviderRoute>

/** 不可接线的 provider 原因（不静默：健康灯与配置面都要能看到）。 */
export type ProviderRouteDiagnosticCode =
  | 'unknown_protocol'
  | 'missing_protocol'
  | 'missing_base_url'
  | 'no_models'

export interface ProviderRouteDiagnostic {
  providerId: string
  code: ProviderRouteDiagnosticCode
  message: string
}

export interface BuiltProviderRoutes {
  /** 可直接作为 llm-pi-ai `providers` 配置（route key → profile）；只含可接线的 provider。 */
  routes: Readonly<Record<string, PiAiProviderRoute>>
  /** 被跳过 / 有风险的 provider（原因人话，不抛错——一个坏 provider 不该拖垮其余）。 */
  diagnostics: readonly ProviderRouteDiagnostic[]
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function modelRouteOf(model: ModelProviderModel): PiAiModelRoute {
  const efforts = Array.isArray(model.reasoningEfforts) && model.reasoningEfforts.length > 0
    // 去重 + 保留声明顺序（配置面已校验值域；这里再挡一次坏值，不把垃圾塞给 pi-ai）。
    ? [...new Set(model.reasoningEfforts)].map((effort) => [effort, effort] as const)
    : undefined
  return {
    id: model.id,
    ...(model.name === undefined ? {} : { name: model.name }),
    ...(positiveInteger(model.contextWindow) ? { contextWindow: model.contextWindow } : {}),
    ...(model.modalities === undefined || model.modalities.length === 0
      ? {}
      : { input: [...new Set(model.modalities)] }),
    ...(efforts === undefined ? {} : { reasoningEfforts: Object.fromEntries(efforts) }),
  }
}

/**
 * `providers.json` 表 → llm-pi-ai `providers` 配置（纯函数，确定性顺序：输入表顺序）。
 *
 * 跳过规则（都进 diagnostics，**不静默**）：
 * - 协议未声明 / 不认识 → 跳过（不猜协议；注册到适配器会让整集合解析失败）；
 * - 没有 `baseURL` 且不是安装目录已有的 catalog 路由（本层不 import pi-ai catalog，
 *   所以只给 warning 不跳过——catalog 路由（如 deepseek）本来就不需要 baseURL）。
 */
export function buildPiAiProviderRoutes(table: ModelProviderTable): BuiltProviderRoutes {
  const routes: Record<string, PiAiProviderRoute> = {}
  const diagnostics: ProviderRouteDiagnostic[] = []

  for (const provider of Object.values(table) as ModelProviderConfig[]) {
    const protocol = providerProtocolOf(provider)
    const declared = provider.protocol ?? provider.api
    if (protocol === undefined) {
      diagnostics.push({
        providerId: provider.id,
        code: declared === undefined ? 'missing_protocol' : 'unknown_protocol',
        message: declared === undefined
          ? `provider ${provider.id} 未声明线协议（protocol），不接线；可用 ${PROVIDER_PROTOCOLS.join(' / ')}`
          : `provider ${provider.id} 的协议 ${JSON.stringify(declared)} 不受支持（只认 ${PROVIDER_PROTOCOLS.join(' / ')}），不接线`,
      })
      continue
    }
    if (provider.models.length === 0) {
      diagnostics.push({
        providerId: provider.id,
        code: 'no_models',
        message: `provider ${provider.id} 没有模型清单，不接线`,
      })
      continue
    }
    if (provider.baseURL === undefined) {
      diagnostics.push({
        providerId: provider.id,
        code: 'missing_base_url',
        message: `provider ${provider.id} 未声明 baseURL：只有安装目录已知的 catalog 路由（如 deepseek）能用默认端点，自定义端点请补 baseURL`,
      })
    }
    routes[provider.id] = {
      ...(provider.displayName === undefined ? {} : { displayName: provider.displayName }),
      ...(provider.apiKeyEnv === undefined ? {} : { apiKeyEnv: provider.apiKeyEnv }),
      api: protocol,
      ...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
      models: provider.models.map(modelRouteOf),
    }
  }

  return { routes: Object.freeze(routes), diagnostics: Object.freeze(diagnostics) }
}

/** routes 的 provider 键（`registerAdapter` 的 routes 参数；确定性顺序）。 */
export function piAiRouteKeys(routes: Readonly<Record<string, PiAiProviderRoute>>): string[] {
  return Object.keys(routes)
}

/**
 * 某 provider 为何不能接线（健康 / 配置面用；undefined = 可接线，或根本不在表里）。
 * 只回答 diagnostics 里的第一条，避免渲染层自己拼原因。
 */
export function providerRouteBlocker(
  built: BuiltProviderRoutes,
  providerId: string,
): ProviderRouteDiagnostic | undefined {
  return built.diagnostics.find((diagnostic) => diagnostic.providerId === providerId
    && diagnostic.code !== 'missing_base_url')
}
