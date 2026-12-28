import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EngineManager } from '../../apps/friends/src/engines.ts'

const root = join(import.meta.dirname, '..', '..')
let manager: EngineManager | undefined
let directory: string | undefined
afterEach(async () => {
  await manager?.stopAll()
  manager = undefined
  if (directory) rmSync(directory, { recursive: true, force: true })
  directory = undefined
})

async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  server.close()
  await once(server, 'close')
  if (!address || typeof address === 'string') throw new Error('no port')
  return address.port
}

function start(scenario: string) {
  directory = mkdtempSync(join(tmpdir(), 'gateway-login-'))
  const file = join(directory, 'local.mjs')
  if (scenario !== 'live') writeFileSync(file, `
    import { createServer } from 'node:http'
    const port = Number(process.argv[2])
    const scenario = process.argv[3]
    const marker = 'sample-private-detail'
    const server = createServer((req, res) => {
      const query = new URL(req.url, 'http://localhost').searchParams
      const via = query.get('token') === marker ? 'channel' : 'output'
      res.writeHead(scenario === 'wrong-status' ? 200 : 303, {
        'set-cookie': 'local=' + via + '; Path=/; HttpOnly', location: './',
      })
      res.end()
    })
    server.listen(port, '127.0.0.1', () => {
      const url = 'http://127.0.0.1:' + port + '/?token='
      console.log(url + 'output')
      console.error('discard-me friend-mode: ' + marker)
      process.stderr.write('friend-mode: quota token=' + marker.slice(0, 6))
      console.error(marker.slice(6) + ' Bearer bearer-value sk-private-value pk-public-value Cookie: a=first-value; b=second-value')
      console.error('unrelated diagnostic')
      if (process.env.LOCAL_STARTUP_LOGIN !== 'browser') return
      if (!process.send || scenario === 'stdout-only') return
      const send = value => process.send({ type: 'local-login', audience: 'browser', url: value })
      send('http://127.0.0.1:' + (port + 1) + '/?token=' + marker)
      if (scenario === 'wrong-port') return
      if (scenario === 'fixed') return send('http://127.0.0.1:' + port + '/login')
      send(url + marker)
      send(url + 'extra')
    })
    process.on('SIGTERM', () => server.close(() => process.exit(0)))
  `)
  const lines: string[] = []
  const engines = new EngineManager({
    dataDir: directory, startTimeoutMs: scenario === 'live' ? 45_000 : 1500,
    launch: {
      command: process.execPath,
      args: (port) => scenario === 'live'
        ? [join(root, 'apps/xiaoling/src/main.ts'), '--port', String(port)]
        : [file, String(port), scenario],
      env: () => ({ DEEPSEEK_API_KEY: 'sample-private-detail' }),
    },
    extraEnv: () => ({ LOCAL_STARTUP_LOGIN: 'probe' }),
    log: (line) => lines.push(line),
  })
  manager = engines
  return { engines, lines }
}

describe('managed engine login', () => {
  it('accepts exactly the channel message for the assigned port and ignores stdout', async () => {
    const { engines, lines } = start('valid')
    const port = await freePort()
    await engines.ensure('one', port, 'One')
    expect(engines.target('one')?.cookie === 'local=channel').toBe(true)
    await expect.poll(() => lines).toEqual([
      'friends[one]: friend-mode: quota token=*** Bearer *** sk-*** pk-*** Cookie: ***',
    ])
    expect(lines.join('\n')).not.toMatch(/discard-me|unrelated diagnostic|sample-private-detail|bearer-value|private-value|public-value|first-value|second-value|token=output/u)
  }, 20_000)

  it.each(['wrong-port', 'stdout-only', 'fixed', 'wrong-status'])('fails closed on %s without recording credentials', async (scenario) => {
    const { engines, lines } = start(scenario)
    await expect(engines.ensure('one', await freePort(), 'One')).rejects.toThrow()
    expect(engines.target('one')).toBeUndefined()
    expect(lines.join('').includes('sample-private-detail')).toBe(false)
  }, 20_000)

  it('keeps independent child cookies and forgets a stopped engine without affecting the other', async () => {
    const { engines, lines } = start('live')
    const port = await freePort()
    await engines.ensure('one', port, 'One')
    const otherPort = await freePort()
    await engines.ensure('two', otherPort, 'Two')
    const first = engines.target('one')
    const second = engines.target('two')
    if (!first || !second) throw new Error('missing child session')
    expect(first.cookie === second.cookie).toBe(false)
    expect(first.port).toBe(port)
    expect(second.port).toBe(otherPort)
    expect(Boolean(await engines.status('one'))).toBe(true)
    expect(Boolean(await engines.status('two'))).toBe(true)
    await engines.stop('one')
    expect(engines.target('one')).toBeUndefined()
    expect(engines.target('two')?.cookie === second.cookie).toBe(true)
    expect([first.cookie, second.cookie, 'sample-private-detail', '?token='].some((item) => lines.join('').includes(item))).toBe(false)
  }, 115_000)
})
