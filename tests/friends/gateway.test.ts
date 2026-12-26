import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createFriendsGateway } from '../../apps/friends/src/server.ts'

it('requires owner authentication and keeps setup closed without a passcode', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'xiaoling-gateway-'))
  const gateway = createFriendsGateway({
    dataDir, basePort: 19000,
    launch: { command: process.execPath, args: () => { throw Error('unexpected launch') }, env: () => ({}) },
  })
  try {
    const { port } = await gateway.listen()
    const get = (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual' })
    expect((await get('/login')).status).toBe(200)
    expect((await get('/admin')).headers.get('location')).toBe('/login')
    expect((await get('/setup')).status).toBe(503)
  } finally {
    await gateway.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})
