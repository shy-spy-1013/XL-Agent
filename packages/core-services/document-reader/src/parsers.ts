import { createHash } from 'node:crypto'
import ExcelJS from 'exceljs'
import mammoth from 'mammoth'
import {
  MAX_DECOMPRESSED_BYTES,
  MAX_DOCUMENT_CHARS,
  MAX_EMBEDDED_IMAGES_PER_DOC,
  MAX_PDF_PAGES,
  MAX_ZIP_ENTRIES,
  PARSED_DOCUMENT_SCHEMA_VERSION,
  SCANNED_PDF_MIN_CHARS_PER_PAGE,
  TEXT_LINES_PER_SEGMENT,
  XLSX_ROWS_PER_SEGMENT,
  classifyFileExtension,
  extractFileBaseName,
  type DocumentImageRefMeta,
  type DocumentNoticeKind,
  type DocumentSegment,
  type ParsedDocument,
  type ZipChildEntry,
} from './contract.ts'
import { estimateTokens } from './context.ts'
import { isQualifiedEmbeddedImage, probeRasterImageHeader } from './image-utils.ts'
import { buildOfflinePdfDocumentOptions, loadPdfJsOffline } from './pdfjs-loader.ts'
import { DocumentReadError, validateFileTypeAndMagic } from './sniff.ts'
import { extractSafeZipEntries, normalizeAndValidateZipPath, preflightOoxmlZip } from './zip-safe.ts'


interface PdfTextItem {
  readonly str?: unknown
  readonly hasEOL?: unknown
}

interface PdfPageLike {
  getTextContent(): Promise<{ items?: readonly PdfTextItem[] }>
}

interface PdfDocumentLike {
  readonly numPages: number
  getPage(pageNumber: number): Promise<PdfPageLike>
}

interface PdfLoadingTaskLike {
  readonly promise: Promise<PdfDocumentLike>
  destroy(): Promise<void> | void
}

export interface ParseLimits {
  readonly maxPdfPages?: number
  readonly maxDocumentChars?: number
  readonly maxZipEntries?: number
  readonly maxDecompressedBytes?: number
}

function decodeTextBuffer(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: true })
  try {
    return utf8.decode(bytes).replace(/^\uFEFF/u, '')
  } catch {
    return new TextDecoder('gbk').decode(bytes).replace(/^\uFEFF/u, '')
  }
}

function decodeHtmlAndXmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;|&apos;/gu, "'")
    .replace(/&#(\d+);/gu, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-fA-F]+);/gu, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
}

function stripTags(html: string): string {
  return decodeHtmlAndXmlEntities(
    html
      .replace(/<br\s*\/?>/giu, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6])>/giu, '\n')
      .replace(/<[^>]+>/gu, ''),
  )
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

function htmlTableToMarkdown(tableHtml: string): string {
  const rows: string[][] = []
  const trMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/giu) ?? []
  for (const tr of trMatches) {
    const cells: string[] = []
    const cellRegex = /<(t[dh])(?:\s[^>]*)?>([\s\S]*?)<\/\1>/giu
    let match: RegExpExecArray | null
    while ((match = cellRegex.exec(tr)) !== null) {
      const cellText = stripTags(match[2] ?? '').replace(/\r?\n/gu, ' ').replace(/\|/gu, '\\|').trim()
      cells.push(cellText)
    }
    if (cells.length > 0) rows.push(cells)
  }
  if (rows.length === 0) return ''
  const colCount = Math.max(...rows.map((r) => r.length))
  const pad = (row: string[]) => Array.from({ length: colCount }, (_, i) => row[i] ?? '')
  const header = pad(rows[0]!)
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
  ]
  for (const row of rows.slice(1)) {
    lines.push(`| ${pad(row).join(' | ')} |`)
  }
  return `\n${lines.join('\n')}\n`
}

const DOCX_MEDIA_MARKER_PREFIX = '[[DOCX_MEDIA:'
const DOCX_MEDIA_MARKER_SUFFIX = ']]'
const DOCX_MEDIA_TOKEN_RE = /\[\[DOCX_MEDIA:([^\]]+)\]\]/gu

function replaceDocxMediaImgsWithMarkers(html: string): string {
  return html.replace(/<img\b([^>]*?)\/?>/giu, (full, attrs: string) => {
    const mediaPath = parseXmlAttr(attrs, 'data-docx-media')
    if (mediaPath === undefined || mediaPath.length === 0) return full
    return `\n${DOCX_MEDIA_MARKER_PREFIX}${mediaPath}${DOCX_MEDIA_MARKER_SUFFIX}\n`
  })
}

function extractSegmentMediaAndCleanText(
  rawWithMarkers: string,
  mediaByPath: ReadonlyMap<string, DocumentImageRefMeta>,
): { text: string; images: DocumentImageRefMeta[] } {
  const seen = new Set<string>()
  const images: DocumentImageRefMeta[] = []
  const cleaned = rawWithMarkers
    .replace(DOCX_MEDIA_TOKEN_RE, (_m, pathValue: string) => {
      const meta = mediaByPath.get(pathValue)
      if (meta !== undefined && !seen.has(pathValue)) {
        seen.add(pathValue)
        images.push(meta)
      }
      return ''
    })
    .replace(/[ \t]+\n/gu, '\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
  return { text: cleaned, images }
}

function docxHtmlToHeadingSections(
  html: string,
  mediaByPath: ReadonlyMap<string, DocumentImageRefMeta>,
): Array<{ title?: string; text: string; images?: DocumentImageRefMeta[] }> {
  const withMarkers = replaceDocxMediaImgsWithMarkers(html)
  const withTables = withMarkers.replace(/<table[\s\S]*?<\/table>/giu, (tableMatch) => htmlTableToMarkdown(tableMatch))
  const normalized = withTables
    .replace(/<li(?:\s[^>]*)?>/giu, '\n- ')
    .replace(/<\/li>/giu, '')

  const headingRegex = /<h([1-6])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/giu
  const sections: Array<{ title?: string; text: string; images?: DocumentImageRefMeta[] }> = []
  let lastIndex = 0
  let currentTitle: string | undefined
  let match: RegExpExecArray | null

  const pushSection = (rawHtml: string, title?: string): void => {
    const stripped = stripTags(rawHtml)
    const { text, images } = extractSegmentMediaAndCleanText(stripped, mediaByPath)
    if (text.length === 0 && images.length === 0 && title === undefined) return
    if (text.length > 2_500) {
      // 超长无标题节按段落拆分成 ~2,000 字一段，方便 read_attachment 按段读取。
      const paragraphs = text.split(/\n{2,}/u)
      let buffer: string[] = []
      let len = 0
      let subIdx = 0
      for (const para of paragraphs) {
        if (len > 0 && len + para.length > 2_000) {
          subIdx += 1
          const subTitle = title === undefined ? undefined : subIdx === 1 ? title : `${title}（续 ${subIdx}）`
          sections.push({
            ...(subTitle === undefined ? {} : { title: subTitle }),
            text: buffer.join('\n\n'),
            ...(subIdx === 1 && images.length > 0 ? { images } : {}),
          })
          buffer = [para]
          len = para.length
        } else {
          buffer.push(para)
          len += para.length + 2
        }
      }
      if (buffer.length > 0) {
        subIdx += 1
        const subTitle = title === undefined ? undefined : subIdx === 1 ? title : `${title}（续 ${subIdx}）`
        sections.push({
          ...(subTitle === undefined ? {} : { title: subTitle }),
          text: buffer.join('\n\n'),
          ...(subIdx === 1 && images.length > 0 ? { images } : {}),
        })
      }
      return
    }
    const resolvedText = text.length > 0
      ? text
      : images.length > 0
        ? '（本段包含插图）'
        : (title ?? '')
    sections.push({
      ...(title === undefined ? {} : { title }),
      text: resolvedText,
      ...(images.length > 0 ? { images } : {}),
    })
  }

  while ((match = headingRegex.exec(normalized)) !== null) {
    const chunk = normalized.slice(lastIndex, match.index)
    pushSection(chunk, currentTitle)
    currentTitle = stripTags(match[2] ?? '').replace(DOCX_MEDIA_TOKEN_RE, '').trim() || undefined
    lastIndex = match.index + match[0].length
  }
  pushSection(normalized.slice(lastIndex), currentTitle)
  return sections
}

function clampSegmentsToCharBudget(
  segments: readonly DocumentSegment[],
  maxChars: number,
): { segments: DocumentSegment[]; totalChars: number; truncated: boolean; note?: string } {
  const kept: DocumentSegment[] = []
  let totalChars = 0
  let truncated = false

  for (const seg of segments) {
    if (totalChars >= maxChars) {
      truncated = true
      break
    }
    const remaining = maxChars - totalChars
    if (seg.text.length <= remaining) {
      kept.push(seg)
      totalChars += seg.text.length
    } else {
      // 预算按 UTF-16 单元计，边界位于代理对中间时少取一个单元。
      const end = seg.text.codePointAt(remaining - 1)! > 0xffff ? remaining - 1 : remaining
      const prefix = seg.text.slice(0, end)
      const clipped = `${prefix}\n…（文档提取文字已达到 ${maxChars.toLocaleString('en-US')} 字上限，后续内容已截断）`
      kept.push({ ...seg, text: clipped, charCount: clipped.length })
      totalChars += prefix.length
      truncated = true
      break
    }
  }

  return {
    segments: kept,
    totalChars,
    truncated,
    ...(truncated ? { note: `总文字超出 ${maxChars.toLocaleString('en-US')} 字上限，已截断超出部分` } : {}),
  }
}

async function parsePdfBytes(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): Promise<ParsedDocument> {
  const maxPages = limits.maxPdfPages ?? MAX_PDF_PAGES
  const maxChars = limits.maxDocumentChars ?? MAX_DOCUMENT_CHARS
  const pdfjs = await loadPdfJsOffline()

  let task: PdfLoadingTaskLike | undefined
  try {
    task = pdfjs.getDocument(buildOfflinePdfDocumentOptions(bytes)) as unknown as PdfLoadingTaskLike
    const doc = await task.promise
    const totalPages = doc.numPages
    const limitPages = Math.min(totalPages, maxPages)
    const truncationNotes: string[] = []
    if (totalPages > maxPages) {
      truncationNotes.push(`PDF 共 ${totalPages} 页，超出 ${maxPages} 页上限，仅提取前 ${maxPages} 页`)
    }

    const rawSegments: DocumentSegment[] = []
    let scannedPageCount = 0

    for (let pageNum = 1; pageNum <= limitPages; pageNum += 1) {
      const page = await doc.getPage(pageNum)
      const content = await page.getTextContent()
      const parts: string[] = []
      for (const item of content.items ?? []) {
        const piece = typeof item.str === 'string' ? item.str : ''
        if (piece.length > 0) parts.push(piece)
        if (item.hasEOL === true) parts.push('\n')
        else if (piece.length > 0) parts.push(' ')
      }
      const pageText = parts.join('').replace(/[ \t]+\n/gu, '\n').replace(/\n{3,}/gu, '\n\n').trim()
      const nonWsChars = pageText.replace(/\s+/gu, '').length
      const isScannedPage = nonWsChars < SCANNED_PDF_MIN_CHARS_PER_PAGE
      if (isScannedPage) scannedPageCount += 1

      const segmentText = isScannedPage
        ? pageText.length > 0
          ? `${pageText}\n（本页有效文字少于 ${SCANNED_PDF_MIN_CHARS_PER_PAGE} 字，已判为扫描页，可按页看图）`
          : '（本页为扫描页，可按页看图）'
        : pageText

      rawSegments.push({
        index: pageNum,
        label: isScannedPage ? `第 ${pageNum} 页（扫描页）` : `第 ${pageNum} 页`,
        text: segmentText,
        startUnit: pageNum,
        endUnit: pageNum,
        charCount: pageText.length,
        ...(isScannedPage ? { isScannedPage: true } : {}),
      })
    }

    const isAllScanned = limitPages > 0 && scannedPageCount === limitPages
    const noticeKind: DocumentNoticeKind | null = isAllScanned ? 'scanned-pdf' : null
    const budgeted = clampSegmentsToCharBudget(rawSegments, maxChars)
    if (budgeted.note !== undefined) truncationNotes.push(budgeted.note)
    const fullText = budgeted.segments.map((s) => `${s.label}\n${s.text}`).join('\n')

    return {
      schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
      attachmentId,
      name,
      bytes: bytes.byteLength,
      kind: 'pdf',
      unitCount: totalPages,
      unitLabel: '页',
      totalChars: isAllScanned ? 0 : budgeted.totalChars,
      estimatedTokens: isAllScanned ? 0 : estimateTokens(fullText),
      noticeKind,
      ...(scannedPageCount > 0 ? { scannedPageCount } : {}),
      truncated: totalPages > maxPages || budgeted.truncated,
      truncationNotes,
      segments: budgeted.segments,
      parsedAt: Date.now(),
    }
  } catch (error) {
    if (error instanceof DocumentReadError) throw error
    const errName = error instanceof Error ? error.name : ''
    const errMsg = error instanceof Error ? error.message : String(error)
    const codeVal = (error as { code?: unknown } | null)?.code
    if (errName === 'PasswordException' || codeVal === 1 || codeVal === 2 || /password|encrypted/iu.test(errMsg)) {
      throw new DocumentReadError('FILE_ENCRYPTED', '这个 PDF 设有密码保护，暂不支持读取，请取消密码后再上传', errMsg, { cause: error })
    }
    throw new DocumentReadError('FILE_CORRUPT', 'PDF 文件已损坏或无法解析，请确认文件完整后重试', errMsg, { cause: error })
  } finally {
    if (task !== undefined) {
      try {
        await task.destroy()
      } catch {
        // ignore
      }
    }
  }
}

async function parseDocxBytes(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): Promise<ParsedDocument> {
  const zip = preflightOoxmlZip(bytes, 'word/', {
    ...(limits.maxDecompressedBytes === undefined ? {} : { maxDecompressedBytes: limits.maxDecompressedBytes }),
  })
  const maxChars = limits.maxDocumentChars ?? MAX_DOCUMENT_CHARS

  // 预先扫描 word/media/*，过滤小图标（<64px 或 <8KB），按内容 sha256 建立精确占位映射。
  const mediaBySha256 = new Map<string, DocumentImageRefMeta>()
  const mediaByPath = new Map<string, DocumentImageRefMeta>()
  for (const entry of zip.entries) {
    if (!entry.path.startsWith('word/media/')) continue
    const probed = probeRasterImageHeader(entry.bytes)
    if (probed === null) continue
    if (!isQualifiedEmbeddedImage({ width: probed.width, height: probed.height, bytes: entry.bytes.byteLength })) {
      continue
    }
    const meta: DocumentImageRefMeta = {
      sourcePath: entry.path,
      mediaType: probed.mediaType,
      width: probed.width,
      height: probed.height,
      bytes: entry.bytes.byteLength,
    }
    const digest = createHash('sha256').update(entry.bytes).digest('hex')
    if (!mediaBySha256.has(digest)) {
      mediaBySha256.set(digest, meta)
    }
    mediaByPath.set(entry.path, meta)
  }

  let html: string
  try {
    const result = await mammoth.convertToHtml(
      { buffer: Buffer.from(bytes) },
      {
        convertImage: mammoth.images.imgElement(async (element: { readAsBuffer: () => Promise<Buffer> }) => {
          try {
            const imgBuf = await element.readAsBuffer()
            const digest = createHash('sha256').update(imgBuf).digest('hex')
            const meta = mediaBySha256.get(digest)
            if (meta === undefined) return { src: '' }
            return { 'data-docx-media': meta.sourcePath, src: '' }
          } catch {
            return { src: '' }
          }
        }),
      } as Record<string, unknown>,
    )
    html = result.value ?? ''
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    if (/password|encrypt/iu.test(errMsg)) {
      throw new DocumentReadError('FILE_ENCRYPTED', '这个 Word 文档设有密码保护，暂不支持读取', errMsg, { cause: error })
    }
    throw new DocumentReadError('FILE_CORRUPT', 'Word 文档损坏或结构异常，无法读取', errMsg, { cause: error })
  }

  const sections = docxHtmlToHeadingSections(html, mediaByPath)
  let embeddedImageCount = 0
  let omittedImageCount = 0
  const rawSegments: DocumentSegment[] = sections.map((sec, idx) => {
    let segImages: DocumentImageRefMeta[] | undefined
    if (sec.images !== undefined && sec.images.length > 0) {
      const remaining = MAX_EMBEDDED_IMAGES_PER_DOC - embeddedImageCount
      if (remaining > 0) {
        const picked = sec.images.slice(0, remaining)
        embeddedImageCount += picked.length
        if (sec.images.length > remaining) {
          omittedImageCount += sec.images.length - remaining
        }
        segImages = picked
      } else {
        omittedImageCount += sec.images.length
      }
    }
    return {
      index: idx + 1,
      label: sec.title !== undefined ? `第 ${idx + 1} 段 · ${sec.title}` : `第 ${idx + 1} 段`,
      ...(sec.title === undefined ? {} : { title: sec.title }),
      text: sec.text,
      startUnit: idx + 1,
      endUnit: idx + 1,
      charCount: sec.text.length,
      ...(segImages !== undefined && segImages.length > 0 ? { images: segImages } : {}),
    }
  })

  const budgeted = clampSegmentsToCharBudget(rawSegments, maxChars)
  const truncationNotes: string[] = []
  if (budgeted.note !== undefined) truncationNotes.push(budgeted.note)
  if (omittedImageCount > 0) {
    truncationNotes.push(`文档插图超过 ${MAX_EMBEDDED_IMAGES_PER_DOC} 张上限，已省略后 ${omittedImageCount} 张`)
  }
  const noticeKind: DocumentNoticeKind | null = budgeted.segments.length === 0 ? 'empty-document' : null
  const fullText = budgeted.segments.map((s) => `${s.label}\n${s.text}`).join('\n')

  return {
    schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
    attachmentId,
    name,
    bytes: bytes.byteLength,
    kind: 'docx',
    unitCount: Math.max(0, budgeted.segments.length),
    unitLabel: '段',
    totalChars: budgeted.totalChars,
    estimatedTokens: estimateTokens(fullText),
    noticeKind,
    ...(embeddedImageCount > 0 ? { embeddedImageCount } : {}),
    ...(omittedImageCount > 0 ? { omittedImageCount } : {}),
    truncated: budgeted.truncated || omittedImageCount > 0,
    truncationNotes,
    segments: budgeted.segments,
    parsedAt: Date.now(),
  }
}

function formatExcelCellValue(rawValue: unknown): string {
  if (rawValue === null || rawValue === undefined) return ''
  if (typeof rawValue === 'string' || typeof rawValue === 'number' || typeof rawValue === 'boolean') {
    return String(rawValue)
  }
  if (rawValue instanceof Date) {
    return rawValue.toISOString().slice(0, 10)
  }
  if (typeof rawValue === 'object') {
    const record = rawValue as Record<string, unknown>
    // 公式优先取缓存计算结果 `result`（不重新求值）。
    if ('formula' in record || 'sharedFormula' in record) {
      if (record.result !== undefined) return formatExcelCellValue(record.result)
      return typeof record.formula === 'string' ? `=${record.formula}` : ''
    }
    if (Array.isArray(record.richText)) {
      return record.richText
        .map((part) => (typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : ''))
        .join('')
    }
    if (typeof record.text === 'string') return record.text
    if ('error' in record && typeof record.error === 'string') return record.error
  }
  return String(rawValue)
}

async function parseXlsxBytes(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): Promise<ParsedDocument> {
  preflightOoxmlZip(bytes, 'xl/', {
    ...(limits.maxDecompressedBytes === undefined ? {} : { maxDecompressedBytes: limits.maxDecompressedBytes }),
  })
  const maxChars = limits.maxDocumentChars ?? MAX_DOCUMENT_CHARS

  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.load(Buffer.from(bytes) as unknown as Parameters<typeof workbook.xlsx.load>[0])
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error)
    if (/password|encrypt/iu.test(errMsg)) {
      throw new DocumentReadError('FILE_ENCRYPTED', '这个 Excel 表格设有密码保护，暂不支持读取', errMsg, { cause: error })
    }
    throw new DocumentReadError('FILE_CORRUPT', 'Excel 文件损坏或格式异常，无法读取', errMsg, { cause: error })
  }

  const rawSegments: DocumentSegment[] = []
  let segIndex = 0
  for (const sheet of workbook.worksheets) {
    const rows: string[][] = []
    let maxCols = 0
    for (let r = 1; r <= sheet.rowCount; r += 1) {
      const row = sheet.getRow(r)
      const values: string[] = []
      const colLimit = Math.max(row.cellCount, row.actualCellCount)
      let rowNonEmpty = false
      for (let c = 1; c <= colLimit; c += 1) {
        const cell = row.getCell(c)
        // ExcelJS 的 value 副本可能省略 0 和 false，result 仍保留原始缓存值。
        const val = formatExcelCellValue(cell.result ?? cell.value).replace(/\r?\n/gu, ' ').replace(/\|/gu, '\\|').trim()
        if (val.length > 0) rowNonEmpty = true
        values.push(val)
      }
      if (rowNonEmpty) {
        while (values.length > 0 && values.at(-1) === '') values.pop()
        maxCols = Math.max(maxCols, values.length)
        rows.push(values)
      }
    }
    if (rows.length === 0 || maxCols === 0) continue

    for (let offset = 0; offset < rows.length; offset += XLSX_ROWS_PER_SEGMENT) {
      const chunk = rows.slice(offset, offset + XLSX_ROWS_PER_SEGMENT)
      const startRow = offset + 1
      const endRow = offset + chunk.length
      const pad = (row: string[]) => Array.from({ length: maxCols }, (_, i) => row[i] ?? '')
      const header = pad(chunk[0]!)
      const mdLines = [
        `| ${header.join(' | ')} |`,
        `| ${header.map(() => '---').join(' | ')} |`,
        ...chunk.slice(1).map((r) => `| ${pad(r).join(' | ')} |`),
      ]
      segIndex += 1
      const text = mdLines.join('\n')
      rawSegments.push({
        index: segIndex,
        label: `工作表「${sheet.name}」· 第 ${startRow}–${endRow} 行`,
        title: sheet.name,
        text,
        startUnit: startRow,
        endUnit: endRow,
        charCount: text.length,
      })
    }
  }

  const budgeted = clampSegmentsToCharBudget(rawSegments, maxChars)
  const noticeKind: DocumentNoticeKind | null = budgeted.segments.length === 0 ? 'empty-document' : null
  const fullText = budgeted.segments.map((s) => `${s.label}\n${s.text}`).join('\n')

  return {
    schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
    attachmentId,
    name,
    bytes: bytes.byteLength,
    kind: 'xlsx',
    unitCount: workbook.worksheets.length,
    unitLabel: '个工作表',
    totalChars: budgeted.totalChars,
    estimatedTokens: estimateTokens(fullText),
    noticeKind,
    truncated: budgeted.truncated,
    truncationNotes: budgeted.note === undefined ? [] : [budgeted.note],
    segments: budgeted.segments,
    parsedAt: Date.now(),
  }
}

function parseXmlAttr(attrs: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const match = new RegExp(`(?:^|\\s)${escaped}=(?:"([^"]*)"|'([^']*)')`, 'iu').exec(attrs)
  return match?.[1] ?? match?.[2]
}

function resolvePptxRelTarget(baseDir: string, target: string): string | null {
  const clean = target.trim().replace(/\\/gu, '/')
  if (clean.startsWith('/')) {
    const res = normalizeAndValidateZipPath(clean.slice(1))
    return res.safe ? res.normalized : null
  }
  const combined = baseDir.length === 0 ? clean : `${baseDir}/${clean}`
  const parts = combined.split('/')
  const resolved: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (resolved.length === 0) return null
      resolved.pop()
      continue
    }
    resolved.push(part)
  }
  return resolved.join('/')
}

function parseRelsMap(xmlText: string, ownerDir: string): Map<string, { type: string; target: string }> {
  const map = new Map<string, { type: string; target: string }>()
  const relRegex = /<Relationship\b([^>]*?)\/?>/giu
  let match: RegExpExecArray | null
  while ((match = relRegex.exec(xmlText)) !== null) {
    const attrs = match[1] ?? ''
    const id = parseXmlAttr(attrs, 'Id')
    const type = parseXmlAttr(attrs, 'Type') ?? ''
    const target = parseXmlAttr(attrs, 'Target')
    if (id === undefined || target === undefined) continue
    const resolved = resolvePptxRelTarget(ownerDir, target)
    if (resolved !== null) {
      map.set(id, { type, target: resolved })
    }
  }
  return map
}

function extractDrawingTextParagraphs(xmlText: string, includeTitleSplit = false): { title?: string; body: string } {
  const cleanXml = xmlText.replace(/<a:fld\b[^>]*type="slidenum"[^>]*>[\s\S]*?<\/a:fld>/giu, '')
  let titleText: string | undefined
  const bodyParagraphs: string[] = []

  if (includeTitleSplit) {
    const spRegex = /<p:sp\b[\s\S]*?<\/p:sp>/giu
    let spMatch: RegExpExecArray | null
    while ((spMatch = spRegex.exec(cleanXml)) !== null) {
      const spBlock = spMatch[0]
      const isTitle = /<p:ph\b[^>]*type="(?:title|ctrTitle|subTitle)"/iu.test(spBlock)
      const paragraphs: string[] = []
      const pRegex = /<a:p\b[\s\S]*?<\/a:p>/giu
      let pMatch: RegExpExecArray | null
      while ((pMatch = pRegex.exec(spBlock)) !== null) {
        const runs: string[] = []
        const tRegex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/giu
        let tMatch: RegExpExecArray | null
        while ((tMatch = tRegex.exec(pMatch[0])) !== null) {
          runs.push(decodeHtmlAndXmlEntities(tMatch[1] ?? ''))
        }
        const line = runs.join('').trim()
        if (line.length > 0) paragraphs.push(line)
      }
      if (paragraphs.length === 0) continue
      if (isTitle && titleText === undefined) {
        titleText = paragraphs[0]
        if (paragraphs.length > 1) bodyParagraphs.push(...paragraphs.slice(1))
      } else {
        bodyParagraphs.push(...paragraphs)
      }
    }
  }

  // 同时兜底非 p:sp 里的表格/SmartArt 文字（当没有抽出 p:sp 时补漏）。
  if (!includeTitleSplit || (titleText === undefined && bodyParagraphs.length === 0)) {
    const pRegex = /<a:p\b[\s\S]*?<\/a:p>/giu
    let pMatch: RegExpExecArray | null
    while ((pMatch = pRegex.exec(cleanXml)) !== null) {
      const runs: string[] = []
      const tRegex = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/giu
      let tMatch: RegExpExecArray | null
      while ((tMatch = tRegex.exec(pMatch[0])) !== null) {
        runs.push(decodeHtmlAndXmlEntities(tMatch[1] ?? ''))
      }
      const line = runs.join('').trim()
      if (line.length > 0) bodyParagraphs.push(line)
    }
  }

  return {
    ...(titleText === undefined ? {} : { title: titleText }),
    body: bodyParagraphs.join('\n'),
  }
}

async function parsePptxBytes(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): Promise<ParsedDocument> {
  const zip = preflightOoxmlZip(bytes, 'ppt/', {
    ...(limits.maxDecompressedBytes === undefined ? {} : { maxDecompressedBytes: limits.maxDecompressedBytes }),
  })
  const maxChars = limits.maxDocumentChars ?? MAX_DOCUMENT_CHARS
  const files = new Map<string, Uint8Array>(zip.entries.map((entry) => [entry.path, entry.bytes]))

  let slidePaths: string[] = []
  const presentationBytes = files.get('ppt/presentation.xml')
  const presRelsBytes = files.get('ppt/_rels/presentation.xml.rels')
  if (presentationBytes !== undefined && presRelsBytes !== undefined) {
    const presXml = decodeTextBuffer(presentationBytes)
    const rels = parseRelsMap(decodeTextBuffer(presRelsBytes), 'ppt')
    const sldIdRegex = /<p:sldId\b([^>]*?)\/?>/giu
    let match: RegExpExecArray | null
    while ((match = sldIdRegex.exec(presXml)) !== null) {
      const rId = parseXmlAttr(match[1] ?? '', 'r:id')
      if (rId === undefined) continue
      const target = rels.get(rId)?.target
      if (target !== undefined && files.has(target)) {
        slidePaths.push(target)
      }
    }
  }

  if (slidePaths.length === 0) {
    slidePaths = zip.entries
      .map((entry) => entry.path)
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/u.test(p))
      .sort((a, b) => {
        const na = Number.parseInt(/slide(\d+)\.xml$/u.exec(a)?.[1] ?? '0', 10)
        const nb = Number.parseInt(/slide(\d+)\.xml$/u.exec(b)?.[1] ?? '0', 10)
        return na - nb
      })
  }

  if (slidePaths.length === 0) {
    throw new DocumentReadError('FILE_CORRUPT', 'PPT 文件中没有找到有效幻灯片页面', 'no ppt/slides/slideN.xml found')
  }

  const rawSegments: DocumentSegment[] = []
  let hasAnyText = false
  let embeddedImageCount = 0
  let omittedImageCount = 0

  for (let i = 0; i < slidePaths.length; i += 1) {
    const slidePath = slidePaths[i]!
    const slideNum = i + 1
    const slideBytes = files.get(slidePath)
    const slideXml = slideBytes === undefined ? '' : decodeTextBuffer(slideBytes)
    const slideText = slideBytes === undefined
      ? { body: '' }
      : extractDrawingTextParagraphs(slideXml, true)

    let notesBody = ''
    const slideImages: DocumentImageRefMeta[] = []
    const slideFile = extractFileBaseName(slidePath)
    const slideRelsPath = `ppt/slides/_rels/${slideFile}.rels`
    const slideRelsBytes = files.get(slideRelsPath)
    if (slideRelsBytes !== undefined) {
      const rels = parseRelsMap(decodeTextBuffer(slideRelsBytes), 'ppt/slides')
      for (const rel of rels.values()) {
        if (/notesSlide/iu.test(rel.type) || /notesSlides\//iu.test(rel.target)) {
          const notesBytes = files.get(rel.target)
          if (notesBytes !== undefined) {
            notesBody = extractDrawingTextParagraphs(decodeTextBuffer(notesBytes), false).body
            break
          }
        }
      }
      // 提取当前幻灯片内嵌图片（只认 r:embed，忽略外链 r:link；过滤 <64px 或 <8KB 小图标）
      const seenPaths = new Set<string>()
      const blipRegex = /<a:blip\b([^>]*?)\/?>/giu
      let blipMatch: RegExpExecArray | null
      while ((blipMatch = blipRegex.exec(slideXml)) !== null) {
        const embedId = parseXmlAttr(blipMatch[1] ?? '', 'r:embed')
        if (embedId === undefined) continue
        const targetPath = rels.get(embedId)?.target
        if (targetPath === undefined || seenPaths.has(targetPath)) continue
        seenPaths.add(targetPath)
        const mediaBytes = files.get(targetPath)
        if (mediaBytes === undefined) continue
        const probed = probeRasterImageHeader(mediaBytes)
        if (probed === null) continue
        if (!isQualifiedEmbeddedImage({ width: probed.width, height: probed.height, bytes: mediaBytes.byteLength })) {
          continue
        }
        if (embeddedImageCount < MAX_EMBEDDED_IMAGES_PER_DOC) {
          embeddedImageCount += 1
          slideImages.push({
            sourcePath: targetPath,
            mediaType: probed.mediaType,
            width: probed.width,
            height: probed.height,
            bytes: mediaBytes.byteLength,
          })
        } else {
          omittedImageCount += 1
        }
      }
    }

    const parts: string[] = []
    if (slideText.title !== undefined) parts.push(`标题：${slideText.title}`)
    if (slideText.body.length > 0) parts.push(slideText.body)
    if (notesBody.length > 0) parts.push(`演讲者备注：${notesBody}`)
    if (parts.length > 0) hasAnyText = true

    const text = parts.length > 0
      ? parts.join('\n')
      : slideImages.length > 0
        ? '（本页幻灯片包含图片，可按页看图）'
        : '（本页幻灯片没有可提取的文字）'
    rawSegments.push({
      index: slideNum,
      label: slideText.title !== undefined
        ? `第 ${slideNum} 页幻灯片 · ${slideText.title}`
        : `第 ${slideNum} 页幻灯片`,
      ...(slideText.title === undefined ? {} : { title: slideText.title }),
      text,
      startUnit: slideNum,
      endUnit: slideNum,
      charCount: parts.length > 0 ? text.length : 0,
      ...(slideImages.length > 0 ? { images: slideImages } : {}),
    })
  }

  const noticeKind: DocumentNoticeKind | null = hasAnyText ? null : 'image-only-pptx'
  const budgeted = hasAnyText || embeddedImageCount > 0
    ? clampSegmentsToCharBudget(rawSegments, maxChars)
    : { segments: [] as DocumentSegment[], totalChars: 0, truncated: false, note: undefined }
  const truncationNotes: string[] = []
  if (budgeted.note !== undefined) truncationNotes.push(budgeted.note)
  if (omittedImageCount > 0) {
    truncationNotes.push(`PPT 插图超过 ${MAX_EMBEDDED_IMAGES_PER_DOC} 张上限，已省略后 ${omittedImageCount} 张`)
  }
  const fullText = budgeted.segments.map((s) => `${s.label}\n${s.text}`).join('\n')

  return {
    schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
    attachmentId,
    name,
    bytes: bytes.byteLength,
    kind: 'pptx',
    unitCount: slidePaths.length,
    unitLabel: '页幻灯片',
    totalChars: hasAnyText ? budgeted.totalChars : 0,
    estimatedTokens: hasAnyText ? estimateTokens(fullText) : 0,
    noticeKind,
    ...(embeddedImageCount > 0 ? { embeddedImageCount } : {}),
    ...(omittedImageCount > 0 ? { omittedImageCount } : {}),
    truncated: budgeted.truncated || omittedImageCount > 0,
    truncationNotes,
    segments: budgeted.segments,
    parsedAt: Date.now(),
  }
}

function parseTextBytes(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): ParsedDocument {
  const maxChars = limits.maxDocumentChars ?? MAX_DOCUMENT_CHARS
  const raw = decodeTextBuffer(bytes)
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return {
      schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
      attachmentId,
      name,
      bytes: bytes.byteLength,
      kind: 'text',
      unitCount: 0,
      unitLabel: '行',
      totalChars: 0,
      estimatedTokens: 0,
      noticeKind: 'empty-document',
      truncated: false,
      truncationNotes: [],
      segments: [],
      parsedAt: Date.now(),
    }
  }
  const lines = raw.split(/\r?\n/u)
  const rawSegments: DocumentSegment[] = []
  let segIndex = 0
  for (let i = 0; i < lines.length; i += TEXT_LINES_PER_SEGMENT) {
    const chunk = lines.slice(i, i + TEXT_LINES_PER_SEGMENT)
    segIndex += 1
    const startLine = i + 1
    const endLine = i + chunk.length
    const text = chunk.join('\n')
    rawSegments.push({
      index: segIndex,
      label: `第 ${startLine}–${endLine} 行`,
      text,
      startUnit: startLine,
      endUnit: endLine,
      charCount: text.length,
    })
  }

  const budgeted = clampSegmentsToCharBudget(rawSegments, maxChars)
  const fullText = budgeted.segments.map((s) => s.text).join('\n')

  return {
    schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
    attachmentId,
    name,
    bytes: bytes.byteLength,
    kind: 'text',
    unitCount: lines.length,
    unitLabel: '行',
    totalChars: budgeted.totalChars,
    estimatedTokens: estimateTokens(fullText),
    noticeKind: null,
    truncated: budgeted.truncated,
    truncationNotes: budgeted.note === undefined ? [] : [budgeted.note],
    segments: budgeted.segments,
    parsedAt: Date.now(),
  }
}

async function parseSingleFileByKind(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): Promise<ParsedDocument> {
  const { kind } = validateFileTypeAndMagic(name, bytes)
  switch (kind) {
    case 'pdf': return parsePdfBytes(attachmentId, name, bytes, limits)
    case 'docx': return parseDocxBytes(attachmentId, name, bytes, limits)
    case 'xlsx': return parseXlsxBytes(attachmentId, name, bytes, limits)
    case 'pptx': return parsePptxBytes(attachmentId, name, bytes, limits)
    case 'text': return parseTextBytes(attachmentId, name, bytes, limits)
    case 'zip': return parseZipBytes(attachmentId, name, bytes, limits)
  }
}

async function parseZipBytes(
  attachmentId: string,
  name: string,
  bytes: Uint8Array,
  limits: ParseLimits,
): Promise<ParsedDocument> {
  const maxEntries = limits.maxZipEntries ?? MAX_ZIP_ENTRIES
  const maxDecompressedBytes = limits.maxDecompressedBytes ?? MAX_DECOMPRESSED_BYTES
  const maxChars = limits.maxDocumentChars ?? MAX_DOCUMENT_CHARS

  const zipResult = extractSafeZipEntries(bytes, {
    maxEntries,
    maxDecompressedBytes,
    strictBombOnLimit: false,
  })
  if (zipResult.entries.length > 0 && zipResult.encryptedEntriesCount === zipResult.entries.length) {
    throw new DocumentReadError(
      'FILE_ENCRYPTED',
      '这个压缩包设有密码保护（有密码），暂不支持读取，请解密后再上传',
      `all ${zipResult.encryptedEntriesCount} zip entries are encrypted`,
    )
  }

  const truncationNotes: string[] = []
  if (zipResult.truncatedByEntries) {
    truncationNotes.push(`压缩包内超过 ${maxEntries} 个条目，仅展开前 ${maxEntries} 个`)
  }
  if (zipResult.truncatedByBytes) {
    truncationNotes.push(`压缩包解压总量超过 ${Math.round(maxDecompressedBytes / (1024 * 1024))} MB 上限，剩余条目未展开`)
  }
  if (zipResult.skippedUnsafePaths.length > 0) {
    truncationNotes.push(`已安全跳过 ${zipResult.skippedUnsafePaths.length} 个非法路径条目`)
  }
  if (zipResult.skippedSymlinks.length > 0) {
    truncationNotes.push(`已安全跳过 ${zipResult.skippedSymlinks.length} 个符号链接条目`)
  }

  const childEntries: ZipChildEntry[] = []
  let remainingChars = maxChars
  let totalChars = 0
  let estimatedTokens = 0
  let readableCount = 0
  let charsTruncated = false

  for (const entry of zipResult.entries) {
    const baseName = extractFileBaseName(entry.path)
    if (entry.encrypted) {
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: 'unsupported',
        bytes: entry.uncompressedSize,
        readable: false,
        reason: '文件有密码',
      })
      continue
    }

    const classified = classifyFileExtension(baseName)
    if (!classified.supported) {
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: 'unsupported',
        bytes: entry.bytes.byteLength,
        readable: false,
        reason: classified.code === 'UNSUPPORTED_ARCHIVE_FORMAT' ? '内嵌压缩包不展开' : '不支持读取该类型',
      })
      continue
    }
    if (classified.kind === 'zip') {
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: 'unsupported',
        bytes: entry.bytes.byteLength,
        readable: false,
        reason: '内嵌压缩包不展开',
      })
      continue
    }

    if (entry.bytes.byteLength === 0) {
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: classified.kind,
        bytes: 0,
        readable: true,
        unitCount: 0,
        unitLabel: '段',
        noticeKind: 'empty-document',
        segments: [],
        totalChars: 0,
      })
      readableCount += 1
      continue
    }

    if (remainingChars <= 0) {
      charsTruncated = true
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: 'unsupported',
        bytes: entry.bytes.byteLength,
        readable: false,
        reason: '整包提取字数已达上限',
      })
      continue
    }

    try {
      validateFileTypeAndMagic(baseName, entry.bytes)
      const childDoc = await parseSingleFileByKind(
        attachmentId,
        baseName,
        entry.bytes,
        {
          ...limits,
          maxDocumentChars: remainingChars,
          maxDecompressedBytes: Math.max(1, maxDecompressedBytes - zipResult.totalDecompressedBytes),
        },
      )
      remainingChars = Math.max(0, remainingChars - childDoc.totalChars)
      totalChars += childDoc.totalChars
      estimatedTokens += childDoc.estimatedTokens
      if (childDoc.truncated) charsTruncated = true
      readableCount += 1
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: childDoc.kind,
        bytes: entry.bytes.byteLength,
        readable: true,
        unitCount: childDoc.unitCount,
        unitLabel: childDoc.unitLabel,
        noticeKind: childDoc.noticeKind,
        ...(childDoc.scannedPageCount !== undefined && childDoc.scannedPageCount > 0
          ? { scannedPageCount: childDoc.scannedPageCount }
          : {}),
        ...(childDoc.embeddedImageCount !== undefined && childDoc.embeddedImageCount > 0
          ? { embeddedImageCount: childDoc.embeddedImageCount }
          : {}),
        segments: childDoc.segments,
        totalChars: childDoc.totalChars,
        truncated: childDoc.truncated,
        ...(childDoc.truncationNotes.length > 0 ? { truncationNote: childDoc.truncationNotes.join('；') } : {}),
      })
    } catch (error) {
      const reason = error instanceof DocumentReadError ? error.userMessage : '文件损坏或无法读取'
      childEntries.push({
        path: entry.path,
        name: baseName,
        kind: 'unsupported',
        bytes: entry.bytes.byteLength,
        readable: false,
        reason,
      })
    }
  }

  if (charsTruncated) {
    truncationNotes.push(`压缩包文字总计超出 ${maxChars.toLocaleString('en-US')} 字上限，已截断超出部分`)
  }
  const noticeKind: DocumentNoticeKind | null = readableCount === 0 ? 'no-readable-zip-entries' : null

  return {
    schemaVersion: PARSED_DOCUMENT_SCHEMA_VERSION,
    attachmentId,
    name,
    bytes: bytes.byteLength,
    kind: 'zip',
    unitCount: childEntries.length,
    unitLabel: '个文件',
    readableCount,
    totalChars,
    estimatedTokens,
    noticeKind,
    truncated: zipResult.truncatedByEntries || zipResult.truncatedByBytes || charsTruncated,
    truncationNotes,
    segments: [],
    zipEntries: childEntries,
    parsedAt: Date.now(),
  }
}

export async function parseDocumentBytes(input: {
  readonly attachmentId: string
  readonly name: string
  readonly bytes: Uint8Array
  readonly limits?: ParseLimits
}): Promise<ParsedDocument> {
  return parseSingleFileByKind(input.attachmentId, input.name, input.bytes, input.limits ?? {})
}
