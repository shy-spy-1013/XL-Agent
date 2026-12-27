export const calendarPresets = [
  { id: 'icloud', name: 'iCloud', url: 'https://caldav.icloud.com/', hint: '使用 Apple 账户和 App 专用密码' },
  { id: 'qq', name: 'QQ 日历', url: 'https://caldav.qq.com/', hint: '在邮箱开启 CalDAV 并生成授权码' },
  { id: 'netease', name: '网易日历', url: 'https://caldav.163.com/', hint: '使用邮箱授权码，企业邮箱请填写所在地区地址' },
  { id: 'feishu', name: '飞书', url: '', hint: '粘贴日历设置中生成的 CalDAV 地址、用户名和设备专用密码' },
  { id: 'dingtalk', name: '钉钉', url: '', hint: '粘贴日历同步页提供的 CalDAV 地址、用户名和密码' },
  { id: 'custom_caldav', name: '通用 CalDAV', url: '', hint: '填写服务器地址或日历集合地址' },
  { id: 'ics', name: '只读订阅', url: '', hint: '填写 HTTPS 日历订阅链接' },
] as const
export type SourceInput = {
  id?: string; presetId: typeof calendarPresets[number]['id']; name?: string; url?: string
  username?: string; secret?: string; calendarPath?: string; enabled?: boolean; writable?: boolean
}
export type CalendarSource = {
  id: string; kind: 'local' | 'caldav' | 'ics'; presetId: SourceInput['presetId'] | 'local'
  name: string; url: string; username: string; calendarPath: string; enabled: boolean; writable: boolean
  status: 'connected' | 'error' | 'disabled'; lastSyncAt: number | null; lastErrorFriendly: string | null; updatedAt: number
}
export type EventInput = {
  title: string; description?: string; location?: string; startAt: number; endAt?: number
  allDay?: boolean; timezone?: string; reminderOffsetMin?: number | null; sourceId?: string
}
export type CalendarEvent = Required<EventInput> & {
  version?: number
  id: string; status: 'confirmed' | 'cancelled'; linkedScheduleId: string | null; updatedAt: number
}
export type EventFilter = { from?: number; to?: number; query?: string; sourceId?: string; includeCancelled?: boolean }
export type EventMutation = { action: 'create'; event: EventInput } |
  { action: 'update'; id: string; patch: Partial<EventInput> } | { action: 'cancel'; id: string }
