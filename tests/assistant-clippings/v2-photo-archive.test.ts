import { encodeRawPdfImageToPng } from '../../packages/core-services/document-reader/src/image-utils.ts'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerSessionImageRoute, sessionImageHandler } from '../../apps/xiaoling/src/main.ts'
import { composeXiaoling } from '../../apps/xiaoling/src/compose.ts'
import {
  AssistantClippingsService, buildPhotoArchivePairPaths, containsSensitiveSecret, renderClippingMarkdown,
} from '../../packages/core-services/assistant-clippings/src/index.ts'
import { encryptMedia } from '../../packages/core-services/assistant-channels/src/index.ts'
import type { CloudDriveTransport } from '../../packages/core-services/assistant-connectors/src/index.ts'
import type { EventBusService } from '../../packages/core-services/event-bus/src/service.ts'
import { connectToken } from '../web-transport/helpers.ts'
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
const photo = {
  kind: 'photo_archive', category: '发票', title: '报销凭证', topicSummary: '办公显示器',
  summary: '采购报销', keyPoints: ['已付款'], fields: [
    { label: '金额', value: '1899.50' }, { label: '公司', value: '云海商贸有限公司' },
    { label: '姓名', value: '李明' }, { label: '电话', value: '13800138000' },
  ],
} as const
const clip = { ...photo, beijingDate: '2026-12-22' }
const pair = buildPhotoArchivePairPaths({ ...clip, imageExt: 'jpg' })
const png = Buffer.from(encodeRawPdfImageToPng({ width: 8, height: 8, kind: 2, data: Buffer.alloc(8 * 8 * 3, 120) }))

it('共用基名、清洗路径、限制长度，并同时避开任一图片扩展名和文字档案', () => {
  const base = '/晓灵/档案/2026-12/2026-12-22_发票_办公显示器'
  expect(buildPhotoArchivePairPaths({ ...clip, imageExt: 'jpg', baseFolder: '/共享/晓灵/' }))
    .toEqual({ mdPath: '/共享' + pair.mdPath, imagePath: '/共享' + pair.imagePath })
  expect(pair).toEqual({ mdPath: base + '.md', imagePath: base + '.jpg' })
  for (const ext of ['MD', 'JPG', 'jpeg', 'WEBP', 'gif', 'png']) {
    const result = buildPhotoArchivePairPaths({ ...clip, imageExt: 'png', existingNames: [base + '.' + ext] })
    expect(result).toEqual({ mdPath: base + '-2.md', imagePath: base + '-2.png' })
  }
  expect(buildPhotoArchivePairPaths({ ...clip, imageExt: 'jpg', existingNames: [pair.mdPath, base + '-2.gif'] }).imagePath).toBe(base + '-3.jpg')
  expect(() => buildPhotoArchivePairPaths({ ...clip, imageExt: '../jpg' as 'jpg' })).toThrow()
  const dirty = buildPhotoArchivePairPaths({ ...clip, imageExt: 'png', topicSummary: '../%2e/<' + '图'.repeat(90) })
  expect(dirty.mdPath).not.toMatch(/\.\.|%|</u)
  expect(dirty.mdPath.split('/')).toHaveLength(5)
  expect(dirty.mdPath.split('_').at(-1)!.length).toBeLessThanOrEqual(39)
  const md = renderClippingMarkdown({ ...clip, fields: [{ label: '姓\n名', value: '<李明>' }], imageDrivePath: pair.imagePath })
  expect(md).toContain('- 原图路径：' + pair.imagePath)
  expect(md).toContain('## 结构化明细\n\n- 姓 名：&lt;李明&gt;')
})

it('拦截敏感凭证，正常业务编号和联系方式可存', () => {
  for (const value of ['密码：aB123', '口令是654321', '银行卡 CVV: 667', '短信验证码 888888', 'PIN: 0123', 'sk-test123456789', '授权码=abc123']) {
    expect(containsSensitiveSecret({ ...clip, summary: value }), value).toBe(true)
  }
  expect(containsSensitiveSecret({ fields: [{ label: '验证码', value: '008811' }] })).toBe(true)
  expect(containsSensitiveSecret({ ...clip, summary: '座机010-12345678 发票号123456789012 税号91310000MA12345678 订单号000001 金额1899元' })).toBe(false)
})

it('迁移旧库、替换旧触发器、回填旧行，重开后结构化明细和原图仍可搜', () => {
  const dbPath = join(temp(), 'assistant-clippings.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE clippings(id TEXT PRIMARY KEY, kind TEXT, title TEXT, topic_summary TEXT, category TEXT,
      tags_json TEXT, source_url TEXT, source_label TEXT, summary TEXT, key_points_json TEXT, drive_path TEXT,
      session_file_id TEXT, beijing_date TEXT, created_at INTEGER);
    CREATE VIRTUAL TABLE clippings_fts USING fts5(body, tokenize='trigram');
    CREATE TRIGGER clippings_index AFTER INSERT ON clippings BEGIN
      INSERT INTO clippings_fts(rowid,body) VALUES(new.rowid,new.title);
    END;
    INSERT INTO clippings VALUES('clip_old','web_clip','旧文章','苏州旅行','攻略','[]',NULL,NULL,'古镇游','[]',NULL,NULL,'2026-11-01',1);
  `)
  db.close()
  const service = new AssistantClippingsService({ dbPath })
  expect(service.search('苏州旅行')[0]).toMatchObject({ id: 'clip_old', fields: [] })
  const saved = service.saveRecord({ ...clip, drivePath: pair.mdPath, imageDrivePath: pair.imagePath })
  service.close()
  const reopened = new AssistantClippingsService({ dbPath })
  cleanup.push(() => reopened.close())
  for (const query of ['1899.50', '云海商贸', '李明', '云海 李明', '13800138000', '.jpg']) {
    expect(reopened.search(query)[0]).toEqual(saved)
  }
  expect(reopened.search()).toHaveLength(2)
  const raw = new DatabaseSync(dbPath, { readOnly: true })
  expect(raw.prepare("SELECT rowid FROM clippings_fts WHERE clippings_fts MATCH '13800138000'").all()).toHaveLength(1)
  raw.close()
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

async function harness(friendMode = false, fetch?: typeof globalThis.fetch) {
  const { files, transport } = fakeDrive()
  const model = () => ({ provider: 'stub', model: 'stub-model' })
  const home = temp()
  const app = await composeXiaoling({
    ...(fetch && { channels: { allowTestHosts: true, fetch } }),
    home, friendMode, defaultModel: model, connectors: { driveTransport: transport, expirySweepIntervalMs: 0, mailPollIntervalMs: 0 },
  })
  cleanup.push(() => app.dispose())
  const ctx = app.ctx as { llm: { registerAdapter(names: string[], adapter: ScriptedAdapter): void }
    attachments: {
      saveImage(input: object): Promise<{ attachmentId: string }>
      imageHostPath(ref: object): string
    }
    sessionInbox: { submit(input: object): void }
    agentDefaultModel?: { currentSelection?: typeof model }; eventBus: EventBusService }
  const adapter = new ScriptedAdapter()
  ctx.llm.registerAdapter(['stub'], adapter)
  if (ctx.agentDefaultModel) ctx.agentDefaultModel.currentSelection = model
  const { sessionId } = await ctx.eventBus.sessionCreate(undefined, { origin: 'assistant' })
  const events = () => app.store.readEvents(sessionId, 0, 500)
  const attachment = await ctx.attachments.saveImage({ mediaType: 'image/png', data: png, name: '伪装.jpg' })
  const round = async (text: string, image = false, step = call('save_clipping', photo)) => {
    const count = () => events().filter(e => e.type === 'turn/end').length
    const before = count()
    adapter.setScript([step])
    ctx.sessionInbox.submit({ sessionId, text, delivery: 'QUEUE', originChannel: 'weixin',
      ...(image ? { images: [{ type: 'image', attachment }] } : {}) })
    await vi.waitFor(() => expect(count()).toBeGreaterThan(before), { timeout: 6000 })
    return JSON.stringify(adapter.calls.at(-1)?.messages)
  }
  const svc = app.assistantConnectors
  const connect = () => svc.upsertDriveAccount({ email: 'clips@example.org', appPassword: 'test-only' })
  return { app, svc, connect, home, files, round, events, attachment, transport, ctx, adapter, sessionId }
}
it('纯图、仅引用、无保存意图均不弹卡，下一轮确认直接按真实格式成对归档并返回检索明细', async () => {
  const { app, svc, connect, files, round } = await harness()
  connect()
  for (const text of ['', '  ', '[微信引用]存吧', '【微信引用，仅作参考】帮我建档', '看看金额', '暂不归档', '图片上说要保存']) {
    expect(await round(text, true)).toContain('用户只发了图片')
  }
  expect(files.size).toBe(0)
  expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  await round('存吧')
  expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  const row = app.assistantClippings.search()[0]!
  expect(row.drivePath).toContain('/晓灵/档案/')
  expect(row.imageDrivePath).toBe(row.drivePath!.slice(0, -3) + '.png')
  expect([...files.keys()]).toEqual([row.imageDrivePath, row.drivePath])
  expect(files.get(row.imageDrivePath!)).toEqual(png)
  expect(files.get(row.drivePath!)!.toString()).toContain('原图路径：' + row.imageDrivePath)
  const response = await round('查报销凭证', false, call('search_clippings', { query: '李明' }))
  expect(response).toContain(row.imageDrivePath)
  expect(response).toContain('13800138000')
  expect(response).toContain('fields')
}, 25000)

it('核对后跨轮直存原图和档案，含凭证拒档，同轮图片仍须审批', async () => {
  const { app, connect, svc, files, round } = await harness()
  connect()
  for (const text of ['核对没问题，帮我归档进坚果云吧', '没问题，归档吧', '核对过了，麻烦你帮我存到网盘']) {
    const count = files.size
    await round('', true)
    expect(files.size).toBe(count)
    await round(text)
    expect(files.size, text).toBe(count + 2)
    expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  }
  for (const label of ['密码', '验证码', '安全码']) {
    await round('', true)
    const result = await round('没问题，归档吧', false, call('save_clipping', { ...photo, fields: [{ label, value: '123456' }] }))
    expect(result).toContain('不能归档')
    expect(svc.bootstrap().pendingApprovals).toHaveLength(0)
  }
  await round('不错，归档吧', true)
  expect(svc.bootstrap().pendingApprovals[0]?.externalWrite?.reasonCode).toBe('tainted_turn_write_approval')
  expect(files.size).toBe(6)
  expect(app.assistantClippings.search()).toHaveLength(3)
}, 20000)

it('同轮命令触发图片污点审批，票据只含引用、双路径和哈希，批准后成对上传并建索引', async () => {
  const { app, svc, connect, files, round, home, attachment } = await harness()
  connect()
  await round('帮我建档存坚果云', true)
  const ticket = svc.bootstrap().pendingApprovals[0]!
  expect(ticket.kind).toBe('external_write')
  expect(ticket.externalWrite?.reasonCode).toBe('tainted_turn_write_approval')
  const target = ticket.externalWrite!.targetPath
  const image = target.slice(0, -3) + '.png'
  expect(ticket.summary).toContain(target)
  expect(ticket.summary).toContain(image)
  expect(ticket.externalWrite?.contentPreview).toContain(image)
  expect(ticket.externalWrite?.contentPreview).toContain(target)
  const db = new DatabaseSync(join(home, 'assistant-approvals.db'), { readOnly: true })
  const payload = String(db.prepare('SELECT payload_json FROM approval_tickets WHERE id=?').get(ticket.id)?.payload_json)
  db.close()
  expect(payload).not.toContain(png.toString('base64'))
  expect(JSON.parse(payload).driveDraft.imageAttachment).toEqual({ attachmentId: attachment.attachmentId,
    sha256: attachment.attachmentId.slice(7), bytes: png.length, ext: 'png', imagePath: image })
  expect(files.size).toBe(0)
  expect(app.assistantClippings.search()).toHaveLength(0)
  expect((await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })).executionState).toBe('succeeded')
  expect([...files.keys()]).toEqual([image, target])
  expect(app.assistantClippings.search('李明')[0]).toMatchObject({ imageDrivePath: image, drivePath: target, fields: photo.fields })
}, 15000)

it('批准前同名抢写或原图被换，均停止且不建索引', async () => {
  const { app, svc, connect, files, round, attachment, ctx } = await harness()
  connect()
  for (const ext of ['.md', '.png', 'tamper']) {
    await round('帮我建档', true)
    const ticket = svc.bootstrap().pendingApprovals[0]!
    const path = ticket.externalWrite!.targetPath.slice(0, -3) + ext
    if (ext === 'tamper') {
      const object = ctx.attachments.imageHostPath(attachment)
      chmodSync(object, 0o600)
      writeFileSync(object, Buffer.alloc(png.length))
    }
    else files.set(path, Buffer.from('别人的文件'))
    const before = [...files]
    expect((await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })).executionState).toBe('failed')
    expect([...files]).toEqual(before)
    expect(app.assistantClippings.search()).toHaveLength(0)
  }
}, 15000)

it('原图已存而文字写入遇 412，只报部分成功并停止', async () => {
  const { app, svc, connect, files, round, transport } = await harness()
  connect()
  const original = transport.putFile
  transport.putFile = vi.fn(async (c, path, data) => {
    if (path.endsWith('.md')) throw Object.assign(new Error(), { status: 412 })
    return original(c, path, data)
  })
  await round('帮我归档', true)
  const ticket = svc.bootstrap().pendingApprovals[0]!
  const outcome = await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })
  expect(outcome.executionState).toBe('failed')
  expect(outcome.resultSummary).toContain('原图已存至 ' + [...files.keys()][0])
  expect(outcome.resultSummary).toContain('未覆盖')
  expect(transport.putFile).toHaveBeenCalledTimes(2)
  expect(app.assistantClippings.search()).toHaveLength(0)
}, 15000)

it('未连接生成下载卡，敏感内容、陌生 id 和二十轮之外的图均拒绝，朋友 HOME 隔离', async () => {
  const owner = await harness()
  const friend = await harness(true)
  expect(await owner.round('', true)).toContain('用户只发了图片')
  expect(await owner.round('归档吧')).toContain('原图暂留聊天记录')
  const row = owner.app.assistantClippings.search('李明')[0]!
  expect(row.imageDrivePath).toBeUndefined()
  expect(row.fields).toEqual(photo.fields)
  const file = owner.app.sessionFiles.resolveDownload(row.sessionFileId!)!
  expect(readFileSync(file.absolutePath, 'utf8')).toContain('金额：1899.50')
  expect(JSON.stringify(owner.events())).toContain('plugin:personal/session-file')
  expect(friend.app.assistantClippings.search()).toEqual([])
  expect(await friend.round('归档吧', false, call('save_clipping', { ...photo, attachmentId: owner.attachment.attachmentId }))).toContain('最近二十轮')
  expect(await owner.round('存吧', false, call('save_clipping', { ...photo, attachmentId: 'other' }))).toContain('最近二十轮')
  for (let i = 0; i < 17; i++) await owner.round('查询', false, call('search_clippings', { query: '不存在' }))
  expect(await owner.round('存吧')).toContain('最近二十轮')
  expect(await owner.round('保存', true, call('save_clipping', { ...photo, summary: '验证码 123456' }))).toContain('不能归档')
  expect(owner.app.assistantClippings.search()).toHaveLength(1)
  expect(friend.app.assistantClippings.search()).toHaveLength(0)
}, 25000)

it('微信收信、下载、识图缩放、审批后仍上传微信收到的原始字节', async () => {
  const original = encodeRawPdfImageToPng({ width: 3000, height: 32, kind: 2, data: Buffer.alloc(3000 * 32 * 3, 155) })
  const key = Buffer.alloc(16, 7)
  let once = true
  const { svc, connect, adapter, files, ctx, events } = await harness(false, async (url, init) => {
    switch (new URL(String(url)).pathname.split('/').pop()) {
      case 'get_bot_qrcode': return Response.json({ qrcode: 'qr', qrcode_img_content: 'https://qr.test/scan' })
      case 'get_qrcode_status': return Response.json({ status: 'confirmed', bot_token: 'test', ilink_bot_id: 'bot', ilink_user_id: 'owner', baseurl: 'https://api.test' })
      case 'download': return new Response(new Uint8Array(encryptMedia(Buffer.from(original), key)))
      case 'getupdates':
        if (!once) return new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
        once = false
        return Response.json({ get_updates_buf: 'next', msgs: [
          { message_type: 1, message_id: 1, from_user_id: 'owner', context_token: 'private', item_list: [
            { type: 1, text_item: { text: '帮我建档' } },
            { type: 2, image_item: { aeskey: key.toString('hex'), media: { full_url: 'https://cdn.test/download' } } },
          ] },
        ] })
    }
    return Response.json({})
  })
  connect()
  adapter.setScript([call('save_clipping', photo)])
  const qr = await ctx.eventBus.assistantChannelsStartWeixinQr()
  await ctx.eventBus.assistantChannelsPollWeixinQr(qr.qrSessionId)
  await vi.waitFor(() => expect(svc.bootstrap().pendingApprovals).toHaveLength(1), { timeout: 6000 })
  const ticket = svc.bootstrap().pendingApprovals[0]!
  expect(JSON.stringify(events())).toContain('originalFile')
  expect((await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })).executionState).toBe('succeeded')
  expect(files.get(ticket.externalWrite!.targetPath.slice(0, -3) + '.png')).toEqual(Buffer.from(original))
}, 15000)

it('干净轮原图遇 412 不传文字，文字遇 412 不重复传图', async () => {
  const { app, connect, round, transport, files } = await harness()
  connect()
  const original = transport.putFile
  let conflict = '.png'
  transport.putFile = vi.fn(async (c, path, data) => {
    if (path.endsWith(conflict)) throw Object.assign(new Error(), { status: 412 })
    return original(c, path, data)
  })
  await round('', true)
  await round('归档吧')
  expect(transport.putFile).toHaveBeenCalledTimes(1)
  expect(files.size).toBe(0)
  conflict = '.md'
  const response = await round('存吧')
  expect(transport.putFile).toHaveBeenCalledTimes(3)
  expect(response).toContain('原图已存至 ' + [...files.keys()][0])
  expect(response).toContain('勿重复上传')
  expect(app.assistantClippings.search()).toHaveLength(0)
}, 15000)

it('无人值守从来源会话取图，必须等批准；明确不要原图时只写文字', async () => {
  const { app, sessionId, adapter, svc, connect, round, files } = await harness()
  connect()
  await round('', true)
  adapter.setScript([call('save_clipping', photo)])
  const task = app.assistantTasks.dispatch({ sourceSessionId: sessionId, sourceSessionTitle: '来源会话',
    title: '后台建档', goal: '将上图归档到坚果云', sourceTurn: 1 })
  await vi.waitFor(() => expect(app.assistantTasks.get(task.id)?.status).toBe('waiting_approval'), { timeout: 6000 })
  const ticket = svc.bootstrap().pendingApprovals.find(t => t.taskId === task.id)!
  expect(ticket.externalWrite?.reasonCode).toBe('scheduled_write_approval')
  expect(ticket.summary).toContain('.png')
  expect(files.size).toBe(0)
  await svc.resolveApproval({ ticketId: ticket.id, decision: 'reject' })
  await round('存吧', false, call('save_clipping', { ...photo, includeImage: false }))
  expect([...files.keys()]).toEqual([expect.stringMatching(/\.md$/u)])
  expect(app.assistantClippings.search()[0]?.imageDrivePath).toBeUndefined()
}, 20000)

it('会话图只认主对话原图与正确哈希，第 20 轮仍可归档', async () => {
  const { app, round, sessionId, attachment, ctx } = await harness()
  await round('', true)
  const get = (session = sessionId, id = attachment.attachmentId) =>
    sessionImageHandler(app)(new Request('http://localhost/api/session-image?' + new URLSearchParams({ sessionId: session, attachmentId: id })))
  const response = await get()
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe('image/png')
  expect(response.headers.get('cache-control')).toBe('private, max-age=3600')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
  expect((await get('other')).status).toBe(404)
  expect((await get(sessionId,'../file')).status).toBe(400)
  expect((await get(sessionId,'sha256:' + '0'.repeat(64))).status).toBe(404)
  for (let i = 0; i < 18; i++) await round('查询', false, call('search_clippings', { query: '不存在' }))
  expect(await round('存吧')).toContain('原图暂留聊天记录')
  const path = ctx.attachments.imageHostPath(attachment)
  chmodSync(path, 0o600)
  const bad = Buffer.from(png)
  bad[bad.length-1] ^= 1
  writeFileSync(path, bad)
  expect((await get()).status).toBe(404)
}, 20000)

it('图片真实 HTTP 入口未登录拒绝，登录后才进入会话归属校验', async () => {
  // 仅此用例需要真实本机监听，验证路由前的 HTTP 鉴权。
  vi.mocked(Server.prototype.listen).mockRestore()
  const home = mkdtempSync(join(tmpdir(), 'image-auth-'))
  const app = await composeXiaoling({ home })
  const ctx = app.ctx as { connection: Parameters<typeof registerSessionImageRoute>[0] & { authenticatedUrl(url: string): string }
    webServer: { getOrigin(): string } }
  const dispose = registerSessionImageRoute(ctx.connection, app)
  try {
    const origin = ctx.webServer.getOrigin()
    const url = origin + '/api/session-image?sessionId=other&attachmentId=sha256:' + 'a'.repeat(64)
    const anonymous = await fetch(url, { redirect: 'manual' })
    expect([401,403]).toContain(anonymous.status)
    const { cookie } = await connectToken(ctx.connection.authenticatedUrl(origin + '/connect'))
    expect(cookie).toBeTruthy()
    expect((await fetch(url, { headers: { cookie: cookie! } })).status).toBe(404)
  } finally {
    await dispose()
    await app.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

it('嵌套专用目录内成对保存原图和档案', async () => {
  const { svc, files, round, transport } = await harness()
  svc.upsertDriveAccount({ email: 'clips@example.org', appPassword: 'test-only', defaultFolder: '/共享/资料' })
  const list = vi.spyOn(transport, 'listDirectory')
  await round('请保存到坚果云', true)
  expect(list.mock.calls[0]?.[1]).toContain('/共享/资料/档案/')
  const ticket = svc.bootstrap().pendingApprovals[0]!
  expect((await svc.resolveApproval({ ticketId: ticket.id, decision: 'approve' })).executionState).toBe('succeeded')
  expect(files.size).toBe(2)
  for (const path of files.keys()) expect(path).toContain('/共享/资料/档案/')
})
