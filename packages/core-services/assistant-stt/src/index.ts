import { lstatSync } from 'node:fs'
import { request } from 'node:https'
import { isIP } from 'node:net'
import { decode, getDuration, isSilk } from 'silk-wasm'
import { ConnectorSecretVault } from '../../assistant-connectors/src/secret-vault.ts'
import { assertSafeExternalHost, validateExternalHost } from '../../assistant-connectors/src/ssrf.ts'

export const STT_PRESETS = {
  siliconflow: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini-transcribe' },
  custom: { baseUrl: '', model: '' },
}
export const AUDIO_LIMIT = 10 * 1024 * 1024
export const AUDIO_TYPES = new Map(Object.entries({
  'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/wav': 'wav',
  'audio/mpeg': 'mp3', 'audio/x-m4a': 'm4a',
}))
export interface SttInput { provider?: keyof typeof STT_PRESETS; baseUrl?: string; model?: string; apiKey?: string; enabled?: boolean }
export type SharedSttFallback = {
  provider: keyof typeof STT_PRESETS
  baseUrl: string
  model: string
  apiKey: string
}

const validKey = /^[!-~]{1,4096}$/

function normalizeBaseUrl(value: string) {
  try {
    const url = new URL(value)
    validateExternalHost(url.hostname)
    if (url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(url.href)) throw new Error()
    return url.origin + (url.pathname.replace(/\/+$/, '') || '/v1')
  } catch { throw new Error('请填写有效的 HTTPS 服务地址') }
}

export function resolveSharedSttFallback(env: NodeJS.ProcessEnv = process.env): SharedSttFallback | undefined {
  const apiKey = env.XIAOLING_STT_API_KEY?.trim()
  if (!apiKey || !validKey.test(apiKey)) return undefined
  const name = env.XIAOLING_STT_PROVIDER?.trim() || 'siliconflow'
  if (!Object.hasOwn(STT_PRESETS, name)) return undefined
  const provider = name as keyof typeof STT_PRESETS
  const preset = STT_PRESETS[provider]
  const model = env.XIAOLING_STT_MODEL?.trim() || preset.model
  if (!model || model.length > 256) return undefined
  try {
    const baseUrl = preset.baseUrl || normalizeBaseUrl(env.XIAOLING_STT_BASE_URL?.trim() || '')
    return { provider, baseUrl, model, apiKey }
  } catch { return undefined }
}

export function encryptedVault(path: string, masterKey: string | Buffer) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!masterKey || (file && (!file.isFile() || file.nlink !== 1 || (file.mode & 0o077)))) throw new Error('凭证文件或权限异常')
  const vault = new ConnectorSecretVault(path, { masterKey })
  if (vault.mode !== 'encrypted') throw new Error('凭证需要加密')
  return vault
}

export function pcmToWav(pcm: Uint8Array) {
  const wav = Buffer.alloc(44 + pcm.length)
  wav.write('RIFF')
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(24000, 24)
  wav.writeUInt32LE(48000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(pcm.length, 40)
  wav.set(pcm, 44)
  return wav
}

export async function silkToWav(bytes: Uint8Array) {
  if (!bytes.length || bytes.length > AUDIO_LIMIT || !isSilk(bytes) || getDuration(bytes) > 120000) throw new Error('语音格式不支持')
  const { data } = await decode(bytes, 24000)
  if (!data.length || data.length > 120 * 48000) throw new Error('无效或过长的语音')
  return pcmToWav(data)
}

// 只访问校验过的公网 IP，保留 TLS 主机校验，不跟随重定向。
async function postAudio(url: URL, key: string, form: FormData, signal: AbortSignal) {
  const { resolvedIp } = await assertSafeExternalHost(url.hostname)
  const body = new Response(form)
  const bytes = Buffer.from(await body.arrayBuffer())
  return new Promise<string>((resolve, reject) => {
    const req = request(url, {
      method: 'POST', agent: false, signal, family: isIP(resolvedIp),
      lookup: (_, __, done) => done(null, resolvedIp, isIP(resolvedIp)),
      headers: { authorization: 'Bearer ' + key, 'content-type': body.headers.get('content-type')!, 'content-length': bytes.length },
    }, res => {
      const chunks: Buffer[] = []
      let size = 0
      res.on('error', reject)
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 512 * 1024) res.destroy(new Error('响应过大'))
        else chunks.push(chunk)
      })
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error())
        resolve(Buffer.concat(chunks).toString())
      })
    })
    req.on('error', reject)
    req.end(bytes)
  })
}

export class AssistantSttService {
  readonly #vault: ConnectorSecretVault
  readonly #post: typeof postAudio
  readonly #fallback?: SharedSttFallback
  constructor(options: { path: string; masterKey: string | Buffer; post?: typeof postAudio; fallback?: SharedSttFallback }) {
    this.#vault = encryptedVault(options.path, options.masterKey)
    this.#post = options.post ?? postAudio
    this.#fallback = options.fallback
  }
  private config() {
    const raw = this.#vault.get('stt')
    return raw ? JSON.parse(raw) as Required<SttInput> : null
  }
  private effectiveConfig(c = this.config()) {
    const fallback = this.#fallback
    if (!c) return fallback && { ...fallback, enabled: true, shared: true }
    if (c.apiKey) return { ...c, shared: false }
    if (c.apiKey === '' && fallback && c.provider === fallback.provider && c.baseUrl === fallback.baseUrl) {
      return { ...c, apiKey: fallback.apiKey, shared: true }
    }
    return undefined
  }
  getConfig() {
    const c = this.config()
    const effective = this.effectiveConfig(c)
    if (!effective) return { provider: c?.provider ?? 'siliconflow', enabled: false, configured: false }
    return { provider: effective.provider, enabled: effective.enabled, configured: Boolean(effective.apiKey),
      ...(effective.shared ? { shared: true } : {}) }
  }
  saveConfig(input: SttInput) {
    const old = this.config()
    const provider = input.provider ?? old?.provider ?? this.#fallback?.provider ?? 'siliconflow'
    if (!Object.hasOwn(STT_PRESETS, provider) || typeof provider !== 'string') throw new Error('识别服务无效')
    const preset = STT_PRESETS[provider]
    const same = provider === old?.provider
    const fallback = provider === this.#fallback?.provider ? this.#fallback : undefined
    const baseUrl = normalizeBaseUrl(preset.baseUrl || input.baseUrl?.trim() || (same && old.baseUrl) || fallback?.baseUrl || '')
    const usesFallback = Boolean(fallback && baseUrl === fallback.baseUrl)
    const model = input.model?.trim() || (same && old.model) || (usesFallback && fallback?.model) || preset.model
    // 空串只标识沿用共享服务。持久化时只从用户输入或旧的个人记录取密钥。
    const apiKey = input.apiKey?.trim() || (same && baseUrl === old.baseUrl && old.apiKey) || ''
    if (!model || model.length > 256 || (apiKey ? !validKey.test(apiKey) : !usesFallback)) throw new Error('请填写模型和密钥')
    this.#vault.set('stt', JSON.stringify({ provider, baseUrl, model, apiKey, enabled: input.enabled !== false }))
    return this.getConfig()
  }
  async transcribe(bytes: Uint8Array, type: string, signal?: AbortSignal, test = false) {
    const c = this.effectiveConfig()
    const ext = AUDIO_TYPES.get(type)
    if (!c || (!test && !c.enabled) || !ext || !bytes.length || bytes.length > AUDIO_LIMIT) throw new Error('请检查语音设置及录音')
    const form = new FormData()
    form.append('model', c.model)
    form.append('file', new Blob([new Uint8Array(bytes)], { type }), 'voice.' + ext)
    try {
      const timeout = AbortSignal.timeout(60000)
      const result = JSON.parse(await this.#post(new URL(c.baseUrl + '/audio/transcriptions'), c.apiKey, form,
        signal ? AbortSignal.any([timeout, signal]) : timeout))
      if (typeof result.text !== 'string' || (!test && !result.text.trim()) || result.text.includes(c.apiKey)) throw new Error()
      return result.text.trim() as string
    } catch { throw new Error('语音识别失败，请检查服务设置或重试') }
  }
  async testConnection() {
    try {
      await this.transcribe(pcmToWav(new Uint8Array(48000)), 'audio/wav', undefined, true)
      return { ok: true }
    } catch { return { ok: false, message: '连接失败，请核对密钥、模型和服务地址' } }
  }
  async transcribeVoice(bytes: Uint8Array, signal?: AbortSignal) {
    return this.transcribe(await silkToWav(bytes), 'audio/wav', signal)
  }
}
