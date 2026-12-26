export const CLIPPING_CATEGORIES = ['文章', '教程', '攻略', '工具', '行业', '发票', '名片', '合同', '票据', '其他'] as const
export const CLIPPING_KINDS = ['web_clip', 'photo_archive'] as const
export type ClippingKind = typeof CLIPPING_KINDS[number]
export type ClippingCategory = typeof CLIPPING_CATEGORIES[number]

export const PHOTO_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'] as const
export type PhotoExtension = typeof PHOTO_EXTENSIONS[number]
export interface SessionImage {
  readonly bytes: Uint8Array
  readonly ext: PhotoExtension
  readonly sha256: string
  readonly attachmentId: string
  readonly mediaType: string
}

export interface ClippingInput {
  fields?: ReadonlyArray<{ readonly label: string; readonly value: string }>
  imageDrivePath?: string
  kind: ClippingKind
  title: string
  topicSummary: string
  category: ClippingCategory
  tags?: readonly string[]
  sourceUrl?: string
  sourceLabel?: string
  summary: string
  keyPoints: readonly string[]
  excerpt?: string
  beijingDate: string
}

export interface ClippingLocation {
  drivePath?: string
  sessionFileId?: string
}
export interface ClippingRecord extends Omit<ClippingInput, 'excerpt'>, ClippingLocation {
  id: string
  createdAt: number
}
export interface ClippingSearchOptions {
  tag?: string
  kind?: ClippingKind
  category?: ClippingCategory
  limit?: number
}
