import { describe, expect, it, vi } from 'vitest'
import { transcribeHandler } from '../../apps/xiaoling/src/capture.ts'
import { audioDuration } from '../../packages/core-services/assistant-stt/src/duration.ts'

function mp3Frame(padded: boolean) {
  const frame = Buffer.alloc(padded ? 418 : 417)
  frame.set([0xff, 0xfb, padded ? 0x92 : 0x90, 0])
  return frame
}

function durationElement(ticks: number) {
  const element = Buffer.alloc(11)
  element.set([0x44, 0x89, 0x88])
  element.writeDoubleBE(ticks, 3)
  return element
}

async function submit(data: Buffer, type: string) {
  const transcribe = vi.fn(async () => 'ok')
  const response = await transcribeHandler({ transcribe })(new Request('https://example.org/transcribe', {
    method: 'POST', headers: { 'content-type': type }, body: new Uint8Array(data),
  }))
  return { response, calls: transcribe.mock.calls.length }
}

describe('录音时长与转写调用边界', () => {
  it('跳过 ID3 标记，逐帧计算含填充的 MPEG 音频时长', () => {
    const metadata = Buffer.from([73, 68, 51, 4, 0, 0, 0, 0, 0, 2, 0, 0])
    const mp3 = Buffer.concat([metadata, mp3Frame(true), mp3Frame(false)])
    expect(audioDuration(mp3, 'audio/mpeg')).toBeCloseTo(2304 / 44100, 8)
  })

  it.each([
    ['仅帧头', mp3Frame(false).subarray(0, 4)],
    ['缺少填充字节', mp3Frame(true).subarray(0, 417)],
    ['尾帧不完整', Buffer.concat([mp3Frame(false), mp3Frame(false).subarray(0, 13)])],
  ] as const)('不为截断的录音请求转写 · %s', async (_, bytes) => {
    const result = await submit(bytes, 'audio/mpeg')
    expect(result.calls).toBe(0)
    expect(result.response.status).toBe(400)
  })

  it('WebM 没有总时长时，合并簇起点与最后一块的相对时钟', () => {
    const bytes = Buffer.from([0xe7, 0x82, 3, 232, 0xa3, 0x85, 0x81, 0, 10, 0x80, 0])
    expect(audioDuration(bytes, 'audio/webm')).toBeCloseTo(1.011, 8)
    expect(audioDuration(Buffer.concat([durationElement(2000), bytes]), 'audio/webm')).toBe(2)
  })

  it('保留的 MPEG 版本和层标记不能作为有效时长', () => {
    for (const header of [0xeb, 0xf9]) {
      const frame = mp3Frame(false)
      frame[1] = header
      expect(audioDuration(frame, 'audio/mpeg')).toBe(0)
    }
  })

  it.each([[120000, 200, 1], [120001, 413, 0], [0, 400, 0]] as const)(
    'WebM 时长 %i 毫秒的结果和调用数一致', async (ticks, status, calls) => {
      const result = await submit(durationElement(ticks), 'audio/webm;codecs=opus')
      expect(result.calls).toBe(calls)
      expect(result.response.status).toBe(status)
    })

  it('损坏的时间元素不从相邻元素借字节', async () => {
    const bytes = Buffer.concat([Buffer.from([0x44, 0x89, 0x81, 0x40]), durationElement(1000)])
    const result = await submit(bytes, 'audio/webm')
    expect(result.calls).toBe(0)
    expect(result.response.status).toBe(400)
    const truncated = Buffer.from([0xa3, 0x81, 0x81, 0xe7, 0x81, 1])
    expect((await submit(truncated, 'audio/webm')).response.status).toBe(400)
  })

  it('Ogg 取最后一页的时间位置，截断的时间戳不触发外部调用', async () => {
    const bytes = Buffer.alloc(64)
    bytes.write('OggS', 0)
    bytes.write('OggS', 32)
    bytes.writeBigInt64LE(72000n, 38)
    expect(audioDuration(bytes, 'audio/ogg')).toBe(1.5)
    expect((await submit(bytes.subarray(0, 41), 'audio/ogg')).calls).toBe(0)
  })
})
