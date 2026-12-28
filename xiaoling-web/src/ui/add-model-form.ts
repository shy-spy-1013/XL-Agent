import {
  CREDENTIAL_REF_PATTERN,
  PROVIDER_ID_PATTERN,
  PROVIDER_PROTOCOLS,
  type ProviderAdminView,
  type ProviderInput,
  type ProviderModelInput,
  type ProviderModelView,
  type ProviderProtocol,
} from '@personal/event-bus/credential-contract'
import { FRIEND_OWNER_PROVIDER_ID, friendCustomCredentialRef } from '@personal/friend-mode/contract'

/**
 * NOV25-MODEL-SETTINGS · 「添加模型」集中表单的纯规则（无 React、无 RPC）。
 *
 * 这里只做三件事：
 * 1. 已知 Provider 预设（deepseek / anthropic / openai / ollama 兼容）与凭证引用名生成；
 * 2. 前端可判的字段校验（服务端仍是最终权威，错误码原样回显）；
 * 3. **完整条目**写入输入：新建 Provider，或给已有 Provider 追加模型时全量保留原模型与能力字段。
 *
 * 为什么保留全量：`bus/providerUpdate` 是完整条目语义（不做局部 patch）。只提交新模型会把
 * 既有模型 / baseURL / apiKeyEnv 抹掉，因此更新模式必须从 `ProviderAdminView` 还原完整输入。
 */

export type AddModelMode = 'create' | 'existing'

export type AddModelPresetId = 'deepseek' | 'anthropic' | 'openai' | 'ollama' | 'custom'

export interface ProviderPreset {
  id: AddModelPresetId
  label: string
  api?: ProviderProtocol
  baseURL?: string
}

/** 已知 Provider 预设：只预填协议与端点，不预填任何凭证 / 密钥。 */
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek（OpenAI 兼容）', api: 'openai-completions', baseURL: 'https://api.deepseek.com' },
  { id: 'anthropic', label: 'Anthropic', api: 'anthropic-messages', baseURL: 'https://api.anthropic.com' },
  { id: 'openai', label: 'OpenAI', api: 'openai-completions', baseURL: 'https://api.openai.com/v1' },
  { id: 'ollama', label: 'Ollama 兼容（本地，免鉴权）', api: 'openai-completions', baseURL: 'http://127.0.0.1:11434/v1' },
  { id: 'custom', label: '自定义端点' },
]

export function providerPresetOf(id: AddModelPresetId): ProviderPreset {
  return PROVIDER_PRESETS.find((preset) => preset.id === id) ?? PROVIDER_PRESETS[PROVIDER_PRESETS.length - 1]!
}

/**
 * 凭证引用名：provider id 规范化大写 + `_API_KEY`。
 * `my-provider` → `MY_PROVIDER_API_KEY`；数字开头补 `P_`（必须满足 POSIX 标识符）。
 */
export function credentialRefOf(providerId: string): string {
  const normalized = providerId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  if (normalized.length === 0) return 'PROVIDER_API_KEY'
  const prefixed = /^[0-9]/u.test(normalized) ? `P_${normalized}` : normalized
  return `${prefixed}_API_KEY`
}

export type AddModelField =
  | 'providerId'
  | 'existingProvider'
  | 'protocol'
  | 'baseURL'
  | 'modelId'
  | 'contextWindow'
  | 'keyRef'

export interface AddModelValidation {
  field: AddModelField
  message: string
}

export interface AddModelValues {
  mode: AddModelMode
  providerId: string
  existingProviderId: string
  protocol: string
  baseURL: string
  modelId: string
  modelName: string
  contextWindow: string
  reasoningEfforts: string
  /** 用户可改的凭证引用名（空 = 自动生成）。 */
  keyRef: string
  /** 明文只存在于表单局部状态；提交后立即清空。 */
  secret: string
}

function trimmed(value: string): string {
  return value.trim()
}

function modelInputOf(values: AddModelValues): ProviderModelInput {
  const efforts = values.reasoningEfforts.split(',').map((value) => value.trim()).filter((value) => value.length > 0)
  const contextWindow = trimmed(values.contextWindow).length === 0 ? undefined : Number(values.contextWindow)
  return {
    id: trimmed(values.modelId),
    ...(trimmed(values.modelName).length === 0 ? {} : { name: trimmed(values.modelName) }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(efforts.length === 0 ? {} : { reasoningEfforts: efforts }),
  }
}

/** 校验顺序与表单视觉顺序一致：一次只报第一个可判错误（短提示，不堆栈）。 */
export function validateAddModel(
  values: AddModelValues,
  input: { knownProviderIds: readonly string[]; existing: ProviderAdminView | null; friendMode?: boolean },
): AddModelValidation | null {
  if (values.mode === 'create') {
    const providerId = trimmed(values.providerId)
    if (providerId.length === 0) return { field: 'providerId', message: '请填写 Provider 名（id）' }
    if (input.friendMode === true && providerId === FRIEND_OWNER_PROVIDER_ID) {
      return { field: 'providerId', message: 'deepseek 是默认提供的系统服务商，请换一个自定义名称' }
    }
    if (!PROVIDER_ID_PATTERN.test(providerId)) {
      return { field: 'providerId', message: 'Provider 名只能用字母/数字/点/下划线/短横线，且不含 / 与空格' }
    }
    if (input.knownProviderIds.includes(providerId)) {
      return { field: 'providerId', message: `Provider ${providerId} 已存在；要给已有 Provider 加模型，请切换「给已有 Provider 加模型」` }
    }
    if (!(PROVIDER_PROTOCOLS as readonly string[]).includes(values.protocol)) {
      return { field: 'protocol', message: '请选择协议（openai-completions / openai-responses / anthropic-messages）' }
    }
    const baseURL = trimmed(values.baseURL)
    if (baseURL.length === 0) return { field: 'baseURL', message: '请填写接口 URL（例如 https://api.example.com/v1）' }
    if (!/^https?:\/\/\S+$/iu.test(baseURL)) return { field: 'baseURL', message: '接口 URL 必须是 http:// 或 https:// 开头的绝对地址' }
  } else {
    if (trimmed(values.existingProviderId).length === 0 || input.existing === null) {
      return { field: 'existingProvider', message: '还没有可追加模型的自定义 Provider；请先切到「新建 Provider」' }
    }
  }

  if (trimmed(values.modelId).length === 0) return { field: 'modelId', message: '请填写模型 id（与 Provider 声明的模型名一致）' }
  if (values.mode === 'existing' && input.existing?.models.some((model) => model.id === trimmed(values.modelId))) {
    return { field: 'modelId', message: `模型 ${trimmed(values.modelId)} 已在该 Provider 中，换一个模型 id` }
  }
  if (trimmed(values.contextWindow).length > 0) {
    const value = Number(values.contextWindow)
    if (!Number.isInteger(value) || value <= 0) return { field: 'contextWindow', message: '上下文窗口必须是正整数（或留空 = 未知）' }
  }
  if (values.secret.trim().length > 0) {
    const ref = effectiveKeyRefOf(values, input.existing)
    if (!CREDENTIAL_REF_PATTERN.test(ref)) {
      return { field: 'keyRef', message: '凭证引用名必须是字母/下划线开头，只含字母、数字、下划线' }
    }
  }
  return null
}

/** 表单当前生效的凭证引用名（朋友版强制使用隔离前缀；常规模式显式填写优先）。 */
export function effectiveKeyRefOf(
  values: AddModelValues,
  existing: ProviderAdminView | null,
  friendMode = false,
): string {
  if (friendMode) {
    if (values.mode === 'existing' && existing?.apiKeyEnv !== undefined && existing.apiKeyEnv.startsWith('FRIEND_CUSTOM_')) {
      return existing.apiKeyEnv
    }
    const seed = values.mode === 'existing' ? existing?.id ?? values.existingProviderId : values.providerId
    return friendCustomCredentialRef(seed)
  }
  if (values.mode === 'existing' && existing?.apiKeyEnv !== undefined) return existing.apiKeyEnv
  const explicit = trimmed(values.keyRef)
  if (explicit.length > 0) return explicit
  const seed = values.mode === 'existing' ? existing?.id ?? values.existingProviderId : values.providerId
  return credentialRefOf(seed)
}

/** 朋友版用隔离引用识别自有模型，常规模式免鉴权时省略引用。 */
export function newProviderInputOf(values: AddModelValues, keyRef: string, friendMode = false): ProviderInput {
  return {
    id: trimmed(values.providerId),
    ...(friendMode || values.secret.trim().length > 0 ? { apiKeyEnv: keyRef } : {}),
    baseURL: trimmed(values.baseURL),
    api: values.protocol,
    models: [modelInputOf(values)],
  }
}

function modelInputOfView(model: ProviderModelView): ProviderModelInput {
  return {
    id: model.id,
    ...(model.name === undefined ? {} : { name: model.name }),
    ...(model.reasoning === undefined ? {} : { reasoning: { ...model.reasoning } }),
    ...(model.modalities === undefined ? {} : { modalities: [...model.modalities] }),
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.reasoningEfforts === undefined ? {} : { reasoningEfforts: [...model.reasoningEfforts] }),
  }
}

/** 从管理视图还原完整写入输入（保留全部既有模型与 Provider 级字段）。 */
export function providerInputOfView(provider: ProviderAdminView): ProviderInput {
  return {
    id: provider.id,
    ...(provider.displayName === undefined ? {} : { displayName: provider.displayName }),
    ...(provider.apiKeyEnv === undefined ? {} : { apiKeyEnv: provider.apiKeyEnv }),
    ...(provider.baseURL === undefined ? {} : { baseURL: provider.baseURL }),
    ...(provider.api === undefined ? {} : { api: provider.api }),
    ...(provider.protocol === undefined ? {} : { protocol: provider.protocol }),
    models: provider.models.map(modelInputOfView).filter((model) => model.id.trim().length > 0),
  }
}

/**
 * 给已有 Provider 追加一个模型：**全量保留**原模型 / 能力 / 端点 / 凭证引用。
 * 若 Provider 原本没有凭证引用、这次又填了密钥，则把该引用写进 Provider 条目（同一份全量输入）。
 */
export function existingProviderInputOf(
  provider: ProviderAdminView,
  values: AddModelValues,
  keyRef: string,
): ProviderInput {
  const base = providerInputOfView(provider)
  const needsRef = base.apiKeyEnv === undefined && values.secret.trim().length > 0
  return {
    ...base,
    ...(needsRef ? { apiKeyEnv: keyRef } : {}),
    models: [...base.models, modelInputOf(values)],
  }
}
