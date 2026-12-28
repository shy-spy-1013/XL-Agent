import { deflateSync } from 'node:zlib'
import {
  MIN_EMBEDDED_IMAGE_BYTES,
  MIN_EMBEDDED_IMAGE_SIDE_PX,
  type DocumentImageMediaType,
} from './contract.ts'


export interface ProbedRasterImage {
  readonly mediaType: DocumentImageMediaType
  readonly width: number
  readonly height: number
}

const MAX_ENCODABLE_PIXELS = 64_000_000

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24)
    | (bytes[offset + 1]! << 16)
    | (bytes[offset + 2]! << 8)
    | bytes[offset + 3]!)
    >>> 0
  )
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]!
    | (bytes[offset + 1]! << 8)
    | (bytes[offset + 2]! << 16)
    | (bytes[offset + 3]! << 24))
    >>> 0
  )
}

function probePng(bytes: Uint8Array): ProbedRasterImage | null {
  if (bytes.byteLength < 24) return null
  if (
    bytes[0] !== 0x89
    || bytes[1] !== 0x50
    || bytes[2] !== 0x4e
    || bytes[3] !== 0x47
    || bytes[4] !== 0x0d
    || bytes[5] !== 0x0a
    || bytes[6] !== 0x1a
    || bytes[7] !== 0x0a
  ) {
    return null
  }
  // IHDR chunk starts at byte 12 ("IHDR")
  if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
    return null
  }
  const width = readU32BE(bytes, 16)
  const height = readU32BE(bytes, 20)
  if (width <= 0 || height <= 0) return null
  return { mediaType: 'image/png', width, height }
}

function probeGif(bytes: Uint8Array): ProbedRasterImage | null {
  if (bytes.byteLength < 10) return null
  if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x38) {
    return null
  }
  if ((bytes[4] !== 0x37 && bytes[4] !== 0x39) || bytes[5] !== 0x61) {
    return null
  }
  const width = readU16LE(bytes, 6)
  const height = readU16LE(bytes, 8)
  if (width <= 0 || height <= 0) return null
  return { mediaType: 'image/gif', width, height }
}

function probeJpeg(bytes: Uint8Array): ProbedRasterImage | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset = 2
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1
      continue
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.byteLength) break
    const marker = bytes[offset]!
    offset += 1
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }
    if (offset + 2 > bytes.byteLength) break
    const segLen = readU16BE(bytes, offset)
    if (segLen < 2) break
    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof = (marker >= 0xc0 && marker <= 0xc3)
      || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb)
      || (marker >= 0xcd && marker <= 0xcf)
    if (isSof) {
      if (segLen < 7 || offset + 7 > bytes.byteLength) break
      const height = readU16BE(bytes, offset + 3)
      const width = readU16BE(bytes, offset + 5)
      if (width > 0 && height > 0) {
        return { mediaType: 'image/jpeg', width, height }
      }
      return null
    }
    offset += segLen
  }
  return null
}

function probeWebp(bytes: Uint8Array): ProbedRasterImage | null {
  if (bytes.byteLength < 30) return null
  if (
    bytes[0] !== 0x52
    || bytes[1] !== 0x49
    || bytes[2] !== 0x46
    || bytes[3] !== 0x46
    || bytes[8] !== 0x57
    || bytes[9] !== 0x45
    || bytes[10] !== 0x42
    || bytes[11] !== 0x50
  ) {
    return null
  }
  const c0 = bytes[12]!
  const c1 = bytes[13]!
  const c2 = bytes[14]!
  const c3 = bytes[15]!
  // "VP8X"
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x58) {
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16))
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16))
    return width > 0 && height > 0 ? { mediaType: 'image/webp', width, height } : null
  }
  // "VP8L"
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x4c && bytes[20] === 0x2f) {
    const bits = readU32LE(bytes, 21)
    const width = (bits & 0x3fff) + 1
    const height = ((bits >> 14) & 0x3fff) + 1
    return width > 0 && height > 0 ? { mediaType: 'image/webp', width, height } : null
  }
  // "VP8 "
  if (c0 === 0x56 && c1 === 0x50 && c2 === 0x38 && c3 === 0x20) {
    if (bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = readU16LE(bytes, 26) & 0x3fff
      const height = readU16LE(bytes, 28) & 0x3fff
      return width > 0 && height > 0 ? { mediaType: 'image/webp', width, height } : null
    }
  }
  return null
}

export function probeRasterImageHeader(bytes: Uint8Array): ProbedRasterImage | null {
  return probePng(bytes) ?? probeJpeg(bytes) ?? probeWebp(bytes) ?? probeGif(bytes)
}

export function isQualifiedEmbeddedImage(input: {
  readonly width: number
  readonly height: number
  readonly bytes: number
  readonly minSidePx?: number
  readonly minBytes?: number
}): boolean {
  const minSide = input.minSidePx ?? MIN_EMBEDDED_IMAGE_SIDE_PX
  const minBytes = input.minBytes ?? MIN_EMBEDDED_IMAGE_BYTES
  return input.width >= minSide && input.height >= minSide && input.bytes >= minBytes
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(parts: readonly Uint8Array[]): number {
  let crc = 0xffffffff
  for (const part of parts) {
    for (let i = 0; i < part.byteLength; i += 1) {
      crc = CRC_TABLE[(crc ^ part[i]!) & 0xff]! ^ (crc >>> 8)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = Buffer.from(type, 'ascii')
  const out = new Uint8Array(12 + data.byteLength)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.byteLength, false)
  out.set(typeBytes, 4)
  out.set(data, 8)
  view.setUint32(8 + data.byteLength, crc32([typeBytes, data]), false)
  return out
}

/**
 * 按顺时针角度（90 / 180 / 270）旋转紧致像素缓冲区（支持 1 / 3 / 4 通道）。
 */
export function rotatePixelBuffer(input: {
  readonly width: number
  readonly height: number
  readonly channels: number
  readonly data: Uint8Array
  readonly rotate?: number
}): { readonly width: number; readonly height: number; readonly data: Uint8Array } {
  const deg = ((Math.trunc(input.rotate ?? 0) % 360) + 360) % 360
  if (deg !== 90 && deg !== 180 && deg !== 270) {
    return { width: input.width, height: input.height, data: input.data }
  }
  const { width, height, channels, data } = input
  const outWidth = deg === 180 ? width : height
  const outHeight = deg === 180 ? height : width
  const out = new Uint8Array(outWidth * outHeight * channels)

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dstX = deg === 90 ? height - 1 - y : deg === 180 ? width - 1 - x : y
      const dstY = deg === 90 ? x : deg === 180 ? height - 1 - y : width - 1 - x
      const srcOffset = (y * width + x) * channels
      const dstOffset = (dstY * outWidth + dstX) * channels
      for (let c = 0; c < channels; c += 1) {
        out[dstOffset + c] = data[srcOffset + c]!
      }
    }
  }
  return { width: outWidth, height: outHeight, data: out }
}

/**
 * 把 pdf.js 图像对象（`GRAYSCALE_1BPP=1`、`RGB_24BPP=2`、`RGBA_32BPP=3`）
 * 按可选旋转角度修正方向后，编码为标准 PNG（8-bit Grayscale / RGB / RGBA），绝不依赖原生渲染库。
 */
export function encodeRawPdfImageToPng(input: {
  readonly width: number
  readonly height: number
  readonly kind: number
  readonly data: Uint8Array | Uint8ClampedArray
  readonly rotate?: number
}): Uint8Array {
  const width = Math.trunc(input.width)
  const height = Math.trunc(input.height)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`非法图像尺寸：${input.width}x${input.height}`)
  }
  if (width * height > MAX_ENCODABLE_PIXELS) {
    throw new Error(`图像像素超限：${width}x${height}`)
  }

  let colorType: number
  let channels: number
  let srcBytes: Uint8Array

  if (input.kind === 1) {
    // GRAYSCALE_1BPP: packed bits (MSB first), row byte-aligned
    colorType = 0
    channels = 1
    const rowPackedBytes = Math.ceil(width / 8)
    const unpacked = new Uint8Array(width * height)
    if (input.data.byteLength >= rowPackedBytes * height) {
      for (let y = 0; y < height; y += 1) {
        const srcRow = y * rowPackedBytes
        const dstRow = y * width
        for (let x = 0; x < width; x += 1) {
          const b = input.data[srcRow + (x >> 3)]!
          const bit = (b >> (7 - (x & 7))) & 1
          unpacked[dstRow + x] = bit === 1 ? 255 : 0
        }
      }
      srcBytes = unpacked
    } else if (input.data.byteLength === width * height) {
      srcBytes = input.data instanceof Uint8Array ? input.data : new Uint8Array(input.data)
    } else {
      throw new Error(`1bpp 图像缓冲区长度不匹配：got=${input.data.byteLength}`)
    }
  } else if (input.kind === 2) {
    colorType = 2
    channels = 3
    if (input.data.byteLength < width * height * 3) {
      throw new Error(`RGB 图像缓冲区长度不匹配：got=${input.data.byteLength}`)
    }
    srcBytes = input.data instanceof Uint8Array
      ? input.data.subarray(0, width * height * 3)
      : new Uint8Array(input.data.buffer, input.data.byteOffset, width * height * 3)
  } else if (input.kind === 3) {
    colorType = 6
    channels = 4
    if (input.data.byteLength < width * height * 4) {
      throw new Error(`RGBA 图像缓冲区长度不匹配：got=${input.data.byteLength}`)
    }
    srcBytes = input.data instanceof Uint8Array
      ? input.data.subarray(0, width * height * 4)
      : new Uint8Array(input.data.buffer, input.data.byteOffset, width * height * 4)
  } else {
    throw new Error(`不支持的 PDF 图像像素格式 kind=${input.kind}`)
  }

  const rotated = rotatePixelBuffer({
    width,
    height,
    channels,
    data: srcBytes,
    ...(input.rotate === undefined ? {} : { rotate: input.rotate }),
  })
  const outWidth = rotated.width
  const outHeight = rotated.height
  const outBytes = rotated.data

  const stride = outWidth * channels
  const scanlines = new Uint8Array((stride + 1) * outHeight)
  for (let y = 0; y < outHeight; y += 1) {
    const dstOffset = y * (stride + 1)
    scanlines[dstOffset] = 0 // filter type 0 (None)
    scanlines.set(outBytes.subarray(y * stride, (y + 1) * stride), dstOffset + 1)
  }

  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, outWidth, false)
  ihdrView.setUint32(4, outHeight, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = colorType
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const idatPayload = deflateSync(scanlines, { level: 6 })
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdrChunk = pngChunk('IHDR', ihdr)
  const idatChunk = pngChunk('IDAT', idatPayload)
  const iendChunk = pngChunk('IEND', new Uint8Array(0))

  const result = new Uint8Array(
    signature.byteLength + ihdrChunk.byteLength + idatChunk.byteLength + iendChunk.byteLength,
  )
  let pos = 0
  for (const seg of [signature, ihdrChunk, idatChunk, iendChunk]) {
    result.set(seg, pos)
    pos += seg.byteLength
  }
  return result
}
