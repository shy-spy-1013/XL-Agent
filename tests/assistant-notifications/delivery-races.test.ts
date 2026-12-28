import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantNotificationsService, type PushSender } from '../../packages/core-services/assistant-notifications/src/index.ts'

const opened: AssistantNotificationsService[] = []
const input = { eventKey: 'ready', kind: 'schedule_ai' as const, sourceId: 'one', title: '通知', body: '已完成' }
const subscription = (name: string) => ({
  endpoint: 'https://example.org/push/' + name, keys: { p256dh: 'sample-' + name, auth: 'auth-' + name },
})
function open(send: PushSender['send'], hooks: Partial<ConstructorParameters<typeof AssistantNotificationsService>[0]> = {}) {
  const svc = new AssistantNotificationsService({
    dbPath: ':memory:', now: () => Date.parse('2026-02-01T12:00:00+08:00'), pushSender: { send }, ...hooks,
  })
  opened.push(svc)
  return svc
}
afterEach(() => { for (const svc of opened.splice(0)) svc.close() })

describe('通知在途状态变化', () => {
  it.each([404, 410])('旧订阅返回 %i 时保留重订阅端点和轮换后的密钥', async statusCode => {
    for (const sameUrl of [true, false]) {
      let rejectOld!: (error: unknown) => void
      const sent: string[] = []
      const svc = open(async sub => {
        sent.push(sub.keys.p256dh)
        if (sent.length === 1) return new Promise<void>((_, reject) => { rejectOld = reject })
      })
      const old = subscription('old')
      svc.subscribePush({ deviceId: 'a', subscription: old })
      const first = svc.sendTest('a')
      const next = subscription('new')
      if (sameUrl) next.endpoint = old.endpoint
      svc.subscribePush({ deviceId: 'a', subscription: next })
      rejectOld({ statusCode })
      await expect(first).rejects.toMatchObject({ code: 'push_failed' })
      expect(svc.bootstrap().devices[0]?.pushEnabled).toBe(true)
      await expect(svc.sendTest('a')).resolves.toMatchObject({ sent: true })
      expect(sent).toEqual(['sample-old', 'sample-new'])
    }
  })

  it('未更换的过期订阅仍然清理，暂时失败则保留', async () => {
    for (const statusCode of [404, 410, 429, 500]) {
      const svc = open(async () => { throw { statusCode } })
      svc.subscribePush({ deviceId: 'a', subscription: subscription('old') })
      await expect(svc.sendTest('a')).rejects.toMatchObject({ code: 'push_failed' })
      expect(svc.bootstrap().devices[0]?.pushEnabled).toBe(![404, 410].includes(statusCode))
    }
  })

  it('推送进行中标为已读后，不再推向其余设备，并撤回已送达的旧通知', async () => {
    const sent: string[] = []
    let finish!: () => void
    const svc = open(async (sub, body) => {
      const action = JSON.parse(body).action
      sent.push(sub.endpoint + ':' + action)
      if (sent.length === 1) await new Promise<void>(resolve => { finish = resolve })
    })
    for (const deviceId of ['a', 'b']) svc.subscribePush({ deviceId, subscription: subscription(deviceId) })
    const run = svc.emit(input)
    expect(sent).toHaveLength(1)
    await svc.markRead({ eventKey: input.eventKey, deviceId: 'reader' })
    finish()
    expect((await run).pushSentCount).toBe(1)
    expect(sent).toEqual([expect.stringMatching(/:notify$/), sent[0]!.replace(/:notify$/, ':dismiss')])
    expect(svc.bootstrap().unread).toEqual([])
  })

  it('外部投递等待时已经读过的消息不再补推，关闭后也不会访问已释放的库', async () => {
    for (const close of [false, true]) {
      let finish!: () => void
      const send = vi.fn(async () => {})
      const svc = open(send, { externalDeliver: async () => {
        await new Promise<void>(resolve => { finish = resolve })
        return { delivered: false }
      } })
      svc.subscribePush({ deviceId: 'a', subscription: subscription('a') })
      const run = svc.emit(input)
      if (close) svc.close()
      else await svc.markRead({ eventKey: input.eventKey })
      finish()
      await expect(run).resolves.toMatchObject({ created: true, pushSentCount: 0 })
      expect(send).not.toHaveBeenCalled()
    }
  })

  it('一个设备报错且诊断回调也失败时仍向其余设备投递', async () => {
    let calls = 0
    const svc = open(async () => {
      if (++calls === 1) throw new Error('不可用')
    }, { onError: () => { throw new Error('诊断失败') } })
    for (const deviceId of ['a', 'b']) svc.subscribePush({ deviceId, subscription: subscription(deviceId) })
    expect((await svc.emit(input)).pushSentCount).toBe(1)
    expect(calls).toBe(2)
  })

  it.each(['rotate', 'disable', 'remove'] as const)('第一台设备投递期间，跳过已失效的后续订阅 · %s', async action => {
    const sent: string[] = []
    let finish!: () => void
    const svc = open(async sub => {
      sent.push(sub.endpoint.split('/').at(-1)!)
      if (sent.length === 1) await new Promise<void>(resolve => { finish = resolve })
    })
    for (const deviceId of ['a', 'b']) svc.subscribePush({ deviceId, subscription: subscription(deviceId) })
    const run = svc.emit(input)
    const other = sent[0] === 'a' ? 'b' : 'a'
    if (action === 'remove') svc.removeDevice(other)
    if (action === 'disable') svc.unsubscribePush(other)
    if (action === 'rotate') svc.subscribePush({ deviceId: other, subscription: subscription('replacement') })
    finish()
    expect((await run).pushSentCount).toBe(1)
    expect(sent).toHaveLength(1)
  })

  it('同一事件并发提交只投递一次，已读状态晚于生成时不补发生成事件', async () => {
    let finish!: () => void
    const send = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const onChanged = vi.fn()
    const svc = open(send, { onChanged })
    svc.subscribePush({ deviceId: 'a', subscription: subscription('a') })
    const first = svc.emit(input)
    const duplicates = await Promise.all(Array.from({ length: 15 }, () => svc.emit(input)))
    expect(duplicates.every(event => !event.created)).toBe(true)
    await svc.markRead({ eventKey: input.eventKey, deviceId: 'a' })
    finish()
    expect((await first).pushSentCount).toBe(1)
    expect(send).toHaveBeenCalledOnce()
    expect(onChanged.mock.calls.map(([event]) => event.state)).toEqual(['DELIVERED'])
  })

  it('异步状态监听器报错会被记录，不能影响已读与投递', async () => {
    const onError = vi.fn()
    const svc = open(async () => {}, {
      onError,
      onChanged: async () => { throw new Error('change') },
      onSyncUnderlyingRead: async () => { throw new Error('sync') },
    })
    await svc.emit(input)
    await svc.markRead({ eventKey: input.eventKey })
    expect(onError.mock.calls.map(([error]) => error.message).sort()).toEqual(['change', 'change', 'sync'])
    expect(svc.bootstrap().unread).toEqual([])
  })
})

it('同步状态通知和已读回写失败后仍可继续投递并核销', async () => {
  const onError = vi.fn()
  const sync = vi.fn(() => { throw new Error('sync') })
  const svc = open(async () => {}, {
    onError, onSyncUnderlyingRead: sync,
    onChanged: () => { throw new Error('change') },
  })
  for (const eventKey of ['notice-1', 'notice-2']) {
    expect((await svc.emit({ ...input, eventKey })).created).toBe(true)
    await svc.markRead({ eventKey })
  }
  expect(sync).toHaveBeenCalledTimes(2)
  expect(onError.mock.calls.filter(([error]) => error.message === 'sync')).toHaveLength(2)
  expect(onError.mock.calls.filter(([error]) => error.message === 'change')).toHaveLength(4)
  expect(svc.bootstrap().unread).toEqual([])
})

it('延时补推时查询免打扰状态失败，只报告一次且不重复补推', async () => {
  vi.useFakeTimers()
  try {
    const onError = vi.fn()
    const send = vi.fn(async () => {})
    const svc = open(send, { onError, escalationDelayMs: 100 })
    svc.subscribePush({ deviceId: 'a', subscription: subscription('one') })
    svc.subscribePush({ deviceId: 'b', subscription: subscription('two') })
    await svc.emit({ ...input, kind: 'bg_task', originChannel: 'web', originDeviceId: 'a' })
    expect(send).toHaveBeenCalledOnce()
    const problem = new Error('settings unavailable')
    vi.spyOn(svc, 'isQuietHours').mockImplementationOnce(() => { throw problem })
    await vi.advanceTimersByTimeAsync(500)
    expect(onError).toHaveBeenCalledExactlyOnceWith(problem)
    expect(send).toHaveBeenCalledOnce()
    expect(svc.bootstrap().unread).toHaveLength(1)
    svc.close()
  } finally {
    vi.useRealTimers()
  }
})
