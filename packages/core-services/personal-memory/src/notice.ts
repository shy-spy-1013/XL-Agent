import type { ExtractorTurn } from './extractor.ts'


export interface SessionEventLike {
  readonly seq?: unknown
  readonly type: string
  readonly data: unknown
  readonly time?: unknown
}

export type PersonalMemoryNoticeKind = 'recalled' | 'saved' | 'updated' | 'forgotten' | 'promoted'

export interface PersonalMemoryNoticeItem {
  readonly id: string
  readonly content: string
  readonly category: string
  readonly pinned?: boolean
  readonly replacesId?: string | null
}

export type PersonalMemoryTurnSource = 'current' | 'upcoming' | { readonly userSeq: number | null }

export const PERSONAL_MEMORY_NOTICE_RECORD_TYPE = 'plugin:personal/memory-notice' as const

export function personalMemoryTurnOfEvents(
  events: readonly SessionEventLike[],
  mode: 'current' | 'upcoming' = 'current',
): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type !== 'turn/start') continue
    const turn = Number((event.data as { turn?: unknown } | null)?.turn)
    if (!Number.isFinite(turn)) return null
    return mode === 'upcoming' ? turn + 1 : turn
  }
  return mode === 'upcoming' ? 1 : null
}

export function personalMemoryTurnOfUserSeqInEvents(
  events: readonly SessionEventLike[],
  userSeq: number | null,
): number | null {
  if (userSeq === null) return personalMemoryTurnOfEvents(events, 'current')
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (Number(event.seq) > userSeq) continue
    if (event.type !== 'turn/start') continue
    const turn = Number((event.data as { turn?: unknown } | null)?.turn)
    return Number.isFinite(turn) ? turn : null
  }
  return personalMemoryTurnOfEvents(events, 'current')
}

export interface PersonalMemoryNoticePayload {
  kind: PersonalMemoryNoticeKind
  turn: number | null
  items: Array<{
    id: string
    content: string
    category: string
    pinned?: boolean
    replacesId?: string
  }>
  createdAt: number
}

export function buildPersonalMemoryNoticePayload(input: {
  events: readonly SessionEventLike[]
  kind: PersonalMemoryNoticeKind
  items: readonly PersonalMemoryNoticeItem[]
  turnSource?: PersonalMemoryTurnSource
  now: number
}): PersonalMemoryNoticePayload {
  const turnSource = input.turnSource ?? 'current'
  const turn = typeof turnSource === 'object'
    ? personalMemoryTurnOfUserSeqInEvents(input.events, turnSource.userSeq)
    : personalMemoryTurnOfEvents(input.events, turnSource)
  return {
    kind: input.kind,
    turn,
    items: input.items.map((item) => ({
      id: item.id,
      content: item.content.slice(0, 300),
      category: item.category,
      ...(item.pinned === true ? { pinned: true } : {}),
      ...(typeof item.replacesId === 'string' && item.replacesId.length > 0 ? { replacesId: item.replacesId } : {}),
    })),
    createdAt: input.now,
  }
}

const UPLOADED_FILES_OPEN_PREFIX = '<uploaded_files_context'
const UPLOADED_FILES_CLOSE_TAG = '</uploaded_files_context>'
const LOCAL_TEXT_ATTACHMENT_HEADER = '【文本附件（本地读取后随消息发送；不是工具执行结果）】'
const IMAGE_TRANSCRIPTION_BLOCK_RE = /<image_transcription\b[^>]*>[\s\S]*?<\/image_transcription>/giu

function isUploadedFilesContextBlockText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.startsWith(UPLOADED_FILES_OPEN_PREFIX) && trimmed.endsWith(UPLOADED_FILES_CLOSE_TAG)
}

function isReplyQuoteContextBlockText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.startsWith('<reply_quote_context') && trimmed.endsWith('</reply_quote_context>')
}

function stripLocalTextAttachmentFooter(text: string): string {
  const withoutTranscription = text.replace(IMAGE_TRANSCRIPTION_BLOCK_RE, '')
  const markerIndex = withoutTranscription.indexOf(LOCAL_TEXT_ATTACHMENT_HEADER)
  if (markerIndex < 0) return withoutTranscription.trim()
  return withoutTranscription.slice(0, markerIndex).trim()
}

export function extractUserTurnsFromEvents(events: readonly SessionEventLike[]): ExtractorTurn[] {
  const turns: ExtractorTurn[] = []
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const data = event.data as { content?: unknown; source?: { kind?: unknown } } | null
    const kind = typeof data?.source?.kind === 'string' ? data.source.kind : undefined
    if (kind !== undefined && kind !== 'user') continue
    if (!Array.isArray(data?.content)) continue
    const rawText = data.content
      .filter((block, index): block is { type: 'text'; text: string } => (
        typeof block === 'object' && block !== null
        && (block as { type?: unknown }).type === 'text'
        && typeof (block as { text?: unknown }).text === 'string'
        && (index === 0 || (!isUploadedFilesContextBlockText(block.text) && !isReplyQuoteContextBlockText(block.text)))
      ))
      .map((block) => block.text)
      .join('\n')
      .trim()
    const text = stripLocalTextAttachmentFooter(rawText)
    if (text.length === 0) continue
    const at = Number(event.time)
    turns.push({ seq: Number(event.seq), text: text.slice(0, 2_000), ...(Number.isFinite(at) && at > 0 ? { at } : {}) })
  }
  return turns.slice(-30)
}
