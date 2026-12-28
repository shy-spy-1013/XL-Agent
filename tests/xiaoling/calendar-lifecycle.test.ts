import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantCalendarService } from '../../packages/core-services/assistant-calendar/src/index.ts'
import { download } from '../../packages/core-services/assistant-calendar/src/remote.ts'
import { ConnectorSecretVault } from '../../packages/core-services/assistant-connectors/src/secret-vault.ts'

vi.mock('../../packages/core-services/assistant-calendar/src/remote.ts', () => ({
  download: vi.fn(), writeRemote: vi.fn(),
}))

const read = vi.mocked(download)
const source = { presetId: 'ics', url: 'https://calendar.example.org/a.ics' } as const
const now = Date.UTC(2025, 5, 1, 0, 0)
const snapshot = {
  events: [{
    remoteUid: 'meeting', remoteHref: '', rawIcs: '', etag: 'first', status: 'confirmed' as const,
    title: '例会', startAt: now + 3_600_000, endAt: now + 7_200_000,
  }],
  calendarPath: '', ctag: '', syncToken: '',
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'calendar-source-'))
  const path = join(dir, 'vault')
  const vault = new ConnectorSecretVault(path, { masterKey: randomBytes(32) })
  const service = new AssistantCalendarService({
    dbPath: ':memory:', vault, schedule: {
      now: () => now, create: vi.fn(), update: vi.fn(), list: vi.fn(), remove: vi.fn(),
    },
    approvals: { proposeRemote: vi.fn() },
  })
  let closing: Promise<void> | undefined
  const close = () => closing ??= service.close()
  return { service, path, close, dispose: async () => {
    try { await close() } finally { rmSync(dir, { recursive: true, force: true }) }
  } }
}

afterEach(() => { read.mockReset() })

describe('日历订阅与同步生命周期', () => {
  it('仅测试连接时返回条数，不保存配置、文件或日程', async () => {
    const { service, path, dispose } = fixture()
    try {
      read.mockResolvedValueOnce(snapshot)
      expect(await service.testSource(source)).toEqual({ ok: true, count: 1 })
      expect(service.sources().map(s => s.id)).toEqual(['local'])
      expect(service.list()).toEqual([])
      expect(existsSync(path)).toBe(false)
    } finally { await dispose() }
  })

  it('连接失败只给可读提示，再测时不沿用旧错误', async () => {
    const { service, path, dispose } = fixture()
    try {
      read.mockRejectedValueOnce(new Error('bad response')).mockResolvedValueOnce({ ...snapshot, events: [] })
      const failure = await service.testSource(source)
      expect(failure).toMatchObject({ ok: false, message: expect.stringContaining('日历连接失败') })
      expect(JSON.stringify(failure)).not.toContain('bad response')
      expect(await service.testSource(source)).toEqual({ ok: true, count: 0 })
      expect(existsSync(path)).toBe(false)
    } finally { await dispose() }
  })

  it('无效的本地来源修改不会尝试下载', async () => {
    const { service, dispose } = fixture()
    try {
      await expect(service.testSource({ ...source, id: 'local' })).rejects.toThrow('本地来源')
      expect(read).not.toHaveBeenCalled()
    } finally { await dispose() }
  })

  it('新快照出现重复标识时保留旧版本，下一轮可以恢复', async () => {
    const { service, dispose } = fixture()
    try {
      const changed = { ...snapshot.events[0], title: '更新后的例会' }
      read.mockResolvedValueOnce(snapshot)
        .mockResolvedValueOnce({ ...snapshot, events: [changed, changed] })
        .mockResolvedValueOnce({ ...snapshot, events: [changed] })
      const link = await service.upsertSource(source)
      const before = service.list()
      expect(before).toMatchObject([{ title: '例会' }])
      expect((await service.sync(link.id)).status).toBe('error')
      expect(service.list()).toEqual(before)
      expect((await service.sync(link.id)).status).toBe('connected')
      expect(service.list()).toMatchObject([{ id: before[0].id, title: changed.title }])
    } finally { await dispose() }
  })

  it('同一来源的并发更新被拒绝，其他来源仍可独立同步', async () => {
    const { service, dispose } = fixture()
    let release!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    try {
      read.mockResolvedValue(snapshot)
      const a = await service.upsertSource(source)
      const b = await service.upsertSource({ ...source, url: 'https://calendar.example.org/b.ics' })
      read.mockImplementationOnce(async () => { await waiting; return snapshot })
      const inflight = service.sync(a.id)
      await expect(service.sync(a.id)).rejects.toThrow('正在处理')
      await expect(service.removeSource(a.id)).rejects.toThrow('正在处理')
      expect((await service.sync(b.id)).status).toBe('connected')
      release()
      expect((await inflight).status).toBe('connected')
      expect(read).toHaveBeenCalledTimes(4)
      expect(service.list().map(e => e.sourceId).sort()).toEqual([a.id, b.id].sort())
    } finally { release(); await dispose() }
  })

  it('关闭等到在途同步结束，拒绝新的同步请求', async () => {
    const { service, close, dispose } = fixture()
    let release!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    try {
      read.mockResolvedValueOnce(snapshot).mockImplementationOnce(async () => { await waiting; return snapshot })
      const link = await service.upsertSource(source)
      const inflight = service.sync(link.id)
      const finished = vi.fn()
      const stopped = close().then(finished)
      await expect(service.sync(link.id)).rejects.toThrow('正在处理')
      expect(finished).not.toHaveBeenCalled()
      release()
      expect((await inflight).status).toBe('connected')
      await stopped
      expect(finished).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledTimes(2)
    } finally { release(); await dispose() }
  })

  it('停用和删除时关闭订阅计时器，不再下载', async () => {
    const { service, dispose } = fixture()
    vi.useFakeTimers()
    try {
      read.mockResolvedValue(snapshot)
      const link = await service.upsertSource(source)
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      expect(read).toHaveBeenCalledTimes(2)
      const disabled = await service.upsertSource({ id: link.id, presetId: 'ics', enabled: false })
      expect(disabled.status).toBe('disabled')
      await vi.advanceTimersByTimeAsync(60 * 60_000)
      expect(await service.removeSource(link.id)).toEqual({ ok: true })
      expect(service.sources().map(s => s.id)).toEqual(['local'])
      expect(read).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers(); await dispose() }
  })
})
