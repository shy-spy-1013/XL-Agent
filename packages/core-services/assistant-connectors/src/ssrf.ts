import { Agent } from 'undici'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * 防 SSRF 校验：拦截本机环回、私网 RFC1918、链路本地、腾讯云元数据（169.254.169.254）
 * 以及 IPv6 环回 / ULA / 链路本地地址。
 */
export class ConnectorSsrfError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConnectorSsrfError'
  }
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number.parseInt(part, 10))
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return true
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64/10
  if (a === 169 && b === 254) return true // 云厂商元数据 169.254/16
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 198 && (b === 18 || b === 19)) return true // benchmarking 198.18/15
  if (a >= 224) return true // 多播 / 保留段
  return false
}

function parseIpv6Groups(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase().split('%')[0] ?? ''
  if (ip.length === 0) return null
  // 把末尾点分 IPv4（如 ::ffff:127.0.0.1）转成两组 16-bit 十六进制
  const lastColon = ip.lastIndexOf(':')
  if (lastColon !== -1 && ip.includes('.')) {
    const tail = ip.slice(lastColon + 1)
    if (isIP(tail) !== 4) return null
    const octets = tail.split('.').map((o) => Number.parseInt(o, 10))
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16)
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16)
    ip = `${ip.slice(0, lastColon)}:${hi}:${lo}`
  }
  const halves = ip.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':').filter((p) => p.length > 0) : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter((p) => p.length > 0) : []
  const missing = 8 - (left.length + right.length)
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null
  const all = [...left, ...Array.from({ length: Math.max(0, missing) }, () => '0'), ...right]
  if (all.length !== 8) return null
  const groups: number[] = []
  for (const part of all) {
    if (!/^[0-9a-f]{1,4}$/u.test(part)) return null
    groups.push(Number.parseInt(part, 16))
  }
  return groups
}

function ipv4FromHighLow(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
}

function isBlockedIpv6(rawIp: string): boolean {
  const groups = parseIpv6Groups(rawIp)
  if (groups === null) return true
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [number, number, number, number, number, number, number, number]
  // :: or ::1
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) {
    return true
  }
  // ::/96 (IPv4-compatible, e.g. ::127.0.0.1) & ::ffff:0:0/96 (IPv4-mapped, e.g. ::ffff:7f00:1)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0 || g5 === 0xffff)) {
    return isBlockedIpv4(ipv4FromHighLow(g6, g7))
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isBlockedIpv4(ipv4FromHighLow(g6, g7))
  }
  if ((g0 & 0xfe00) === 0xfc00) return true // ULA fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true // link-local fe80::/10
  if ((g0 & 0xff00) === 0xff00) return true // multicast ff00::/8
  return false
}

export function isBlockedIpAddress(ip: string): boolean {
  const family = isIP(ip)
  if (family === 4) return isBlockedIpv4(ip)
  if (family === 6) return isBlockedIpv6(ip)
  return true
}

export function validateExternalHost(
  rawHost: string,
  options?: { allowTestHosts?: boolean },
): string {
  const host = rawHost.trim().replace(/^\[|\]$/gu, '')
  if (host.length === 0 || /[\s/\\@]/u.test(host)) {
    throw new ConnectorSsrfError('服务器地址格式不正确')
  }
  const lower = host.toLowerCase()
  if (
    !options?.allowTestHosts
    && (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local') || lower.endsWith('.internal'))
  ) {
    throw new ConnectorSsrfError('不允许连接到本机或内网地址')
  }
  if (isIP(host) !== 0) {
    if (!options?.allowTestHosts && isBlockedIpAddress(host)) {
      throw new ConnectorSsrfError('不允许连接到本机、内网或云元数据地址')
    }
  } else if (host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(label))) {
    throw new ConnectorSsrfError('服务器地址格式不正确')
  }
  return lower
}

export async function assertSafeExternalHost(
  rawHost: string,
  options?: { allowTestHosts?: boolean },
): Promise<{ host: string; resolvedIp: string }> {
  const host = validateExternalHost(rawHost, options)
  if (isIP(host) !== 0 || options?.allowTestHosts) {
    return { host, resolvedIp: host }
  }
  let records: Array<{ address: string; family: number }>
  try {
    records = await lookup(host, { all: true, verbatim: true })
  } catch {
    throw new ConnectorSsrfError('无法解析该服务器域名，请核对地址是否正确')
  }
  if (records.length === 0) {
    throw new ConnectorSsrfError('服务器域名没有可用的解析地址')
  }
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new ConnectorSsrfError('该地址解析到了内网或受保护网段，已被安全策略拦截')
    }
  }
  return { host, resolvedIp: records[0]!.address }
}

export async function assertSafeExternalUrl(
  rawUrl: string,
  options?: { allowTestHosts?: boolean },
): Promise<URL> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new ConnectorSsrfError('网址格式不正确，请填写完整 https:// 地址')
  }
  if (parsed.username || parsed.password) {
    throw new ConnectorSsrfError('网址里不要直接携带账号密码')
  }
  if (parsed.protocol !== 'https:' && !(options?.allowTestHosts && parsed.protocol === 'http:')) {
    throw new ConnectorSsrfError('外部扩展地址必须使用 https:// 加密连接')
  }
  await assertSafeExternalHost(parsed.hostname, options)
  return parsed
}

export function externalUrl(raw: string, allowPrivateBaseUrl = false): URL {
  let url: URL
  try { url = new URL(raw) } catch { throw new ConnectorSsrfError('请填写完整的 HTTPS 地址。') }
  if (url.username || url.password || url.hash ||
    (url.protocol !== 'https:' && !(allowPrivateBaseUrl && url.protocol === 'http:'))) {
    throw new ConnectorSsrfError('请使用不含账号密码的 HTTPS 地址。')
  }
  validateExternalHost(url.hostname, { allowTestHosts: allowPrivateBaseUrl })
  return url
}

// 让真正建立连接的 socket 只使用本次校验过的 IP，防止校验后再次 DNS 解析。
export function guardedFetch(base: URL, allowPrivateBaseUrl = false, signal?: AbortSignal): typeof fetch {
  return async (input, init) => {
    const url = externalUrl(input instanceof Request ? input.url : String(input), allowPrivateBaseUrl)
    if (url.origin !== base.origin) throw new ConnectorSsrfError('禁止向其他站点发送凭证。')
    const { resolvedIp } = await assertSafeExternalHost(url.hostname, { allowTestHosts: allowPrivateBaseUrl })
    const options: RequestInit & { dispatcher?: Agent } = { ...init, redirect: 'error' }
    if (signal) options.signal = init?.signal ? AbortSignal.any([signal, init.signal]) : signal
    if (!allowPrivateBaseUrl && !isIP(url.hostname)) {
      options.dispatcher = new Agent({ connect: {
        lookup: (_host, opts, cb) => {
          const family = isIP(resolvedIp)
          if (opts.all) cb(null, [{ address: resolvedIp, family }])
          else cb(null, resolvedIp, family)
        },
      } })
    }
    try { return await fetch(input, options) }
    finally { void options.dispatcher?.close().catch(() => {}) }
  }
}
