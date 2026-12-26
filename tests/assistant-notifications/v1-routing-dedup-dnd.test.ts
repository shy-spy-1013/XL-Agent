import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import https from 'node:https'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AssistantNotificationsService,
  buildBgTaskEventKey,
  buildScheduleFireEventKey,
  isInQuietHours,
  isValidClockTime,
  loadOrCreateVapidKeys,
  shouldToastOnDevice,
  type NotificationPushPayload,
  type PushSender,
} from '../../packages/core-services/assistant-notifications/src/index.ts'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

/** 构造指定北京时间（UTC+8）的时间戳。 */
function beijingTime(isoDate: string, hhmm: string): number {
  return Date.parse(`${isoDate}T${hhmm}:00+08:00`)
}

function makeFakeSub(id: string) {
  return {
    endpoint: `https://push.example.test/sub/${id}`,
    keys: {
      p256dh: `p256dh_${id}`,
      auth: `auth_${id}`,
    },
  }
}

it.each(['微信', '其他设备', '已读', '免打扰', '关闭', '异常'])('后台任务延迟补推 · %s', async mode => {
  vi.useFakeTimers()
  const sent: string[] = []
  const external = vi.fn(async () => {
    if (mode === '异常') throw new Error('离线')
    return { delivered: mode === '微信' }
  })
  const svc = new AssistantNotificationsService({
    dbPath: join(makeTempDir('escalate-'), 'n.db'), now: () => beijingTime('2026-12-22','12:00'),
    externalDeliver: external,
    pushSender: { async send(sub, body) { if (JSON.parse(body).action === 'notify') sent.push(sub.endpoint.split('/').pop()!) } },
  })
  try {
    for (const deviceId of ['pc','phone']) svc.subscribePush({ deviceId, subscription: makeFakeSub(deviceId) })
    const input = { eventKey: 'e', sourceId: 't', kind: 'bg_task' as const, originDeviceId: 'pc',
      originChannel: mode === '微信' ? 'pwa' : 'web', title: '完成', body: '报告' }
    await svc.emit(input)
    await svc.emit(input)
    await vi.advanceTimersByTimeAsync(29_999)
    expect(sent).toEqual(['pc'])
    expect(external).not.toHaveBeenCalled()
    if (mode === '已读') await svc.markRead({ sourceId: 't' })
    if (mode === '免打扰') svc.updateSettings({ dndEnabled: true, dndStart: '11:00', dndEnd: '13:00' })
    if (mode === '关闭') svc.close()
    await vi.advanceTimersByTimeAsync(1)
    const deliver = ['微信','其他设备','异常'].includes(mode)
    expect(external).toHaveBeenCalledTimes(deliver ? 1 : 0)
    expect(sent).toEqual(deliver && mode !== '微信' ? ['pc','phone'] : ['pc'])
    if (deliver) expect(svc.bootstrap().unread[0]?.pushSentCount).toBe(2)
  } finally { svc.close(); vi.useRealTimers() }
})

describe('步骤 3 · 晓灵统一确定性通知层', () => {
  it('1) 纯函数：北京时间跨午夜/同日免打扰与来源端过滤', () => {
    expect(isValidClockTime('23:00')).toBe(true)
    expect(isValidClockTime('07:30')).toBe(true)
    expect(isValidClockTime('24:00')).toBe(false)
    expect(isValidClockTime('9:00')).toBe(false)

    // 跨午夜 23:00 -> 07:30
    const overnight = { dndEnabled: true, dndStart: '23:00', dndEnd: '07:30' }
    expect(isInQuietHours(beijingTime('2026-12-19', '22:59'), overnight)).toBe(false)
    expect(isInQuietHours(beijingTime('2026-12-19', '23:00'), overnight)).toBe(true)
    expect(isInQuietHours(beijingTime('2026-12-19', '02:15'), overnight)).toBe(true)
    expect(isInQuietHours(beijingTime('2026-12-19', '07:29'), overnight)).toBe(true)
    expect(isInQuietHours(beijingTime('2026-12-19', '07:30'), overnight)).toBe(false)

    // 同日 13:00 -> 14:30
    const daytime = { dndEnabled: true, dndStart: '13:00', dndEnd: '14:30' }
    expect(isInQuietHours(beijingTime('2026-12-19', '12:59'), daytime)).toBe(false)
    expect(isInQuietHours(beijingTime('2026-12-19', '13:30'), daytime)).toBe(true)
    expect(isInQuietHours(beijingTime('2026-12-19', '14:30'), daytime)).toBe(false)

    // 关闭免打扰
    expect(isInQuietHours(beijingTime('2026-12-19', '02:15'), { ...overnight, dndEnabled: false })).toBe(false)

    // 来源过滤
    expect(shouldToastOnDevice({ source: 'manual', originDeviceId: 'devA' }, 'devA')).toBe(true)
    expect(shouldToastOnDevice({ source: 'manual', originDeviceId: 'devA' }, 'devB')).toBe(false)
    expect(shouldToastOnDevice({ source: 'manual', originDeviceId: null }, 'devB')).toBe(true)
    expect(shouldToastOnDevice({ source: 'schedule', originDeviceId: 'devA' }, 'devB')).toBe(true)
  })

  it('2) VAPID 密钥 0600 持久化、二次复用且 bootstrap 绝不泄漏私钥', () => {
    const dir = makeTempDir('notify-vapid-')
    const vapidPath = join(dir, 'vapid-keys.json')
    const first = loadOrCreateVapidKeys(vapidPath)
    expect(existsSync(vapidPath)).toBe(true)
    expect(statSync(vapidPath).mode & 0o777).toBe(0o600)

    const second = loadOrCreateVapidKeys(vapidPath)
    expect(second.publicKey).toBe(first.publicKey)
    expect(second.privateKey).toBe(first.privateKey)

    const svc = new AssistantNotificationsService({
      dbPath: join(dir, 'assistant-notifications.db'),
      vapidPath,
    })
    const boot = svc.bootstrap()
    expect(boot.vapidPublicKey).toBe(first.publicKey)
    expect(JSON.stringify(boot)).not.toContain(first.privateKey)
    expect(statSync(join(dir, 'assistant-notifications.db')).mode & 0o777).toBe(0o600)
    expect(readFileSync(vapidPath, 'utf8')).toContain(first.privateKey)
    svc.close()
  })

  it('朋友推送每次重验目标，连接只用已校验的地址，解析拒绝时不发请求', async () => {
    const resolvePushHost = vi.fn(async (_host: string) => ({ resolvedIp: '203.0.113.10' }))
    const svc = new AssistantNotificationsService({ dbPath: ':memory:', resolvePushHost })
    const keys = { p256dh: svc.bootstrap().vapidPublicKey, auth: Buffer.alloc(16, 1).toString('base64url') }
    const request = vi.spyOn(https, 'request').mockImplementation((() => {
      throw new Error('模拟网络边界，禁止实际发送')
    }) as typeof https.request)
    try {
      svc.subscribePush({ deviceId: 'd', subscription: { endpoint: 'https://push.example.test/d', keys } })
      await expect(svc.sendTest('d')).rejects.toMatchObject({ code: 'push_failed' })
      expect(resolvePushHost).toHaveBeenCalledWith('push.example.test')
      expect(request).toHaveBeenCalledOnce()
      const options = request.mock.calls[0]![0] as https.RequestOptions
      expect(options.hostname).toBe('push.example.test')
      const agent = options.agent as https.Agent
      const lookup = (agent as unknown as { options: https.AgentOptions }).options.lookup!
      const cb = vi.fn()
      lookup('push.example.test', {}, cb)
      expect(cb).toHaveBeenCalledWith(null, '203.0.113.10', 4)
      lookup('push.example.test', { all: true }, cb)
      expect(cb).toHaveBeenCalledWith(null, [{ address: '203.0.113.10', family: 4 }], 4)
      resolvePushHost.mockRejectedValueOnce(new Error('禁止内网'))
      await expect(svc.sendTest('d')).rejects.toMatchObject({ code: 'push_failed' })
      expect(resolvePushHost).toHaveBeenCalledTimes(2)
      expect(request).toHaveBeenCalledOnce()
    } finally { request.mockRestore(); svc.close() }
  })

  it('3) 来源路由 + eventKey 去重 + 跨端已读消撤（含 dismiss 载荷与底层同步）', async () => {
    const dir = makeTempDir('notify-routing-')
    const sent: Array<{ endpoint: string; payload: NotificationPushPayload }> = []
    const changed: Array<{ eventKey: string; state: string }> = []
    const synced: Array<{ kind: string; sourceId: string }> = []
    const pushSender: PushSender = {
      async send(sub, json) {
        sent.push({ endpoint: sub.endpoint, payload: JSON.parse(json) as NotificationPushPayload })
      },
    }

    const svc = new AssistantNotificationsService({
      dbPath: join(dir, 'assistant-notifications.db'),
      vapidPath: join(dir, 'vapid-keys.json'),
      now: () => beijingTime('2026-12-19', '10:00'),
      pushSender,
      onChanged: (info) => changed.push(info),
      onSyncUnderlyingRead: (info) => synced.push(info),
    })

    svc.subscribePush({ deviceId: 'dev_web', channel: 'web', label: 'Mac · Chrome', subscription: makeFakeSub('web') })
    svc.subscribePush({ deviceId: 'dev_pwa', channel: 'pwa', label: 'iPhone · 桌面应用', subscription: makeFakeSub('pwa') })

    // a. 手动后台任务：只推给发起端 dev_web
    const taskKey = buildBgTaskEventKey('bgt_1', 1)
    const r1 = await svc.emit({
      eventKey: taskKey,
      kind: 'bg_task',
      sourceId: 'bgt_1',
      title: '后台任务已完成：对比耳机',
      body: '三款对比已整理完毕',
      targetSessionId: 's1',
      originDeviceId: 'dev_web',
      originChannel: 'web',
    })
    expect(r1.created).toBe(true)
    expect(r1.pushSentCount).toBe(1)
    expect(sent.map((x) => x.endpoint)).toEqual([makeFakeSub('web').endpoint])

    // b. 同 eventKey 重复投递：幂等不双写不双推
    const dup = await svc.emit({
      eventKey: taskKey,
      kind: 'bg_task',
      sourceId: 'bgt_1',
      title: '重复',
      body: '不应重复推送',
      originDeviceId: 'dev_web',
    })
    expect(dup.created).toBe(false)
    expect(sent).toHaveLength(1)

    // c. 定时提醒：全端广播
    sent.length = 0
    const remKey = buildScheduleFireEventKey('fire_1')
    const r2 = await svc.emit({
      eventKey: remKey,
      kind: 'schedule_reminder',
      sourceId: 'fire_1',
      title: '喝水提醒',
      body: '起来活动一下',
      originDeviceId: null,
      originChannel: null,
    })
    expect(r2.created).toBe(true)
    expect(r2.pushSentCount).toBe(2)
    expect(sent.map((x) => x.endpoint).sort()).toEqual([makeFakeSub('pwa').endpoint, makeFakeSub('web').endpoint].sort())

    // d. 手机端 dev_pwa 标已读 → 同步底层 readAt、广播 NOTIFICATION_CHANGED、向 dev_web 发 dismiss
    sent.length = 0
    const mark = await svc.markRead({ eventKey: remKey, deviceId: 'dev_pwa' })
    expect(mark.ok).toBe(true)
    expect(mark.updated).toBe(1)
    expect(synced).toContainEqual({ kind: 'schedule_reminder', sourceId: 'fire_1' })
    expect(changed.some((c) => c.eventKey === remKey && c.state === 'DELIVERED')).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.endpoint).toBe(makeFakeSub('web').endpoint)
    expect(sent[0]!.payload.action).toBe('dismiss')
    expect(sent[0]!.payload.tag).toBe(remKey)

    svc.close()
  })

  it('保留完整正文，仅锁屏预览按 360 个码点缩短，微信回退说明独立保留', async () => {
    const dir = makeTempDir('notify-report-')
    const sent: string[] = []
    const fallback = '微信直推已暂停，给晓灵发句微信即可恢复。'
    const external: string[] = []
    const svc = new AssistantNotificationsService({
      dbPath: join(dir, 'notifications.db'),
      now: () => beijingTime('2026-12-23', '08:00'),
      externalDeliver: async event => {
        external.push(event.body)
        return { delivered: false, fallbackNote: event.eventKey === 'long' ? fallback : '' }
      },
      pushSender: { async send(_sub, json) { sent.push(json) } },
    })
    try {
      svc.subscribePush({ deviceId: 'web', channel: 'web', label: 'Mac', subscription: makeFakeSub('web') })
      const emit = (eventKey: string, body: string) => svc.emit({
        eventKey, body, kind: 'schedule_ai', title: '每日晨报', sourceId: 'task',
      })
      const preview = '早'.repeat(359) + '🌅'
      const report = preview + '报'.repeat(840)
      expect((await emit('long', report)).event.body).toBe(report)
      expect((await emit('boundary', preview)).event.body).toBe(preview)
      const cap = '文'.repeat(19_999) + '📩'
      expect((await emit('limit', cap + '尾')).event.body).toBe(cap)
      expect(external).toEqual([report, preview, cap])
      expect(sent.map(json => JSON.parse(json).body)).toEqual([
        preview + '…\n' + fallback, preview, '文'.repeat(360) + '…',
      ])
      for (const json of sent) expect(Buffer.byteLength(json)).toBeLessThan(4096)
    } finally { svc.close() }
  })

  it('4) 夜间免打扰：后台报告/定时 AI 静默，纯定时提醒默认穿透且开关可关', async () => {
    const dir = makeTempDir('notify-dnd-')
    const sent: NotificationPushPayload[] = []
    const svc = new AssistantNotificationsService({
      dbPath: join(dir, 'assistant-notifications.db'),
      vapidPath: join(dir, 'vapid-keys.json'),
      now: () => beijingTime('2026-12-19', '01:30'), // 默认 23:00–07:30 内
      pushSender: {
        async send(_sub, json) {
          sent.push(JSON.parse(json) as NotificationPushPayload)
        },
      },
    })
    svc.subscribePush({ deviceId: 'dev_1', channel: 'pwa', label: 'iPhone', subscription: makeFakeSub('1') })

    const bg = await svc.emit({
      eventKey: 'bg-task:night:attempt:1',
      kind: 'bg_task',
      sourceId: 'night',
      title: '夜间调研',
      body: '报告完成',
      originDeviceId: 'dev_1',
    })
    expect(bg.dndSuppressed).toBe(true)
    expect(bg.pushSentCount).toBe(0)

    const ai = await svc.emit({
      eventKey: 'bg-task:ai:attempt:1',
      kind: 'schedule_ai',
      sourceId: 'ai',
      title: '夜间 AI 汇总',
      body: '汇总完成',
    })
    expect(ai.dndSuppressed).toBe(true)
    expect(ai.pushSentCount).toBe(0)

    const approval = await svc.emit({
      eventKey: 'approval:night', kind: 'approval', sourceId: 'pending', title: '审批', body: '请确认',
    })
    expect(approval.dndSuppressed).toBe(true)
    expect(approval.pushSentCount).toBe(0)
    expect(svc.bootstrap().unread).toContainEqual(expect.objectContaining({ kind: 'approval' }))

    const remAllowed = await svc.emit({
      eventKey: 'schedule-fire:rem1',
      kind: 'schedule_reminder',
      sourceId: 'rem1',
      title: '赶飞机',
      body: '出发去机场',
    })
    expect(remAllowed.dndSuppressed).toBe(false)
    expect(remAllowed.pushSentCount).toBe(1)

    svc.updateSettings({ allowReminderDuringDnd: false })
    const remBlocked = await svc.emit({
      eventKey: 'schedule-fire:rem2',
      kind: 'schedule_reminder',
      sourceId: 'rem2',
      title: '普通提醒',
      body: '静音',
    })
    expect(remBlocked.dndSuppressed).toBe(true)
    expect(remBlocked.pushSentCount).toBe(0)
    expect(sent).toHaveLength(1)

    svc.close()
  })

  it('5) 404/410 失效订阅自动清理，不阻塞其它正常设备；测试推送仅发目标设备', async () => {
    const dir = makeTempDir('notify-410-')
    const delivered: string[] = []
    const svc = new AssistantNotificationsService({
      dbPath: join(dir, 'assistant-notifications.db'),
      vapidPath: join(dir, 'vapid-keys.json'),
      now: () => beijingTime('2026-12-19', '12:00'),
      pushSender: {
        async send(sub) {
          if (sub.endpoint.includes('dead')) {
            throw Object.assign(new Error('Gone'), { statusCode: 410 })
          }
          delivered.push(sub.endpoint)
        },
      },
    })

    svc.subscribePush({ deviceId: 'dev_dead', channel: 'web', label: '旧浏览器', subscription: makeFakeSub('dead') })
    svc.subscribePush({ deviceId: 'dev_ok', channel: 'pwa', label: '主力手机', subscription: makeFakeSub('ok') })

    const res = await svc.emit({
      eventKey: 'schedule-fire:clean-test',
      kind: 'schedule_reminder',
      sourceId: 'clean-test',
      title: '清理验证',
      body: '测试',
    })
    expect(res.pushSentCount).toBe(1)
    expect(delivered).toEqual([makeFakeSub('ok').endpoint])

    const devices = svc.bootstrap().devices
    expect(devices.find((d) => d.deviceId === 'dev_dead')?.pushEnabled).toBe(false)
    expect(devices.find((d) => d.deviceId === 'dev_dead')?.hasSubscription).toBe(false)
    expect(devices.find((d) => d.deviceId === 'dev_ok')?.pushEnabled).toBe(true)

    const testRes = await svc.sendTest('dev_ok')
    expect(testRes).toEqual({ ok: true, sent: true })
    await expect(svc.sendTest('dev_dead')).rejects.toThrow('还没有开启系统推送')
    svc.close()
  })
})
