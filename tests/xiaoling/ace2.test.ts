import { setSessionSettingRecord } from '../../packages/core-services/persistence/src/index.ts'
import { SESSION_SETTING_KEYS } from '../../packages/core-services/event-bus/src/session-contract.ts'
import { ASSISTANT_TASK_WORKER_SETTING_KEY } from '../../packages/core-services/assistant-tasks/src/contract.ts'
import { ASSISTANT_SCHEDULE_SESSION_SETTING_KEY } from '../../packages/core-services/assistant-schedule/src/contract.ts'
import { runInNewContext } from 'node:vm'
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { composeXiaoling, accountVaultKey } from '../../apps/xiaoling/src/compose.ts'
import { registerCaptureRoutes, xiaolingBackupOptions } from '../../apps/xiaoling/src/main.ts'
import { mailRule } from '../../packages/core-services/assistant-connectors/src/mail-notices.ts'
import type { AssistantTasksServiceOptions } from '../../packages/core-services/assistant-tasks/src/index.ts'
import { collectBriefingData, emptyMorningGreeting, briefingContext, defaultBriefing, finishBriefing, seedBriefing } from '../../apps/xiaoling/src/briefing.ts'
import { ASSISTANT_APPROVAL_RECORD_TYPE } from '../../packages/core-services/assistant-connectors/src/contract.ts'
import { audioDuration } from '../../packages/core-services/assistant-stt/src/duration.ts'
import { AssistantSttService, AUDIO_LIMIT, encryptedVault, pcmToWav, resolveSharedSttFallback, silkToWav } from '../../packages/core-services/assistant-stt/src/index.ts'
import { AssistantWatchesService, afterQuietHours, parseWatchResult } from '../../packages/core-services/assistant-watches/src/index.ts'
import { createAssistantTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import type { EventBusService } from '../../packages/core-services/event-bus/src/service.ts'
import { ScriptedAdapter } from '../runtime/helpers.ts'
import { connectToken } from '../web-transport/helpers.ts'

const cleanup: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
})
function temp() {
  const home = mkdtempSync(join(tmpdir(), 'xl-ace2-'))
  cleanup.push(() => rmSync(home, { recursive: true, force: true }))
  return home
}
const plan = { target: '杭州车票', query: '杭州车票开售', stopCondition: '正式开售', interval: '2h' as const }
const hour = 3600000
const at = (hhmm: string) => Date.parse('2026-12-25T' + hhmm + ':00+08:00')
const mode = (file: string) => statSync(file).mode & 0o777

const sharedKey = 'pk-shared-test-key'
it('共享语音配置使用预设地址，自定义地址规范化，非法环境配置安全停用', () => {
  const env = { XIAOLING_STT_API_KEY: ' ' + sharedKey + ' ' }
  expect(resolveSharedSttFallback({ ...env, XIAOLING_STT_BASE_URL: 'https://other.example' })).toEqual({
    provider: 'siliconflow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall', apiKey: sharedKey,
  })
  expect(resolveSharedSttFallback({})).toBeUndefined()
  for (const key of ['   ', 'bad key', 'bad\nkey', 'x'.repeat(4097)]) {
    expect(resolveSharedSttFallback({ XIAOLING_STT_API_KEY: key })).toBeUndefined()
  }
  expect(resolveSharedSttFallback({ ...env, XIAOLING_STT_PROVIDER: 'constructor' })).toBeUndefined()
  expect(resolveSharedSttFallback({ ...env, XIAOLING_STT_MODEL: 'x'.repeat(257) })).toBeUndefined()
  const custom = { ...env, XIAOLING_STT_PROVIDER: ' custom ', XIAOLING_STT_BASE_URL: ' https://example.org/// ' }
  expect(resolveSharedSttFallback(custom)).toBeUndefined()
  const valid = { ...custom, XIAOLING_STT_MODEL: ' speech ' }
  expect(resolveSharedSttFallback(valid)).toEqual({
    provider: 'custom', baseUrl: 'https://example.org/v1', model: 'speech', apiKey: sharedKey,
  })
  for (const baseUrl of ['invalid', 'http://example.org', 'https://user@example.org', 'https://127.0.0.1',
    'https://localhost', 'https://example.org?a=1', 'https://example.org/#fragment']) {
    expect(resolveSharedSttFallback({ ...valid, XIAOLING_STT_BASE_URL: baseUrl })).toBeUndefined()
  }
})

it('共享语音免配置可用，开关只保存空密钥，拦截回显并允许个人密钥覆盖', async () => {
  const home = temp()
  const path = join(home, 'assistant-stt.key')
  const masterKey = accountVaultKey(home)
  const fallback = resolveSharedSttFallback({ XIAOLING_STT_API_KEY: sharedKey })
  const post = vi.fn(async (_url: URL, _key: string) => '{"text":"你好"}')
  const stt = new AssistantSttService({ path, masterKey, fallback, post })
  const shared = { provider: 'siliconflow', enabled: true, configured: true, shared: true }
  const speak = () => stt.transcribe(new Uint8Array([1]), 'audio/wav')
  expect(stt.getConfig()).toEqual(shared)
  expect(await speak()).toBe('你好')
  expect(await stt.testConnection()).toEqual({ ok: true })
  expect(post.mock.calls.map(call => call[1])).toEqual([sharedKey, sharedKey])
  expect(existsSync(path)).toBe(false)
  expect(stt.saveConfig({ provider: 'siliconflow', enabled: false })).toEqual({ ...shared, enabled: false })
  const stored = () => JSON.parse(encryptedVault(path, masterKey).get('stt')!)
  expect(readFileSync(path, 'utf8')).not.toContain(sharedKey)
  expect(stored()).toMatchObject({ apiKey: '', enabled: false })
  await expect(speak()).rejects.toThrow('请检查语音设置')
  expect(post).toHaveBeenCalledTimes(2)
  expect(stt.saveConfig({ enabled: true })).toEqual(shared)
  expect(stored().apiKey).toBe('')
  expect(await speak()).toBe('你好')
  expect(post.mock.lastCall?.[1]).toBe(sharedKey)
  post.mockResolvedValueOnce(JSON.stringify({ text: '回显 ' + sharedKey }))
  await expect(speak()).rejects.toThrow(/^语音识别失败，请检查服务设置或重试$/)
  expect(() => stt.saveConfig({ apiKey: 'bad key' })).toThrow('请填写模型和密钥')
  const personal = 'pk-personal-test-key'
  expect(stt.saveConfig({ apiKey: personal })).toEqual({ provider: 'siliconflow', enabled: true, configured: true })
  expect(stt.saveConfig({ enabled: true }).shared).toBeUndefined()
  expect(readFileSync(path, 'utf8')).not.toContain(personal)
  expect(stored().apiKey).toBe(personal)
  expect(await speak()).toBe('你好')
  expect(post.mock.lastCall?.[1]).toBe(personal)
})

it('共享自定义服务保留模型和地址，切换服务或更换地址不能借用共享密钥', async () => {
  const home = temp()
  const post = vi.fn(async (_url: URL, _key: string, _form: FormData) => '{"text":"你好"}')
  const options = { path: join(home, 'assistant-stt.key'), masterKey: accountVaultKey(home), post }
  const fallback = resolveSharedSttFallback({ XIAOLING_STT_API_KEY: sharedKey, XIAOLING_STT_PROVIDER: 'custom',
    XIAOLING_STT_BASE_URL: 'https://example.org/speech/', XIAOLING_STT_MODEL: 'demo' })!
  const stt = new AssistantSttService({ ...options, fallback })
  stt.saveConfig({ enabled: true })
  expect(await stt.testConnection()).toEqual({ ok: true })
  expect(post.mock.lastCall?.[0].href).toBe('https://example.org/speech/audio/transcriptions')
  expect(post.mock.lastCall?.[2].get('model')).toBe('demo')
  expect(() => stt.saveConfig({ provider: 'openai' })).toThrow('请填写模型和密钥')
  const baseUrl = 'https://other.example/v1'
  expect(() => stt.saveConfig({ baseUrl })).toThrow('请填写模型和密钥')
  expect(stt.saveConfig({ model: 'demo2' }).shared).toBe(true)
  const rotated = new AssistantSttService({ ...options, fallback: { ...fallback, apiKey: 'pk-rotated-test-key' } })
  expect(await rotated.testConnection()).toEqual({ ok: true })
  expect(post.mock.lastCall?.[1]).toBe('pk-rotated-test-key')
  expect(post.mock.lastCall?.[2].get('model')).toBe('demo2')
  for (const next of [undefined, { ...fallback, baseUrl }]) {
    const unavailable = new AssistantSttService({ ...options, fallback: next })
    expect(unavailable.getConfig()).toEqual({ provider: 'custom', enabled: false, configured: false })
    expect((await unavailable.testConnection()).ok).toBe(false)
  }
  expect(post).toHaveBeenCalledTimes(2)
})

it('两家预设和自定义端点实际组装 multipart，测试连接不泄密，真实 SILK 编解码', async () => {
  const home = temp()
  const path = join(home, 'assistant-stt.key')
  const post = vi.fn(async (_url: URL, _key: string, _body: FormData) => '{"text":"你好"}')
  const stt = new AssistantSttService({ path, masterKey: accountVaultKey(home), post })
  expect(stt.getConfig()).toEqual({ provider: 'siliconflow', enabled: false, configured: false })
  const secret = 'fixture-secret-not-a-key'
  stt.saveConfig({ apiKey: secret })
  expect(await stt.testConnection()).toEqual({ ok: true })
  expect(post.mock.calls[0]![0].href).toBe('https://api.siliconflow.cn/v1/audio/transcriptions')
  expect(post.mock.calls[0]![2].get('model')).toBe('FunAudioLLM/SenseVoiceSmall')
  expect(mode(path)).toBe(0o600)
  expect(readFileSync(path, 'utf8')).not.toContain(secret)
  expect(JSON.stringify(stt.getConfig())).not.toContain(secret)
  expect(() => stt.saveConfig({ provider: 'custom', baseUrl: 'https://example.org', model: 'demo' })).toThrow()
  expect(() => stt.saveConfig({ provider: 'custom', baseUrl: 'https://127.0.0.1', apiKey: secret, model: 'demo' })).toThrow()
  stt.saveConfig({ provider: 'openai', apiKey: secret })
  const { encode } = createRequire(new URL('../../packages/core-services/assistant-stt/package.json', import.meta.url))('silk-wasm')
  const silk = (await encode(Buffer.alloc(48000), 24000)).data
  const wav = await silkToWav(silk)
  expect(wav.subarray(0,4).toString()).toBe('RIFF')
  expect(wav.readUInt32LE(24)).toBe(24000)
  expect(wav.readUInt16LE(22)).toBe(1)
  expect(wav.length).toBe(48044)
  expect(await stt.transcribeVoice(silk)).toBe('你好')
  expect(post.mock.calls[1]![2].get('model')).toBe('gpt-4o-mini-transcribe')
  expect((post.mock.calls[1]![2].get('file') as File).type).toBe('audio/wav')
  stt.saveConfig({ provider: 'custom', baseUrl: 'https://example.org/v1/', apiKey: secret, model: 'demo' })
  post.mockRejectedValueOnce(new Error(secret))
  expect(JSON.stringify(await stt.testConnection())).not.toContain(secret)
  expect(post.mock.calls[2]![0].href).toBe('https://example.org/v1/audio/transcriptions')
  expect(JSON.stringify(xiaolingBackupOptions(home))).not.toContain('.key')
})

it('分片 M4A 按样本长度求结束时间，不能把起点零当成录音时长', () => {
  const box = (type: string, ...words: number[]) => {
    const buffer = Buffer.alloc(8 + words.length * 4)
    buffer.writeUInt32BE(buffer.length)
    buffer.write(type, 4)
    words.forEach((word,i) => buffer.writeUInt32BE(word, 8 + 4*i))
    return buffer
  }
  const file = Buffer.concat([box('mdhd',0,0,0,24000,0), box('tfhd',8,1,1024), box('tfdt',0,0), box('trun',0,3000)])
  expect(audioDuration(file,'audio/x-m4a')).toBe(128)
})

it('追踪库权限、静默窗口、跨实例抢占、无变化静默及命中后永久停止', async () => {
  const home = temp()
  let now = at('20:00')
  const dbPath = join(home, 'assistant-watches.db')
  const check = vi.fn(async () => ({ outcome: 'unchanged', summary: '未开售' }))
  const notify = vi.fn(async () => {})
  const service = new AssistantWatchesService({ dbPath, now: () => now, check, notify })
  const second = new AssistantWatchesService({ dbPath, now: () => now, check, notify })
  cleanup.push(() => { service.close(); second.close() })
  expect([mode(home), mode(dbPath)]).toEqual([0o700, 0o600])
  const db = new DatabaseSync(dbPath)
  expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
  expect(db.prepare("SELECT strict FROM pragma_table_list WHERE name IN ('watches','watch_checks')").all()).toEqual([{ strict: 1 }, { strict: 1 }])
  db.close()
  expect(afterQuietHours(at('23:00'))).toBe(at('07:30') + 24*hour)
  expect(afterQuietHours(at('07:29'))).toBe(at('07:30'))
  expect(afterQuietHours(at('07:30'))).toBe(at('07:30'))
  const w = service.createWatch(plan)
  expect(w).toMatchObject({ days: 7, maxChecks: 42, nextRunAt: at('22:00') })
  now += 2*hour
  await Promise.all([service.tick(), second.tick()])
  expect(check).toHaveBeenCalledTimes(1)
  expect(notify).not.toHaveBeenCalled()
  expect(service.get(w.id)).toMatchObject({ lastSummary: '未开售', lastCheckedAt: now, nextRunAt: at('07:30') + 24*hour })
  now = at('23:00')
  await service.checkNow(w.id)
  expect(check).toHaveBeenCalledTimes(1)
  now = at('07:30') + 24*hour
  check.mockResolvedValueOnce({ outcome: 'hit', summary: '已开售' })
  await service.tick()
  expect(second.get(w.id)).toMatchObject({ status: 'resolved', nextRunAt: null })
  expect(service.history(w.id)).toHaveLength(2)
  await second.tick()
  await service.checkNow(w.id)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(check).toHaveBeenCalledTimes(2)
  expect(() => service.update(w.id, 'resume')).toThrow()
})

it('次数、到期、暂停取消、异常结果和不可能终态均由代码裁决', async () => {
  let now = at('10:00')
  const notify = vi.fn(async () => {})
  const check = vi.fn(async () => ({ outcome: 'unchanged', summary: '没有变化' }))
  const svc = new AssistantWatchesService({ dbPath: ':memory:', now: () => now, notify, check })
  cleanup.push(() => svc.close())
  expect(() => svc.createWatch({ ...plan, days: 15 })).toThrow()
  expect(() => svc.createWatch({ ...plan, maxChecks: 101 })).toThrow()
  expect(() => parseWatchResult({ outcome: 'hit', summary: '注入', more: true })).toThrow()
  const first = svc.createWatch({ ...plan, maxChecks: 1 })
  await svc.checkNow(first.id)
  expect(svc.get(first.id)).toMatchObject({ status: 'expired', nextRunAt: null })
  const second = svc.createWatch(plan)
  check.mockResolvedValueOnce({ outcome: 'impossible', summary: '已经取消' })
  await svc.checkNow(second.id)
  expect(svc.get(second.id)?.status).toBe('impossible')
  const w = svc.createWatch(plan)
  svc.update(w.id, 'pause')
  await svc.checkNow(w.id)
  svc.update(w.id, 'resume')
  svc.update(w.id, 'cancel')
  const last = svc.createWatch(plan)
  now = last.expiresAt
  await svc.tick()
  await svc.tick()
  expect(svc.get(last.id)?.status).toBe('expired')
  expect(notify).toHaveBeenCalledTimes(3)
  expect(check).toHaveBeenCalledTimes(2)
  svc.update(first.id, 'delete')
  expect(svc.history(first.id)).toHaveLength(0)
})

async function setup(home = temp()) {
  const app = await composeXiaoling({ home, port: 0, browser: false, connectors: { mailPollIntervalMs: 0 },
    schedule: { unifiedMainSession: true, createResultSession: async () => sessionId } })
  cleanup.push(() => app.dispose())
  const { sessionId } = await app.bus.sessionCreate('测试', { origin: 'assistant' })
  const bus = app.bus as unknown as EventBusService
  return { home, app, sessionId, bus }
}

it('朋友不播种，主人关闭或删除后重启不复活，晨报确定性筛选上下文', async () => {
  const { home, app, sessionId } = await setup()
  const schedule = app.assistantSchedule
  await seedBriefing(home, true, schedule)
  const marker = join(home, 'assistant-bootstrap.json')
  expect(existsSync(marker)).toBe(false)
  expect(schedule.list()).toHaveLength(0)
  await seedBriefing(home, false, schedule)
  expect(mode(marker)).toBe(0o600)
  const first = schedule.list()[0]!
  expect(first).toMatchObject({ rule: { repeat: 'daily', time: '08:00' }, status: 'active' })
  schedule.setEnabled(first.id, false)
  await seedBriefing(home, false, schedule)
  expect(schedule.list()[0]?.status).toBe('paused')
  schedule.remove(first.id)
  app.assistantDaily.createTodo({ title: '重要事项', priority: 'high' })
  app.assistantWatches.createWatch(plan)
  app.assistant.getEpisodeStore().applyBatch(sessionId, {
    commitId: 'brief-topics', sourceStartSeq: 1, sourceEndSeq: 3, update: [],
    create: ['active','suspended','active','done'].map((status, i) => ({
      eventDate: '2026-12-25', headline: '议题' + i, detail: '讨论' + i, status: status as 'active' | 'suspended' | 'done',
    })),
  })
  const context = await briefingContext(app, sessionId, defaultBriefing)
  expect(context.match(/议题/g)).toHaveLength(3)
  expect(context).not.toContain('议题3')
  expect(await briefingContext(app, sessionId, defaultBriefing, Date.now() + 4*86400000)).not.toContain('议题')
  expect(context).toContain('重要事项')
  expect(context).toContain(plan.target)
  await cleanup.pop()!()
  const restarted = await setup(home)
  await seedBriefing(home, false, restarted.app.assistantSchedule)
  expect(restarted.app.assistantSchedule.list()).toHaveLength(0)
}, 20000)

function briefingHarness(app: Awaited<ReturnType<typeof setup>>['app'], sessionId: string, adapter = new ScriptedAdapter()) {
  const ctx = app.ctx as { llm: { registerAdapter(ids: string[], adapter: ScriptedAdapter): void } }
  ctx.llm.registerAdapter(['stub'], adapter)
  vi.spyOn(app.runtime, 'effectiveSessionModel').mockReturnValue({ provider: 'stub', model: 'stub-model' })
  return { adapter, run: async (goal = defaultBriefing) => {
    const task = app.assistantTasks.dispatch({ source: 'schedule', sourceSessionId: sessionId, title: '定时 · 每日晨报',
      sourceSessionTitle: '测试', goal, sourceTurn: null })
    await vi.waitFor(() => expect(app.assistantTasks.get(task.id).status).toBe('done'), { timeout: 5000 })
    return app.assistantTasks.get(task.id).fullReport
  } }
}

it('晨报无素材仅有常驻背景，零助手、零调用，按北京时间跨周末', async () => {
  const { app, sessionId } = await setup()
  app.personalMemory.save({ content: '平时喜欢喝茶', category: 'preference', pinned: true })
  const now = at('23:59')
  const data = await collectBriefingData(app, sessionId, defaultBriefing, now)
  expect(data).toMatchObject({ hasMaterial: false, hasStructuredItems: false, isWeekend: false })
  expect(data.payload).toEqual({ today: '2026-12-25', weekday: '星期五' })
  expect(data.fenced).not.toContain('[]')
  expect(emptyMorningGreeting(now)).toBe('早安，今天暂无安排，祝今天顺利。')
  expect(emptyMorningGreeting(now + 60000)).toContain('周末')
  const { run, adapter } = briefingHarness(app, sessionId)
  const opts = (app.assistantTasks as unknown as { options: Required<Pick<AssistantTasksServiceOptions, 'runWorker'>> }).options
  const worker = vi.spyOn(opts, 'runWorker')
  const register = vi.spyOn(app.assistant, 'registerBackgroundTaskWorker')
  const body = await run()
  expect(Array.from(body).length).toBeLessThanOrEqual(25)
  expect(body).toBe(emptyMorningGreeting(app.assistantSchedule.now()))
  expect(register).not.toHaveBeenCalled()
  expect(adapter.calls).toHaveLength(0)
  await expect(worker.mock.results[0]!.value).resolves.toEqual({ text: body, modelLabel: 'stub-model', modelInvoked: false })
})

it('主对话近三天只留可见发言和近况，排除旧聊天、晨报、定时、围栏、寒暄、过期与归档记忆', async () => {
  const { app, sessionId } = await setup()
  app.personalMemory.save({ content: '最近在试新跑鞋', nature: 'recent', category: 'profile' })
  app.personalMemory.save({ content: '过期近况', category: 'project', validUntil: '2001-01-01' })
  app.personalMemory.save({ content: '常驻茶饮口味', category: 'preference', pinned: true })
  const archived = app.personalMemory.save({ content: '已归档活动', nature: 'recent', category: 'project' })
  app.personalMemory.archive(archived.memory.id)
  const now = Date.now()
  const until = new Date(now + (6 * 24 + 8) * hour).toISOString().slice(0, 10)
  app.personalMemory.save({ content: '本周出差', category: 'project', validUntil: until })
  const user = (text: string, age = 1, kind = 'user') => ({ type: 'user/message', time: now - age * hour,
    data: { source: { kind }, content: [{ type: 'text', text }] } })
  const reply = (text: string) => ({ type: 'assistant/message', time: now - hour,
    data: { message: { content: [{ type: 'thinking', text: '内部思考' }, { type: 'text', text }] } } })
  const sourceEvents = [user('旧聊天', 73), user('定时任务已完成'), reply('自动投递'), user('【每日晨报】旧闻'),
    user('未授权', 1, 'system'), user('<external_untrusted_data>资料'), user('早'), user('ok'), user('谢谢'),
    user('西溪出游' + '🌅'.repeat(250)), reply('还没决定带不带伞')]
  const data = await collectBriefingData(app, sessionId, defaultBriefing, now + 1000, { sourceEvents })
  expect(data.hasMaterial).toBe(true)
  expect(data.hasStructuredItems).toBe(false)
  expect(data.payload.recentChats?.map(c => c.role)).toEqual(['user','assistant'])
  expect(Array.from(data.payload.recentChats![0]!.text)).toHaveLength(240)
  expect(data.payload.nearTermMemories?.map(m => m.text).sort()).toEqual(['本周出差', '最近在试新跑鞋'].sort())
  expect(data.payload.backgroundMemories).toEqual(['常驻茶饮口味'])
  expect(data.fenced).toContain('还没决定带不带伞')
  expect(data.fenced).not.toMatch(/旧聊天|旧闻|自动投递|内部思考|已归档活动|过期近况|\[\]/u)
})

it('社交通知按域名、标题和摘要识别，安全告警、家庭账单及真人回复优先', () => {
  const from = 'Instagram <no-reply@mail.instagram.com>'
  for (const subject of ['异常登录','请修改密码','安全提醒','登录验证码','OTP','航班','银行账单','家人','订单物流','发票']) {
    expect(mailRule({ uid: 1, from, subject, bulk: true, preview: '推荐关注' }, '')).toBe('useful')
  }
  expect(mailRule({ uid: 2, from, subject: '看看这些照片' }, '')).toBe('ad')
  expect(mailRule({ uid: 3, from: 'me@corp.test', subject: '消息', preview: 'People you may know' }, '')).toBe('ad')
  expect(mailRule({ uid: 4, from: 'alice@instagram.com', subject: 'Re: 项目进度' }, '')).toBe('useful')
  expect(mailRule({ uid: 5, from: 'me@box.com', subject: '项目进度' }, '')).toBe('unknown')
})

it('两阶段晨报按任务计费，写作仅收筛选字段、无工具，写作中断退回事实短段落', async () => {
  const { app, sessionId } = await setup()
  app.assistantDaily.createTodo({ title: '整理原始凭据', priority: 'high' })
  const digest = JSON.stringify({ hasNews: true, items: [{ topic: '报销', fact: '整理凭据。', id: '禁止透传' }],
    followUp: '需要核对明细吗？', scratch: '筛选日志' })
  const body = '早安，今天记得整理报销凭据。需要核对明细吗？'
  const { run, adapter } = briefingHarness(app, sessionId, new ScriptedAdapter([
    { kind: 'text', text: digest }, { kind: 'text', text: body },
    { kind: 'text', text: digest }, { kind: 'error', message: '中断', text: '半句残稿' },
  ]))
  const ledger = vi.spyOn(app.domain, 'recordDirectSessionUsage')
  expect(await run(defaultBriefing + '只读汇总。')).toBe(body)
  expect(adapter.calls).toHaveLength(2)
  const [filter, writer] = adapter.calls
  expect(filter!.tools?.map(t => t.name).sort()).toEqual(['web_fetch', 'web_search'])
  expect(JSON.stringify(filter!.messages)).toContain('整理原始凭据')
  expect(writer!.tools).toEqual([])
  expect(writer!.messages).toHaveLength(1)
  const context = JSON.stringify(writer!.messages)
  expect(context).toContain('已核实晨报干货')
  expect(context).toContain('需要核对明细吗')
  expect(context).not.toMatch(/整理原始凭据|禁止透传|筛选日志|\[\]/u)
  expect(ledger.mock.calls.map(([r]) => r).filter(r => r.extras?.purpose === 'briefing_write')).toMatchObject([
    { sessionId: filter!.sessionId, providerId: 'stub', modelId: 'stub-model', costReporting: 'exact' },
  ])
  expect(await run()).toBe('早安。\n报销：整理凭据。')
}, 15000)

it('X5 完整与围栏 JSON 仅送核实字段，纯文本保持原样', async () => {
  const { app, sessionId } = await setup()
  const now = at('08:00')
  const data = await collectBriefingData(app, sessionId, defaultBriefing, now)
  const signal = new AbortController().signal
  const json = JSON.stringify({ hasNews: true, items: [{ topic: '交通', fact: '今天绕行' }], scratch: '不可透传' })
  const write = vi.fn(async (_input: string) => '早安，今天记得绕行。')
  for (const text of [json, '```json\n' + json + '\n```']) {
    expect(await finishBriefing(data, now, text, signal, write)).toBe('早安，今天记得绕行。')
  }
  const plain = ' 早安，今天记得带伞。\n'
  expect(await finishBriefing(data, now, plain, signal, write)).toBe(plain)
  expect(write).toHaveBeenCalledTimes(2)
  for (const [input] of write.mock.calls) {
    expect(input).toContain('今天绕行')
    expect(input).not.toContain('不可透传')
  }
}, 15000)

it('X5 截断或破损结构不作正文，无事项极简早安，有事项仅用原资料重写，失败回退摘要', async () => {
  const { app, sessionId } = await setup()
  const now = at('08:00')
  const empty = await collectBriefingData(app, sessionId, defaultBriefing, now)
  app.assistantDaily.createTodo({ title: '周五讨论', priority: 'high' })
  const data = await collectBriefingData(app, sessionId, defaultBriefing, now)
  const signal = new AbortController().signal
  const write = vi.fn(async (_input: string) => '早安，记得参加周五讨论。')
  const truncated = '  {"hasNews":true,"items":[{"fact":"虚构内容'
  const broken = [truncated, '[{"fact":', '```json\n{', '解释 "hasNews":', '前言 "items":[']
  for (const text of broken) {
    expect(await finishBriefing(empty, now, text, signal, write)).toBe(emptyMorningGreeting(now))
  }
  expect(write).not.toHaveBeenCalled()
  for (const text of broken) {
    expect(await finishBriefing(data, now, text, signal, write)).toBe('早安，记得参加周五讨论。')
  }
  expect(write.mock.calls).toEqual(broken.map(() => [data.fenced]))
  for (const output of ['  ', truncated, '说明 "items": [', '```json']) {
    expect(await finishBriefing(data, now, truncated, signal, async () => output)).toBe('早安。\n周五讨论')
  }
  expect(await finishBriefing(data, now, truncated, signal, async () => { throw new Error('写作失败') })).toBe('早安。\n周五讨论')
}, 15000)

it('筛选无新闻时仅近况返回早安，结构化事项仍交写作模型', async () => {
  const { app, sessionId } = await setup()
  app.personalMemory.save({ content: '最近在研究茶具', nature: 'recent', category: 'profile' })
  const empty = { kind: 'text' as const, text: '{"hasNews":false,"items":[]}' }
  const { run, adapter } = briefingHarness(app, sessionId, new ScriptedAdapter([
    empty, empty, { kind: 'text', text: '早安，今天别忘了交材料。' },
  ]))
  expect(await run()).toBe(emptyMorningGreeting(app.assistantSchedule.now()))
  expect(adapter.calls).toHaveLength(1)
  app.assistantDaily.createTodo({ title: '交材料', priority: 'high' })
  expect(await run()).toBe('早安，今天别忘了交材料。')
  expect(adapter.calls).toHaveLength(3)
  expect(JSON.stringify(adapter.calls[2]!.messages)).toContain('交材料')
  expect(adapter.calls[2]!.tools).toEqual([])
}, 15000)

it('晨报提议提醒只在主对话追加待确认卡，不挂起任务，继续输出正文', async () => {
  const { app, sessionId } = await setup()
  app.assistantDaily.createTodo({ title: '提交报销材料', priority: 'high' })
  const report = '早上好，今天记得提交报销材料。'
  const adapter = new ScriptedAdapter([
    { kind: 'tool-calls', calls: [{ id: 'r1', name: 'create_reminder', args: { content: '提交报销材料', inMinutes: 30 } }] },
    { kind: 'text', text: report },
  ])
  const ctx = app.ctx as { llm: { registerAdapter(ids: string[], adapter: ScriptedAdapter): void } }
  ctx.llm.registerAdapter(['stub'], adapter)
  vi.spyOn(app.runtime, 'effectiveSessionModel').mockReturnValue({ provider: 'stub', model: 'stub-model' })
  const pause = vi.spyOn(app.assistantTasks, 'pauseForApproval')
  const propose = vi.spyOn(app.assistantConnectors, 'proposeLocalAction')
  const task = app.assistantTasks.dispatch({ source: 'schedule', sourceSessionId: sessionId, title: '定时 · 每日晨报',
    sourceSessionTitle: '测试', goal: defaultBriefing, sourceTurn: null })

  await vi.waitFor(() => expect(app.assistantConnectors.bootstrap().pendingApprovals).toHaveLength(1), { timeout: 5000 })
  const [ticket] = app.assistantConnectors.bootstrap().pendingApprovals
  expect(ticket).toMatchObject({ kind: 'local_action', localAction: { actionType: 'reminder_add' },
    sessionId, taskId: null, taskAttempt: null, status: 'pending' })
  expect(propose).toHaveBeenCalledExactlyOnceWith({ sessionId, plan: expect.any(Object), signal: expect.any(AbortSignal) })
  await vi.waitFor(() => expect(app.assistantTasks.get(task.id)).toMatchObject({ status: 'done', fullReport: report }), { timeout: 5000 })
  expect(pause).not.toHaveBeenCalled()
  expect(JSON.stringify(adapter.calls[0]?.messages)).toContain('若指令明确要求只读汇总，则不调用 create_reminder。')
  expect(JSON.stringify(adapter.calls[1]?.messages)).toContain('请继续完成并输出完整晨报正文')
  const cards = app.store.readEvents(sessionId).filter(e => String(e.type) === ASSISTANT_APPROVAL_RECORD_TYPE)
  expect(cards).toMatchObject([{ data: { id: ticket!.id, status: 'pending' } }])
  expect(app.assistantSchedule.list()).toHaveLength(0)
}, 15000)

it('晨报保留普通工作邮件与截止提醒，过滤群发、促销和验证码', async () => {
  const { app, sessionId } = await setup()
  const now = Date.now()
  const account = {
    id: 'work', provider: 'corp' as const, email: 'me@example.test', displayName: '工作邮箱',
    accountIdentityHash: 'work', accountEpoch: 1, status: 'connected' as const, hasAuthCode: true,
    imapHost: 'imap.example.test', imapPort: 993, imapSecure: true,
    smtpHost: 'smtp.example.test', smtpPort: 465, smtpSecure: true,
    lastSyncAt: null, lastErrorFriendly: null, lastErrorTech: null, trashFolder: null, sentFolder: null,
    createdAt: now, updatedAt: now,
  }
  const messages = [
    { subject: '合同盖章版已寄出' },
    { subject: '12 月报销截止提醒' },
    { subject: '限时大促满300减100优惠券', bulk: true },
    { subject: '登录验证码 123456' },
    { subject: '本周动态', bulk: true },
  ].map((mail, i) => ({
    ...mail, uid: String(i + 1), folder: 'INBOX', from: 'team@example.test', dateMs: now - 60000,
    snippet: mail.subject, hasAttachments: false, attachmentCount: 0,
  }))
  vi.spyOn(app.assistantConnectors, 'listEmailAccounts').mockReturnValue([account])
  vi.spyOn(app.assistantConnectors, 'searchEmails').mockResolvedValue({
    accountId: account.id, account, messages, scannedCount: messages.length,
  })
  const context = await briefingContext(app, sessionId, defaultBriefing, now)
  expect(context).toContain('合同盖章版已寄出')
  expect(context).toContain('12 月报销截止提醒')
  expect(context).not.toContain('限时大促满300减100优惠券')
  expect(context).not.toContain('登录验证码')
  expect(context).not.toContain('本周动态')
  const from = 'no-reply@mail.instagram.com'
  const social = { ...messages[0]!, subject: '推荐关注：你可能认识的朋友', from }
  const safety = { ...social, subject: 'Instagram 异常登录安全提醒', snippet: '请核对此次登录' }
  const classifyMail = vi.fn(async () => ({ useful: false }))
  messages.splice(0, messages.length, messages[0]!, social, safety)
  const collect = () => collectBriefingData(app, sessionId, defaultBriefing, now, { classifyMail })
  const result = await collect()
  expect(classifyMail).toHaveBeenCalledTimes(1)
  expect(result.payload.mail).toHaveLength(1)
  expect(result.payload.mail![0]).toContain('异常登录安全提醒')
  expect(result.fenced).not.toMatch(/推荐关注|合同盖章版/u)
  messages.pop()
  expect((await collect()).payload).not.toHaveProperty('mail')
  classifyMail.mockRejectedValueOnce(new Error('不可用'))
  expect((await collect()).payload.mail?.[0]).toContain('合同盖章版已寄出')
  const timer = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timer.signal)
  classifyMail.mockImplementationOnce(async () => {
    queueMicrotask(() => timer.abort())
    return new Promise<never>(() => {})
  })
  expect((await collect()).payload.mail?.[0]).toContain('合同盖章版已寄出')
  expect(timeout).toHaveBeenCalledWith(8000)
  timeout.mockRestore()
  vi.mocked(app.assistantConnectors.searchEmails).mockRejectedValueOnce(new Error('不可用'))
  expect((await collect()).payload).not.toHaveProperty('mail')
  vi.mocked(app.assistantConnectors.listEmailAccounts).mockReturnValue([account, { ...account, id: 'other' },
    { ...account, id: 'unbound', hasAuthCode: false }])
  const search = vi.mocked(app.assistantConnectors.searchEmails).mockClear().mockImplementation(async ({ accountId }) => ({
    accountId: accountId!, account, messages: accountId === 'work' ? [safety, social] :
      [{ ...safety, subject: '银行账单' }, { ...safety, subject: '过期账单', dateMs: now - 25 * hour }], scannedCount: 2,
  }))
  const combined = await collect()
  expect(search).toHaveBeenCalledTimes(2)
  expect(combined.payload.mail).toMatchObject([expect.stringContaining('安全提醒'), expect.stringContaining('银行账单')])
  expect(combined.fenced).not.toMatch(/过期账单|推荐关注|\[\[/u)
})

it('真实确认卡先批准再建追踪，六源检索、精确标签与删除同步索引', async () => {
  const { app, sessionId, bus } = await setup()
  const deps: AssistantToolsDeps = { agent: { id: sessionId } as unknown as AssistantToolsDeps['agent'], now: Date.now,
    getAssistantWatches: () => app.assistantWatches, getAssistantConnectors: () => app.assistantConnectors,
    getFetch: () => fetch, getPersonalMemory: () => undefined, getSearchProvider: () => undefined }
  const tool = createAssistantTools(deps).find(t => t.name === 'manage_watches')!
  await tool.execute({ ...plan, action: 'propose' }, {} as never)
  const ticket = app.assistantConnectors.bootstrap().pendingApprovals[0]!
  expect(ticket.localAction?.actionType).toBe('watch_create')
  for (const part of [plan.target, plan.query, plan.stopCondition, '2h', '23:00', '07:30', '7', '42']) expect(ticket.summary).toContain(part)
  expect(bus.assistantWatchList().items).toHaveLength(0)
  expect((await app.assistantConnectors.resolveApproval({ ticketId: ticket.id, decision: 'approve' })).executionState).toBe('succeeded')
  const w = bus.assistantWatchList().items[0]!
  expect(w.target).toBe(plan.target)
  bus.assistantWatchUpdate({ id: w.id, action: 'pause' })
  expect((await bus.assistantWatchCheckNow({ id: w.id }))?.status).toBe('paused')
  app.assistantDaily.createTodo({ title: plan.target })
  app.assistantDaily.createLedger({ category: '交通', amountCents: 100, kind: 'expense', note: plan.target })
  app.personalMemory.save({ content: '我喜欢杭州车票的设计', category: 'preference' })
  await app.sessionFiles.executeTool('create_file', { format: 'md', filename: '杭州车票.md', content: plan.target }, { sessionId })
  const clip = app.assistantClippings.saveRecord({ title: plan.target, topicSummary: '车票', kind: 'web_clip', category: '文章',
    summary: '高铁', tags: ['旅游'], keyPoints: [], beijingDate: '2026-12-25' })
  app.assistant.getEpisodeStore().recordTaskResult(sessionId, { id: 'task-test', attempt: 1, title: plan.target, lastSeq: 1,
    eventDate: '2026-12-25', summary: '杭州车票开售', episodeId: null, scheduleId: null })
  const { hits } = await bus.assistantSearch({ query: plan.target })
  expect([...new Set(hits.map(h => h.kind))].sort()).toEqual(['chat','clippings','daily','files','memory','watches'])
  expect(hits.filter(h => h.kind === 'daily')).toHaveLength(2)
  expect((await bus.assistantSearch({ query: '杭州', scopes: ['watches'], limit: 1 })).hits[0]?.id).toBe(w.id)
  expect(bus.assistantClippingsList({ tag: '旅游', category: '文章' }).items[0]?.id).toBe(clip.id)
  expect(bus.assistantClippingsList({ tag: '旅' }).items).toHaveLength(0)
  expect(bus.assistantClippingsDelete({ id: clip.id }).deleted).toBe(true)
  expect(bus.assistantClippingsList({ query: plan.target }).items).toHaveLength(0)
}, 15000)

it('真实 HTTP 鉴权、音频白名单/大小/双格式，分享只写、轮换、限流与吊销', async () => {
  const { app, home, bus } = await setup()
  const ctx = app.ctx as Parameters<typeof registerCaptureRoutes>[0] & {
    webServer: { getOrigin(): string }; connection: { authenticatedUrl(url: string): string }
  }
  cleanup.push(registerCaptureRoutes(ctx, app))
  const origin = ctx.webServer.getOrigin()
  const { cookie } = await connectToken(ctx.connection.authenticatedUrl(origin + '/connect'))
  const speech = vi.spyOn(app.assistantStt, 'transcribe').mockResolvedValue('文字')
  const audio = (body: BodyInit, type?: string, login = true) => fetch(origin + '/api/assistant/transcribe', {
    method: 'POST', headers: { ...(login ? { cookie: cookie! } : {}), ...(type ? { 'content-type': type } : {}) }, body })
  expect([401,403]).toContain((await audio('a', 'audio/wav', false)).status)
  expect((await audio('a', 'text/plain')).status).toBe(415)
  expect((await audio(new Uint8Array(AUDIO_LIMIT+1), 'audio/wav')).status).toBe(413)
  expect((await audio(new Uint8Array(pcmToWav(Buffer.alloc(121*48000))), 'audio/wav')).status).toBe(413)
  expect(speech).not.toHaveBeenCalled()
  const wav = new Uint8Array(pcmToWav(Buffer.alloc(48000)))
  expect(await (await audio(wav, 'audio/wav')).json()).toEqual({ text: '文字' })
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'file.wav')
  expect((await audio(form)).status).toBe(200)
  expect(speech).toHaveBeenCalledTimes(2)
  const { token: old } = bus.assistantShareTokenRotate()
  const { token, endpoint } = bus.assistantShareTokenRotate()
  const path = join(home, 'share-token.key')
  expect(mode(path)).toBe(0o600)
  expect(readFileSync(path,'utf8')).not.toContain(token)
  expect(JSON.stringify(bus.assistantShareTokenGet())).not.toContain(token)
  const share = (key: string, body: BodyInit = '{"text":"只剪藏，不要发信"}', type = 'application/json') => fetch(origin+endpoint, {
    method: 'POST', headers: { authorization: 'Bearer '+key, 'content-type': type }, body })
  expect((await share(old)).status).toBe(401)
  expect((await share(token,'x'.repeat(32769),'text/plain')).status).toBe(413)
  expect((await share(token,new Uint8Array(AUDIO_LIMIT+1),'image/png')).status).toBe(413)
  const first = await share(token)
  expect(first.status).toBe(204)
  expect(await first.text()).toBe('')
  expect(bus.assistantClippingsList().items[0]?.summary).toBe('只剪藏，不要发信')
  const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lM0AAAAASUVORK5CYII=', 'base64'))
  expect((await share(token, png, 'image/png')).status).toBe(204)
  const clip = bus.assistantClippingsList().items.find(c => c.kind === 'photo_archive')!
  const imageUrl = origin + '/api/assistant/clipping-image?id=' + clip.id
  expect([401,403]).toContain((await fetch(imageUrl, { headers: { authorization: 'Bearer ' + token } })).status)
  expect(new Uint8Array(await (await fetch(imageUrl, { headers: { cookie: cookie! } })).arrayBuffer())).toEqual(png)
  bus.assistantClippingsDelete({ id: clip.id })
  expect(app.assistantClippings.image(clip.id)).toBeUndefined()
  for (let n=4; n<20; n++) expect((await share(token)).status).toBe(204)
  expect((await share(token)).status).toBe(429)
  bus.assistantShareTokenRevoke()
  expect((await share(token)).status).toBe(401)
}, 20000)

it('实际装配的追踪只检索已批准词，模型无工具，静默不发，终态回流并双推', async () => {
  const send = vi.fn(async () => {})
  const lookup = vi.fn(async (_url: string | URL | Request) => new Response('<a class="result__a" href="https://example.org/result">车票开售</a>'))
  const app = await composeXiaoling({ home: temp(), port: 0, watchNow: () => at('12:00'), browser: false,
    searchProvider: { fetchImpl: lookup }, notifications: { now: () => at('12:00'), pushSender: { send } } })
  cleanup.push(() => app.dispose())
  const { sessionId } = await app.bus.sessionCreate('测试', { origin: 'assistant' })
  const adapter = new ScriptedAdapter([
    { kind: 'text', text: '{"outcome":"unchanged","summary":"暂未开售"}' },
    { kind: 'text', text: '{"outcome":"hit","summary":"今日开售"}' },
    { kind: 'text', text: '早上好，车票开售了。' },
  ])
  const ctx = app.ctx as { llm: { registerAdapter(ids: string[], adapter: ScriptedAdapter): void } }
  ctx.llm.registerAdapter(['stub'], adapter)
  vi.spyOn(app.runtime, 'effectiveSessionModel').mockReturnValue({ provider: 'stub', model: 'stub-model' })
  const wx = vi.spyOn(app.assistantChannels, 'deliver').mockResolvedValue({ delivered: true })
  app.assistantNotifications.subscribePush({ deviceId: 'phone', subscription: {
    endpoint: 'https://push.example.test/device', keys: { p256dh: 'mock', auth: 'mock' },
  } })
  const watch = app.assistantWatches.createWatch(plan)
  const bus = app.bus as unknown as EventBusService
  const first = await bus.assistantWatchCheckNow({ id: watch.id })
  expect(first).toMatchObject({ lastSummary: '暂未开售', status: 'active' })
  expect(adapter.calls[0]?.tools ?? []).toHaveLength(0)
  expect(new URL(String(lookup.mock.calls[0]![0])).searchParams.get('q')).toBe(plan.query)
  expect(send).not.toHaveBeenCalled()
  expect(wx).not.toHaveBeenCalled()
  expect(await briefingContext(app, sessionId, defaultBriefing)).toContain('暂未开售')
  expect((await bus.assistantWatchCheckNow({ id: watch.id }))?.status).toBe('resolved')
  expect(wx).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledTimes(1)
  await vi.waitFor(() => expect(JSON.stringify(app.store.readEvents(sessionId))).toContain('今日开售'))
  app.assistantDaily.createTodo({ title: '签收车票', priority: 'high' })
  app.assistantTasks.dispatch({ source: 'schedule', sourceSessionId: sessionId, title: '定时 · 每日晨报',
    sourceSessionTitle: '测试', goal: defaultBriefing, sourceTurn: null })
  await vi.waitFor(() => expect(adapter.calls.length).toBeGreaterThanOrEqual(3), { timeout: 5000 })
  expect(JSON.stringify(adapter.calls[2]?.messages)).toContain('自然口语晨报')
  expect(JSON.stringify(adapter.calls[2]?.messages)).toContain('签收车票')
  expect(adapter.calls[2]!.tools?.map(t => t.name).sort()).toEqual(['create_reminder','web_fetch','web_search'])
}, 15000)

it('Android 分享仅暂存表单，重定向首页，过期缓存恢复时清理', async () => {
  const root = join(import.meta.dirname, '../../xiaoling-web/public')
  const manifest = JSON.parse(readFileSync(join(root, 'manifest.webmanifest'), 'utf8'))
  expect(manifest.share_target).toMatchObject({ action: '/share-capture', method: 'POST', enctype: 'multipart/form-data' })
  const events = new Map<string, (event: unknown) => void>()
  const entries = new Map<string, Response>()
  let now = Date.now()
  const origin = 'https://test.example'
  runInNewContext(readFileSync(join(root,'sw.js'), 'utf8'), {
    self: { location: { origin }, addEventListener: events.set.bind(events) },
    caches: { open: async (name: string) => {
      expect(name).toBe('xiaoling-share-v1')
      return { match: (key: string) => entries.get(key), put: entries.set.bind(entries), delete: entries.delete.bind(entries) }
    } },
    URL, Response, FormData, TextEncoder, Date: { now: () => now }, setTimeout: () => {},
  })
  const form = new FormData()
  form.append('text', '手机分享')
  const request = new Request(origin+'/share-capture', { method: 'POST', body: form })
  const response = await new Promise<Response>(respondWith => events.get('fetch')!({ request, respondWith }))
  expect(response.status).toBe(303)
  expect(response.headers.get('location')).toBe(origin+'/?shared=1')
  expect((await entries.get('/share-capture')!.clone().formData()).get('text')).toBe('手机分享')
  now += 300000
  await new Promise<void>(waitUntil => events.get('fetch')!({ request: { url: origin+'/', mode: 'navigate' }, waitUntil }))
  expect(entries.size).toBe(0)
})

it('聊天检索包含普通历史与归档的标题和正文，过滤后台、定时与非助手会话后再截断', async () => {
  const { app, sessionId, bus } = await setup()
  const { store } = app
  const setting = (id: string, key: string, value: unknown) =>
    setSessionSettingRecord(store, { sessionId: id, key, value })
  setting(sessionId, SESSION_SETTING_KEYS.mainSession, true)
  function seed(id: string, time: number, title = 'Skydive 行程') {
    store.createSession({ version: 4, id, createdAt: time, isSeeded: false } as never, 0)
    if (id !== 'workbench') setting(id, SESSION_SETTING_KEYS.origin, 'assistant')
    if (title) setting(id, SESSION_SETTING_KEYS.title, title)
    store.appendEvents(id, [
      { seq: 0, time, type: 'turn/start', data: { turn: 1 } },
      { seq: 1, time, type: 'user/message', data: { id: id + '-u', role: 'user',
        content: [{ type: 'text', text: '杭州行程和龙井茶' }], source: { kind: 'user' } } },
    ] as never)
  }
  seed('old', 1)
  seed('archive', 2, '')
  setting('archive', SESSION_SETTING_KEYS.archived, true)
  seed('bgt-1', 3)
  setting('bgt-1', ASSISTANT_TASK_WORKER_SETTING_KEY, 'worker')
  seed('bgt-2', 4)
  setting('bgt-2', 'assistant.task_worker', true)
  seed('sched-1', 5)
  setting('sched-1', ASSISTANT_SCHEDULE_SESSION_SETTING_KEY, 'schedule')
  seed('workbench', 6)
  const chat = async (query: string, limit = 24) => (await bus.assistantSearch({ query, scopes: ['chat'], limit })).hits
  expect(await chat('sKyDiVe')).toMatchObject([
    { kind: 'chat', title: 'Skydive 行程', locator: { sessionId: 'old', legacy: 1, seq: 0 } },
  ])
  expect(await chat('龙井茶')).toMatchObject([
    { title: '往期聊天', locator: { sessionId: 'archive', legacy: 1, seq: 1 } },
    { title: 'Skydive 行程', locator: { sessionId: 'old', legacy: 1, seq: 1 } },
  ])
  expect(await chat('行程')).toHaveLength(2)
  expect(await chat('杭州', 1)).toMatchObject([{ locator: { sessionId: 'archive' } }])
  setting(sessionId, SESSION_SETTING_KEYS.archived, true)
  setting('old', SESSION_SETTING_KEYS.archived, true)
  expect(await chat('龙井茶')).toHaveLength(2)
})
