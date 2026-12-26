import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ImapSmtpEmailTransport, type EmailConnectionCredentials } from '../../packages/core-services/assistant-connectors/src/index.ts'

// 两层替身隔绝真实 DNS、收发邮件与网络。
const fake = vi.hoisted(() => ({
  search: vi.fn(), selected: vi.fn(), range: vi.fn(), close: vi.fn(),
  imap: vi.fn(), smtp: vi.fn(), verify: vi.fn(), send: vi.fn(), move: vi.fn(),
  fetchOne: vi.fn(), download: vi.fn(), connect: vi.fn(), lookup: vi.fn(),
}))
vi.mock('node:dns/promises', () => ({ lookup: fake.lookup }))
vi.mock('../../packages/core-services/assistant-connectors/node_modules/imapflow', () => ({
  ImapFlow: class {
    constructor(opts: unknown) { fake.imap(opts) }
    connect = fake.connect
    async list() { return [] }
    async status() { return { messages: 10, uidNext: 100, uidValidity: 7n } }
    async logout() {}
    on() {}
    close = fake.close
    async getMailboxLock(...args: unknown[]) { fake.selected(...args); return { release() {} } }
    mailbox = { exists: 99, uidValidity: 7n }
    async *fetch(range: string, fields: unknown, options: unknown) {
      fake.range(range, fields, options)
      if (range.includes(',') || !range.includes(':')) {
        for (const id of range.split(',').reverse()) yield { uid: Number(id), envelope: { subject: '正文命中' } }
        return
      }
      for (let uid = Number(range.split(':')[0]); uid <= 99; uid++) yield {
        uid, envelope: { subject: uid === 98 ? '关于调整出差住宿报销标准的通知' : '普通邮件' }, bodyStructure: { type: 'text/plain' },
        headers: Buffer.from(uid === 98 ? 'List-Unsubscribe: <mailto:test@example.com>\r\n' : ''),
      }
    }
    search = fake.search
    messageMove = fake.move
    fetchOne = fake.fetchOne
    download = fake.download
  },
}))
vi.mock('../../packages/core-services/assistant-connectors/node_modules/nodemailer', () => ({
  default: { createTransport(opts: unknown) {
    fake.smtp(opts)
    return { verify: fake.verify, sendMail: fake.send, close() {} }
  } },
}))
const creds: EmailConnectionCredentials = {
  account: { id: 'mail', provider: 'corp', email: 'test@example.com', imapHost: 'imap.example', imapPort: 993, imapSecure: true,
    smtpHost: 'smtp.example', smtpPort: 587, smtpSecure: false, trashFolder: null, sentFolder: null },
  authCode: 'only-a-fixture',
}
const client = new ImapSmtpEmailTransport()
const move = { uids: ['1', '2'], sourceFolder: 'INBOX', targetFolder: 'Trash' }
const mail = { to: ['a@example.com', 'b@example.com'], subject: '标题', bodyText: '正文' }
describe('收发协议与正文按需读取', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    fake.lookup.mockResolvedValue([{ address: '203.0.113.8', family: 4 }])
    fake.verify.mockResolvedValue(true)
  })
  it('首次与无变化仅查水位，增量按编号只读取新信、只取边界信短预览', async () => {
    const signal = new AbortController().signal
    const preview = (mail: { bulk?: boolean }) => !mail.bulk
    const head = await client.checkInbox(creds, null, preview, signal)
    expect(head).toEqual({ validity: '7', uid: 99, messages: [] })
    await client.checkInbox(creds, head, preview, signal)
    await client.checkInbox(creds, { validity: '6', uid: 2 }, preview, signal)
    expect(fake.selected).not.toHaveBeenCalled()
    fake.download.mockResolvedValue({ content: Readable.from([Buffer.from('甲'.repeat(400))]) })
    const result = await client.checkInbox(creds, { validity: '7', uid: 97 }, preview, signal)
    expect(fake.selected).toHaveBeenCalledWith('INBOX', { readOnly: true })
    expect(fake.range).toHaveBeenCalledWith('98:99', expect.objectContaining({ uid: true }), { uid: true })
    expect(result.messages[0].bulk).toBe(true)
    expect(result.messages[1].preview).toHaveLength(240)
    expect(fake.download).toHaveBeenCalledTimes(1)
    expect(fake.download).toHaveBeenCalledWith('99', '1', { uid: true, maxBytes: 2048, chunkSize: 2048 })
    expect(fake.close).toHaveBeenCalledTimes(4)
  })
  it('只连接已校验的 IP，保留原始主机名验证 TLS', async () => {
    expect(await client.testConnection(creds)).toMatchObject({ ok: true, imapOk: true, smtpOk: true })
    expect(fake.imap).toHaveBeenCalledWith(expect.objectContaining({ host: '203.0.113.8', tls: { servername: 'imap.example' } }))
    expect(fake.smtp).toHaveBeenCalledWith(expect.objectContaining({ host: '203.0.113.8', tls: { servername: 'smtp.example' }, requireTLS: true }))
    expect(fake.lookup).toHaveBeenCalledTimes(2)
  })
  it('单侧失败不报就绪，两个方向分别测试', async () => {
    fake.verify.mockRejectedValueOnce(new Error('535'))
    expect(await client.testConnection(creds)).toMatchObject({ ok: false, imapOk: true, smtpOk: false, message: expect.stringContaining('发信') })
    fake.connect.mockRejectedValueOnce(new Error('broken'))
    expect(await client.testConnection(creds)).toMatchObject({ ok: false, imapOk: false, smtpOk: true })
  })
  it('协议库只用属性表示登录失败时也按授权码失效处理', async () => {
    fake.connect.mockRejectedValueOnce(Object.assign(new Error('Login denied'), { authenticationFailed: true }))
    fake.verify.mockRejectedValueOnce(Object.assign(new Error('Login denied'), { code: 'EAUTH' }))
    const result = await client.testConnection(creds)
    expect(result.tech).toContain('IMAP_AUTH_FAILED')
    expect(result.tech).toContain('SMTP_AUTH_FAILED')
  })
  it('拒绝含内网的混合解析结果', async () => {
    fake.lookup.mockResolvedValue([{ address: '203.0.113.8' }, { address: '127.0.0.1' }])
    expect((await client.testConnection(creds)).ok).toBe(false)
    expect(fake.connect).not.toHaveBeenCalled()
    expect(fake.verify).not.toHaveBeenCalled()
  })
  it('移动失败或无一成功报错，按回执报告部分成功', async () => {
    for (const result of [false, { uidMap: new Map() }]) {
      fake.move.mockResolvedValueOnce(result)
      await expect(client.moveMessages(creds, move)).rejects.toThrow()
    }
    fake.move.mockResolvedValueOnce({ uidMap: new Map([[2, 42]]) })
    expect(await client.moveMessages(creds, move)).toMatchObject({ movedCount: 1, requestedCount: 2, partial: true, targetUids: ['42'] })
  })
  it('写请求途中掉线按未知处理，明确拒收与授权失效仍是确定失败', async () => {
    fake.send.mockRejectedValueOnce(Object.assign(new Error('lost'), { code: 'ECONNRESET' }))
    fake.move.mockRejectedValueOnce(Object.assign(new Error('lost'), { code: 'ETIMEDOUT' }))
    await expect(client.sendMessage(creds, mail)).rejects.toThrow('核对')
    await expect(client.moveMessages(creds, move)).rejects.toThrow('核对')
    fake.send.mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'ESOCKET', responseCode: 550 }))
    await expect(client.sendMessage(creds, mail)).rejects.toThrow('refused')
  })
  it('全拒报错，部分拒收返回成功与失败地址', async () => {
    fake.send.mockResolvedValueOnce({ accepted: [], rejected: mail.to })
    await expect(client.sendMessage(creds, mail)).rejects.toThrow()
    const info = { messageId: 'm', accepted: [mail.to[0]], rejected: [mail.to[1]] }
    fake.send.mockResolvedValueOnce(info)
    expect(await client.sendMessage(creds, mail)).toMatchObject(info)
  })
  it('嵌套正文仅下载文本段，超大与老附件先过滤', async () => {
    fake.fetchOne.mockResolvedValueOnce({ size: 24 * 1024 ** 2, bodyStructure: {
      type: 'multipart/mixed', childNodes: [
        { type: 'multipart/alternative', childNodes: [{ type: 'text/plain', part: '1.1' }] },
        { type: 'image/png', part: '2', size: 21 * 1024 ** 2, parameters: { name: 'photo.png' } },
        { type: 'application/msword', part: '3', size: 4, disposition: 'attachment', dispositionParameters: { filename: 'old.doc' } },
      ],
    } })
    fake.download.mockResolvedValue({ content: Readable.from([Buffer.from('只读正文')]) })
    const result = await client.readMessage(creds, { uid: '7' })
    expect(result.textBody).toBe('只读正文')
    expect(result.dateMs).toBe(0)
    expect(result.attachments.map(a => a.supported)).toEqual([false, false])
    expect(fake.download).toHaveBeenCalledWith('7', '1.1', { uid: true, maxBytes: expect.any(Number) })
    expect(fake.fetchOne).toHaveBeenCalledTimes(1)
  })
  it('单段纯文本没有 part 编号时仍只按上限下载正文', async () => {
    fake.fetchOne.mockResolvedValueOnce({ size: 30 * 1024 ** 2, bodyStructure: { type: 'text/plain' } })
    fake.download.mockResolvedValue({ content: Readable.from([Buffer.from('单段正文')]) })
    expect((await client.readMessage(creds, { uid: '7' })).textBody).toBe('单段正文')
    expect(fake.download).toHaveBeenCalledWith('7', '1', { uid: true, maxBytes: 256 * 1024 })
    expect(fake.fetchOne).toHaveBeenCalledTimes(1)
  })
  it('没有正文且老附件不可读时禁止整封下载', async () => {
    fake.fetchOne.mockResolvedValueOnce({ size: 300, bodyStructure: { type: 'application/msword', parameters: { name: 'old.doc' } } })
    expect((await client.readMessage(creds, { uid: '7' })).attachments[0]?.supported).toBe(false)
    expect(fake.fetchOne).toHaveBeenCalledTimes(1)
  })
  it('全文搜索按 UID 降序限量，正文命中不再按信封过滤', async () => {
    fake.search.mockResolvedValueOnce([3, 99, 4])
    const rows = await client.searchMessages(creds, { query: '报销', limit: 2 })
    expect(fake.search).toHaveBeenCalledWith({ or: [{ from: '报销' }, { subject: '报销' }, { body: '报销' }] }, { uid: true })
    expect(fake.range).toHaveBeenCalledWith('99,4', expect.anything(), { uid: true })
    expect(rows.map(row => row.uid)).toEqual(['99','4'])
    fake.search.mockResolvedValueOnce([])
    expect(await client.searchMessages(creds, { query: '无结果' })).toHaveLength(0)
    expect(fake.range).toHaveBeenLastCalledWith('20:99', expect.anything(), undefined)
  })
  it('晨报按需取重要邮件短预览，只有标题的普通目录查询不额外读信', async () => {
    fake.download.mockImplementation(async () => ({ content: Readable.from(['请周五前确认住宿标准']) }))
    await client.searchMessages(creds, { limit: 3 })
    expect(fake.download).not.toHaveBeenCalled()
    const rows = await client.searchMessages(creds, { limit: 3, needsPreview: mail => mail.subject.includes('通知') })
    expect(fake.download).toHaveBeenCalledTimes(1)
    expect(rows.find(m => m.uid === '98')?.snippet).toBe('请周五前确认住宿标准')
  })
  it('原词优先，无命中再按中文二字片取 UID 交集或本地匹配标题和正文', async () => {
    fake.search.mockResolvedValueOnce([91])
    expect((await client.searchMessages(creds, { query: '住宿标准' }))[0]?.uid).toBe('91')
    expect(fake.search).toHaveBeenCalledTimes(1)
    fake.search.mockResolvedValueOnce([]).mockResolvedValueOnce([19, 20]).mockResolvedValueOnce([18, 19])
    expect((await client.searchMessages(creds, { query: '住宿标准' })).map(m => m.uid)).toEqual(['19'])
    expect(fake.search.mock.calls.slice(2).map(([c]) => c.or[1].subject)).toEqual(['住宿','标准'])
    fake.search.mockRejectedValue(new Error('unsupported'))
    fake.download.mockImplementation(async uid => ({ content: Readable.from([uid === '21' ? '住宿报销相关标准' : '仅住宿']) }))
    expect((await client.searchMessages(creds, { query: '住宿标准' })).map(m => m.uid).sort()).toEqual(['21','98'])
  })
  it('不支持 OR 时先试主题再试发件人，均不支持才扫描 80 封', async () => {
    fake.search.mockRejectedValue(new Error('unsupported')).mockRejectedValueOnce(new Error()).mockRejectedValueOnce(new Error()).mockResolvedValueOnce([7])
    expect((await client.searchMessages(creds, { query: '李' }))[0]?.uid).toBe('7')
    expect(fake.search.mock.calls.slice(1).map(row => row[0])).toEqual([{ subject: '李' }, { from: '李' }])
    expect((await client.searchMessages(creds, { query: '王' })).scannedCount).toBe(80)
    expect(fake.range).toHaveBeenLastCalledWith('20:99', expect.anything(), undefined)
  })
  it('正文与附件按段读取，超限跳过，最多三次，单件失败隔离与截断', async () => {
    fake.fetchOne.mockResolvedValueOnce({ bodyStructure: { type: 'multipart/mixed', childNodes: [
      { type: 'text/plain', part: '1' },
      ...['过大.pdf','旧.doc','一.pdf','二.txt','三.docx','四.csv'].map((name,i) => ({
        type: 'application/octet-stream', part: String(i+2), size: i === 0 ? 21*1024**2 : 5, parameters: { name },
      })),
    ] } })
    fake.download.mockImplementation(async () => ({ content: Readable.from([Buffer.from('正文')]) }))
    const parseAttachment = vi.fn(async () => '字'.repeat(3100)).mockRejectedValueOnce(new Error('secret'))
    const result = await client.readMessage(creds, { uid: '7', parseAttachment })
    expect(result.textBody).toBe('正文')
    expect(fake.download.mock.calls.map(row => row[1])).toEqual(['1','4','5','6'])
    expect(result.attachments[2]?.skipReason).toContain('解析失败')
    expect(result.attachments[3]?.extractedText).toHaveLength(3000)
    expect(result.attachments[4]?.extractedText).toHaveLength(3000)
    expect(result.attachments[5]?.extractedText).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('secret')
  })
  it('允许返回 50 封且空命中也带回扫描窗口', async () => {
    const recent = await client.searchMessages(creds, { limit: 50 })
    expect(recent).toHaveLength(50)
    expect(recent.every(m => m.dateMs === 0)).toBe(true)
    const result = await client.searchMessages(creds, { query: '无匹配' })
    expect(result).toHaveLength(0)
    expect(result.scannedCount).toBe(80)
  })
})
