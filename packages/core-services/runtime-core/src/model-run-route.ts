import type { ModelProviderTable } from './model-config.ts'
import type { ResolvedRoute } from './model-route.ts'


/** Run 冻结的端点层（凭证只记引用名；两个字段都可能缺省 = 该边界未知 / 不需要）。 */
export interface RunRouteEndpoint {
  /** 凭证引用名（环境变量名 / Keychain 名），不是 key 值。 */
  credentialRef?: string
  /** Provider 端点（Run 启动时的值）。 */
  baseURL?: string
}

/** `session_settings` 里的 Run 路由快照（版本 2 = 含 endpoint 层）。 */
export interface RunRouteSnapshot {
  version: number
  routeId: string
  provider: string
  model: string
  reasoningEffort?: string
  /** null = 快照里没有 endpoint 层（旧 Run / provider 未声明端点）。 */
  endpoint: RunRouteEndpoint | null
}

/** 当前写入版本；读到没有 `version` 的旧值按 1 处理。 */
export const RUN_ROUTE_SNAPSHOT_VERSION = 2

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function normalizeEndpoint(raw: unknown): RunRouteEndpoint | null {
  if (!isPlainObject(raw)) return null
  const endpoint: RunRouteEndpoint = {
    ...(nonEmptyString(raw.credential_ref) ? { credentialRef: raw.credential_ref.trim() } : {}),
    ...(nonEmptyString(raw.base_url) ? { baseURL: raw.base_url.trim() } : {}),
  }
  return Object.keys(endpoint).length === 0 ? null : endpoint
}

/**
 * 从 provider 配置表取一个 provider 的端点层（Run 启动时调用一次即冻结）。
 * 查不到 / 两个字段都没声明 → null（不编造端点）。
 */
export function runRouteEndpointOf(providers: ModelProviderTable, providerId: string): RunRouteEndpoint | null {
  const provider = providers[providerId]
  if (provider === undefined) return null
  const endpoint: RunRouteEndpoint = {
    ...(provider.apiKeyEnv === undefined ? {} : { credentialRef: provider.apiKeyEnv }),
    ...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
  }
  return Object.keys(endpoint).length === 0 ? null : endpoint
}

/** 构造新 Run 的快照（`endpoint` 由调用方在 Run 启动时从当时的 provider 表取）。 */
export function buildRunRouteSnapshot(input: {
  route: ResolvedRoute
  endpoint?: RunRouteEndpoint | null
}): RunRouteSnapshot {
  return {
    version: RUN_ROUTE_SNAPSHOT_VERSION,
    routeId: input.route.routeId,
    provider: input.route.provider,
    model: input.route.model,
    ...(input.route.reasoningEffort === undefined ? {} : { reasoningEffort: input.route.reasoningEffort }),
    endpoint: input.endpoint ?? null,
  }
}

/** 快照 → `session_settings.value`（snake_case 与既有 `run_route` 字段一致）。 */
export function serializeRunRouteSnapshot(snapshot: RunRouteSnapshot): Record<string, unknown> {
  return {
    version: snapshot.version,
    route_id: snapshot.routeId,
    provider: snapshot.provider,
    model: snapshot.model,
    ...(snapshot.reasoningEffort === undefined ? {} : { reasoning_effort: snapshot.reasoningEffort }),
    ...(snapshot.endpoint === null
      ? {}
      : {
          endpoint: {
            ...(snapshot.endpoint.credentialRef === undefined ? {} : { credential_ref: snapshot.endpoint.credentialRef }),
            ...(snapshot.endpoint.baseURL === undefined ? {} : { base_url: snapshot.endpoint.baseURL }),
          },
        }),
  }
}

/**
 * 读回快照（含旧格式）：字段不全 / 形状非法 → null（调用方保留现行模型并留痕）。
 * 旧快照（无 `version` / 无 `endpoint`）按 v1 读回，`endpoint: null`，**不补写**。
 */
export function parseRunRouteSnapshot(raw: unknown): RunRouteSnapshot | null {
  if (!isPlainObject(raw)) return null
  if (!nonEmptyString(raw.provider) || !nonEmptyString(raw.model)) return null
  const provider = raw.provider.trim()
  const model = raw.model.trim()
  const version = typeof raw.version === 'number' && Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1
  return {
    version,
    routeId: nonEmptyString(raw.route_id) ? raw.route_id.trim() : `${provider}/${model}`,
    provider,
    model,
    ...(nonEmptyString(raw.reasoning_effort) ? { reasoningEffort: raw.reasoning_effort.trim() } : {}),
    endpoint: normalizeEndpoint(raw.endpoint),
  }
}

/** 两个端点层是否相同（自证「配置变更不影响旧 Run」用；不比较秘密——这里本来就没有秘密）。 */
export function sameRunRouteEndpoint(
  left: RunRouteEndpoint | null | undefined,
  right: RunRouteEndpoint | null | undefined,
): boolean {
  return (left?.credentialRef ?? null) === (right?.credentialRef ?? null)
    && (left?.baseURL ?? null) === (right?.baseURL ?? null)
}
