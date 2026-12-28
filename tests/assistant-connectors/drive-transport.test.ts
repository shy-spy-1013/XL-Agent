import { getEventListeners } from 'node:events'
import { Agent } from 'node:http'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebDavCloudDriveTransport } from '../../packages/core-services/assistant-connectors/src/drive-client.ts'
import { MAX_DRIVE_BYTES } from '../../packages/core-services/assistant-connectors/src/contract.ts'

const dav = vi.hoisted(() => ({
  getDirectoryContents: vi.fn(), stat: vi.fn(), createReadStream: vi.fn(),
  createDirectory: vi.fn(), putFileContents: vi.fn(), moveFile: vi.fn(),
}))
const mock = vi.hoisted(() => ({ open: vi.fn(), resolve: vi.fn(), delay: vi.fn() }))
vi.mock('../../packages/core-services/assistant-connectors/node_modules/webdav', () => ({ createClient: mock.open }))
vi.mock('../../packages/core-services/assistant-connectors/src/ssrf.ts', () => ({ assertSafeExternalHost: mock.resolve }))
vi.mock('node:timers/promises', () => ({ setTimeout: mock.delay }))

const user = { email: 'drive@example.org', appPassword: 'fixture' }
const transport = new WebDavCloudDriveTransport()
const file = { type: 'file', basename: 'a.txt', filename: '/a.txt', size: 2, lastmod: 'yesterday', etag: 'first' }

beforeEach(() => {
  vi.resetAllMocks()
  mock.open.mockReturnValue(dav)
  mock.resolve.mockResolvedValue({ host: 'example.org', resolvedIp: '192.0.2.1' })
  mock.delay.mockResolvedValue(undefined)
  dav.stat.mockResolvedValue(file)
})
afterEach(() => { vi.restoreAllMocks() })

describe('网盘传输层（本地替身）', () => {
  it('列表只映射前一百项，清理重复分隔符，保留文件版本', async () => {
    dav.getDirectoryContents.mockResolvedValue(Array.from({ length: 103 }, () => file))
    const rows = await transport.listDirectory(user, 'root//docs/')
    expect(dav.getDirectoryContents).toHaveBeenCalledWith('/root/docs', { deep: false, signal: expect.any(AbortSignal) })
    expect(rows).toHaveLength(100)
    expect(rows[0]).toEqual({ type: 'file', name: 'a.txt', path: '/a.txt', modified: 'yesterday', size: 2, etag: 'first' })
  })

  it('限流重试沿用客户端，重新计算每次的中止时限', async () => {
    dav.stat.mockRejectedValueOnce({ status: 429 }).mockRejectedValueOnce({ status: 429 })
    await expect(transport.statFile(user, '/a.txt')).resolves.toMatchObject({ size: 2 })
    expect(mock.delay.mock.calls).toEqual([[1000], [2000]])
    expect(mock.open).toHaveBeenCalledOnce()
    expect(new Set(dav.stat.mock.calls.map(([, opts]) => opts.signal)).size).toBe(3)
  })

  it('持续限流只退避两次，结束后销毁全部连接池', async () => {
    const release = vi.spyOn(Agent.prototype, 'destroy')
    dav.stat.mockRejectedValue({ status: 429 })
    await expect(transport.statFile(user, '/a.txt')).rejects.toMatchObject({ status: 429 })
    expect(dav.stat).toHaveBeenCalledTimes(3)
    expect(mock.delay).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('客户端初始化异常也要回收连接池', async () => {
    const release = vi.spyOn(Agent.prototype, 'destroy')
    mock.open.mockImplementationOnce(() => { throw new Error('initialization') })
    await expect(transport.statFile(user, '/a.txt')).rejects.toThrow('initialization')
    expect(release).toHaveBeenCalledTimes(2)
  })

  it('文件不存在和无权读取分开处理，均不打开流', async () => {
    dav.stat.mockRejectedValueOnce({ status: 404 }).mockRejectedValueOnce({ status: 403 })
    await expect(transport.statFile(user, '/a.txt')).resolves.toBeNull()
    await expect(transport.downloadFile(user, '/a.txt')).rejects.toMatchObject({ status: 403 })
    expect(mock.delay).not.toHaveBeenCalled()
    expect(dav.createReadStream).not.toHaveBeenCalled()
  })

  it('读取完毕会拼合所有块并移除取消监听', async () => {
    dav.createReadStream.mockReturnValue(Readable.from([Buffer.from('a'), Buffer.from('b')]))
    await expect(transport.downloadFile(user, 'a.txt')).resolves.toEqual(Buffer.from('ab'))
    const [path, options] = dav.createReadStream.mock.calls[0]!
    expect(path).toBe('/a.txt')
    expect(getEventListeners(options.signal, 'abort')).toHaveLength(0)
  })

  it('实际内容超出预检大小上限时立刻停止读取', async () => {
    const chunk = Buffer.alloc(1024 * 1024)
    const stream = Readable.from(Array(MAX_DRIVE_BYTES / chunk.length + 1).fill(chunk))
    dav.createReadStream.mockReturnValue(stream)
    await expect(transport.downloadFile(user, '/a.txt')).rejects.toThrow('20MB')
    expect(stream.destroyed).toBe(true)
  })

  it('下载时中止会销毁流，不重试也不遗留监听', async () => {
    const controller = new AbortController()
    const stream = new Readable({ read() { controller.abort() } })
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    dav.createReadStream.mockReturnValue(stream)
    await expect(transport.downloadFile(user, 'a.txt')).rejects.toThrow('超时')
    expect(stream.destroyed).toBe(true)
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    expect(dav.createReadStream).toHaveBeenCalledOnce()
  })

  it('根目录免请求，层级目录碰到并发创建时复核目录类型', async () => {
    await transport.ensureDirectory(user, '/')
    expect(mock.open).not.toHaveBeenCalled()
    dav.stat.mockResolvedValueOnce({ type: 'directory' }).mockRejectedValueOnce({ status: 409 })
      .mockResolvedValueOnce({ type: 'directory' })
    dav.createDirectory.mockRejectedValueOnce({ status: 405 })
    await transport.ensureDirectory(user, 'root/docs')
    expect(dav.stat.mock.calls.map(([path]) => path)).toEqual(['/root', '/root/docs', '/root/docs'])
    expect(dav.createDirectory).toHaveBeenCalledWith('/root/docs', expect.objectContaining({ recursive: false }))
  })

  it('写入冲突保持原文件，移动时传递强版本或修改时间', async () => {
    dav.putFileContents.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await expect(transport.putFile(user, 'a.txt', 'a')).rejects.toMatchObject({ status: 412 })
    await transport.putFile(user, 'b.txt', Uint8Array.of(1))
    expect(dav.putFileContents).toHaveBeenCalledWith('/b.txt', Buffer.of(1), expect.objectContaining({ overwrite: false }))
    await transport.moveFile(user, 'a.txt', 'c.txt', { expectedEtag: 'first' })
    await transport.moveFile(user, 'b.txt', 'd.txt', { expectedEtag: 'W/"tag"', expectedModified: 'yesterday' })
    expect(dav.moveFile.mock.calls.map(([, , opts]) => [opts.overwrite, opts.headers])).toEqual([
      [false, { 'If-Match': '"first"' }], [false, { 'If-Unmodified-Since': 'yesterday' }],
    ])
  })
})
