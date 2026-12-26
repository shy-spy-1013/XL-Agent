
export const SESSION_FILE_FORMATS = ['xlsx', 'docx', 'md', 'csv', 'html'] as const
export type SessionFileFormat = (typeof SESSION_FILE_FORMATS)[number]

/** 单个文件上限（用户拍板 20 MB）。 */
export const SESSION_FILE_MAX_BYTES = 20 * 1024 * 1024
/** 表格预览只带前 N 行（每个工作表）。 */
export const SESSION_FILE_PREVIEW_ROWS = 200
/** 网页预览上限：超过只给下载。 */
export const SESSION_FILE_HTML_PREVIEW_MAX_CHARS = 2 * 1024 * 1024

/** 轻事件：模型调用 create_file 成功后追加到会话日志，前端据此在回复下方出文件卡片。 */
export const SESSION_FILE_NOTICE_RECORD_TYPE = 'plugin:personal/session-file'
export const SESSION_FILE_TOOL_NAMES = ['create_file'] as const

export interface SessionFileView {
  id: string
  groupId: string
  version: number
  /** 同组最新版本号（卡片据此标「第 2 版（最新）」/「有新版本」）。 */
  latestVersion: number
  sessionId: string
  name: string
  format: SessionFileFormat
  sizeBytes: number
  createdAt: number
  /** 磁盘本体还在（false = 文件已不在，只剩登记）。 */
  available: boolean
}

export type SessionFileCell = string | number | boolean | null

export interface SessionFileSheetPreview {
  name: string
  columns: string[]
  rows: SessionFileCell[][]
  totalRows: number
  truncated: boolean
}

export type SessionFileDocBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'code'; text: string }

export type SessionFilePreview =
  | { kind: 'sheet'; sheets: SessionFileSheetPreview[] }
  | { kind: 'doc'; blocks: SessionFileDocBlock[]; paper: boolean }
  | { kind: 'html'; html: string }
  | { kind: 'none'; reason: 'missing' | 'too_large' | 'unsupported' }

export interface SessionFileNoticePayload {
  turn: number | null
  file: SessionFileView
  createdAt: number
}

export interface SessionFilesListResponse {
  available: boolean
  items: SessionFileView[]
}

export interface SessionFilePreviewResponse {
  file: SessionFileView
  /** 同组全部版本（新 → 旧）。 */
  versions: SessionFileView[]
  preview: SessionFilePreview
}

const FORMAT_LABELS: Record<SessionFileFormat, string> = {
  xlsx: 'Excel 表格',
  docx: 'Word 文档',
  md: 'Markdown',
  csv: 'CSV 表格',
  html: '网页',
}

export function sessionFileFormatLabel(format: SessionFileFormat): string {
  return FORMAT_LABELS[format]
}

/** 卡片上的大小：「12 KB」「8.2 MB」。 */
export function formatSessionFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function isSessionFileFormat(value: unknown): value is SessionFileFormat {
  return typeof value === 'string' && (SESSION_FILE_FORMATS as readonly string[]).includes(value)
}

/** 下载 / 原文链接（同源 cookie 鉴权）。 */
export function sessionFileUrl(id: string, options: { download?: boolean } = {}): string {
  const params = new URLSearchParams({ id })
  if (options.download === true) params.set('download', '1')
  return `/api/session-file?${params.toString()}`
}

/**
 * 行内加粗切分：`**重点**` → 段落片段（前端按片段渲染 `<strong>`，从不注入 HTML）。
 */
export function splitBoldSegments(text: string): Array<{ text: string; bold: boolean }> {
  const out: Array<{ text: string; bold: boolean }> = []
  const pattern = /\*\*([^*]+)\*\*/gu
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > last) out.push({ text: text.slice(last, index), bold: false })
    out.push({ text: match[1] ?? '', bold: true })
    last = index + match[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), bold: false })
  return out.length === 0 ? [{ text: '', bold: false }] : out
}
