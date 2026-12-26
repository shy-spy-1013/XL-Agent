import { request } from 'node:http'

export class OwnerEngineLink {
  private cookie: string | undefined
  private pending: Promise<string> | undefined
  /** 登录失败后的冷却截止时刻：防口令配错时每个请求都去撞主引擎登录（触发其失败锁定）。 */
  private coolUntil = 0

  readonly port: number
  private readonly passcode: string
  private readonly log: ((line: string) => void) | undefined

  constructor(port: number, passcode: string, log?: (line: string) => void) {
    this.port = port
    this.passcode = passcode
    this.log = log
  }

  /** 当前可用的主引擎 Cookie（没有就登录一次）。 */
  async ensure(): Promise<string> {
    if (this.cookie !== undefined) return this.cookie
    if (Date.now() < this.coolUntil) throw new Error('主引擎登录冷却中')
    this.pending ??= this.login().catch((error: unknown) => {
      this.coolUntil = Date.now() + 30_000
      throw error
    }).finally(() => {
      this.pending = undefined
    })
    return this.pending
  }

  invalidate(): void {
    this.cookie = undefined
  }

  private login(): Promise<string> {
    const origin = `http://127.0.0.1:${String(this.port)}`
    const body = JSON.stringify({ passcode: this.passcode })
    return new Promise<string>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1',
        port: this.port,
        method: 'POST',
        path: '/api/auth/login',
        headers: { host: `127.0.0.1:${String(this.port)}`, origin, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
      }, (res) => {
        res.resume()
        const raw = res.headers['set-cookie']
        const first = Array.isArray(raw) ? raw[0] : raw
        const pair = first?.split(';')[0]
        if (res.statusCode !== 200 || pair === undefined || !pair.includes('=')) {
          this.log?.(`owner-engine: login failed (status ${String(res.statusCode)})`)
          reject(new Error('主引擎登录失败'))
          return
        }
        this.cookie = pair
        resolve(pair)
      })
      req.on('error', (error) => {
        this.log?.(`owner-engine: unreachable: ${error.message}`)
        reject(error)
      })
      req.end(body)
    })
  }
}
