import type { NotificationChannel } from '@personal/assistant-notifications/contract'

const DEVICE_ID_STORAGE_KEY = 'xiaoling.device_id'

export interface DeviceIdentity {
  readonly deviceId: string
  readonly channel: NotificationChannel
  readonly label: string
  readonly userAgentShort: string
}

function generateDeviceId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `dev_${crypto.randomUUID().replace(/-/gu, '').slice(0, 16)}`
    }
  } catch {
    // 忽略
  }
  return `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false
  const nav = window.navigator as Navigator & { standalone?: boolean }
  if (nav.standalone === true) return true
  try {
    return window.matchMedia?.('(display-mode: standalone)').matches === true
  } catch {
    return false
  }
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/iPad|iPhone|iPod/iu.test(ua)) return true
  // iPadOS 13+ 伪装成 MacIntel
  return navigator.platform === 'MacIntel' && (navigator.maxTouchPoints ?? 0) > 1
}

export function isIosSafariBrowser(): boolean {
  if (!isIosDevice() || isStandalonePwa()) return false
  const ua = typeof navigator !== 'undefined' ? (navigator.userAgent || '') : ''
  return /Safari/iu.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|MicroMessenger/iu.test(ua)
}

function shortOsLabel(ua: string): string {
  if (/iPhone/iu.test(ua)) return 'iPhone'
  if (/iPad/iu.test(ua)) return 'iPad'
  if (/Android/iu.test(ua)) return 'Android'
  if (/Macintosh|Mac OS X/iu.test(ua)) return 'Mac'
  if (/Windows/iu.test(ua)) return 'Windows'
  if (/Linux/iu.test(ua)) return 'Linux'
  return '设备'
}

function shortBrowserLabel(ua: string, standalone: boolean): string {
  if (standalone) return '桌面应用'
  if (/Edg\//iu.test(ua)) return 'Edge'
  if (/Chrome\//iu.test(ua) && !/Edg\//iu.test(ua)) return 'Chrome'
  if (/Firefox\//iu.test(ua)) return 'Firefox'
  if (/Safari\//iu.test(ua) && !/Chrome\//iu.test(ua)) return 'Safari'
  return '浏览器'
}

let cachedDeviceId: string | null = null

export function getDeviceIdentity(): DeviceIdentity {
  if (typeof window === 'undefined') {
    return { deviceId: 'dev_ssr', channel: 'web', label: '网页端', userAgentShort: '' }
  }
  if (cachedDeviceId === null) {
    try {
      const existing = window.localStorage.getItem(DEVICE_ID_STORAGE_KEY)?.trim() ?? ''
      if (existing.length > 0 && existing.length <= 128) {
        cachedDeviceId = existing
      } else {
        const next = generateDeviceId()
        window.localStorage.setItem(DEVICE_ID_STORAGE_KEY, next)
        cachedDeviceId = next
      }
    } catch {
      cachedDeviceId = generateDeviceId()
    }
  }
  const ua = window.navigator.userAgent || ''
  const standalone = isStandalonePwa()
  const os = shortOsLabel(ua)
  const browser = shortBrowserLabel(ua, standalone)
  return {
    deviceId: cachedDeviceId,
    channel: standalone ? 'pwa' : 'web',
    label: `${os} · ${browser}`,
    userAgentShort: `${os}/${browser}`,
  }
}
