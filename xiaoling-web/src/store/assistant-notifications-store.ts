import type {
  NotificationBootstrapResponse,
  NotificationDeviceView,
  NotificationEventView,
  NotificationSettingsPatch,
  NotificationSettingsView,
} from '@personal/assistant-notifications/contract'
import { create } from 'zustand'
import { getDeviceIdentity } from '../lib/device-identity.ts'
import { rpc } from '../protocol/rpc.ts'

export interface NotificationUiError {
  readonly message: string
  readonly detail: string
}

export interface AssistantNotificationsState {
  available: boolean
  loaded: boolean
  loading: boolean
  busy: boolean
  vapidPublicKey: string
  settings: NotificationSettingsView
  devices: NotificationDeviceView[]
  unread: NotificationEventView[]
  error: NotificationUiError | null
  notice: string | null
  load: () => Promise<void>
  registerCurrentDevice: () => Promise<void>
  enablePush: () => Promise<NotificationUiError | null>
  disablePush: () => Promise<NotificationUiError | null>
  removeDevice: (deviceId: string) => Promise<NotificationUiError | null>
  updateSettings: (patch: NotificationSettingsPatch) => Promise<NotificationUiError | null>
  markRead: (input: { eventKey?: string; sourceId?: string }) => Promise<void>
  sendTest: () => Promise<NotificationUiError | null>
  clearNotice: () => void
}

const DEFAULT_SETTINGS: NotificationSettingsView = {
  dndEnabled: true,
  dndStart: '23:00',
  dndEnd: '07:30',
  allowReminderDuringDnd: true,
  updatedAt: 0,
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding).replace(/-/gu, '+').replace(/_/gu, '/')
  const rawData = window.atob(base64)
  const buffer = new ArrayBuffer(rawData.length)
  const outputArray = new Uint8Array(buffer)
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

export function isPushSupportedInBrowser(): boolean {
  return typeof window !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window
}

export async function ensureServiceWorkerRegistered(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' })
  } catch {
    return null
  }
}

export const useAssistantNotificationsStore = create<AssistantNotificationsState>((set, get) => ({
  available: false,
  loaded: false,
  loading: false,
  busy: false,
  vapidPublicKey: '',
  settings: DEFAULT_SETTINGS,
  devices: [],
  unread: [],
  error: null,
  notice: null,

  clearNotice: () => set({ notice: null }),

  load: async () => {
    set({ loading: true })
    const identity = getDeviceIdentity()
    try {
      const outcome = await rpc<NotificationBootstrapResponse>('bus/assistantNotificationsBootstrap', { deviceId: identity.deviceId })
      if (!outcome.ok) {
        set({
          loading: false,
          loaded: true,
          error: {
            message: outcome.error?.message || '通知设置暂时没读出来，请稍后再试。',
            detail: `${outcome.error?.code ?? 'RPC_ERROR'} (status=${outcome.status ?? 'none'})`,
          },
        })
        return
      }
      if (outcome.value === undefined) {
        set({
          loading: false,
          loaded: true,
          error: {
            message: '通知设置暂时没读出来，请稍后再试。',
            detail: `EMPTY_VALUE (status=${outcome.status ?? 'none'})`,
          },
        })
        return
      }
      set({
        available: outcome.value.available,
        loaded: true,
        loading: false,
        vapidPublicKey: outcome.value.vapidPublicKey,
        settings: outcome.value.settings,
        devices: [...outcome.value.devices],
        unread: [...outcome.value.unread],
        error: null,
      })
    } catch (err) {
      set({
        loading: false,
        loaded: true,
        error: {
          message: '通知设置暂时没读出来，请检查网络后重试。',
          detail: err instanceof Error ? err.message : String(err),
        },
      })
    }
  },

  registerCurrentDevice: async () => {
    const identity = getDeviceIdentity()
    try {
      await rpc<NotificationDeviceView>('bus/assistantNotificationsRegisterDevice', {
        input: {
          deviceId: identity.deviceId,
          channel: identity.channel,
          label: identity.label,
          userAgentShort: identity.userAgentShort,
        },
      })
    } catch {
      // 设备登记失败不阻断对话
    }
  },

  enablePush: async () => {
    if (!isPushSupportedInBrowser()) {
      const err = { message: '当前浏览器不支持系统推送，请换成新版 Chrome / Edge，或在 iPhone 添加到主屏幕后打开。', detail: 'PUSH_API_UNSUPPORTED' }
      set({ error: err, notice: null })
      return err
    }
    set({ busy: true, error: null, notice: null })
    try {
      if (get().vapidPublicKey.length === 0) {
        await get().load()
      }
      const vapidPublicKey = get().vapidPublicKey
      if (vapidPublicKey.length === 0) {
        const err = { message: '服务端推送密钥还没有就绪，请稍后刷新重试。', detail: 'MISSING_VAPID_PUBLIC_KEY' }
        set({ busy: false, error: err })
        return err
      }
      const permission = await window.Notification.requestPermission()
      if (permission !== 'granted') {
        const err = {
          message: '还没有获得通知权限。你可以在浏览器地址栏旁的站点设置里允许「通知」，再回来点开启。',
          detail: `NOTIFICATION_PERMISSION=${permission}`,
        }
        set({ busy: false, error: err })
        return err
      }
      const registration = await ensureServiceWorkerRegistered()
      if (registration === null) {
        const err = { message: '后台收件服务启动失败，请确认使用的是正式 HTTPS 域名后重试。', detail: 'SW_REGISTER_FAILED' }
        set({ busy: false, error: err })
        return err
      }
      // 同一站点可切换账号。让浏览器按当前账号的公钥校验订阅，不能直接复用上个账号的订阅。
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
      })
      const json = subscription.toJSON()
      const endpoint = typeof json.endpoint === 'string' ? json.endpoint : ''
      const p256dh = typeof json.keys?.p256dh === 'string' ? json.keys.p256dh : ''
      const auth = typeof json.keys?.auth === 'string' ? json.keys.auth : ''
      if (endpoint.length === 0 || p256dh.length === 0 || auth.length === 0) {
        const err = { message: '浏览器返回的推送凭证不完整，请重新尝试。', detail: 'INVALID_PUSH_SUBSCRIPTION_JSON' }
        set({ busy: false, error: err })
        return err
      }
      const identity = getDeviceIdentity()
      const outcome = await rpc<NotificationDeviceView>('bus/assistantNotificationsSubscribePush', {
        input: {
          deviceId: identity.deviceId,
          channel: identity.channel,
          label: identity.label,
          userAgentShort: identity.userAgentShort,
          subscription: { endpoint, keys: { p256dh, auth } },
        },
      })
      if (!outcome.ok) {
        const err = {
          message: outcome.error?.message || '开启推送失败，请稍后重试。',
          detail: `${outcome.error?.code ?? 'RPC_ERROR'}`,
        }
        set({ busy: false, error: err })
        return err
      }
      await get().load()
      set({ busy: false, error: null, notice: '本机推送已开启，可以点「发一条测试推送」试试。' })
      return null
    } catch (error) {
      const err = {
        message: '开启推送没有成功，请确认浏览器支持并稍后重试。',
        detail: error instanceof Error ? error.message : String(error),
      }
      set({ busy: false, error: err })
      return err
    }
  },

  disablePush: async () => {
    set({ busy: true, error: null, notice: null })
    try {
      const identity = getDeviceIdentity()
      try {
        const registration = await navigator.serviceWorker?.getRegistration('/')
        const sub = await registration?.pushManager.getSubscription()
        const key = sub?.options?.applicationServerKey
        const currentKey = urlBase64ToUint8Array(get().vapidPublicKey)
        if (sub && key && key.byteLength === currentKey.length
          && new Uint8Array(key).every((byte, i) => byte === currentKey[i])) await sub.unsubscribe()
      } catch {
        // 本地解绑失败仍继续清理服务端记录
      }
      const outcome = await rpc<NotificationDeviceView>('bus/assistantNotificationsUnsubscribePush', { deviceId: identity.deviceId })
      if (!outcome.ok) {
        const err = {
          message: outcome.error?.message || '关闭推送失败，请稍后重试。',
          detail: `${outcome.error?.code ?? 'RPC_ERROR'}`,
        }
        set({ busy: false, error: err })
        return err
      }
      await get().load()
      set({ busy: false, error: null, notice: '已关闭本机系统推送。' })
      return null
    } catch (error) {
      const err = {
        message: '关闭推送失败，请稍后重试。',
        detail: error instanceof Error ? error.message : String(error),
      }
      set({ busy: false, error: err })
      return err
    }
  },

  removeDevice: async (deviceId: string) => {
    set({ busy: true, error: null, notice: null })
    try {
      const outcome = await rpc<{ ok: true }>('bus/assistantNotificationsRemoveDevice', { deviceId })
      if (!outcome.ok) {
        const err = {
          message: outcome.error?.message || '移除设备失败，请稍后重试。',
          detail: `${outcome.error?.code ?? 'RPC_ERROR'}`,
        }
        set({ busy: false, error: err })
        return err
      }
      await get().load()
      set({ busy: false, error: null, notice: '已移除该设备。' })
      return null
    } catch (error) {
      const err = {
        message: '移除设备失败，请稍后重试。',
        detail: error instanceof Error ? error.message : String(error),
      }
      set({ busy: false, error: err })
      return err
    }
  },

  updateSettings: async (patch: NotificationSettingsPatch) => {
    set({ busy: true, error: null, notice: null })
    try {
      const outcome = await rpc<NotificationSettingsView>('bus/assistantNotificationsUpdateSettings', { patch })
      if (!outcome.ok) {
        const err = {
          message: outcome.error?.message || '保存通知偏好失败，请检查时间格式后重试。',
          detail: `${outcome.error?.code ?? 'RPC_ERROR'}`,
        }
        set({ busy: false, error: err })
        return err
      }
      if (outcome.value === undefined) {
        const err = {
          message: '保存通知偏好失败，请检查时间格式后重试。',
          detail: 'EMPTY_VALUE',
        }
        set({ busy: false, error: err })
        return err
      }
      set({ busy: false, settings: outcome.value, error: null, notice: '已保存通知偏好。' })
      return null
    } catch (error) {
      const err = {
        message: '保存通知偏好失败，请稍后再试。',
        detail: error instanceof Error ? error.message : String(error),
      }
      set({ busy: false, error: err })
      return err
    }
  },

  markRead: async (input) => {
    const identity = getDeviceIdentity()
    try {
      await rpc('bus/assistantNotificationsMarkRead', {
        input: {
          ...input,
          deviceId: identity.deviceId,
        },
      })
      void get().load()
    } catch {
      // 已读同步失败不阻断用户操作
    }
  },

  sendTest: async () => {
    set({ busy: true, error: null, notice: null })
    try {
      const identity = getDeviceIdentity()
      const outcome = await rpc<{ ok: true; sent: boolean }>('bus/assistantNotificationsSendTest', { deviceId: identity.deviceId })
      if (!outcome.ok) {
        const err = {
          message: outcome.error?.message || '测试推送发送失败，请稍后重试。',
          detail: `${outcome.error?.code ?? 'RPC_ERROR'}`,
        }
        set({ busy: false, error: err })
        return err
      }
      set({ busy: false, error: null, notice: '测试推送已发出，请留意系统通知栏。' })
      return null
    } catch (error) {
      const err = {
        message: '测试推送发送失败，请稍后重试。',
        detail: error instanceof Error ? error.message : String(error),
      }
      set({ busy: false, error: err })
      return err
    }
  },
}))
