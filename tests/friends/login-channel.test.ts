import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readStartupLogin, waitForStartupLogin } from '../../packages/core-services/web-auth/src/startup.ts'

const origin = 'http://127.0.0.1:3012'
const browser = { type: 'local-login', audience: 'browser', url: origin + '/?token=sample' }
const child = () => Object.assign(new EventEmitter(), {
  connected: true, exitCode: null, signalCode: null,
}) as ChildProcess

afterEach(() => { vi.useRealTimers() })

describe('private login protocol', () => {
  it.each([
    'https://example.org/?token=sample',
    'http://127.0.0.1:65536/?token=sample',
    'http://127.0.0.1:0/?token=sample',
    origin + '/login?token=sample',
    origin + '/?token=sample&next=ignored',
    origin + '/?token=sample#fragment',
    origin + '/?token=one&token=two',
    origin + '/?token=',
    origin + '/?token=sample\n',
    origin + '/connect?token=sample',
    origin + '/path/../?token=sample',
    origin + '/?token=' + 'z'.repeat(257),
  ])('ignores a malformed or unintended endpoint %#', (url) => {
    expect(readStartupLogin({ ...browser, url }, 'browser')).toBeNull()
  })

  it('binds purpose and port to the parent request', () => {
    expect(readStartupLogin(browser, 'browser', 3012)?.port).toBe(3012)
    expect(readStartupLogin(browser, 'browser', 3013)).toBeNull()
    expect(readStartupLogin(browser, 'probe')).toBeNull()
    expect(readStartupLogin(browser.url, 'browser')).toBeNull()
    expect(readStartupLogin(null, 'browser')).toBeNull()
    expect(readStartupLogin({ ...browser, type: 'other' }, 'browser')).toBeNull()
    expect(readStartupLogin({ ...browser, url: origin + '/login' }, 'browser')?.passcode).toBe(true)
    expect(readStartupLogin({ ...browser, url: origin + '/connect?token=sample', audience: 'probe' }, 'probe')?.port).toBe(3012)
  })

  it('only settles once and detaches all startup listeners', async () => {
    const engine = child()
    const result = waitForStartupLogin(engine, 'browser', 500, 3012)
    engine.emit('message', { ...browser, audience: 'probe' })
    engine.emit('message', browser)
    engine.emit('message', { ...browser, url: origin + '/login' })
    expect((await result).passcode).toBe(false)
    expect(engine.eventNames()).toHaveLength(0)
  })

  it.each(['error', 'exit', 'timeout', 'disconnected'])('releases listeners on %s', async (phase) => {
    vi.useFakeTimers()
    const engine = child()
    if (phase === 'disconnected') Object.assign(engine, { connected: false })
    const result = waitForStartupLogin(engine, 'browser', 10)
    if (phase === 'error') engine.emit('error', new Error('private-detail'))
    if (phase === 'exit') engine.emit('exit', 1)
    if (phase === 'timeout') vi.advanceTimersByTime(10)
    await expect(result).rejects.toThrow(/登录/)
    await expect(result).rejects.not.toThrow('private-detail')
    expect(vi.getTimerCount()).toBe(0)
    expect(engine.eventNames()).toHaveLength(0)
  })
})
