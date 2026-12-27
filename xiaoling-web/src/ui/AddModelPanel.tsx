import { isFriendAllowedBuiltinModel, isFriendCustomCredentialRef, FRIEND_OWNER_PROVIDER_ID } from '@personal/friend-mode/contract'
import type { ModelCatalogResponse } from '@personal/event-bus/board-contract'
import {
  PROVIDER_PROTOCOLS,
  type ProviderAdminView,
  type ProviderProtocol,
} from '@personal/event-bus/credential-contract'
import { useEffect, useState, type ReactNode } from 'react'
import { useProviderStore } from '../store/provider-store.ts'
import { useSettingsStore } from '../store/settings-store.ts'
import { resolveAssistantSelectedModel } from './assistant-tool-sources.ts'
import { TechnicalCodeDetails } from './TechnicalCodeDetails.tsx'
import { redactSecretText } from './secret-redaction.ts'
import {
  effectiveKeyRefOf,
  existingProviderInputOf,
  newProviderInputOf,
  providerPresetOf,
  validateAddModel,
  type AddModelPresetId,
  type AddModelValidation,
  type AddModelValues,
} from './add-model-form.ts'
import { PROVIDER_PRESETS } from './add-model-form.ts'


const HEALTH_DOT: Record<'GREEN' | 'YELLOW' | 'RED', string> = {
  GREEN: 'bg-emerald-500',
  YELLOW: 'bg-amber-500',
  RED: 'bg-rose-500',
}

/** 人话状态：去掉「红 / 黄 / 绿」字面词；`data-health` / `data-light` 等测试属性保持不变。 */
const HEALTH_LABEL: Record<'GREEN' | 'YELLOW' | 'RED', string> = {
  GREEN: '可用',
  YELLOW: '待检查',
  RED: '待配密钥',
}

/** 日常助手：状态行只给一句中文人话；原始错误串收进「技术细节」。 */
const HEALTH_SENTENCE: Record<'GREEN' | 'YELLOW' | 'RED', string> = {
  GREEN: '这个模型能用，直接聊就行',
  YELLOW: '还没确认能不能用，发消息前会自动检查一下',
  RED: '还没填访问密钥，填完就能聊',
}

export type AddModelAudience = 'workbench' | 'assistant' | 'friend'

export interface AddModelPanelProps {
  catalog: ModelCatalogResponse | null
  audience?: AddModelAudience
  /** 外部触发自动展开新增表单（非 0 且变化时展开，不破坏默认收起态）。 */
  openFormSignal?: number
  activeSessionId?: string | null
  onEnsureSession?: () => Promise<string | null>
  pendingRouteId?: string | null
  onPendingSelect?: (routeId: string | null) => void
}

interface InlineKeyNotice {
  kind: 'ok' | 'error'
  text: string
  /** 技术细节（错误码 / 环境变量名）；默认折叠，不进主文案。 */
  code?: string
  message?: string
}

interface InlineKeyNoticeState {
  /** 具体模型行（同一 Provider 下多模型共享 ref，notice 也必须只落点击的那一行）。 */
  routeId: string
  notice: InlineKeyNotice
}

interface AddModelNotice {
  kind: 'ok' | 'error'
  text: string
  /** 原始错误码 / 底层报错：默认折叠，不进主文案。 */
  code?: string
  message?: string
}

interface CatalogFailure {
  code: string
  message: string
}

/** 把 store 的 `code：message` 拆成技术细节；拆不出时整段作为 message。 */
function splitFailureText(raw: string, fallbackCode: string): { code: string; message: string } {
  const matched = /^([^：:]{1,60})[：:]\s*([\s\S]*)$/u.exec(raw)
  if (matched === null) return { code: fallbackCode, message: raw }
  return { code: matched[1]!, message: matched[2]! }
}

function inputClassOf(assistant: boolean): string {
  return assistant
    ? 'a-border a-surface-2 a-text h-10 w-full min-w-0 rounded-xl border px-3 text-xs transition-colors placeholder:opacity-50 focus:border-[var(--a-border-strong)] focus:outline-none disabled:cursor-not-allowed disabled:opacity-60'
    : 'w-full min-w-0 rounded-lg border border-slate-300 bg-zinc-50 px-2 py-1 text-xs text-slate-800 transition-colors hover:border-slate-400 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/25 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100'
}

const EMPTY_VALUES: AddModelValues = {
  mode: 'create',
  providerId: '',
  existingProviderId: '',
  protocol: 'openai-completions',
  baseURL: '',
  modelId: '',
  modelName: '',
  contextWindow: '',
  reasoningEfforts: '',
  keyRef: '',
  secret: '',
}

type Phase = 'idle' | 'provider' | 'credential' | 'catalog'

const PHASE_TEXT: Record<Exclude<Phase, 'idle'>, string> = {
  provider: '保存中…（1/3 配置 Provider）',
  credential: '保存中…（2/3 写入凭证）',
  catalog: '保存中…（3/3 刷新模型目录）',
}

function Field(props: { label: string; hint?: string; assistant?: boolean; children: ReactNode }) {
  const assistant = props.assistant === true
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-[11px] ${assistant ? 'a-text-2' : 'text-slate-600 dark:text-slate-300'}`}>
      <span>{props.label}</span>
      {props.children}
      {props.hint === undefined ? null : (
        <span className={`text-[10px] leading-relaxed ${assistant ? 'a-text-3' : 'text-slate-400 dark:text-slate-500'}`}>{props.hint}</span>
      )}
    </label>
  )
}

export function AddModelPanel(props: AddModelPanelProps) {
  const audience: AddModelAudience = props.audience ?? 'workbench'
  const friendMode = audience === 'friend'
  const assistant = audience === 'assistant' || friendMode
  const providers = useProviderStore((state) => state.providers)
  const credentials = useProviderStore((state) => state.credentials)
  const fetchProviders = useProviderStore((state) => state.fetchProviders)
  const createProvider = useProviderStore((state) => state.createProvider)
  const updateProvider = useProviderStore((state) => state.updateProvider)
  const removeProvider = useProviderStore((state) => state.removeProvider)
  const probeProviderHealth = useProviderStore((state) => state.probeProviderHealth)
  const writeCredential = useProviderStore((state) => state.writeCredential)
  const fetchCatalog = useSettingsStore((state) => state.fetchCatalog)
  /** 初始目录读取失败（`catalog === null` 且 store 有错）：给错误态 + 重试，不假加载中。 */
  const catalogError = useSettingsStore((state) => state.catalogError)

  const [formOpen, setFormOpen] = useState(false)
  const [values, setValues] = useState<AddModelValues>({ ...EMPTY_VALUES })
  const [presetId, setPresetId] = useState<AddModelPresetId>('custom')
  const [secretTarget, setSecretTarget] = useState<'keychain' | 'file'>(friendMode ? 'file' : 'keychain')
  const [phase, setPhase] = useState<Phase>('idle')
  const [localError, setLocalError] = useState<AddModelValidation | null>(null)
  const [notice, setNotice] = useState<AddModelNotice | null>(null)
  /** Provider 已写入、凭证还欠着：重试只补凭证，不再碰 providerCreate/Update。 */
  const [pendingRef, setPendingRef] = useState<string | null>(null)
  const [catalogRefreshError, setCatalogRefreshError] = useState<CatalogFailure | null>(null)
  const [catalogErrorScope, setCatalogErrorScope] = useState<'config' | 'credential'>('config')
  const [catalogRetrying, setCatalogRetrying] = useState(false)
  const [initialCatalogRetrying, setInitialCatalogRetrying] = useState(false)
  /**
   * 已配置模型行内展开的「填写 / 更新密钥」状态。
   * 必须按 **routeId** 唯一标识：同一服务商多个模型共享凭证 ref，只按 ref 会一次展开两行。
   */
  const [editingCredential, setEditingCredential] = useState<{ routeId: string; ref: string } | null>(null)
  const [inlineSecret, setInlineSecret] = useState('')
  const [inlineSaving, setInlineSaving] = useState(false)
  const [inlineNotice, setInlineNotice] = useState<InlineKeyNoticeState | null>(null)
  const [testingRouteId, setTestingRouteId] = useState<string | null>(null)
  const [switchingRouteId, setSwitchingRouteId] = useState<string | null>(null)
  const [confirmRemoveProviderId, setConfirmRemoveProviderId] = useState<string | null>(null)
  const [removingProviderId, setRemovingProviderId] = useState<string | null>(null)

  // 引导条 / 密钥按钮需要「这个 Provider 的凭证配置没配置」：读既有 Provider 列表，不新增读面。
  useEffect(() => {
    void fetchProviders()
  }, [fetchProviders])

  useEffect(() => {
    if (props.openFormSignal === undefined || props.openFormSignal <= 0) return
    setNotice(null)
    setCatalogRefreshError(null)
    setValues({ ...EMPTY_VALUES })
    setPresetId('custom')
    setSecretTarget(friendMode ? 'file' : 'keychain')
    setPendingRef(null)
    setLocalError(null)
    setPhase('idle')
    setEditingCredential(null)
    setInlineSecret('')
    setFormOpen(true)
  }, [props.openFormSignal, friendMode])

  const allProviders: readonly ProviderAdminView[] = providers ?? []
  const existingProviders = allProviders.filter((provider) => provider.source === 'custom')
  const existing = existingProviders.find((provider) => provider.id === values.existingProviderId) ?? null
  const models = props.catalog?.models ?? []
  const catalogProviders = props.catalog?.providers ?? []
  const savingFallback = useSettingsStore(state => state.busy === 'fallback')
  const switching = switchingRouteId !== null || savingFallback
  const blocked = phase !== 'idle' || switching
  const activeModel = assistant ? resolveAssistantSelectedModel({
    catalog: props.catalog, pendingRouteId: props.pendingRouteId ?? null,
  }) : null
  const activeRouteId = activeModel?.routeId
  const providerSaved = pendingRef !== null
  const effectiveRef = effectiveKeyRefOf(values, existing, friendMode)
  const visiblePresets = friendMode
    ? PROVIDER_PRESETS.filter((preset) => preset.id !== 'ollama')
    : PROVIDER_PRESETS

  function patch(next: Partial<AddModelValues>): void {
    setValues((current) => ({ ...current, ...next }))
    setLocalError(null)
  }

  function applyPreset(id: AddModelPresetId): void {
    setPresetId(id)
    const preset = providerPresetOf(id)
    setValues((current) => ({
      ...current,
      baseURL: preset.baseURL ?? current.baseURL,
      protocol: preset.api ?? current.protocol,
    }))
    setLocalError(null)
  }

  function changeMode(mode: 'create' | 'existing'): void {
    setValues((current) => ({
      ...current,
      mode,
      existingProviderId: mode === 'existing' && current.existingProviderId.length === 0
        ? existingProviders[0]?.id ?? ''
        : current.existingProviderId,
    }))
    setLocalError(null)
  }

  function resetForm(close = true): void {
    setValues({ ...EMPTY_VALUES })
    setPresetId('custom')
    setSecretTarget(friendMode ? 'file' : 'keychain')
    setPendingRef(null)
    setLocalError(null)
    setPhase('idle')
    // 关闭 / 重置表单时立刻清空行内密钥编辑区，明文不滞留。
    setEditingCredential(null)
    setInlineSecret('')
    if (close) setFormOpen(false)
  }

  async function refreshCatalogAfterSave(
    baseText: string,
    credentialWritten: boolean,
    redactSecrets: readonly string[] = [],
  ): Promise<void> {
    setPhase('catalog')
    const status = await fetchCatalog(redactSecrets)
    const failure = useSettingsStore.getState().catalogError
    setPhase('idle')
    if (status === 'ok') {
      setCatalogRefreshError(null)
      setNotice({ kind: 'ok', text: `${baseText}，模型列表已刷新。` })
      resetForm()
      return
    }
    if (status === 'superseded') {
      setCatalogRefreshError(null)
      setNotice({ kind: 'ok', text: `${baseText}（模型目录正在同步最新状态，列表稍后更新）` })
      resetForm()
      return
    }
    // 保存本身已成功：不把「目录没刷新」说成「保存失败」；旧目录保留，可单独重试。
    const effectiveError = failure ?? { code: 'bus/modelCatalog', message: '模型目录刷新失败' }
    setCatalogErrorScope(credentialWritten ? 'credential' : 'config')
    setCatalogRefreshError({
      code: redactSecretText(effectiveError.code, redactSecrets),
      message: redactSecretText(effectiveError.message, redactSecrets),
    })
    setNotice({ kind: 'ok', text: `${baseText}（模型目录暂未刷新，列表可能稍后更新）` })
    resetForm()
  }

  async function writeCredentialStep(ref: string, secret: string): Promise<void> {
    if (secret.trim().length === 0) {
      setLocalError({ field: 'keyRef', message: '请先粘贴 API Key，再点「重试写入凭证」' })
      return
    }
    setPhase('credential')
    const ok = await writeCredential({ ref, secret, target: secretTarget })
    if (!ok) {
      const raw = useProviderStore.getState().notice?.text ?? '凭证写入失败'
      const detail = splitFailureText(redactSecretText(raw, [secret]), 'credential/write-failed')
      setPhase('idle')
      setNotice({
        kind: 'error',
        text: assistant
          ? '配置已保存，但访问密钥没有写进去。请确认密钥后点「重试写入凭证」；重试不会重复创建服务商。'
          : '配置已保存，但凭证未写入。请确认密钥后点「重试写入凭证」；重试不会重复创建 Provider。',
        code: detail.code,
        message: detail.message,
      })
      return
    }
    setValues((current) => ({ ...current, secret: '' }))
    await refreshCatalogAfterSave(
      friendMode
        ? `${pendingLabel()} 的访问密钥已保存（页面只显示掩码）`
        : `${pendingLabel()} 的凭证 ${ref} 已写入（页面只显示掩码）`,
      true,
      [secret],
    )
  }

  function pendingLabel(): string {
    const providerId = values.mode === 'create' ? values.providerId.trim() : existing?.id ?? values.existingProviderId
    return `${providerId} / ${values.modelId.trim()}`
  }

  function credentialOfModel(model: { provider: string }): { ref: string; configured: boolean } | null {
    const storeProvider = allProviders.find((entry) => entry.id === model.provider)
    const catalogProvider = catalogProviders.find((entry) => entry.id === model.provider)
    const provider = storeProvider ?? catalogProvider
    const ref = provider?.apiKeyEnv
    if (ref === undefined || ref.length === 0) return null
    const status = credentials[ref] ?? storeProvider?.credential
    return { ref, configured: status?.configured === true }
  }

  const fallbackCandidates = assistant ? models.filter(model => {
    if (model.routeId === activeRouteId || (model.provider === activeModel?.provider && model.model === activeModel.model)) return false
    if (!model.light || model.light.light === 'RED') return false
    const provider = catalogProviders.find(entry => entry.id === model.provider)
    if (!provider?.models.some(entry => entry.id === model.model)) return false
    const admin = allProviders.find(entry => entry.id === model.provider)
    const ref = provider.apiKeyEnv
    const status = (ref && credentials[ref]) || admin?.credential
    if (status?.configured === false) return false
    if (!friendMode) return true
    // 与晓灵 fallbackAllowed 同步。普通手填服务商可作主模型，未必能作备用。
    if (!isFriendAllowedBuiltinModel(model.provider, model.model) || model.model === 'deepseek-v4-pro') return false
    return model.provider === FRIEND_OWNER_PROVIDER_ID
      || (/^friend-custom-[\w.-]+$/u.test(model.provider) && isFriendCustomCredentialRef(ref ?? ''))
  }) : []

  function toggleSecretEditor(routeId: string, ref: string): void {
    setInlineNotice((current) => (current?.routeId === routeId ? null : current))
    // 同一服务商多模型共享 ref：只按 routeId 判断，当前行已展开 → 收起。
    if (editingCredential?.routeId === routeId) {
      setEditingCredential(null)
      setInlineSecret('')
      return
    }
    // 切换展开另一行：先把上一行的明文清掉，再打开新行。
    setEditingCredential({ routeId, ref })
    setInlineSecret('')
  }

  async function saveInlineSecret(routeId: string, ref: string): Promise<void> {
    if (inlineSaving) return
    const value = inlineSecret
    if (value.trim().length === 0) {
      setInlineNotice({ routeId, notice: { kind: 'error', text: '先粘贴访问密钥，再点「保存密钥」。' } })
      return
    }
    setInlineSaving(true)
    setInlineNotice(null)
    // 失败要保留输入方便重试：请求期间与失败后都不清空；只有成功 / 取消 / 切行才清。
    const ok = await writeCredential({ ref, secret: value, target: friendMode ? 'file' : 'keychain' })
    if (!ok) {
      const raw = useProviderStore.getState().notice?.text ?? '凭证写入失败'
      setInlineSaving(false)
      setInlineNotice({
        routeId,
        notice: {
          kind: 'error',
          text: '访问密钥没有保存成功：请检查后直接点「保存密钥」重试。',
          code: ref,
          message: redactSecretText(raw, [value]),
        },
      })
      return
    }
    setEditingCredential(null)
    setInlineSecret('')
    setInlineNotice({
      routeId,
      notice: { kind: 'ok', text: '访问密钥已保存，正在确认模型状态…' },
    })
    try {
      const status = await fetchCatalog([value])
      const refreshFailure = useSettingsStore.getState().catalogError
      const currentModels = useSettingsStore.getState().catalog?.models ?? []
      const green = currentModels.find((model) => model.routeId === routeId)?.light?.light === 'GREEN'
      if (status === 'failed') {
        setInlineNotice({
          routeId,
          notice: {
            kind: 'ok',
            text: '访问密钥已保存，请确认模型状态或稍后刷新。',
            code: redactSecretText(refreshFailure?.code ?? 'bus/modelCatalog', [value]),
            message: redactSecretText(refreshFailure?.message ?? '模型目录刷新失败', [value]),
          },
        })
        return
      }
      if (status === 'superseded') {
        setInlineNotice({
          routeId,
          notice: {
            kind: 'ok',
            text: '访问密钥已保存，正在同步最新模型状态。',
          },
        })
        return
      }
      setInlineNotice({
        routeId,
        notice: {
          kind: 'ok',
          text: status === 'ok' && green
            ? '访问密钥已保存（页面只显示掩码），现在可以开始聊了。'
            : '访问密钥已保存，请确认模型状态或稍后刷新。',
        },
      })
    } finally {
      setInlineSaving(false)
    }
  }

  async function submit(): Promise<void> {
    if (blocked) return
    setNotice(null)
    setCatalogRefreshError(null)
    const secret = values.secret

    if (providerSaved && pendingRef !== null) {
      if (secret.trim().length === 0) {
        setLocalError({ field: 'keyRef', message: '请重新粘贴 API Key（写入后已清空，不会保留明文）' })
        return
      }
      await writeCredentialStep(pendingRef, secret)
      return
    }

    const validation = validateAddModel(values, {
      knownProviderIds: allProviders.map((provider) => provider.id),
      existing,
      friendMode,
    })
    if (validation !== null) {
      setLocalError(validation)
      return
    }
    const ref = effectiveKeyRefOf(values, existing, friendMode)

    setPhase('provider')
    let saved = false
    if (values.mode === 'create') {
      saved = await createProvider(newProviderInputOf(values, ref))
    } else if (existing !== null) {
      saved = await updateProvider(existing.id, existingProviderInputOf(existing, values, ref))
    }
    if (!saved) {
      const raw = useProviderStore.getState().notice?.text ?? 'Provider 保存失败'
      const detail = splitFailureText(redactSecretText(raw, [secret]), 'provider/save-failed')
      setPhase('idle')
      setNotice({
        kind: 'error',
        text: assistant
          ? '服务商配置没有保存成功：请检查填写内容后再试。访问密钥尚未写入。'
          : 'Provider 未保存：请检查填写内容后重试。凭证未写入。',
        code: detail.code,
        message: detail.message,
      })
      return
    }

    // Provider 已落盘：从这里开始，重试只补凭证，不再重复创建。
    setPendingRef(ref)
    if (secret.trim().length === 0) {
      await refreshCatalogAfterSave(`${pendingLabel()} 已保存（未写凭证：按免鉴权 Provider 处理）`, false)
      return
    }
    await writeCredentialStep(ref, secret)
  }

  async function retryCatalog(): Promise<void> {
    if (catalogRetrying) return
    setCatalogRetrying(true)
    const status = await fetchCatalog()
    const failure = useSettingsStore.getState().catalogError
    setCatalogRetrying(false)
    if (status === 'ok') {
      setCatalogRefreshError(null)
      setNotice({ kind: 'ok', text: assistant ? '模型列表已刷新。' : '模型目录已刷新，新模型应已出现在列表与输入框下拉。' })
    } else if (status === 'superseded') {
      setCatalogRefreshError(null)
      setNotice({ kind: 'ok', text: '已有更新的模型目录同步进行中，列表稍后更新。' })
    } else {
      const effectiveError = failure ?? { code: 'bus/modelCatalog', message: '模型目录刷新失败' }
      setCatalogRefreshError({
        code: redactSecretText(effectiveError.code),
        message: redactSecretText(effectiveError.message),
      })
    }
  }

  /** 初始目录读取失败后的重读：失败保持错误态（不切成假加载中），成功自然进入空态 / 列表。 */
  async function retryInitialCatalog(): Promise<void> {
    if (initialCatalogRetrying) return
    setInitialCatalogRetrying(true)
    try {
      await fetchCatalog()
    } finally {
      setInitialCatalogRetrying(false)
    }
  }

  async function switchModel(routeId: string): Promise<void> {
    if (!assistant || blocked) return
    const { activeSessionId } = props
    setInlineNotice(null)
    if (!activeSessionId) {
      if (!props.onPendingSelect) return
      props.onPendingSelect(routeId)
      setInlineNotice({ routeId, notice: { kind: 'ok', text: '已选择，发送第一条消息时生效。' } })
      return
    }
    setSwitchingRouteId(routeId)
    try {
      const ok = await useSettingsStore.getState().selectModel(routeId, undefined, activeSessionId)
      const { notice, catalogError } = useSettingsStore.getState()
      if (!ok) {
        setInlineNotice({ routeId, notice: {
          kind: 'error', text: '切换没有成功，请检查模型设置后重试。',
          code: notice?.code ?? 'model/busy', message: notice?.kind === 'error' ? notice.text : '有其他设置正在保存。',
        } })
        return
      }
      props.onPendingSelect?.(null)
      setInlineNotice({ routeId, notice: catalogError ? {
        kind: 'error', text: '已保存选择，列表刷新失败，请重新加载页面确认。', ...catalogError,
      } : { kind: 'ok', text: '已切换，下一条消息将使用这个模型。' } })
    } finally {
      setSwitchingRouteId(null)
    }
  }

  async function testCustomModel(providerId: string, modelId: string, routeId: string): Promise<void> {
    if (testingRouteId !== null || inlineSaving || removingProviderId !== null) return
    setTestingRouteId(routeId)
    setInlineNotice(null)
    try {
      const health = await probeProviderHealth(providerId, modelId)
      if (health === null) {
        const raw = useProviderStore.getState().notice?.text ?? '连接测试失败'
        const detail = splitFailureText(raw, 'provider/health-failed')
        setInlineNotice({
          routeId,
          notice: {
            kind: 'error',
            text: '连接测试失败，请核对接口地址、模型名和访问密钥。',
            code: detail.code,
            message: detail.message,
          },
        })
        return
      }
      await fetchCatalog()
      const ok = health.status === 'ok' || health.light === 'GREEN'
      setInlineNotice({
        routeId,
        notice: {
          kind: ok ? 'ok' : 'error',
          text: ok ? '连接正常，现在可以切到这个模型聊天。' : '模型暂未连通，请核对接口地址、模型名和密钥。',
          ...(ok ? {} : { code: health.status, message: health.reason }),
        },
      })
    } finally {
      setTestingRouteId(null)
    }
  }

  async function removeCustomProvider(providerId: string): Promise<void> {
    if (removingProviderId !== null || inlineSaving) return
    setRemovingProviderId(providerId)
    setNotice(null)
    try {
      const ok = await removeProvider(providerId)
      setConfirmRemoveProviderId(null)
      if (!ok) {
        const raw = useProviderStore.getState().notice?.text ?? '删除失败'
        const detail = splitFailureText(raw, 'provider/remove-failed')
        setNotice({
          kind: 'error',
          text: `没能删除 ${providerId}，请稍后再试。`,
          code: detail.code,
          message: detail.message,
        })
        return
      }
      // 首发前暂选的接口已删除，不能让下一条消息再写入失效的路由。
      if (models.some(model => model.provider === providerId && model.routeId === props.pendingRouteId)) {
        props.onPendingSelect?.(null)
      }
      await fetchCatalog()
      setNotice({ kind: 'ok', text: `已删除自定义服务商 ${providerId}。` })
    } finally {
      setRemovingProviderId(null)
    }
  }

  function cancel(): void {
    if (providerSaved) {
      setNotice({
        kind: 'error',
        text: 'Provider 已保存，但凭证仍未写入；可在下方「Provider 与凭证」卡补写，或重新打开表单再试。',
      })
      resetForm()
      return
    }
    resetForm()
  }

  const inputClass = inputClassOf(assistant)
  const fieldError = (field: AddModelValidation['field']): string | null =>
    localError?.field === field ? localError.message : null
  const invalidClass = (field: AddModelValidation['field']): string =>
    fieldError(field) === null ? '' : ' border-rose-500 focus:border-rose-500 focus:ring-rose-500/25'

  return (
    <section
      data-testid="settings-group-add-model"
      className={assistant
        ? 'a-card min-w-0 scroll-mt-4 space-y-4 rounded-2xl p-5'
        : 'min-w-0 scroll-mt-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4'}
    >
      <header className={assistant ? 'flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3' : 'mb-3 flex flex-col gap-1 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-2.5 sm:gap-y-1'}>
        <div className="min-w-0 flex-1">
          <h2 className={assistant ? 'text-sm font-medium a-text' : 'text-[15px] font-semibold tracking-tight text-zinc-900'}>
            {friendMode ? '使用自己的 API' : assistant ? 'API 与默认模型' : '添加模型 / 已配置模型'}
          </h2>
          <p className={assistant ? 'mt-0.5 text-xs leading-relaxed a-text-2' : 'mt-0.5 min-w-0 flex-1 text-[11px] leading-relaxed text-zinc-500'}>
            {friendMode
              ? '默认提供 DeepSeek Flash。使用自己的 API 不占用管理员额度，密钥只保存在你的个人空间。'
              : assistant
                ? '在这里添加接口或切换聊天模型，切换后从下一条消息开始使用。'
                : '已配置模型带健康灯；集中填服务商、接口、访问密钥与模型名，保存后立即出现在这里和输入框下拉。'}
          </p>
        </div>
        {assistant && !formOpen ? (
          <button
            type="button"
            data-testid="add-model-open"
            disabled={blocked}
            onClick={() => {
              setNotice(null)
              setCatalogRefreshError(null)
              resetForm(false)
              setFormOpen(true)
            }}
            className="a-border a-text a-hover inline-flex min-h-10 shrink-0 items-center self-start rounded-xl border px-3 text-xs font-medium transition-colors disabled:opacity-40"
          >
            ＋ 添加新模型
          </button>
        ) : null}
      </header>

      {notice !== null ? (
        <div
          data-testid="add-model-notice"
          data-kind={notice.kind}
          className={`mb-2 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
            assistant
              ? notice.kind === 'error'
                ? 'a-err-banner'
                : 'a-ok-banner'
              : notice.kind === 'error'
                ? 'border-rose-300 bg-rose-50 text-rose-900'
                : 'border-emerald-300 bg-emerald-50 text-emerald-900'
          }`}
        >
          <div className="min-w-0 flex-1">
            <p className="min-w-0 [overflow-wrap:anywhere]">{notice.text}</p>
            {notice.code === undefined ? null : (
              <TechnicalCodeDetails
                testId="add-model-notice-technical"
                code={notice.code}
                message={notice.message ?? null}
                className="mt-0.5"
              />
            )}
          </div>
          <button type="button" onClick={() => setNotice(null)} className="shrink-0 rounded px-1.5 py-0.5 text-[11px] opacity-70 hover:opacity-100" aria-label="关闭提示">
            ×
          </button>
        </div>
      ) : null}

      {catalogRefreshError !== null ? (
        <div
          data-testid="add-model-catalog-error"
          className={assistant
            ? 'a-err-banner mb-2 flex flex-wrap items-start gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-xs'
            : 'mb-2 flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900'}
        >
          <div className="min-w-0 flex-1">
            <p className="min-w-0 [overflow-wrap:anywhere]">
              {catalogErrorScope === 'credential' ? '配置与凭证已保存' : '配置已保存'}，但模型目录刷新失败。列表可能不是最新，可重试刷新。
            </p>
            <TechnicalCodeDetails
              testId="add-model-catalog-technical"
              code={catalogRefreshError.code}
              message={catalogRefreshError.message}
              className="mt-0.5"
            />
          </div>
          <button
            type="button"
            data-testid="add-model-catalog-retry"
            disabled={catalogRetrying}
            onClick={() => void retryCatalog()}
            className={assistant
              ? 'a-surface a-text a-border shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium disabled:opacity-40'
              : 'shrink-0 rounded border border-rose-400 px-2 py-0.5 text-[10px] font-medium transition-colors hover:bg-rose-100 disabled:opacity-40'}
          >
            {catalogRetrying ? '刷新中…' : '重试刷新'}
          </button>
        </div>
      ) : null}

      {props.catalog === null && catalogError === null ? (
        <p
          data-testid="add-model-loading"
          role="status"
          aria-live="polite"
          className={assistant
            ? 'a-surface-2 a-border a-text-2 mb-2 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs'
            : 'mb-2 flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-[11px] text-sky-900'}
        >
          <span className="inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent opacity-60" aria-hidden="true" />
          模型目录加载中…
        </p>
      ) : null}
      {props.catalog === null && catalogError !== null ? (
        <div
          data-testid="add-model-catalog-initial-error"
          role="alert"
          className={assistant
            ? 'a-err-banner mb-2 flex flex-wrap items-start gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-xs'
            : 'mb-2 flex flex-wrap items-start gap-x-2 gap-y-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900'}
        >
          <div className="min-w-0 flex-1">
            <p className="min-w-0 [overflow-wrap:anywhere]">模型目录读取失败。已有模型可能无法确认，可重试读取。</p>
            <TechnicalCodeDetails
              testId="add-model-catalog-initial-technical"
              code={redactSecretText(catalogError.code)}
              message={redactSecretText(catalogError.message)}
              className="mt-0.5"
            />
          </div>
          <button
            type="button"
            data-testid="add-model-catalog-initial-retry"
            disabled={initialCatalogRetrying}
            onClick={() => void retryInitialCatalog()}
            className={assistant
              ? 'a-surface a-text a-border shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-medium disabled:opacity-40'
              : 'shrink-0 rounded border border-rose-400 px-2 py-0.5 text-[10px] font-medium transition-colors hover:bg-rose-100 disabled:opacity-40'}
          >
            {initialCatalogRetrying ? '读取中…' : '重试'}
          </button>
        </div>
      ) : null}
      {props.catalog !== null && !props.catalog.available ? (
        <p className={assistant ? 'a-warn mb-2 rounded-xl px-3 py-2 text-xs' : 'mb-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900'}>
          {props.catalog.reason ?? '当前组合没有任务运行时，模型目录不可用'}
        </p>
      ) : null}

      {props.catalog !== null && props.catalog.available && models.length === 0 ? (
        <div
          data-testid="add-model-empty"
          className={assistant
            ? 'a-surface-2 a-border mb-2 rounded-xl border border-dashed px-4 py-5 text-center'
            : 'mb-2 rounded-lg border border-dashed border-zinc-300 bg-white px-3 py-4 text-center'}
        >
          <p className={`text-xs font-medium ${assistant ? 'a-text' : 'text-zinc-700'}`}>{assistant ? '还没有添加聊天模型' : '还没有可配置模型'}</p>
          <p className={`mt-1 text-[11px] leading-relaxed ${assistant ? 'a-text-2' : 'text-zinc-500'}`}>
            {assistant
              ? '点右上「＋ 添加新模型」，填好服务商、接口和访问密钥，保存后就能开始聊。'
              : '点下面「添加模型」，集中填服务商、接口与模型名，保存后即可在对话下拉中选择。'}
          </p>
        </div>
      ) : null}

      {models.length > 0 ? (
        <div
          data-testid="add-model-configured-list"
          className={assistant
            ? 'divide-y border-t a-border'
            : 'mb-2 max-h-60 min-w-0 overflow-y-auto rounded-xl border border-zinc-200 bg-white'}
          style={assistant ? { borderColor: 'var(--a-border)' } : undefined}
        >
          {models.map((model) => {
            const ownerProvided = friendMode && model.provider === 'deepseek'
            const light = model.light?.light ?? 'RED'
            const credential = credentialOfModel(model)
            const configured = credential?.configured === true
            const healthText = assistant
              ? light === 'RED' && configured
                ? '密钥已填，但还没连通；可以先发一句话试试'
                : HEALTH_SENTENCE[light]
              : light === 'RED' && configured ? '待检查' : HEALTH_LABEL[light]
            // 同一服务商多模型共享凭证 ref：展开态必须按 routeId 区分，不能一次展开两行。
            const editing = credential !== null
              && editingCredential !== null
              && editingCredential.routeId === model.routeId
            const keyNotice = inlineNotice !== null && inlineNotice.routeId === model.routeId
              ? inlineNotice.notice
              : null
            const healthReason = redactSecretText(model.light?.reason ?? '')
            return (
              <div
                key={model.routeId}
                data-testid="add-model-configured-row"
                data-route-id={model.routeId}
                data-health={light}
                className={assistant
                  ? 'flex min-w-0 flex-wrap items-start gap-2.5 py-3.5 last:pb-1 text-left'
                  : 'flex min-w-0 flex-wrap items-start gap-2 border-b border-slate-100 px-2.5 py-2 text-left transition-colors last:border-b-0 hover:bg-slate-50'}
                style={assistant ? { borderColor: 'var(--a-border)' } : undefined}
              >
                <span
                  className={assistant ? 'mt-1.5 h-2 w-2 shrink-0 rounded-full' : `mt-1 h-2 w-2 shrink-0 rounded-full ${HEALTH_DOT[light]}`}
                  style={assistant ? { backgroundColor: light === 'GREEN' ? 'var(--a-ok)' : light === 'RED' ? 'var(--a-err)' : '#D97706' } : undefined}
                  title={assistant ? '' : healthReason}
                  aria-hidden="true"
                />
                <div className={assistant ? 'min-w-0 flex-1 basis-40' : 'min-w-0 flex-1'}>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={`break-all font-medium ${assistant ? 'text-sm a-text' : 'font-mono text-[11px] text-slate-800'}`}>
                      {assistant ? model.name.length > 0 ? model.name : model.routeId : model.routeId}
                    </span>
                    {assistant && activeRouteId === model.routeId && (
                      <span data-testid="add-model-active-badge" data-route-id={model.routeId}
                        className="a-ok-banner rounded-full px-2 py-0.5 text-[11px] font-medium">当前使用</span>
                    )}
                    <span data-testid="add-model-health" data-light={light} className={`min-w-0 [overflow-wrap:anywhere] text-xs ${assistant ? 'a-text-2' : 'text-[10px] text-slate-500'}`}>
                      {healthText}
                    </span>
                  </div>
                  {assistant ? (
                    <p className="a-text-2 mt-0.5 text-xs [overflow-wrap:anywhere]">
                      {model.routeId.startsWith(model.provider + '/') ? model.routeId : model.provider + ' / ' + model.routeId}
                    </p>
                  ) : (
                    <p className="mt-0.5 min-w-0 [overflow-wrap:anywhere] text-[10px] leading-relaxed text-slate-400">
                      {model.name}
                      {healthReason.length === 0 ? '' : ` · ${healthReason}`}
                    </p>
                  )}
                  {assistant && healthReason.length > 0 ? (
                    <TechnicalCodeDetails
                      testId={`add-model-health-technical-${model.routeId}`}
                      code={`${model.routeId} · ${healthReason}`}
                      className="mt-1"
                    />
                  ) : null}
                </div>
                {assistant && activeRouteId !== model.routeId && (
                  <button type="button" data-testid="add-model-use-btn" data-route-id={model.routeId}
                    disabled={blocked || inlineSaving || testingRouteId !== null || removingProviderId !== null
                      || (!props.activeSessionId && !props.onPendingSelect)}
                    onClick={() => void switchModel(model.routeId)}
                    className="a-border a-text a-hover min-h-10 shrink-0 rounded-xl border px-3 text-xs font-medium disabled:opacity-40">
                    {switchingRouteId === model.routeId ? '切换中…' : ownerProvided ? '切回默认' : friendMode ? '改用此 API' : '设为当前'}
                  </button>
                )}
                {ownerProvided ? (
                  <span
                    data-testid="add-model-owner-builtin-badge"
                    className="a-surface-2 a-text-3 shrink-0 rounded-full px-2.5 py-1 text-[11px]"
                  >
                    默认提供
                  </span>
                ) : (
                  <div className={assistant ? 'flex max-w-full flex-wrap items-center gap-1.5' : 'flex shrink-0 flex-wrap items-center gap-1.5'}>
                    {credential === null ? (
                      <span className={assistant ? 'a-surface-2 a-text-3 shrink-0 rounded-full px-2.5 py-1 text-[11px]' : 'shrink-0 rounded-full bg-zinc-100 px-2 py-1 text-[10px] text-zinc-500'}>
                        无需密钥
                      </span>
                    ) : (
                      <button
                        type="button"
                        data-testid="add-model-key-edit"
                        data-ref={credential.ref}
                        aria-expanded={editing ? 'true' : 'false'}
                        disabled={switching || inlineSaving || testingRouteId !== null || removingProviderId !== null}
                        onClick={() => toggleSecretEditor(model.routeId, credential.ref)}
                        className={assistant
                          ? 'a-border a-text a-hover min-h-10 shrink-0 rounded-xl border px-3.5 text-xs font-medium transition-colors disabled:opacity-40'
                          : 'min-h-10 shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40'}
                      >
                        {editing ? '收起密钥' : configured ? '更新密钥' : '填写密钥'}
                      </button>
                    )}
                    {friendMode ? (
                      <>
                        <button
                          type="button"
                          data-testid="add-model-test-btn"
                          disabled={switching || testingRouteId !== null || inlineSaving || removingProviderId !== null}
                          onClick={() => void testCustomModel(model.provider, model.model, model.routeId)}
                          className="a-border a-text-2 a-hover min-h-10 shrink-0 rounded-xl border px-3 text-xs font-medium transition-colors disabled:opacity-40"
                        >
                          {testingRouteId === model.routeId ? '测试中…' : '测试连接'}
                        </button>
                        {confirmRemoveProviderId === model.provider ? (
                          <>
                            <button
                              type="button"
                              data-testid="add-model-remove-confirm"
                              disabled={switching || removingProviderId !== null}
                              onClick={() => void removeCustomProvider(model.provider)}
                              className="a-err-banner min-h-10 shrink-0 rounded-xl border px-3 text-xs font-medium transition-opacity hover:opacity-85 disabled:opacity-40"
                            >
                              {removingProviderId === model.provider ? '删除中…' : '确认删除'}
                            </button>
                            <button
                              type="button"
                              data-testid="add-model-remove-cancel"
                              disabled={switching || removingProviderId !== null}
                              onClick={() => setConfirmRemoveProviderId(null)}
                              className="a-border a-text-2 a-hover min-h-10 shrink-0 rounded-xl border px-2.5 text-xs disabled:opacity-40"
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            data-testid="add-model-remove-btn"
                            disabled={switching || removingProviderId !== null || inlineSaving}
                            onClick={() => setConfirmRemoveProviderId(model.provider)}
                            className="a-border a-text-2 a-hover min-h-10 shrink-0 rounded-xl border px-3 text-xs transition-colors disabled:opacity-40"
                          >
                            删除
                          </button>
                        )}
                      </>
                    ) : null}
                  </div>
                )}
                {editing ? (
                  <div
                    data-testid="add-model-key-editor"
                    className={assistant
                      ? 'a-surface-2 a-border w-full min-w-0 space-y-2.5 rounded-xl border p-3.5'
                      : 'w-full min-w-0 rounded-lg border border-slate-200 bg-zinc-50 p-2'}
                  >
                    <label className={`flex min-w-0 flex-col gap-1 text-xs ${assistant ? 'a-text-2' : 'text-[11px] text-slate-600'}`}>
                      访问密钥（掩码输入，保存后自动清空）
                      <input
                        data-testid="add-model-key-input"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={inlineSecret}
                        disabled={switching || inlineSaving}
                        onChange={(event) => setInlineSecret(event.target.value)}
                        placeholder={assistant ? '粘贴访问密钥' : `粘贴 ${credential.ref} 的密钥`}
                        className={inputClass}
                      />
                    </label>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="add-model-key-save"
                        disabled={switching || inlineSaving}
                        onClick={() => void saveInlineSecret(model.routeId, credential.ref)}
                        className={assistant
                          ? 'a-primary inline-flex min-h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-medium transition-opacity hover:opacity-85 disabled:opacity-40'
                          : 'inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#111113] px-3 text-xs font-semibold text-white transition-colors hover:bg-black disabled:opacity-40'}
                      >
                        {inlineSaving ? '保存中…' : '保存密钥'}
                      </button>
                      <button
                        type="button"
                        data-testid="add-model-key-cancel"
                        disabled={switching || inlineSaving}
                        onClick={() => {
                          setEditingCredential(null)
                          setInlineSecret('')
                        }}
                        className={assistant
                          ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-3.5 text-xs font-medium disabled:opacity-40'
                          : 'min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40'}
                      >
                        取消
                      </button>
                      {inlineSaving ? (
                        <span data-testid="add-model-key-progress" role="status" aria-live="polite" className={`text-[10px] ${assistant ? 'a-text-3' : 'text-slate-500'}`}>
                          保存中…
                        </span>
                      ) : null}
                    </div>
                    <p className={`mt-1 text-[10px] ${assistant ? 'a-text-3' : 'text-slate-400'}`}>
                      {friendMode
                        ? '密钥以受限权限保存在你的个人空间（0600）；页面只显示掩码，不会回读明文。'
                        : '优先写入系统钥匙串，Linux 服务器自动保存至受限凭证文件（0600）；页面只显示掩码，不会回读明文。'}
                    </p>
                  </div>
                ) : null}
                {keyNotice === null ? null : (
                  <div
                    data-testid="add-model-key-notice"
                    data-kind={keyNotice.kind}
                    role={keyNotice.kind === 'error' ? 'alert' : 'status'}
                    className={`w-full min-w-0 rounded-xl border px-3 py-2 text-xs ${
                      assistant
                        ? keyNotice.kind === 'error'
                          ? 'a-err-banner'
                          : 'a-ok-banner'
                        : keyNotice.kind === 'error'
                          ? 'border-rose-300 bg-rose-50 text-rose-900'
                          : 'border-emerald-300 bg-emerald-50 text-emerald-900'
                    }`}
                  >
                    <p className="min-w-0 [overflow-wrap:anywhere]">{keyNotice.text}</p>
                    {keyNotice.code === undefined ? null : (
                      <TechnicalCodeDetails
                        testId="add-model-key-technical"
                        code={keyNotice.code}
                        message={keyNotice.message ?? null}
                        className="mt-0.5"
                      />
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      ) : null}

      {assistant && props.catalog && (
        <FallbackModelCard
          catalog={props.catalog}
          candidates={fallbackCandidates}
          disabled={blocked || inlineSaving || testingRouteId !== null || removingProviderId !== null}
          sessionId={props.activeSessionId ?? null}
          ensureSession={props.onEnsureSession}
        />
      )}

      {!formOpen ? (
        assistant ? null : (
          <button
            type="button"
            data-testid="add-model-open"
            disabled={blocked}
            onClick={() => {
              setNotice(null)
              setCatalogRefreshError(null)
              resetForm(false)
              setFormOpen(true)
            }}
            className="min-h-10 rounded-lg bg-[#111113] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-black disabled:opacity-40"
          >
            添加模型
          </button>
        )
      ) : (
        <div
          data-testid="add-model-form"
          className={assistant
            ? 'a-surface-2 a-border scroll-mt-4 rounded-2xl border p-4'
            : 'scroll-mt-4 rounded-xl border border-sky-200 bg-sky-50/40 p-3'}
        >
          <h3 className={`mb-2 text-xs font-semibold ${assistant ? 'a-text' : 'text-[11px] text-slate-800'}`}>
            {providerSaved ? '凭证未写入：重试只补凭证' : assistant ? '添加新模型' : '添加模型'}
          </h3>

          {localError !== null ? (
            <p
              data-testid="add-model-error"
              data-field={localError.field}
              className={assistant
                ? 'a-err-banner mb-2 min-w-0 [overflow-wrap:anywhere] rounded-xl px-3 py-2 text-xs'
                : 'mb-2 min-w-0 [overflow-wrap:anywhere] rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900'}
            >
              {localError.message}
            </p>
          ) : null}

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field assistant={assistant} label={assistant ? '添加方式' : '保存方式'}>
              <select
                data-testid="add-model-mode"
                value={values.mode}
                disabled={blocked || providerSaved}
                onChange={(event) => changeMode(event.target.value === 'existing' ? 'existing' : 'create')}
                className={inputClass}
              >
                <option value="create">{assistant ? '第一次接入这家服务商' : '新建 Provider'}</option>
                <option value="existing">{assistant ? '给已接入的服务商再加一个模型' : '给已有 Provider 加模型'}</option>
              </select>
            </Field>

            {values.mode === 'create' ? (
              <Field assistant={assistant} label={assistant ? '选择常见服务商' : '已知 Provider 预设（只预填 URL + 协议）'}>
                <select
                  data-testid="add-model-preset"
                  value={presetId}
                  disabled={blocked || providerSaved}
                  onChange={(event) => applyPreset(event.target.value as AddModelPresetId)}
                  className={inputClass}
                >
                  {visiblePresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>{preset.label}</option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field assistant={assistant} label={assistant ? '已接入的服务商' : '已有 Provider（仅自定义可追加）'}>
                <select
                  data-testid="add-model-existing-provider"
                  value={values.existingProviderId}
                  disabled={blocked || providerSaved || existingProviders.length === 0}
                  onChange={(event) => patch({ existingProviderId: event.target.value })}
                  className={`${inputClass}${invalidClass('existingProvider')}`}
                >
                  {existingProviders.length === 0 ? <option value="">{assistant ? '还没有接入过服务商' : '（还没有自定义 Provider）'}</option> : null}
                  {existingProviders.map((provider) => (
                    <option key={provider.id} value={provider.id}>{provider.id} · 模型 {provider.models.length} 个</option>
                  ))}
                </select>
              </Field>
            )}

            {values.mode === 'create' ? (
              <>
                <Field assistant={assistant} label={assistant ? '服务商标识' : 'Provider 名（id，字母/数字/点/下划线/短横线）'}>
                  <input
                    data-testid="add-model-provider-id"
                    value={values.providerId}
                    disabled={blocked || providerSaved}
                    onChange={(event) => patch({ providerId: event.target.value })}
                    className={`${inputClass}${invalidClass('providerId')}`}
                    placeholder="my-provider"
                  />
                </Field>
                {assistant ? null : (
                  <Field assistant={assistant} label="协议（闭集）">
                    <select
                      data-testid="add-model-protocol"
                      value={values.protocol}
                      disabled={blocked || providerSaved}
                      onChange={(event) => patch({ protocol: event.target.value as ProviderProtocol })}
                      className={`${inputClass}${invalidClass('protocol')}`}
                    >
                      {PROVIDER_PROTOCOLS.map((protocol) => (
                        <option key={protocol} value={protocol}>{protocol}</option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field assistant={assistant} label={assistant ? '接口地址' : '接口 URL（baseURL）'}>
                  <input
                    data-testid="add-model-base-url"
                    value={values.baseURL}
                    disabled={blocked || providerSaved}
                    onChange={(event) => patch({ baseURL: event.target.value })}
                    className={`${inputClass}${invalidClass('baseURL')}`}
                    placeholder="https://api.example.com/v1"
                  />
                </Field>
              </>
            ) : (
              <Field assistant={assistant} label={assistant ? '这家服务商的接口' : '已有 Provider 的端点与协议（追加模型不改动）'}>
                {assistant ? (
                  <div className="a-surface a-border min-w-0 rounded-xl border px-3 py-2">
                    <p data-testid="add-model-existing-endpoint" className="a-text-2 min-w-0 [overflow-wrap:anywhere] text-xs">
                      {existing === null ? '先在上面选一家服务商。' : '接口和密钥沿用已保存的设置，不用再填。'}
                    </p>
                    {existing === null ? null : (
                      <TechnicalCodeDetails
                        testId="add-model-existing-endpoint-technical"
                        code={existing.apiKeyEnv ?? existing.id}
                        message={`${existing.api ?? existing.protocol ?? '协议未声明'} · ${existing.baseURL ?? '端点未声明'}`}
                        className="mt-0.5"
                      />
                    )}
                  </div>
                ) : (
                  <p data-testid="add-model-existing-endpoint" className="break-all rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600">
                    {existing === null
                      ? '（先选择已有 Provider）'
                      : `${existing.api ?? existing.protocol ?? '协议未声明'} · ${existing.baseURL ?? '端点未声明'} · 凭证 ${existing.apiKeyEnv ?? '无（免鉴权）'}`}
                  </p>
                )}
              </Field>
            )}

            <Field assistant={assistant} label={assistant ? '模型名称' : '模型 id（与 Provider 声明的模型名一致）'}>
              <input
                data-testid="add-model-model-id"
                value={values.modelId}
                disabled={blocked || providerSaved}
                onChange={(event) => patch({ modelId: event.target.value })}
                className={`${inputClass}${invalidClass('modelId')}`}
                placeholder="deepseek-chat"
              />
            </Field>

            <Field
              assistant={assistant}
              label={assistant ? '访问密钥（保存后自动清空）' : 'API Key（掩码输入，写入后立即清空）'}
              hint={friendMode
                ? '密钥只保存在你的个人空间（0600）；留空表示该接口免鉴权。页面只显示掩码，不会回读明文。'
                : assistant
                  ? '留空 = 这个服务不用密钥（例如本地 Ollama）。页面不会回读明文，只显示掩码。'
                  : '留空 = 该 Provider 免鉴权（如本地 Ollama）。页面不会回读明文，只显示掩码与来源。'}
            >
              <input
                data-testid="add-model-secret"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={values.secret}
                disabled={blocked}
                onChange={(event) => patch({ secret: event.target.value })}
                className={inputClass}
                placeholder={providerSaved ? '重新粘贴密钥以重试' : assistant ? '粘贴访问密钥' : '粘贴 API Key'}
              />
            </Field>

            {assistant ? null : (
              <Field assistant={assistant} label="写入位置">
                <select
                  data-testid="add-model-secret-target"
                  value={secretTarget}
                  disabled={blocked}
                  onChange={(event) => setSecretTarget(event.target.value === 'file' ? 'file' : 'keychain')}
                  className={inputClass}
                >
                  <option value="keychain">Keychain（推荐）</option>
                  <option value="file">旧凭证文件（0600）</option>
                </select>
              </Field>
            )}
          </div>

          {assistant ? null : (
            <p data-testid="add-model-key-ref-hint" className="mt-2 break-all text-[10px] text-slate-500">
              凭证引用名：<span className="font-mono">{effectiveRef}</span>（自动生成；可在高级里改）
            </p>
          )}

          <details
            data-testid="add-model-advanced"
            className={assistant ? 'a-surface a-border mt-2.5 rounded-xl border px-3 py-2.5' : 'mt-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2'}
          >
            <summary className={`cursor-pointer select-none text-[11px] font-medium ${assistant ? 'a-text-2' : 'text-slate-700 hover:text-slate-900'}`}>
              {friendMode ? '高级设置（协议类型 / 显示名等）' : assistant ? '高级设置（协议类型 / 写入位置 / 凭证引用名 / 显示名等）' : '高级（显示名 / 上下文窗口 / 推理档 / 凭证引用名）'}
            </summary>
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {assistant && values.mode === 'create' ? (
                <Field assistant={assistant} label="协议类型">
                  <select
                    data-testid="add-model-protocol"
                    value={values.protocol}
                    disabled={blocked || providerSaved}
                    onChange={(event) => patch({ protocol: event.target.value as ProviderProtocol })}
                    className={`${inputClass}${invalidClass('protocol')}`}
                  >
                    {PROVIDER_PROTOCOLS.map((protocol) => (
                      <option key={protocol} value={protocol}>{protocol}</option>
                    ))}
                  </select>
                </Field>
              ) : null}
              {assistant && !friendMode ? (
                <Field assistant={assistant} label="写入位置">
                  <select
                    data-testid="add-model-secret-target"
                    value={secretTarget}
                    disabled={blocked}
                    onChange={(event) => setSecretTarget(event.target.value === 'file' ? 'file' : 'keychain')}
                    className={inputClass}
                  >
                    <option value="keychain">Keychain（推荐）</option>
                    <option value="file">旧凭证文件（0600）</option>
                  </select>
                </Field>
              ) : null}
              <Field assistant={assistant} label={assistant ? '显示名（可空）' : '模型显示名（可空）'}>
                <input
                  data-testid="add-model-model-name"
                  value={values.modelName}
                  disabled={blocked || providerSaved}
                  onChange={(event) => patch({ modelName: event.target.value })}
                  className={inputClass}
                  placeholder="DeepSeek Chat"
                />
              </Field>
              <Field assistant={assistant} label={assistant ? '上下文窗口（可空，一般不用改）' : '上下文窗口（可空）'}>
                <input
                  data-testid="add-model-context-window"
                  inputMode="numeric"
                  value={values.contextWindow}
                  disabled={blocked || providerSaved}
                  onChange={(event) => patch({ contextWindow: event.target.value })}
                  className={`${inputClass}${invalidClass('contextWindow')}`}
                  placeholder="128000"
                />
              </Field>
              <Field assistant={assistant} label={assistant ? '推理档（逗号分隔，可空）' : '真实推理档 reasoningEfforts（逗号分隔，可空）'}>
                <input
                  data-testid="add-model-reasoning-efforts"
                  value={values.reasoningEfforts}
                  disabled={blocked || providerSaved}
                  onChange={(event) => patch({ reasoningEfforts: event.target.value })}
                  className={inputClass}
                  placeholder="low, high"
                />
              </Field>
              {friendMode ? null : (
                <Field assistant={assistant} label={assistant ? '凭证引用名' : '凭证引用名（环境变量名）'}>
                  <input
                    data-testid="add-model-key-ref"
                    value={values.keyRef.length === 0 ? effectiveRef : values.keyRef}
                    disabled={blocked || providerSaved || (values.mode === 'existing' && existing?.apiKeyEnv !== undefined)}
                    onChange={(event) => patch({ keyRef: event.target.value })}
                    className={`${inputClass}${invalidClass('keyRef')}`}
                    placeholder={effectiveRef}
                  />
                </Field>
              )}
            </div>
          </details>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="add-model-save"
              disabled={blocked}
              onClick={() => void submit()}
              className={assistant
                ? 'a-primary inline-flex min-h-10 items-center gap-1.5 rounded-xl px-4 text-xs font-medium transition-opacity hover:opacity-85 disabled:opacity-40'
                : 'inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#111113] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-black disabled:opacity-40'}
            >
              {blocked ? (
                <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-current border-t-transparent opacity-70" aria-hidden="true" />
              ) : null}
              {phase === 'idle' ? (providerSaved ? '重试写入凭证' : '保存并添加') : PHASE_TEXT[phase]}
            </button>
            <button
              type="button"
              data-testid="add-model-cancel"
              disabled={blocked}
              onClick={cancel}
              className={assistant
                ? 'a-border a-text-2 a-hover min-h-10 rounded-xl border px-4 text-xs font-medium disabled:opacity-40'
                : 'min-h-10 rounded-lg border border-slate-300 px-3.5 text-xs text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40'}
            >
              取消
            </button>
            {phase !== 'idle' ? <span data-testid="add-model-progress" role="status" aria-live="polite" className={`text-[10px] ${assistant ? 'a-text-3' : 'text-slate-500'}`}>{PHASE_TEXT[phase]}</span> : null}
          </div>
        </div>
      )}
    </section>
  )
}

function FallbackModelCard({ catalog, candidates, disabled, sessionId, ensureSession }: {
  catalog: ModelCatalogResponse
  candidates: ModelCatalogResponse['models']
  disabled: boolean
  sessionId: string | null
  ensureSession: AddModelPanelProps['onEnsureSession']
}) {
  const save = useSettingsStore(state => state.setFallbackModel)
  const saveCross = useSettingsStore(state => state.setCrossProviderFailover)
  const [crossError, setCrossError] = useState(false)
  const [pending, setPending] = useState<string | boolean | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<CatalogFailure | null>(null)
  // 旧配置可能使用完整的 provider/model，而当前目录为同一路线提供别名。
  const stored = catalog.fallbackRouteId ?? ''
  const currentModel = catalog.models.find(model => model.routeId === stored || model.provider + '/' + model.model === stored)
  const current = currentModel?.routeId ?? stored
  const empty = !current && candidates.length === 0
  const unavailable = current && !candidates.some(model => model.routeId === current)
  const currentName = currentModel?.name || current
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 3000)
    return () => window.clearTimeout(timer)
  }, [saved])

  async function update(value: string | boolean) {
    if (pending !== null || disabled) return
    setPending(value)
    setCrossError(typeof value === 'boolean')
    setError(null)
    setSaved(false)
    try {
      const target = sessionId ?? await ensureSession?.()
      const failure = target
        ? typeof value === 'boolean' ? await saveCross(value, target) : await save(value || null, target)
        : { code: 'session/unavailable', message: '未能连接到当前对话。' }
      setError(failure)
      setSaved(!failure)
    } catch (cause) {
      setError({ code: 'settings/unreachable', message: redactSecretText(cause instanceof Error ? cause.message : String(cause)) })
    } finally {
      setPending(null)
    }
  }

  return (
    <section data-testid="fallback-model-card" className="a-border a-surface-2 mt-4 min-w-0 max-w-full rounded-2xl border p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor="fallback-model" className="a-text text-sm font-medium">主线路繁忙时的备用模型</label>
        <span className="a-text-2" role="status">{pending !== null ? '保存中…' : saved ? '已保存' : ''}</span>
      </div>
      <p className="a-text-2 mt-1.5 leading-relaxed">
        默认仅在当前服务商内自动重试。你可以指定备用模型，也可以单独开启跨服务商的同款模型切换。
      </p>
      <select
        id="fallback-model"
        data-testid="fallback-model-select"
        className="a-border a-surface a-text mt-3 block min-h-11 w-full min-w-0 max-w-full truncate rounded-xl border px-3 text-sm disabled:cursor-not-allowed disabled:opacity-70"
        value={typeof pending === 'string' ? pending : current}
        disabled={empty || disabled || pending !== null}
        onChange={event => void update(event.target.value)}
      >
        <option value="">不自动切换（仅当前服务商重试）</option>
        {unavailable && <option disabled value={current}>已保存（当前不可选）· {currentName}</option>}
        {candidates.map(model => (
          <option key={model.routeId} value={model.routeId}>
            {model.name || model.model} · {catalog.providers.find(entry => entry.id === model.provider)?.displayName || model.provider}
          </option>
        ))}
      </select>
      <label className="a-text mt-3 flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" data-testid="cross-provider-failover-toggle" aria-describedby="cross-provider-privacy"
          className="size-4 shrink-0" disabled={disabled || pending !== null}
          checked={typeof pending === 'boolean' ? pending : catalog.allowCrossProviderSameModel === true}
          onChange={event => void update(event.target.checked)} />
        允许自动切到其他服务商的同款模型
      </label>
      <p id="cross-provider-privacy" className="a-text-2 pl-6 leading-relaxed">
        默认关闭；开启后，主线路繁忙时会把本次请求发往其他已配置服务商的同名模型。
        {catalog.allowCrossProviderSameModel && !current && '即使上方未指定备用模型，也会尝试切换同款。'}
      </p>
      {empty && <p className="a-text-2 mt-2 leading-relaxed">再添加一条可用接口后，可在这里指定主线路繁忙时的备用模型</p>}
      {error && (
        <div role="alert" className="a-err-banner mt-2 rounded-xl border px-3 py-2">
          {crossError ? '跨服务商切换设置没有保存' : '备用模型没有保存'}，请稍后重试。
          <TechnicalCodeDetails testId="fallback-model-error" code={error.code} message={error.message}
            className="mt-1 [&_button]:min-h-9 [&_button]:text-xs" />
        </div>
      )}
    </section>
  )
}
