import {
  classifyFileExtension,
  MAX_FILE_ATTACHMENT_BYTES,
  type DocumentErrorCode,
  type DocumentKind,
} from './contract.ts'


export class DocumentReadError extends Error {
  readonly code: DocumentErrorCode
  readonly userMessage: string
  readonly technicalDetail?: string

  constructor(code: DocumentErrorCode, userMessage: string, technicalDetail?: string, options?: ErrorOptions) {
    super(userMessage, options)
    this.name = 'DocumentReadError'
    this.code = code
    this.userMessage = userMessage
    if (technicalDetail !== undefined) this.technicalDetail = technicalDetail
  }
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const
const ELF_MAGIC = [0x7f, 0x45, 0x4c, 0x46] as const
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const JPEG_MAGIC = [0xff, 0xd8, 0xff] as const
const GIF87_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const
const GIF89_MAGIC = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const
const RAR4_MAGIC = [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00] as const
const SEVENZ_MAGIC = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] as const

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false
  for (let i = 0; i < prefix.length; i += 1) {
    if (bytes[i] !== prefix[i]) return false
  }
  return true
}

function isZipMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return false
  return (
    (bytes[2] === 0x03 && bytes[3] === 0x04)
    || (bytes[2] === 0x05 && bytes[3] === 0x06)
    || (bytes[2] === 0x07 && bytes[3] === 0x08)
  )
}

function isPdfMagic(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, Math.min(bytes.byteLength, 1024))
  for (let i = 0; i + 5 <= head.byteLength; i += 1) {
    if (
      head[i] === 0x25 // %
      && head[i + 1] === 0x50 // P
      && head[i + 2] === 0x44 // D
      && head[i + 3] === 0x46 // F
      && head[i + 4] === 0x2d // -
    ) {
      return true
    }
  }
  return false
}

function isBinaryExecutableOrContainer(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return true // MZ (EXE/DLL)
  if (startsWithBytes(bytes, ELF_MAGIC)) return true
  if (startsWithBytes(bytes, PNG_MAGIC)) return true
  if (startsWithBytes(bytes, JPEG_MAGIC)) return true
  if (startsWithBytes(bytes, GIF87_MAGIC) || startsWithBytes(bytes, GIF89_MAGIC)) return true
  if (startsWithBytes(bytes, OLE2_MAGIC)) return true
  if (startsWithBytes(bytes, RAR4_MAGIC) || startsWithBytes(bytes, SEVENZ_MAGIC)) return true
  if (isPdfMagic(bytes) || isZipMagic(bytes)) return true
  const probe = bytes.subarray(0, Math.min(bytes.byteLength, 4096))
  for (let i = 0; i < probe.byteLength; i += 1) {
    if (probe[i] === 0x00) return true
  }
  return false
}

export function validateFileTypeAndMagic(
  filename: string,
  bytes: Uint8Array,
  options: { maxBytes?: number } = {},
): { kind: DocumentKind; ext: string } {
  const maxBytes = options.maxBytes ?? MAX_FILE_ATTACHMENT_BYTES
  if (bytes.byteLength > maxBytes) {
    throw new DocumentReadError(
      'FILE_TOO_LARGE',
      `文件太大（当前 ${Math.round(bytes.byteLength / (1024 * 1024))} MB），单个文件不能超过 ${Math.round(maxBytes / (1024 * 1024))} MB`,
      `bytes=${bytes.byteLength} > max=${maxBytes}`,
    )
  }

  const classified = classifyFileExtension(filename)
  if (!classified.supported) {
    throw new DocumentReadError(classified.code, classified.reason, `ext=${classified.ext || 'none'}`)
  }

  const { kind, ext } = classified
  if (bytes.byteLength === 0) {
    if (kind === 'text') return { kind, ext }
    throw new DocumentReadError('FILE_CORRUPT', '上传的文件是空的，请检查后重试', 'empty file (0 bytes)')
  }
  if (kind === 'pdf') {
    if (!isPdfMagic(bytes)) {
      throw new DocumentReadError(
        'FILE_TYPE_MISMATCH',
        '文件内容与 PDF 格式不符，可能后缀被修改或文件已损坏',
        `expected %PDF- header for ${ext}`,
      )
    }
    return { kind, ext }
  }

  if (kind === 'docx' || kind === 'xlsx' || kind === 'pptx') {
    // 微软加密 OOXML 文档外层会使用 OLE2/CFB 封装（含 EncryptedPackage）。
    if (startsWithBytes(bytes, OLE2_MAGIC)) {
      throw new DocumentReadError(
        'FILE_ENCRYPTED',
        '这个文件设有密码保护，暂不支持读取，请取消密码后再上传',
        `OLE2 encrypted wrapper detected for ${ext}`,
      )
    }
    if (!isZipMagic(bytes)) {
      throw new DocumentReadError(
        'FILE_TYPE_MISMATCH',
        `文件内容与 ${ext} 格式不符，可能后缀被修改或文件已损坏`,
        `expected ZIP/OOXML signature for ${ext}`,
      )
    }
    return { kind, ext }
  }

  if (kind === 'zip') {
    if (!isZipMagic(bytes)) {
      throw new DocumentReadError(
        'FILE_TYPE_MISMATCH',
        '文件内容与 ZIP 格式不符，可能后缀被修改或文件已损坏',
        'expected PK zip header',
      )
    }
    return { kind, ext }
  }

  if (isBinaryExecutableOrContainer(bytes)) {
    throw new DocumentReadError(
      'FILE_TYPE_MISMATCH',
      '文件内容看起来是二进制或可执行文件，不能按文本读取',
      `binary signature detected for ${ext}`,
    )
  }

  return { kind, ext }
}
