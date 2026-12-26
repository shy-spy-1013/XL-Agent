import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rmdir, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AssistantBrowserError } from './contract.ts'

export interface MachineLockOptions {
  lockPath?: string
  leaseMs?: number
  waitTimeoutMs?: number
}

type Lease = { pid: number; token: string; acquiredAt: number }
const code = (error: unknown) => (error as NodeJS.ErrnoException).code
async function readLease(path: string): Promise<Lease | undefined> {
  try {
    const record = JSON.parse(await readFile(path, 'utf8'))
    if (record && Number.isSafeInteger(record.pid) && record.pid > 0 &&
        typeof record.token === 'string' && Number.isFinite(record.acquiredAt)) return record
  } catch (error) {
    if (!(error instanceof SyntaxError) && code(error) !== 'ENOENT') throw error
  }
}

// 串行化校验与删除，防止两个等待者同时回收过期锁时误删新租约。
async function exclusive<T>(path: string, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
  const guard = path + '.guard'
  for (;;) {
    signal?.throwIfAborted()
    try { await mkdir(guard, { mode: 0o700 }); break } catch (error) {
      if (code(error) !== 'EEXIST') throw error
      const info = await stat(guard).catch(() => undefined)
      if (info && Date.now() - info.mtimeMs > 5000) await rmdir(guard).catch(() => undefined)
      await delay(20, undefined, { signal })
    }
  }
  try { return await work() } finally { await rmdir(guard) }
}

export async function acquireMachineLock(options: MachineLockOptions & { signal?: AbortSignal } = {}) {
  const path = options.lockPath ?? join(tmpdir(), 'xiaoling-browser-slot.lock')
  const leaseMs = options.leaseMs ?? 180_000
  const timeout = AbortSignal.timeout(options.waitTimeoutMs ?? 25_000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  const token = randomUUID()
  try {
    for (;;) {
      const acquired = await exclusive(path, signal, async () => {
        const old = await readLease(path)
        if (old && Date.now() - old.acquiredAt < leaseMs) {
          try { process.kill(old.pid, 0); return false } catch (error) {
            if (code(error) !== 'ESRCH') return false
          }
        }
        try { await unlink(path) } catch (error) { if (code(error) !== 'ENOENT') throw error }
        signal.throwIfAborted()
        const file = await open(path, 'wx', 0o600)
        try {
          await file.writeFile(JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }))
        } catch (error) {
          await unlink(path)
          throw error
        } finally { await file.close() }
        return true
      })
      if (acquired) break
      await delay(60, undefined, { signal })
    }
  } catch (error) {
    if (timeout.aborted) throw new AssistantBrowserError('浏览器正忙，请稍后再试。', 'busy')
    throw error
  }
  // 连续交互可能超过一次租约，持有者定期续租。
  const refresh = setInterval(() => {
    void exclusive(path, undefined, async () => {
      if ((await readLease(path))?.token !== token) return
      const file = await open(path, 'r+')
      try {
        await file.writeFile(JSON.stringify({ pid: process.pid, token, acquiredAt: Date.now() }))
      } finally { await file.close() }
    }).catch(() => undefined)
  }, Math.max(10, Math.floor(leaseMs / 3)))
  refresh.unref()
  return async () => {
    clearInterval(refresh)
    await exclusive(path, undefined, async () => {
      if ((await readLease(path))?.token === token) await unlink(path)
    })
  }
}
