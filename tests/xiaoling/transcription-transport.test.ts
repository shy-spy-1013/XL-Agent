import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AssistantSttService } from '../../packages/core-services/assistant-stt/src/index.ts'

const transport = vi.hoisted(() => ({ send: vi.fn(), resolve: vi.fn() }))
vi.mock('node:https', () => ({ request: transport.send }))
vi.mock('../../packages/core-services/assistant-connectors/src/ssrf.ts', () => ({
  assertSafeExternalHost: transport.resolve, validateExternalHost: vi.fn(),
}))

type Pending = {
  method: string
  agent: boolean
  headers: Record<string, string | number>
  signal: AbortSignal
}
type Reply = (message: EventEmitter) => void

const dirs: string[] = []
afterEach(() => {
  transport.send.mockReset()
  transport.resolve.mockReset()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'speech-request-'))
  dirs.push(dir)
  const service = new AssistantSttService({
    path: join(dir, 'config'), masterKey: randomBytes(32),
    fallback: { provider: 'custom', model: 'speech', baseUrl: 'https://speech.example.org/v1', apiKey: randomBytes(12).toString('hex') },
  })
  transport.resolve.mockResolvedValue({ resolvedIp: '192.0.2.20' })
  const transcribe = (signal?: AbortSignal) => service.transcribe(new Uint8Array([1, 2]), 'audio/wav', signal)
  return { service, transcribe }
}

function respond(statusCode: number, chunks: Buffer[]) {
  const destroy = vi.fn((err: Error) => { stream.emit('error', err) })
  const stream = Object.assign(new EventEmitter(), { statusCode, destroy })
  const body = vi.fn()
  transport.send.mockImplementationOnce((_url: URL, _options: Pending, reply: Reply) => {
    const req = new EventEmitter()
    return Object.assign(req, { end(data: Buffer) {
      body(data)
      reply(stream)
      for (const chunk of chunks) stream.emit('data', chunk)
      stream.emit('end')
    } })
  })
  return { body, destroy }
}

describe('语音转写的请求、响应与中止', () => {
  it('发送一次表单并跨字节分块还原转写文本', async () => {
    const { transcribe } = fixture()
    const data = Buffer.from('{"text":"  早上好  "}')
    const { body, destroy } = respond(200, [data.subarray(0, 13), data.subarray(13)])
    expect(await transcribe()).toBe('早上好')
    expect(transport.resolve).toHaveBeenCalledExactlyOnceWith('speech.example.org')
    expect(transport.send).toHaveBeenCalledOnce()
    const [url, options] = transport.send.mock.calls[0] as [URL, Pending]
    expect(url.pathname).toBe('/v1/audio/transcriptions')
    expect(options.method).toBe('POST')
    expect(options.agent).toBe(false)
    expect(options.headers['content-type']).toMatch(/^multipart\/form-data/u)
    const bytes: Buffer = body.mock.calls[0][0]
    expect(options.headers['content-length']).toBe(bytes.length)
    expect(bytes.toString()).toContain('filename="voice.wav"')
    expect(destroy).not.toHaveBeenCalled()
  })

  it.each([[302, '{"text":"ok"}'], [429, '{}'], [200, '{'], [200, '{"text":"  "}']] as const)(
    '非预期响应只报一次失败，不重复提交录音 · %i %s', async (status, raw) => {
      const { transcribe } = fixture()
      respond(status, [Buffer.from(raw)])
      await expect(transcribe()).rejects.toThrow('语音识别失败')
      expect(transport.send).toHaveBeenCalledOnce()
    },
  )

  it('恰好达到响应上限可读，下一块多一个字节即中止，后续结束事件不能覆盖错误', async () => {
    const { transcribe } = fixture()
    const full = Buffer.from('{"text":"ok"}'.padEnd(512 * 1024))
    const first = respond(200, [full])
    const second = respond(200, [full, Buffer.from(' ')])
    expect(await transcribe()).toBe('ok')
    await expect(transcribe()).rejects.toThrow('语音识别失败')
    expect(first.destroy).not.toHaveBeenCalled()
    expect(second.destroy).toHaveBeenCalledOnce()
  })

  it('请求在途时将取消传给传输层，下一次调用使用新信号', async () => {
    const { transcribe } = fixture()
    const controller = new AbortController()
    let ready!: (signal: AbortSignal) => void
    const started = new Promise<AbortSignal>(resolve => { ready = resolve })
    transport.send.mockImplementationOnce((_url: URL, options: Pending) => {
      const req = new EventEmitter()
      return Object.assign(req, { end() {
        options.signal.addEventListener('abort', () => req.emit('error', new Error('cancelled')), { once: true })
        ready(options.signal)
      } })
    })
    const pending = transcribe(controller.signal)
    const signal = await started
    expect(signal.aborted).toBe(false)
    controller.abort()
    await expect(pending).rejects.toThrow('语音识别失败')
    expect(signal.aborted).toBe(true)
    respond(200, [Buffer.from('{"text":"恢复"}')])
    expect(await transcribe()).toBe('恢复')
    expect(transport.send.mock.calls[1][1].signal.aborted).toBe(false)
  })

  it('地址解析失败时不发请求，连接检查仍有明确结果', async () => {
    const { service } = fixture()
    transport.resolve.mockRejectedValueOnce(new Error('unavailable'))
    expect(await service.testConnection()).toMatchObject({ ok: false })
    expect(transport.send).not.toHaveBeenCalled()
  })
})
