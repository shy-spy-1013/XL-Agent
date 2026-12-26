import {
  isValidCredentialRef,
  normalizeCredentialWriteInput,
  normalizeProviderInput,
  type CredentialSourceView,
  type CredentialStatusView,
  type CredentialWriteInput,
  type CredentialWriteResponse,
  type CredentialDescribeResponse,
  type ModelModality,
  type ProviderAdminView,
  type ProviderErrorView,
  type ProviderInput,
  type ProviderListResponse,
  type ProviderModelView,
  type ProviderMutationResponse,
  type ProviderReasoningMode,
  type ProviderRemoveResponse,
} from './credential-contract.ts'


export interface CredentialAdminPort {
  listProviders(): Promise<ProviderAdminView[]> | ProviderAdminView[]
  createProvider(input: ProviderInput): Promise<ProviderAdminView> | ProviderAdminView
  updateProvider(id: string, input: ProviderInput): Promise<ProviderAdminView> | ProviderAdminView
  removeProvider(id: string): Promise<void> | void
  describeCredential(ref: string): Promise<CredentialStatusView> | CredentialStatusView
  writeCredential(input: CredentialWriteInput): Promise<{ credential: CredentialStatusView; target?: CredentialWriteInput['target']; note?: string }> | { credential: CredentialStatusView; target?: CredentialWriteInput['target']; note?: string }
  /** 能力字段是否能持久化；缺省 = 不声明（页面按 true 展示）。 */
  capabilityPersistence?(): { supported: boolean; note?: string }
}

/** Port 的结构化拒绝（内置只读 / 不存在 / 能力不受支持等）。 */
export class CredentialAdminError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'CredentialAdminError'
    this.code = code
  }
}

const SOURCE_VALUES: readonly CredentialSourceView[] = ['env', 'keychain', 'file', 'seam']
const MODALITY_VALUES: readonly ModelModality[] = ['text', 'image']
const REASONING_MODES: readonly ProviderReasoningMode[] = ['LOW_LATENCY', 'BALANCED', 'DEEP']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 与 sandbox / chat-io 同语义的本地掩码（只在防御性清洗时用）。 */
function maskLocal(value: string): string {
  if (value.length === 0) return ''
  if (value.length <= 8) return '****'
  const prefix = /^[a-z]{2}-/u.test(value) ? value.slice(0, 3) : ''
  return `${prefix}****${value.slice(-4)}`
}

function optionalString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 只保留非敏感、已知字段的凭证状态（结构上不可能带明文）。 */
export function sanitizeCredentialStatus(raw: unknown, fallbackRef?: string): CredentialStatusView {
  if (!isRecord(raw)) return { ref: fallbackRef ?? '', configured: false }
  const ref = typeof raw.ref === 'string' && raw.ref.length > 0 ? raw.ref : (fallbackRef ?? '')
  const configured = raw.configured === true
  const source = typeof raw.source === 'string' && (SOURCE_VALUES as readonly string[]).includes(raw.source)
    ? (raw.source as CredentialSourceView)
    : undefined
  const masked = typeof raw.masked === 'string' && raw.masked.length > 0 ? raw.masked : undefined
  return {
    ref,
    configured,
    ...(source === undefined ? {} : { source }),
    ...(configured && masked !== undefined ? { masked } : {}),
  }
}

function sanitizeModalities(raw: unknown): ModelModality[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const picked: ModelModality[] = []
  for (const value of raw) {
    if (typeof value === 'string' && (MODALITY_VALUES as readonly string[]).includes(value) && !picked.includes(value as ModelModality)) {
      picked.push(value as ModelModality)
    }
  }
  return picked.length === 0 ? undefined : picked
}

function sanitizeReasoning(raw: unknown): Partial<Record<ProviderReasoningMode, string>> | undefined {
  if (!isRecord(raw)) return undefined
  const picked: Partial<Record<ProviderReasoningMode, string>> = {}
  for (const mode of REASONING_MODES) {
    const effort = raw[mode]
    if (typeof effort === 'string' && effort.length > 0) picked[mode] = effort
  }
  return Object.keys(picked).length === 0 ? undefined : picked
}

function sanitizeStringList(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const picked = raw.filter((value): value is string => typeof value === 'string' && value.length > 0)
  return picked.length === 0 ? undefined : [...new Set(picked)]
}

function sanitizeModel(raw: unknown): ProviderModelView | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.length === 0) return null
  const name = optionalString(raw, 'name')
  const reasoning = sanitizeReasoning(raw.reasoning)
  const modalities = sanitizeModalities(raw.modalities)
  const contextWindow = typeof raw.contextWindow === 'number' && Number.isInteger(raw.contextWindow) && raw.contextWindow > 0
    ? raw.contextWindow
    : undefined
  const reasoningEfforts = sanitizeStringList(raw.reasoningEfforts)
  return {
    id: raw.id,
    ...(name === undefined ? {} : { name }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(modalities === undefined ? {} : { modalities }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
  }
}

/** 白名单重建 Provider 视图：未知字段 / 秘密字段一律不进入线协议。 */
export function sanitizeProviderView(raw: unknown): ProviderAdminView {
  const source = isRecord(raw) ? raw : {}
  const id = typeof source.id === 'string' ? source.id : ''
  const displayName = optionalString(source, 'displayName')
  const apiKeyEnv = optionalString(source, 'apiKeyEnv')
  const baseURL = optionalString(source, 'baseURL')
  const api = optionalString(source, 'api')
  const protocol = optionalString(source, 'protocol')
  const models = Array.isArray(source.models)
    ? source.models.map(sanitizeModel).filter((model): model is ProviderModelView => model !== null)
    : []
  const credential = isRecord(source.credential) ? sanitizeCredentialStatus(source.credential) : undefined
  return {
    id,
    ...(displayName === undefined ? {} : { displayName }),
    ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
    ...(baseURL === undefined ? {} : { baseURL }),
    ...(api === undefined ? {} : { api }),
    ...(protocol === undefined ? {} : { protocol }),
    source: source.source === 'builtin' ? 'builtin' : 'custom',
    models,
    ...(credential === undefined ? {} : { credential }),
  }
}

function errorOf(error: unknown): ProviderErrorView {
  if (error instanceof CredentialAdminError) return { code: error.code, message: error.message }
  const message = error instanceof Error ? error.message : String(error)
  const code = isRecord(error) && typeof (error as { code?: unknown }).code === 'string'
    ? (error as { code: string }).code
    : 'provider/failed'
  return { code, message }
}

/** 错误文本可能意外带上本次秘密（例如底层异常回显入参）：替换后再返回。 */
function withoutSecret(error: ProviderErrorView, secret: string): ProviderErrorView {
  if (secret.length === 0 || !error.message.includes(secret)) return error
  return { code: error.code, message: error.message.split(secret).join(maskLocal(secret)) }
}

function invalidInput(fallbackCode: string, errors: string[]): { ok: false; error: ProviderErrorView } {
  return { ok: false, error: { code: fallbackCode, message: errors.join('；') } }
}

// ───────────────────────── 命令 ─────────────────────────

export async function runProviderList(
  port: CredentialAdminPort,
  now: () => number = Date.now,
): Promise<ProviderListResponse> {
  const providers = (await port.listProviders()).map(sanitizeProviderView)
  let capability: { supported: boolean; note?: string } = { supported: true }
  try {
    capability = port.capabilityPersistence?.() ?? capability
  } catch {
    // 探测失败不阻断列表；页面按「未声明」展示，不冒充已验证。
  }
  return {
    generatedAt: now(),
    providers,
    capabilityPersistence: capability.supported,
    ...(capability.note === undefined ? {} : { capabilityNote: capability.note }),
  }
}

export async function runProviderCreate(
  port: CredentialAdminPort,
  raw: unknown,
): Promise<ProviderMutationResponse> {
  const normalized = normalizeProviderInput(raw)
  if (!normalized.ok) return invalidInput('provider/invalid-input', normalized.errors)
  try {
    return { ok: true, provider: sanitizeProviderView(await port.createProvider(normalized.value)) }
  } catch (error) {
    return { ok: false, error: errorOf(error) }
  }
}

export async function runProviderUpdate(
  port: CredentialAdminPort,
  id: string,
  raw: unknown,
): Promise<ProviderMutationResponse> {
  const providerId = typeof id === 'string' ? id.trim() : ''
  if (providerId.length === 0) {
    return { ok: false, error: { code: 'provider/invalid-input', message: 'provider.id 不能为空' } }
  }
  const normalized = normalizeProviderInput(raw)
  if (!normalized.ok) return invalidInput('provider/invalid-input', normalized.errors)
  if (normalized.value.id !== providerId) {
    return {
      ok: false,
      error: { code: 'provider/invalid-input', message: `输入 id（${normalized.value.id}）与路径 id（${providerId}）不一致` },
    }
  }
  try {
    return { ok: true, provider: sanitizeProviderView(await port.updateProvider(providerId, normalized.value)) }
  } catch (error) {
    return { ok: false, error: errorOf(error) }
  }
}

export async function runProviderRemove(
  port: CredentialAdminPort,
  id: string,
): Promise<ProviderRemoveResponse> {
  const providerId = typeof id === 'string' ? id.trim() : ''
  if (providerId.length === 0) {
    return { ok: false, error: { code: 'provider/invalid-input', message: 'provider.id 不能为空' } }
  }
  try {
    await port.removeProvider(providerId)
    return { ok: true, id: providerId }
  } catch (error) {
    return { ok: false, error: errorOf(error) }
  }
}

export async function runCredentialDescribe(
  port: CredentialAdminPort,
  ref: string,
): Promise<CredentialDescribeResponse> {
  const name = typeof ref === 'string' ? ref.trim() : ''
  if (!isValidCredentialRef(name)) {
    throw new CredentialAdminError('credential/invalid-ref', '凭证引用名必须是环境变量名（字母 / 数字 / 下划线，不以数字开头）')
  }
  return { credential: sanitizeCredentialStatus(await port.describeCredential(name), name) }
}

export async function runCredentialWrite(
  port: CredentialAdminPort,
  raw: unknown,
): Promise<CredentialWriteResponse> {
  const normalized = normalizeCredentialWriteInput(raw)
  if (!normalized.ok) {
    return { ok: false, error: { code: 'credential/invalid-input', message: normalized.errors.join('；') } }
  }
  try {
    const written = await port.writeCredential(normalized.value)
    return {
      ok: true,
      credential: sanitizeCredentialStatus(written.credential, normalized.value.ref),
      target: written.target === 'keychain' || written.target === 'file' ? written.target : normalized.value.target,
      ...(written.note === undefined ? {} : { note: written.note }),
    }
  } catch (error) {
    return { ok: false, error: withoutSecret(errorOf(error), normalized.value.secret) }
  }
}
