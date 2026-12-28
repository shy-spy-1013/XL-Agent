import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { XiaolingRuntime, type XiaolingRuntimeOptions } from '../../apps/xiaoling/src/runtime.ts'

const cleanup: Array<() => void> = []
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
})

function localProbe() {
  const dir = mkdtempSync(join(tmpdir(), 'health-test-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const resolveModelInfo = vi.fn()
  const fetch = vi.fn()
  const llm = { resolveModelInfo, listProviders: () => [{ id: 'stub' }] }
  const pick = () => ({ provider: 'stub', model: 'local' })
  let now = 10
  const runtime = new XiaolingRuntime({
    ctx: { get: (name: string) => name === 'llm' ? llm : undefined },
    store: {} as XiaolingRuntimeOptions['store'],
    domain: {} as XiaolingRuntimeOptions['domain'],
    modelProvidersPath: join(dir, 'providers.json'), visionCacheDir: join(dir, 'cache'),
    defaultModel: pick, now: () => now, healthProbe: { fetch },
  })
  cleanup.push(() => runtime.dispose())
  return {
    fetch, resolveModelInfo,
    probe: () => runtime.modelHealth({ ...pick(), providers: {}, network: false }),
    advance: (ms: number) => { now += ms },
  }
}

describe('本地模型检查只按实际错误事实判断', () => {
  it.each([
    [{ status: 429, code: 'quota_exhausted' }, 'RED', '额度耗尽'],
    [{ status: 429, message: '额度已耗尽' }, 'RED', '额度耗尽'],
    [{ status: 429, code: 'rate_limited' }, 'YELLOW', '临时限流'],
    [{ status: 429 }, 'YELLOW', '临时限流'],
    [{ status: 404 }, 'RED', '模型不存在'],
    [{ status: 503 }, 'YELLOW', '服务端错误'],
    [new Error('timed out'), 'YELLOW', '超时'],
    ['unknown model', 'RED', '模型不存在'],
  ] as const)('区分限流、额度、模型选择和上游暂时故障 · %#', async (problem, light, detail) => {
    const h = localProbe()
    h.resolveModelInfo.mockRejectedValueOnce(problem)
    const result = await h.probe()
    expect(result.light).toBe(light)
    expect(result.reason).toContain(detail)
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.resolveModelInfo).toHaveBeenCalledOnce()
  })

  it.each([null, undefined, Object.create(null)])('无标准错误对象也要返回检查结果 · %#', async value => {
    const h = localProbe()
    h.resolveModelInfo.mockRejectedValueOnce(value)
    const result = await h.probe()
    expect(result).toMatchObject({ light: 'YELLOW', latencyMs: 0 })
    expect(result.reason).not.toMatch(/(?:undefined|null|\[object Object\])/)
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it.each([[999, 'GREEN'], [1000, 'YELLOW']] as const)('按实际耗时标记本地就绪 · %i', async (delay, light) => {
    const h = localProbe()
    h.resolveModelInfo.mockImplementationOnce(async () => h.advance(delay))
    expect(await h.probe()).toMatchObject({ light, latencyMs: delay })
    expect(h.fetch).not.toHaveBeenCalled()
  })
})
