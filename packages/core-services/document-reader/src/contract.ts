
export const TEXT_FILE_EXTENSIONS = [
  '.txt', '.md', '.markdown', '.json', '.jsonl', '.csv', '.tsv', '.log',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.rb', '.go', '.rs',
  '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.hpp', '.cs', '.php',
  '.yaml', '.yml', '.toml', '.ini', '.conf', '.env.example',
  '.html', '.htm', '.css', '.scss', '.less', '.xml', '.svg', '.sql', '.sh', '.zsh', '.bash',
] as const

export const DOCUMENT_FILE_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.pptx'] as const
export const ARCHIVE_FILE_EXTENSIONS = ['.zip'] as const
export const IMAGE_FILE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'] as const

export const LEGACY_OFFICE_EXTENSIONS = [
  '.doc', '.xls', '.ppt', '.wps', '.et', '.dps', '.pages', '.numbers', '.key',
] as const

export const UNSUPPORTED_ARCHIVE_EXTENSIONS = [
  '.tar.gz', '.tar.bz2', '.tar.xz', '.rar', '.7z', '.tar', '.gz', '.tgz', '.bz2', '.xz',
] as const

export const ASSISTANT_FILE_ACCEPT = [
  'image/*',
  ...DOCUMENT_FILE_EXTENSIONS,
  ...ARCHIVE_FILE_EXTENSIONS,
  ...TEXT_FILE_EXTENSIONS,
].join(',')

export const ASSISTANT_NON_VISION_FILE_ACCEPT = [
  ...DOCUMENT_FILE_EXTENSIONS,
  ...ARCHIVE_FILE_EXTENSIONS,
  ...TEXT_FILE_EXTENSIONS,
].join(',')

export const WORKBENCH_FILE_ACCEPT = [
  'image/*',
  ...TEXT_FILE_EXTENSIONS,
  ...DOCUMENT_FILE_EXTENSIONS,
  ...ARCHIVE_FILE_EXTENSIONS,
].join(',')

export const WORKBENCH_NON_VISION_FILE_ACCEPT = [
  ...TEXT_FILE_EXTENSIONS,
  ...DOCUMENT_FILE_EXTENSIONS,
  ...ARCHIVE_FILE_EXTENSIONS,
].join(',')

export const VISION_PROXY_NOTICE_RECORD_TYPE = 'plugin:personal/vision-proxy-notice' as const
export const IMAGE_TRANSCRIPTION_OPEN_PREFIX = '<image_transcription'
export const IMAGE_TRANSCRIPTION_CLOSE = '</image_transcription>'

export const MAX_FILE_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_FILES_PER_MESSAGE = 5
export const MAX_ZIP_ENTRIES = 50
export const MAX_DECOMPRESSED_BYTES = 100 * 1024 * 1024
export const MAX_OOXML_ENTRIES = 2_000
export const MAX_PDF_PAGES = 300
export const MAX_DOCUMENT_CHARS = 1_000_000
export const DEFAULT_PARSE_TIMEOUT_MS = 30_000

export const SHORT_FILE_INLINE_TOKEN_LIMIT = 8_000
export const CATALOG_TOKEN_LIMIT = 1_500
export const READ_ATTACHMENT_TOKEN_LIMIT = 6_000
export const XLSX_ROWS_PER_SEGMENT = 200
export const TEXT_LINES_PER_SEGMENT = 200
export const SCANNED_PDF_MIN_TEXT_PAGE_RATIO = 0.2
export const SCANNED_PDF_MIN_CHARS_PER_PAGE = 30
export const MIN_EMBEDDED_IMAGE_SIDE_PX = 64
export const MIN_EMBEDDED_IMAGE_BYTES = 8 * 1024
export const SHORT_FILE_INLINE_IMAGE_LIMIT = 3
export const READ_ATTACHMENT_IMAGE_LIMIT = 5
export const MAX_EMBEDDED_IMAGES_PER_DOC = 50
export const MAX_IMAGES_PER_PDF_PAGE = 4
export const PARSED_DOCUMENT_SCHEMA_VERSION = 2

export type DocumentImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

export interface DocumentImageRefMeta {
  readonly sourcePath: string
  readonly mediaType?: DocumentImageMediaType
  readonly width?: number
  readonly height?: number
  readonly bytes?: number
}

export interface StoredImageRef {
  readonly attachmentId: string
  readonly mediaType: DocumentImageMediaType
  readonly bytes: number
  readonly width: number
  readonly height: number
  readonly name?: string
  readonly originalDimensions?: {
    readonly width: number
    readonly height: number
  }
}

export interface VisionModelDescriptor {
  readonly id?: string
  readonly model?: string
  readonly provider?: string
  readonly name?: string
  readonly modalities?: readonly string[]
}

export interface VisionProviderDescriptor {
  readonly id: string
  readonly models?: readonly VisionModelDescriptor[]
}

export type ModelVisionCapability = 'declared-vision' | 'undeclared' | 'text-only'

export type ModelVisionMode = 'direct' | 'try-direct' | 'flash-proxy' | 'unavailable'

export function modelVisionKey(provider: string | undefined, model: string | undefined): string {
  return `${(provider ?? '').trim()}/${(model ?? '').trim()}`
}

export function isBuiltinFlashModel(model: VisionModelDescriptor | null | undefined): boolean {
  if (model === null || model === undefined) return false
  const id = (model.model ?? model.id ?? '').trim()
  return id === 'deepseek-flash'
}

export function declaredModelModalities(
  model: VisionModelDescriptor | null | undefined,
  ...providerLists: ReadonlyArray<readonly VisionProviderDescriptor[] | null | undefined>
): readonly string[] | undefined {
  if (model === null || model === undefined) return undefined
  if (Array.isArray(model.modalities) && model.modalities.length > 0) {
    return model.modalities
  }
  const providerId = typeof model.provider === 'string' ? model.provider : undefined
  const modelId = typeof model.model === 'string' && model.model.length > 0
    ? model.model
    : typeof model.id === 'string'
      ? model.id
      : ''
  if (providerId === undefined || modelId.length === 0) return undefined
  for (const list of providerLists) {
    const provider = list?.find((entry) => entry.id === providerId)
    const found = provider?.models?.find((entry) => entry.id === modelId || entry.model === modelId)
    if (Array.isArray(found?.modalities) && found.modalities.length > 0) {
      return found.modalities
    }
  }
  return undefined
}

export function classifyModelVisionCapability(
  model: VisionModelDescriptor | null | undefined,
  ...providerLists: ReadonlyArray<readonly VisionProviderDescriptor[] | null | undefined>
): ModelVisionCapability {
  if (model === null || model === undefined) return 'undeclared'
  const modalities = declaredModelModalities(model, ...providerLists)
  if (modalities === undefined) return 'undeclared'
  return modalities.includes('image') ? 'declared-vision' : 'text-only'
}

export function resolveModelVisionMode(input: {
  readonly model: VisionModelDescriptor | null | undefined
  readonly providers?: readonly VisionProviderDescriptor[] | null | undefined
  readonly catalogProviders?: readonly VisionProviderDescriptor[] | null | undefined
  readonly confirmedNoVision?: boolean
  readonly flashAvailable?: boolean
}): ModelVisionMode {
  const capability = classifyModelVisionCapability(input.model, input.providers, input.catalogProviders)
  if (capability === 'declared-vision') return 'direct'
  if (input.confirmedNoVision === true || capability === 'text-only') {
    if (input.flashAvailable === true && !isBuiltinFlashModel(input.model)) {
      return 'flash-proxy'
    }
    return 'unavailable'
  }
  return 'try-direct'
}

/**
 * 能否直接向该模型发图片（`'direct'` 或 `'try-direct'` 均为 true；显式 `text-only` 为 false）。
 */
export function modelSupportsVision(
  model: VisionModelDescriptor | null | undefined,
  ...providerLists: ReadonlyArray<readonly VisionProviderDescriptor[] | null | undefined>
): boolean {
  return classifyModelVisionCapability(model, ...providerLists) !== 'text-only'
}

export type DocumentKind = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'zip' | 'text'

export type DocumentUnitLabel = '页' | '段' | '个工作表' | '页幻灯片' | '个文件' | '行'

export type DocumentNoticeKind =
  | 'scanned-pdf'
  | 'empty-document'
  | 'image-only-pptx'
  | 'no-readable-zip-entries'

export type DocumentErrorCode =
  | 'FILE_TOO_LARGE'
  | 'LEGACY_OFFICE_FORMAT'
  | 'UNSUPPORTED_ARCHIVE_FORMAT'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'FILE_TYPE_MISMATCH'
  | 'FILE_ENCRYPTED'
  | 'FILE_CORRUPT'
  | 'ZIP_BOMB'
  | 'PARSE_TIMEOUT'
  | 'PARSE_FAILED'

export interface DocumentSegment {
  readonly index: number
  readonly label: string
  readonly title?: string
  readonly text: string
  readonly startUnit?: number
  readonly endUnit?: number
  readonly charCount: number
  readonly isScannedPage?: boolean
  readonly images?: readonly DocumentImageRefMeta[]
}

export interface ZipChildEntry {
  readonly path: string
  readonly name: string
  readonly kind: DocumentKind | 'unsupported'
  readonly bytes: number
  readonly readable: boolean
  readonly reason?: string
  readonly unitCount?: number
  readonly unitLabel?: string
  readonly noticeKind?: DocumentNoticeKind | null
  readonly scannedPageCount?: number
  readonly embeddedImageCount?: number
  readonly segments?: readonly DocumentSegment[]
  readonly totalChars?: number
  readonly truncated?: boolean
  readonly truncationNote?: string
}

export interface ParsedDocument {
  readonly schemaVersion: 1 | 2
  readonly attachmentId: string
  readonly name: string
  readonly bytes: number
  readonly kind: DocumentKind
  readonly unitCount: number
  readonly unitLabel: DocumentUnitLabel
  readonly readableCount?: number
  readonly totalChars: number
  readonly estimatedTokens: number
  readonly noticeKind: DocumentNoticeKind | null
  readonly scannedPageCount?: number
  readonly embeddedImageCount?: number
  readonly omittedImageCount?: number
  readonly truncated: boolean
  readonly truncationNotes: readonly string[]
  readonly segments: readonly DocumentSegment[]
  readonly zipEntries?: readonly ZipChildEntry[]
  readonly parsedAt: number
}

export interface FileAttachmentSummary {
  readonly attachmentId: string
  readonly name: string
  readonly bytes: number
  readonly kind: DocumentKind
  readonly unitCount: number
  readonly unitLabel: string
  readonly readableCount?: number
  readonly noticeKind: DocumentNoticeKind | null
  readonly scannedPageCount?: number
  readonly embeddedImageCount?: number
  readonly truncated?: boolean
}

export interface ReadAttachmentToolOutput {
  readonly ok: boolean
  readonly fileName?: string
  readonly entry?: string
  readonly rangeLabel?: string
  readonly hasMore?: boolean
  readonly nextFrom?: number
  readonly finished?: boolean
  readonly hasVisualContent?: boolean
  readonly imageCount?: number
  readonly images?: readonly StoredImageRef[]
  readonly text: string
}

export type ExtensionClassification =
  | { readonly supported: true; readonly kind: DocumentKind; readonly ext: string }
  | {
      readonly supported: false
      readonly ext: string
      readonly code: 'LEGACY_OFFICE_FORMAT' | 'UNSUPPORTED_ARCHIVE_FORMAT' | 'UNSUPPORTED_FILE_TYPE'
      readonly reason: string
    }

const DOCUMENT_KIND_BY_EXT: Readonly<Record<string, DocumentKind>> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pptx': 'pptx',
  '.zip': 'zip',
}

export function extractFileBaseName(filename: string): string {
  const parts = filename.trim().split(/[\\/]/u)
  return (parts.at(-1) ?? '').trim()
}

export function extractFileExtension(filename: string): string {
  const base = extractFileBaseName(filename).toLowerCase()
  for (const compound of ['.tar.gz', '.tar.bz2', '.tar.xz', '.env.example'] as const) {
    if (base.endsWith(compound) && base.length > compound.length) {
      return compound
    }
  }
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot)
}

export function classifyFileExtension(filename: string): ExtensionClassification {
  const ext = extractFileExtension(filename)
  const docKind = DOCUMENT_KIND_BY_EXT[ext]
  if (docKind !== undefined) {
    return { supported: true, kind: docKind, ext }
  }
  if ((TEXT_FILE_EXTENSIONS as readonly string[]).includes(ext)) {
    return { supported: true, kind: 'text', ext }
  }
  if ((LEGACY_OFFICE_EXTENSIONS as readonly string[]).includes(ext)) {
    return {
      supported: false,
      ext,
      code: 'LEGACY_OFFICE_FORMAT',
      reason: `暂不支持老格式或专有文档（${ext}），请另存为 docx / xlsx / pptx / PDF 再上传`,
    }
  }
  if ((UNSUPPORTED_ARCHIVE_EXTENSIONS as readonly string[]).includes(ext)) {
    return {
      supported: false,
      ext,
      code: 'UNSUPPORTED_ARCHIVE_FORMAT',
      reason: `暂不支持 ${ext} 压缩格式，请改成 zip 再上传`,
    }
  }
  return {
    supported: false,
    ext,
    code: 'UNSUPPORTED_FILE_TYPE',
    reason: ext.length > 0
      ? `暂不支持读取 ${ext} 格式的文件`
      : '未能识别文件后缀，请上传 PDF、Word、Excel、PPT、ZIP 或常见文本文件',
  }
}

export function documentKindLabel(kind: DocumentKind): string {
  switch (kind) {
    case 'pdf': return 'PDF'
    case 'docx': return 'Word'
    case 'xlsx': return 'Excel'
    case 'pptx': return 'PPT'
    case 'zip': return 'ZIP'
    case 'text': return '文本'
  }
}

export function formatFileReadySummary(
  summary: {
    kind: DocumentKind
    unitCount: number
    unitLabel: string
    readableCount?: number
    noticeKind: DocumentNoticeKind | null
    scannedPageCount?: number
    embeddedImageCount?: number
  },
  options: { readonly visionSupported?: boolean; readonly visionMode?: ModelVisionMode } = {},
): string {
  const effectiveMode: ModelVisionMode = options.visionMode
    ?? (options.visionSupported === false ? 'unavailable' : 'direct')
  const visionSupported = effectiveMode === 'direct' || effectiveMode === 'try-direct'
  const flashProxy = effectiveMode === 'flash-proxy'
  const scannedPages = summary.scannedPageCount ?? 0
  const embeddedImages = summary.embeddedImageCount ?? 0

  if (summary.noticeKind === 'scanned-pdf') {
    if (flashProxy) return '可发送 · 图片型 PDF，当前模型不能直接看图，将由 DeepSeek Flash 代看'
    return visionSupported
      ? '可发送 · 图片型 PDF，将按页看图'
      : '可发送 · 图片型 PDF，当前模型不支持识图'
  }
  if (summary.noticeKind === 'image-only-pptx') {
    if (embeddedImages > 0) {
      if (flashProxy) return '可发送 · 纯图片 PPT，当前模型不能直接看图，将由 DeepSeek Flash 代看'
      return visionSupported
        ? `可发送 · 共 ${summary.unitCount} 页幻灯片（含 ${embeddedImages} 张图，将按页看图）`
        : '可发送 · 纯图片 PPT，当前模型不支持识图'
    }
    return '可发送 · 纯图片 PPT，没有可读文字'
  }
  if (summary.noticeKind === 'no-readable-zip-entries') {
    return `可发送 · 共 ${summary.unitCount} 个文件，0 个可读`
  }
  if (summary.noticeKind === 'empty-document') {
    return '可发送 · 空文档，没有文字内容'
  }
  if (summary.kind === 'zip') {
    const readable = summary.readableCount ?? 0
    return `可发送 · 共 ${summary.unitCount} 个文件，${readable} 个可读`
  }
  if (summary.kind === 'pdf') {
    if (scannedPages > 0) {
      if (flashProxy) {
        return `可发送 · 共 ${summary.unitCount} 页（${scannedPages} 页为扫描页，当前模型不能直接看图，将由 DeepSeek Flash 代看）`
      }
      return visionSupported
        ? `可发送 · 共 ${summary.unitCount} 页（${scannedPages} 页为扫描页）`
        : `可发送 · 共 ${summary.unitCount} 页（${scannedPages} 页为扫描页，当前模型不支持识图）`
    }
    return `可发送 · 共 ${summary.unitCount} 页`
  }
  if (summary.kind === 'xlsx') {
    return `可发送 · 共 ${summary.unitCount} 个工作表`
  }
  if (summary.kind === 'pptx') {
    if (embeddedImages > 0) {
      if (flashProxy) {
        return `可发送 · 共 ${summary.unitCount} 页幻灯片（含 ${embeddedImages} 张图，当前模型不能直接看图，将由 DeepSeek Flash 代看）`
      }
      return visionSupported
        ? `可发送 · 共 ${summary.unitCount} 页幻灯片（含 ${embeddedImages} 张图）`
        : `可发送 · 共 ${summary.unitCount} 页幻灯片（含 ${embeddedImages} 张图，当前模型不支持识图）`
    }
    return `可发送 · 共 ${summary.unitCount} 页幻灯片`
  }
  if (summary.kind === 'docx') {
    if (embeddedImages > 0) {
      if (flashProxy) {
        return `可发送 · 共 ${summary.unitCount} 段（含 ${embeddedImages} 张图，当前模型不能直接看图，将由 DeepSeek Flash 代看）`
      }
      return visionSupported
        ? `可发送 · 共 ${summary.unitCount} 段（含 ${embeddedImages} 张图）`
        : `可发送 · 共 ${summary.unitCount} 段（含 ${embeddedImages} 张图，当前模型不支持识图）`
    }
    return `可发送 · 共 ${summary.unitCount} 段`
  }
  return `可发送 · 共 ${summary.unitCount} 行`
}

export function formatFileBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.trunc(bytes)} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function toFileAttachmentSummary(doc: ParsedDocument | FileAttachmentSummary): FileAttachmentSummary {
  return {
    attachmentId: doc.attachmentId,
    name: doc.name,
    bytes: doc.bytes,
    kind: doc.kind,
    unitCount: doc.unitCount,
    unitLabel: doc.unitLabel,
    ...(doc.readableCount === undefined ? {} : { readableCount: doc.readableCount }),
    noticeKind: doc.noticeKind,
    ...(doc.scannedPageCount !== undefined && doc.scannedPageCount > 0
      ? { scannedPageCount: doc.scannedPageCount }
      : {}),
    ...(doc.embeddedImageCount !== undefined && doc.embeddedImageCount > 0
      ? { embeddedImageCount: doc.embeddedImageCount }
      : {}),
    ...(doc.truncated === true ? { truncated: true } : {}),
  }
}
