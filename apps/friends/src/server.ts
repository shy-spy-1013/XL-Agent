import { createServer, request, type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse } from 'node:http'
import { connect, type Socket } from 'node:net'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isFriendPathAllowed } from '@personal/friend-mode/contract'
import type { PasscodeVerifier } from '@personal/web-auth/passcode'
import { adminPage } from './admin-page.ts'
import { EngineManager, writeQuotaFile, type EngineLaunchSpec } from './engines.ts'
import { OwnerEngineLink } from './owner-engine.ts'

const GATEWAY_DIR = dirname(fileURLToPath(import.meta.url))
const PUBLIC_PWA_ASSETS: Readonly<Record<string, { readonly rel: string; readonly contentType: string; readonly cacheControl: string }>> = {
  '/manifest.webmanifest': { rel: 'manifest.webmanifest', contentType: 'application/manifest+json; charset=utf-8', cacheControl: 'no-cache' },
  '/icons/icon-192.png': { rel: join('icons', 'icon-192.png'), contentType: 'image/png', cacheControl: 'public, max-age=86400' },
  '/icons/icon-512.png': { rel: join('icons', 'icon-512.png'), contentType: 'image/png', cacheControl: 'public, max-age=86400' },
  '/icons/apple-touch-icon.png': { rel: join('icons', 'apple-touch-icon.png'), contentType: 'image/png', cacheControl: 'public, max-age=86400' },
}

function tryServePublicPwaAsset(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  const spec = PUBLIC_PWA_ASSETS[pathname]
  if (spec === undefined) return false
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405)
    res.end()
    return true
  }
  const distCandidate = join(GATEWAY_DIR, '..', '..', '..', 'xiaoling-web', 'dist', spec.rel)
  const publicCandidate = join(GATEWAY_DIR, '..', '..', '..', 'xiaoling-web', 'public', spec.rel)
  const filePath = existsSync(distCandidate) ? distCandidate : publicCandidate
  if (!existsSync(filePath)) return false
  const bytes = readFileSync(filePath)
  res.writeHead(200, {
    'content-type': spec.contentType,
    'cache-control': spec.cacheControl,
    'x-content-type-options': 'nosniff',
  })
  res.end(req.method === 'HEAD' ? undefined : bytes)
  return true
}

/** 管理员密码至少 10 位（朋友 8 位）。 */
export const OWNER_MIN_PASSWORD_LENGTH = 10

/** 删除的朋友数据先放待清理区，7 天后才真正删掉（误删可找回）。 */
export const TRASH_RETENTION_MS = 7 * 24 * 3600_000
import { disabledPage, escapeHtml, inviteInvalidPage, invitePage, loginPage, passwordPage, setupPage, wakingPage } from './pages.ts'
import {
  GatewayStore,
  hashPassword,
  LOCK_MS,
  LOCK_THRESHOLD,
  MIN_PASSWORD_LENGTH,
  USERNAME_PATTERN,
  verifyPassword,
  type FriendRow,
} from './store.ts'


export interface FriendsGatewayOptions {
  dataDir: string
  host?: string
  port?: number
  maxFriends?: number
  basePort: number
  /** 主人口令校验（未配置 = 朋友管理页不可用）。 */
  ownerVerifier?: PasscodeVerifier
  ownerEngine?: { port: number; passcode: string }
  launch: EngineLaunchSpec
  apiKey?: string
  secureCookies?: boolean
  now?(): number
  log?(line: string): void
  engineStartTimeoutMs?: number
  seedFiles?(): Record<string, string>
  extraEnv?(): Record<string, string>
}

export interface FriendsGateway {
  readonly store: GatewayStore
  readonly engines: EngineManager
  listen(): Promise<{ port: number }>
  close(): Promise<void>
}

const FRIEND_COOKIE = 'fg_s'
const OWNER_COOKIE = 'fg_o'
const UI_MARKER_COOKIE = 'fg_ui'
const MAX_BODY = 16 * 1024
const IP_FAIL_LIMIT = 20
const IP_FAIL_WINDOW_MS = 15 * 60_000

function parseCookies(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=')
    if (index <= 0) continue
    out.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
  }
  return out
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: OutgoingHttpHeaders = {}): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra })
  res.end(text)
}

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
  })
  res.end(html)
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location, 'cache-control': 'no-store' })
  res.end()
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new Error('请求太大')
    chunks.push(chunk as Buffer)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

/** 网关自己的写操作：Origin 必须与 Host 同源（防跨站提交）。 */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  const host = req.headers.host
  if (typeof origin !== 'string' || typeof host !== 'string') return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/**
 * 客户端 IP：只认紧挨网关的那一跳。前置反代（Caddy）会把真实来源追加在 `X-Forwarded-For` 末尾；
 * 第一段可由客户端随意伪造，不能用来限流。
 */
function clientIp(req: IncomingMessage): string {
  const forwarded = req.headers['x-forwarded-for']
  const parts = typeof forwarded === 'string' ? forwarded.split(',').map((part) => part.trim()).filter((part) => part.length > 0) : []
  return parts.at(-1) ?? req.socket.remoteAddress ?? 'unknown'
}

/** 反代给引擎前：浏览器带了 Origin 就必须与网关同源（网关会改写 Origin，引擎自己的跨站防护看不到原值）。 */
function crossSite(req: IncomingMessage): boolean {
  return req.headers.origin !== undefined && !sameOrigin(req)
}

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'proxy-authorization', 'proxy-authenticate'])

function requestOrigin(req: IncomingMessage, secure: boolean): string {
  const proto = req.headers['x-forwarded-proto'] === 'https' || secure ? 'https' : 'http'
  return `${proto}://${req.headers.host ?? '127.0.0.1'}`
}

/** 轮数上限：空 = 不限（null）；否则 0–100000 的整数；非法 = undefined。 */
function turnsOf(value: unknown): number | null | undefined {
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) return null
  const turns = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  return Number.isInteger(turns) && turns >= 0 && turns <= 100_000 ? turns : undefined
}

/** 金额 + 轮数一起解析：各自可空（不限），但至少设一项。 */
function limitsOf(body: Record<string, unknown>): { ok: true; capCny: number | null; capTurns: number | null } | { ok: false; message: string } {
  const emptyCny = body.capCny === null || body.capCny === undefined || (typeof body.capCny === 'string' && body.capCny.trim() === '')
  const capCny = emptyCny ? null : capOf(body.capCny)
  if (capCny === undefined) return { ok: false, message: '每月金额填 0–10000 之间的数字（不限就留空）' }
  const capTurns = turnsOf(body.capTurns)
  if (capTurns === undefined) return { ok: false, message: '每月轮数填 0–100000 之间的整数（不限就留空）' }
  if (capCny === null && capTurns === null) return { ok: false, message: '金额和轮数至少设一项' }
  return { ok: true, capCny, capTurns }
}

function capOf(value: unknown): number | undefined {
  const cap = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  return Number.isFinite(cap) && cap >= 0 && cap <= 10_000 ? Math.round(cap * 100) / 100 : undefined
}

export function createFriendsGateway(options: FriendsGatewayOptions): FriendsGateway {
  const now = options.now ?? (() => Date.now())
  const maxFriends = options.maxFriends ?? 8
  const store = new GatewayStore(join(options.dataDir, 'gateway.db'), now)
  const engines = new EngineManager({
    dataDir: options.dataDir,
    launch: options.launch,
    ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.engineStartTimeoutMs === undefined ? {} : { startTimeoutMs: options.engineStartTimeoutMs }),
    ...(options.seedFiles === undefined ? {} : { seedFiles: options.seedFiles }),
    ...(options.extraEnv === undefined ? {} : { extraEnv: options.extraEnv }),
  })
  const ownerLink = options.ownerEngine === undefined
    ? undefined
    : new OwnerEngineLink(options.ownerEngine.port, options.ownerEngine.passcode, options.log)
  const trashDir = join(options.dataDir, 'trash')
  /** 清掉待清理区里超过 7 天的朋友数据。 */
  const purgeTrash = (): void => {
    if (!existsSync(trashDir)) return
    for (const name of readdirSync(trashDir)) {
      const path = join(trashDir, name)
      // 以目录名里的删除时刻为准（rename 不刷新修改时间，不能用 mtime）；解析不了就不动。
      const deletedAt = Number(/-(\d{13})$/u.exec(name)?.[1])
      if (!Number.isFinite(deletedAt)) continue
      try {
        if (now() - deletedAt > TRASH_RETENTION_MS) rmSync(path, { recursive: true, force: true })
      } catch {
        // 单个目录清不掉不影响其它；下次再试。
      }
    }
  }
  let purgeTimer: NodeJS.Timeout | undefined
  let closed = false
  const ipFailures = new Map<string, { count: number; until: number }>()
  /** 朋友账号锁定按「来源 IP + 用户名」计：别人在自己那边输错锁不住朋友。 */
  const loginFailures = new Map<string, { count: number; until: number }>()
  /** 账号级宽松上限：同一用户名 1 小时内（不论来源）最多 50 次失败，防换 IP 持续猜。 */
  const accountFailures = new Map<string, { count: number; until: number }>()
  /** 主人口令全局失败计数（与 IP 无关）：15 分钟内最多 30 次，防伪造来源无限试。 */
  const ownerFailures = { count: 0, until: 0 }
  const lastTouch = new Map<string, number>()

  const cookie = (name: string, value: string, maxAgeSeconds: number, req: IncomingMessage): string => {
    const secure = options.secureCookies === true || req.headers['x-forwarded-proto'] === 'https'
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${String(maxAgeSeconds)}${secure ? '; Secure' : ''}`
  }
  /** 前端可读的标记（不含任何凭证）：告诉网页「经由统一登录网关」，才去读 /account/me。 */
  const uiMarker = (req: IncomingMessage, on: boolean): string => {
    const secure = options.secureCookies === true || req.headers['x-forwarded-proto'] === 'https'
    return `${UI_MARKER_COOKIE}=${on ? '1' : ''}; Path=/; SameSite=Lax; Max-Age=${on ? String(30 * 86400) : '0'}${secure ? '; Secure' : ''}`
  }
  const ipBlocked = (req: IncomingMessage): boolean => {
    const entry = ipFailures.get(clientIp(req))
    return entry !== undefined && entry.until > now() && entry.count >= IP_FAIL_LIMIT
  }
  const ipFail = (req: IncomingMessage): void => {
    if (ipFailures.size > 10_000) {
      for (const [key, entry] of ipFailures) if (entry.until <= now()) ipFailures.delete(key)
    }
    const ip = clientIp(req)
    const entry = ipFailures.get(ip)
    if (entry === undefined || entry.until <= now()) ipFailures.set(ip, { count: 1, until: now() + IP_FAIL_WINDOW_MS })
    else entry.count += 1
  }
  const session = (req: IncomingMessage) => {
    const cookies = parseCookies(req.headers.cookie)
    const friendToken = cookies.get(FRIEND_COOKIE)
    const ownerToken = cookies.get(OWNER_COOKIE)
    const friend = friendToken === undefined ? undefined : store.resolveSession(friendToken)
    const owner = ownerToken === undefined ? undefined : store.resolveSession(ownerToken)
    return {
      friend: friend !== undefined && !friend.owner ? friend.friend : undefined,
      owner: owner?.owner === true,
      friendToken,
      ownerToken,
    }
  }
  const startEngine = (friend: FriendRow): Promise<void> => {
    writeQuotaFile(options.dataDir, friend.id, friend)
    return engines.ensure(friend.id, friend.port, friend.label)
  }
  const inviteUrl = (req: IncomingMessage, token: string): string => `${requestOrigin(req, options.secureCookies === true)}/invite/${token}`

  // ───────────── 朋友：登录 / 邀请 / 退出 ─────────────

  async function handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === 'GET') {
      const current = session(req)
      if (current.friend !== undefined || current.owner) return redirect(res, '/')
      return sendHtml(res, 200, loginPage({ setupAvailable: options.ownerVerifier !== undefined && store.ownerAccount() === undefined }))
    }
    if (req.method !== 'POST' || !sameOrigin(req)) return sendJson(res, 403, { ok: false, message: '请求来源不对，请刷新页面再试' })
    if (ipBlocked(req)) return sendJson(res, 429, { ok: false, message: '尝试次数太多，请 15 分钟后再试' })
    const body = await readJson(req)
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    const owner = store.ownerAccount()
    const isOwner = owner !== undefined && username.length > 0 && owner.username === username
    const record = username.length === 0 || isOwner ? undefined : store.credentials(username)
    const passwordHash = isOwner ? owner.passwordHash : record?.passwordHash ?? null
    if (passwordHash === null) {
      await hashPassword(password.slice(0, 200)) // 与真实校验同耗时，不暴露用户名是否存在
      ipFail(req)
      return sendJson(res, 401, { ok: false, message: '用户名或密码不对。连续输错 5 次会锁 15 分钟。' })
    }
    const lockKey = `${clientIp(req)}|${username}`
    const lock = loginFailures.get(lockKey)
    const account = accountFailures.get(username)
    if ((lock !== undefined && lock.until > now() && lock.count >= LOCK_THRESHOLD) || (account !== undefined && account.until > now() && account.count >= 50)) {
      return sendJson(res, 429, { ok: false, message: '连续输错太多次，已锁定 15 分钟，请稍后再试。' })
    }
    if (!(await verifyPassword(password.slice(0, 200), passwordHash))) {
      ipFail(req)
      const entry = lock === undefined || lock.until <= now() ? { count: 0, until: now() + LOCK_MS } : lock
      entry.count += 1
      loginFailures.set(lockKey, entry)
      const acc = account === undefined || account.until <= now() ? { count: 0, until: now() + 3600_000 } : account
      acc.count += 1
      accountFailures.set(username, acc)
      if (loginFailures.size > 10_000) {
        for (const [key, value] of loginFailures) if (value.until <= now()) loginFailures.delete(key)
      }
      return sendJson(res, 401, {
        ok: false,
        message: entry.count >= LOCK_THRESHOLD ? '连续输错太多次，已锁定 15 分钟，请稍后再试。' : '用户名或密码不对。连续输错 5 次会锁 15 分钟。',
      })
    }
    loginFailures.delete(lockKey)
    if (isOwner || record === undefined) {
      const ownerToken = store.createSession(null)
      return sendJson(res, 200, { ok: true, redirect: ownerLink === undefined ? '/admin' : '/' }, {
        'set-cookie': [cookie(OWNER_COOKIE, ownerToken, 30 * 86400, req), cookie(FRIEND_COOKIE, '', 0, req), uiMarker(req, true)],
      })
    }
    if (record.friend.status === 'disabled') {
      return sendJson(res, 403, { ok: false, message: '你的账号暂时停用了，数据仍然保留。如有疑问请联系邀请你的人。' })
    }
    if (record.friend.status !== 'active') return sendJson(res, 403, { ok: false, message: '这个账号还不能登录，请联系邀请你的人。' })
    const token = store.createSession(record.friend.id)
    void startEngine(record.friend).catch(() => undefined)
    sendJson(res, 200, { ok: true, redirect: '/' }, { 'set-cookie': [cookie(FRIEND_COOKIE, token, 30 * 86400, req), cookie(OWNER_COOKIE, '', 0, req), uiMarker(req, true)] })
  }

  async function handleInvite(req: IncomingMessage, res: ServerResponse, token: string): Promise<void> {
    const friend = store.inviteFriend(token)
    if (req.method === 'GET') {
      if (friend === undefined) return sendHtml(res, 410, inviteInvalidPage())
      return sendHtml(res, 200, invitePage({ label: friend.label, token, username: friend.username }))
    }
    if (req.method !== 'POST' || !sameOrigin(req)) return sendJson(res, 403, { ok: false, message: '请求来源不对，请刷新页面再试' })
    if (friend === undefined) return sendJson(res, 410, { ok: false, message: '这条邀请链接已失效，请找邀请你的人重新发一条。' })
    const body = await readJson(req)
    const username = friend.username ?? (typeof body.username === 'string' ? body.username.trim().toLowerCase() : '')
    const password = typeof body.password === 'string' ? body.password : ''
    const password2 = typeof body.password2 === 'string' ? body.password2 : ''
    if (!USERNAME_PATTERN.test(username)) return sendJson(res, 400, { ok: false, message: '用户名只能用小写字母、数字、下划线，3–20 位。' })
    if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) return sendJson(res, 400, { ok: false, message: '密码至少 8 位。' })
    if (password !== password2) return sendJson(res, 400, { ok: false, message: '两次输入的密码不一样。' })
    if (store.usernameTaken(username, friend.id)) return sendJson(res, 409, { ok: false, message: '这个用户名已经有人用了，换一个吧。' })
    const accepted = store.acceptInvite(token, username, await hashPassword(password))
    if (accepted === undefined) return sendJson(res, 410, { ok: false, message: '这条邀请链接已失效，请找邀请你的人重新发一条。' })
    const sessionToken = store.createSession(accepted.id)
    void startEngine(accepted).catch(() => undefined)
    sendJson(res, 200, { ok: true, redirect: '/' }, { 'set-cookie': [cookie(FRIEND_COOKIE, sessionToken, 30 * 86400, req), cookie(OWNER_COOKIE, '', 0, req), uiMarker(req, true)] })
  }

  function handleLogout(req: IncomingMessage, res: ServerResponse): void {
    if (req.method !== 'POST' || !sameOrigin(req)) return sendJson(res, 403, { ok: false })
    const { friendToken, ownerToken } = session(req)
    if (friendToken !== undefined) store.deleteSession(friendToken)
    if (ownerToken !== undefined) store.deleteSession(ownerToken)
    sendJson(res, 200, { ok: true, redirect: '/login' }, { 'set-cookie': [cookie(FRIEND_COOKIE, '', 0, req), cookie(OWNER_COOKIE, '', 0, req), uiMarker(req, false)] })
  }

  // ───────────── 主人：朋友管理 ─────────────

  const ownerThrottled = (): boolean => ownerFailures.until > now() && ownerFailures.count >= 30
  const ownerFail = (req: IncomingMessage): void => {
    ipFail(req)
    if (ownerFailures.until <= now()) {
      ownerFailures.count = 0
      ownerFailures.until = now() + IP_FAIL_WINDOW_MS
    }
    ownerFailures.count += 1
  }

  /** 首次设管理员账号：旧访问口令确认本人。已设过 → 回登录页。 */
  async function handleSetup(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (options.ownerVerifier === undefined) return sendHtml(res, 503, disabledPage())
    if (store.ownerAccount() !== undefined) {
      if (req.method === 'GET') return redirect(res, '/login')
      return sendJson(res, 409, { ok: false, message: '管理员账号已经设置过了，请直接登录。' })
    }
    if (req.method === 'GET') return sendHtml(res, 200, setupPage())
    if (req.method !== 'POST' || !sameOrigin(req)) return sendJson(res, 403, { ok: false, message: '请求来源不对，请刷新页面再试' })
    if (ipBlocked(req) || ownerThrottled()) return sendJson(res, 429, { ok: false, message: '尝试次数太多，请 15 分钟后再试' })
    const body = await readJson(req)
    const passcode = typeof body.passcode === 'string' ? body.passcode : ''
    if (!(await options.ownerVerifier.verify(passcode))) {
      ownerFail(req)
      return sendJson(res, 401, { ok: false, message: '旧的访问口令不对' })
    }
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : ''
    const password = typeof body.password === 'string' ? body.password : ''
    const password2 = typeof body.password2 === 'string' ? body.password2 : ''
    if (!USERNAME_PATTERN.test(username)) return sendJson(res, 400, { ok: false, message: '用户名只能用小写字母、数字、下划线，3–20 位。' })
    if (password.length < OWNER_MIN_PASSWORD_LENGTH || password.length > 200) return sendJson(res, 400, { ok: false, message: '管理员密码至少 10 位。' })
    if (password !== password2) return sendJson(res, 400, { ok: false, message: '两次输入的密码不一样。' })
    if (!store.createOwner(username, await hashPassword(password))) {
      return sendJson(res, 409, { ok: false, message: '这个用户名已经有人用了，换一个吧。' })
    }
    const token = store.createSession(null)
    // 旧口令时代留下的管理员会话一并作废（此后只认新账号）。
    store.deleteOtherSessions(null, token)
    sendJson(res, 200, { ok: true, redirect: ownerLink === undefined ? '/admin' : '/' }, {
      'set-cookie': [cookie(OWNER_COOKIE, token, 30 * 86400, req), cookie(FRIEND_COOKIE, '', 0, req), uiMarker(req, true)],
    })
  }

  /** `/account/me`：当前登录的是谁（前端显示用户名、角色）。 */
  function handleMe(req: IncomingMessage, res: ServerResponse): void {
    const current = session(req)
    if (current.owner) return sendJson(res, 200, { ok: true, role: 'owner', username: store.ownerAccount()?.username ?? null })
    if (current.friend !== undefined) return sendJson(res, 200, { ok: true, role: 'friend', username: current.friend.username })
    return sendJson(res, 401, { ok: false })
  }

  /** `/account/password`：改密码（管理员 10 位、朋友 8 位）；成功后踢掉该账号其它设备。 */
  async function handlePassword(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const current = session(req)
    const owner = current.owner ? store.ownerAccount() : undefined
    if (owner === undefined && current.friend === undefined) {
      if (req.method === 'GET') return redirect(res, '/login')
      return sendJson(res, 401, { ok: false, message: '请先登录' })
    }
    const minLength = owner !== undefined ? OWNER_MIN_PASSWORD_LENGTH : MIN_PASSWORD_LENGTH
    if (req.method === 'GET') return sendHtml(res, 200, passwordPage({ minLength }))
    if (req.method !== 'POST' || !sameOrigin(req)) return sendJson(res, 403, { ok: false, message: '请求来源不对，请刷新页面再试' })
    if (ipBlocked(req)) return sendJson(res, 429, { ok: false, message: '尝试次数太多，请 15 分钟后再试' })
    const body = await readJson(req)
    const currentPassword = typeof body.current === 'string' ? body.current.slice(0, 200) : ''
    const password = typeof body.password === 'string' ? body.password : ''
    const password2 = typeof body.password2 === 'string' ? body.password2 : ''
    const existingHash = owner !== undefined ? owner.passwordHash : store.credentials(current.friend!.username ?? '')?.passwordHash ?? null
    if (existingHash === null || !(await verifyPassword(currentPassword, existingHash))) {
      ipFail(req)
      return sendJson(res, 401, { ok: false, message: '当前密码不对' })
    }
    if (password.length < minLength || password.length > 200) return sendJson(res, 400, { ok: false, message: `新密码至少 ${String(minLength)} 位。` })
    if (password !== password2) return sendJson(res, 400, { ok: false, message: '两次输入的新密码不一样。' })
    const hash = await hashPassword(password)
    if (owner !== undefined) {
      store.setOwnerPassword(hash)
      store.deleteOtherSessions(null, current.ownerToken!)
    } else {
      store.setFriendPassword(current.friend!.id, hash)
      store.deleteOtherSessions(current.friend!.id, current.friendToken!)
    }
    return sendJson(res, 200, { ok: true, redirect: '/' })
  }

  async function syncFriendSnapshot(friend: FriendRow) {
    let { lastSpentCny: spentCny, lastTurns: usedTurns, lastSeenAt } = friend
    if (friend.status === 'active') {
      const status = await engines.status(friend.id)
      if (status?.quota) {
        spentCny = status.quota.spentCny
        usedTurns = status.quota.usedTurns ?? 0
        store.setLastSpent(friend.id, spentCny)
        store.setLastTurns(friend.id, usedTurns)
      }
      const activeAt = status?.lastActiveAt
      if (typeof activeAt === 'number' && Number.isFinite(activeAt) && activeAt > (lastSeenAt ?? 0)) {
        lastSeenAt = Math.floor(activeAt)
        store.setLastSeen(friend.id, lastSeenAt)
      }
    }
    return { spentCny, usedTurns, lastSeenAt }
  }

  async function friendViews(): Promise<Array<Record<string, unknown>>> {
    const rows = store.listFriends()
    return Promise.all(rows.map(async (friend) => {
      const snapshot = await syncFriendSnapshot(friend)
      return {
        id: friend.id,
        label: friend.label,
        username: friend.username,
        status: friend.status,
        capCny: friend.capCny,
        capTurns: friend.capTurns,
        ...snapshot,
        engine: engines.state(friend.id),
      }
    }))
  }

  async function handleAdminApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (!session(req).owner) return sendJson(res, 401, { ok: false, message: '请先登录' })
    if (req.method === 'GET' && path === 'friends') {
      const friends = await friendViews()
      const total = friends.reduce((sum, f) => sum + Number(f.spentCny), 0)
      return sendJson(res, 200, { ok: true, friends, seats: store.seatCount(), maxFriends, totalSpentCny: Math.round(total * 1_000_000) / 1_000_000 })
    }
    if (req.method !== 'POST' || !sameOrigin(req)) return sendJson(res, 403, { ok: false, message: '请求来源不对，请刷新页面再试' })
    const body = await readJson(req)
    if (path === 'invite') {
      const label = typeof body.label === 'string' ? body.label.trim() : ''
      const limits = limitsOf(body)
      if (label.length === 0 || label.length > 20) return sendJson(res, 400, { ok: false, message: '称呼填 1–20 个字' })
      if (!limits.ok) return sendJson(res, 400, { ok: false, message: limits.message })
      if (store.seatCount() >= maxFriends) return sendJson(res, 409, { ok: false, message: `已满 ${String(maxFriends)} 人，先停用或撤回再邀请` })
      const { friend, token } = store.createInvite(label, limits, options.basePort)
      writeQuotaFile(options.dataDir, friend.id, limits)
      return sendJson(res, 200, { ok: true, inviteUrl: inviteUrl(req, token) })
    }
    const match = /^friends\/([0-9a-f-]{36})\/(cap|disable|enable|revoke|reissue|delete)$/u.exec(path)
    const friend = match === null ? undefined : store.getFriend(match[1]!)
    if (match === null || friend === undefined || friend.status === 'revoked') return sendJson(res, 404, { ok: false, message: '找不到这位朋友' })
    switch (match[2]) {
      case 'cap': {
        const limits = limitsOf(body)
        if (!limits.ok) return sendJson(res, 400, { ok: false, message: limits.message })
        store.setCap(friend.id, limits)
        writeQuotaFile(options.dataDir, friend.id, limits)
        return sendJson(res, 200, { ok: true })
      }
      case 'disable':
        store.setStatus(friend.id, 'disabled')
        // 先撤销登录态，再尽力取回最后的微信活动和用量。同步失败也必须停机。
        await syncFriendSnapshot(friend).catch(() => undefined)
        await engines.stop(friend.id)
        return sendJson(res, 200, { ok: true })
      case 'enable':
        if (friend.username === null) return sendJson(res, 409, { ok: false, message: '对方还没接受邀请' })
        store.setStatus(friend.id, 'active')
        void startEngine({ ...friend, status: 'active' }).catch(() => undefined)
        return sendJson(res, 200, { ok: true })
      case 'delete': {
        if (friend.status !== 'disabled') return sendJson(res, 409, { ok: false, message: '先停用，再删除' })
        if (typeof body.confirm !== 'string' || body.confirm.trim() !== friend.label) {
          return sendJson(res, 400, { ok: false, message: `请输入「${friend.label}」确认删除` })
        }
        await engines.stop(friend.id)
        const userDir = join(options.dataDir, 'users', friend.id)
        if (existsSync(userDir)) {
          try {
            mkdirSync(trashDir, { recursive: true, mode: 0o700 })
            renameSync(userDir, join(trashDir, `${friend.id}-${String(now())}`))
          } catch (error) {
            options.log?.(`friend ${friend.id} delete move failed: ${error instanceof Error ? error.message : String(error)}`)
            return sendJson(res, 500, { ok: false, message: '数据目录移动失败，朋友未删除，请稍后再试' })
          }
        }
        store.markDeleted(friend.id)
        return sendJson(res, 200, { ok: true })
      }
      case 'revoke':
        if (friend.status !== 'invited') return sendJson(res, 409, { ok: false, message: '对方已经接受邀请，请改用停用' })
        store.setStatus(friend.id, 'revoked')
        return sendJson(res, 200, { ok: true })
      default:
        if (friend.status === 'disabled') return sendJson(res, 409, { ok: false, message: '先恢复账号再发链接' })
        return sendJson(res, 200, { ok: true, inviteUrl: inviteUrl(req, store.reissueInvite(friend.id)) })
    }
  }

  // ───────────── 反代 ─────────────

  function rewriteHeaders(req: IncomingMessage, port: number, engineCookie: string, upgrade = false): OutgoingHttpHeaders {
    const headers: OutgoingHttpHeaders = {}
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (!upgrade && HOP_BY_HOP.has(lower)) continue
      if (lower === 'host' || lower === 'origin' || lower === 'referer' || lower === 'cookie' || lower.startsWith('x-forwarded-') || lower === 'x-real-ip' || lower === 'forwarded') continue
      if (value !== undefined) headers[lower] = value
    }
    headers.host = `127.0.0.1:${String(port)}`
    if (req.headers.origin !== undefined) headers.origin = `http://127.0.0.1:${String(port)}`
    headers.cookie = engineCookie
    return headers
  }

  function touch(friendId: string): void {
    const last = lastTouch.get(friendId) ?? 0
    if (now() - last < 60_000) return
    lastTouch.set(friendId, now())
    store.touch(friendId)
  }

  function proxy(req: IncomingMessage, res: ServerResponse, friend: FriendRow, pathname: string): void {
    if (!isFriendPathAllowed(pathname)) return sendJson(res, 403, { error: { code: 'friend-mode-forbidden', message: '这个功能在朋友版里不可用' } })
    if (crossSite(req)) return sendJson(res, 403, { error: { code: 'friend-cross-site', message: '请求来源不对，请刷新页面再试' } })
    const target = engines.target(friend.id)
    if (target === undefined) {
      void startEngine(friend).catch(() => undefined)
      if (pathname.startsWith('/api/')) return sendJson(res, 503, { error: { code: 'friend-engine-starting', message: '晓灵正在启动，请稍候' } })
      return sendHtml(res, 503, wakingPage(engines.state(friend.id) === 'failed'))
    }
    touch(friend.id)
    forward(req, res, target)
  }

  /** 管理员：整站转发到主引擎（不过白名单；跨站照样拒）。 */
  async function proxyOwner(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (crossSite(req)) return sendJson(res, 403, { error: { code: 'owner-cross-site', message: '请求来源不对，请刷新页面再试' } })
    let engineCookie: string
    try {
      engineCookie = await ownerLink!.ensure()
    } catch {
      if (req.url?.startsWith('/api/') === true) return sendJson(res, 503, { error: { code: 'owner-engine-unavailable', message: '主引擎暂时连不上，请稍后再试' } })
      return sendHtml(res, 503, wakingPage(true))
    }
    forward(req, res, { port: ownerLink!.port, cookie: engineCookie }, () => ownerLink!.invalidate())
  }

  function forward(req: IncomingMessage, res: ServerResponse, target: { port: number; cookie: string }, onUnauthorized?: () => void): void {
    const upstream = request({
      host: '127.0.0.1',
      port: target.port,
      method: req.method,
      path: req.url,
      headers: rewriteHeaders(req, target.port, target.cookie),
    }, (upstreamRes) => {
      const headers: OutgoingHttpHeaders = {}
      for (const [key, value] of Object.entries(upstreamRes.headers)) {
        if (key === 'set-cookie' || HOP_BY_HOP.has(key) || value === undefined) continue
        if (key === 'location' && typeof value === 'string') {
          headers.location = value.replace(/^https?:\/\/127\.0\.0\.1:\d+/u, '')
          continue
        }
        headers[key] = value
      }
      if (upstreamRes.statusCode === 401) onUnauthorized?.()
      res.writeHead(upstreamRes.statusCode ?? 502, headers)
      upstreamRes.pipe(res)
    })
    upstream.on('error', () => {
      if (!res.headersSent) sendJson(res, 502, { error: { code: 'friend-engine-unreachable', message: '晓灵暂时连不上，请稍后再试' } })
      else res.destroy()
    })
    req.pipe(upstream)
  }

  function proxyUpgrade(req: IncomingMessage, socket: Socket, head: Buffer): void {
    const pathname = new URL(req.url ?? '/', 'http://gateway').pathname
    const current = session(req)
    if (current.owner && ownerLink !== undefined && !crossSite(req)) {
      ownerLink.ensure().then((engineCookie) => {
        pipeUpgrade(req, socket, head, { port: ownerLink.port, cookie: engineCookie })
      }, () => socket.end('HTTP/1.1 503 Service Unavailable\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'))
      return
    }
    const friend = current.friend
    const target = friend === undefined ? undefined : engines.target(friend.id)
    if (friend === undefined || target === undefined || pathname !== '/api/remote.mux' || !isFriendPathAllowed(pathname) || crossSite(req)) {
      socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n')
      return
    }
    pipeUpgrade(req, socket, head, target)
  }

  function pipeUpgrade(req: IncomingMessage, socket: Socket, head: Buffer, target: { port: number; cookie: string }): void {
    const upstream = connect(target.port, '127.0.0.1', () => {
      const headers = rewriteHeaders(req, target.port, target.cookie, true)
      const lines = [`GET ${req.url ?? '/'} HTTP/1.1`]
      for (const [key, value] of Object.entries(headers)) {
        for (const item of Array.isArray(value) ? value : [value]) {
          if (item !== undefined) lines.push(`${key}: ${String(item)}`)
        }
      }
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length > 0) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    const close = (): void => {
      upstream.destroy()
      socket.destroy()
    }
    upstream.on('error', close)
    socket.on('error', close)
  }

  // ───────────── 分发 ─────────────

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://gateway')
    const pathname = url.pathname
    const run = async (): Promise<void> => {
      // 快捷指令无网页登录态。固定路径、固定方法、绝不代登或复用引擎 Cookie。
      if (req.url === '/api/assistant/share-intake' && req.method === 'POST') {
        const match = /^Bearer (?:([a-f0-9-]{36})\.)?[\w-]{43}$/i.exec(req.headers.authorization ?? '')
        const friendId = match?.[1]
        const port = friendId ? (store.getFriend(friendId)?.status === 'active' ? engines.target(friendId)?.port : undefined) : ownerLink?.port
        if (!match || !port || crossSite(req)) { res.writeHead(401); res.end(); return }
        const intake = request({ host: '127.0.0.1', port, path: '/api/assistant/share-intake', method: 'POST',
          headers: { authorization: req.headers.authorization!, 'content-type': req.headers['content-type'] ?? '' },
        }, upstream => {
          upstream.resume()
          res.writeHead(upstream.statusCode ?? 502, { 'cache-control': 'no-store' })
          res.end()
        })
        intake.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
        req.on('aborted', () => intake.destroy())
        req.pipe(intake)
        return
      }
      if (tryServePublicPwaAsset(req, res, pathname)) return
      if (pathname === '/login') return handleLogin(req, res)
      // 主引擎自带的「退出」（/api/auth/logout）在统一登录下等同网关退出。
      if (pathname === '/logout' || (pathname === '/api/auth/logout' && session(req).owner)) return handleLogout(req, res)
      const invite = /^\/invite\/([A-Za-z0-9_-]{20,100})$/u.exec(pathname)
      if (invite !== null) return handleInvite(req, res, invite[1]!)
      if (pathname.startsWith('/invite/')) return sendHtml(res, 410, inviteInvalidPage())
      if (pathname === '/setup') return handleSetup(req, res)
      if (pathname === '/account/me') return handleMe(req, res)
      if (pathname === '/account/password') return handlePassword(req, res)
      if (pathname === '/admin/login') return redirect(res, '/login')
      if (pathname === '/admin' || pathname === '/admin/') {
        if (!session(req).owner) return redirect(res, store.ownerAccount() === undefined && options.ownerVerifier !== undefined ? '/setup' : '/login')
        return sendHtml(res, 200, adminPage())
      }
      if (pathname.startsWith('/admin/api/')) return handleAdminApi(req, res, pathname.slice('/admin/api/'.length))
      const current = session(req)
      if (current.owner) {
        if (ownerLink !== undefined) return proxyOwner(req, res)
        if (!pathname.startsWith('/api/')) return redirect(res, '/admin')
      }
      const friend = current.friend
      if (friend === undefined) {
        if (pathname.startsWith('/api/')) return sendJson(res, 401, { error: { code: 'friend-login-required', message: '请先登录' } })
        const id = pathname === '/' && url.searchParams.get('previewFile')
        return redirect(res, id && /^[\w-]{1,128}$/.test(id) ? '/login?previewFile=' + encodeURIComponent(id) : '/login')
      }
      return proxy(req, res, friend, pathname)
    }
    run().catch((error: unknown) => {
      options.log?.(`friends: 请求处理失败：${error instanceof Error ? error.message : String(error)}`)
      if (!res.headersSent) sendJson(res, 500, { ok: false, message: '出了点问题，请稍后再试' })
      else res.destroy()
    })
  })
  server.on('upgrade', (req, socket, head) => proxyUpgrade(req, socket as Socket, head))

  return {
    store,
    engines,
    async listen() {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => resolve())
      })
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      purgeTrash()
      purgeTimer = setInterval(purgeTrash, 6 * 3600_000)
      purgeTimer.unref()
      // 正常朋友的引擎常驻（定时提醒要准点）。
      for (const friend of store.listFriends()) {
        if (friend.status === 'active') void startEngine(friend).catch(() => undefined)
      }
      return { port }
    },
    async close() {
      if (closed) return
      closed = true
      if (purgeTimer !== undefined) clearInterval(purgeTimer)
      await engines.stopAll()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      store.close()
    },
  }
}

export { escapeHtml }
