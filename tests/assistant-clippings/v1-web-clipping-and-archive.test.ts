import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import { createAssistantTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { buildAssistantSystemPrompt } from '../../packages/bundles/assistant/src/prompt.ts'
import { AssistantChannelsService } from '../../packages/core-services/assistant-channels/src/index.ts'
import {
  AssistantClippingsService, buildClippingDrivePath, renderClippingMarkdown,
} from '../../packages/core-services/assistant-clippings/src/index.ts'
import { createTurnApprovalGuardState, type CloudDriveTransport } from '../../packages/core-services/assistant-connectors/src/index.ts'
import type { EventBusService } from '../../packages/core-services/event-bus/src/service.ts'
import { ScriptedAdapter } from '../runtime/helpers.ts'

const cleanup: (() => void | Promise<void>)[] = []
// 不启动 HTTP 监听，真实事件总线、工具、会话、审批库和文件服务均保留。
beforeEach(() => {
  vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
    this.address = () => ({ address: '127.0.0.1', family: 'IPv4', port: 12345 })
    queueMicrotask(args.at(-1) as () => void)
    return this
  } as Server['listen'])
})
afterEach(async () => {
  try { for (const fn of cleanup.splice(0).reverse()) await fn() }
  finally { vi.restoreAllMocks() }
})
function temp() {
  const path = mkdtempSync(join(tmpdir(), 'xl-clips-'))
  cleanup.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}
const clip = {
  kind: 'web_clip', category: '攻略', title: '看完都惊呆了！', topicSummary: '成都亲子游三日路线',
  sourceLabel: '旅行社', sourceUrl: 'https://example.org/travel', tags: ['亲子', '博物馆'],
  summary: '按片区游览', keyPoints: ['提前预约熊猫基地', '带好证件'], excerpt: '周一闭馆', beijingDate: '2026-12-22',
} as const
const lookup = async () => [{ address: '93.184.216.34' }]
const page = '<html><head><title>城市攻略</title></head><body><nav>去登录</nav><article><p>游览路线</p><p>预约提醒</p></article><footer>广告</footer></body></html>'
function fetchTool(fetch: typeof globalThis.fetch) {
  const guard = createTurnApprovalGuardState()
  const deps: AssistantToolsDeps = {
    agent: { id: 'stub' } as AssistantToolsDeps['agent'], getPersonalMemory: () => undefined, getSearchProvider: () => undefined,
    getLookup: () => lookup, getFetch: () => fetch, now: Date.now, markTurnTainted: () => { guard.taintedByExternalRead = true },
  }
  const tool = createAssistantTools(deps).find(t => t.name === 'web_fetch')!
  return async (url = clip.sourceUrl as string) => {
    const result = await tool.execute({ url }, { signal: new AbortController().signal } as never)
    expect(guard.taintedByExternalRead).toBe(true)
    return result as { title: string; content: string; error?: string; sourceLabel?: string; truncated: boolean }
  }
}
it('普通网页去掉导航和页脚，公众号优先正文、来源、标题，纯文本可降级', async () => {
  const html = (body: string) => new Response(body, { headers: { 'content-type': 'text/html' } })
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    expect(init?.redirect).toBe('manual')
    expect(new Headers(init?.headers).get('accept-language')).toBe('zh-CN,zh;q=0.9,en;q=0.8')
    return html(page)
  })
  const read = fetchTool(fetch)
  const article = await read()
  expect(article.title).toBe('城市攻略')
  expect(article.content).toMatch(/游览路线[\s\S]*预约提醒/)
  expect(article.content).not.toMatch(/去登录|广告/)
  fetch.mockResolvedValueOnce(html('<html><head><meta property="og:site_name" content="成都号"><meta property="og:title" content="攻略"></head><body><div id="js_content">正文</div>干扰</body></html>'))
  expect(await read('https://mp.weixin.qq.com/s/test')).toMatchObject({ title: '攻略', sourceLabel: '成都号', content: '正文' })
  fetch.mockResolvedValueOnce(html('<script>var msg_title = "微信标题"</script><div id="js_content">行程</div>'))
  expect((await read('https://mp.weixin.qq.com/s/test')).title).toBe('微信标题')
  fetch.mockResolvedValueOnce(html('短文 &amp; 尾注'))
  expect((await read()).content).toContain('短文 & 尾注')
  fetch.mockResolvedValueOnce(html('<!--' + 'x'.repeat(600000) + '--><article>' + '文'.repeat(17000) + '</article>'))
  const long = await read()
  expect(long.truncated).toBe(true)
  expect(long.content).toBe('文'.repeat(16000) + '…')
})
it('登录、验证码和限流只请用户粘贴，不重试，逐跳拒内网', async () => {
  const fetch = vi.fn(async () => new Response('<title>安全验证</title>请输入验证码', { headers: { 'content-type': 'text/html' } }))
  const read = fetchTool(fetch)
  for (const status of [401, 403, 429]) {
    fetch.mockResolvedValueOnce(new Response('', { status }))
    expect((await read()).error).toContain('复制正文')
  }
  expect((await read('https://www.zhihu.com/question/1')).error).toContain('粘贴')
  fetch.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }))
  await expect(read()).rejects.toThrow()
  await expect(read('http://localhost')).rejects.toThrow()
  expect(fetch).toHaveBeenCalledTimes(5)
})
it('路径只由分类和清洗后的主题生成，重名递增，原题保留在文件内', () => {
  const path = buildClippingDrivePath(clip)
  expect(buildClippingDrivePath({ ...clip, baseFolder: '/我的坚果云/晓灵///' })).toBe('/我的坚果云' + path)
  expect(path).toBe('/晓灵/剪藏/2026-12/2026-12-22_攻略_成都亲子游三日路线.md')
  const second = buildClippingDrivePath({ ...clip, existingNames: [path.split('/').at(-1)!] })
  expect(second).toBe(path.replace('.md', '-2.md'))
  expect(buildClippingDrivePath({ ...clip, existingNames: [path, second] })).toMatch(/-3\.md$/u)
  const dirty = buildClippingDrivePath({ ...clip, topicSummary: '../%2e/\\:*?"<>|\n' + '旅'.repeat(45) })
  expect(dirty.split('/')).toHaveLength(5)
  expect(dirty).not.toMatch(/\.\.|[%\\:*?"<>|\n]/u)
  expect(Array.from(dirty.split('_').at(-1)!.slice(0, -3)).length).toBeLessThanOrEqual(36)
  expect(buildClippingDrivePath({ ...clip, kind: 'photo_archive', category: '发票' })).toContain('/晓灵/档案/2026-12/2026-12-22_发票_')
  const md = renderClippingMarkdown(clip)
  for (const text of [clip.title, clip.topicSummary, clip.category, clip.sourceUrl, clip.sourceLabel, clip.beijingDate,
    ...clip.tags, clip.summary, ...clip.keyPoints, clip.excerpt]) expect(md).toContain(text)
})
it('独立 WAL 库、FTS5、拆词和二字召回，分类与最新排序，重开不丢', () => {
  const dbPath = join(temp(), 'private', 'assistant-clippings.db')
  const service = new AssistantClippingsService({ dbPath, now: () => 1 })
  const saved = service.saveRecord(clip)
  expect(saved.id).toMatch(/^clip_[a-f0-9]{12}$/u)
  const newer = service.saveRecord({ ...clip, title: '报销', kind: 'photo_archive', category: '发票', topicSummary: '成都出差', tags: ['酒店'] })
  expect(service.search('', { limit: 1 })[0]?.id).toBe(newer.id)
  expect(service.search('成都亲子游')[0]?.id).toBe(saved.id)
  expect(service.search('博物馆攻略')[0]?.id).toBe(saved.id)
  expect(service.search('酒店 车票', { kind: 'photo_archive' })).toHaveLength(1)
  expect(service.search('熊猫', { category: '攻略' })).toHaveLength(1)
  expect(service.search('" NEAR *')).toEqual([])
  expect(statSync(join(dbPath, '..')).mode & 0o777).toBe(0o700)
  expect(statSync(dbPath).mode & 0o777).toBe(0o600)
  service.close()
  const db = new DatabaseSync(dbPath, { readOnly: true })
  expect(db.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
  expect(db.prepare("SELECT rowid FROM clippings_fts WHERE clippings_fts MATCH '成都亲子游'").all()).toHaveLength(1)
  db.close()
  const reopened = new AssistantClippingsService({ dbPath })
  expect(reopened.getById(saved.id)).toEqual(saved)
  reopened.close()
})
it('仅装配时提示先摘要、待用户明确保存、先查剪藏', () => {
  const now = new Date()
  expect(buildAssistantSystemPrompt({ now })).not.toContain('save_clipping')
  const prompt = buildAssistantSystemPrompt({ now, clippingsToolsEnabled: true })
  for (const v of ['不要主动保存', 'save_clipping', 'search_clippings', 'clip_*', 'drive_read']) expect(prompt).toContain(v)
})

function fakeDrive() {
  const files = new Map<string, Buffer>()
  const entry = (path: string) => ({ path, name: path.split('/').at(-1)!, size: files.get(path)!.length, type: 'file' as const })
  const transport: CloudDriveTransport = {
    async listDirectory(_c, dir) { return [...files.keys()].filter(p => p.startsWith(dir + '/')).map(entry) },
    async statFile(_c, path) { return files.has(path) ? entry(path) : null },
    async ensureDirectory() {},
    async downloadFile(_c, path) { return files.get(path)! },
    async putFile(_c, path, content) {
      if (files.has(path)) throw Object.assign(new Error(), { status: 412 })
      files.set(path, Buffer.from(content))
    },
    async moveFile() { throw new Error('剪藏不能移动旧文件') },
  }
  return { files, transport }
}
const call = (name: string, args: object) => ({ kind: 'tool-calls' as const, calls: [{ id: crypto.randomUUID(), name, args }] })
const { beijingDate: _date, ...params } = clip
async function harness(friendMode = false) {
  const { files, transport } = fakeDrive()
  const model = () => ({ provider: 'stub', model: 'stub-model' })
  const home = temp()
  const app = await composeXiaoling({
    reactionClassifier: async () => null,
    home, friendMode, defaultModel: model, connectors: { driveTransport: transport, expirySweepIntervalMs: 0, mailPollIntervalMs: 0 },
    assistantConfig: { lookup, fetch: async () => new Response(page, { headers: { 'content-type': 'text/html' } }) },
  })
  cleanup.push(() => app.dispose())
  const ctx = app.ctx as { llm: { registerAdapter(names: string[], adapter: ScriptedAdapter): void }
    agentDefaultModel?: { currentSelection?: typeof model }; eventBus: EventBusService }
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['stub'], adapter)
  if (ctx.agentDefaultModel) ctx.agentDefaultModel.currentSelection = model
  const { sessionId } = await ctx.eventBus.sessionCreate(undefined, { origin: 'assistant' })
  const events = () => app.store.readEvents(sessionId, 0, 500)
  const round = async (text: string, ...steps: ReturnType<typeof call>[]) => {
    const count = () => events().filter(e => e.type === 'turn/end').length
    const before = count()
    adapter.setScript(steps)
    await ctx.eventBus.command({ command_id: crypto.randomUUID(), type: 'HUMAN_INPUT', payload: { sessionId, text } } as never)
    await vi.waitFor(() => expect(count()).toBeGreaterThan(before), { timeout: 6000 })
  }
  return { app, adapter, sessionId, files, round, events, transport }
}
it('裸链接后日常确认可直存，同样的确认遇到本轮外部读取仍须审批', async () => {
  const { app, files, round } = await harness()
  const svc = app.assistantConnectors
  svc.upsertDriveAccount({ email: 'clips@example.org', appPassword: 'test-only' })
  const save = () => call('save_clipping', params)
  const read = () => call('web_fetch', { url: clip.sourceUrl })
  for (const text of ['不错，存进坚果云吧', '挺好的，存网盘吧', '嗯，整理得不错，那就帮我保存到网盘吧！']) {
    const before = files.size
    await round(clip.sourceUrl, read(), save())
    expect(files.size).toBe(before)
    await round(text, save())
    expect(files.size, text).toBe(before + 1)
    expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  }
  svc.upsertEmailAccount({ provider: 'qq', email: 'test@qq.com', authCode: 'stub' })
  for (const step of [read(), call('web_search', { query: '成都' }), call('search_clippings', { query: '成都' }),
    call('mail_read', { accountId: 'missing', uid: '1' })]) {
    await round('不错，存进坚果云吧', call('load_skill', { skillId: 'mail-steward' }), step, save())
    const ticket = svc.bootstrap().pendingApprovals[0]!
    expect(ticket.externalWrite?.reasonCode).toBe('tainted_turn_write_approval')
    await svc.resolveApproval({ ticketId: ticket.id, decision: 'reject' })
    expect(files.size).toBe(3)
  }
}, 20000)

it('模型强行调用保存也不能将否定、提问、条件、犹豫或引语当作授权，未连本地也不落盘', async () => {
  const { app, files, round } = await harness()
  const svc = app.assistantConnectors
  const save = () => call('save_clipping', params)
  await round('没问题，先别存', save())
  expect(app.assistantClippings.search()).toEqual([])
  svc.upsertDriveAccount({ email: 'clips@example.org', appPassword: 'test-only' })
  for (const text of ['不错', '别存', '不用存', '先别归档', '不要保存', '要不要存', '如果合适再存',
    '没问题，先不归档', '不错，存网盘吧？', '核对没问题再归档', '没问题就归档吧', '核对没问题就存', '可以的话，存吧', '挺好的，容我想想再存',
    '保存到网盘是否合适', '保存到网盘，等我确认', '他说没问题，归档吧', '“不错，存进坚果云吧”', '[微信引用]存吧']) {
    await round(text, save())
    expect(files.size, text).toBe(0)
    const pending = svc.bootstrap().pendingApprovals
    for (const ticket of pending) await svc.resolveApproval({ ticketId: ticket.id, decision: 'reject' })
  }
  expect(app.assistantClippings.search()).toEqual([])
}, 25000)

it('真实装配跨轮直存、重名、同轮审批后建索引和检索，后台不得直写', async () => {
  const { app, adapter, sessionId, files, round, events } = await harness()
  const svc = app.assistantConnectors
  svc.upsertDriveAccount({ email: 'clips@example.org', appPassword: 'test-only' })
  const save = () => call('save_clipping', params)
  const read = () => call('web_fetch', { url: clip.sourceUrl })
  // 模拟网页诱导模型在裸链接首轮越权调用，仍不得弹卡。
  await round(clip.sourceUrl, read(), save())
  expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  expect(app.assistantClippings.search()).toEqual([])
  expect(JSON.stringify(adapter.calls.at(-1)?.messages)).toContain('游览路线')
  expect(files.size).toBe(0)
  await round('存吧', save())
  expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  const saved = app.assistantClippings.search('成都亲子游')[0]!
  expect(saved.drivePath).toContain('/晓灵/剪藏/')
  expect(files.get(saved.drivePath!)!.toString()).toContain(clip.sourceUrl)
  await round('存进坚果云', save())
  expect(files.size).toBe(2)
  expect([...files.keys()][1]).toMatch(/-2\.md$/u)
  await round('帮我总结并存坚果云 ' + clip.sourceUrl, read(), save())
  const ticket = svc.bootstrap().pendingApprovals[0]!
  expect(ticket.kind).toBe('external_write')
  expect(ticket.externalWrite?.reasonCode).toBe('tainted_turn_write_approval')
  expect(ticket.externalWrite?.action).toBe('save')
  expect(ticket.summary).toMatch(/-3\.md$/u)
  expect(JSON.stringify(events())).toContain('plugin:personal/assistant-approval')
  expect(files.size).toBe(2)
  expect(app.assistantClippings.search()).toHaveLength(2)
  const done = await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })
  expect(done.executionState).toBe('succeeded')
  expect(files.has(ticket.summary)).toBe(true)
  expect(app.assistantClippings.search()[0]?.drivePath).toBe(ticket.summary)
  await round('查之前剪藏的成都文章', call('search_clippings', { query: '成都' }))
  expect(JSON.stringify(adapter.calls.at(-1)?.messages)).toContain(ticket.summary)
  await round('总结并保存', read(), save())
  const race = svc.bootstrap().pendingApprovals[0]!
  files.set(race.summary, Buffer.from('其他设备'))
  expect((await svc.resolveApproval({ ticketId: race.id, decision: 'approve' })).executionState).toBe('failed')
  expect(files.get(race.summary)?.toString()).toBe('其他设备')
  expect(app.assistantClippings.search()).toHaveLength(3)
  adapter.setScript([save()])
  const task = app.assistantTasks.dispatch({ sourceSessionId: sessionId, sourceSessionTitle: '测试', title: '后台剪藏', goal: '存进坚果云', sourceTurn: 1 })
  await vi.waitFor(() => expect(app.assistantTasks.get(task.id)?.status).toBe('waiting_approval'), { timeout: 6000 })
  const pending = svc.bootstrap().pendingApprovals.find(t => t.taskId === task.id)!
  expect(pending.externalWrite?.reasonCode).toBe('scheduled_write_approval')
  await svc.resolveApproval({ ticketId: pending.id, decision: 'reject' })
  expect(app.assistantClippings.search()).toHaveLength(3)
}, 30000)
it('未连接坚果云时返回可下载文件卡，主人和朋友独立 HOME 双向隔离', async () => {
  const owner = await harness()
  const friend = await harness(true)
  await owner.round('存吧', call('save_clipping', params))
  const record = owner.app.assistantClippings.search()[0]!
  expect(record.drivePath).toBeUndefined()
  const file = owner.app.sessionFiles.resolveDownload(record.sessionFileId!)!
  expect(readFileSync(file.absolutePath, 'utf8')).toContain(clip.title)
  expect(JSON.stringify(owner.events())).toContain('plugin:personal/session-file')
  expect(friend.app.assistantClippings.search()).toEqual([])
  friend.app.assistantClippings.saveRecord({ ...clip, topicSummary: '朋友收据', category: '票据', kind: 'photo_archive' })
  expect(owner.app.assistantClippings.search('收据')).toEqual([])
  expect(friend.app.assistantClippings.search('收据')).toHaveLength(1)
}, 20000)
it('微信真实收信循环透传引用和转发地址，无地址卡片直接提示复制', async () => {
  const received: string[] = []
  const sent: string[] = []
  const message = (id: number, item: object) => ({
    message_id: id, from_user_id: 'owner', message_type: 1, item_list: [item], context_token: 'test-context',
  })
  let once = true
  const svc = new AssistantChannelsService({
    home: temp(), allowTestHosts: true, onInput: input => { received.push(input.text) },
    fetch: async (url, init) => {
      switch (new URL(String(url)).pathname.split('/').pop()) {
        case 'get_bot_qrcode': return Response.json({ qrcode: 'test', qrcode_img_content: 'https://qr.test/scan' })
        case 'get_qrcode_status': return Response.json({ status: 'confirmed', bot_token: 'test', ilink_bot_id: 'bot', ilink_user_id: 'owner', baseurl: 'https://api.test' })
        case 'getupdates':
          if (!once) return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
          once = false
          return Response.json({ get_updates_buf: 'next', msgs: [
            message(1, { ref_msg: { title: '原文章', message_item: { text_item: { text: clip.sourceUrl } } } }),
            message(2, { forward_item: { link_item: { url: 'https://example.org/b' } } }),
            message(3, { type: 99, ref_msg: { title: '只有标题' } }),
          ] })
        case 'sendmessage': sent.push(JSON.parse(String(init?.body)).msg.item_list[0].text_item.text)
      }
      return Response.json({})
    },
  })
  cleanup.push(() => svc.dispose())
  const qr = await svc.startWeixinQr()
  await svc.pollWeixinQr(qr.qrSessionId)
  await vi.waitFor(() => expect(sent).toContain('微信暂未把这张卡片的链接传过来，请复制链接文字发给我，我马上帮你读。'), { timeout: 4000 })
  expect(received).toEqual([expect.stringContaining(clip.sourceUrl), expect.stringContaining('https://example.org/b')])
}, 8000)

it.each([404, 409])('月目录缺失 %i 时探测、写入与索引共用专用目录', async status => {
  const { app, files, transport, sessionId } = await harness()
  const svc = app.assistantConnectors
  svc.upsertDriveAccount({ email: 'clips@example.org', appPassword: 'test-only', defaultFolder: '/共享/资料/' })
  const list = vi.spyOn(transport, 'listDirectory').mockRejectedValue({ status })
  vi.spyOn(transport, 'statFile').mockRejectedValueOnce({ status })
  await svc.saveClipping({ sessionId, clipping: clip, guard: createTurnApprovalGuardState(), explicitUserIntent: true, isScheduledRun: false })
  expect(list.mock.calls[0]?.[1]).toBe('/共享/资料/剪藏/2026-12')
  const path = buildClippingDrivePath({ ...clip, baseFolder: '/共享/资料' })
  expect(files.has(path)).toBe(true)
  expect(app.assistantClippings.search()[0]?.drivePath).toBe(path)
})
