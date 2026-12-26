import { extractUploadedFilesFromContent } from '../../../packages/core-services/document-reader/src/index.ts'
import { activeConstraintText, type AssistantSessionEpisode } from '../../../packages/bundles/assistant/src/episode-store.ts'

/**
 * 晓灵步骤 2（T3）：子助手轻行李包。
 *
 * 出门只带 4 件精简东西：① 关联话题卡（若有）；② 原对话可用附件清单（含 attachmentId，供 read_attachment 只读读取）；
 * ③ 原对话最近 3 轮用户/晓灵关键原话；④ 外部实时真相源优先于旧记忆与旧话题卡的约束。
 */

interface EventLike {
  readonly type: string
  readonly data?: unknown
}

export interface BuildWorkerBaggageInput {
  readonly sourceEvents: Iterable<EventLike>
  readonly episodes: readonly AssistantSessionEpisode[]
  readonly title: string
  readonly goal: string
  readonly requestedEpisodeId?: string | null
}

function clip(raw: string, max: number): string {
  const clean = raw.replace(/\r\n/gu, '\n').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max)}…`
}

function extractTextFromContent(content: unknown): string {
  if (!Array.isArray(content)) return ''
  return content
    .filter((item): item is { type: 'text'; text: string } => (
      typeof item === 'object'
      && item !== null
      && (item as { type?: unknown }).type === 'text'
      && typeof (item as { text?: unknown }).text === 'string'
    ))
    .map((item) => item.text)
    .join('\n')
    .trim()
}

export function buildWorkerBaggage(input: BuildWorkerBaggageInput): string {
  const sections: string[] = []

  // 1. 相关话题卡（优先精确匹配 episodeId 或活跃/挂起且关键词命中标题/目标的卡片，最多 3 条）
  const activeOrSuspended = input.episodes.filter(
    (ep) => ep.status === 'active' || ep.status === 'suspended',
  )
  const prioritized: AssistantSessionEpisode[] = []
  if (typeof input.requestedEpisodeId === 'string' && input.requestedEpisodeId.length > 0) {
    const exact = input.episodes.find((ep) => ep.id === input.requestedEpisodeId)
    if (exact !== undefined) prioritized.push(exact)
  }
  const needle = `${input.title} ${input.goal}`.toLowerCase()
  for (const ep of activeOrSuspended) {
    if (prioritized.some((item) => item.id === ep.id)) continue
    if (needle.includes(ep.headline.toLowerCase())) prioritized.push(ep)
  }
  for (const ep of activeOrSuspended) {
    if (prioritized.length >= 3) break
    if (prioritized.some((item) => item.id === ep.id)) continue
    prioritized.push(ep)
  }
  if (prioritized.length > 0) {
    const lines = prioritized.slice(0, 3).map(
      (ep) => {
        const constraints = activeConstraintText(ep)
        const note = ep.taskNote ? `\n  后台结论：${clip(ep.taskNote, 240)}` : ''
        return `- ${ep.headline}：${clip(ep.detail, 240)}${note}` + (constraints ? `\n  有效硬约束：${constraints}` : '')
      },
    )
    sections.push(['### 关联背景摘要', ...lines].join('\n'))
  }

  // 2. 原对话可用附件清单（子助手的 read_attachment 直接挂载原对话事件）
  const filesById = new Map<string, string>()
  const recentLines: string[] = []
  for (const event of input.sourceEvents) {
    if (event.type === 'user/message') {
      const data = event.data as { content?: unknown; source?: { kind?: unknown } } | null | undefined
      const kind = data?.source?.kind
      if (kind !== undefined && kind !== 'user') continue
      const { userText, files } = extractUploadedFilesFromContent(data?.content)
      for (const file of files) {
        if (!filesById.has(file.attachmentId)) {
          filesById.set(file.attachmentId, file.name)
        }
      }
      if (userText.length > 0) {
        recentLines.push(`用户：${clip(userText, 320)}`)
      }
    } else if (event.type === 'assistant/message') {
      const content = (event.data as { message?: { content?: unknown } } | null | undefined)?.message?.content
      const text = extractTextFromContent(content)
      if (text.length > 0) {
        recentLines.push(`晓灵：${clip(text, 320)}`)
      }
    }
    if (recentLines.length > 6) recentLines.shift()
  }

  if (filesById.size > 0) {
    const fileLines = [...filesById.entries()]
      .slice(-10)
      .map(([id, name]) => `- 《${name}》（attachmentId: ${id}，需要细读请调 read_attachment）`)
    sections.push(['### 原对话可用附件', ...fileLines].join('\n'))
  }

  // 3. 主对话最近 3 轮（约 6 条消息）关键原文
  if (recentLines.length > 0) {
    sections.push(['### 主对话近期原话（供理解语境，勿把无关闲聊写进结论）', ...recentLines].join('\n'))
  }

  return sections.join('\n\n')
}
