import { markdownToCleanPlainText } from './clipboard.ts'
import type { AssistantTaskView } from '@personal/assistant-tasks/contract'
import type { ChatState, MessageView } from '../store/apply-frame.ts'
import type { ConversationRow } from './conversation-projection.ts'

export interface ReplyTarget {
  targetSeq: number
  targetText: string
  /** 只有摘要被裁剪时才额外保留完整原话，供悬停查看。 */
  fullText?: string
}

interface UserRun {
  targetSeq: number
  start: number
  end: number
}

interface Reply {
  seq: number
  kind: 'bg-task-result' | 'approval-card' | 'assistant'
}

const SYSTEM_SOURCES = new Set(['session-context-clear', 'compact-checkpoint', 'conversation-undo', 'scheduled-trigger'])

function userText(message: MessageView): string {
  const file = message.fileAttachments?.[0]
  const text = message.text.trim()
  // 纯文件输入落库时，收件箱会补一条占位文案。
  return file && (!text || text === '（发送了文件附件）') ? `附件：${file.name}` : text
}

function targetOf(targetSeq: number, raw: string): ReplyTarget | undefined {
  const fullText = raw.replace(/\s+/gu, ' ')
  if (!fullText) return undefined
  const limit = 120
  if (fullText.length > limit) {
    // 按字素截断，避免拆开表情、组合字符。
    if (typeof Intl.Segmenter === 'undefined') {
      const points = Array.from(fullText)
      if (points.length > limit) return { targetSeq, targetText: points.slice(0, limit).join('') + '…', fullText }
      return { targetSeq, targetText: fullText }
    }
    const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(fullText)
    let count = 0
    for (const { index } of segments) {
      if (count++ === limit) return { targetSeq, targetText: fullText.slice(0, index) + '…', fullText }
    }
  }
  return { targetSeq, targetText: fullText }
}

/** 消息和投影行均按持久事件顺序排列。只关联当前窗口内能双向定位的行。 */
export function deriveMessageThreading(
  chat: Pick<ChatState, 'messages' | 'backgroundTaskNotices'>,
  rows: readonly ConversationRow[],
  tasks: readonly Pick<AssistantTaskView, 'id' | 'source' | 'sourceTurn'>[] = [],
) {
  const originalBySeq = new Map<number, string>()
  const firstSeq = new Map<number, number>()
  const markFirst = (turn: number, seq: number) => {
    firstSeq.set(turn, Math.min(firstSeq.get(turn) ?? seq, seq))
  }
  for (const m of chat.messages) {
    if (m.seq !== undefined && m.status === 'settled' && (m.role === 'user' || m.role === 'assistant')) {
      originalBySeq.set(m.seq, m.text)
    }
    if (m.role === 'assistant' && m.status === 'settled' && m.turn !== undefined && m.seq !== undefined) {
      markFirst(m.turn, m.seq)
    }
  }

  const scheduled = new Set<string>()
  const taskTurns = new Map<string, number>()
  for (const task of tasks) {
    if (task.source === 'schedule') scheduled.add(task.id)
    if (task.sourceTurn !== null) taskTurns.set(task.id, task.sourceTurn)
  }
  for (const notice of chat.backgroundTaskNotices) {
    if (notice.source === 'schedule') scheduled.add(notice.taskId)
    if (notice.turn !== null && (notice.kind === 'dispatched' || !taskTurns.has(notice.taskId))) {
      taskTurns.set(notice.taskId, notice.turn)
    }
  }
  for (const notice of chat.backgroundTaskNotices) {
    if (notice.kind !== 'dispatched' || scheduled.has(notice.taskId)) continue
    const turn = notice.turn ?? taskTurns.get(notice.taskId)
    if (turn !== undefined) markFirst(turn, notice.seq)
  }

  // 按最早派活或落定的时间向前取连续原话。结果回流、插话和同轮后续回复不重新选锚点。
  const anchors = new Map<number, UserRun>()
  let cursor = 0
  for (const [turn, seq] of [...firstSeq].sort((a, b) => a[1] - b[1])) {
    let run: UserRun | undefined
    while (cursor < chat.messages.length) {
      const m = chat.messages[cursor]!
      if (m.seq !== undefined && m.seq >= seq) break
      const index = cursor++
      // 插入上一轮的后续助手消息会打断相邻关系，但不抹去本轮的原话。
      if (m.role !== 'user') continue
      if (m.seq === undefined || SYSTEM_SOURCES.has(m.sourceKind ?? '')) {
        run = undefined
        continue
      }
      const start: number = run?.end === index ? run.start : index
      run = { targetSeq: m.seq, start, end: cursor }
    }
    if (run) anchors.set(turn, run)
  }

  // 流式刷新时不为普通问答切分长文本，同一段原话只生成一次摘要。
  const targets = new Map<number, ReplyTarget>()
  const runOriginalBySeq = new Map<number, string>()
  const replyToByRowKey = new Map<string, ReplyTarget>()
  const repliesByUserSeq = new Map<number, Reply[]>()
  const visibleUsers = new Set<number>()
  let previousUser: number | undefined
  for (const row of rows) {
    if (row.kind !== 'message' && row.kind !== 'bg-task-result' && row.kind !== 'approval-card') continue
    const adjacent = previousUser
    previousUser = undefined
    let turn: number | undefined
    let reply: Reply
    if (row.kind === 'message') {
      const m = row.message
      if (m.role === 'user' && m.seq !== undefined) {
        previousUser = m.seq
        visibleUsers.add(m.seq)
      }
      if (m.role !== 'assistant' || m.status !== 'settled' || m.seq === undefined) continue
      turn = m.turn
      reply = { kind: 'assistant', seq: m.seq }
    } else {
      const taskId = row.kind === 'bg-task-result' ? row.notice.taskId : row.notice.ticket.taskId
      if (taskId === null || scheduled.has(taskId)) continue
      if (row.kind === 'bg-task-result' && row.notice.source === 'schedule') continue
      turn = (row.kind === 'bg-task-result' ? row.notice.turn : null) ?? taskTurns.get(taskId)
      reply = { kind: row.kind, seq: row.notice.seq }
    }
    const anchor = turn === undefined ? undefined : anchors.get(turn)
    if (!anchor || !visibleUsers.has(anchor.targetSeq)) continue
    if (reply.kind === 'assistant' && adjacent === anchor.targetSeq) continue
    let target = targets.get(anchor.targetSeq)
    if (!target) {
      const raw = chat.messages.slice(anchor.start, anchor.end).map(userText).filter(Boolean).join(' / ').trim()
      target = targetOf(anchor.targetSeq, raw)
      if (!target) continue
      // 合并原话的换行仅用于展示，引用锚点仍使用原有的单行摘要。
      if (raw !== (target.fullText ?? target.targetText)) runOriginalBySeq.set(anchor.targetSeq, raw)
      targets.set(anchor.targetSeq, target)
    }
    replyToByRowKey.set(row.key, target)
    const replies = repliesByUserSeq.get(target.targetSeq) ?? []
    replies.push(reply)
    repliesByUserSeq.set(target.targetSeq, replies)
  }
  return { replyToByRowKey, repliesByUserSeq, originalBySeq, runOriginalBySeq }
}

export function formatQuotePreview(raw: string): string {
  return markdownToCleanPlainText(raw, ' · ').replace(/\s+/gu, ' ').trim()
}

export function findTaskSourceSeq(
  task: Pick<AssistantTaskView, 'id' | 'sourceTurn'> & { prompt?: string; goal?: string },
  chat: Pick<ChatState, 'messages' | 'backgroundTaskNotices'>,
): number | undefined {
  const notices = chat.backgroundTaskNotices.filter(n => n.taskId === task.id)
  const dispatch = notices.find(n => n.kind === 'dispatched')
  const users = chat.messages.filter(m => m.role === 'user' && m.seq !== undefined && !SYSTEM_SOURCES.has(m.sourceKind ?? '')).reverse()
  const turn = task.sourceTurn ?? dispatch?.turn
  if (turn != null) {
    const exact = users.find(m => m.turn === turn)
    if (exact) return exact.seq
    // 旧消息没有轮号。以同轮最早的回复或派发为界，避免定位到后续插话。
    const reply = chat.messages.find(m => m.role === 'assistant' && m.turn === turn && m.seq !== undefined)
    const before = Math.min(reply?.seq ?? Infinity, dispatch?.seq ?? Infinity)
    if (Number.isFinite(before)) {
      const source = users.find(m => m.seq! < before && m.turn === undefined)
      if (source) return source.seq
    }
  } else if (dispatch) {
    const source = users.find(m => m.seq! < dispatch.seq)
    if (source) return source.seq
  }
  const notice = notices.find(n => n.kind === 'result') ?? dispatch
  if (notice) return notice.seq
  const prefix = (task.prompt ?? task.goal)?.trim().slice(0, 40)
  return prefix ? users.find(m => m.text.trim().startsWith(prefix))?.seq : undefined
}
