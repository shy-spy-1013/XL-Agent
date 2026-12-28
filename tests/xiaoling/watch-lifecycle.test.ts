import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantWatchesService } from '../../packages/core-services/assistant-watches/src/index.ts'

const noon = Date.parse('2026-02-01T12:00:00+08:00')
const plan = { target: '公告', query: '开放日期', stopCondition: '已开放' }
const services: AssistantWatchesService[] = []
function open(check: ConstructorParameters<typeof AssistantWatchesService>[0]['check'], now = () => noon) {
  const notify = vi.fn(async () => {})
  const svc = new AssistantWatchesService({ dbPath: ':memory:', now, check, notify })
  services.push(svc)
  return { svc, notify }
}
afterEach(() => {
  for (const service of services.splice(0)) service.close()
  vi.restoreAllMocks()
})

describe('追踪检查中断与恢复', () => {
  it('仅写入有效的费用估计，异常数值不覆盖真实的零费用', async () => {
    const { svc } = open(async (_watch, _signal, cost) => {
      cost(0)
      cost(-1)
      cost(Number.NaN)
      cost(Infinity)
      return { outcome: 'unchanged', summary: '暂未变化' }
    })
    const { id } = svc.createWatch(plan)
    await svc.checkNow(id)
    expect(svc.history(id)).toMatchObject([{ outcome: 'unchanged', estimatedCost: 0 }])
  })

  it('重复启动只有一个轮询器，关闭后不再启动', async () => {
    vi.useFakeTimers()
    try {
      const { svc } = open(async () => ({ outcome: 'unchanged', summary: '无变化' }))
      const tick = vi.spyOn(svc, 'tick')
      svc.start()
      svc.start()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(tick).toHaveBeenCalledTimes(2)
      svc.close()
      svc.close()
      svc.start()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(tick).toHaveBeenCalledTimes(2)
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it('达到时限后回收不响应取消的检查，迟到结果不覆盖下一轮', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    let late!: (v: unknown) => void
    const check = vi.fn().mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
      .mockResolvedValue({ outcome: 'hit', summary: '已开放' })
    const { svc, notify } = open(check)
    const { id } = svc.createWatch(plan)
    const run = svc.checkNow(id)
    expect(timeout).toHaveBeenCalledWith(90000)
    deadline.abort(new Error('超时'))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(svc.history(id)).toMatchObject([{ outcome: 'error' }])
    expect(svc.get(id)).toMatchObject({ status: 'active', checkCount: 1, consecutiveFailures: 1 })
    expect((await svc.checkNow(id))?.status).toBe('resolved')
    late({ outcome: 'impossible', summary: '已过期的结论' })
    await run
    expect(svc.get(id)).toMatchObject({ status: 'resolved', checkCount: 2, consecutiveFailures: 0 })
    expect(svc.history(id).map(row => row.outcome)).toEqual(['hit', 'error'])
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('暂停、立即恢复并重新检查后，旧执行器的清理不会误删新任务', async () => {
    const finish: Array<(v: unknown) => void> = []
    const { svc, notify } = open(async () => new Promise(resolve => { finish.push(resolve) }))
    const { id } = svc.createWatch(plan)
    const previous = svc.checkNow(id)
    svc.update(id, 'pause')
    svc.update(id, 'resume')
    const current = svc.checkNow(id)
    expect(finish).toHaveLength(2)
    finish[0]!({ outcome: 'hit', summary: '过期' })
    await previous
    await svc.checkNow(id)
    expect(finish).toHaveLength(2)
    finish[1]!({ outcome: 'unchanged', summary: '最新' })
    await current
    expect(svc.history(id)).toMatchObject([{ outcome: 'unchanged', summary: '最新' }])
    expect(svc.get(id)?.checkCount).toBe(2)
    expect(notify).not.toHaveBeenCalled()
  })

  it.each(['pause', 'cancel', 'delete'] as const)('%s 后无需等外部执行器返回，且不追加历史', async action => {
    const { svc, notify } = open(async () => new Promise(() => {}))
    const { id } = svc.createWatch(plan)
    let settled = false
    const check = svc.checkNow(id).finally(() => { settled = true })
    svc.update(id, action)
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(settled).toBe(true)
    await check
    expect(svc.history(id)).toEqual([])
    expect(notify).not.toHaveBeenCalled()
  })

  it('最后一次检查时限受剩余期限约束，过期只通知一次', async () => {
    let now = noon
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
    const { svc, notify } = open(async () => new Promise(() => {}), () => now)
    const w = svc.createWatch({ ...plan, days: 1 })
    now = w.expiresAt - 50
    const running = svc.checkNow(w.id)
    expect(timeout).toHaveBeenCalledWith(50)
    now += 50
    deadline.abort()
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(svc.get(w.id)?.status).toBe('expired')
    await running
    await svc.tick()
    expect(notify).toHaveBeenCalledTimes(1)
  })
})
