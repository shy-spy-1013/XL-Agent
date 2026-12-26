import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { serveStatic } from '@deepseek-ai/dsh-host-frontend-static'
import { createPasscodeVerifier, resolvePasscodeConfig, type ResolvedPasscode } from './passcode.ts'
import {
  clientAddressOf,
  createConcurrencyGate,
  createFailureLimiter,
  isLoopbackAddress,
  type RateLimitOptions,
} from './rate-limit.ts'
import { LOGIN_PAGE_HEADERS, renderLoginPage } from './login-page.ts'


/** webserver 的结构面（只用到注册与 index 渲染）。 */
export interface WebAuthWebServerSeam {
  readonly protocol?: string
  /** 监听地址与端口：用于确认「请求 Host 属于本地监听权威」。 */
  readonly host?: string
  readonly port?: number
  register(route: {
    kind: 'exact'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): () => void
  registerFallback(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>): () => void
  renderIndex(html: string): string
}

/** connection 的结构面。 */
export interface WebAuthConnectionSeam {
  admit(request: { headers: IncomingHttpHeaders }): { peer: unknown } | { rejection: 401 | 403 }
  /**
   * 浏览器共享的 Peer。`admit` 同时认可 v1 浏览器 Cookie 与 v2 `/connect` operator
   * Cookie；本插件只把「与 browserPeer 相同」的准入视为浏览器已登录。
   */
  readonly browserPeer?: unknown
  authorizeIndex(req: IncomingMessage, res: ServerResponse): boolean
  authenticatedUrl(baseUrl: string): string
}

/** Cordis 上下文的结构面（不 import cordis：本包保持为纯库插件）。 */
export interface WebAuthContext {
  webServer: WebAuthWebServerSeam
  connection: WebAuthConnectionSeam
  effect(fn: () => (() => void) | void, label?: string): unknown
}

export interface WebAuthOptions {
  /** `index.html` 的绝对路径（与 frontend-static 同一入参）。 */
  distIndex: string
  /** 反代 / 公网 Host 白名单（Host 围栏与同源校验都按它判断）。 */
  trustedHosts?: readonly string[]
  /** 限频器参数（默认 5 分钟窗口 / 5 次失败 / 锁 5 分钟 / 10,000 容量）。 */
  rateLimit?: RateLimitOptions
  /** 同时进入口令校验的最大请求数（默认 4；超出快速 503，防多来源并发拖垮事件循环）。 */
  maxConcurrentVerifications?: number
  /** 口令来源（缺省读 `process.env`；测试可注入）。 */
  env?: NodeJS.ProcessEnv
}

const MAX_LOGIN_BODY_BYTES = 4 * 1024
const DEFAULT_MAX_CONCURRENT_VERIFICATIONS = 4

function headerOf(headers: IncomingHttpHeaders, name: string): string | undefined {
  const value = headers[name]
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.find((item) => typeof item === 'string' && item.trim().length > 0)
  return undefined
}

/** 逗号分隔代理头的第一个非空值（目前只用于 `X-Forwarded-Proto`）。 */
function firstHeaderOf(headers: IncomingHttpHeaders, name: string): string | undefined {
  const raw = headerOf(headers, name)
  if (raw === undefined) return undefined
  const first = raw.split(',')[0]?.trim()
  return first !== undefined && first.length > 0 ? first : undefined
}

function writeJson(
  res: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extra: Record<string, string | string[]> = {},
): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extra,
  })
  res.end(JSON.stringify(body))
}

function writeText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(text)
}

/**
 * 「可信反代」判定：只有**直连来源**是回环地址时才读取转发协议头。
 *
 * 公网客户端直连时即使伪造 `X-Forwarded-Proto` 也一律不采信；Host 本身更不读任何转发头。
 */
function isTrustedProxy(req: IncomingMessage): boolean {
  return isLoopbackAddress(req.socket?.remoteAddress)
}

/**
 * 请求实际使用的 Host 权威（浏览器地址栏的完整权威，含非默认端口 `:8443`）。
 *
 * **只认原始 `Host`**：`connection.admit` 的 Cookie 受众也按它计算，缺失即判非法。
 * 绝不回退 `X-Forwarded-Host`——否则任何人伪造一个头就能冒充另一个端口或别名站点
 * （包括「在开发端口退出登录把生产端口踢下线」这类跨端口串扰）。
 */
function effectiveHost(req: IncomingMessage): string | undefined {
  const host = headerOf(req.headers, 'host')?.trim()
  return host !== undefined && host.length > 0 ? host : undefined
}

/** 请求实际使用的协议：监听本身 TLS 优先；否则只有可信反代才能声明 https。 */
function requestScheme(req: IncomingMessage, webServer: WebAuthWebServerSeam): 'http:' | 'https:' {
  if (webServer.protocol === 'https:') return 'https:'
  if (isTrustedProxy(req)) {
    const forwarded = firstHeaderOf(req.headers, 'x-forwarded-proto')?.toLowerCase()
    if (forwarded === 'https') return 'https:'
  }
  return 'http:'
}

/** 解析裸 `host[:port]` 权威；带路径 / 用户信息 / 查询的一律拒绝。 */
function parseAuthority(value: string, scheme: 'http:' | 'https:'): URL | undefined {
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  let url: URL
  try {
    url = new URL(`${scheme}//${trimmed}`)
  } catch {
    return undefined
  }
  if (url.username !== '' || url.password !== '') return undefined
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') return undefined
  return url
}

/**
 * 条目是否显式写了端口：用两个特殊 scheme 交叉解析（默认端口不同），
 * 与 connection 的权威归一化口径一致，避免 `host:443` 被误当成「任意端口」。
 */
function explicitPortOf(entry: string, url: URL): string {
  if (url.port !== '') return url.port
  try {
    const cross = new URL(`${url.protocol === 'http:' ? 'https:' : 'http:'}//${entry}`)
    return cross.port
  } catch {
    return ''
  }
}

function isTrustedAuthority(hostUrl: URL, trustedHosts: readonly string[], scheme: 'http:' | 'https:'): boolean {
  return trustedHosts.some((entry) => {
    const entryUrl = parseAuthority(entry, scheme)
    if (entryUrl === undefined) return false
    return explicitPortOf(entry, entryUrl) === ''
      ? entryUrl.hostname === hostUrl.hostname
      : entryUrl.host === hostUrl.host
  })
}

/** 权威里的有效端口（缺省端口按 scheme 归一成 80 / 443）。 */
function authorityPort(url: URL, scheme: 'http:' | 'https:'): string {
  if (url.port !== '') return url.port
  return scheme === 'https:' ? '443' : '80'
}

/** 请求 Host 是否属于「本地监听权威」或显式 `trustedHosts`。 */
function isRecognizedAuthority(
  host: string,
  scheme: 'http:' | 'https:',
  webServer: WebAuthWebServerSeam,
  trustedHosts: readonly string[],
): boolean {
  const hostUrl = parseAuthority(host, scheme)
  if (hostUrl === undefined) return false
  /** 本服务真实监听端口；未绑定（或非数字）时无法确认，本地权威一律 fail-closed。 */
  const listenPort = typeof webServer.port === 'number' && Number.isInteger(webServer.port)
    ? String(webServer.port)
    : undefined
  const onListeningPort = listenPort !== undefined && authorityPort(hostUrl, scheme) === listenPort
  // 回环地址也必须是**当前真实监听端口**：同机另一个端口（开发 :8443 对生产 :443）
  // 不是本服务的权威，不能借「127.0.0.1 就是本机」蒙混过关。
  if (isLoopbackAddress(hostUrl.hostname)) return onListeningPort
  const bindHost = typeof webServer.host === 'string' ? webServer.host.trim() : ''
  if (bindHost.length > 0) {
    const zoneAt = bindHost.indexOf('%')
    const address = zoneAt === -1 ? bindHost : bindHost.slice(0, zoneAt)
    const bindUrl = parseAuthority(address.includes(':') ? `[${address}]` : address, scheme)
    if (bindUrl !== undefined && bindUrl.hostname === hostUrl.hostname) return onListeningPort
  }
  return isTrustedAuthority(hostUrl, trustedHosts, scheme)
}

/**
 * 严格同源 CSRF 校验：`Origin`（缺失则 `Referer`）的**完整源**必须等于
 * `<当前 scheme>://<当前 Host>`，且 Host 必须属于本地监听权威或 `trustedHosts`。
 *
 * 注意不能只比 hostname：同在白名单里的另一个别名站点也属于跨源，必须拒绝。
 */
function sameOrigin(
  req: IncomingMessage,
  webServer: WebAuthWebServerSeam,
  trustedHosts: readonly string[],
): boolean {
  const scheme = requestScheme(req, webServer)
  const host = effectiveHost(req)
  if (host === undefined || !isRecognizedAuthority(host, scheme, webServer, trustedHosts)) return false
  const source = headerOf(req.headers, 'origin') ?? headerOf(req.headers, 'referer')
  if (source === undefined || source.trim().length === 0 || source.trim() === 'null') return false
  let parsed: URL
  let expected: URL
  try {
    parsed = new URL(source.trim())
    expected = new URL(`${scheme}//${host}`)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  return parsed.origin === expected.origin
}

/** `Set-Cookie` 在 TLS / 可信反代 https 时由服务端自己补 `; Secure`。 */
function ensureSecureCookie(cookie: string, secure: boolean): string {
  if (!secure) return cookie
  return /;\s*Secure\s*(?:;|$)/iu.test(cookie) ? cookie : `${cookie}; Secure`
}

/**
 * 顶层跨站文档导航判定（Fetch Metadata 标准放行面）：
 * 仅允许无 `Origin` 的 `GET/HEAD` + `Sec-Fetch-Mode: navigate` + `Sec-Fetch-Dest: document`
 * （如从 403 引导页、微信或外部书签链接点击打开首页外壳 `index.html`）。
 * 绝不放行 `iframe` / `fetch` / `POST` / 带 `Origin` 的请求，也不用于任何 `/api/*` 端点。
 */
function isTopLevelDocumentNavigation(req: IncomingMessage): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false
  if (req.headers.origin !== undefined) return false
  const mode = headerOf(req.headers, 'sec-fetch-mode')?.trim().toLowerCase()
  const dest = headerOf(req.headers, 'sec-fetch-dest')?.trim().toLowerCase()
  return mode === 'navigate' && dest === 'document'
}

function admissionHeadersFor(req: IncomingMessage, allowCrossSiteNavigation: boolean): IncomingHttpHeaders {
  if (!allowCrossSiteNavigation || !isTopLevelDocumentNavigation(req)) return req.headers
  if (headerOf(req.headers, 'sec-fetch-site')?.trim().toLowerCase() !== 'cross-site') return req.headers
  const headers: IncomingHttpHeaders = { ...req.headers }
  delete headers['sec-fetch-site']
  return headers
}

type BodyResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: 400 | 413 }

/** 读取 ≤ 4 KiB 的 JSON 请求体；超限 / 非 JSON 一律结构化失败（不记录原文）。 */
function readJsonBody(req: IncomingMessage, limit: number): Promise<BodyResult> {
  const declared = Number(headerOf(req.headers, 'content-length') ?? '')
  if (Number.isFinite(declared) && declared > limit) {
    req.resume()
    return Promise.resolve({ ok: false, status: 413 })
  }
  return new Promise<BodyResult>((resolve) => {
    const chunks: Buffer[] = []
    let received = 0
    let oversize = false
    let settled = false
    const finish = (result: BodyResult): void => {
      if (settled) return
      settled = true
      resolve(result)
    }
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return
      const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      received += buffer.byteLength
      if (received > limit) {
        oversize = true
        chunks.length = 0
        finish({ ok: false, status: 413 })
        return
      }
      chunks.push(buffer)
    })
    req.on('error', () => finish({ ok: false, status: 400 }))
    req.on('end', () => {
      if (settled) return
      if (oversize || received === 0) {
        finish({ ok: false, status: oversize ? 413 : 400 })
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        finish({ ok: false, status: 400 })
        return
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        finish({ ok: false, status: 400 })
        return
      }
      finish({ ok: true, value: parsed as Record<string, unknown> })
    })
  })
}

/**
 * 复刻 `@deepseek-ai/dsh-client-connection` 的浏览器 Cookie 名（**无随机盐**）。
 *
 * 该包 `lib/index.js` 的公式：
 * - `requestAudience(headers, secure)`：TLS 监听 → `new URL('https://<host>').origin`；
 *   明文监听 → `new URL('http://<host>').host`（默认端口会被归一掉）；
 * - `cookieName(authority)` = `'dsh-auth-' + base64url(sha256(authority))`。
 *
 * 受众只由「原始 Host + 监听自身是否 TLS」决定，所以可以精确还原唯一那个 Cookie，
 * 不必遍历清空全部 `dsh-auth-*`（那会把同机另一个端口的登录态一起踢掉）。
 * 升级该依赖时需同步核对这两个函数。
 */
function browserCookieName(host: string, listenerTls: boolean): string | undefined {
  let audience: string
  try {
    const url = new URL(`${listenerTls ? 'https:' : 'http:'}//${host}`)
    audience = listenerTls ? url.origin : url.host
  } catch {
    return undefined
  }
  return `dsh-auth-${createHash('sha256').update(audience).digest('base64url')}`
}

export interface InstalledWebAuth {
  /** 本实例解析出的口令形态（不导出明文；只用于内部与测试判断是否启用）。 */
  readonly passcodeConfigured: boolean
}

/**
 * 安装口令登录路由并接管 fallback 座位。返回安装结果（是否启用）。
 *
 * 口令配置非法时抛出中文错误（由入口转成非零退出，绝不降级为无口令）。
 */
export function installWebAuth(ctx: WebAuthContext, options: WebAuthOptions): InstalledWebAuth {
  const resolved: ResolvedPasscode | undefined = resolvePasscodeConfig(options.env ?? process.env)
  if (resolved === undefined) return { passcodeConfigured: false }

  const { webServer, connection } = ctx
  const distIndex = options.distIndex
  const distRoot = dirname(distIndex)
  const trustedHosts = options.trustedHosts ?? []
  const verifier = createPasscodeVerifier(resolved)
  const limiter = createFailureLimiter(options.rateLimit)
  const verificationGate = createConcurrencyGate(
    options.maxConcurrentVerifications ?? DEFAULT_MAX_CONCURRENT_VERIFICATIONS,
  )

  /**
   * 严格浏览器登录态：`admit` 同时放行 v1 浏览器 Cookie 与 v2 `/connect` operator
   * Cookie，必须确认 Peer 就是浏览器的共享 Peer 才算已登录（API operator 不能冒充）。
   * browserPeer 缺失 = 无法确认 → fail-closed。
   */
  const isAuthenticated = (req: IncomingMessage, opts?: { allowCrossSiteNavigation?: boolean }): boolean => {
    const browserPeer = connection.browserPeer
    if (browserPeer === undefined) return false
    try {
      const admission = connection.admit({ headers: admissionHeadersFor(req, opts?.allowCrossSiteNavigation === true) })
      return 'peer' in admission && admission.peer === browserPeer
    } catch {
      return false
    }
  }

  const renderIndex = async (): Promise<string> => {
    const html = await readFile(distIndex, 'utf8')
    /**
     * 与 frontend-static 同一份 `<base href="./">` 注入；再补一个**只读标记**，
     * 让前端在鉴权失效时知道「这台服务器启用了口令登录」，从而才去查 `/api/auth/status`
     * （未启用口令时前端不发这个请求，既有页面零 console 噪音）。
     */
    return webServer.renderIndex(html).replace(
      /<head(?:\s[^>]*)?>/iu,
      (open) => `${open}<base href="./"><meta name="xiaoling-passcode-login" content="enabled">`,
    )
  }

  /** 首页门禁：一次性 token 交给 connection；有效浏览器 Cookie 放行；否则跳登录页。 */
  const gateIndex = (req: IncomingMessage, res: ServerResponse): boolean => {
    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    if (url.searchParams.has('token')) return connection.authorizeIndex(req, res)
    if (isAuthenticated(req, { allowCrossSiteNavigation: true })) {
      res.setHeader('cache-control', 'no-cache')
      return true
    }
    res.writeHead(302, {
      location: '/login',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    res.end()
    return false
  }

  const fallback = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://dsh.invalid').pathname)
    } catch {
      writeText(res, 400, '请求地址无效\n')
      return
    }
    await serveStatic(pathname, res, distRoot, distIndex, () => gateIndex(req, res), renderIndex)
  }

  /**
   * 服务端内部换取浏览器 Cookie：
   * 用真实 Host（含非默认端口）构造伪请求，调 `connection.authorizeIndex` 捕获它签发的
   * `set-cookie`。launchToken 与 `?token=` 只在这一步的内部 URL 里出现。
   *
   * 真实性约定：
   * - 伪请求只带 `Host`（connection 的 Cookie 受众与 `admit` 都按该原始 Host 计算）；
   * - 不把 `X-Forwarded-*` 传进 connection（它只认监听自身 TLS 决定受众），
   *   `Secure` 属性由本函数按可信反代声明另行补齐。
   */
  const mintBrowserCookie = (req: IncomingMessage): string | undefined => {
    const scheme = requestScheme(req, webServer)
    const host = effectiveHost(req)
    if (host === undefined || !isRecognizedAuthority(host, scheme, webServer, trustedHosts)) return undefined
    let launchUrl: string
    try {
      launchUrl = connection.authenticatedUrl(`${scheme}//${host}/`)
    } catch {
      return undefined
    }
    let token: string | null
    try {
      token = new URL(launchUrl).searchParams.get('token')
    } catch {
      return undefined
    }
    if (token === null || token.length === 0) return undefined

    const pseudoReq = {
      method: 'GET',
      url: `/?token=${encodeURIComponent(token)}`,
      headers: { host } as IncomingHttpHeaders,
    } as IncomingMessage

    let captured: string | readonly string[] | undefined
    let headersSent = false
    const pseudoRes = {
      get headersSent() {
        return headersSent
      },
      writeHead(_status: number, headers?: Record<string, string | readonly string[]>) {
        const value = headers?.['set-cookie'] ?? headers?.['Set-Cookie']
        if (value !== undefined) captured = value
        headersSent = true
        return pseudoRes
      },
      setHeader(name: string, value: string | readonly string[]) {
        if (name.toLowerCase() === 'set-cookie') captured = value
        return pseudoRes
      },
      end() {},
    } as unknown as ServerResponse

    try {
      connection.authorizeIndex(pseudoReq, pseudoRes)
    } catch {
      return undefined
    }
    const cookie = typeof captured === 'string'
      ? captured
      : Array.isArray(captured)
        ? captured[0]
        : undefined
    if (cookie === undefined) return undefined
    return ensureSecureCookie(cookie, scheme === 'https:')
  }

  const tooMany = (res: ServerResponse, retryAfterSeconds: number): void => {
    const seconds = Math.max(1, Math.ceil(retryAfterSeconds))
    writeJson(res, 429, {
      ok: false,
      message: `尝试次数过多，请在 ${String(seconds)} 秒后再试。`,
      retryAfterSeconds: seconds,
    }, { 'retry-after': String(seconds) })
  }

  const tooBusy = (res: ServerResponse): void => {
    writeJson(res, 503, {
      ok: false,
      message: '同时登录的请求太多，请稍后再试。',
      retryAfterSeconds: 1,
    }, { 'retry-after': '1' })
  }

  const handleLogin = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!sameOrigin(req, webServer, trustedHosts)) {
      writeJson(res, 403, { ok: false, message: '请求来源校验未通过，请回到登录页重新提交。' })
      return
    }
    const body = await readJsonBody(req, MAX_LOGIN_BODY_BYTES)
    if (!body.ok) {
      if (body.status === 413) {
        writeJson(res, 413, { ok: false, message: '提交的内容过大，请重试。' })
        return
      }
      writeJson(res, 400, { ok: false, message: '没有读到口令，请重新输入。' })
      return
    }
    const ip = clientAddressOf(req)
    const passcode = body.value.passcode
    if (typeof passcode !== 'string') {
      writeJson(res, 400, { ok: false, message: '没有读到口令，请重新输入。' })
      return
    }
    if (!verificationGate.tryEnter()) {
      tooBusy(res)
      return
    }
    /**
     * **同步预占**一次尝试名额后再 `await` 验密：Node 单线程里预占是原子的，
     * 因此同一 IP 的并发突发严格不超过 5 次真正进入 scrypt；第 6 个及以后立刻 429。
     * 名额用尽时也立即返回，不消耗 CPU。
     */
    const reservation = limiter.reserve(ip)
    if (!reservation.allowed) {
      verificationGate.leave()
      tooMany(res, reservation.retryAfterSeconds)
      return
    }
    let matched: boolean
    try {
      matched = await verifier.verify(passcode)
    } finally {
      verificationGate.leave()
    }
    if (!matched) {
      // 预占已经把这一次记成失败，这里只读取状态（绝不重复计数）。
      const failure = limiter.confirmFailure(ip)
      // 第 1..5 次错误一律 401（含剩余次数）；锁定在“下一次请求”由 reserve() 生效成 429。
      writeJson(res, 401, failure.remainingAttempts > 0
        ? {
            ok: false,
            message: `口令不正确，还可以再试 ${String(failure.remainingAttempts)} 次。`,
            remainingAttempts: failure.remainingAttempts,
          }
        : {
            ok: false,
            message: `口令不正确，尝试次数已用完，请在 ${String(Math.max(1, failure.retryAfterSeconds))} 秒后再试。`,
            remainingAttempts: 0,
            retryAfterSeconds: Math.max(1, failure.retryAfterSeconds),
          })
      return
    }
    limiter.reset(ip)
    const cookie = mintBrowserCookie(req)
    if (cookie === undefined) {
      writeJson(res, 500, { ok: false, message: '登录暂时不可用，请稍后重试。' })
      return
    }
    writeJson(res, 200, { ok: true, redirect: '/' }, { 'set-cookie': cookie })
  }

  const handleLogout = (req: IncomingMessage, res: ServerResponse): void => {
    if (!sameOrigin(req, webServer, trustedHosts)) {
      writeJson(res, 403, { ok: false, message: '请求来源校验未通过，请刷新页面后重试。' })
      return
    }
    // sameOrigin 已保证原始 Host 属于本服务权威；这里据此还原**唯一**那个 Cookie 名。
    const host = effectiveHost(req)
    const name = host === undefined ? undefined : browserCookieName(host, webServer.protocol === 'https:')
    if (name === undefined) {
      writeJson(res, 403, { ok: false, message: '请求来源校验未通过，请刷新页面后重试。' })
      return
    }
    const secure = requestScheme(req, webServer) === 'https:'
    const expired = ensureSecureCookie(
      `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict`,
      secure,
    )
    writeJson(res, 200, { ok: true, redirect: '/login' }, { 'set-cookie': expired })
  }

  const register = (path: string, handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>, label: string): void => {
    ctx.effect(() => webServer.register({ kind: 'exact', path, handler }), `web-auth: ${label}`)
  }

  const guard = (handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>) =>
    async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      try {
        await handler(req, res)
      } catch {
        if (!res.headersSent) writeJson(res, 500, { ok: false, message: '服务暂时不可用，请稍后重试。' })
        else res.destroy()
      }
    }

  register('/login', guard((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeText(res, 405, '不支持的请求方式\n')
      return
    }
    if (isAuthenticated(req)) {
      res.writeHead(302, { location: '/', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...LOGIN_PAGE_HEADERS })
    res.end(renderLoginPage())
  }), 'GET /login')

  register('/api/auth/status', guard((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeText(res, 405, '不支持的请求方式\n')
      return
    }
    writeJson(res, 200, { authenticated: isAuthenticated(req), passcodeEnabled: true })
  }), 'GET /api/auth/status')

  register('/api/auth/login', guard((req, res) => {
    if (req.method !== 'POST') {
      writeText(res, 405, '不支持的请求方式\n')
      return
    }
    return handleLogin(req, res)
  }), 'POST /api/auth/login')

  register('/api/auth/logout', guard((req, res) => {
    if (req.method !== 'POST') {
      writeText(res, 405, '不支持的请求方式\n')
      return
    }
    handleLogout(req, res)
  }), 'POST /api/auth/logout')

  ctx.effect(() => webServer.registerFallback(fallback), 'web-auth: fallback seat')

  return { passcodeConfigured: true }
}
