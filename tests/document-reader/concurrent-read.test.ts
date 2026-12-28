import { createHash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DocumentReaderService, FlashVisionProxyService, parseDocumentBytes, runWithTimeoutGuard,
  type AttachmentFileStorageSeam, type ParseInWorkerFn,
} from '../../packages/core-services/document-reader/src/index.ts'
import { makeDocxBuffer } from './fixtures.ts'

const dirs: string[] = []
function freshDir() {
  const path = mkdtempSync(join(tmpdir(), 'doc-concurrency-'))
  dirs.push(path)
  return path
}
afterEach(() => {
  vi.useRealTimers()
  for (const path of dirs.splice(0)) rmSync(path, { recursive: true, force: true })
})

const text = Buffer.from('concurrent document')
const id = (data: Uint8Array) => 'sha256:' + createHash('sha256').update(data).digest('hex')
const ref = { attachmentId: id(text), name: 'note.txt', bytes: text.length }
function fixture(parse: ParseInWorkerFn = parseDocumentBytes) {
  const parseInWorker = vi.fn(parse)
  const read = vi.fn()
  const save = vi.fn()
  const storage: AttachmentFileStorageSeam = {
    async saveFile({ data, name }) {
      save()
      return { attachmentId: id(data), name: name!, bytes: data.byteLength }
    },
    async *readFileStream() {
      read()
      yield text
    },
  }
  const reader = new DocumentReaderService({ cacheDir: freshDir(), attachments: storage, parseInWorker })
  return { reader, read, save, parseInWorker }
}
const parallel = <T>(fn: () => Promise<T>) => Promise.all(Array.from({ length: 16 }, fn))

describe('同一实例内的重复附件请求', () => {
  it('并发上传逐份登记原件，只执行一次解析', async () => {
    const { reader, save, parseInWorker } = fixture()
    const docs = await parallel(() => reader.admitAndParseFile({ name: ref.name, bytes: text }))
    expect(save).toHaveBeenCalledTimes(16)
    expect(parseInWorker).toHaveBeenCalledOnce()
    expect(docs.every(d => d.name === ref.name && d.attachmentId === ref.attachmentId)).toBe(true)
    expect((await reader.getParsedDocument({ ...ref, name: 'renamed.txt' })).name).toBe('renamed.txt')
  })

  it('冷缓存下的并行读取只重建一次，不同实例各自读取', async () => {
    const a = fixture(), b = fixture()
    await Promise.all([a, b].map(({ reader }) => parallel(() => reader.getParsedDocument(ref))))
    for (const { read, parseInWorker } of [a, b]) {
      expect(read).toHaveBeenCalledOnce()
      expect(parseInWorker).toHaveBeenCalledOnce()
    }
  })

  it('同一组读取失败后释放占位，后续可以重新解析', async () => {
    const { reader, parseInWorker } = fixture()
    parseInWorker.mockRejectedValueOnce(new Error('worker stopped'))
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => reader.getParsedDocument(ref)))
    expect(results.every(r => r.status === 'rejected')).toBe(true)
    expect(parseInWorker).toHaveBeenCalledOnce()
    expect((await reader.getParsedDocument(ref)).kind).toBe('text')
    expect(parseInWorker).toHaveBeenCalledTimes(2)
  })

  it('相同字节以文档和压缩包两种方式上传，按各自格式解释', async () => {
    const { reader } = fixture()
    const bytes = makeDocxBuffer({ sections: [{ paragraphs: ['正文'] }] })
    const word = await reader.admitAndParseFile({ name: 'one.docx', bytes })
    const archive = await reader.admitAndParseFile({ name: 'one.zip', bytes })
    expect(archive.attachmentId).toBe(word.attachmentId)
    expect([word.kind, archive.kind]).toEqual(['docx', 'zip'])
  })

  it('解析器同步抛错也立刻清理计时器', async () => {
    vi.useFakeTimers()
    await expect(runWithTimeoutGuard(() => { throw new Error('未启动') }, 60000)).rejects.toThrow('未启动')
    expect(vi.getTimerCount()).toBe(0)
  })
})

const image = { attachmentId: id(Buffer.from('image')), mediaType: 'image/png', name: 'photo.png', bytes: 5, width: 1, height: 1 } as const
const messages = [{ role: 'user', content: [{ type: 'image', attachment: image }] }]
const request = { messages, sessionId: 's', turnKey: '1' }

describe('图片代读请求合并', () => {
  it('不同会话或轮次各自调用，先返回的一组不能拿走另一组的通知', async () => {
    const pending: Array<(text: string) => void> = []
    const proxy = new FlashVisionProxyService({
      cacheDir: freshDir(), isAvailable: () => true,
      transcribeImage: () => new Promise<string>(resolve => { pending.push(resolve) }),
    })
    const groups = [request, { ...request, turnKey: '2' }, { ...request, sessionId: 'other' }]
      .map(row => proxy.projectMessagesForNonVisionModel(row))
    await vi.waitFor(() => expect(pending).toHaveLength(3))
    for (const finish of pending) finish('并行转写')
    const results = await Promise.all(groups)
    expect(results.map(r => r.newlyProxiedCount)).toEqual([1, 1, 1])
  })

  it('同轮独立取消互不牵连，忽略中止的上游也不能阻塞调用者', async () => {
    const left = new AbortController()
    const right = new AbortController()
    const pending = new Map<AbortSignal, (text: string) => void>()
    const proxy = new FlashVisionProxyService({
      cacheDir: freshDir(), isAvailable: () => true,
      transcribeImage: ({ signal }) => new Promise<string>(resolve => { pending.set(signal!, resolve) }),
    })
    const result = vi.fn()
    const stopped = parallel(() => proxy.projectMessagesForNonVisionModel({ ...request, signal: left.signal })).then(result)
    const live = proxy.projectMessagesForNonVisionModel({ ...request, signal: right.signal })
    await vi.waitFor(() => expect(pending.size).toBe(2))
    left.abort()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(result).toHaveBeenCalledOnce()
    expect(result.mock.calls[0]![0].every((row: { newlyProxiedCount: number }) => !row.newlyProxiedCount)).toBe(true)
    pending.get(right.signal)!('当前结果')
    expect((await live).newlyProxiedCount).toBe(1)
    pending.get(left.signal)!('迟到结果')
    await stopped
    for (const controller of [left, right]) expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
    const warm = await proxy.projectMessagesForNonVisionModel({ ...request, turnKey: '2' })
    expect(JSON.stringify(warm.messages)).toContain('当前结果')
  })

  it('同一轮的并发投影仅调用一次，通知一次，后续读取命中持久缓存', async () => {
    const transcribeImage = vi.fn(async () => '转写文本')
    const options = { cacheDir: freshDir(), isAvailable: () => true, transcribeImage }
    const proxy = new FlashVisionProxyService(options)
    const rows = await parallel(() => proxy.projectMessagesForNonVisionModel(request))
    expect(transcribeImage).toHaveBeenCalledOnce()
    expect(rows.reduce((sum, row) => sum + row.newlyProxiedCount, 0)).toBe(1)
    expect(rows.every(row => JSON.stringify(row.messages).includes('转写文本'))).toBe(true)
    const warm = await new FlashVisionProxyService(options).projectMessagesForNonVisionModel({ ...request, turnKey: '2' })
    expect(JSON.stringify(warm.messages)).toContain('转写文本')
    expect(transcribeImage).toHaveBeenCalledOnce()
  })

  it('失败只在本组降级，下一次允许重试', async () => {
    const transcribeImage = vi.fn(async () => '重试结果').mockRejectedValueOnce(new Error('暂时不可用'))
    const proxy = new FlashVisionProxyService({ cacheDir: freshDir(), isAvailable: () => true, transcribeImage })
    const first = await parallel(() => proxy.projectMessagesForNonVisionModel(request))
    expect(first.every(r => r.newlyProxiedCount === 0)).toBe(true)
    expect(transcribeImage).toHaveBeenCalledOnce()
    expect((await proxy.projectMessagesForNonVisionModel(request)).newlyProxiedCount).toBe(1)
    expect(transcribeImage).toHaveBeenCalledTimes(2)
  })

  it('已取消的请求不触发转写，不占用本轮唯一的通知', async () => {
    const transcribeImage = vi.fn(async () => '正常')
    const proxy = new FlashVisionProxyService({ cacheDir: freshDir(), isAvailable: () => true, transcribeImage })
    const stopped = await proxy.projectMessagesForNonVisionModel({ ...request, signal: AbortSignal.abort() })
    expect(stopped.newlyProxiedCount).toBe(0)
    expect(transcribeImage).not.toHaveBeenCalled()
    expect((await proxy.projectMessagesForNonVisionModel(request)).newlyProxiedCount).toBe(1)
  })
})

it('图片缓存目录不可写时保留本次转写，后续请求仍能重建', async () => {
  const cacheDir = join(freshDir(), 'cache')
  writeFileSync(cacheDir, 'occupied')
  const transcribeImage = vi.fn(async () => '可读文本')
  const options = { cacheDir, isAvailable: () => true, transcribeImage }
  const result = await new FlashVisionProxyService(options).projectMessagesForNonVisionModel(request)
  expect(JSON.stringify(result.messages)).toContain('可读文本')
  expect(result.newlyProxiedCount).toBe(1)
  rmSync(cacheDir)
  for (const turnKey of ['next', 'warm']) {
    const next = await new FlashVisionProxyService(options).projectMessagesForNonVisionModel({ ...request, turnKey })
    expect(JSON.stringify(next.messages)).toContain('可读文本')
  }
  expect(transcribeImage).toHaveBeenCalledTimes(2)
})
