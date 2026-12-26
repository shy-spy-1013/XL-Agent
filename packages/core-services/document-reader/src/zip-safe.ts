import { Inflate } from 'fflate'
import {
  MAX_DECOMPRESSED_BYTES,
  MAX_OOXML_ENTRIES,
  MAX_ZIP_ENTRIES,
} from './contract.ts'
import { DocumentReadError } from './sniff.ts'


const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_DIR_SIGNATURE = 0x02014b50
const LOCAL_HEADER_SIGNATURE = 0x04034b50

const ZIP_FLAG_ENCRYPTED = 0x0001
const ZIP_FLAG_UTF8 = 0x0800
const COMPRESSION_STORED = 0
const COMPRESSION_DEFLATE = 8

const utf8StrictDecoder = new TextDecoder('utf-8', { fatal: true })
const utf8LooseDecoder = new TextDecoder('utf-8', { fatal: false })
const gbkDecoder = new TextDecoder('gbk')

export interface SafeZipEntry {
  readonly path: string
  readonly bytes: Uint8Array
  readonly uncompressedSize: number
  readonly encrypted: boolean
  readonly compressionMethod: number
  readonly compressedSize: number
}

export interface SafeZipReadResult {
  readonly entries: readonly SafeZipEntry[]
  readonly skippedUnsafePaths: readonly string[]
  readonly skippedSymlinks: readonly string[]
  readonly truncatedByEntries: boolean
  readonly truncatedByBytes: boolean
  readonly totalEntriesSeen: number
  readonly totalDecompressedBytes: number
  readonly encryptedEntriesCount: number
}

interface CentralEntryMeta {
  readonly rawNameBytes: Uint8Array
  readonly decodedName: string
  readonly flags: number
  readonly encrypted: boolean
  readonly method: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly versionMadeBy: number
  readonly externalAttrs: number
  readonly localHeaderOffset: number
}

function readUint16LE(view: DataView, offset: number): number {
  return view.getUint16(offset, true)
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true)
}

function decodeZipEntryName(rawNameBytes: Uint8Array, flags: number): string {
  if ((flags & ZIP_FLAG_UTF8) !== 0) {
    return utf8LooseDecoder.decode(rawNameBytes)
  }
  try {
    return utf8StrictDecoder.decode(rawNameBytes)
  } catch {
    return gbkDecoder.decode(rawNameBytes)
  }
}

function isSymlinkEntry(versionMadeBy: number, externalAttrs: number): boolean {
  const hostOs = versionMadeBy >> 8
  if (hostOs !== 3 && hostOs !== 19) return false // Unix / macOS Darwin
  const unixMode = (externalAttrs >>> 16) & 0o170000
  return unixMode === 0o120000
}

function isDirectoryEntry(rawPath: string, externalAttrs: number, uncompressedSize: number): boolean {
  if (rawPath.endsWith('/') || rawPath.endsWith('\\')) return true
  const dosAttr = externalAttrs & 0xff
  if ((dosAttr & 0x10) !== 0 && uncompressedSize === 0) return true
  return false
}

export function normalizeAndValidateZipPath(rawPath: string): { safe: true; normalized: string } | { safe: false } {
  if (rawPath.includes('\u0000')) return { safe: false }
  const unified = rawPath.replace(/\\/gu, '/')
  if (unified.startsWith('/') || /^[A-Za-z]:/u.test(unified)) {
    return { safe: false }
  }
  const parts = unified.split('/')
  const kept: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') return { safe: false }
    kept.push(part)
  }
  if (kept.length === 0) return { safe: false }
  return { safe: true, normalized: kept.join('/') }
}

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65_557)
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset -= 1) {
    if (readUint32LE(view, offset) === EOCD_SIGNATURE) {
      const commentLen = readUint16LE(view, offset + 20)
      if (offset + 22 + commentLen === bytes.byteLength) {
        return offset
      }
    }
  }
  return -1
}

function parseCentralDirectory(bytes: Uint8Array): CentralEntryMeta[] {
  if (bytes.byteLength < 22) {
    throw new DocumentReadError('FILE_CORRUPT', '压缩文件已损坏，无法读取目录结构', 'zip shorter than EOCD')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEocdOffset(bytes, view)
  if (eocdOffset < 0) {
    throw new DocumentReadError('FILE_CORRUPT', '压缩文件已损坏，缺少结束标记', 'zip EOCD not found')
  }
  const diskNum = readUint16LE(view, eocdOffset + 4)
  const cdDisk = readUint16LE(view, eocdOffset + 6)
  const totalEntries = readUint16LE(view, eocdOffset + 10)
  const cdSize = readUint32LE(view, eocdOffset + 12)
  const cdOffset = readUint32LE(view, eocdOffset + 16)
  if (diskNum !== 0 || cdDisk !== 0) {
    throw new DocumentReadError('FILE_CORRUPT', '暂不支持分卷压缩包', 'multi-disk zip unsupported')
  }
  if (
    totalEntries === 0xffff
    || cdSize === 0xffffffff
    || cdOffset === 0xffffffff
  ) {
    throw new DocumentReadError('ZIP_BOMB', '压缩文件体积或条目数超出安全范围', 'zip64 header unsupported or oversized')
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new DocumentReadError('FILE_CORRUPT', '压缩文件目录越界，文件可能已损坏', 'central directory out of bounds')
  }

  const entries: CentralEntryMeta[] = []
  let cursor = cdOffset
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdOffset + cdSize) {
      throw new DocumentReadError('FILE_CORRUPT', '压缩文件目录不完整，可能已损坏', 'truncated central directory entry')
    }
    if (readUint32LE(view, cursor) !== CENTRAL_DIR_SIGNATURE) {
      throw new DocumentReadError('FILE_CORRUPT', '压缩文件条目头损坏', `invalid CD signature at ${cursor}`)
    }
    const versionMadeBy = readUint16LE(view, cursor + 4)
    const flags = readUint16LE(view, cursor + 8)
    const method = readUint16LE(view, cursor + 10)
    const compressedSize = readUint32LE(view, cursor + 20)
    const uncompressedSize = readUint32LE(view, cursor + 24)
    const nameLen = readUint16LE(view, cursor + 28)
    const extraLen = readUint16LE(view, cursor + 30)
    const commentLen = readUint16LE(view, cursor + 32)
    const externalAttrs = readUint32LE(view, cursor + 38)
    const localHeaderOffset = readUint32LE(view, cursor + 42)
    const headerEnd = cursor + 46 + nameLen + extraLen + commentLen
    if (headerEnd > cdOffset + cdSize) {
      throw new DocumentReadError('FILE_CORRUPT', '压缩文件条目元数据越界，可能已损坏', 'CD entry overflow')
    }
    const rawNameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen)
    const decodedName = decodeZipEntryName(rawNameBytes, flags)
    entries.push({
      rawNameBytes,
      decodedName,
      flags,
      encrypted: (flags & ZIP_FLAG_ENCRYPTED) !== 0,
      method,
      compressedSize,
      uncompressedSize,
      versionMadeBy,
      externalAttrs,
      localHeaderOffset,
    })
    cursor = headerEnd
  }
  return entries
}

function inflateBounded(
  compressed: Uint8Array,
  maxEntryBytes: number,
  maxTotalRemaining: number,
): Uint8Array {
  const chunks: Uint8Array[] = []
  let totalOut = 0
  let overflowed = false
  let inflateError: Error | undefined

  const inflater = new Inflate((chunk) => {
    if (overflowed) return
    totalOut += chunk.byteLength
    if (totalOut > maxEntryBytes || totalOut > maxTotalRemaining) {
      overflowed = true
      return
    }
    chunks.push(chunk)
  })

  // 每次仅推 4KB 压缩分片，即使遇极端压缩比炸弹也能把单步内存爆发钳在数 MB 内并立即熔断。
  const SLICE = 4096
  for (let offset = 0; offset < compressed.byteLength; offset += SLICE) {
    const end = Math.min(offset + SLICE, compressed.byteLength)
    const isFinal = end >= compressed.byteLength
    try {
      inflater.push(compressed.subarray(offset, end), isFinal)
    } catch (error) {
      inflateError = error instanceof Error ? error : new Error(String(error))
      break
    }
    if (overflowed) {
      throw new DocumentReadError(
        'ZIP_BOMB',
        '压缩包解压后体积超出安全上限，已中止读取',
        `inflated bytes exceeded remaining limit (${maxTotalRemaining})`,
      )
    }
  }

  if (overflowed) {
    throw new DocumentReadError(
      'ZIP_BOMB',
      '压缩包解压后体积超出安全上限，已中止读取',
      `inflated bytes exceeded limit (${maxTotalRemaining})`,
    )
  }
  if (inflateError !== undefined) {
    throw new DocumentReadError('FILE_CORRUPT', '压缩文件数据损坏，无法解压', inflateError.message, { cause: inflateError })
  }

  const out = new Uint8Array(totalOut)
  let pos = 0
  for (const chunk of chunks) {
    out.set(chunk, pos)
    pos += chunk.byteLength
  }
  return out
}

function sliceCompressedPayload(zipBytes: Uint8Array, meta: CentralEntryMeta): Uint8Array {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength)
  const off = meta.localHeaderOffset
  if (off + 30 > zipBytes.byteLength || readUint32LE(view, off) !== LOCAL_HEADER_SIGNATURE) {
    throw new DocumentReadError('FILE_CORRUPT', '压缩文件本地条目头损坏', `invalid LFH at ${off}`)
  }
  const lfhNameLen = readUint16LE(view, off + 26)
  const lfhExtraLen = readUint16LE(view, off + 28)
  const dataStart = off + 30 + lfhNameLen + lfhExtraLen
  const dataEnd = dataStart + meta.compressedSize
  if (dataEnd > zipBytes.byteLength) {
    throw new DocumentReadError('FILE_CORRUPT', '压缩文件条目内容越界，可能已损坏', 'compressed data out of bounds')
  }
  return zipBytes.subarray(dataStart, dataEnd)
}

export interface SafeZipOptions {
  readonly maxEntries?: number
  readonly maxDecompressedBytes?: number
  /** 为 true 时超限直接判 ZIP_BOMB；为 false 时对 .zip 超出 50 条或 100 MB 先截断并注明，仅高压缩比单条超限判炸弹。 */
  readonly strictBombOnLimit?: boolean
}

export function extractSafeZipEntries(
  zipBytes: Uint8Array,
  options: SafeZipOptions = {},
): SafeZipReadResult {
  const maxEntries = options.maxEntries ?? MAX_ZIP_ENTRIES
  const maxDecompressedBytes = options.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES
  const strictBombOnLimit = options.strictBombOnLimit ?? false

  const cdEntries = parseCentralDirectory(zipBytes)
  const entries: SafeZipEntry[] = []
  const skippedUnsafePaths: string[] = []
  const skippedSymlinks: string[] = []
  let truncatedByEntries = false
  let truncatedByBytes = false
  let totalEntriesSeen = 0
  let totalDecompressedBytes = 0
  let encryptedEntriesCount = 0

  for (const meta of cdEntries) {
    if (isDirectoryEntry(meta.decodedName, meta.externalAttrs, meta.uncompressedSize)) {
      continue
    }
    totalEntriesSeen += 1

    if (isSymlinkEntry(meta.versionMadeBy, meta.externalAttrs)) {
      skippedSymlinks.push(meta.decodedName)
      continue
    }
    const checkedPath = normalizeAndValidateZipPath(meta.decodedName)
    if (!checkedPath.safe) {
      skippedUnsafePaths.push(meta.decodedName)
      continue
    }

    if (entries.length >= maxEntries) {
      if (strictBombOnLimit) {
        throw new DocumentReadError('ZIP_BOMB', '文档内部结构条目过多，超出安全上限', `entries > ${maxEntries}`)
      }
      truncatedByEntries = true
      continue
    }

    if (meta.encrypted) {
      encryptedEntriesCount += 1
      entries.push({
        path: checkedPath.normalized,
        bytes: new Uint8Array(0),
        uncompressedSize: meta.uncompressedSize,
        encrypted: true,
        compressionMethod: meta.method,
        compressedSize: meta.compressedSize,
      })
      continue
    }

    const remainingBytes = maxDecompressedBytes - totalDecompressedBytes
    if (remainingBytes <= 0 || meta.uncompressedSize > maxDecompressedBytes) {
      if (strictBombOnLimit || meta.uncompressedSize > maxDecompressedBytes) {
        throw new DocumentReadError(
          'ZIP_BOMB',
          '压缩包解压后体积超出安全上限，已中止读取',
          `entry size=${meta.uncompressedSize}, remaining=${remainingBytes}`,
        )
      }
      truncatedByBytes = true
      continue
    }

    const compressed = sliceCompressedPayload(zipBytes, meta)
    let inflated: Uint8Array
    if (meta.method === COMPRESSION_STORED) {
      if (compressed.byteLength > remainingBytes) {
        if (strictBombOnLimit || compressed.byteLength > maxDecompressedBytes) {
          throw new DocumentReadError('ZIP_BOMB', '压缩包体积超出安全上限，已中止读取')
        }
        truncatedByBytes = true
        continue
      }
      inflated = new Uint8Array(compressed)
    } else if (meta.method === COMPRESSION_DEFLATE) {
      try {
        inflated = inflateBounded(compressed, maxDecompressedBytes, remainingBytes)
      } catch (error) {
        if (
          error instanceof DocumentReadError
          && error.code === 'ZIP_BOMB'
          && !strictBombOnLimit
          && entries.length > 0
          && remainingBytes < maxDecompressedBytes
          && compressed.byteLength > remainingBytes / 20
        ) {
          truncatedByBytes = true
          continue
        }
        throw error
      }
    } else {
      entries.push({
        path: checkedPath.normalized,
        bytes: new Uint8Array(0),
        uncompressedSize: meta.uncompressedSize,
        encrypted: false,
        compressionMethod: meta.method,
        compressedSize: meta.compressedSize,
      })
      continue
    }

    totalDecompressedBytes += inflated.byteLength
    entries.push({
      path: checkedPath.normalized,
      bytes: inflated,
      uncompressedSize: inflated.byteLength,
      encrypted: false,
      compressionMethod: meta.method,
      compressedSize: meta.compressedSize,
    })
  }

  return {
    entries,
    skippedUnsafePaths,
    skippedSymlinks,
    truncatedByEntries,
    truncatedByBytes,
    totalEntriesSeen,
    totalDecompressedBytes,
    encryptedEntriesCount,
  }
}

export function preflightOoxmlZip(
  zipBytes: Uint8Array,
  expectedPrefix: 'word/' | 'xl/' | 'ppt/',
  options: { maxEntries?: number; maxDecompressedBytes?: number } = {},
): SafeZipReadResult {
  const result = extractSafeZipEntries(zipBytes, {
    maxEntries: options.maxEntries ?? MAX_OOXML_ENTRIES,
    maxDecompressedBytes: options.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES,
    strictBombOnLimit: true,
  })
  if (result.encryptedEntriesCount > 0) {
    throw new DocumentReadError('FILE_ENCRYPTED', '这个文件设有密码保护，暂不支持读取，请取消密码后再上传')
  }
  const hasPrefix = result.entries.some((entry) => entry.path.startsWith(expectedPrefix))
  if (!hasPrefix) {
    throw new DocumentReadError(
      'FILE_TYPE_MISMATCH',
      '文件内容与扩展名不符，不是有效的文档结构',
      `missing ${expectedPrefix} directory in OOXML archive`,
    )
  }
  return result
}
