import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const disposers: Array<() => void | Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dispose of disposers.splice(0).reverse()) await dispose()
})

async function fixture(clock = false) {
  const home = mkdtempSync(join(tmpdir(), 'background-creation-'))
  disposers.push(() => rmSync(home, { recursive: true, force: true }))
  const modelProvidersPath = join(home, 'providers.json')
  const selection = () => ({ provider: 'stub', model: 'stub-model' })
  writeFileSync(modelProvidersPath, JSON.stringify({
    version: 1, providers: {
      stub: { id: 'stub', displayName: 'Stub', models: [{ id: 'stub-model', name: 'Stub Model' }] },
    },
  }))
  const release = vi.fn()
  const onError = vi.fn()
  const app = await composeXiaoling({
    home, modelProvidersPath, defaultModel: selection,
    backgroundTasks: { timeoutMs: 10_500, onError, beforeStart: () => ({ ok: true, release }) },
  })
  disposers.push(() => app.dispose())
  const ctx = app.ctx as {
    agentDefaultModel: { currentSelection: typeof selection }
    agents: { create(input: { sessionId: string }): Promise<unknown> }
  }
  ctx.agentDefaultModel.currentSelection = selection
  const sid = (await app.bus.sessionCreate('主对话', { origin: 'assistant' })).sessionId
  const started = deferred<string>()
  const handle = {
    agent: {
      cancel: vi.fn(), followup: vi.fn(), whenIdle: vi.fn(async () => {}),
      session: {
        ownEvents: () => [{
          type: 'assistant/message',
          data: { message: { content: [{ type: 'text', text: '已整理' }] } },
        }],
      },
    },
    dispose: vi.fn(async () => {}),
  }
  const creation = deferred<typeof handle>()
  const original = ctx.agents.create.bind(ctx.agents)
  vi.spyOn(ctx.agents, 'create').mockImplementation(input => {
    const id = String(input.sessionId)
    if (!app.assistant.isBackgroundTaskWorker(id)) return original(input)
    started.resolve(id)
    return creation.promise
  })
  const closeWorker = app.assistant.unregisterBackgroundTaskWorker.bind(app.assistant)
  const unregister = vi.spyOn(app.assistant, 'unregisterBackgroundTaskWorker')
  if (clock) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const task = app.assistantTasks.dispatch({
    sourceSessionId: sid, sourceSessionTitle: '主对话', title: '任务', goal: '整理', sourceTurn: null,
  })
  const id = await started.promise
  const registered = () => app.assistant.isBackgroundTaskWorker(id)
  expect(registered()).toBe(true)
  return { app, closeWorker, creation, handle, id, onError, registered, release, task, unregister }
}

it('创建执行会话失败时清除登记，归还尚未使用的预占', async () => {
  const h = await fixture()
  h.creation.reject(new Error('create failed'))
  await vi.waitFor(() => expect(h.app.assistantTasks.get(h.task.id).status).toBe('failed'))
  expect(h.release).toHaveBeenCalledTimes(1)
  expect(h.registered()).toBe(false)
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
}, 10000)

it('创建期间取消，晚到的会话只释放，不再发送消息', async () => {
  const h = await fixture()
  h.app.assistantTasks.cancel(h.task.id)
  h.creation.resolve(h.handle)
  await vi.waitFor(() => expect(h.handle.dispose).toHaveBeenCalledOnce())
  expect(h.handle.agent.followup).not.toHaveBeenCalled()
  expect(h.handle.agent.whenIdle).not.toHaveBeenCalled()
  expect(h.release).toHaveBeenCalledTimes(1)
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
  expect(h.registered()).toBe(false)
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('cancelled')
}, 10000)

it('创建期间取消，不需等待上游返回便清除登记，晚到失败不重复清理', async () => {
  const h = await fixture()
  h.app.assistantTasks.cancel(h.task.id)
  await new Promise<void>(resolve => setImmediate(resolve))
  const pending = h.registered()
  h.creation.reject(new Error('late rejection'))
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(pending).toBe(false)
  expect(h.registered()).toBe(false)
  expect(h.release).toHaveBeenCalledOnce()
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('cancelled')
}, 10000)

it('创建成功后发消息异常也会释放会话并取消登记', async () => {
  const h = await fixture()
  h.handle.agent.followup.mockImplementation(() => { throw new Error('followup failed') })
  h.creation.resolve(h.handle)
  await vi.waitFor(() => expect(h.app.assistantTasks.get(h.task.id).status).toBe('failed'))
  expect(h.handle.agent.followup).toHaveBeenCalledOnce()
  expect(h.handle.dispose).toHaveBeenCalledOnce()
  expect(h.release).toHaveBeenCalledOnce()
  expect(h.registered()).toBe(false)
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
}, 10000)

it('创建超时后才拿到会话，不再派发消息或重复退回预占', async () => {
  const h = await fixture(true)
  await vi.advanceTimersByTimeAsync(10_500)
  vi.useRealTimers()
  h.creation.resolve(h.handle)
  await vi.waitFor(() => expect(h.handle.dispose).toHaveBeenCalledOnce())
  expect(h.handle.agent.followup).not.toHaveBeenCalled()
  expect(h.handle.agent.whenIdle).not.toHaveBeenCalled()
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
  expect(h.registered()).toBe(false)
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('failed')
  expect(h.release).toHaveBeenCalledOnce()
}, 10000)

it('执行期间取消，已有会话收到一次中止并释放', async () => {
  const h = await fixture()
  const idle = deferred<void>()
  const running = deferred<void>()
  h.handle.agent.whenIdle.mockImplementationOnce(() => {
    running.resolve()
    return idle.promise
  })
  h.handle.agent.cancel.mockImplementationOnce(() => idle.resolve())
  h.creation.resolve(h.handle)
  await running.promise
  h.app.assistantTasks.cancel(h.task.id)
  await vi.waitFor(() => expect(h.handle.dispose).toHaveBeenCalledOnce())
  expect(h.handle.agent.followup).toHaveBeenCalledOnce()
  expect(h.handle.agent.cancel).toHaveBeenCalledOnce()
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
  expect(h.registered()).toBe(false)
  expect(h.release).toHaveBeenCalledOnce()
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('cancelled')
}, 10000)

it.each(['同步异常', '异步拒绝'])('释放会话遇到%s不覆盖已经完成的结果，不残留登记', async (kind) => {
  const h = await fixture()
  const problem = new Error('disposal failed')
  if (kind === '同步异常') h.handle.dispose.mockImplementationOnce(() => { throw problem })
  else h.handle.dispose.mockRejectedValueOnce(problem)
  h.creation.resolve(h.handle)
  await vi.waitFor(() => expect(h.app.assistantTasks.get(h.task.id).status).not.toBe('running'))
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('done')
  expect(h.handle.dispose).toHaveBeenCalledOnce()
  expect(h.registered()).toBe(false)
  expect(h.release).not.toHaveBeenCalled()
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
  expect(h.onError).toHaveBeenCalledWith(problem)
}, 10000)

it('注销附属资源和诊断回调同时失败时，保留原结果与费用归属', async () => {
  const h = await fixture()
  const problem = new Error('close failed')
  h.unregister.mockImplementationOnce(async id => {
    await h.closeWorker(id)
    throw problem
  })
  h.onError.mockRejectedValueOnce(new Error('report failed'))
  h.creation.resolve(h.handle)
  await vi.waitFor(() => expect(h.app.assistantTasks.get(h.task.id).status).not.toBe('running'))
  expect(h.registered()).toBe(false)
  expect(h.release).not.toHaveBeenCalled()
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('done')
  expect(h.onError).toHaveBeenCalledWith(problem)
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
}, 10000)

it('取消回调同步抛错仍保留取消结果并释放会话', async () => {
  const h = await fixture()
  const idle = deferred<void>()
  const running = deferred<void>()
  const problem = new Error('cancel hook')
  h.handle.agent.whenIdle.mockImplementationOnce(() => {
    running.resolve()
    return idle.promise
  })
  h.handle.agent.cancel.mockImplementationOnce(() => { throw problem })
  h.creation.resolve(h.handle)
  await running.promise
  h.app.assistantTasks.cancel(h.task.id)
  idle.resolve()
  await vi.waitFor(() => expect(h.handle.dispose).toHaveBeenCalledOnce())
  expect(h.app.assistantTasks.get(h.task.id).status).toBe('cancelled')
  expect(h.onError).toHaveBeenCalledWith(problem)
  expect(h.unregister).toHaveBeenCalledExactlyOnceWith(h.id)
  expect(h.registered()).toBe(false)
}, 10000)

it('运行时插话失败仍保存补充要求，不误报已送达', async () => {
  const h = await fixture()
  const idle = deferred<void>()
  const ready = deferred<void>()
  const steer = vi.fn(() => { throw new Error('not listening') })
  Object.assign(h.handle.agent, { steer })
  h.handle.agent.whenIdle.mockImplementationOnce(() => {
    ready.resolve()
    return idle.promise
  })
  h.creation.resolve(h.handle)
  await ready.promise
  try {
    const result = h.app.assistantTasks.steerTask({
      id: h.task.id, sessionId: h.task.sourceSessionId, instruction: '保留来源',
    })
    expect(result.deliveredToLiveWorker).toBe(false)
    expect(steer).toHaveBeenCalledOnce()
    expect(h.app.assistantTasks.get(h.task.id).goal).toContain('保留来源')
  } finally {
    idle.resolve()
  }
  await vi.waitFor(() => expect(h.app.assistantTasks.get(h.task.id).status).toBe('done'))
  expect(h.registered()).toBe(false)
}, 10000)

it('解除一个监听发生异常时仍解绑另一个并完成清理', async () => {
  const h = await fixture()
  const ctx = h.app.ctx as { on(event: string, fn: (...args: unknown[]) => unknown): () => void }
  const original = ctx.on.bind(ctx)
  const released: string[] = []
  const problem = new Error('unsubscribe hook')
  const observer = vi.spyOn(ctx, 'on').mockImplementation((name, fn) => {
    const off = original(name, fn)
    if (name !== 'llm/stream' && name !== 'agent/error') return off
    return () => {
      off()
      released.push(name)
      if (name === 'llm/stream') throw problem
    }
  })
  try {
    h.creation.resolve(h.handle)
    await vi.waitFor(() => expect(h.app.assistantTasks.get(h.task.id).status).toBe('done'))
    expect(released.sort()).toEqual(['agent/error', 'llm/stream'])
    expect(h.onError).toHaveBeenCalledWith(problem)
    expect(h.handle.dispose).toHaveBeenCalledOnce()
    expect(h.registered()).toBe(false)
  } finally {
    observer.mockRestore()
  }
}, 10000)
