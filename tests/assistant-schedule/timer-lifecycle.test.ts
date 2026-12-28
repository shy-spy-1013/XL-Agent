import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AssistantScheduleService, formatHhMm, type AssistantScheduleServiceOptions,
} from '../../packages/core-services/assistant-schedule/src/index.ts'
import {
  EngineStore, insertAssistantScheduleFire, listAssistantScheduleFires, updateAssistantSchedule,
} from '../../packages/core-services/persistence/src/index.ts'

const now = Date.parse('2026-05-01T15:59:00Z')
const at = now + 60_000
const once = { kind: 'ai_task', title: '汇总', body: '列出要点', rule: { repeat: 'once', at } } as const
const cleanup: Array<() => void> = []
function fixture(options: Partial<AssistantScheduleServiceOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'timer-lifecycle-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  const store = new EngineStore({ dbPath: join(home, 'schedules.db'), artifactsDir: join(home, 'artifacts') })
  cleanup.push(() => store.close())
  const deliver = vi.fn(async () => ({ status: 'enqueued' as const, taskId: 'task' }))
  const service = new AssistantScheduleService({
    store, now: Date.now, tickIntervalMs: 1000, createResultSession: async () => 'result',
    deliverAiTask: deliver, ...options,
  })
  cleanup.push(() => service.stop())
  return { store, service, deliver }
}

beforeEach(() => { vi.useFakeTimers({ now }) })
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('定时任务的启动、恢复与停止', () => {
  it('北京时间跨日触发一次，重复启动或停止没有多余定时器', async () => {
    const { service, deliver } = fixture()
    await service.create(once)
    expect([formatHhMm(now), formatHhMm(at)]).toEqual(['23:59', '00:00'])
    service.start()
    service.start()
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(59_999)
    expect(deliver).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(deliver).toHaveBeenCalledOnce()
    service.stop()
    service.stop()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('停机前未完成的恢复不能在下一次启动后额外触发扫描', async () => {
    const { service } = fixture()
    let finish!: () => void
    vi.spyOn(service, 'recoverPendingDispatches').mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const tick = vi.spyOn(service, 'tick')
    service.start()
    service.stop()
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledOnce()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(tick).toHaveBeenCalledOnce()
  })

  it('核对回执期间停机，不发新任务，保留待恢复项供下次处理', async () => {
    let finish!: (value: { state: 'missing' }) => void
    const inspection = new Promise<{ state: 'missing' }>(resolve => { finish = resolve })
    const { store, service, deliver } = fixture({ inspectDispatch: () => inspection })
    const row = await service.create(once)
    insertAssistantScheduleFire(store, { scheduleId: row.id, occurrenceAt: at, dueAt: at, firedAt: at, status: 'pending_dispatch' })
    updateAssistantSchedule(store, row.id, { nextAt: null, lastFireAt: at, lastResult: 'pending_dispatch', status: 'done' }, at)
    vi.setSystemTime(at)
    service.start()
    service.stop()
    finish({ state: 'missing' })
    await vi.advanceTimersByTimeAsync(0)
    expect(deliver).not.toHaveBeenCalled()
    expect(listAssistantScheduleFires(store, row.id)[0]?.status).toBe('pending_dispatch')
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(deliver).toHaveBeenCalledOnce()
    expect(listAssistantScheduleFires(store, row.id)[0]?.status).toBe('enqueued')
  })

  it('一次派发被阻塞时，定时与并发手动检查共用同一轮', async () => {
    let done!: () => void
    const hold = new Promise<void>(resolve => { done = resolve })
    const send = vi.fn(() => hold)
    const { service } = fixture({ deliverAiTask: send })
    await service.create(once)
    vi.setSystemTime(at)
    service.start()
    const a = service.tick()
    const b = service.tick()
    expect(b).toBe(a)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(send).toHaveBeenCalledOnce()
    done()
    expect((await a).fired).toHaveLength(1)
    expect((await service.tick()).fired).toHaveLength(0)
  })

  it('派发前停止保留待办记录，下一次恢复只派发一回', async () => {
    const { service, store, deliver } = fixture()
    const row = await service.create(once)
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(at)
    const running = service.tick()
    service.stop()
    await running
    expect(deliver).not.toHaveBeenCalled()
    expect(listAssistantScheduleFires(store, row.id)[0]?.status).toBe('pending_dispatch')
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(deliver).toHaveBeenCalledOnce()
  })

  it('派发后停机仍核销已送达项，剩余项留给下次启动', async () => {
    let done!: () => void
    const hold = new Promise<void>(resolve => { done = resolve })
    const send = vi.fn(() => hold)
    const { service } = fixture({ deliverAiTask: send })
    await service.create(once)
    await service.create({ ...once, title: '清单' })
    vi.setSystemTime(at)
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledOnce()
    service.stop()
    done()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledOnce()
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('派发前重启，旧的会话创建结果与恢复流程只产生一次投递', async () => {
    let finish!: (id: string) => void
    const wait = new Promise<string>(resolve => { finish = resolve })
    const create = vi.fn(() => wait).mockResolvedValueOnce('first')
    const { service, store, deliver } = fixture({ createResultSession: create })
    const item = await service.create(once)
    updateAssistantSchedule(store, item.id, { resultSessionId: null }, now)
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(at)
    const task = service.tick()
    expect(create).toHaveBeenCalledTimes(2)
    service.stop()
    service.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(deliver).not.toHaveBeenCalled()
    finish('recovered')
    await task
    await vi.advanceTimersByTimeAsync(0)
    expect(deliver).toHaveBeenCalledOnce()
    expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'recovered' }))
    expect(listAssistantScheduleFires(store, item.id)).toMatchObject([{ status: 'enqueued' }])
  })

  it('手动扫描期间停止，不继续触发第二项，显式下一轮可以再扫', async () => {
    const { service, deliver } = fixture()
    await service.create(once)
    await service.create({ ...once, title: '另一项' })
    vi.setSystemTime(at)
    const first = service.tick()
    service.stop()
    await first
    expect(deliver).not.toHaveBeenCalled()
    await service.recoverPendingDispatches()
    await service.tick()
    expect(deliver).toHaveBeenCalledTimes(2)
  })

  it('提醒通知或删除回调异步失败，诊断失败也不能影响另一条提醒', async () => {
    const fail = vi.fn(async () => { throw new Error('通知未完成') })
    const onError = vi.fn(() => { throw new Error('诊断不可用') })
    const { service } = fixture({ onFired: fail, onRemoved: fail, onError })
    const first = await service.create({ ...once, kind: 'reminder' })
    await service.create({ ...once, kind: 'reminder', title: '另一条' })
    vi.setSystemTime(at)
    expect((await service.tick()).fired).toHaveLength(2)
    service.remove(first.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(fail).toHaveBeenCalledTimes(3)
    expect(onError).toHaveBeenCalledTimes(3)
  })

  it('稍后提醒的回调停止扫描，当轮剩余提醒留到下一次显式扫描', async () => {
    const fired = vi.fn()
    const { service, store } = fixture({ onFired: fired })
    const rows = [await service.create({ ...once, kind: 'reminder' }),
      await service.create({ ...once, kind: 'reminder', title: '稍后' })]
    vi.setSystemTime(at)
    await service.tick()
    for (const row of rows) service.snooze(listAssistantScheduleFires(store, row.id)[0]!.id, 1)
    fired.mockClear()
    fired.mockImplementationOnce(() => service.stop())
    vi.setSystemTime(at + 60_000)
    await service.tick()
    expect(fired).toHaveBeenCalledOnce()
    await service.tick()
    expect(fired).toHaveBeenCalledTimes(2)
  })

  it.each(['初次', '稍后'] as const)('%s提醒回调同步申请再次扫描，只进入原扫描一次', async phase => {
    const fired = vi.fn()
    const { service, store } = fixture({ onFired: fired })
    const item = await service.create({ ...once, kind: 'reminder' })
    vi.setSystemTime(at)
    if (phase === '稍后') {
      await service.tick()
      service.snooze(listAssistantScheduleFires(store, item.id)[0]!.id, 1)
      vi.setSystemTime(at + 60_000)
      fired.mockClear()
    }
    let nested: ReturnType<typeof service.tick> | undefined
    fired.mockImplementationOnce(() => { nested = service.tick() })
    const outer = service.tick()
    await outer
    await nested
    expect(fired).toHaveBeenCalledOnce()
    expect(nested).toBe(outer)
    expect((await service.tick()).fired).toHaveLength(0)
    expect(fired).toHaveBeenCalledOnce()
  })

  it('稍后提醒异步失败可以在下一轮补发，成功后不会重复通知', async () => {
    const fired = vi.fn()
    const onError = vi.fn()
    const { service, store } = fixture({ onFired: fired, onError })
    const item = await service.create({ ...once, kind: 'reminder' })
    vi.setSystemTime(at)
    await service.tick()
    service.snooze(listAssistantScheduleFires(store, item.id)[0]!.id, 1)
    fired.mockClear()
    fired.mockRejectedValueOnce(new Error('temporary'))
    vi.setSystemTime(at + 60_000)
    await service.tick()
    await vi.advanceTimersByTimeAsync(0)
    await service.tick()
    await service.tick()
    expect(fired).toHaveBeenCalledTimes(2)
    expect(onError).toHaveBeenCalledOnce()
  })
})

it('启动和定时检查先后失败，下一轮仍能扫描且停机后无回调', async () => {
  const onError = vi.fn()
  const { service } = fixture({ onError })
  const tick = vi.spyOn(service, 'tick')
    .mockRejectedValueOnce(new Error('startup'))
    .mockRejectedValueOnce(new Error('periodic'))
  service.start()
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(2000)
  service.stop()
  await vi.advanceTimersByTimeAsync(3000)
  expect(tick).toHaveBeenCalledTimes(3)
  expect(onError.mock.calls.map(([err]) => err.message)).toEqual(['startup', 'periodic'])
})

it('停机回写失败时报告异常且不送出旧任务', async () => {
  const onError = vi.fn()
  const { service, store, deliver } = fixture({ onError })
  const row = await service.create(once)
  vi.setSystemTime(at)
  const running = service.tick()
  const issue = new Error('database unavailable')
  const write = vi.spyOn(store.db, 'prepare').mockImplementationOnce(() => { throw issue })
  try {
    service.stop()
  } finally {
    write.mockRestore()
  }
  await running
  expect(onError).toHaveBeenCalledWith(issue)
  expect(deliver).not.toHaveBeenCalled()
  expect(listAssistantScheduleFires(store, row.id)[0]?.status).toBe('dispatching')
})

it('即时和稍后提醒遇到同步异常后仍可补发，成功后不再重复', async () => {
  const onError = vi.fn()
  const fired = vi.fn()
    .mockImplementationOnce(() => { throw new Error('first') })
    .mockImplementationOnce(() => { throw new Error('snoozed') })
  const { service, store } = fixture({ onFired: fired, onError })
  const item = await service.create({ ...once, kind: 'reminder' })
  vi.setSystemTime(at)
  await service.tick()
  service.snooze(listAssistantScheduleFires(store, item.id)[0]!.id, 1)
  vi.setSystemTime(at + 60_000)
  await service.tick()
  await service.tick()
  await service.tick()
  expect(fired).toHaveBeenCalledTimes(3)
  expect(onError.mock.calls.map(([err]) => err.message)).toEqual(['first', 'snoozed'])
})

it('恢复期间单条派发失败不影响后续项，失败记录不再自动重发', async () => {
  const onError = vi.fn()
  const { store, service, deliver } = fixture({ onError })
  const issue = new Error('delivery unavailable')
  deliver.mockRejectedValueOnce(issue)
  const rows = [await service.create(once), await service.create({ ...once, title: '另一项' })]
  for (const row of rows) {
    insertAssistantScheduleFire(store, { scheduleId: row.id, occurrenceAt: at, dueAt: at, firedAt: at, status: 'pending_dispatch' })
    updateAssistantSchedule(store, row.id, { nextAt: null, lastFireAt: at, lastResult: 'pending_dispatch', status: 'done' }, at)
  }
  vi.setSystemTime(at)
  await service.recoverPendingDispatches()
  await service.recoverPendingDispatches()
  expect(deliver).toHaveBeenCalledTimes(2)
  expect(onError).toHaveBeenCalledExactlyOnceWith(issue)
  expect(rows.map(r => listAssistantScheduleFires(store, r.id)[0]?.status).sort()).toEqual(['enqueued', 'failed'])
})
