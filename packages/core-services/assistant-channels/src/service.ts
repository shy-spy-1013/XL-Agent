import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import QRCode from 'qrcode'
import {
  computeActiveWindowRemainingMs, parseApprovalShortCommand, splitWeixinTextChunks, stripMarkdownForWeixin,
  WEIXIN_MEDIA_MAX_BYTES, type AssistantChannelAdapter, type AssistantChannelsRpcPort, type ChannelDelivery,
  type ChannelFile, type ChannelNotification, type WeixinChannelBootstrapResponse, type WeixinQrSessionView,
} from './contract.ts'
import { isInQuietHours, DEFAULT_DND_START, DEFAULT_DND_END } from '../../assistant-notifications/src/contract.ts'
import { ChannelSecretVault } from './secret-vault.ts'
import { ChannelStore, type Account } from './store.ts'
import {
  WeixinClient, MediaTooLarge, UnsafeWeixinUrl, WeixinApiError, WeixinExpired, type WeixinClientOptions, type WeixinMessage,
} from './weixin-client.ts'

// 只读取卡片、转发与引用里的公开链接。附件下载地址、凭证等协议字段不进对话。
function forwardedUrls(items: NonNullable<WeixinMessage['item_list']>): string[] {
  const urls = new Set<string>()
  function visit(value: unknown, depth: number) {
    if (!value || depth > 8 || urls.size >= 12) return
    if (typeof value === 'string') {
      for (const match of value.matchAll(/https?:\/\/[^\s<>"'，。！？】]+/giu)) {
        const url = match[0].replaceAll('&amp;', '&')
        if (url.length <= 4096 && URL.canParse(url)) urls.add(url)
        if (urls.size >= 12) break
      }
    } else if (Array.isArray(value)) {
      for (const child of value) visit(child, depth + 1)
    } else if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        if (/^(?:ref_msg|message_item|item_list|text_item|text|title|url|link|href|content|description|(?:link|web|webpage|app|share|card|forward|article|rich_text|appmsg|url|news)(?:_item|_msg|_url|_list)?)$/iu.test(key)) {
          visit(child, depth + 1)
        }
      }
    }
  }
  for (const { text_item: _, ...item } of items) visit(item, 0)
  return [...urls]
}

const renewalWords = new Set([
  '1', '收到', '续', '续上', '续窗', '续一下', '续期', '好', '好的', '好滴', '好哒', '行', '嗯', '嗯嗯', 'ok', 'okay', 'k', 'yes',
])
const renewalEmoji = /^(?:\[[^\s\[\]]{1,12}\]|[#*0-9]\ufe0f?\u20e3|[\p{Extended_Pictographic}\p{Emoji_Presentation}\p{Regional_Indicator}\p{Emoji_Modifier}\u200d\ufe0f\ufe0e])+$/u
const cardFields = new Set(['video_item', 'appmsg_item', 'link_item', 'share_item', 'card_item', 'article_item', 'title', 'url', 'href'])

function isWindowRenewalReply(items: NonNullable<WeixinMessage['item_list']>, urls: string[]): boolean {
  if (items.length !== 1 || urls.length) return false
  const single = items[0]
  if ('ref_msg' in single || 'file_item' in single || 'image_item' in single || 'voice_item' in single) return false
  const keys = Object.keys(single)
  if (single.text_item?.text === undefined) {
    // 部分微信表情包只携带协议类型，未知业务字段仍交给原有消息处理流程。
    return keys.some(key => key === 'emoji_item' || key === 'emoticon_item' || key === 'sticker_item')
      || (keys.length === 1 && keys[0] === 'type')
  }
  if (keys.some(key => cardFields.has(key))) return false
  const raw = single.text_item.text.trim()
  if (!raw || raw.length > 64) return false
  const word = raw.replace(/^[\s「」『』"'()]+|[\s「」『』"'()。!！~～.…、，,]+$/gu, '').toLowerCase()
  return renewalWords.has(word) || renewalEmoji.test(raw.replace(/\s+/gu, ''))
}

export interface WeixinInput {
  signal: AbortSignal
  accountId: string
  inputId: string
  text: string
  files: { name: string; image: boolean; bytes: Buffer }[]
}
type WeixinInputResult = void | { rejectedMessage?: string }

export interface AssistantChannelsOptions extends WeixinClientOptions {
  home: string
  masterKey?: string | Buffer | null
  hasActiveWeixinProactiveSource?(): boolean | Promise<boolean>
  isQuietHours?(now: number): boolean
  now?: () => number
  publicBaseUrl?: string
  onInput(input: WeixinInput): WeixinInputResult | Promise<WeixinInputResult>
  canTranscribeVoice?(): boolean
  transcribeVoice?(bytes: Uint8Array, signal: AbortSignal): Promise<string>
  resolveApproval?(input: { ticketId: string; decision: 'approve' | 'reject'; deviceId: string }): Promise<string>
  approvalExpiresAt?(ticketId: string): number | undefined
  onExpired?(): Promise<void>
}
interface Scan {
  abort: AbortController
  client: WeixinClient
  view: WeixinQrSessionView
  base: string
  qr: string
  code?: string
  polling?: Promise<WeixinQrSessionView>
  retries: number
}
interface Connection {
  abort: AbortController
  client: WeixinClient
  id: string
  owner: string
  context?: string
  ticket?: string
  typing?: Promise<void>
}

function messageKey(message: WeixinMessage) {
  const key = message.message_id || [message.seq, message.create_time_ms, message.client_id]
  return createHash('sha256').update(JSON.stringify(key)).digest('hex')
}

function logInboundError(error: unknown) {
  // 异常的 name 也可能由外部输入赋值，只输出已知类型名。
  const known = [MediaTooLarge, UnsafeWeixinUrl, WeixinApiError, WeixinExpired, TypeError, RangeError, SyntaxError, Error]
  const errorName = known.find(type => error instanceof type)?.name ?? 'UnknownError'
  process.stderr.write(JSON.stringify({ errorName }) + '\n')
}

export class AssistantChannelsService implements AssistantChannelsRpcPort, AssistantChannelAdapter {
  readonly kind = 'weixin'
  readonly publicBaseUrl: string
  private options: AssistantChannelsOptions
  private now: () => number
  private store: ChannelStore
  private vault: ChannelSecretVault
  #scan?: Scan
  #connection?: Connection
  private jobs = new Set<Promise<void>>()
  private closed = false
  private renewalTimer?: ReturnType<typeof setInterval>

  constructor(options: AssistantChannelsOptions) {
    const { masterKey, ...channelOptions } = options
    this.options = channelOptions
    this.now = options.now ?? Date.now
    const publicUrl = new URL(options.publicBaseUrl?.trim() || process.env.XIAOLING_PUBLIC_BASE_URL?.trim() || 'https://xiaoling.local')
    if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password) throw new Error('公网地址无效')
    this.publicBaseUrl = publicUrl.origin
    this.vault = new ChannelSecretVault(join(options.home, 'channels'), masterKey)
    this.store = new ChannelStore(join(options.home, 'assistant-channels.db'))
  }

  bootstrap(): WeixinChannelBootstrapResponse {
    const row = this.store.account()
    const qr = this.#scan?.view
    return {
      account: {
        status: row?.status ?? (qr ? 'qr_pending' : 'disconnected'),
        pushEnabled: row?.push_enabled !== 0,
        lastInboundAt: row?.last_inbound_at ?? null,
        lastOutboundAt: row?.last_outbound_at ?? null,
        lastErrorFriendly: row?.last_error_friendly ?? null,
        lastErrorDetail: row?.last_error_detail ?? null,
      },
      qr: qr && qr.phase !== 'confirmed' ? { ...qr } : null,
    }
  }

  private requireScan(id: string): Scan {
    if (this.closed || !this.#scan || this.#scan.view.qrSessionId !== id) throw new Error('二维码已失效')
    return this.#scan
  }
  private cancelScan() {
    this.#scan?.abort.abort()
    this.#scan = undefined
  }
  cancelWeixinQr(id: string) {
    this.requireScan(id)
    this.cancelScan()
    return this.bootstrap()
  }
  async startWeixinQr() {
    if (this.closed) throw new Error('服务已关闭')
    this.cancelScan()
    const abort = new AbortController()
    const client = new WeixinClient(this.options, abort.signal)
    const scan: Scan = {
      abort, client, base: client.api, qr: '', retries: 0,
      view: { qrSessionId: randomUUID(), qrDataUrl: '', phase: 'wait', message: '正在生成二维码…' },
    }
    this.#scan = scan
    return this.refreshQr(scan)
  }
  private async refreshQr(scan: Scan) {
    try {
      const old = this.store.account()
      const token = old && this.vault.get(old.account_id)?.botToken
      const result = await scan.client.call('get_bot_qrcode?bot_type=3', { local_token_list: token ? [token] : [] })
      if (!result.qrcode || !result.qrcode_img_content) throw new Error()
      const image = await QRCode.toDataURL(result.qrcode_img_content, { width: 280, margin: 2 })
      scan.base = scan.client.api
      scan.qr = result.qrcode
      scan.view = { ...scan.view, phase: 'wait', qrDataUrl: image, message: '请用微信扫一扫' }
    } catch {
      scan.view = { ...scan.view, phase: 'failed', message: '暂时无法获取二维码，请刷新重试。' }
    }
    return { ...this.requireScan(scan.view.qrSessionId).view }
  }
  submitWeixinVerifyCode(id: string, code: string) {
    const scan = this.requireScan(id)
    if (scan.view.phase !== 'need_verifycode' || typeof code !== 'string' || !/^\d{1,12}$/.test(code)) throw new Error('验证码无效')
    scan.code = code
    scan.view = { ...scan.view, phase: 'wait', message: '正在核对验证码…' }
    return { ...scan.view }
  }
  async pollWeixinQr(id: string) {
    const scan = this.requireScan(id)
    if (!['wait','scaned'].includes(scan.view.phase)) return { ...scan.view }
    return scan.polling ??= this.advance(scan).finally(() => { scan.polling = undefined })
  }
  private async advance(scan: Scan) {
    const set = (phase: WeixinQrSessionView['phase'], message: string) => {
      scan.view = { ...scan.view, phase, message }
      return { ...scan.view }
    }
    try {
      const result = await scan.client.qrStatus(scan.base, scan.qr, scan.code)
      scan.abort.signal.throwIfAborted()
      scan.code = undefined
      switch (result.status) {
        case 'wait': return { ...scan.view }
        case 'scaned_but_redirect': {
          if (!result.redirect_host || /[\s/?#@\\]/.test(result.redirect_host)) throw new Error()
          const { url } = await scan.client.check('https://' + result.redirect_host, true)
          scan.base = url.origin
          return set('scaned', '已扫码，请在手机微信确认')
        }
        case 'scaned': return set('scaned', '已扫码，请在手机微信确认')
        case 'need_verifycode': return set('need_verifycode', '请输入微信显示的验证码')
        case 'verify_code_blocked':
        case 'expired': {
          const blocked = result.status === 'verify_code_blocked'
          if (scan.retries++ < 3) {
            await this.refreshQr(scan)
            if (scan.view.phase === 'wait') return set('wait', (blocked ? '验证码错误次数过多' : '原二维码已过期') + '，已刷新，请重新扫码')
            return { ...scan.view }
          }
          return set(result.status, blocked ? '验证码错误次数过多，请刷新二维码' : '二维码已过期，请刷新')
        }
        case 'binded_redirect': return set('already_connected', '已连接，无需重复扫码')
        case 'confirmed': {
          const { bot_token, ilink_bot_id: id, ilink_user_id: owner, baseurl } = result
          if (![bot_token, id, owner].every(value => typeof value === 'string' && value.trim())) throw new Error()
          const { url } = await scan.client.check(baseurl || scan.base, true)
          await scan.client.check(scan.client.cdn, true)
          scan.abort.signal.throwIfAborted()
          const old = this.store.account()
          this.vault.set(id!, { botToken: bot_token! })
          this.stop()
          this.store.bind(id!, owner!, url.href.replace(/\/+$/, ''), scan.client.cdn, this.now())
          this.start()
          if (old && old.account_id !== id) this.vault.delete(old.account_id)
          scan.qr = ''
          scan.view.qrDataUrl = ''
          return set('confirmed', '微信已连接')
        }
        default: throw new Error()
      }
    } catch {
      return set('failed', '微信连接未完成，请刷新二维码重试。')
    }
  }

  setWeixinPush(enabled: boolean) {
    if (typeof enabled !== 'boolean' || !this.#connection) throw new Error('请先连接微信')
    this.store.push(enabled, this.now())
    return this.bootstrap()
  }
  async sendWeixinTest() {
    const c = this.#connection
    if (!c) throw new Error('请先连接微信')
    await this.send(c, { type: 1, text_item: { text: '你好，我是晓灵。微信消息已接通。' } }, 500)
    return { ok: true as const }
  }
  disconnectWeixin() {
    this.cancelScan()
    this.stop()
    const old = this.store.account()
    if (old) this.vault.delete(old.account_id)
    this.store.clear()
    return this.bootstrap()
  }

  start() {
    if (this.closed || this.#connection) return
    const row = this.store.account()
    if (!row || row.status === 'expired' || row.status === 'disconnected') return
    try {
      const secrets = this.vault.get(row.account_id)
      if (!secrets?.botToken) throw new Error()
      const abort = new AbortController()
      const client = new WeixinClient({ ...this.options, apiBaseUrl: row.api_base_url, cdnBaseUrl: row.cdn_base_url }, abort.signal, secrets.botToken)
      const c = { id: row.account_id, owner: row.owner_user_id, context: secrets.contextToken, client, abort }
      this.#connection = c
      if (this.options.hasActiveWeixinProactiveSource) {
        this.renewalTimer = setInterval(() => {
          void this.checkWindowRenewal().catch(logInboundError)
        }, 600_000)
        this.renewalTimer.unref()
      }
      const job = this.listen(c, row).finally(() => this.jobs.delete(job))
      this.jobs.add(job)
    } catch {
      this.store.status('error', '微信连接信息不可用，请重新扫码。', '本机缺少有效凭证', this.now())
    }
  }
  get connectedAccountId() { return this.#connection?.id }
  async checkWindowRenewal(): Promise<void> {
    const c = this.#connection
    if (!c || this.closed) return
    const eligible = () => {
      const row = this.store.account()
      if (!row || row.account_id !== c.id || !row.push_enabled || row.status !== 'connected' || row.last_inbound_at === null) return
      const now = this.now()
      const age = now - row.last_inbound_at
      if (age < 22 * 3600_000 || age >= 23.75 * 3600_000) return
      if (this.options.isQuietHours?.(now) ?? isInQuietHours(now, {
        dndEnabled: true, dndStart: DEFAULT_DND_START, dndEnd: DEFAULT_DND_END,
      })) return
      return row.last_inbound_at
    }
    const inbound = eligible()
    if (inbound === undefined || !await this.options.hasActiveWeixinProactiveSource?.()) return
    if (this.closed || c !== this.#connection || eligible() !== inbound || !this.store.claimRenewal(c.id, inbound, this.now())) return
    try {
      await this.text(c, '微信 24 小时主动推送窗口快到期啦～如果明天还要在微信收晨报或新邮件提醒，随手回我个「1」或表情就能续上。')
    } catch (error) {
      this.store.consumeRenewal(c.id, inbound, this.now())
      throw error
    }
  }
  private stop() {
    clearInterval(this.renewalTimer)
    this.#connection?.abort.abort()
    this.#connection = undefined
  }
  private expire(c: Connection) {
    if (this.#connection !== c) return
    this.stop()
    this.store.status('expired', '微信登录已过期，请重新扫码连接', '微信会话已失效（-14）', this.now())
    const job = this.options.onExpired?.().catch(() => undefined)
    if (job) {
      this.jobs.add(job)
      void job.finally(() => this.jobs.delete(job))
    }
  }
  private async listen(c: Connection, account: Account) {
    let cursor = account.get_updates_buf
    let timeout = 35000
    let errors = 0
    const signal = c.abort.signal
    while (!signal.aborted) {
      try {
        const result = await c.client.call('getupdates', { get_updates_buf: cursor }, timeout)
        if (signal.aborted) break
        if (errors || account.status === 'error') {
          this.store.status('connected', null, null, this.now())
          account.status = 'connected'
        }
        errors = 0
        if (Number.isSafeInteger(result.longpolling_timeout_ms) && result.longpolling_timeout_ms! > 0) timeout = result.longpolling_timeout_ms!
        for (const message of result.msgs ?? []) {
          if (signal.aborted) return
          try {
            await this.receive(c, message)
          } catch (error) {
            logInboundError(error)
            throw error
          }
        }
        if (signal.aborted) break
        if (typeof result.get_updates_buf === 'string' && cursor !== result.get_updates_buf) {
          cursor = result.get_updates_buf
          this.store.cursor(cursor, this.now())
        }
        if (!result.msgs?.length) await delay(300, undefined, { signal })
      } catch (error) {
        if (signal.aborted) break
        if (error instanceof WeixinExpired) { this.expire(c); break }
        if (++errors === 3) this.store.status('error', '微信连接中断，正在自动重试。', '连续三次收取消息失败', this.now())
        await delay(Math.min(60000, 1000 * 2 ** Math.min(errors - 1, 6)), undefined, { signal }).catch(() => {})
      }
    }
  }

  private async receive(c: Connection, message: WeixinMessage) {
    const hasGroup = typeof message?.group_id === 'string' && message.group_id.trim().length > 0
    const ownerMatch = typeof message?.from_user_id === 'string' && message.from_user_id.trim() === c.owner.trim()
    const items = Array.isArray(message?.item_list) ? message.item_list : []
    if (!message || message.message_type === 2 || hasGroup || !ownerMatch) {
      process.stderr.write(JSON.stringify({
        message_type: Number.isSafeInteger(message?.message_type) ? message.message_type : null,
        hasGroup, ownerMatch, itemCount: items.length,
      }) + '\n')
      return
    }
    const now = this.now()
    const sentAt = message.create_time_ms && message.create_time_ms > 0 ? Math.min(now, message.create_time_ms) : now
    const key = messageKey(message)
    const { accepted, pendingRenewal } = this.store.inbound(c.id, key, now, sentAt)
    if (!accepted) return
    if (message.context_token) {
      c.context = message.context_token
      this.vault.set(c.id, { ...this.vault.get(c.id)!, contextToken: c.context })
    }
    const texts = items.map(item => item.text_item?.text || item.voice_item?.text || '').filter(Boolean)
    // 仅主人直接输入的文字可核销。引用、附件、语音转写均不能代替明确授权。
    const single = items.length === 1 ? items[0] : undefined
    const urls = forwardedUrls(items)
    const command = single?.text_item?.text && !single.ref_msg && !urls.length && !single.file_item && !single.image_item && !single.voice_item
      ? parseApprovalShortCommand(single.text_item.text) : null
    if (command) {
      if (!this.options.resolveApproval) {
        await this.text(c, '当前账号未开通外部审批功能。')
        return
      }
      const ticketId = this.store.consume(c.id, command.code, now, sentAt)
      const summary = ticketId
        ? await this.options.resolveApproval({ ticketId, decision: command.decision, deviceId: 'weixin:' + c.id })
          .catch(error => {
            logInboundError(error)
            return '暂时无法确认执行结果，请到网页查看审批状态。'
          })
        : '短码无效、已使用或已过期，请到网页查看审批状态。'
      await this.text(c, summary)
      return
    }
    if (pendingRenewal && isWindowRenewalReply(items, urls)) {
      await this.text(c, '已续上，未来 24 小时晨报和提醒会照常发到微信～')
      return
    }
    for (const { voice_item: voice } of items) {
      if (!voice || voice.text?.trim()) continue
      try {
        if (!voice.media || !this.options.transcribeVoice || this.options.canTranscribeVoice?.() === false) throw new Error()
        const bytes = await c.client.download({ voice_item: voice })
        c.abort.signal.throwIfAborted()
        const transcript = await this.options.transcribeVoice(bytes, c.abort.signal)
        if (!transcript.trim()) throw new Error()
        texts.push(transcript.trim())
      } catch {
        if (!c.abort.signal.aborted) await this.text(c, '这条语音微信暂未附带文字转写，麻烦先长按转文字，或直接发文字给我。')
        return
      }
    }
    if (texts.some(text => parseApprovalShortCommand(text)) || parseApprovalShortCommand(texts.join(''))) {
      await this.text(c, '请单独发送文字「批准 四位短码」或「取消 四位短码」。')
      return
    }
    const files: WeixinInput['files'] = []
    let result: WeixinInputResult
    try {
      for (const item of items) {
        if (!item.image_item && !item.file_item) continue
        const bytes = await c.client.download(item)
        const name = (item.file_item?.file_name || '微信图片.jpg').split(/[\\/]/).pop()!.replace(/[\x00-\x1f]/g, '')
        files.push({ name, image: !!item.image_item, bytes })
      }
      if (!texts.some(value => value.trim()) && !files.length && !urls.length) {
        if (items.some(item => item.voice_item)) {
          await this.text(c, '这条语音微信暂未附带文字转写，麻烦先长按转文字，或直接发文字给我。')
        } else if (items.length) {
          await this.text(c, '微信暂未把这张卡片的链接传过来，请复制链接文字发给我，我马上帮你读。')
        }
        return
      }
      const quotes = items.flatMap(({ ref_msg: ref }) => {
        const value = ref?.message_item?.text_item?.text || ref?.message_item?.voice_item?.text || ref?.title
        return value ? ['【微信引用，仅作参考】' + value.slice(0, 500)] : []
      })
      const visible = [...texts, ...quotes].join('\n')
      for (const url of urls) if (!visible.includes(url)) quotes.push('【微信转发链接，仅作参考】' + url)
      c.abort.signal.throwIfAborted()
      this.typing(c, 1)
      result = await this.options.onInput({
        signal: c.abort.signal, accountId: c.id, inputId: 'weixin:' + c.id + ':' + key,
        text: [...texts, ...quotes].join('\n'), files,
      })
    } catch (error) {
      logInboundError(error)
      this.typing(c, 2)
      if (!c.abort.signal.aborted) await this.text(c, error instanceof MediaTooLarge
        ? '附件超过 20 MiB，请压缩后再发。' : '消息或附件未能处理，请检查格式后重试。')
      return
    }
    // 拒绝回执发送失败由收信循环处理，不能误报附件错误。
    if (result?.rejectedMessage !== undefined) {
      this.typing(c, 2)
      if (!c.abort.signal.aborted) await this.text(c, result.rejectedMessage)
    }
  }

  private typing(c: Connection, status: 1 | 2) {
    c.typing = (c.typing ?? Promise.resolve()).then(async () => {
      if (!c.ticket) {
        if (status === 2) return
        c.ticket = (await c.client.call('getconfig', { ilink_user_id: c.owner, context_token: c.context }, 5000)).typing_ticket
      }
      if (c.ticket) await c.client.call('sendtyping', { ilink_user_id: c.owner, typing_ticket: c.ticket, status }, 5000)
    }).catch(() => { c.ticket = undefined })
  }

  private async send(c: Connection, item: object, retryDelayMs?: number): Promise<void> {
    try {
      await c.client.send(c.owner, c.context, item)
    } catch (error) {
      if (error instanceof WeixinExpired) {
        this.expire(c)
        throw error
      }
      if (retryDelayMs === undefined || c.abort.signal.aborted ||
          error instanceof UnsafeWeixinUrl || error instanceof MediaTooLarge) throw error
      await delay(retryDelayMs, undefined, { signal: c.abort.signal })
      return this.send(c, item)
    }
    // 微信已确认发送，本地记账失败不能触发重发。
    if (c === this.#connection) this.store.sent(c.id, this.now())
  }
  private async text(c: Connection, text: string) {
    for (const chunk of splitWeixinTextChunks(text)) {
      if (chunk.trim()) await this.send(c, { type: 1, text_item: { text: chunk } })
    }
  }
  async reply(accountId: string, text: string, files: readonly ChannelFile[] = []) {
    const c = this.#connection
    if (!c || c.id !== accountId) return
    try {
      await this.text(c, stripMarkdownForWeixin(text))
      for (const file of files) {
        const image = /\.(png|jpe?g|gif|webp)$/i.test(file.name)
        if (file.size <= WEIXIN_MEDIA_MAX_BYTES && (image || /\.(xlsx?|docx?|csv|md|markdown|pdf|txt)$/i.test(file.name))) {
          try {
            const item = await c.client.upload(c.owner, file.name, await file.read(), image)
            await this.send(c, item)
            continue
          } catch (error) {
            if (error instanceof WeixinExpired) { this.expire(c); return }
          }
        }
        await this.text(c, file.name + ' · 查看文件\n' + file.url)
      }
    } finally {
      this.typing(c, 2)
    }
  }

  resolveCode(ticketId: string) {
    if (!this.closed) this.store.resolved(ticketId, this.now())
  }
  async deliver(event: ChannelNotification, context: { url: string }): Promise<ChannelDelivery> {
    if (this.closed || event.kind === 'channel_expired') return { delivered: false }
    const row = this.store.account()
    if (!row) return { delivered: false }
    const finish = (reason?: string) => {
      if (!this.closed) this.store.delivery(event.eventKey, row.account_id, reason, this.now())
      return reason ? { delivered: false, fallbackNote: reason } : { delivered: true }
    }
    const c = this.#connection
    const expired = '微信登录已过期，请重新扫码连接。'
    if (row.status === 'expired') return finish(expired)
    if (!row.push_enabled) return finish('微信主动推送已关闭。')
    if (!c || row.status !== 'connected') return finish('微信暂时无法连接。')
    if (!computeActiveWindowRemainingMs(row.last_inbound_at, this.now())) return finish('微信直推已暂停，给晓灵发句微信即可恢复。')
    try {
      const title = event.kind === 'schedule_ai' ? `【${event.title}】` : event.title
      const chars = Array.from(event.body)
      const report = chars.length > 6_000
        ? chars.slice(0, 6_000).join('') + '\n（内容较长，完整版请点下方链接查看）'
        : event.body
      let body = stripMarkdownForWeixin(`${title}\n${report}`)
      if (event.kind === 'approval') {
        const expires = this.options.approvalExpiresAt?.(event.sourceId)
        if (!expires || !this.options.resolveApproval) return finish('请在网页查看审批状态。')
        const code = this.store.code(c.id, event.sourceId, this.now(), expires)
        body += `\n回复「批准 ${code}」执行，回复「取消 ${code}」放弃\n${this.publicBaseUrl}/?approvalId=${encodeURIComponent(event.sourceId)}`
      } else if (chars.length > 6_000) body += '\n' + this.publicBaseUrl + context.url
      await this.text(c, body)
      return finish()
    } catch (error) {
      return finish(error instanceof WeixinExpired ? expired : '微信消息发送失败，已改用网页推送。')
    }
  }
  async dispose() {
    if (this.closed) return
    this.closed = true
    this.cancelScan()
    this.stop()
    await Promise.allSettled(this.jobs)
    this.store.close()
  }
}
