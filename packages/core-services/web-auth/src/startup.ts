import type { ChildProcess } from 'node:child_process'
import { closeSync, constants, openSync, writeSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { isatty } from 'node:tty'

export type LoginAudience = 'browser' | 'probe'
export interface StartupLogin {
  url: string
  port: number
  passcode: boolean
}

/** Accept only the endpoint requested by this parent. A log line is never proof of readiness. */
export function readStartupLogin(
  message: unknown,
  audience: LoginAudience,
  expectedPort?: number,
): StartupLogin | null {
  if (!message || typeof message !== 'object') return null
  const value = message as Record<string, unknown>
  if (value.type !== 'local-login' || value.audience !== audience || typeof value.url !== 'string') return null
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})(\/login|\/(?:connect)?\?token=[A-Za-z0-9_-]{1,256})$/u.exec(value.url)
  if (!match || match[0] !== value.url) return null
  const port = Number(match[1])
  if (port > 65535 || (expectedPort !== undefined && port !== expectedPort)) return null
  const passcode = match[2] === '/login'
  if (!passcode && new URL(value.url).pathname !== (audience === 'browser' ? '/' : '/connect')) return null
  return { url: value.url, port, passcode }
}

export function waitForStartupLogin(
  child: ChildProcess,
  audience: LoginAudience,
  timeoutMs: number,
  expectedPort?: number,
): Promise<StartupLogin> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail('等待本机登录入口超时'), timeoutMs)
    function clear(): void {
      clearTimeout(timer)
      child.off('message', receive)
      child.off('exit', unavailable)
      child.off('error', unavailable)
    }
    function fail(reason: string): void {
      clear()
      reject(new Error(reason))
    }
    function unavailable(): void {
      fail('本机登录通道已关闭')
    }
    function receive(message: unknown): void {
      const login = readStartupLogin(message, audience, expectedPort)
      if (!login) return
      clear()
      resolve(login)
    }
    child.on('message', receive)
    child.once('exit', unavailable)
    child.once('error', unavailable)
    // A normal child disconnects just before exit. Keep its exit status, with the timer as the upper bound.
    if (!child.connected || child.exitCode !== null || child.signalCode !== null) unavailable()
  })
}

interface LoginOptions {
  name: string
  origin: string
  passcode: boolean
  browserUrl: string
  connectUrl?: string
  phoneUrl?: string
}

/** Interactive disclosure goes to the controlling terminal only, never stdout, a log or a file. */
function interactiveLogin(options: LoginOptions): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stdout.write(options.name + '：临时登录地址已隐藏。请从本机交互终端启动，或配置固定口令。\n')
    return
  }
  process.stdout.write(options.name + '：如需临时登录地址，确认无人旁观后输入 L 并回车。回车收起，15 秒后自动隐藏。\n')
  const lines = createInterface({ input: process.stdin, terminal: false })
  let fd: number | undefined
  let timer: NodeJS.Timeout | undefined
  const hide = (): void => {
    clearTimeout(timer)
    if (fd === undefined) return
    try { writeSync(fd, '\x1b[2J\x1b[H\x1b[?1049l') } catch { /* terminal closed */ }
    try { closeSync(fd) } catch { /* terminal closed */ }
    fd = undefined
  }
  lines.on('line', (line) => {
    if (fd !== undefined) { hide(); return }
    if (line.trim().toLowerCase() !== 'l') return
    try {
      const terminal = openSync(process.platform === 'win32' ? 'CONOUT$' : '/dev/tty', constants.O_WRONLY)
      if (!isatty(terminal)) {
        closeSync(terminal)
        throw new Error('Terminal unavailable')
      }
      fd = terminal
      const content = [
        '临时登录地址仅本进程有效，请勿转发或截图。回车收起。',
        '浏览器  ' + options.browserUrl,
        ...(options.connectUrl ? ['本机探针  ' + options.connectUrl] : []),
        ...(options.phoneUrl ? ['手机  ' + options.phoneUrl] : []),
      ]
      writeSync(fd, '\x1b[?1049h\x1b[H\x1b[2J' + content.join('\n') + '\n')
      timer = setTimeout(hide, 15_000)
      timer.unref()
    } catch {
      hide()
      process.stderr.write('无法使用本机交互终端，临时地址已隐藏。\n')
    }
  })
  const close = () => {
    hide()
    process.off('exit', hide)
    process.off('SIGINT', close)
    process.off('SIGTERM', close)
    lines.close()
  }
  lines.once('close', close)
  process.once('exit', hide)
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
}

/** A parent must request a specific login and establish Node IPC. No credential fallback on error. */
export function publishStartupLogin(options: LoginOptions): void {
  const audience = process.env.LOCAL_STARTUP_LOGIN
  if (audience === 'browser' || audience === 'probe') {
    const url = options.passcode ? options.origin + '/login' : audience === 'browser' ? options.browserUrl : options.connectUrl
    const message = { type: 'local-login', audience, url }
    if (process.connected && process.send && readStartupLogin(message, audience)) {
      // Advertise readiness once the caller has installed its synchronous shutdown handlers.
      queueMicrotask(() => {
        const unavailable = () => process.stderr.write('本机登录通道已关闭。\n')
        try {
          if (!process.connected || !process.send) { unavailable(); return }
          process.send(message, (error: Error | null) => { if (error) unavailable() })
        } catch {
          unavailable()
        }
      })
      return
    }
    process.stderr.write('本机登录通道不可用，临时地址已隐藏。\n')
    return
  }
  if (!options.passcode) interactiveLogin(options)
}
