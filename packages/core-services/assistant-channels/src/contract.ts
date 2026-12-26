export type AssistantChannelKind = 'weixin' | 'feishu' | 'wecom'
export const WEIXIN_ACTIVE_WINDOW_MS = 24 * 3_600_000
export const WEIXIN_MEDIA_MAX_BYTES = 20 * 1024 * 1024
export const WEIXIN_TEXT_CHUNK_LIMIT = 2000

export type WeixinChannelStatus = 'disconnected' | 'qr_pending' | 'connected' | 'expired' | 'error'
export type WeixinQrPhase = 'wait' | 'scaned' | 'need_verifycode' | 'verify_code_blocked' | 'expired' | 'confirmed' | 'already_connected' | 'failed'
export interface WeixinChannelAccountView {
  status: WeixinChannelStatus
  pushEnabled: boolean
  lastInboundAt: number | null
  lastOutboundAt: number | null
  lastErrorFriendly: string | null
  lastErrorDetail: string | null
}
export interface WeixinQrSessionView {
  qrSessionId: string
  qrDataUrl: string
  phase: WeixinQrPhase
  message: string
}
export interface WeixinChannelBootstrapResponse {
  account: WeixinChannelAccountView
  qr: WeixinQrSessionView | null
}
export interface AssistantChannelsRpcPort {
  bootstrap(): WeixinChannelBootstrapResponse
  startWeixinQr(): Promise<WeixinQrSessionView>
  pollWeixinQr(qrSessionId: string): Promise<WeixinQrSessionView>
  submitWeixinVerifyCode(qrSessionId: string, code: string): WeixinQrSessionView
  cancelWeixinQr(qrSessionId: string): WeixinChannelBootstrapResponse
  setWeixinPush(enabled: boolean): WeixinChannelBootstrapResponse
  sendWeixinTest(): Promise<{ ok: true }>
  disconnectWeixin(): WeixinChannelBootstrapResponse
}
export interface ChannelNotification {
  eventKey: string
  title: string
  body: string
  kind: string
  sourceId: string
}
export interface ChannelDelivery { delivered: boolean; fallbackNote?: string }
export interface AssistantChannelAdapter {
  readonly kind: AssistantChannelKind
  start(): void
  dispose(): Promise<void>
  deliver(event: ChannelNotification, context: { url: string }): Promise<ChannelDelivery>
  reply(accountId: string, text: string, files?: readonly ChannelFile[]): Promise<void>
}
export interface ChannelFile {
  name: string
  size: number
  url: string
  read(): Promise<Uint8Array>
}

export function parseApprovalShortCommand(text: string) {
  const match = /^(批准|取消)[ \t　]*(\d{4})$/u.exec(text.trim())
  return match ? { code: match[2], decision: match[1] === '批准' ? 'approve' as const : 'reject' as const } : null
}

export function stripMarkdownForWeixin(text: string): string {
  return text.replace(/^\s*```[^\n]*$/gm, '')
    .replace(/^ {0,3}(?:#{1,6}|>|[-*+])\s+/gm, prefix => /[-*+]/.test(prefix) ? '• ' : '')
    .replace(/!?\[([^\]]*)\]\(([^)]+)\)/g, '$1（$2）')
    .replace(/(\*\*|__|~~|`)(.+?)\1/g, '$2')
    .replace(/(^|[\s（(])([*_])([^\n*_]+)\2(?=[\s，。！？,.)）]|$)/g, '$1$3')
    .replace(/\n{3,}/g, '\n\n').trim()
}

export function splitWeixinTextChunks(text: string, limit = WEIXIN_TEXT_CHUNK_LIMIT): string[] {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('分段长度无效')
  const chars = Array.from(text)
  const chunks: string[] = []
  for (let i = 0; i < chars.length;) {
    let end = Math.min(i + limit, chars.length)
    if (end < chars.length) {
      for (let j = end; j > i + limit / 2; j--) {
        if (/[\n。！？；.!?\s]/u.test(chars[j - 1])) { end = j; break }
      }
    }
    chunks.push(chars.slice(i, end).join(''))
    i = end
  }
  return chunks
}

export function computeActiveWindowRemainingMs(lastInboundAt: number | null, now = Date.now()): number {
  if (lastInboundAt === null || lastInboundAt > now) return 0
  return Math.max(0, lastInboundAt + WEIXIN_ACTIVE_WINDOW_MS - now)
}
