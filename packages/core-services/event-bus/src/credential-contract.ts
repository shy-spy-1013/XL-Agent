
// ───────────────────────── 端点名（integrator 在 service.ts 注册） ─────────────────────────

export const PROVIDER_ADMIN_ENDPOINTS = {
  list: 'bus/providerList',
  create: 'bus/providerCreate',
  update: 'bus/providerUpdate',
  remove: 'bus/providerRemove',
  credentialDescribe: 'bus/credentialDescribe',
  credentialWrite: 'bus/credentialWrite',
  /** 真实健康事实（T01 探测；握手 + 小真实请求，带 checkedAt）。 */
  health: 'bus/providerHealth',
} as const

// ───────────────────────── 词表 ─────────────────────────

/** 模型能力：只声明真实支持的能力；缺省 = 未知（不冒充 text）。 */
export const MODEL_MODALITIES = ['text', 'image'] as const
export type ModelModality = (typeof MODEL_MODALITIES)[number]

/** Provider 线协议族（与 llm-pi-ai 的三条适配器一致）。 */
export const PROVIDER_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages'] as const
export type ProviderProtocol = (typeof PROVIDER_PROTOCOLS)[number]

export const PROVIDER_REASONING_MODES = ['LOW_LATENCY', 'BALANCED', 'DEEP'] as const
export type ProviderReasoningMode = (typeof PROVIDER_REASONING_MODES)[number]

/** Provider id：不能含 `/`（显式路由靠第一个 `/` 分段），不能含空白。 */
export const PROVIDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
/** 凭证引用名 = 环境变量名（POSIX 标识符）。 */
export const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u

/** 秘密输入上限：远超任何真实 API key，只用于拒绝明显异常的超大请求体。 */
export const MAX_SECRET_LENGTH = 16_384

export type CredentialSourceView = 'env' | 'keychain' | 'file' | 'seam'
export type CredentialWriteTarget = 'keychain' | 'file'

// ───────────────────────── 视图（只含非敏感字段） ─────────────────────────

/** 凭证状态：没有承载明文的槽位（结构上就泄漏不了）。 */
export interface CredentialStatusView {
  ref: string
  configured: boolean
  source?: CredentialSourceView
  masked?: string
}

/** 模型目录条目（能力字段缺省 = 未知，不硬塞）。 */
export interface ProviderModelView {
  id: string
  name?: string
  reasoning?: Partial<Record<ProviderReasoningMode, string>>
  modalities?: ModelModality[]
  contextWindow?: number
  reasoningEfforts?: string[]
}

/** Provider 管理视图：凭证只给引用名与状态，永不带值。 */
export interface ProviderAdminView {
  id: string
  displayName?: string
  apiKeyEnv?: string
  baseURL?: string
  api?: string
  /** Provider 级协议族（与 api 同源时的显式别名；缺省 = 由 api 推断）。 */
  protocol?: string
  source: 'builtin' | 'custom'
  models: ProviderModelView[]
  /** 该 Provider 凭证引用的当前状态（没有 apiKeyEnv 时缺省）。 */
  credential?: CredentialStatusView
}

// ───────────────────────── 写入输入 ─────────────────────────

export interface ProviderModelInput {
  id: string
  name?: string
  reasoning?: Partial<Record<ProviderReasoningMode, string>>
  modalities?: ModelModality[]
  contextWindow?: number
  reasoningEfforts?: string[]
}

/** create / update 的完整条目输入（update 也按完整条目提交，避免「部分字段」歧义）。 */
export interface ProviderInput {
  id: string
  displayName?: string
  apiKeyEnv?: string
  baseURL?: string
  api?: string
  protocol?: string
  models: ProviderModelInput[]
}

export interface CredentialWriteInput {
  ref: string
  /** 明文只在请求体里出现一次；服务端写完只回掩码，不落日志、不进响应。 */
  secret: string
  target: CredentialWriteTarget
}

// ───────────────────────── 回执 ─────────────────────────

export interface ProviderErrorView {
  code: string
  message: string
}

export interface ProviderListResponse {
  generatedAt: number
  providers: ProviderAdminView[]
  /**
   * 当前运行面是否能持久化能力字段。false = 底层 Provider 配置还没扩展（T01/集成者），
   * 页面仍可编辑但会明确提示「保存后能力字段会被丢弃」，不假装保存成功。
   */
  capabilityPersistence: boolean
  capabilityNote?: string
}

export type ProviderMutationResponse =
  | { ok: true; provider: ProviderAdminView }
  | { ok: false; error: ProviderErrorView }

export type ProviderRemoveResponse =
  | { ok: true; id: string }
  | { ok: false; error: ProviderErrorView }

export interface CredentialDescribeResponse {
  credential: CredentialStatusView
}

export type CredentialWriteResponse =
  | {
      ok: true
      credential: CredentialStatusView
      target: CredentialWriteTarget
      /** 环境覆盖 / 旧文件残留等如实提示；不含秘密。 */
      note?: string
    }
  | { ok: false; error: ProviderErrorView }

// ───────────────────────── 纯校验 ─────────────────────────

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isReasoningMode(value: string): value is ProviderReasoningMode {
  return (PROVIDER_REASONING_MODES as readonly string[]).includes(value)
}

function isModality(value: string): value is ModelModality {
  return (MODEL_MODALITIES as readonly string[]).includes(value)
}

function optionalNonEmptyString(value: unknown, at: string, errors: string[]): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim().length === 0) {
    errors.push(`${at} 必须是非空字符串`)
    return undefined
  }
  return value.trim()
}

/** 校验并归一化 create / update 输入；空数组 = 合法输入，errors 非空 = 拒绝。 */
export function normalizeProviderInput(raw: unknown): { ok: true; value: ProviderInput } | { ok: false; errors: string[] } {
  const errors: string[] = []
  if (!isPlainObject(raw)) return { ok: false, errors: ['provider 输入必须是对象'] }

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (id.length === 0) errors.push('provider.id 必须是非空字符串')
  else if (!PROVIDER_ID_PATTERN.test(id)) {
    errors.push(`provider.id ${JSON.stringify(id)} 不合法：只允许字母数字与 . _ -（≤64 字符，不含 /）`)
  }

  const displayName = optionalNonEmptyString(raw.displayName, 'provider.displayName', errors)
  const apiKeyEnv = optionalNonEmptyString(raw.apiKeyEnv, 'provider.apiKeyEnv', errors)
  if (apiKeyEnv !== undefined && !CREDENTIAL_REF_PATTERN.test(apiKeyEnv)) {
    errors.push('provider.apiKeyEnv 必须是环境变量名（字母 / 数字 / 下划线，不以数字开头）')
  }
  const baseURL = optionalNonEmptyString(raw.baseURL, 'provider.baseURL', errors)
  if (baseURL !== undefined) {
    try {
      const parsed = new URL(baseURL)
      if (parsed.username.length > 0 || parsed.password.length > 0) {
        errors.push('provider.baseURL 不能包含用户名/密码（凭据走 apiKeyEnv / Keychain）')
      }
    } catch {
      errors.push('provider.baseURL 必须是绝对 URL（http(s)://...）')
    }
  }
  const api = optionalNonEmptyString(raw.api, 'provider.api', errors)
  const protocol = optionalNonEmptyString(raw.protocol, 'provider.protocol', errors)

  const modelsRaw = raw.models
  const models: ProviderModelInput[] = []
  if (!Array.isArray(modelsRaw) || modelsRaw.length === 0) {
    errors.push('provider.models 必须是非空数组（每个模型一条）')
  } else {
    const seen = new Set<string>()
    for (const [index, entry] of modelsRaw.entries()) {
      const at = `provider.models[${index}]`
      if (!isPlainObject(entry)) {
        errors.push(`${at} 必须是对象`)
        continue
      }
      const modelId = typeof entry.id === 'string' ? entry.id.trim() : ''
      if (modelId.length === 0) errors.push(`${at}.id 必须是非空字符串`)
      else {
        if (/\s/u.test(modelId)) errors.push(`${at}.id 不能包含空白`)
        if (seen.has(modelId)) errors.push(`${at}.id ${JSON.stringify(modelId)} 重复`)
        seen.add(modelId)
      }
      const name = optionalNonEmptyString(entry.name, `${at}.name`, errors)

      let reasoning: ProviderModelInput['reasoning']
      if (entry.reasoning !== undefined) {
        if (!isPlainObject(entry.reasoning)) {
          errors.push(`${at}.reasoning 必须是对象（LOW_LATENCY / BALANCED / DEEP → effort）`)
        } else {
          const normalized: Partial<Record<ProviderReasoningMode, string>> = {}
          for (const [mode, effort] of Object.entries(entry.reasoning)) {
            if (!isReasoningMode(mode)) errors.push(`${at}.reasoning.${mode} 不是合法推理模式`)
            else if (typeof effort !== 'string' || effort.trim().length === 0) {
              errors.push(`${at}.reasoning.${mode} 必须是非空字符串`)
            } else normalized[mode] = effort.trim()
          }
          if (Object.keys(normalized).length > 0) reasoning = normalized
        }
      }

      let modalities: ModelModality[] | undefined
      if (entry.modalities !== undefined) {
        if (!Array.isArray(entry.modalities) || entry.modalities.length === 0) {
          errors.push(`${at}.modalities 必须是非空数组（text / image）`)
        } else {
          const picked: ModelModality[] = []
          for (const value of entry.modalities) {
            if (typeof value !== 'string' || !isModality(value)) errors.push(`${at}.modalities 只能包含 text / image`)
            else if (!picked.includes(value)) picked.push(value)
          }
          if (picked.length > 0) modalities = picked
        }
      }

      let contextWindow: number | undefined
      if (entry.contextWindow !== undefined) {
        if (typeof entry.contextWindow !== 'number' || !Number.isInteger(entry.contextWindow) || entry.contextWindow <= 0) {
          errors.push(`${at}.contextWindow 必须是正整数`)
        } else contextWindow = entry.contextWindow
      }

      let reasoningEfforts: string[] | undefined
      if (entry.reasoningEfforts !== undefined) {
        if (!Array.isArray(entry.reasoningEfforts) || entry.reasoningEfforts.length === 0) {
          errors.push(`${at}.reasoningEfforts 必须是非空数组`)
        } else {
          const picked: string[] = []
          for (const value of entry.reasoningEfforts) {
            if (typeof value !== 'string' || value.trim().length === 0) errors.push(`${at}.reasoningEfforts 只能包含非空字符串`)
            else if (!picked.includes(value.trim())) picked.push(value.trim())
          }
          if (picked.length > 0) reasoningEfforts = picked
        }
      }

      models.push({
        id: modelId,
        ...(name === undefined ? {} : { name }),
        ...(reasoning === undefined ? {} : { reasoning }),
        ...(modalities === undefined ? {} : { modalities }),
        ...(contextWindow === undefined ? {} : { contextWindow }),
        ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      })
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    value: {
      id,
      ...(displayName === undefined ? {} : { displayName }),
      ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
      ...(baseURL === undefined ? {} : { baseURL }),
      ...(api === undefined ? {} : { api }),
      ...(protocol === undefined ? {} : { protocol }),
      models,
    },
  }
}

/** 校验凭证明文写入输入（秘密只在服务端内存里短暂存在）。 */
export function normalizeCredentialWriteInput(
  raw: unknown,
): { ok: true; value: CredentialWriteInput } | { ok: false; errors: string[] } {
  if (!isPlainObject(raw)) return { ok: false, errors: ['凭证写入输入必须是对象'] }
  const errors: string[] = []
  const ref = typeof raw.ref === 'string' ? raw.ref.trim() : ''
  if (ref.length === 0) errors.push('凭证引用名不能为空')
  else if (!CREDENTIAL_REF_PATTERN.test(ref)) errors.push('凭证引用名必须是环境变量名（字母 / 数字 / 下划线，不以数字开头）')
  const secret = typeof raw.secret === 'string' ? raw.secret.trim() : ''
  if (secret.length === 0) errors.push('秘密内容不能为空')
  else if (secret.length > MAX_SECRET_LENGTH) errors.push(`秘密内容过长（上限 ${MAX_SECRET_LENGTH} 字符）`)
  const target = raw.target
  if (target !== 'keychain' && target !== 'file') errors.push('target 只能是 keychain 或 file')
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, value: { ref, secret, target: target as CredentialWriteTarget } }
}

/** 校验一个凭证引用名（describe / 引用名展示入口共用）。 */
export function isValidCredentialRef(value: string): boolean {
  return CREDENTIAL_REF_PATTERN.test(value)
}
