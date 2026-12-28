import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runExtractPdfImagesInWorker, runParseInWorker } from '../../packages/core-services/document-reader/src/worker-runner.ts'

const start = vi.hoisted(() => vi.fn())
vi.mock('node:worker_threads', async importOriginal => ({
  ...await importOriginal<typeof import('node:worker_threads')>(),
  Worker: class {
    constructor() { return start() }
  },
}))

const request = { name: 'demo.txt', attachmentId: 'demo', bytes: Buffer.from('hello'), timeoutMs: 30 }
const open = () => Object.assign(new EventEmitter(), { terminate: vi.fn(async () => 0) })
let worker: ReturnType<typeof open>
beforeEach(() => {
  vi.useFakeTimers()
  worker = open()
  start.mockReturnValue(worker)
})
afterEach(() => {
  start.mockReset()
  vi.useRealTimers()
})

describe('解析线程退出与超时', () => {
  it('超时只终止一次，迟到的消息、异常和退出事件均不影响调用方', async () => {
    const job = expect(runParseInWorker(request)).rejects.toMatchObject({ code: 'PARSE_TIMEOUT' })
    vi.advanceTimersByTime(30)
    await job
    worker.emit('message', { ok: true, doc: {} })
    expect(() => worker.emit('error', new Error('late'))).not.toThrow()
    worker.emit('exit', 1)
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(worker.eventNames()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('创建失败与线程内失败使用同一错误类型', async () => {
    start.mockImplementationOnce(() => { throw new Error('unavailable') })
    await expect(runParseInWorker(request)).rejects.toMatchObject({ code: 'PARSE_FAILED' })
    const job = runParseInWorker(request)
    worker.emit('error', new Error('crashed'))
    await expect(job).rejects.toMatchObject({ code: 'PARSE_FAILED' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([0, 1])('提前退出且无消息时不再等待超时 · %s', async code => {
    const job = runParseInWorker(request)
    worker.emit('exit', code)
    await expect(job).rejects.toMatchObject({ code: 'PARSE_FAILED', technicalDetail: expect.stringContaining(String(code)) })
    expect(worker.terminate).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([null, {}, { ok: true, pageImages: [] }])('意外消息不能让等待永久挂起 · %#', async response => {
    const job = runParseInWorker(request)
    worker.emit('message', response)
    await expect(job).rejects.toMatchObject({ code: 'PARSE_FAILED' })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('出图结果按原样交回，清理失败不改变成功结果', async () => {
    worker.terminate.mockRejectedValueOnce(new Error('already stopped'))
    const job = runExtractPdfImagesInWorker({ ...request, pages: [1] })
    worker.emit('message', { ok: true, pageImages: [] })
    await expect(job).resolves.toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('正常失败保留解析器提供的原因，即使底层线程已同步退出', async () => {
    worker.terminate.mockImplementationOnce(() => { throw new Error('closed') })
    const job = runParseInWorker(request)
    worker.emit('message', { ok: false, code: 'PARSE_FAILED', message: '格式不匹配', technicalDetail: 'format' })
    await expect(job).rejects.toMatchObject({ userMessage: '格式不匹配', technicalDetail: 'format' })
    expect(vi.getTimerCount()).toBe(0)
  })
})
