import { create } from 'zustand'
import type {
  CloudDriveAccountView, CloudDriveTestResult, UpsertCloudDriveAccountInput,
  ApprovalTicketView,
  ConnectorsBootstrapResponse,
  EmailAccountView,
  EmailTestResult,
  ExternalExtensionView,
  UpsertEmailAccountInput,
} from '@personal/assistant-connectors/contract'
import { getDeviceIdentity } from '../lib/device-identity.ts'
import { rpc } from '../protocol/rpc.ts'

export interface ConnectorErrorState {
  readonly message: string
  readonly detail?: string
}

interface AssistantConnectorsStoreState {
  available: boolean
  vaultMode: ConnectorsBootstrapResponse['vaultMode']
  pendingIds: string[]
  syncApprovals(ids: string[]): Promise<void>
  reconcileApproval(ticketId: string, outcome: 'succeeded' | 'failed'): Promise<ApprovalTicketView | null>
  loaded: boolean
  loading: boolean
  busy: boolean
  driveAccounts: CloudDriveAccountView[]
  upsertDrive(input: UpsertCloudDriveAccountInput): Promise<CloudDriveTestResult>
  testDrive(input: { id?: string; draft?: UpsertCloudDriveAccountInput }): Promise<CloudDriveTestResult>
  removeDrive(id: string): Promise<CloudDriveTestResult>
  emailAccounts: EmailAccountView[]
  extensions: ExternalExtensionView[]
  habits: Record<string, string>
  approvalsById: Record<string, ApprovalTicketView>
  error: ConnectorErrorState | null
  notice: string | null

  load(): Promise<void>
  clearNotice(): void
  upsertEmail(input: UpsertEmailAccountInput): Promise<{ ok: true; account: EmailAccountView } | { ok: false; error: ConnectorErrorState }>
  setNewMail(id: string, enabled: boolean): Promise<ConnectorErrorState | null>
  testEmail(input: { id?: string; draft?: UpsertEmailAccountInput }): Promise<EmailTestResult>
  removeEmail(id: string): Promise<boolean>
  saveHabit(skillId: string, rules: string): Promise<boolean>
  upsertExtension(input: { id?: string; presetId?: string; name: string; description?: string; url: string; secret?: string; enabled?: boolean }): Promise<boolean>
  removeExtension(id: string): Promise<boolean>
  resolveApproval(input: {
    ticketId: string
    decision: 'approve' | 'reject'
    selectedGroupIds?: readonly string[]
    selectedUids?: readonly string[]
  }): Promise<ApprovalTicketView | null>
  undoApproval(ticketId: string): Promise<ApprovalTicketView | null>
}

// 同步结果不得被先发后到的旧快照覆盖。
let loadVersion = 0
let syncVersion = 0
const lastRead = new Map<string, number>()

function mergeApprovals(current: Record<string, ApprovalTicketView>, items: readonly ApprovalTicketView[], version: number) {
  const next = { ...current }
  for (const ticket of items) {
    if ((lastRead.get(ticket.id) ?? 0) > version) continue
    lastRead.set(ticket.id, version)
    next[ticket.id] = ticket
  }
  return next
}

export const useAssistantConnectorsStore = create<AssistantConnectorsStoreState>((set, get) => ({
  available: false,
  vaultMode: 'protected_file',
  pendingIds: [],
  loaded: false,
  loading: false,
  busy: false,
  driveAccounts: [],
  emailAccounts: [],
  extensions: [],
  habits: {},
  approvalsById: {},
  error: null,
  notice: null,

  clearNotice: () => set({ notice: null }),

  syncApprovals: async (ids) => {
    if (ids.length === 0) return
    const version = ++syncVersion
    try {
      const result = await rpc<ApprovalTicketView[]>('bus/assistantConnectorsGetApprovals', { input: { ids } })
      if (!result.ok || !result.value) return
      const next = mergeApprovals(get().approvalsById, result.value, version)
      const found = new Set(result.value.map(ticket => ticket.id))
      for (const id of ids) {
        if (!found.has(id) && (lastRead.get(id) ?? 0) <= version) {
          lastRead.set(id, version)
          delete next[id]
        }
      }
      set({ approvalsById: next })
    } catch {
      // 仅保留上次服务端结果，禁止用聊天记录里的初始待确认快照代替。
    }
  },

  load: async () => {
    const version = ++loadVersion
    const syncAtStart = ++syncVersion
    set({ loading: true })
    try {
      const outcome = await rpc<ConnectorsBootstrapResponse>('bus/assistantConnectorsBootstrap', {})
      if (version !== loadVersion) return
      if (!outcome.ok) {
        set({
          loading: false,
          loaded: true,
          error: {
            message: outcome.error?.message || '连接设置暂时没读出来，请稍后再试。',
            detail: `${outcome.error?.code ?? 'RPC_ERROR'} (status=${outcome.status ?? 'none'})`,
          },
        })
        return
      }
      if (outcome.value === undefined) {
        set({ loading: false, loaded: true })
        return
      }
      const nextApprovals = mergeApprovals(get().approvalsById, [
        ...outcome.value.pendingApprovals, ...outcome.value.recentApprovals,
      ], syncAtStart)
      set({
        available: outcome.value.available,
        vaultMode: outcome.value.vaultMode,
        pendingIds: outcome.value.pendingApprovals.map(t => t.id),
        loaded: true,
        loading: false,
        driveAccounts: [...(outcome.value.driveAccounts ?? [])],
        emailAccounts: [...outcome.value.emailAccounts],
        extensions: [...outcome.value.extensions],
        habits: { ...outcome.value.habits },
        approvalsById: nextApprovals,
        error: null,
      })
    } catch (error) {
      if (version !== loadVersion) return
      set({
        loading: false,
        loaded: true,
        error: {
          message: '连接设置暂时没读出来，请检查网络后再试。',
          detail: error instanceof Error ? error.message : String(error),
        },
      })
    }
  },

  testDrive: async input => {
    try {
      const res = await rpc<CloudDriveTestResult>('bus/assistantConnectorsTestDrive', { input })
      if (input.id) await get().load()
      return res.ok && res.value ? res.value : { ok: false, message: '无法测试连接，请稍后重试。' }
    } catch { return { ok: false, message: '连接中断，请稍后重试。' } }
  },

  upsertDrive: async input => {
    try {
      const res = await rpc<CloudDriveAccountView>('bus/assistantConnectorsUpsertDrive', { input })
      if (!res.ok) return { ok: false, message: '保存失败，请检查网盘设置。' }
      await get().load()
      return { ok: true, message: '已保存坚果云连接。' }
    } catch { return { ok: false, message: '保存中断，请重新加载核对。' } }
  },

  removeDrive: async id => {
    try {
      const res = await rpc<{ ok: true }>('bus/assistantConnectorsRemoveDrive', { id })
      if (!res.ok) return { ok: false, message: '断开失败，请稍后重试。' }
      await get().load()
      return { ok: true, message: '已断开并清除应用密码。' }
    } catch { return { ok: false, message: '连接中断，请重新加载核对。' } }
  },

  upsertEmail: async (input) => {
    set({ busy: true, error: null, notice: null })
    try {
      const outcome = await rpc<EmailAccountView>('bus/assistantConnectorsUpsertEmail', { input })
      if (!outcome.ok) {
        const err = {
          message: outcome.error?.message || '保存邮箱失败，请检查授权码。',
          detail: outcome.error?.code,
        }
        set({ busy: false, error: err })
        return { ok: false, error: err }
      }
      if (outcome.value === undefined) {
        const err = { message: '保存邮箱没有收到返回结果，请重试。' }
        set({ busy: false, error: err })
        return { ok: false, error: err }
      }
      await get().load()
      set({ busy: false, notice: `已保存 ${outcome.value.displayName}。` })
      return { ok: true, account: outcome.value }
    } catch (error) {
      const err = {
        message: '保存邮箱失败，请稍后重试。',
        detail: error instanceof Error ? error.message : String(error),
      }
      set({ busy: false, error: err })
      return { ok: false, error: err }
    }
  },

  setNewMail: async (id, enabled) => {
    set({ busy: true, error: null, notice: null })
    try {
      const result = await rpc<EmailAccountView>('bus/assistantConnectorsSetNewMail', { input: { id, enabled } })
      if (!result.ok) throw new Error(result.error?.code ?? `status=${result.status}`)
      if (result.value?.id !== id || result.value.newMailEnabled !== enabled) throw new Error('新邮件提醒状态与请求不一致')
      const saved = result.value
      ++loadVersion
      set(state => ({
        loading: false,
        emailAccounts: state.emailAccounts.map(account => account.id === id ? saved : account),
        notice: `${saved.displayName}的新邮件提醒已${enabled ? '开启' : '关闭'}。`,
      }))
      return null
    } catch (cause) {
      await get().load()
      const error = {
        message: '没能确认新邮件提醒设置，请稍后重试。',
        detail: cause instanceof Error ? cause.message : String(cause),
      }
      set({ error })
      return error
    } finally { set({ busy: false }) }
  },

  testEmail: async (input) => {
    try {
      const outcome = await rpc<EmailTestResult>('bus/assistantConnectorsTestEmail', { input })
      if (!outcome.ok) {
        return {
          ok: false,
          message: outcome.error?.message || '测试连接失败，请稍后再试。',
          tech: outcome.error?.code,
        }
      }
      const res = outcome.value ?? { ok: false, message: '没有收到连接结果' }
      if (input.id !== undefined) {
        await get().load()
      }
      return res
    } catch (error) {
      return {
        ok: false,
        message: '测试连接时网络中断，请稍后重试。',
        tech: error instanceof Error ? error.message : String(error),
      }
    }
  },

  removeEmail: async (id) => {
    set({ busy: true, error: null, notice: null })
    try {
      const outcome = await rpc<{ ok: true }>('bus/assistantConnectorsRemoveEmail', { id })
      if (!outcome.ok) {
        set({ busy: false, error: { message: outcome.error?.message || '断开邮箱失败' } })
        return false
      }
      await get().load()
      set({ busy: false, notice: '已断开并清除该邮箱授权码。' })
      return true
    } catch (error) {
      set({
        busy: false,
        error: { message: '断开邮箱失败，请稍后再试。', detail: error instanceof Error ? error.message : String(error) },
      })
      return false
    }
  },

  saveHabit: async (skillId, rules) => {
    set({ busy: true, error: null, notice: null })
    try {
      const outcome = await rpc<{ ok: true; skillId: string; rules: string }>('bus/assistantConnectorsSaveHabit', {
        input: { skillId, rules },
      })
      if (!outcome.ok) {
        set({ busy: false, error: { message: outcome.error?.message || '保存习惯失败' } })
        return false
      }
      set((state) => ({
        busy: false,
        habits: { ...state.habits, [skillId]: rules },
        notice: skillId === 'cloud-drive' ? null : '已保存邮件管家个人习惯。',
      }))
      return true
    } catch (error) {
      set({
        busy: false,
        error: { message: '保存习惯失败，请稍后重试。', detail: error instanceof Error ? error.message : String(error) },
      })
      return false
    }
  },

  upsertExtension: async (input) => {
    set({ busy: true, error: null, notice: null })
    try {
      const outcome = await rpc<ExternalExtensionView>('bus/assistantConnectorsUpsertExtension', { input })
      if (!outcome.ok) {
        set({ busy: false, error: { message: outcome.error?.message || '保存外部服务失败', detail: outcome.error?.code } })
        return false
      }
      await get().load()
      set({ busy: false, notice: '已保存外部服务设置。' })
      return true
    } catch (error) {
      set({
        busy: false,
        error: { message: '保存外部服务失败', detail: error instanceof Error ? error.message : String(error) },
      })
      return false
    }
  },

  removeExtension: async (id) => {
    set({ busy: true, error: null })
    try {
      const outcome = await rpc<{ ok: true }>('bus/assistantConnectorsRemoveExtension', { id })
      if (!outcome.ok) {
        set({ busy: false, error: { message: outcome.error?.message || '移除扩展失败' } })
        return false
      }
      await get().load()
      set({ busy: false, notice: '已移除该外部服务。' })
      return true
    } catch {
      set({ busy: false, error: { message: '移除扩展失败' } })
      return false
    }
  },

  resolveApproval: input => changeApproval('ResolveApproval', input),
  undoApproval: ticketId => changeApproval('UndoApproval', { ticketId }),
  reconcileApproval: (ticketId, outcome) => changeApproval('ReconcileApproval', { ticketId, outcome }),
}))

async function changeApproval(method: 'ResolveApproval' | 'UndoApproval' | 'ReconcileApproval', input: { ticketId: string } & Record<string, unknown>) {
  try {
    const result = await rpc<ApprovalTicketView>(`bus/assistantConnectors${method}`, {
      input: { ...input, deviceId: getDeviceIdentity().deviceId },
    })
    if (!result.ok || !result.value) return null
    const ticket = result.value
    useAssistantConnectorsStore.setState(state => ({
      approvalsById: mergeApprovals(state.approvalsById, [ticket], ++syncVersion),
    }))
    return ticket
  } catch {
    return null
  } finally {
    const store = useAssistantConnectorsStore.getState()
    void store.load()
    void store.syncApprovals([input.ticketId])
  }
}
