import { getEventListeners } from 'node:events'
import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ImapSmtpEmailTransport, type EmailConnectionCredentials,
} from '../../packages/core-services/assistant-connectors/src/email-client.ts'

const io = vi.hoisted(() => ({
  lookup: vi.fn(), connect: vi.fn(), close: vi.fn(), status: vi.fn(),
  lock: vi.fn(), release: vi.fn(), fetch: vi.fn(), download: vi.fn(),
}))
vi.mock('node:dns/promises', () => ({ lookup: io.lookup }))
vi.mock('../../packages/core-services/assistant-connectors/node_modules/imapflow', () => ({
  ImapFlow: class {
    on() {}
    connect = io.connect
    close = io.close
    status = io.status
    getMailboxLock = io.lock
    fetch = io.fetch
    download = io.download
    mailbox = { uidValidity: 1n }
  },
}))

const transport = new ImapSmtpEmailTransport()
const creds: EmailConnectionCredentials = {
  account: {
    id: 'fixture', provider: 'corp', email: 'sample@example.org',
    imapHost: 'imap.example.org', imapPort: 993, imapSecure: true,
    smtpHost: 'smtp.example.org', smtpPort: 587, smtpSecure: false,
    trashFolder: null, sentFolder: null,
  },
  authCode: 'test-only',
}
const mail = { uid: 2, envelope: { subject: '收件样例' }, bodyStructure: { type: 'text/plain' } }
const status = { uidNext: 3, uidValidity: 1n }
const lock = { release: io.release }
let controller: AbortController
const reason = new Error('stop')
const preview = vi.fn(() => true)
const check = (first = false) => transport.checkInbox(creds,
  first ? null : { validity: '1', uid: 1 }, preview, controller.signal)

beforeEach(() => {
  vi.clearAllMocks()
  controller = new AbortController()
  io.lookup.mockResolvedValue([{ address: '203.0.113.8', family: 4 }])
  io.connect.mockResolvedValue(undefined)
  io.status.mockResolvedValue(status)
  io.lock.mockResolvedValue(lock)
  io.fetch.mockImplementation(async function* () { yield mail })
  io.download.mockImplementation(async () => ({ content: Readable.from(['试读']) }))
})

function clean(locked: boolean) {
  expect(io.release).toHaveBeenCalledTimes(locked ? 1 : 0)
  expect(io.close).toHaveBeenCalledOnce()
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
}

describe('收件检查取消后不推进同步进度', () => {
  it('预先取消不会查询服务器地址', async () => {
    controller.abort(reason)
    await expect(check()).rejects.toBe(reason)
    expect(io.lookup).not.toHaveBeenCalled()
    expect(io.connect).not.toHaveBeenCalled()
  })

  it('连接期间取消不查询收件状态', async () => {
    io.connect.mockImplementationOnce(async () => { controller.abort(reason) })
    await expect(check()).rejects.toBe(reason)
    expect(io.status).not.toHaveBeenCalled()
    clean(false)
  })

  it('首次同步读取状态后取消也不返回新进度', async () => {
    io.status.mockImplementationOnce(async () => { controller.abort(reason); return status })
    await expect(check(true)).rejects.toBe(reason)
    expect(io.lock).not.toHaveBeenCalled()
    clean(false)
  })

  it('等待锁期间取消会归还迟到的锁，不读取邮件', async () => {
    io.lock.mockImplementationOnce(async () => { controller.abort(reason); return lock })
    await expect(check()).rejects.toBe(reason)
    expect(io.fetch).not.toHaveBeenCalled()
    clean(true)
  })

  it('枚举时取消不向后传递消息', async () => {
    io.fetch.mockImplementationOnce(async function* () { controller.abort(reason); yield mail })
    await expect(check()).rejects.toBe(reason)
    expect(preview).not.toHaveBeenCalled()
    expect(io.download).not.toHaveBeenCalled()
    clean(true)
  })

  it('最后一次预览取消，晚到内容不能作为同步成功', async () => {
    io.download.mockImplementationOnce(async () => {
      controller.abort(reason)
      return { content: Readable.from(['已经取消']) }
    })
    await expect(check()).rejects.toBe(reason)
    clean(true)
  })

  it('空迭代器收尾前取消也不会推进进度', async () => {
    io.fetch.mockImplementationOnce(async function* () { controller.abort(reason) })
    await expect(check()).rejects.toBe(reason)
    clean(true)
  })

  it('单封预览失败时保留信封', async () => {
    io.download.mockRejectedValueOnce(new Error('preview unavailable'))
    const head = await check()
    expect(head).toMatchObject({ uid: 2, messages: [{ uid: 2, subject: '收件样例' }] })
    expect(head.messages[0]!.preview).toBeUndefined()
    clean(true)
  })

  it('预览出现账户错误时不能当成单封预览失败', async () => {
    const failed = Object.assign(new Error('account unavailable'), { authenticationFailed: true })
    io.download.mockRejectedValueOnce(failed)
    await expect(check()).rejects.toBe(failed)
    clean(true)
  })
})
