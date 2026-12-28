import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEventListeners } from 'node:events'
import { executeExternalWebSearch, type ExternalSearchInput } from '../../packages/core-services/web-search-provider/src/providers.ts'

const providers = ['bocha', 'tavily', 'deepseek'] as const
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })
function search(provider: ExternalSearchInput['provider'], fetchImpl: typeof fetch, options: Partial<ExternalSearchInput> = {}) {
  return executeExternalWebSearch({ provider, query: '测试查询', apiKey: 'sample', timeoutMs: 100, fetchImpl, ...options })
}
async function expectDeadline(request: Promise<unknown>) {
  const outcome = vi.fn()
  void request.then(() => outcome('resolved'), e => outcome(e.code))
  await vi.advanceTimersByTimeAsync(99)
  expect(outcome).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(outcome).toHaveBeenCalledWith('search/timeout')
  expect(vi.getTimerCount()).toBe(0)
}

describe.each(providers)('搜索请求与响应边界 · %s', provider => {
  it('调用前已取消时不发送请求', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ results: [] }))
    await expect(search(provider, fetchImpl, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'search/network-error' })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('传输实现未响应中止时仍按期结束，迟到响应释放正文', async () => {
    let finish!: (response: Response) => void
    const cancel = vi.fn()
    const request = search(provider, () => new Promise<Response>(resolve => { finish = resolve }))
    await expectDeadline(request)
    finish(new Response(new ReadableStream({ cancel })))
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('收到头部后正文停滞，超时时取消流并解除外部监听', async () => {
    const stop = new AbortController()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({ cancel })
    await expectDeadline(search(provider, async () => new Response(body), { signal: stop.signal }))
    expect(cancel).toHaveBeenCalledOnce()
    expect(body.locked).toBe(false)
    expect(getEventListeners(stop.signal, 'abort')).toHaveLength(0)
  })

  it('兼容传输层仅提供文本读取方法时，正文超时同样生效', async () => {
    const response = new Response(null)
    vi.spyOn(response, 'text').mockImplementation(() => new Promise<string>(() => {}))
    await expectDeadline(search(provider, async () => response))
  })

  it('重定向响应的清理迟迟不完成，也不会挂起请求', async () => {
    const body = new ReadableStream({ cancel: () => new Promise<void>(() => {}) })
    const result = search(provider, async () => new Response(body, { status: 302 }))
    await expect(result).rejects.toMatchObject({ code: 'search/unexpected-redirect' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('无效的 JSON 根类型返回受控错误', async () => {
    for (const value of [null, false, 'text', 1]) {
      await expect(search(provider, async () => Response.json(value))).rejects.toMatchObject({ code: 'search/invalid-json' })
    }
  })

  it('字节上限允许精确相等，超出一个字节即中止', async () => {
    const data = JSON.stringify({ results: [], message: '中文' })
    const bytes = Buffer.byteLength(data)
    await expect(search(provider, async () => new Response(data), { maxResponseBytes: bytes })).resolves.toMatchObject({ results: [] })
    await expect(search(provider, async () => new Response(data), { maxResponseBytes: bytes - 1 })).rejects.toMatchObject({ code: 'search/response-too-large' })
  })
})

it('搜索超时后取消迟到正文失败，仍保留原超时且无异步拒绝外溢', async () => {
  let finish!: (response: Response) => void
  const cancel = vi.fn(async () => { throw new Error('read closed') })
  const request = search('tavily', () => new Promise<Response>(resolve => { finish = resolve }))
  await expectDeadline(request)
  finish(new Response(new ReadableStream({ cancel })))
  await vi.advanceTimersByTimeAsync(0)
  expect(cancel).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('重定向响应释放失败仍报告原重定向错误', async () => {
  const cancel = vi.fn(async () => { throw new Error('read closed') })
  const body = new ReadableStream({ cancel })
  const run = search('tavily', async () => new Response(body, { status: 302 }))
  await expect(run).rejects.toMatchObject({ code: 'search/unexpected-redirect' })
  await vi.advanceTimersByTimeAsync(0)
  expect(cancel).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})
