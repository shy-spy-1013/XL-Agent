import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import { createRequire } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import { driveStatus, moveHeaders } from '../../packages/core-services/assistant-connectors/src/drive-client.ts'
import { remoteMcp } from '../../packages/core-services/assistant-connectors/src/mcp-remote.ts'
import { extractWebArticle } from '../../packages/bundles/assistant/src/web-article.ts'

// Resolve the actual packages used by the connector. No network accounts or global packages.
const dependency = createRequire(new URL('../../packages/core-services/assistant-connectors/package.json', import.meta.url))

async function localServer(listen: RequestListener, run: (url: string) => Promise<void>) {
  const server = createServer(listen)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing address')
    await run('http://127.0.0.1:' + address.port)
  } finally {
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
  }
}

describe('installed client compatibility', () => {
  it('round-trips Unicode, plain text, HTML and attachment bytes without opening an SMTP connection', async () => {
    const nodemailer = dependency('nodemailer')
    const { simpleParser } = dependency('mailparser')
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' })
    const source = Buffer.from([0, 1, 17, 241, 255])
    try {
      const sent = await transport.sendMail({
        from: 'sender@example.org', to: 'reader@example.org', subject: '项目日报',
        text: '本地示例', html: '<p>本地示例</p>',
        attachments: [{ filename: '资料.bin', content: source }],
      })
      expect(sent.envelope.to).toEqual(['reader@example.org'])
      const mail = await simpleParser(sent.message)
      expect(mail.subject).toBe('项目日报')
      expect(mail.text?.trim()).toBe('本地示例')
      expect(mail.html).toContain('本地示例')
      expect(mail.attachments).toHaveLength(1)
      expect(mail.attachments[0].filename).toBe('资料.bin')
      expect(mail.attachments[0].content).toEqual(source)
    } finally { transport.close() }
  })

  it('parses WebDAV properties and forwards the version condition exactly once', async () => {
    const methods: string[] = []
    let condition: string | undefined
    await localServer((req, res) => {
      req.resume()
      methods.push(req.method ?? '')
      if (req.url === '/missing') { res.writeHead(404).end(); return }
      if (req.method === 'MOVE') {
        condition = req.headers['if-match']
        res.writeHead(201).end()
        return
      }
      if (req.method === 'GET') { res.end('hello'); return }
      res.writeHead(207, { 'content-type': 'application/xml' })
      res.end(`<?xml version="1.0"?>
        <d:multistatus xmlns:d="DAV:"><d:response><d:href>/notes.txt</d:href><d:propstat><d:prop>
          <d:getcontentlength>5</d:getcontentlength><d:resourcetype/><d:getetag>"revision"</d:getetag>
          <d:getlastmodified>Tue, 01 Jan 2019 12:00:00 GMT</d:getlastmodified>
        </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`)
    }, async (url) => {
      const client = dependency('webdav').createClient(url)
      const signal = AbortSignal.timeout(4000)
      const stat = await client.stat('/notes.txt', { signal })
      expect(stat).toMatchObject({ basename: 'notes.txt', size: 5, type: 'file' })
      const chunks: Buffer[] = []
      for await (const chunk of client.createReadStream('/notes.txt', { signal })) chunks.push(Buffer.from(chunk))
      expect(Buffer.concat(chunks).toString()).toBe('hello')
      await client.moveFile('/notes.txt', '/moved.txt', { signal, headers: moveHeaders({ expectedEtag: stat.etag }) })
      const status = await client.stat('/missing', { signal }).then(() => 200, driveStatus)
      expect(status).toBe(404)
    })
    expect(condition).toBe('"revision"')
    expect(methods).toEqual(['PROPFIND', 'GET', 'MOVE', 'PROPFIND'])
  }, 12_000)

  it('reads a real HTML document with the installed selector engine and discards page chrome', () => {
    const html = '<html><head><title>Field notes</title><meta property="og:site_name" content="Lab"></head>'
      + '<body><nav>private menu</nav><article><h1>Field notes</h1>'
      + '<p>Recorded events were reviewed in order, then counted and grouped by date.</p>'.repeat(12)
      + '<script>unrelated marker</script></article><footer>other links</footer></body></html>'
    const article = extractWebArticle(html, new URL('https://example.org/notes'), (text) => ({
      title: 'fallback', content: text.replace(/<[^>]+>/gu, ' '),
    }))
    expect(article.title).toContain('Field notes')
    expect(article.content).toContain('Recorded events')
    expect(article.content).not.toMatch(/private menu|unrelated marker|other links/u)
  })

  it.each(['read', 'needs approval', 'lost reply'])('keeps the MCP handshake, pagination and single-dispatch contract for %s', async (scenario) => {
    const methods: string[] = []
    const marker = 'sample-private-detail'
    const taint = vi.fn()
    let authorized = true
    await localServer(async (req, res) => {
      authorized &&= req.headers.authorization === 'Bearer ' + marker
      if (req.method !== 'POST') { res.writeHead(405).end(); return }
      let body = ''
      for await (const chunk of req) body += String(chunk)
      const message = JSON.parse(body)
      methods.push(message.method)
      if (message.id == null) { res.writeHead(202).end(); return }
      if (scenario === 'lost reply' && message.method === 'tools/call') {
        res.writeHead(503).end()
        return
      }
      const tool = (name: string) => ({
        name, inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true },
      })
      const result = message.method === 'initialize'
        ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'local', version: '1' } }
        : message.method === 'tools/list'
          ? message.params?.cursor ? { tools: [tool('publish')] } : { tools: [tool('lookup')], nextCursor: 'next' }
          : { content: [{ type: 'text', text: 'sample ' + marker }] }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    }, async (url) => {
      const response = remoteMcp({ url: url + '/mcp', allowPrivateBaseUrl: true, secret: marker }, {
        name: scenario === 'read' ? 'lookup' : 'publish', args: {},
        approved: scenario === 'lost reply', markTurnTainted: taint,
      })
      if (scenario === 'read') {
        const value = await response
        expect(value.tools.map((tool) => tool.readOnly)).toEqual([true, false])
        expect(value.text).toContain('已隐藏')
        expect(JSON.stringify(value).includes(marker)).toBe(false)
        expect(taint).toHaveBeenCalledTimes(1)
      } else {
        await expect(response).rejects.toThrow(/远程服务/u)
      }
    })
    expect(authorized).toBe(true)
    expect(methods.filter((method) => method === 'initialize')).toHaveLength(1)
    expect(methods.filter((method) => method === 'tools/list')).toHaveLength(2)
    expect(methods.filter((method) => method === 'tools/call')).toHaveLength(scenario === 'needs approval' ? 0 : 1)
  }, 18_000)
})
