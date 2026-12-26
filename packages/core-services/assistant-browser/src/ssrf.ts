import { connect, createServer, isIP, type Socket } from 'node:net'
import { assertSafeExternalHost, isBlockedIpAddress } from '@personal/assistant-connectors'
import { AssistantBrowserError } from './contract.ts'

const denied = () => new AssistantBrowserError('仅能浏览公开网页，已拦截不安全的地址。', 'blocked_url')
type Policy = { allowTestHosts?: boolean }

async function resolvePublic(host: string, port: number, options: Policy) {
  host = host.toLowerCase().replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (options.allowTestHosts === true && port > 0 && ['127.0.0.1', 'localhost', '::1'].includes(host)) {
    return host === 'localhost' ? '127.0.0.1' : host
  }
  const blocked = (ip: string) => isBlockedIpAddress(ip) ||
    (isIP(ip) === 6 && /^\[(?:::ffff:|64:ff9b:)/iu.test(new URL('http://[' + ip + ']').hostname))
  if (isIP(host) && blocked(host)) throw denied()
  const { resolvedIp } = await assertSafeExternalHost(host).catch(() => { throw denied() })
  if (blocked(resolvedIp)) throw denied()
  return resolvedIp
}

export async function assertSafeBrowserUrl(raw: string, options: Policy = {}): Promise<URL> {
  let url: URL
  try { url = new URL(raw) } catch { throw denied() }
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw denied()
  await resolvePublic(url.hostname, Number(url.port), options)
  return url
}

// Playwright 的 route 只接到重定向链首跳。每次实际建连再校验并直连核准的 IP，
// 包括 HTTPS 隧道，避免浏览器二次解析和跳转绕过。仅本次 Chromium 存活期间监听回环。
export async function startBrowserProxy(policy: Policy) {
  const sockets = new Set<Socket>()
  function track(socket: Socket) {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
  }
  const server = createServer(client => {
    track(client)
    client.setTimeout(30_000, () => client.destroy())
    let greeting = true
    let buffer = Buffer.alloc(0)
    // Chromium SOCKS5，无认证，限 CONNECT。分片到齐后才解析。
    function receive(chunk: Buffer) {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length < 2) return
      if (buffer[0] !== 5) return client.destroy()
      if (greeting) {
        const end = 2 + buffer[1]!
        if (buffer.length < end) return
        if (!buffer.subarray(2, end).includes(0)) return client.destroy()
        client.write(Buffer.from([5, 0]))
        buffer = buffer.subarray(end)
        greeting = false
      }
      if (buffer.length < 5) return
      const family = buffer[3]
      if (buffer[0] !== 5 || buffer[1] !== 1 || ![1, 3, 4].includes(family!)) return client.destroy()
      const start = family === 3 ? 5 : 4
      const end = start + (family === 3 ? buffer[4]! : family === 1 ? 4 : 16)
      if (buffer.length < end + 2) return
      client.pause()
      client.off('data', receive)
      const address = buffer.subarray(start, end)
      const host = family === 3 ? address.toString() : family === 1 ? [...address].join('.')
        : address.toString('hex').match(/.{4}/gu)!.join(':')
      const port = buffer.readUInt16BE(end)
      void resolvePublic(host, port, policy).then(ip => {
        if (client.destroyed) return
        const upstream = connect(port, ip)
        track(upstream)
        upstream.once('close', () => client.destroy())
        client.once('close', () => upstream.destroy())
        upstream.once('connect', () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
          upstream.write(buffer.subarray(end + 2))
          upstream.pipe(client).pipe(upstream)
        })
      }).catch(() => client.destroy())
    }
    client.on('data', receive)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address() as { port: number }
  return {
    server: 'socks5://127.0.0.1:' + address.port,
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    },
  }
}
