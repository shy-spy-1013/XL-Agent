import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AssistantTasksService,
  type AssistantTasksServiceOptions,
  type BackgroundTaskWorkerContext,
  type BackgroundTaskWorkerResult,
} from '../../packages/core-services/assistant-tasks/src/index.ts'

const opened: AssistantTasksService[] = []
const task = (svc: AssistantTasksService, title: string) => svc.dispatch({
  title, goal: title, sourceSessionId: 's', sourceSessionTitle: 'demo', sourceTurn: 1,
  idempotencyKey: 'job-' + title,
})
function service(opts: Partial<AssistantTasksServiceOptions>) {
  const svc = new AssistantTasksService({ dbPath: ':memory:', maxConcurrency: 1, timeoutMs: 1000, ...opts })
  opened.push(svc)
  return svc
}
function pendingWorker() {
  let finish!: (result: BackgroundTaskWorkerResult) => void
  let fail!: (error: unknown) => void
  const promise = new Promise<BackgroundTaskWorkerResult>((resolve, reject) => {
    finish = resolve
    fail = reject
  })
  return { promise, finish, fail }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => {
  for (const svc of opened.splice(0)) svc.stop()
  await vi.advanceTimersByTimeAsync(0)
  vi.useRealTimers()
})

describe('后台任务的有效期与并发名额', () => {
  it('重复启动不把正在执行的任务误判成上次进程中断', async () => {
    const worker = pendingWorker()
    const svc = service({ runWorker: () => worker.promise })
    svc.start()
    const first = task(svc, 'one')
    await vi.advanceTimersByTimeAsync(0)
    svc.start()
    expect(svc.get(first.id).status).toBe('running')
    worker.finish({ text: '正常完成' })
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(first.id).status).toBe('done')
  })

  it('关闭后重复启动不会重新操作已关闭的库，迟到的状态查询返回不可用', () => {
    const svc = service({ runWorker: async () => ({ text: 'ok' }) })
    const first = task(svc, 'one')
    svc.stop()
    expect(() => svc.start()).not.toThrow()
    expect(svc.hasActiveTask(first.id)).toBe(false)
    expect(svc.canAcceptTaskApproval(first.id, 1)).toBe(false)
    expect(svc.canResolveTaskApproval(first.id, 1)).toBe(false)
    expect(() => task(svc, 'two')).toThrow('后台任务服务当前不可用')
  })

  it('结果回调及停机退回名额的异步失败均交给诊断通道', async () => {
    const errors: string[] = []
    const svc = service({
      onError: error => errors.push((error as Error).message),
      beforeStart: () => ({ ok: true, release: async () => { throw new Error('release') } }),
      onDispatchOutcome: async () => { throw new Error('report') },
      runWorker: async () => ({ text: 'ok', modelInvoked: true }),
    })
    const first = task(svc, 'one')
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(first.id).status).toBe('done')
    task(svc, 'two')
    svc.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(errors).toEqual(['report', 'release'])
  })

  it('送达通知期间停止，异步回执不会继续调用已关闭的宿主', async () => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const delivered = vi.fn()
    const completed = vi.fn()
    const svc = service({
      runWorker: async () => ({ text: '已完成' }), appendSourceNotice: () => pending,
      onResultNoticeDelivered: delivered, onTaskCompleted: completed,
    })
    const first = task(svc, 'one')
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(first.id).status).toBe('done')
    svc.stop()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(delivered).not.toHaveBeenCalled()
    expect(completed).not.toHaveBeenCalled()
  })

  it.each([false, true])('重试后旧轮次的迟到送达不能再触发推送或覆盖话题摘要，审批收尾=%s', async approval => {
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    const delivered = vi.fn()
    const completed = vi.fn()
    const svc = service({
      runWorker: async () => ({ text: '已完成' }),
      appendSourceNotice: vi.fn().mockReturnValueOnce(pending), onResultNoticeDelivered: delivered,
      onTaskCompleted: completed,
    })
    const first = task(svc, 'one')
    if (approval) svc.pauseForApproval(first.id, '待处理')
    const finishing = approval ? svc.finishWaitingApproval(first.id, '已处理') : undefined
    await vi.advanceTimersByTimeAsync(0)
    const next = svc.retry(first.id)
    expect(next.attempt).toBe(approval ? 3 : 2)
    await vi.advanceTimersByTimeAsync(0)
    finish()
    await finishing
    await vi.advanceTimersByTimeAsync(0)
    expect(delivered.mock.calls.map(([task]) => task.attempt)).toEqual([next.attempt])
    expect(completed.mock.calls.map(([task]) => task.attempt)).toEqual([next.attempt])
  })

  it.each([false, true])('到期释放队列，迟到结果不能重写终态，已调用模型=%s', async invoked => {
    const first = pendingWorker()
    const release = vi.fn()
    const report = vi.fn()
    const delivered = vi.fn()
    const completed = vi.fn()
    let old!: BackgroundTaskWorkerContext
    const svc = service({
      beforeStart: () => ({ ok: true, release }),
      runWorker: async ctx => {
        if (ctx.title !== 'first') return { text: '下一项完成', modelInvoked: true }
        old = ctx
        if (invoked) ctx.onModelInvoked()
        return first.promise
      },
      onDispatchOutcome: report, appendSourceNotice: delivered, onTaskCompleted: completed,
    })
    const a = task(svc, 'first')
    const b = task(svc, 'next')
    await vi.advanceTimersByTimeAsync(999)
    expect([svc.get(a.id).status, svc.get(b.id).status]).toEqual(['running', 'queued'])
    await vi.advanceTimersByTimeAsync(1)
    expect(old.signal.aborted).toBe(true)
    expect(svc.get(a.id)).toMatchObject({ status: 'failed', errorTech: expect.stringContaining('TASK_TIMEOUT') })
    expect(svc.get(b.id).status).toBe('done')
    expect(release).toHaveBeenCalledTimes(invoked ? 0 : 1)
    expect(report.mock.calls.map(([key, o]) => [key, o.status])).toEqual([
      ['job-first', 'failed'], ['job-next', 'completed'],
    ])
    const before = svc.get(a.id)
    old.onProgress({ currentStepText: '迟到进度', step: 9 })
    old.setModelLabel('stale')
    first.finish({ text: '迟到结果' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(svc.get(a.id)).toEqual(before)
    expect(completed).toHaveBeenCalledTimes(1)
    expect(delivered).toHaveBeenCalledTimes(2)
    expect(release).toHaveBeenCalledTimes(invoked ? 0 : 1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['cancel', 'pause'] as const)('不响应中止的执行器不能阻止下一项启动 · %s', async action => {
    const old = pendingWorker()
    const svc = service({ runWorker: async ctx => ctx.title === 'one' ? old.promise : { text: '执行结束' } })
    const one = task(svc, 'one')
    const two = task(svc, 'two')
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(one.id).status).toBe('running')
    if (action === 'cancel') svc.cancel(one.id)
    else svc.pauseForApproval(one.id, '等待确认')
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(two.id).status).toBe('done')
    expect(vi.getTimerCount()).toBe(0)
    old.fail(new Error('迟到错误'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(svc.get(one.id).status).toBe(action === 'cancel' ? 'cancelled' : 'waiting_approval')
  })

  it.each([true, false])('完成或失败后，执行器残留回调不能修改进度和标签 · %s', async succeeds => {
    let ctx!: BackgroundTaskWorkerContext
    const svc = service({ runWorker: async current => {
      ctx = current
      current.onProgress({ currentStepText: '处理中' })
      if (!succeeds) throw new Error('中断')
      return { text: '已完成' }
    } })
    const item = task(svc, 'one')
    await vi.advanceTimersByTimeAsync(0)
    const settled = svc.get(item.id)
    expect(settled.status).toBe(succeeds ? 'done' : 'failed')
    ctx.onProgress({ currentStepText: '不应再写入' })
    ctx.setModelLabel('late')
    expect(svc.get(item.id)).toEqual(settled)
  })

  it('超时后人工重试，旧执行器的异常不会影响新一轮', async () => {
    const previous = pendingWorker()
    const current = pendingWorker()
    const release = vi.fn()
    const svc = service({
      beforeStart: () => ({ ok: true, release }),
      runWorker: async ctx => ctx.attempt === 1 ? previous.promise : current.promise,
    })
    const item = task(svc, 'one')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(svc.get(item.id).status).toBe('failed')
    expect(svc.retry(item.id).attempt).toBe(2)
    await vi.advanceTimersByTimeAsync(0)
    previous.fail(new Error('旧请求已失效'))
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(item.id).status).toBe('running')
    current.finish({ text: '新结果', modelInvoked: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(item.id)).toMatchObject({ status: 'done', attempt: 2, fullReport: '新结果' })
    expect(release).toHaveBeenCalledTimes(1)
  })

  it('写入排队记录失败会退回未使用的名额，重提不会重复预占', async () => {
    const release = vi.fn()
    const gate = vi.fn(() => ({ ok: true as const, release }))
    const svc = service({ beforeStart: gate, runWorker: async () => ({ text: '正常' }) })
    vi.spyOn(svc.store, 'insertTask').mockImplementationOnce(() => { throw new Error('store busy') })
    expect(() => task(svc, 'one')).toThrow('store busy')
    expect(release).toHaveBeenCalledOnce()
    const retry = task(svc, 'one')
    expect(task(svc, 'one').id).toBe(retry.id)
    expect(gate).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(retry.id).status).toBe('done')
  })

  it.each(['retry', 'continue', 'restart'] as const)('再次排队保存失败时只退回新占用的名额 · %s', async action => {
    const release = vi.fn()
    const svc = service({
      beforeStart: () => ({ ok: true, release }),
      runWorker: async ctx => {
        ctx.onModelInvoked()
        if (action === 'restart') throw new Error('interrupted')
        return { text: '完成' }
      },
    })
    const first = task(svc, 'one')
    await vi.advanceTimersByTimeAsync(0)
    const saved = svc.get(first.id)
    expect(saved.status).toBe(action === 'restart' ? 'failed' : 'done')
    vi.spyOn(svc.store, 'updateTask').mockReturnValueOnce(undefined)
    expect(() => action === 'retry' ? svc.retry(first.id) : svc.steerTask({
      id: first.id, sessionId: 's', instruction: '补充说明',
    })).toThrow()
    expect(release).toHaveBeenCalledOnce()
    expect(svc.get(first.id)).toEqual(saved)
  })

  it('进入运行态写入失败，保留可取消的队列记录，不启动执行器或丢失预占', async () => {
    const release = vi.fn()
    const onError = vi.fn()
    const runWorker = vi.fn(async () => ({ text: 'ok' }))
    const svc = service({ onError, beforeStart: () => ({ ok: true, release }), runWorker })
    const one = task(svc, 'one')
    const write = vi.spyOn(svc.store, 'updateTask').mockImplementationOnce(() => { throw new Error('storage busy') })
    await vi.advanceTimersByTimeAsync(0)
    expect(write).toHaveBeenCalledOnce()
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'storage busy' }))
    expect(svc.get(one.id).status).toBe('queued')
    expect(runWorker).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    svc.cancel(one.id)
    expect(release).toHaveBeenCalledOnce()
    const next = task(svc, 'two')
    await vi.advanceTimersByTimeAsync(0)
    expect(svc.get(next.id).status).toBe('done')
  })

  it('慢回执不能继续占有已结束任务的执行名额', async () => {
    let finish!: () => void
    const notice = new Promise<void>(resolve => { finish = resolve })
    const svc = service({
      runWorker: async () => ({ text: '完成' }),
      appendSourceNotice: (_id, payload) => payload.title === 'one' ? notice : undefined,
    })
    const one = task(svc, 'one')
    const two = task(svc, 'two')
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect([svc.get(one.id).status, svc.get(two.id).status]).toEqual(['done', 'done'])
    } finally { finish() }
  })

  it('取消、已读回调的异步失败会送达错误处理器，不改任务结果', async () => {
    const onError = vi.fn()
    const svc = service({
      onError, runWorker: async () => ({ text: 'ok' }),
      onTaskSuperseded: async () => { throw new Error('cancel callback') },
      onMarkedRead: async () => { throw new Error('read callback') },
    })
    const first = task(svc, 'one')
    svc.cancel(first.id)
    svc.markRead(first.id)
    await vi.advanceTimersByTimeAsync(0)
    expect(onError.mock.calls.map(([error]) => error.message)).toEqual(['cancel callback', 'read callback'])
    expect(svc.get(first.id).status).toBe('cancelled')
  })

  it('停机取消活跃和排队任务，延迟失败不能访问已关闭的数据库', async () => {
    const old = pendingWorker()
    const release = vi.fn()
    const onError = vi.fn()
    const svc = service({ onError, beforeStart: () => ({ ok: true, release }), runWorker: async () => old.promise })
    task(svc, 'one')
    task(svc, 'two')
    await vi.advanceTimersByTimeAsync(0)
    svc.stop()
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toHaveBeenCalledTimes(2)
    old.fail(new Error('late'))
    await vi.advanceTimersByTimeAsync(2000)
    expect(onError).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('通知、投递及摘要回调分别失败也不改变完成结果和已读状态', async () => {
  const onError = vi.fn()
  const svc = service({
    onError,
    runWorker: async () => ({ text: '已完成' }),
    appendSourceNotice: () => { throw new Error('append') },
    onResultNoticeDelivered: async () => { throw new Error('deliver') },
    onTaskCompleted: async () => { throw new Error('summary') },
    onMarkedRead: () => { throw new Error('read') },
  })
  const job = task(svc, 'one')
  await vi.advanceTimersByTimeAsync(0)
  expect(svc.get(job.id).status).toBe('done')
  expect(svc.markRead(job.id).readAt).not.toBeNull()
  expect(svc.get(job.id).readAt).not.toBeNull()
  expect(onError.mock.calls.map(([error]) => error.message).sort()).toEqual(['append', 'deliver', 'read', 'summary'])
})

it('任务失败后获取前台状态也失败，仍报告异常并把名额交给下一项', async () => {
  const onError = vi.fn()
  const problem = new Error('foreground status')
  const busy = vi.fn(() => false).mockImplementationOnce(() => { throw problem })
  const initial = pendingWorker()
  const append = vi.fn()
  const runWorker = vi.fn<() => Promise<BackgroundTaskWorkerResult>>()
    .mockReturnValueOnce(initial.promise).mockResolvedValue({ text: '完成' })
  const svc = service({ onError, runWorker, isForegroundBusy: busy, appendSourceNotice: append })
  const first = task(svc, 'one')
  await vi.advanceTimersByTimeAsync(0)
  const second = task(svc, 'two')
  expect(svc.get(second.id).status).toBe('queued')
  initial.fail(new Error('first failed'))
  await vi.advanceTimersByTimeAsync(0)
  expect(svc.get(first.id).status).toBe('failed')
  expect(svc.get(second.id).status).toBe('done')
  expect(runWorker).toHaveBeenCalledTimes(2)
  expect(busy).toHaveBeenCalledTimes(2)
  expect(append).toHaveBeenCalledExactlyOnceWith('s', expect.objectContaining({ taskId: second.id }))
  expect(onError).toHaveBeenCalledWith(problem)
})
