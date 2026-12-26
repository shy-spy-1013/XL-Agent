import type { SessionEvent } from '@deepseek-ai/dsh-session'

/**
 * 会话事件 → 可检索文本。
 *
 * 只抽**模型可见的消息正文**（任务卡 §I）：`user/message` 的 `data.content`、
 * `assistant/message` 的 `data.message.content`，取其中的 text 块。
 * 其他块（reasoning/image/tool）不进倒排——检索要的是「说过什么」，不是内部结构。
 */
export function blocksText(blocks: unknown): string {
  if (!Array.isArray(blocks)) return ''
  const parts: string[] = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    const record = block as { type?: unknown; text?: unknown }
    if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text)
  }
  return parts.join('\n')
}

/**
 * 一条事件的检索文本；不是消息类事件时返回 undefined（不进倒排）。
 * @param event - 会话日志里的一条已提交事件。
 * @returns 正文文本，或 undefined（该事件不参与检索）。
 */
export function extractSearchableText(event: SessionEvent): string | undefined {
  if (event.type === 'user/message') {
    const data = event.data as unknown as { content?: unknown }
    return blocksText(data.content)
  }
  if (event.type === 'assistant/message') {
    const data = event.data as unknown as { message?: { content?: unknown } }
    return blocksText(data.message?.content)
  }
  return undefined
}

/** 把一段文本压成单行片段（CLI 输出用；过长截断）。 */
export function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max - 1)}…`
}
