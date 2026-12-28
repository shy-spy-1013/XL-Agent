import { Agent as HttpAgent } from 'node:http'
import { Agent } from 'node:https'
import { isIP } from 'node:net'
import type { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { createClient, type FileStat, type WebDAVClient } from 'webdav'
import { JIANGUOYUN_WEBDAV_PRESET, MAX_DRIVE_BYTES, normalizeDrivePath, type CloudDriveEntry } from './contract.ts'
import { assertSafeExternalHost } from './ssrf.ts'

export interface DriveCredentials { email: string; appPassword: string }
export type MovePrecondition = { expectedEtag?: string; expectedModified?: string; expectedSize?: number }

export function moveHeaders(precondition?: MovePrecondition): Record<string, string> {
  const tag = precondition?.expectedEtag
  // webdav 读取属性时会去掉 ETag 双引号。HTTP 条件头需要还原。
  if (tag && !tag.startsWith('W/')) return { 'If-Match': tag.startsWith('"') ? tag : '"' + tag + '"' }
  return precondition?.expectedModified ? { 'If-Unmodified-Since': precondition.expectedModified } : {}
}

export interface CloudDriveTransport {
  listDirectory(c: DriveCredentials, path: string): Promise<CloudDriveEntry[]>
  statFile(c: DriveCredentials, path: string): Promise<CloudDriveEntry | null>
  downloadFile(c: DriveCredentials, path: string): Promise<Uint8Array>
  ensureDirectory(c: DriveCredentials, path: string): Promise<void>
  putFile(c: DriveCredentials, path: string, content: string | Uint8Array): Promise<void>
  moveFile(c: DriveCredentials, source: string, target: string, precondition?: MovePrecondition): Promise<void>
}

export function checkDriveFile(path: string, entry: CloudDriveEntry | null) {
  if (entry?.type !== 'file') throw new Error('找不到这个文件。')
  if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_DRIVE_BYTES) throw new Error('无法确认文件大小或已超过 20MB。')
  if (!/\.(pdf|docx|xlsx|pptx|md|txt|csv|json)$/iu.test(path)) throw new Error('暂不支持读取这种格式，请选择文档或文本文件。')
}

export function driveStatus(error: unknown) {
  const status = (error as { status?: number } | null)?.status
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status < 600 ? status : undefined
}

export function isDriveAuthFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  const status = driveStatus(error)
  return status === 401 || (status === undefined && (code === 'EAUTH' || code === 'auth_expired'))
}

export async function ensureDriveDirectories(client: Pick<WebDAVClient, 'stat' | 'createDirectory'>, path: string, signal: AbortSignal) {
  let segment = ''
  for (const part of normalizeDrivePath(path).split('/').filter(Boolean)) {
    segment += '/' + part
    let stage = 'stat'
    try {
      const found = await client.stat(segment, { signal }).catch(error => {
        if (driveStatus(error) === 404 || driveStatus(error) === 409) return null
        throw error
      }) as FileStat | null
      if (found?.type === 'directory') continue
      if (found) throw Object.assign(new Error('同名文件占用了目录。'), { status: 409 })
      stage = 'createDirectory'
      try {
        await client.createDirectory(segment, { recursive: false, signal })
      } catch (error) {
        if (driveStatus(error) !== 405) throw error
        stage = 'verify'
        const current = await client.stat(segment, { signal }) as FileStat
        if (current.type !== 'directory') throw error
      }
    } catch (error) {
      // 只转交白名单字段，不携带响应体、请求头或原始错误消息。
      throw Object.assign(new Error('网盘目录不可用。'), {
        stage, path: segment, status: driveStatus(error), code: isDriveAuthFailure(error) ? 'EAUTH' : undefined,
      })
    }
  }
}

export async function withDriveRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await run() } catch (error) {
      if (driveStatus(error) !== 429 || i >= 2) throw error
      await delay(1000 * 2 ** i)
    }
  }
}

function entry(stat: FileStat): CloudDriveEntry {
  return {
    path: normalizeDrivePath(stat.filename), name: stat.basename, type: stat.type, size: stat.size,
    modified: stat.lastmod, ...(stat.etag ? { etag: stat.etag } : {}),
  }
}

export class WebDavCloudDriveTransport implements CloudDriveTransport {
  private async request<T>(c: DriveCredentials, run: (client: WebDAVClient, signal: AbortSignal) => Promise<T>) {
    const url = JIANGUOYUN_WEBDAV_PRESET.url
    const { host, resolvedIp } = await assertSafeExternalHost(new URL(url).hostname)
    const family = isIP(resolvedIp)
    const agent = new Agent({
      keepAlive: false,
      lookup(name, options, cb) {
        if (name !== host) return cb(new Error('网盘地址异常'), '', 0)
        if (options.all) cb(null, [{ address: resolvedIp, family }])
        else cb(null, resolvedIp, family)
      },
    })
    // 字面 IP 不经过 lookup，重定向时仍只允许预设的 HTTPS 源。
    const connect = agent.createConnection.bind(agent)
    agent.createConnection = (options, cb) => {
      if (options.host !== host || Number(options.port ?? 443) !== 443) throw new Error('网盘地址异常')
      return connect(options, cb)
    }
    const httpAgent = new HttpAgent()
    httpAgent.createConnection = () => { throw new Error('网盘仅允许加密连接') }
    try {
      const client = createClient(url, { username: c.email, password: c.appPassword, httpsAgent: agent, httpAgent })
      return await withDriveRetry(() => run(client, AbortSignal.timeout(30000)))
    } finally { agent.destroy(); httpAgent.destroy() }
  }

  async listDirectory(c: DriveCredentials, path: string) {
    return this.request(c, async (client, signal) => {
      const items = await client.getDirectoryContents(normalizeDrivePath(path), { deep: false, signal }) as FileStat[]
      return items.slice(0, 100).map(entry)
    })
  }

  async statFile(c: DriveCredentials, path: string) {
    try {
      return await this.request(c, async (client, signal) => entry(await client.stat(normalizeDrivePath(path), { signal }) as FileStat))
    } catch (error) {
      if (driveStatus(error) === 404) return null
      throw error
    }
  }

  async downloadFile(c: DriveCredentials, path: string) {
    const file = normalizeDrivePath(path)
    checkDriveFile(file, await this.statFile(c, file))
    return this.request(c, async (client, signal) => {
      const stream = client.createReadStream(file, { signal }) as Readable
      const chunks: Buffer[] = []
      let size = 0
      const stop = () => stream.destroy(new Error('网盘读取超时'))
      signal.addEventListener('abort', stop)
      try {
        for await (const chunk of stream) {
          size += chunk.length
          if (size > MAX_DRIVE_BYTES) throw new Error('文件超过 20MB。')
          chunks.push(chunk)
        }
        return Buffer.concat(chunks)
      } finally { signal.removeEventListener('abort', stop) }
    })
  }

  async ensureDirectory(c: DriveCredentials, path: string) {
    if (normalizeDrivePath(path) !== '/') await this.request(c, (client, signal) =>
      ensureDriveDirectories(client, path, signal))
  }

  async putFile(c: DriveCredentials, path: string, content: string | Uint8Array) {
    const ok = await this.request(c, (client, signal) => client.putFileContents(
      normalizeDrivePath(path), typeof content === 'string' ? content : Buffer.from(content), { overwrite: false, signal },
    ))
    if (!ok) throw Object.assign(new Error('目标文件已存在。'), { status: 412 })
  }

  async moveFile(c: DriveCredentials, source: string, target: string, precondition?: MovePrecondition) {
    await this.request(c, (client, signal) => client.moveFile(
      normalizeDrivePath(source), normalizeDrivePath(target), { overwrite: false, signal, headers: moveHeaders(precondition) },
    ))
  }
}
