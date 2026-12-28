import { describe, expect, it } from 'vitest'
import { isQualifiedEmbeddedImage, probeRasterImageHeader } from '../../packages/core-services/document-reader/src/image-utils.ts'

function webp(tag: string) {
  const data = Buffer.alloc(30)
  data.write('RIFF')
  data.writeUInt32LE(22, 4)
  data.write('WEBP' + tag, 8)
  data.writeUInt32LE(10, 16)
  return data
}

describe('内嵌图片头与保留阈值', () => {
  it.each(['GIF87a', 'GIF89a'])('按小端读取 %s，忽略无尺寸图像', version => {
    const bytes = Buffer.concat([Buffer.from(version), Buffer.of(0, 2, 0, 1)])
    expect(probeRasterImageHeader(bytes)).toEqual({ mediaType: 'image/gif', width: 512, height: 256 })
    expect(probeRasterImageHeader(bytes.subarray(0, 9))).toBeNull()
    bytes[7] = 0
    expect(probeRasterImageHeader(bytes)).toBeNull()
  })

  it.each([0xc0, 0xc2])('JPEG 跳过注释段并读取帧标记 %i', marker => {
    const bytes = Buffer.of(255, 216, 255, 254, 0, 4, 7, 7, 255, 255, marker, 0, 11, 8, 1, 0, 2, 0, 1, 1, 17, 0)
    expect(probeRasterImageHeader(bytes)).toEqual({ mediaType: 'image/jpeg', width: 512, height: 256 })
    expect(probeRasterImageHeader(bytes.subarray(0, 17))).toBeNull()
    bytes[12] = 2
    expect(probeRasterImageHeader(bytes)).toBeNull()
  })

  it('WebP 普通、无损、扩展三种头部返回一致的像素尺寸', () => {
    const regular = webp('VP8 ')
    regular.set([0x9d, 1, 0x2a, 0, 2, 0, 1], 23)
    const lossless = webp('VP8L')
    lossless[20] = 0x2f
    lossless.writeUInt32LE(511 | (255 << 14), 21)
    const extended = webp('VP8X')
    extended.writeUIntLE(511, 24, 3)
    extended.writeUIntLE(255, 27, 3)
    for (const bytes of [regular, lossless, extended]) {
      expect(probeRasterImageHeader(bytes)).toEqual({ mediaType: 'image/webp', width: 512, height: 256 })
      expect(probeRasterImageHeader(bytes.subarray(0, 21))).toBeNull()
    }
    expect(probeRasterImageHeader(webp('VP8 '))).toBeNull()
  })

  it('字节数和两条边都要达到阈值，恰好达到应保留', () => {
    const edge = { width: 64, height: 64, bytes: 8192 }
    expect(isQualifiedEmbeddedImage(edge)).toBe(true)
    for (const key of ['width', 'height', 'bytes'] as const) {
      expect(isQualifiedEmbeddedImage({ ...edge, [key]: edge[key] - 1 })).toBe(false)
    }
  })
})
