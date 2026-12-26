import {
  AlignmentType,
  Document,
  HeadingLevel,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx'
import ExcelJS from 'exceljs'
import {
  SESSION_FILE_HTML_PREVIEW_MAX_CHARS,
  SESSION_FILE_PREVIEW_ROWS,
  splitBoldSegments,
  type SessionFileCell,
  type SessionFileDocBlock,
  type SessionFileFormat,
  type SessionFilePreview,
  type SessionFileSheetPreview,
} from './contract.ts'

export interface SheetInput {
  name: string
  columns: string[]
  rows: SessionFileCell[][]
}

export interface GenerateInput {
  format: SessionFileFormat
  content?: string
  sheets?: SheetInput[]
}

export interface GeneratedFile {
  bytes: Uint8Array
  mime: string
  extension: string
  preview: SessionFilePreview
}

export class SessionFileInputError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionFileError'
  }
}

export const MIME: Record<SessionFileFormat, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  html: 'text/html; charset=utf-8',
}

const MAX_SHEETS = 20
const MAX_ROWS = 100_000
const MAX_COLUMNS = 200
/** 全部工作表合计单元格上限：防超大输入在生成前就把内存撑爆（字节上限只在生成后才查）。 */
const MAX_CELLS = 1_000_000

export async function generateSessionFile(input: GenerateInput): Promise<GeneratedFile> {
  switch (input.format) {
    case 'xlsx': {
      const sheets = normalizeSheets(input.sheets)
      return { bytes: await buildXlsx(sheets), mime: MIME.xlsx, extension: 'xlsx', preview: sheetPreview(sheets) }
    }
    case 'csv': {
      const sheets = input.sheets !== undefined && input.sheets.length > 0
        ? normalizeSheets(input.sheets.slice(0, 1))
        : [parseCsvToSheet(requireContent(input.content))]
      const text = `﻿${toCsv(sheets[0]!)}`
      return { bytes: utf8(text), mime: MIME.csv, extension: 'csv', preview: sheetPreview(sheets) }
    }
    case 'md': {
      const content = requireContent(input.content)
      return { bytes: utf8(content), mime: MIME.md, extension: 'md', preview: { kind: 'doc', blocks: parseMarkdownBlocks(content), paper: false } }
    }
    case 'docx': {
      const content = requireContent(input.content)
      const blocks = parseMarkdownBlocks(content)
      return { bytes: await buildDocx(blocks), mime: MIME.docx, extension: 'docx', preview: { kind: 'doc', blocks, paper: true } }
    }
    case 'html': {
      const content = requireContent(input.content)
      const preview: SessionFilePreview = content.length > SESSION_FILE_HTML_PREVIEW_MAX_CHARS
        ? { kind: 'none', reason: 'too_large' }
        : { kind: 'html', html: content }
      return { bytes: utf8(content), mime: MIME.html, extension: 'html', preview }
    }
  }
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

function requireContent(content: string | undefined): string {
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new SessionFileInputError('文件内容是空的')
  }
  return content.replace(/\r\n?/gu, '\n')
}

// ───────────────────────── 表格 ─────────────────────────

const NUMERIC = /^-?(?:0|[1-9]\d{0,14})(?:\.\d+)?$/u

function normalizeCell(value: unknown): SessionFileCell {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'boolean') return value
  const text = String(value)
  const trimmed = text.trim()
  if (NUMERIC.test(trimmed)) return Number(trimmed)
  return text
}

function normalizeSheets(raw: SheetInput[] | undefined): SheetInput[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new SessionFileInputError('表格至少要有一个工作表')
  if (raw.length > MAX_SHEETS) throw new SessionFileInputError(`工作表最多 ${MAX_SHEETS} 个`)
  let cells = 0
  for (const sheet of raw) {
    cells += Array.isArray(sheet?.columns) ? sheet.columns.length : 0
    if (Array.isArray(sheet?.rows)) for (const row of sheet.rows) cells += Array.isArray(row) ? row.length : 1
    if (cells > MAX_CELLS) throw new SessionFileInputError(`表格太大：全部工作表合计最多 ${MAX_CELLS.toLocaleString('en-US')} 个格子`)
  }
  const used = new Set<string>()
  return raw.map((sheet, index) => {
    const columns = Array.isArray(sheet?.columns) ? sheet.columns.map((column) => String(column ?? '')) : []
    const rows = Array.isArray(sheet?.rows) ? sheet.rows : []
    if (columns.length === 0) throw new SessionFileInputError(`第 ${index + 1} 个工作表缺少表头`)
    if (columns.length > MAX_COLUMNS) throw new SessionFileInputError(`每个工作表最多 ${MAX_COLUMNS} 列`)
    if (rows.length > MAX_ROWS) throw new SessionFileInputError(`每个工作表最多 ${MAX_ROWS} 行`)
    let name = String(sheet?.name ?? '').replace(/[[\]:*?/\\]/gu, ' ').trim().slice(0, 31) || `Sheet${index + 1}`
    let suffix = 2
    while (used.has(name.toLowerCase())) name = `${name.slice(0, 28)}(${suffix++})`
    used.add(name.toLowerCase())
    return {
      name,
      columns,
      rows: rows.map((row) => (Array.isArray(row) ? row.slice(0, columns.length).map(normalizeCell) : [])),
    }
  })
}

function displayWidth(value: SessionFileCell): number {
  const text = value === null ? '' : String(value)
  let width = 0
  for (const char of text) width += /[⺀-￿]/u.test(char) ? 2 : 1
  return width
}

async function buildXlsx(sheets: SheetInput[]): Promise<Uint8Array> {
  const workbook = new ExcelJS.Workbook()
  workbook.creator = '晓灵'
  for (const sheet of sheets) {
    const worksheet = workbook.addWorksheet(sheet.name, { views: [{ state: 'frozen', ySplit: 1 }] })
    worksheet.addRow(sheet.columns)
    worksheet.getRow(1).font = { bold: true }
    for (const row of sheet.rows) worksheet.addRow(row)
    sheet.columns.forEach((column, index) => {
      let max = displayWidth(column)
      for (const row of sheet.rows.slice(0, 500)) max = Math.max(max, displayWidth(row[index] ?? null))
      worksheet.getColumn(index + 1).width = Math.min(60, Math.max(8, max + 2))
    })
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return new Uint8Array(buffer as ArrayBuffer)
}

function sheetPreview(sheets: SheetInput[]): SessionFilePreview {
  const previews: SessionFileSheetPreview[] = sheets.map((sheet) => ({
    name: sheet.name,
    columns: sheet.columns,
    rows: sheet.rows.slice(0, SESSION_FILE_PREVIEW_ROWS),
    totalRows: sheet.rows.length,
    truncated: sheet.rows.length > SESSION_FILE_PREVIEW_ROWS,
  }))
  return { kind: 'sheet', sheets: previews }
}

/**
 * CSV 公式注入防护：以 = + - @ 制表符 回车 开头的文字，Excel / WPS 打开时会当公式执行
 * （如联网搜到的 `=HYPERLINK(...)`）。前面加单引号让它按文字显示；纯数字（含负数）不动。
 */
function neutralizeFormula(text: string): string {
  if (!/^[=+\-@\t\r]/u.test(text)) return text
  if (/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(text)) return text
  return `'${text}`
}

function csvField(value: SessionFileCell): string {
  const text = typeof value === 'string' ? neutralizeFormula(value) : value === null ? '' : String(value)
  return /[",\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text
}

function toCsv(sheet: SheetInput): string {
  return [sheet.columns, ...sheet.rows].map((row) => row.map(csvField).join(',')).join('\n') + '\n'
}

/** 最小 CSV 解析（双引号转义、字段内换行）。 */
export function parseCsvToSheet(text: string): SheetInput {
  const records: string[][] = []
  let field = ''
  let record: string[] = []
  let quoted = false
  const body = text.replace(/^﻿/u, '')
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]!
    if (quoted) {
      if (char === '"' && body[i + 1] === '"') {
        field += '"'
        i += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      record.push(field)
      field = ''
    } else if (char === '\n') {
      record.push(field)
      records.push(record)
      record = []
      field = ''
    } else {
      field += char
    }
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field)
    records.push(record)
  }
  const nonEmpty = records.filter((row) => row.some((cell) => cell.length > 0))
  if (nonEmpty.length === 0) throw new SessionFileInputError('CSV 内容是空的')
  const [columns, ...rows] = nonEmpty
  return normalizeSheets([{ name: 'Sheet1', columns: columns!, rows }])[0]!
}

// ───────────────────────── 文档 ─────────────────────────

const ASCII_WORD_END = /[A-Za-z0-9]$/u
const ASCII_WORD_START = /^[A-Za-z0-9]/u

function joinLines(lines: string[]): string {
  let out = ''
  for (const line of lines) {
    const part = line.trim()
    if (out.length === 0) out = part
    else out += ASCII_WORD_END.test(out) && ASCII_WORD_START.test(part) ? ` ${part}` : part
  }
  return out
}

function splitTableRow(line: string): string[] {
  return line.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((cell) => cell.trim())
}

/** Markdown 子集 → 块结构（标题 / 段落 / 列表 / 表格 / 代码块）。 */
export function parseMarkdownBlocks(markdown: string): SessionFileDocBlock[] {
  const lines = markdown.replace(/\r\n?/gu, '\n').split('\n')
  const blocks: SessionFileDocBlock[] = []
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ type: 'paragraph', text: joinLines(paragraph) })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (trimmed.startsWith('```')) {
      flush()
      const code: string[] = []
      i += 1
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) code.push(lines[i++]!)
      blocks.push({ type: 'code', text: code.join('\n') })
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/u.exec(trimmed)
    if (heading !== null) {
      flush()
      const level = Math.min(3, heading[1]!.length) as 1 | 2 | 3
      blocks.push({ type: 'heading', level, text: heading[2]!.trim() })
      continue
    }
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}/u.test(lines[i + 1]!.trim())) {
      flush()
      const header = splitTableRow(trimmed)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(splitTableRow(lines[i++]!).slice(0, header.length))
      i -= 1
      blocks.push({ type: 'table', header, rows })
      continue
    }
    const bullet = /^[-*+]\s+(.*)$/u.exec(trimmed)
    const ordered = /^\d+[.)]\s+(.*)$/u.exec(trimmed)
    if (bullet !== null || ordered !== null) {
      flush()
      const isOrdered = ordered !== null
      const items: string[] = []
      while (i < lines.length) {
        const current = lines[i]!.trim()
        const match = isOrdered ? /^\d+[.)]\s+(.*)$/u.exec(current) : /^[-*+]\s+(.*)$/u.exec(current)
        if (match === null) break
        items.push(match[1]!.trim())
        i += 1
      }
      i -= 1
      blocks.push({ type: 'list', ordered: isOrdered, items })
      continue
    }
    if (trimmed.length === 0) {
      flush()
      continue
    }
    paragraph.push(trimmed)
  }
  flush()
  if (blocks.length === 0) throw new SessionFileInputError('文档内容是空的')
  return blocks
}

function runs(text: string, options: { size?: number; font?: string } = {}): TextRun[] {
  return splitBoldSegments(text).map((segment) => new TextRun({
    text: segment.text,
    bold: segment.bold,
    ...(options.size === undefined ? {} : { size: options.size }),
    ...(options.font === undefined ? {} : { font: options.font }),
  }))
}

const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3] as const

async function buildDocx(blocks: SessionFileDocBlock[]): Promise<Uint8Array> {
  const children: Array<Paragraph | Table> = []
  let listInstance = 0
  for (const block of blocks) {
    if (block.type === 'heading') {
      children.push(new Paragraph({ heading: HEADINGS[block.level - 1], children: runs(block.text) }))
    } else if (block.type === 'paragraph') {
      children.push(new Paragraph({ children: runs(block.text), spacing: { after: 120 } }))
    } else if (block.type === 'list') {
      listInstance += 1
      for (const item of block.items) {
        children.push(new Paragraph({
          children: runs(item),
          ...(block.ordered
            ? { numbering: { reference: 'ordered', level: 0, instance: listInstance } }
            : { bullet: { level: 0 } }),
        }))
      }
    } else if (block.type === 'code') {
      for (const line of block.text.split('\n')) {
        children.push(new Paragraph({ children: [new TextRun({ text: line, font: 'Menlo', size: 18 })] }))
      }
    } else {
      const width = Math.max(1, block.header.length)
      const row = (cells: string[], bold: boolean) => new TableRow({
        children: Array.from({ length: width }, (_, index) => new TableCell({
          width: { size: Math.floor(9000 / width), type: WidthType.DXA },
          children: [new Paragraph({ children: [new TextRun({ text: cells[index] ?? '', bold })] })],
        })),
      })
      children.push(new Table({
        width: { size: 9000, type: WidthType.DXA },
        rows: [row(block.header, true), ...block.rows.map((cells) => row(cells, false))],
      }))
      children.push(new Paragraph({ children: [] }))
    }
  }
  const doc = new Document({
    creator: '晓灵',
    styles: { default: { document: { run: { font: 'PingFang SC', size: 22 } } } },
    numbering: {
      config: [{
        reference: 'ordered',
        levels: [{ level: 0, format: LevelFormat.DECIMAL, text: '%1.', alignment: AlignmentType.START }],
      }],
    },
    sections: [{ children }],
  })
  return new Uint8Array(await Packer.toBuffer(doc))
}
