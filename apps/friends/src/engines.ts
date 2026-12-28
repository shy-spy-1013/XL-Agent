import { spawn, type ChildProcess } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { waitForStartupLogin } from '@personal/web-auth/startup'
import { FRIEND_MODE_ENV, FRIEND_NAME_ENV, FRIEND_QUOTA_FILE, type FriendStatusResponse } from '@personal/friend-mode/contract'


export interface EngineLaunchSpec {
  /** 可执行文件（默认当前 node）。 */
  command: string
  args(port: number): string[]
  /** 额外环境变量（朋友模式 / 名字 / HOME / Key 由托管器自己注入）。 */
  env(port: number): Record<string, string>
}

export interface EngineManagerOptions {
  dataDir: string
  launch: EngineLaunchSpec
  /** 主人的模型 Key（经环境变量注入朋友引擎，不落朋友目录）。 */
  apiKey?: string
  log?(line: string): void
  /** 启动等待上限（毫秒）。 */
  startTimeoutMs?: number
  /** 每次启动前写进朋友引擎数据目录的配置文件（如模型服务商表、搜索服务商选择；不含明文 Key）。 */
  seedFiles?(): Record<string, string>
  /** 每次启动时额外注入的环境变量（如主人模型 / 搜索 Key，只经环境变量传递、不落朋友目录）。 */
  extraEnv?(): Record<string, string>
}

export type EngineState = 'stopped' | 'starting' | 'ready' | 'failed'

interface EngineEntry {
  friendId: string
  port: number
  child: ChildProcess | null
  state: EngineState
  cookie: string | null
  wanted: boolean
  restarts: number
  ready: Promise<void> | null
  displayName: string
}

export function friendHome(dataDir: string, friendId: string): string {
  return join(dataDir, 'users', friendId, 'home')
}

/** 写额度文件（引擎每次检查都现读，改额度即时生效）。 */
export function writeQuotaFile(dataDir: string, friendId: string, limits: { capCny: number | null; capTurns: number | null }): void {
  const engineDir = join(friendHome(dataDir, friendId), '.agent_engine')
  mkdirSync(engineDir, { recursive: true, mode: 0o700 })
  writeFileSync(join(engineDir, FRIEND_QUOTA_FILE), JSON.stringify({ capCny: limits.capCny, capTurns: limits.capTurns }), { mode: 0o600 })
}

function redactFriendLog(line: string): string {
  return line
    .replace(/cookie\s*:.*$/iu, 'Cookie: ***')
    .replace(/token\s*=\s*[^\s&]+/giu, 'token=***')
    .replace(/\bBearer\s+\S+/giu, 'Bearer ***')
    .replace(/\b(sk|pk)-[^\s&]+/giu, '$1-***')
}

export class EngineManager {
  private readonly entries = new Map<string, EngineEntry>()
  private readonly options: EngineManagerOptions

  constructor(options: EngineManagerOptions) {
    this.options = options
  }

  state(friendId: string): EngineState {
    return this.entries.get(friendId)?.state ?? 'stopped'
  }

  target(friendId: string): { port: number; cookie: string } | undefined {
    const entry = this.entries.get(friendId)
    if (entry === undefined || entry.state !== 'ready' || entry.cookie === null) return undefined
    return { port: entry.port, cookie: entry.cookie }
  }

  /** 确保在跑（幂等）；返回就绪 Promise。 */
  ensure(friendId: string, port: number, displayName: string): Promise<void> {
    let entry = this.entries.get(friendId)
    if (entry === undefined) {
      entry = { friendId, port, child: null, state: 'stopped', cookie: null, wanted: true, restarts: 0, ready: null, displayName }
      this.entries.set(friendId, entry)
    }
    entry.wanted = true
    entry.displayName = displayName
    if (entry.state === 'ready' && entry.ready !== null) return entry.ready
    if (entry.state === 'starting' && entry.ready !== null) return entry.ready
    entry.ready = this.start(entry)
    return entry.ready
  }

  private start(entry: EngineEntry): Promise<void> {
    entry.state = 'starting'
    entry.cookie = null
    const home = friendHome(this.options.dataDir, entry.friendId)
    mkdirSync(home, { recursive: true, mode: 0o700 })
    const engineDir = join(home, '.agent_engine')
    mkdirSync(engineDir, { recursive: true, mode: 0o700 })
    for (const [name, content] of Object.entries(this.options.seedFiles?.() ?? {})) {
      if (!/^[A-Za-z0-9._-]+$/u.test(name)) continue
      writeFileSync(join(engineDir, name), content, { mode: 0o600 })
    }
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      LANG: process.env.LANG ?? 'C.UTF-8',
      TZ: process.env.TZ ?? 'Asia/Shanghai',
      ...this.options.launch.env(entry.port),
      ...(this.options.extraEnv?.() ?? {}),
      // 额外环境变量不能覆盖账号目录和朋友身份。
      HOME: home,
      XIAOLING_HOME: engineDir,
      LOCAL_STARTUP_LOGIN: 'browser',
      [FRIEND_MODE_ENV]: '1',
      XIAOLING_CAPTURE_ACCOUNT: entry.friendId,
      [FRIEND_NAME_ENV]: entry.displayName,
      ...(this.options.apiKey === undefined ? {} : { DEEPSEEK_API_KEY: this.options.apiKey }),
    }
    const child = spawn(this.options.launch.command, this.options.launch.args(entry.port), {
      // 工作目录放朋友自己的 HOME：引擎按工作目录读 .env，不能读到主人项目目录里的配置。
      cwd: home,
      env,
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    entry.child = child
    // 先拼完整行再过滤和脱敏，避免凭据跨数据块或夹带相邻日志。
    if (child.stderr) {
      const diagnostics = createInterface({ input: child.stderr, crlfDelay: Infinity })
      diagnostics.on('line', line => {
        if (entry.child !== child || !entry.wanted || !line.startsWith('friend-mode:')) return
        this.options.log?.(`friends[${entry.friendId.slice(0, 8)}]: ${redactFriendLog(line)}`)
      })
    }
    const timeoutMs = this.options.startTimeoutMs ?? 60_000
    const current = () => entry.child === child && entry.wanted && child.exitCode === null && child.signalCode === null
    child.once('close', (code) => {
      if (entry.child !== child) return
      entry.child = null
      entry.cookie = null
      if (entry.state !== 'failed') entry.state = 'stopped'
      if (entry.wanted) {
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(entry.restarts, 5))
        entry.restarts += 1
        this.options.log?.(`friends: 引擎退出（${entry.friendId.slice(0, 8)}，code ${String(code)}），${String(delay)}ms 后重启`)
        setTimeout(() => {
          if (entry.wanted && entry.child === null) entry.ready = this.start(entry).catch(() => undefined)
        }, delay).unref()
      }
    })
    return waitForStartupLogin(child, 'browser', timeoutMs, entry.port).then(async (login) => {
      const token = new URL(login.url).searchParams.get('token')
      if (!current() || login.passcode || !token) throw new Error('引擎未提供临时登录入口')
      const cookie = await this.login(entry.port, token)
      // 退出、停用或重启后，旧请求不得给新进程写入 Cookie。
      if (!current()) throw new Error('引擎已停止')
      entry.cookie = cookie
      entry.state = 'ready'
      entry.restarts = 0
    }).catch(() => {
      if (current()) {
        entry.state = 'failed'
        child.kill('SIGTERM')
        const force = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
        }, 5000)
        force.unref()
        child.once('close', () => clearTimeout(force))
      }
      const reason = child.exitCode === null
        ? '引擎启动失败，未取得本机登录凭据'
        : `引擎进程退出（code ${String(child.exitCode)}）`
      this.options.log?.(`friends: ${entry.friendId.slice(0, 8)} ${reason}`)
      throw new Error(reason)
    })
  }

  /** 用一次性 token 换引擎浏览器 Cookie（不跟随跳转，只取 Set-Cookie）。 */
  private login(port: number, token: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1',
        port,
        path: `/?token=${token}`,
        method: 'GET',
        headers: { host: `127.0.0.1:${String(port)}` },
      }, (res) => {
        res.resume()
        const raw = res.headers['set-cookie'] ?? []
        const cookie = raw.map((line) => line.split(';')[0]).filter((part) => part !== undefined && part.length > 0).join('; ')
        if (res.statusCode !== 303 || cookie.length === 0) reject(new Error(`引擎没有返回登录 Cookie（HTTP ${String(res.statusCode)}）`))
        else resolve(cookie)
      })
      req.on('error', reject)
      req.setTimeout(10_000, () => req.destroy(new Error('引擎登录超时')))
      req.end()
    })
  }

  /** 读朋友本月用量（经引擎 `bus/friendStatus`）；不在跑 / 超时返回 undefined。 */
  async status(friendId: string): Promise<FriendStatusResponse | undefined> {
    const target = this.target(friendId)
    if (target === undefined) return undefined
    const body = JSON.stringify({ type: 'client-request', rpcId: `fg_${String(Date.now())}`, method: 'bus/friendStatus', payload: { args: {} } })
    return new Promise((resolve) => {
      const req = request({
        host: '127.0.0.1',
        port: target.port,
        path: '/api/bus/friendStatus',
        method: 'POST',
        headers: {
          host: `127.0.0.1:${String(target.port)}`,
          origin: `http://127.0.0.1:${String(target.port)}`,
          cookie: target.cookie,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      }, (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => { text += chunk })
        res.on('end', () => {
          try {
            const parsed = JSON.parse(text) as { result?: { ok?: boolean; value?: FriendStatusResponse } }
            resolve(parsed.result?.ok === true ? parsed.result.value : undefined)
          } catch {
            resolve(undefined)
          }
        })
      })
      req.on('error', () => resolve(undefined))
      req.setTimeout(2000, () => req.destroy())
      req.end(body)
    })
  }

  async stop(friendId: string): Promise<void> {
    const entry = this.entries.get(friendId)
    if (entry === undefined) return
    entry.wanted = false
    const child = entry.child
    entry.cookie = null
    entry.state = 'stopped'
    // exit 先于 stderr 关闭和 close。重复停止时不能再等已发过的 exit。
    if (child === null || child.exitCode !== null || child.signalCode !== null) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve()
      }, 10_000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
      child.kill('SIGTERM')
    })
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)))
  }
}
