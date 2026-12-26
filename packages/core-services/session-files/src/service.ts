import type { EngineStore, SessionFileRow } from '@personal/persistence'
import {
  getSessionFile,
  insertSessionFile,
  listSessionFiles,
  listSessionFileVersions,
  resolveSessionFilePath,
} from '@personal/persistence'
import {
  SESSION_FILE_MAX_BYTES,
  formatSessionFileSize,
  isSessionFileFormat,
  sessionFileFormatLabel,
  type SessionFileFormat,
  type SessionFilePreview,
  type SessionFilePreviewResponse,
  type SessionFileView,
} from './contract.ts'
import { MIME, generateSessionFile, SessionFileInputError, type SheetInput } from './generate.ts'

export class SessionFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionFileError'
  }
}

export interface SessionFilesServiceOptions {
  store: EngineStore
  now?: () => number
}

export interface CreateSessionFileInput {
  sessionId: string
  format: SessionFileFormat
  filename?: string
  content?: string
  sheets?: SheetInput[]
  revisesFileId?: string
  source: 'assistant' | 'workbench'
  toolCallId?: string | null
}

export interface SessionFileDownload {
  absolutePath: string
  name: string
  mime: string
  format: SessionFileFormat
  size: number
}

export interface SessionFileToolResult {
  text: string
  file?: SessionFileView
}

const EXTENSIONS: Record<SessionFileFormat, string> = { xlsx: 'xlsx', docx: 'docx', md: 'md', csv: 'csv', html: 'html' }

/** 文件名净化：去路径与控制 / 保留字符，截 80 字，扩展名与格式对齐。 */
export function sanitizeSessionFileName(raw: string | undefined, format: SessionFileFormat): string {
  const base = String(raw ?? '').split(/[\\/]+/u).filter((part) => part.length > 0).at(-1) ?? ''
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .replace(/[<>:"|?*]/gu, '')
    .replace(/^\.+/u, '')
    .trim()
  const ext = `.${EXTENSIONS[format]}`
  const stem = cleaned.replace(/\.(xlsx|xls|docx|doc|md|markdown|csv|html|htm|txt)$/iu, '').trim().slice(0, 80) || '未命名'
  return `${stem}${ext}`
}

export class SessionFilesService {
  private readonly store: EngineStore
  private readonly now: () => number

  constructor(options: SessionFilesServiceOptions) {
    this.store = options.store
    this.now = options.now ?? Date.now
  }

  async create(input: CreateSessionFileInput): Promise<SessionFileView> {
    if (!isSessionFileFormat(input.format)) throw new SessionFileError('暂不支持这种格式，可以选 Excel、Word、Markdown、CSV 或网页')
    let groupId: string | undefined
    let fallbackName: string | undefined
    if (input.revisesFileId !== undefined && input.revisesFileId.trim().length > 0) {
      const base = getSessionFile(this.store, input.revisesFileId.trim())
      if (base === undefined || base.sessionId !== input.sessionId) {
        throw new SessionFileError('只能修改本对话里生成过的文件')
      }
      if (base.format !== input.format) throw new SessionFileError('修改文件时不能换格式，可以另外新建一个文件')
      groupId = base.groupId
      fallbackName = base.name
    }
    let generated
    try {
      generated = await generateSessionFile({
        format: input.format,
        ...(input.content === undefined ? {} : { content: input.content }),
        ...(input.sheets === undefined ? {} : { sheets: input.sheets }),
      })
    } catch (error) {
      if (error instanceof SessionFileInputError) throw new SessionFileError(error.message)
      throw error
    }
    return this.persist(input, generated, groupId, fallbackName)
  }

  saveGenerated(input: Pick<CreateSessionFileInput, 'sessionId' | 'format' | 'filename' | 'source' | 'toolCallId'> & {
    bytes: Uint8Array; preview: SessionFilePreview
  }): SessionFileView {
    if (!isSessionFileFormat(input.format)) throw new SessionFileError('文件格式无效。')
    return this.persist(input, { ...input, mime: MIME[input.format], extension: input.format })
  }

  private persist(input: CreateSessionFileInput, generated: import('./generate.ts').GeneratedFile, groupId?: string, fallbackName?: string) {
    if (generated.bytes.byteLength > SESSION_FILE_MAX_BYTES) {
      throw new SessionFileError(`文件有 ${formatSessionFileSize(generated.bytes.byteLength)}，超过了单个文件 20 MB 的上限，可以拆成几份`)
    }
    const name = sanitizeSessionFileName(input.filename ?? fallbackName, input.format)
    const row = insertSessionFile(this.store, {
      sessionId: input.sessionId,
      ...(groupId === undefined ? {} : { groupId }),
      name,
      format: input.format,
      extension: generated.extension,
      mime: generated.mime,
      bytes: generated.bytes,
      previewJson: JSON.stringify(generated.preview),
      source: input.source,
      toolCallId: input.toolCallId ?? null,
      now: this.now(),
    })
    return this.view(row)
  }

  list(sessionId: string): SessionFileView[] {
    const rows = listSessionFiles(this.store, sessionId)
    const latest = new Map<string, number>()
    for (const row of rows) latest.set(row.groupId, Math.max(latest.get(row.groupId) ?? 0, row.version))
    return rows.map((row) => this.view(row, latest.get(row.groupId)))
  }

  preview(fileId: string): SessionFilePreviewResponse {
    const row = getSessionFile(this.store, fileId)
    if (row === undefined) throw new SessionFileError('找不到这个文件')
    const versions = listSessionFileVersions(this.store, row.groupId)
    const latestVersion = versions[0]?.version ?? row.version
    const file = this.view(row, latestVersion)
    let preview: SessionFilePreview = { kind: 'none', reason: 'unsupported' }
    if (!file.available) {
      preview = { kind: 'none', reason: 'missing' }
    } else if (row.previewJson !== null) {
      try {
        preview = JSON.parse(row.previewJson) as SessionFilePreview
      } catch {
        preview = { kind: 'none', reason: 'unsupported' }
      }
    }
    return { file, versions: versions.map((version) => this.view(version, latestVersion)), preview }
  }

  resolveDownload(fileId: string): SessionFileDownload | undefined {
    const row = getSessionFile(this.store, fileId)
    if (row === undefined || !isSessionFileFormat(row.format)) return undefined
    const absolutePath = resolveSessionFilePath(this.store, row)
    if (absolutePath === undefined) return undefined
    return { absolutePath, name: row.name, mime: row.mime, format: row.format, size: row.size }
  }

  /** 晓灵工具：`create_file`。业务错误回人话给模型，不抛。 */
  async executeTool(name: string, args: Record<string, unknown>, context: { sessionId: string; toolCallId?: string }): Promise<SessionFileToolResult> {
    if (name !== 'create_file') return { text: `未知工具：${name}` }
    try {
      const format = String(args.format ?? '').toLowerCase()
      if (!isSessionFileFormat(format)) {
        return { text: '没有成功：format 只能是 xlsx / docx / md / csv / html 之一' }
      }
      const file = await this.create({
        sessionId: context.sessionId,
        format,
        ...(typeof args.filename === 'string' ? { filename: args.filename } : {}),
        ...(typeof args.content === 'string' ? { content: args.content } : {}),
        ...(Array.isArray(args.sheets) ? { sheets: args.sheets as SheetInput[] } : {}),
        ...(typeof args.revisesFileId === 'string' ? { revisesFileId: args.revisesFileId } : {}),
        source: 'assistant',
        toolCallId: context.toolCallId ?? null,
      })
      const version = file.version > 1 ? `（第 ${file.version} 版，旧版本仍可下载）` : ''
      return {
        text: `已生成《${file.name}》${version}：${sessionFileFormatLabel(file.format)}，${formatSessionFileSize(file.sizeBytes)}，文件 id=${file.id}。界面已在你的回复下方显示文件卡片（可预览、下载），回复里不要再贴下载链接或文件全文，简单说明内容即可。`,
        file,
      }
    } catch (error) {
      if (error instanceof SessionFileError) return { text: `没有成功：${error.message}` }
      throw error
    }
  }

  private view(row: SessionFileRow, latestVersion?: number): SessionFileView {
    return {
      id: row.id,
      groupId: row.groupId,
      version: row.version,
      latestVersion: latestVersion ?? row.version,
      sessionId: row.sessionId,
      name: row.name,
      format: (isSessionFileFormat(row.format) ? row.format : 'md') as SessionFileFormat,
      sizeBytes: row.size,
      createdAt: row.createdAt,
      available: resolveSessionFilePath(this.store, row) !== undefined,
    }
  }
}
