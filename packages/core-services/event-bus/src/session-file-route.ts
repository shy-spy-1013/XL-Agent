import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { sanitizeDownloadFilename } from './task-files.ts'

export interface SessionFileRoutePort {
  resolveDownload(fileId: string): { absolutePath: string; name: string } | undefined
}

function plainText(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers },
  })
}

export function createSessionFileHandler(getPort: () => SessionFileRoutePort | undefined): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plainText('method not allowed', 405, { allow: 'GET, HEAD' })
    }
    const id = new URL(request.url).searchParams.get('id')
    if (id === null || !/^sf_[A-Za-z0-9]{1,64}$/u.test(id)) return plainText('id is required', 400)
    const port = getPort()
    if (port === undefined) return plainText('session files unavailable', 404)
    let resolved
    try {
      resolved = port.resolveDownload(id)
    } catch {
      resolved = undefined
    }
    if (resolved === undefined) return plainText('file not found', 404)
    let size: number
    try {
      const stat = statSync(resolved.absolutePath)
      if (!stat.isFile()) return plainText('file not found', 404)
      size = stat.size
    } catch {
      return plainText('file not found', 404)
    }
    const filename = sanitizeDownloadFilename(resolved.name)
    const headers: Record<string, string> = {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'content-disposition': `attachment; filename="${filename.ascii}"; filename*=UTF-8''${filename.encoded}`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    }
    if (request.method === 'HEAD' || size === 0) return new Response(null, { status: 200, headers })
    const stream = createReadStream(resolved.absolutePath)
    stream.on('error', () => stream.destroy())
    const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>
    return new Response(body as unknown as BodyInit, { status: 200, headers })
  }
}
