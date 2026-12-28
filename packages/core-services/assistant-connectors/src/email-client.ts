import { ImapFlow, type MessageStructureObject } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import {
  MAX_MAIL_ATTACHMENT_BYTES, classifyAttachmentSupport,
  redactConnectorText,
  type EmailAccountView,
  type EmailAttachmentSummary,
  type EmailMessageDetail,
  type EmailMessageSummary,
  type EmailTestResult,
} from './contract.ts'
import { classifyFileExtension } from '../../document-reader/src/contract.ts'
import { assertSafeExternalHost } from './ssrf.ts'

/**
 * 通用邮箱传输层（复用成熟开源库 `imapflow` + `nodemailer` + `mailparser`，严禁手搓 IMAP/SMTP）：
 * - 对网易 126/163 显式发送 RFC 2971 `clientInfo`（避开 `Unsafe Login` 拦截）；
 * - 按 IMAP `SPECIAL-USE`（`\Trash` / `\Sent` / `\Junk`）识别目录，兼容中文邮箱目录名；
 * - 附件前置过滤 > 20MB 与老格式/压缩包，避免小内存服务器 OOM。
 */

export interface EmailConnectionCredentials {
  readonly account: Pick<
    EmailAccountView,
    'id' | 'provider' | 'email' | 'imapHost' | 'imapPort' | 'imapSecure' | 'smtpHost' | 'smtpPort' | 'smtpSecure' | 'trashFolder' | 'sentFolder'
  >
  readonly authCode: string
}

export interface EmailSearchInput {
  query?: string
  limit?: number
  folder?: string
  /** 仅晨报装配传入，最多为六封重要邮件取正文短预览。 */
  needsPreview?: (mail: EmailMessageSummary) => boolean
}
type SearchWindow = EmailMessageSummary[] & { scannedCount?: number }
type SendResult = { messageId: string; accepted?: readonly string[]; rejected?: readonly string[] }
type MoveResult = { movedCount: number; requestedCount?: number; partial?: boolean; targetUids?: readonly string[] | null }

export class EmailOutcomeUnknownError extends Error {}

// 写请求交给协议库后掉线，无法确认对端是否已提交。明确的认证/拒收回执仍按失败处理。
function classifyWriteError(error: unknown): never {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : ''
  const response = error && typeof error === 'object' && 'responseCode' in error ? Number(error.responseCode) : 0
  if (!isAuthFailureError(error) && !response &&
    (/^(ECONNRESET|ETIMEDOUT|EPIPE|ESOCKET|ECONNECTION|ConnectionClosed|NoConnection|SocketTimeout)$/iu.test(code)
      || /socket hang up|timed? ?out|connection (closed|lost|reset)/iu.test(String(error)))) {
    throw new EmailOutcomeUnknownError('未收到完整回执，请到邮箱核对。')
  }
  throw error
}

const bulkHeader = /^(?:list-unsubscribe:|list-id:|precedence:\s*(?:list|bulk|junk))/imu
export interface InboxHead { validity: string; uid: number }
export interface InboxMail {
  uid: number
  from: string
  subject: string
  bulk?: boolean
  reply?: boolean
  preview?: string
}

type ReadMessageInput = {
  uid: string
  folder?: string
  parseAttachment?: (name: string, bytes: Uint8Array) => Promise<string>
}

export interface EmailTransport {
  checkInbox?(creds: EmailConnectionCredentials, previous: InboxHead | null,
    needsPreview: (mail: InboxMail) => boolean, signal: AbortSignal): Promise<InboxHead & { messages: InboxMail[] }>
  testConnection(creds: EmailConnectionCredentials): Promise<EmailTestResult>
  detectFolders?(creds: EmailConnectionCredentials): Promise<{ trashFolder: string | null; sentFolder: string | null }>
  searchMessages(creds: EmailConnectionCredentials, input: EmailSearchInput): Promise<SearchWindow>
  readMessage(creds: EmailConnectionCredentials, input: ReadMessageInput): Promise<EmailMessageDetail>
  sendMessage(creds: EmailConnectionCredentials, input: { to: readonly string[]; subject: string; bodyText: string }): Promise<SendResult>
  moveMessages(creds: EmailConnectionCredentials, input: { uids: readonly string[]; sourceFolder: string; targetFolder: string }): Promise<MoveResult>
}

const MAX_TEXT_BYTES = 256 * 1024

function inspectParts(root?: MessageStructureObject) {
  const attachments: EmailAttachmentSummary[] = []
  const attachmentParts: string[] = []
  const bodies: MessageStructureObject[] = []
  function visit(part: MessageStructureObject) {
    const type = part.type.toLowerCase()
    const name = part.dispositionParameters?.filename || part.parameters?.name
    if (name || part.disposition?.toLowerCase() === 'attachment' || (!type.startsWith('multipart/') && !type.startsWith('text/'))) {
      const filename = name || '未命名附件'
      const sizeBytes = part.size ?? 0
      attachmentParts.push(part.part || (root === part ? '1' : ''))
      attachments.push({ filename, sizeBytes, contentType: type, ...classifyAttachmentSupport(filename, sizeBytes) })
      return // 不把转发附件内的正文当作外层正文
    }
    // 单段根节点没有编号。ImapFlow 会把它的第 1 段映射为 TEXT 并解码字符集。
    if (type === 'text/plain' || type === 'text/html') {
      if (part.part) bodies.push(part)
      else if (part === root) bodies.push({ ...part, part: '1' })
    }
    for (const child of part.childNodes ?? []) visit(child)
  }
  if (root) visit(root)
  return { attachments, attachmentParts, body: bodies.find(p => p.type.toLowerCase() === 'text/plain') ?? bodies[0] }
}

async function downloadAttachment(client: ImapFlow, uid: string, part: string) {
  if (!part) throw new Error('未提供附件编号')
  const { content } = await client.download(uid, part, { uid: true, maxBytes: MAX_MAIL_ATTACHMENT_BYTES + 1 })
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of content) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_MAIL_ATTACHMENT_BYTES) throw new Error('附件过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

async function downloadText(client: ImapFlow, uid: string, part: MessageStructureObject, maxBytes = MAX_TEXT_BYTES): Promise<string> {
  const { content } = await client.download(uid, part.part, { uid: true, maxBytes, ...(maxBytes < MAX_TEXT_BYTES ? { chunkSize: maxBytes } : {}) })
  const chunks: Buffer[] = []
  for await (const chunk of content) chunks.push(Buffer.from(chunk))
  const bytes = Buffer.concat(chunks)
  // imapflow.download 已解码传输编码与文本字符集。
  if (part.type.toLowerCase() === 'text/html') {
    const parsed = await simpleParser(Buffer.concat([Buffer.from('Content-Type: text/html; charset=utf-8\r\n\r\n'), bytes]))
    return parsed.text ?? ''
  }
  return bytes.toString('utf8')
}

const MAX_READ_MESSAGE_BYTES = 25 * 1024 * 1024

const DEFAULT_CLIENT_INFO = {
  name: 'Xiaoling',
  version: '1.0.0',
  vendor: 'PersonalAgent',
} as const

export function isAuthFailureError(error: unknown): boolean {
  if (error && typeof error === 'object') {
    if ('status' in error && (error.status === 401 || error.status === 403)) return true
    if ('authenticationFailed' in error && error.authenticationFailed === true) return true
    if ('code' in error && (error.code === 'EAUTH' || error.code === 'auth_expired')) return true
  }
  const msg = error instanceof Error ? error.message : String(error)
  return /AUTHENTICATIONFAILED|auth[_ ]expired|auth[_ ]failed|EAUTH|Invalid credentials|Unsafe Login|授权码|登录失败|535|534/iu.test(msg)
}

function makeImapClient(creds: EmailConnectionCredentials, endpoint: { host: string; resolvedIp: string }): ImapFlow {
  // 对全部邮箱默认附带 RFC 2971 clientInfo，避免网易 126/163 报 Unsafe Login
  return new ImapFlow({
    host: endpoint.resolvedIp,
    servername: endpoint.host,
    tls: { servername: endpoint.host },
    doSTARTTLS: !creds.account.imapSecure,
    port: creds.account.imapPort,
    secure: creds.account.imapSecure,
    auth: {
      user: creds.account.email,
      pass: creds.authCode,
    },
    disableAutoIdle: true,
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 25_000,
    clientInfo: { ...DEFAULT_CLIENT_INFO },
  })
}

async function detectSpecialFolders(client: ImapFlow): Promise<{ trashFolder: string | null; sentFolder: string | null }> {
  let trashFolder: string | null = null
  let sentFolder: string | null = null
  try {
    const boxes = await client.list()
    for (const box of boxes) {
      const use = typeof box.specialUse === 'string' ? box.specialUse.toLowerCase() : ''
      if (trashFolder === null && (use === '\\trash' || /已删除|回收站|trash|deleted/iu.test(box.path))) {
        trashFolder = box.path
      }
      if (sentFolder === null && (use === '\\sent' || /已发送|sent/iu.test(box.path))) {
        sentFolder = box.path
      }
    }
  } catch {
    // 某些老邮箱不支持 SPECIAL-USE 列表时保持回退默认值
  }
  return {
    trashFolder: trashFolder ?? 'Deleted Messages',
    sentFolder: sentFolder ?? 'Sent Messages',
  }
}

export function chineseSearchTerms(query: string) {
  if (!/\p{Script=Han}{3}/u.test(query)) return []
  const terms = new Set<string>()
  for (const word of query.toLowerCase().match(/\p{Script=Han}+|[^\p{Script=Han}\s]+/gu) ?? []) {
    if (!/^\p{Script=Han}{3}/u.test(word)) { terms.add(word); continue }
    const chars = Array.from(word)
    for (let i = 0; i < chars.length; i += 2) terms.add(chars.slice(Math.min(i, chars.length - 2), i + 2).join(''))
  }
  return terms.size <= 12 ? [...terms] : []
}

export class ImapSmtpEmailTransport implements EmailTransport {
  private readonly allowTestHosts: boolean

  constructor(options?: { allowTestHosts?: boolean }) {
    this.allowTestHosts = options?.allowTestHosts === true
  }

  private async imap(creds: EmailConnectionCredentials) {
    const endpoint = await assertSafeExternalHost(creds.account.imapHost, { allowTestHosts: this.allowTestHosts })
    return makeImapClient(creds, endpoint)
  }

  private async smtp(creds: EmailConnectionCredentials) {
    const endpoint = await assertSafeExternalHost(creds.account.smtpHost, { allowTestHosts: this.allowTestHosts })
    return nodemailer.createTransport({
      host: endpoint.resolvedIp, port: creds.account.smtpPort, secure: creds.account.smtpSecure,
      requireTLS: !creds.account.smtpSecure,
      tls: { servername: endpoint.host },
      auth: { user: creds.account.email, pass: creds.authCode },
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 25_000,
    })
  }

  async testConnection(creds: EmailConnectionCredentials): Promise<EmailTestResult> {
    const [incoming, outgoing] = await Promise.allSettled([
      (async () => {
        const client = await this.imap(creds)
        try {
          await client.connect()
          const folders = await detectSpecialFolders(client)
          const status = await client.status('INBOX', { messages: true })
          return { ...folders, inboxCount: status.messages ?? 0 }
        } finally {
          await client.logout().catch(() => client.close())
        }
      })(),
      (async () => {
        const smtp = await this.smtp(creds)
        try {
          if (!await smtp.verify()) throw new Error('SMTP 验证失败')
        } finally { smtp.close() }
      })(),
    ])
    if (incoming.status === 'fulfilled' && outgoing.status === 'fulfilled') {
      return { ok: true, imapOk: true, smtpOk: true, message: '连接成功，收发就绪。', ...incoming.value }
    }
    const errors: string[] = []
    for (const [protocol, result] of [['IMAP', incoming], ['SMTP', outgoing]] as const) {
      if (result.status !== 'rejected') continue
      const err = result.reason
      const raw = redactConnectorText(String(err).replaceAll(creds.authCode, '[已隐藏]')).slice(0, 180)
      errors.push(`${protocol}_${isAuthFailureError(err) ? 'AUTH_FAILED' : 'CONNECT_FAILED'} · ${raw}`)
    }
    const imapOk = incoming.status === 'fulfilled'
    const smtpOk = outgoing.status === 'fulfilled'
    const hint = errors.some(e => e.includes('AUTH_FAILED')) ? '请检查授权码与邮箱服务开关。' : '请检查服务器地址、端口和网络。'
    return { ok: false, imapOk, smtpOk, tech: errors.join(' / '),
      message: `收信${imapOk ? '正常' : '失败'}，发信${smtpOk ? '正常' : '失败'}。${hint}` }
  }

  async detectFolders(creds: EmailConnectionCredentials): Promise<{ trashFolder: string | null; sentFolder: string | null }> {
    const client = await this.imap(creds)
    try {
      await client.connect()
      return await detectSpecialFolders(client)
    } finally {
      try {
        await client.logout()
      } catch {
        client.close()
      }
    }
  }

  async checkInbox(creds: EmailConnectionCredentials, previous: InboxHead | null,
    needsPreview: (mail: InboxMail) => boolean, signal: AbortSignal) {
    signal.throwIfAborted()
    const client = await this.imap(creds)
    let closed = false
    const close = () => {
      if (closed) return
      closed = true
      client.close()
    }
    signal.addEventListener('abort', close, { once: true })
    client.on('error', close)
    try {
      signal.throwIfAborted()
      await client.connect()
      signal.throwIfAborted()
      // UIDNEXT - 1 是服务器已分配编号的上界。空箱、首次连接和无变化时无需选中邮箱。
      const status = await client.status('INBOX', { uidNext: true, uidValidity: true })
      signal.throwIfAborted()
      if (!status.uidValidity || !status.uidNext) throw new Error('邮箱暂时无法确认新邮件进度。')
      const head = { uid: status.uidNext - 1, validity: String(status.uidValidity), messages: [] as InboxMail[] }
      if (!previous || previous.validity !== head.validity || previous.uid >= head.uid) return head
      const lock = await client.getMailboxLock('INBOX', { readOnly: true })
      try {
        signal.throwIfAborted()
        if (!client.mailbox || String(client.mailbox.uidValidity) !== head.validity) throw new Error('收件箱已重建。')
        const previews: [InboxMail, MessageStructureObject][] = []
        // 固定上界，不用 IMAP 的 *（空增量时可能反向命中上一封）。
        for await (const msg of client.fetch(`${previous.uid + 1}:${head.uid}`, {
          uid: true, envelope: true, bodyStructure: true, headers: ['List-Unsubscribe', 'Precedence', 'List-Id'],
        }, { uid: true })) {
          signal.throwIfAborted()
          if (msg.uid <= previous.uid || msg.uid > head.uid) continue
          const sender = msg.envelope?.from?.[0]
          const mail: InboxMail = {
            uid: msg.uid,
            from: (sender?.name ? `${sender.name} <${sender.address ?? ''}>` : sender?.address) || '未知发件人',
            subject: msg.envelope?.subject?.trim() || '（无主题）',
            bulk: bulkHeader.test(msg.headers?.toString() ?? ''),
            reply: !!msg.envelope?.inReplyTo,
          }
          head.messages.push(mail)
          const part = inspectParts(msg.bodyStructure).body
          if (part && needsPreview(mail)) previews.push([mail, part])
        }
        // 退出 fetch 迭代后才可在同一连接取正文片段，绝不下载附件。
        for (const [mail, part] of previews) {
          signal.throwIfAborted()
          try {
            mail.preview = (await downloadText(client, String(mail.uid), part, 2048)).trim().slice(0, 240)
          } catch (error) {
            // 单封正文不可用仍可按信封判断，不能让它阻塞同轮其他邮件。
            if (signal.aborted || isAuthFailureError(error)) throw error
          }
        }
        // 空结果或最后一封预览也可能晚于本轮取消，不得交回新的同步进度。
        signal.throwIfAborted()
        return head
      } finally { lock.release() }
    } finally {
      signal.removeEventListener('abort', close)
      close()
    }
  }

  async searchMessages(
    creds: EmailConnectionCredentials,
    input: EmailSearchInput,
  ): Promise<SearchWindow> {
    const folder = input.folder && input.folder.trim().length > 0 ? input.folder.trim() : 'INBOX'
    const limit = Math.min(50, Math.max(1, Math.trunc(input.limit ?? 30)))
    const query = typeof input.query === 'string' ? input.query.trim() : ''

    const client = await this.imap(creds)
    try {
      await client.connect()
      const lock = await client.getMailboxLock(folder)
      try {
        const mailboxInfo = client.mailbox
        const total = mailboxInfo && typeof mailboxInfo === 'object' && typeof mailboxInfo.exists === 'number'
          ? mailboxInfo.exists
          : 0
        if (total <= 0) return Object.assign([], { scannedCount: 0 })
        const parts = chineseSearchTerms(query)
        async function search(term: string) {
          for (const criteria of [{ or: [{ from: term }, { subject: term }, { body: term }] }, { subject: term }, { from: term }]) {
            try {
              const result = await client.search(criteria, { uid: true })
              if (Array.isArray(result) && result.length) return result
              if (Array.isArray(result) && 'or' in criteria) return []
            } catch { /* 部分 IMAP 服务不支持 OR、BODY 或 UTF-8 */ }
          }
          return undefined
        }
        let hits = query ? await search(query) : undefined
        if (!hits?.length && parts.length) {
          // 每个片段可命中不同字段，取 UID 交集，交集完成后才截断。
          let common: number[] | undefined
          for (const term of parts) {
            const matches = await search(term)
            if (!matches?.length) { common = undefined; break }
            const set = new Set(matches)
            common = common ? common.filter(id => set.has(id)) : matches
            if (!common.length) break
          }
          hits = common?.length ? common : undefined
        }
        if (hits?.length === 0) return Object.assign([], { scannedCount: total })
        hits = hits?.sort((a,b) => b - a).slice(0, limit)
        const previewParts = new Map<string, MessageStructureObject>()
        const pending: Array<{ item: EmailMessageSummary; body?: MessageStructureObject }> = []
        const fetchCount = Math.min(total, query.length > 0 ? 80 : limit)
        const startSeq = Math.max(1, total - fetchCount + 1)
        const items: EmailMessageSummary[] = []
        let scannedCount = 0
        for await (const msg of client.fetch(hits?.join(',') ?? `${startSeq}:${total}`, {
          uid: true,
          envelope: true,
          bodyStructure: true,
          ...(input.needsPreview && { headers: ['List-Unsubscribe', 'Precedence', 'List-Id'] }),
        }, hits ? { uid: true } : undefined)) {
          scannedCount++
          const fromEntry = msg.envelope?.from?.[0]
          const fromLabel = fromEntry
            ? (fromEntry.name ? `${fromEntry.name} <${fromEntry.address ?? ''}>` : (fromEntry.address ?? ''))
            : '未知发件人'
          const subject = msg.envelope?.subject?.trim() || '（无主题）'
          const structText = JSON.stringify(msg.bodyStructure ?? {})
          const hasAttachments = /"disposition":"attachment"/iu.test(structText)
          // 缺失日期不能伪装成刚刚收到的更新通知。
          const dateMs = msg.envelope?.date instanceof Date ? msg.envelope.date.getTime() || 0 : 0
          const item = {
            uid: String(msg.uid),
            folder,
            from: fromLabel,
            subject,
            dateMs,
            snippet: subject,
            ...(input.needsPreview && {
              reply: !!msg.envelope?.inReplyTo,
              bulk: bulkHeader.test(msg.headers?.toString() ?? ''),
            }),
            hasAttachments,
            attachmentCount: hasAttachments ? 1 : 0,
          }
          if (!query && input.needsPreview?.(item)) {
            const part = inspectParts(msg.bodyStructure).body
            if (part) previewParts.set(item.uid, part)
          }
          if (hits || !query) items.push(item)
          else pending.push({ item, body: msg.bodyStructure ? inspectParts(msg.bodyStructure).body : undefined })
        }
        // IMAP fetch 迭代期间禁止嵌套 download，退出迭代后再按需取解码正文。
        const partial: EmailMessageSummary[] = []
        for (const { item, body } of pending) {
          let text = (item.from + ' ' + item.subject).toLowerCase()
          if (body && !text.includes(query.toLowerCase())) {
            try { text += ' ' + (await downloadText(client, item.uid, body, 64 * 1024)).toLowerCase() }
            catch { /* 单封正文不可读，仍可匹配标题和发件人 */ }
          }
          if (text.includes(query.toLowerCase())) items.push(item)
          else if (parts.length && parts.every(term => text.includes(term))) partial.push(item)
        }
        if (!items.length) items.push(...partial)
        items.sort((a, b) => hits ? Number(b.uid) - Number(a.uid) : b.dateMs - a.dateMs)
        const selected = items.slice(0, limit)
        for (const item of selected.filter(m => previewParts.has(m.uid)).slice(0, 6)) {
          try {
            const text = await downloadText(client, item.uid, previewParts.get(item.uid)!, 2048)
            const preview = redactConnectorText(text).slice(0, 240)
            if (preview) Object.assign(item, { snippet: preview })
          } catch { /* 正文不可读仍保留标题 */ }
        }
        return Object.assign(selected, { scannedCount: hits ? total : scannedCount })
      } finally {
        lock.release()
      }
    } finally {
      try {
        await client.logout()
      } catch {
        client.close()
      }
    }
  }

  async readMessage(
    creds: EmailConnectionCredentials,
    input: ReadMessageInput,
  ): Promise<EmailMessageDetail> {
    const folder = input.folder && input.folder.trim().length > 0 ? input.folder.trim() : 'INBOX'
    const rawUid = input.uid.trim()
    if (!/^\d+$/u.test(rawUid)) {
      throw new Error('邮件编号无效')
    }
    const uidNum = Number(rawUid)
    if (!Number.isSafeInteger(uidNum) || uidNum <= 0) {
      throw new Error('邮件编号无效')
    }

    const client = await this.imap(creds)
    try {
      await client.connect()
      const lock = await client.getMailboxLock(folder)
      try {
        const meta = await client.fetchOne(
          String(uidNum),
          { uid: true, size: true, envelope: true, bodyStructure: true },
          { uid: true },
        )
        if (!meta) {
          throw new Error('没有找到这封邮件，可能已被移走或删除')
        }
        const inspected = inspectParts(meta.bodyStructure)
        let attachments = inspected.attachments
        let loaded: Buffer[] | undefined
        let bodyRaw: string
        if (inspected.body) {
          bodyRaw = (await downloadText(client, String(uidNum), inspected.body)).trim()
        } else if (meta.size !== undefined && meta.size > 0 && meta.size <= MAX_READ_MESSAGE_BYTES
          && attachments.every(item => item.supported && item.sizeBytes > 0)) {
          const fetched = await client.fetchOne(String(uidNum), { uid: true, source: true }, { uid: true })
          if (!fetched || !fetched.source) throw new Error('没有找到这封邮件，可能已被移走或删除')
          const parsed = await simpleParser(fetched.source)
          loaded = parsed.attachments.map(att => att.content)
          attachments = parsed.attachments.map(att => {
            const filename = att.filename?.trim() || '未命名附件'
            const sizeBytes = att.size ?? att.content.length
            return { filename, contentType: att.contentType, sizeBytes, ...classifyAttachmentSupport(filename, sizeBytes) }
          })
          bodyRaw = (parsed.text ?? '').trim()
        } else {
          bodyRaw = '没有可单独读取的正文。邮件大小未知、超过 25MB 或含不支持的附件，已跳过整封下载，请到邮箱查看。'
        }
        if (input.parseAttachment) {
          let attempts = 0
          for (let i = 0; i < attachments.length && attempts < 3; i++) {
            const att = attachments[i]!
            if (!att.supported || att.sizeBytes > MAX_MAIL_ATTACHMENT_BYTES || !classifyFileExtension(att.filename).supported) continue
            attempts++
            try {
              const bytes = loaded?.[i] ?? await downloadAttachment(client, rawUid, inspected.attachmentParts[i] ?? '')
              const text = (await input.parseAttachment(att.filename, bytes)).trim()
              attachments[i] = text ? { ...att, extractedText: text.slice(0, 3000) } : { ...att, skipReason: '未提取到可读文字' }
            } catch {
              attachments[i] = { ...att, skipReason: '附件解析失败，请到邮箱查看原件' }
            }
          }
        }
        const label = (entry: { name?: string; address?: string }) => entry.name ? `${entry.name} <${entry.address ?? ''}>` : entry.address ?? ''
        const fromText = meta.envelope?.from?.map(label).join(', ') || '未知发件人'
        const toText = meta.envelope?.to?.map(label) ?? []
        const textBody = bodyRaw.length > 8000 ? `${bodyRaw.slice(0, 8000)}\n…（正文过长已截断）` : bodyRaw
        return {
          uid: String(uidNum),
          folder,
          from: fromText,
          to: toText,
          subject: meta.envelope?.subject?.trim() || '（无主题）',
          dateMs: meta.envelope?.date instanceof Date ? meta.envelope.date.getTime() || 0 : 0,
          snippet: textBody.slice(0, 120),
          hasAttachments: attachments.length > 0,
          attachmentCount: attachments.length,
          textBody,
          attachments,
        }
      } finally {
        lock.release()
      }
    } finally {
      try {
        await client.logout()
      } catch {
        client.close()
      }
    }
  }

  async sendMessage(
    creds: EmailConnectionCredentials,
    input: { to: readonly string[]; subject: string; bodyText: string },
  ): Promise<SendResult> {
    const transporter = await this.smtp(creds)
    try {
      const info = await transporter.sendMail({
        from: creds.account.email, to: input.to.join(', '), subject: input.subject, text: input.bodyText,
      }).catch(classifyWriteError)
      const addresses = (list: readonly (string | { address: string })[]) => list.map(item => typeof item === 'string' ? item : item.address)
      const accepted = addresses(info.accepted ?? [])
      const rejected = addresses(info.rejected ?? [])
      if (!accepted.length) throw new Error('邮件服务器未接受任何收件人。')
      return { messageId: info.messageId || 'sent', accepted, rejected }
    } finally { transporter.close() }
  }

  async moveMessages(
    creds: EmailConnectionCredentials,
    input: { uids: readonly string[]; sourceFolder: string; targetFolder: string },
  ): Promise<MoveResult> {
    const validUids = input.uids
      .map((raw) => raw.trim())
      .filter((raw) => /^\d+$/u.test(raw))
      .map((raw) => Number(raw))
      .filter((n) => Number.isSafeInteger(n) && n > 0)
    if (!validUids.length || validUids.length !== input.uids.length) throw new Error('邮件编号无效')

    const client = await this.imap(creds)
    try {
      await client.connect()
      const lock = await client.getMailboxLock(input.sourceFolder)
      try {
        const moveResult = await client.messageMove(validUids.join(','), input.targetFolder, { uid: true }).catch(classifyWriteError)
        if (!moveResult) throw new Error('邮件服务器未能移动邮件。')
        if (!(moveResult.uidMap instanceof Map)) throw new EmailOutcomeUnknownError('未收到移动明细，请到邮箱核对。')
        const targetUids = [...new Set(validUids.map(uid => moveResult.uidMap?.get(uid))
          .filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0))]
          .map(String)
        if (!targetUids.length) throw new Error('未移动任何邮件。')
        return { movedCount: targetUids.length, requestedCount: validUids.length, partial: targetUids.length !== validUids.length, targetUids }
      } finally {
        lock.release()
      }
    } finally {
      try {
        await client.logout()
      } catch {
        client.close()
      }
    }
  }
}
