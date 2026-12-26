import type { AttachFileInput, AttachFileResponse } from '@personal/event-bus/board-contract'
import { MAX_HUMAN_INPUT_ATTACHMENTS } from '@personal/event-bus/envelope'
import {
  MAX_FILE_ATTACHMENT_BYTES,
  MAX_FILES_PER_MESSAGE,
  classifyFileExtension,
  documentKindLabel,
  extractFileExtension,
  formatFileBytes,
  formatFileReadySummary,
  type DocumentKind,
  type DocumentNoticeKind,
} from '@personal/document-reader/contract'
import { encodeBase64 } from './ComposerAttachments.ts'
import type { RpcOutcome } from '../protocol/rpc.ts'


export type PendingFileStatus = 'uploading' | 'reading' | 'ready' | 'error'

export interface PendingFileAttachment {
  readonly localId: string
  readonly name: string
  readonly bytes: number
  readonly kindLabel: string
  readonly status: PendingFileStatus
  readonly attachmentId?: string
  readonly kind?: DocumentKind
  readonly unitCount?: number
  readonly unitLabel?: string
  readonly readableCount?: number
  readonly noticeKind?: DocumentNoticeKind | null
  readonly scannedPageCount?: number
  readonly embeddedImageCount?: number
  readonly summaryText?: string
  readonly errorMessage?: string
  readonly technicalDetail?: string
}

export interface UploadableFileLike {
  readonly name: string
  readonly type: string
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export type FileUploadRpc = (input: AttachFileInput) => Promise<RpcOutcome<AttachFileResponse>>

export function isImageFileCandidate(file: { name: string; type: string }): boolean {
  const mime = file.type.trim().toLowerCase()
  if (mime.startsWith('image/')) return true
  const ext = extractFileExtension(file.name)
  return ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.gif'
}

export function isServerDocumentOrArchive(file: { name: string }): boolean {
  const ext = extractFileExtension(file.name)
  return ext === '.pdf' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx' || ext === '.zip'
}

export function kindLabelForFileName(name: string): string {
  const classified = classifyFileExtension(name)
  if (classified.supported) return documentKindLabel(classified.kind)
  const ext = extractFileExtension(name)
  return ext.length > 0 ? ext.slice(1).toUpperCase() : '文件'
}

let pendingFileSeq = 0

export function nextPendingFileLocalId(): string {
  pendingFileSeq += 1
  return `file-att-${Date.now()}-${pendingFileSeq}`
}

export function hasBusyFileAttachments(items: readonly PendingFileAttachment[]): boolean {
  return items.some((item) => item.status === 'uploading' || item.status === 'reading')
}

export function readyFileAttachmentRefs(items: readonly PendingFileAttachment[]): Array<{ attachmentId: string }> {
  const refs: Array<{ attachmentId: string }> = []
  for (const item of items) {
    if (item.status === 'ready' && item.attachmentId !== undefined) {
      refs.push({ attachmentId: item.attachmentId })
    }
  }
  return refs
}

export function removePendingFile(items: readonly PendingFileAttachment[], localId: string): PendingFileAttachment[] {
  return items.filter((item) => item.localId !== localId)
}

export function precheckFileBeforeUpload(input: {
  readonly file: UploadableFileLike
  readonly currentFiles: readonly PendingFileAttachment[]
  readonly currentImageCount: number
}): { ok: true } | { ok: false; rejectListReason?: string; cardError?: { message: string; detail: string } } {
  const activeOrReadyFiles = input.currentFiles.filter((item) => item.status !== 'error')
  if (activeOrReadyFiles.length >= MAX_FILES_PER_MESSAGE) {
    return {
      ok: false,
      rejectListReason: `每条消息最多添加 ${MAX_FILES_PER_MESSAGE} 个文件附件，已拒收「${input.file.name}」`,
    }
  }
  if (activeOrReadyFiles.length + input.currentImageCount >= MAX_HUMAN_INPUT_ATTACHMENTS) {
    return {
      ok: false,
      rejectListReason: `每条消息图片与文件合计最多 ${MAX_HUMAN_INPUT_ATTACHMENTS} 个，已拒收「${input.file.name}」`,
    }
  }

  const classified = classifyFileExtension(input.file.name)
  if (!classified.supported) {
    return {
      ok: false,
      cardError: {
        message: classified.reason,
        detail: `code=${classified.code}; ext=${classified.ext || 'none'}`,
      },
    }
  }
  if (!Number.isFinite(input.file.size) || input.file.size < 0) {
    return {
      ok: false,
      cardError: {
        message: '读取文件大小失败，请重新选择文件',
        detail: `invalid size=${String(input.file.size)}`,
      },
    }
  }
  if (input.file.size > MAX_FILE_ATTACHMENT_BYTES) {
    return {
      ok: false,
      cardError: {
        message: `文件太大（${formatFileBytes(input.file.size)}），单个文件不能超过 ${formatFileBytes(MAX_FILE_ATTACHMENT_BYTES)}`,
        detail: `code=FILE_TOO_LARGE; bytes=${input.file.size}; max=${MAX_FILE_ATTACHMENT_BYTES}`,
      },
    }
  }
  if (input.file.size === 0 && classified.kind !== 'text') {
    return {
      ok: false,
      cardError: {
        message: '这个文件是空的，请检查后重试',
        detail: 'code=FILE_CORRUPT; empty binary document',
      },
    }
  }
  return { ok: true }
}

export async function runFileAttachmentUpload(input: {
  readonly localId: string
  readonly file: UploadableFileLike
  readonly uploadFile: FileUploadRpc
  readonly onUpdate: (patch: Partial<PendingFileAttachment>) => void
  readonly readingTransitionDelayMs?: number
}): Promise<PendingFileAttachment> {
  const { localId, file, uploadFile, onUpdate } = input
  const baseName = file.name.trim().length > 0 ? file.name.trim() : '未命名文件'
  const kindLabel = kindLabelForFileName(baseName)
  const delayMs = input.readingTransitionDelayMs ?? 80

  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    const failed: PendingFileAttachment = {
      localId,
      name: baseName,
      bytes: file.size,
      kindLabel,
      status: 'error',
      errorMessage: '读取本地文件失败（文件可能已被移动或没有读取权限）',
      technicalDetail: error instanceof Error ? error.message : String(error),
    }
    onUpdate(failed)
    return failed
  }

  let dataBase64 = ''
  if (bytes.byteLength > 0) {
    dataBase64 = encodeBase64(bytes)
  }

  let settled = false
  const readingTimer = setTimeout(() => {
    if (!settled) {
      onUpdate({ status: 'reading' })
    }
  }, delayMs)

  let outcome: RpcOutcome<AttachFileResponse>
  try {
    outcome = await uploadFile({
      name: baseName,
      dataBase64,
      ...(file.type.trim().length > 0 ? { mimeType: file.type.trim() } : {}),
    })
  } catch (error) {
    settled = true
    clearTimeout(readingTimer)
    const failed: PendingFileAttachment = {
      localId,
      name: baseName,
      bytes: bytes.byteLength,
      kindLabel,
      status: 'error',
      errorMessage: '网络中断或服务暂时不可达，文件没有上传',
      technicalDetail: error instanceof Error ? error.message : String(error),
    }
    onUpdate(failed)
    return failed
  }

  settled = true
  clearTimeout(readingTimer)

  if (!outcome.ok) {
    const reason = outcome.error?.message?.trim() || '文件读取失败，请确认文件完整且格式受支持'
    const detailCode = outcome.error?.code ?? `HTTP_${outcome.status}`
    const failed: PendingFileAttachment = {
      localId,
      name: baseName,
      bytes: bytes.byteLength,
      kindLabel,
      status: 'error',
      errorMessage: reason,
      technicalDetail: `code=${detailCode}; status=${outcome.status}`,
    }
    onUpdate(failed)
    return failed
  }

  const resp = outcome.value
  const ready: PendingFileAttachment = {
    localId,
    name: resp.name,
    bytes: resp.bytes,
    kindLabel: documentKindLabel(resp.kind),
    status: 'ready',
    attachmentId: resp.attachmentId,
    kind: resp.kind,
    unitCount: resp.unitCount,
    unitLabel: resp.unitLabel,
    ...(resp.readableCount === undefined ? {} : { readableCount: resp.readableCount }),
    noticeKind: resp.noticeKind,
    ...(resp.scannedPageCount === undefined ? {} : { scannedPageCount: resp.scannedPageCount }),
    ...(resp.embeddedImageCount === undefined ? {} : { embeddedImageCount: resp.embeddedImageCount }),
    summaryText: formatFileReadySummary(resp),
  }
  onUpdate(ready)
  return ready
}
