import { rpc } from '../protocol/rpc.ts'

// 仅声明界面消费的总线字段，避免把后端数据库与传输依赖引入前端。
type Preset = 'icloud' | 'qq' | 'netease' | 'feishu' | 'dingtalk' | 'custom_caldav' | 'ics'
export type SourceInput = {
  id?: string; presetId: Preset; name?: string; url?: string; username?: string
  calendarPath?: string; secret?: string; enabled?: boolean; writable?: boolean
}
export type CalendarSource = {
  id: string; kind: 'local' | 'caldav' | 'ics'; presetId: Preset | 'local'; name: string
  url: string; enabled: boolean; writable: boolean; lastSyncAt: number | null
  status: 'connected' | 'error' | 'disabled'
}
export type CalendarData = {
  sources: CalendarSource[]
  presets: readonly { id: Preset; name: string; url: string; hint: string }[]
}
export type CalendarEvent = {
  id: string; sourceId: string; title: string; location: string; startAt: number; endAt: number
  allDay: boolean; reminderOffsetMin: number | null; linkedScheduleId: string | null
}

// 总线按参数名解包，删除与同步接收顶层 id。错误响应可能含地址或授权信息。
export async function connectionCall<T>(method: string, args: Record<string, unknown> = {}) {
  const result = await rpc<T>('bus/assistant' + method, args)
  if (!result.ok) throw new Error(method + ' · HTTP ' + result.status)
  return result.value
}

export const field = 'a-bg a-border-strong a-text mt-1 block min-h-10 w-full min-w-0 max-w-full rounded-xl border px-3 text-sm'
export const primary = 'a-primary min-h-9 rounded-xl px-3 text-xs font-medium disabled:opacity-50'
export const secondary = 'a-surface a-hover a-text a-border min-h-9 rounded-xl border px-3 text-xs disabled:opacity-50'
export const wrap = 'min-w-0 [overflow-wrap:anywhere]'
export function safeLabel(value: string) {
  return value.replace(/https?:\/\/\S+/giu, '（链接已隐藏）')
    .replace(/(?:bearer\s+|(?:token|api[_-]?key|secret|password)\s*[:=]\s*|sk-)[^\s]+/giu, '（凭证已隐藏）')
}

export function approvalTitle(title: string) {
  if (!title.startsWith('调用远程工具 ')) return safeLabel(title)
  const tool = title.slice('调用远程工具 '.length)
  if (/^update_title$/iu.test(tool)) return '修改标题'
  if (/^(?:send|publish)/iu.test(tool)) return '发送内容'
  if (/^(?:delete|remove|trash)/iu.test(tool)) return '删除内容'
  return '调用外部服务'
}
