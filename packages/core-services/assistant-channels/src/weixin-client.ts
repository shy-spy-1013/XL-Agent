import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { request } from 'node:https'
import { Readable } from 'node:stream'
import { assertSafeExternalHost } from '../../assistant-connectors/src/ssrf.ts'
import { WEIXIN_MEDIA_MAX_BYTES } from './contract.ts'
import { aesEcbPaddedSize, decryptMedia, encryptMedia, parseMediaKey } from './weixin-crypto.ts'

export const API_BASE = 'https://ilinkai.weixin.qq.com'
export const CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c'
export interface WeixinClientOptions {
  fetch?: typeof fetch
  allowTestHosts?: boolean
  apiBaseUrl?: string
  cdnBaseUrl?: string
}
interface Media { full_url?: string; encrypt_query_param?: string; encrypted_query_param?: string; aes_key?: string }
export interface Item {
  type?: number
  text_item?: { text?: string }
  voice_item?: { text?: string; media?: Media }
  image_item?: { aeskey?: string; media?: Media }
  file_item?: { file_name?: string; len?: string; media?: Media }
  ref_msg?: { title?: string; message_item?: Item }
}
export interface WeixinMessage {
  message_id?: number | string
  seq?: number | string
  client_id?: string
  create_time_ms?: number
  from_user_id?: string
  group_id?: string
  message_type?: number
  context_token?: string
  item_list?: Item[]
}
interface ResponseData {
  ret?: number
  errcode?: number
  qrcode?: string
  qrcode_img_content?: string
  status?: string
  redirect_host?: string
  bot_token?: string
  ilink_bot_id?: string
  baseurl?: string
  ilink_user_id?: string
  msgs?: WeixinMessage[]
  get_updates_buf?: string
  longpolling_timeout_ms?: number
  typing_ticket?: string
  upload_full_url?: string
  upload_param?: string
}
export class WeixinExpired extends Error {}
export class UnsafeWeixinUrl extends Error {}
export class MediaTooLarge extends Error {}
export class WeixinApiError extends Error {}

async function boundedBytes(response: Response, limit: number) {
  const parts: Buffer[] = []
  let size = 0
  const reader = response.body?.getReader()
  if (!reader) throw new Error('响应为空')
  for (;;) {
    const part = await reader.read()
    if (part.done) break
    size += part.value.length
    if (size > limit) {
      await reader.cancel()
      throw new MediaTooLarge()
    }
    parts.push(Buffer.from(part.value))
  }
  return Buffer.concat(parts)
}

export class WeixinClient {
  readonly api: string
  readonly cdn: string
  private options: WeixinClientOptions
  #token?: string
  private signal: AbortSignal
  constructor(options: WeixinClientOptions, signal: AbortSignal, token?: string) {
    this.options = options
    this.signal = signal
    this.#token = token
    this.api = (options.apiBaseUrl ?? API_BASE).replace(/\/+$/, '')
    this.cdn = (options.cdnBaseUrl ?? CDN_BASE).replace(/\/+$/, '')
  }

  async check(raw: string, base = false) {
    try {
      const url = new URL(raw)
      if (url.protocol !== 'https:' || url.username || url.password || url.hash || (base && url.search)) throw new Error()
      const { resolvedIp } = await assertSafeExternalHost(url.hostname, this.options)
      return { url, resolvedIp }
    } catch {
      throw new UnsafeWeixinUrl('微信服务器地址未通过安全检查')
    }
  }

  private async http(raw: string, method: 'GET' | 'POST', headers: Record<string,string>, body?: Buffer, timeout = 35000) {
    const signal = AbortSignal.any([this.signal, AbortSignal.timeout(timeout)])
    const { url, resolvedIp } = await this.check(raw)
    signal.throwIfAborted()
    if (this.options.fetch) {
      return this.options.fetch(url.href, { method, headers, body: body as BodyInit | undefined, signal, redirect: 'error' })
    }
    // 连接到已校验地址，保留原始 Host 和 TLS 证书校验，禁止自动重定向及二次 DNS。
    return new Promise<Response>((resolve, reject) => {
      const req = request(url, {
        method, headers, signal, agent: false,
        ...(this.options.allowTestHosts ? {} : {
          autoSelectFamily: false,
          lookup: (_host, _options, done) => done(null, resolvedIp, resolvedIp.includes(':') ? 6 : 4),
        }),
      }, incoming => {
        const status = incoming.statusCode ?? 500
        const responseHeaders = new Headers()
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (value) responseHeaders.set(name, String(value))
        }
        if ([204,205,304].includes(status)) incoming.resume()
        resolve(new Response([204,205,304].includes(status) ? null : Readable.toWeb(incoming) as BodyInit, { status, headers: responseHeaders }))
      })
      req.on('error', () => reject(new Error('微信网络连接中断')))
      req.end(body)
    })
  }

  async call(endpoint: string, data: Record<string, unknown> | null, timeout = 35000, base = this.api) {
    const headers: Record<string,string> = { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': '132106' }
    let body: Buffer | undefined
    if (data) {
      headers['Content-Type'] = 'application/json'
      headers.AuthorizationType = 'ilink_bot_token'
      headers['X-WECHAT-UIN'] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64')
      if (this.#token) headers.Authorization = 'Bearer ' + this.#token
      body = Buffer.from(JSON.stringify({ ...data, base_info: { channel_version: '2.4.10', bot_agent: 'Xiaoling/1.0' } }))
      headers['Content-Length'] = String(body.length)
    }
    const res = await this.http(base + '/ilink/bot/' + endpoint, data ? 'POST' : 'GET', headers, body, timeout)
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error('微信暂时不可用')
    }
    const bytes = await boundedBytes(res, 8 * 1024 * 1024)
    // 微信长整型消息号必须保留原始十进制，避免相邻消息被合并去重。
    const result: ResponseData = JSON.parse(bytes.toString(), (key: string, value: unknown, context?: { source?: string }) =>
      (key === 'message_id' || key === 'seq') && typeof value === 'number' && !Number.isSafeInteger(value)
        ? context?.source ?? String(value) : value)
    if (result.errcode === -14 || result.ret === -14) throw new WeixinExpired()
    if (result.ret || result.errcode) {
      const codes = (['ret', 'errcode'] as const)
        .filter(key => Number.isSafeInteger(result[key]))
        .map(key => `${key}=${result[key]}`)
      throw new WeixinApiError(['微信请求失败', ...codes].join(' '))
    }
    return result
  }

  async qrStatus(base: string, qr: string, code?: string): Promise<ResponseData> {
    const query = new URLSearchParams({ qrcode: qr })
    if (code) query.set('verify_code', code)
    try {
      return await this.call('get_qrcode_status?' + query, null, 35000, base)
    } catch (error) {
      if (error instanceof UnsafeWeixinUrl || error instanceof WeixinApiError || error instanceof WeixinExpired) throw error
      return { status: 'wait' }
    }
  }

  async send(owner: string, context: string | undefined, item: object) {
    await this.call('sendmessage', { msg: {
      from_user_id: '', to_user_id: owner, client_id: randomUUID(), message_type: 2,
      message_state: 2, item_list: [item], ...(context ? { context_token: context } : {}),
    } })
  }

  async download(item: Item) {
    const media = item.image_item?.media ?? item.file_item?.media ?? item.voice_item?.media
    if (!media) throw new Error('缺少附件')
    if (Number(item.file_item?.len) > WEIXIN_MEDIA_MAX_BYTES) throw new MediaTooLarge()
    const param = media.encrypt_query_param ?? media.encrypted_query_param
    if (!media.full_url && !param) throw new Error('附件地址无效')
    const url = media.full_url || this.cdn + '/download?encrypted_query_param=' + encodeURIComponent(param!)
    const key = parseMediaKey(item.image_item?.aeskey, media.aes_key)
    const res = await this.http(url, 'GET', {})
    if (!res.ok) {
      await res.body?.cancel()
      throw new Error('微信附件下载失败')
    }
    const raw = decryptMedia(await boundedBytes(res, aesEcbPaddedSize(WEIXIN_MEDIA_MAX_BYTES)), key)
    if (raw.length > WEIXIN_MEDIA_MAX_BYTES) throw new MediaTooLarge()
    return raw
  }

  async upload(owner: string, name: string, data: Uint8Array, image: boolean) {
    if (data.length > WEIXIN_MEDIA_MAX_BYTES) throw new MediaTooLarge()
    const filekey = randomBytes(16).toString('hex')
    const key = randomBytes(16)
    const aeskey = key.toString('hex')
    const encrypted = encryptMedia(data, key)
    const params = await this.call('getuploadurl', {
      filekey, media_type: image ? 1 : 3, to_user_id: owner, rawsize: data.length,
      rawfilemd5: createHash('md5').update(data).digest('hex'), filesize: encrypted.length, aeskey, no_need_thumb: true,
    })
    if (!params.upload_full_url && !params.upload_param) throw new Error('上传地址不可用')
    const url = params.upload_full_url || this.cdn + '/upload?encrypted_query_param=' + encodeURIComponent(params.upload_param!) + '&filekey=' + filekey
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await this.http(url, 'POST', { 'Content-Type': 'application/octet-stream', 'Content-Length': String(encrypted.length) }, encrypted)
        await res.body?.cancel()
        if (res.status >= 400 && res.status < 500) break
        const param = res.headers.get('x-encrypted-param')
        if (!res.ok || !param) continue
        const media = { encrypt_query_param: param, aes_key: Buffer.from(aeskey).toString('base64'), encrypt_type: 1 }
        return image ? { type: 2, image_item: { media, mid_size: encrypted.length } }
          : { type: 4, file_item: { media, file_name: name, len: String(data.length) } }
      } catch (error) {
        if (this.signal.aborted || error instanceof UnsafeWeixinUrl) throw error
      }
    }
    throw new Error('微信附件上传失败')
  }
}
