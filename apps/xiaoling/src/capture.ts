import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { AUDIO_LIMIT, AUDIO_TYPES, encryptedVault, type AssistantSttService } from '../../../packages/core-services/assistant-stt/src/index.ts'
import { probeRasterImageHeader } from '../../../packages/core-services/document-reader/src/index.ts'
import { beijingTodayYmd } from '../../../packages/core-services/assistant-daily/src/contract.ts'
import type { AssistantClippingsService } from '../../../packages/core-services/assistant-clippings/src/index.ts'
import { audioDuration } from '../../../packages/core-services/assistant-stt/src/duration.ts'

const textLimit = 32768
const multipartOverhead = 65536
const endpoint = '/api/assistant/share-intake'
const mime = (type: string) => type.split(';')[0]!.trim().toLowerCase()

async function bounded(stream: AsyncIterable<Uint8Array>, limit: number, declared: number) {
  // 小幅超限仍排空当次请求，避免客户端正上传时被提前断开而收不到 413。
  if (declared > limit + multipartOverhead) throw 413
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const bytes of stream) {
    size += bytes.length
    if (size > limit + multipartOverhead) throw 413
    if (size <= limit && declared <= limit) chunks.push(bytes)
  }
  if (size > limit || declared > limit) throw 413
  if (!size) throw 400
  return Buffer.concat(chunks, size)
}

function formData(bytes: Buffer, type: string) {
  return new Response(new Uint8Array(bytes), { headers: { 'content-type': type } }).formData()
}

export function transcribeHandler(service: Pick<AssistantSttService,'transcribe'>) {
  return async (req: Request) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 })
    const contentType = req.headers.get('content-type') ?? ''
    let type = mime(contentType)
    const multipart = type === 'multipart/form-data'
    if (!multipart && !AUDIO_TYPES.has(type)) return new Response(null, { status: 415 })
    try {
      if (!req.body) throw 400
      let bytes = await bounded(req.body as unknown as AsyncIterable<Uint8Array>, AUDIO_LIMIT + (multipart ? multipartOverhead : 0),
        Number(req.headers.get('content-length')))
      if (multipart) {
        const form = await formData(bytes, contentType)
        const files = [...form.values()].filter(f => typeof f !== 'string')
        if (files.length !== 1 || !files[0]!.size) throw 400
        if (files[0]!.size > AUDIO_LIMIT) throw 413
        type = mime(files[0]!.type)
        if (!AUDIO_TYPES.has(type)) throw 415
        bytes = Buffer.from(await files[0]!.arrayBuffer())
      }
      const duration = audioDuration(bytes, type)
      if (duration > 120) throw 413
      if (!(duration > 0)) throw 400
      try {
        const text = await service.transcribe(bytes, type, req.signal)
        return Response.json({ text }, { headers: { 'cache-control': 'no-store' } })
      } catch { throw 502 }
    } catch (error) {
      return new Response(null, { status: typeof error === 'number' ? error : 400 })
    }
  }
}

export class ShareCapture {
  readonly #vault: ReturnType<typeof encryptedVault>
  readonly #clips: AssistantClippingsService
  readonly #prefix: string
  readonly #now: () => number
  #requests: number[] = []
  constructor(home: string, masterKey: string, clips: AssistantClippingsService, now = Date.now, account?: string) {
    this.#vault = encryptedVault(join(home, 'share-token.key'), masterKey)
    this.#clips = clips
    this.#prefix = account ? account + '.' : ''
    this.#now = now
  }
  get() { return { endpoint, configured: this.#vault.has('capture') } }
  rotate() {
    const token = this.#prefix + randomBytes(32).toString('base64url')
    this.#vault.set('capture', token)
    return { endpoint, token }
  }
  revoke() { this.#vault.delete('capture'); return this.get() }
  private authorized(header?: string) {
    const supplied = /^Bearer ((?:[a-f0-9-]{36}\.)?[\w-]{43})$/i.exec(header ?? '')?.[1]
    const secret = supplied && this.#vault.get('capture')
    return !!secret && supplied!.length === secret.length && timingSafeEqual(Buffer.from(supplied!), Buffer.from(secret))
  }
  private async accept(req: IncomingMessage) {
    if (req.method !== 'POST') return 405
    if (!this.authorized(req.headers.authorization)) return 401
    const now = this.#now()
    this.#requests = this.#requests.filter(t => t > now - 600000)
    if (this.#requests.length >= 20) return 429
    this.#requests.push(now)
    const header = req.headers['content-type'] ?? ''
    const type = mime(header)
    const multipart = type === 'multipart/form-data'
    const rawImage = type.startsWith('image/')
    if (!multipart && !rawImage && !['application/json','text/plain','text/uri-list'].includes(type)) return 415
    const limit = multipart ? AUDIO_LIMIT + textLimit + multipartOverhead : rawImage ? AUDIO_LIMIT : textLimit
    const data = await bounded(req.iterator({ destroyOnReturn: false }), limit, Number(req.headers['content-length']))
    let fields: Record<string, unknown> = {}
    let image: Uint8Array | undefined
    let imageType = type
    if (multipart) {
      const form = await formData(data, header)
      for (const [key, value] of form) {
        if (typeof value === 'string') {
          if (!['title','text','url'].includes(key) || key in fields) return 400
          fields[key] = value
        } else {
          if (image || !['image','file','files'].includes(key)) return 400
          if (value.size > AUDIO_LIMIT) return 413
          image = new Uint8Array(await value.arrayBuffer())
          imageType = mime(value.type)
        }
      }
    } else if (rawImage) image = data
    else if (type === 'application/json') fields = JSON.parse(data.toString())
    else fields[type === 'text/plain' ? 'text' : 'url'] = data.toString()
    if (Object.entries(fields).some(([k,v]) => !['title','text','url'].includes(k) || typeof v !== 'string')) return 400
    if (Buffer.byteLength(Object.values(fields).join('')) > textLimit) return 413
    const title = String(fields.title ?? '').trim()
    const text = String(fields.text ?? '').trim()
    const url = String(fields.url ?? '').trim()
    if (!title && !text && !url && !image) return 400
    if (url) {
      const parsed = new URL(url)
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return 400
    }
    if (image && probeRasterImageHeader(image)?.mediaType !== imageType) return 415
    // 慢上传期间也能吊销。只走本地剪藏，不启动模型轮、不抓链接、不派发工具。
    if (!this.authorized(req.headers.authorization)) return 401
    const label = title || text.slice(0, 80) || url.slice(0, 80) || '手机图片'
    this.#clips.saveRecord({ kind: image ? 'photo_archive' : 'web_clip', title: label, topicSummary: label.slice(0,80),
      summary: text || label, sourceUrl: url || undefined, sourceLabel: '手机分享', tags: ['手机分享'],
      category: '其他', beijingDate: beijingTodayYmd(now), keyPoints: [] }, image)
    return 204
  }
  readonly route = {
    kind: 'exact' as const, path: endpoint,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      let status: number
      try { status = await this.accept(req) } catch (error) { status = error === 413 ? 413 : 400 }
      req.resume()
      res.writeHead(status, { 'cache-control': 'no-store' })
      res.end()
    },
  }
}
