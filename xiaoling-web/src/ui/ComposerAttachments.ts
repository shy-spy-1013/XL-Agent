import { ATTACH_IMAGE_MEDIA_TYPES, type AttachImageInput } from '@personal/event-bus/board-contract'
import { MAX_HUMAN_INPUT_ATTACHMENTS } from '@personal/event-bus/envelope'
import type { ComposerCommandPort } from './ComposerRuntime.ts'
import type { DraftAttachmentRef } from './ComposerDraft.ts'


/** 本工程接受的图片类型（与 `bus/attachImage` 白名单同源，不复制词表）。 */
export const ACCEPTED_IMAGE_TYPES = ATTACH_IMAGE_MEDIA_TYPES

/** 单条消息的待发上限（与命令契约同一常量）。 */
export const MAX_PENDING_ATTACHMENTS = MAX_HUMAN_INPUT_ATTACHMENTS

/**
 * 客户端**内存保护**上限（不是部署策略）。
 *
 * 真正的准入上限在附件服务（`bus/attachImage` 按部署配置校验），这里只是避免把超大文件
 * 整个读进内存再 base64（体积会膨胀 4/3）。超过就本地拒绝并提示压缩。
 */
export const CLIENT_INPUT_BYTES_GUARD = 32 * 1024 * 1024

/** 待发附件（组件状态；`previewUrl` 只活在这一页）。 */
export interface PendingAttachment {
  attachmentId: string
  name: string
  width: number
  height: number
  scaled: boolean
  /** 本地预览 object URL（仅本次页面会话；刷新后恢复的草稿没有预览）。 */
  previewUrl?: string
}

/** 浏览器 `File` 的最小结构面（单测用假对象即可，不必造真 File）。 */
export interface ImageFileLike {
  name: string
  type: string
  size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export type UploadOutcome =
  | { ok: true; pending: PendingAttachment }
  | { ok: false; message: string }

/** 标准 base64（不含 `data:` 前缀）；按 32KB 分块，避免大图把调用栈挤爆。 */
export function encodeBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

/**
 * 规范化声明的媒体类型：`image/jpg` 在部分系统/剪贴板上很常见，
 * 语义就是 JPEG；其余一律小写比较，不在白名单里就拒绝（不猜格式——字节校验在服务端）。
 */
export function normalizeImageMime(type: string): string | undefined {
  const normalized = type.trim().toLowerCase()
  const mapped = normalized === 'image/jpg' ? 'image/jpeg' : normalized
  return (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(mapped) ? mapped : undefined
}

export type PrepareOutcome =
  | { ok: true; input: AttachImageInput }
  | { ok: false; message: string }

/** 读文件 → 校验声明类型/大小 → canonical base64（服务端还会按字节二次校验）。 */
export async function prepareImageUpload(file: ImageFileLike): Promise<PrepareOutcome> {
  const mimeType = normalizeImageMime(file.type)
  if (mimeType === undefined) {
    return {
      ok: false,
      message: `只支持 ${ACCEPTED_IMAGE_TYPES.join(' / ')}（这张是「${file.type === '' ? '未知类型' : file.type}」）`,
    }
  }
  if (file.size > CLIENT_INPUT_BYTES_GUARD) {
    return {
      ok: false,
      message: `图片 ${formatBytes(file.size)} 太大：请先压缩到 ${formatBytes(CLIENT_INPUT_BYTES_GUARD)} 以内再上传`,
    }
  }
  let bytes: Uint8Array
  try {
    bytes = new Uint8Array(await file.arrayBuffer())
  } catch {
    return { ok: false, message: '读不到这张图片（文件被移动或没有权限）' }
  }
  if (bytes.byteLength === 0) return { ok: false, message: '这张图片是空文件' }
  return {
    ok: true,
    input: {
      name: file.name.length === 0 ? 'image' : file.name,
      mimeType,
      dataBase64: encodeBase64(bytes),
    },
  }
}

/**
 * 上传一张图片到既有 `bus/attachImage`。
 *
 * 失败只返回可读原因（非法类型 / 过大 / 服务拒绝 / 不可达），**不抛**：
 * 一张图传不上去不该打断这条消息（文本照发）。
 */
export async function uploadImageFile(
  file: ImageFileLike,
  port: ComposerCommandPort,
  options: { createPreview?: (file: ImageFileLike) => string } = {},
): Promise<UploadOutcome> {
  const prepared = await prepareImageUpload(file)
  if (!prepared.ok) return { ok: false, message: prepared.message }
  let outcome: Awaited<ReturnType<ComposerCommandPort['uploadImage']>>
  try {
    outcome = await port.uploadImage(prepared.input)
  } catch {
    return { ok: false, message: '服务不可达：图片没有上传（文本仍可发送）' }
  }
  if (!outcome.ok) {
    return { ok: false, message: outcome.error?.message ?? `图片没有上传（HTTP ${outcome.status}）` }
  }
  const response = outcome.value
  let previewUrl: string | undefined
  try {
    previewUrl = options.createPreview?.(file)
  } catch {
    // 预览失败（URL API 不可用等）不影响已上传的附件：退化为占位展示。
    previewUrl = undefined
  }
  return {
    ok: true,
    pending: {
      attachmentId: response.attachmentId,
      name: prepared.input.name ?? 'image',
      width: response.width,
      height: response.height,
      scaled: response.scaled,
      ...(previewUrl === undefined ? {} : { previewUrl }),
    },
  }
}

/** 待发 → 草稿引用（只留 id 与展示元信息）。 */
export function pendingRefOf(pending: PendingAttachment): DraftAttachmentRef {
  return {
    attachmentId: pending.attachmentId,
    name: pending.name,
    width: pending.width,
    height: pending.height,
  }
}

/** 草稿引用 → 待发（刷新恢复：没有预览，`scaled` 信息已丢失，按未缩放展示）。 */
export function restorePending(ref: DraftAttachmentRef): PendingAttachment {
  return {
    attachmentId: ref.attachmentId,
    name: ref.name ?? ref.attachmentId.slice(0, 18),
    width: ref.width,
    height: ref.height,
    scaled: false,
  }
}

export interface AddPendingResult {
  list: PendingAttachment[]
  /** 同一附件已经在待发列表里（内容寻址：同图会得到同一个 id）。 */
  duplicate: boolean
  /** 超出单条消息上限（本次没有加入）。 */
  overflow: boolean
}

/** 加入待发列表：去重（按 id）+ 上限（与命令契约同一常量）。 */
export function addPending(
  list: readonly PendingAttachment[],
  pending: PendingAttachment,
  max = MAX_PENDING_ATTACHMENTS,
): AddPendingResult {
  if (list.some((item) => item.attachmentId === pending.attachmentId)) {
    return { list: [...list], duplicate: true, overflow: false }
  }
  if (list.length >= max) return { list: [...list], duplicate: false, overflow: true }
  return { list: [...list, pending], duplicate: false, overflow: false }
}

/** 移除一条待发（按 id；不存在就原样返回），调用方负责回收 `previewUrl`。 */
export function removePending(list: readonly PendingAttachment[], attachmentId: string): PendingAttachment[] {
  return list.filter((item) => item.attachmentId !== attachmentId)
}

/** 上传失败 / 重复 / 超限的统一提示（不阻塞文本发送，只是提示）。 */
export function describeAttachmentIssue(issue: { duplicate?: boolean; overflow?: boolean }, max = MAX_PENDING_ATTACHMENTS): string {
  if (issue.overflow === true) return `一条消息最多 ${max} 张图片：这张没有加入待发列表`
  if (issue.duplicate === true) return '这张图片已经在待发列表里了'
  return ''
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
