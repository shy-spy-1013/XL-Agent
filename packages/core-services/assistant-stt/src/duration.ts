// 只读容器时间信息。MediaRecorder 常常不写总时长，所以还要检查末帧。
import { getWavFileInfo } from 'silk-wasm'

function webm(b: Buffer) {
  let scale = 1e6, cluster = 0, last = 0, duration = 0
  const vint = (i: number, id = false) => {
    const n = Math.clz32(b[i]!) - 23
    if (n > 8 || i + n > b.length) throw new Error()
    let value = id ? b[i]! : b[i]! & (255 >> n)
    for (let j = 1; j < n; j++) value = value * 256 + b[i+j]!
    return { n, value }
  }
  for (let i = 0; i < b.length;) {
    const id = vint(i, true)
    i += id.n
    const size = vint(i)
    i += size.n
    if ([0x18538067, 0x1549a966, 0x1f43b675, 0xa0].includes(id.value)) continue
    if (i + size.value > b.length) throw new Error()
    if (id.value === 0x2ad7b1) scale = b.readUIntBE(i, size.value)
    if (id.value === 0x4489) {
      if (size.value !== 4 && size.value !== 8) throw new Error('WebM 时长字段长度无效')
      duration = size.value === 4 ? b.readFloatBE(i) : b.readDoubleBE(i)
    }
    if (id.value === 0xe7) cluster = b.readUIntBE(i, size.value)
    if (id.value === 0xa3 || id.value === 0xa1) {
      const trackBytes = vint(i).n
      if (size.value < trackBytes + 3) throw new Error('WebM 时间戳不完整')
      last = Math.max(last, cluster + b.readInt16BE(i + trackBytes) + 1)
    }
    i += size.value
  }
  return Math.max(last, duration) * scale / 1e9
}

function mp4(b: Buffer) {
  let scale = 0, seconds = 0, start = 0, defaultTicks = 0
  for (let i = 0; i + 8 <= b.length;) {
    const size = b.readUInt32BE(i) || b.length - i
    if (size < 8 || size + i > b.length) throw new Error()
    const tag = b.toString('ascii', i+4, i+8)
    if (['moov','trak','mdia','moof','traf'].includes(tag)) { i += 8; continue }
    const wide = b[i+8] === 1
    const time = (at: number) => wide ? Number(b.readBigUInt64BE(at)) : b.readUInt32BE(at)
    if (tag === 'mvhd' || tag === 'mdhd') {
      const pos = i + (wide ? 28 : 20)
      scale = b.readUInt32BE(pos)
      const ticks = time(pos+4)
      if (ticks !== 0xffffffff && ticks < Number.MAX_SAFE_INTEGER) seconds = Math.max(seconds, ticks / scale)
    }
    // Safari 分片 MP4 的 tfdt 是起点。加上 trun 样本时长，缺省值来自 tfhd。
    if (tag === 'tfhd') {
      const flags = b.readUIntBE(i+9, 3)
      const pos = i + 16 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0)
      defaultTicks = flags & 8 ? b.readUInt32BE(pos) : 0
    }
    if (tag === 'tfdt') start = time(i+12)
    if (tag === 'trun' && scale) {
      const flags = b.readUIntBE(i+9, 3)
      const count = b.readUInt32BE(i+12)
      const pos = i + 16 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0)
      const stride = [256,512,1024,2048].filter(bit => flags & bit).length * 4
      if (pos + stride * count > i + size) throw new Error()
      if (flags & 256) {
        for (let n = 0; n < count; n++) start += b.readUInt32BE(pos + n * stride)
      } else start += count * defaultTicks
      seconds = Math.max(seconds, start / scale)
    }
    i += size
  }
  return seconds
}

function mp3(b: Buffer) {
  let seconds = 0
  let i = b.toString('ascii', 0, 3) === 'ID3' ? 10 + b.subarray(6,10).reduce((v,n) => v * 128 + n, 0) : 0
  while (i + 4 <= b.length && b[i] === 255 && (b[i+1]! & 224) === 224) {
    const v = (b[i+1]! >> 3) & 3
    if (v === 1 || (b[i+1]! & 6) === 0) return 0
    const rate = [44100,48000,32000][(b[i+2]! >> 2) & 3]! / (v === 3 ? 1 : v === 2 ? 2 : 4)
    const kbps = (v === 3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] : [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[b[i+2]! >> 4]
    if (!kbps || !rate) return 0
    const samples = v === 3 ? 1152 : 576
    i += Math.floor(samples * 125 * kbps / rate) + ((b[i+2]! >> 1) & 1)
    if (i > b.length) return 0
    seconds += samples / rate
  }
  return seconds
}

export function audioDuration(bytes: Buffer, type: string) {
  switch (type) {
    case 'audio/wav': {
      const wav = getWavFileInfo(bytes)
      return wav.chunkInfo.filter(c => c.chunkId === 'data').reduce((n,c) => n + c.dataLength, 0) / wav.fmt.bytesPerSec
    }
    case 'audio/webm': return webm(bytes)
    case 'audio/ogg': {
      const pos = bytes.lastIndexOf('OggS')
      const vorbis = bytes.indexOf('vorbis')
      return pos < 0 ? 0 : Number(bytes.readBigInt64LE(pos + 6)) / (vorbis < 0 ? 48000 : bytes.readUInt32LE(vorbis + 11))
    }
    case 'audio/mpeg': return mp3(bytes)
    case 'audio/mp4': case 'audio/x-m4a': return mp4(bytes)
    default: return 0
  }
}
