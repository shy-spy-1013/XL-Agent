import type { ChatState } from '../store/apply-frame.ts'
import type { OrbState } from './clay-orb.ts'

export function toolState(name: string): OrbState {
  if (name.startsWith('mail_')) return 'mail'
  if (['web_search', 'web_fetch', 'browse_web'].includes(name)) return 'web'
  if (name.startsWith('drive_') || ['manage_todo', 'manage_ledger', 'save_clipping', 'search_clippings', 'list_schedules'].includes(name)) return 'daily'
  return 'thinking'
}

export function latestHuman(chat: ChatState) {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const row = chat.messages[i]
    if (row.role === 'user' && (!row.sourceKind || row.sourceKind === 'user')) return row
  }
}

export function latestTurnStart(chat: ChatState) {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const row = chat.messages[i]
    if (row.role === 'user' && row.sourceKind !== 'session-context-clear' && row.sourceKind !== 'compact-checkpoint') return row
  }
}

export function activeTool(chat: ChatState): string {
  const running = chat.turnActive || chat.streaming !== null || chat.reasoningTurn !== null
    || chat.toolActivities.some(tool => tool.status === 'RUNNING')
  if (!running) return ''
  const seq = latestTurnStart(chat)?.seq ?? -1
  // 保持本轮最新具体工作态，同轮新工具顺畅接力，思考与整理答复时不回弹思考态。
  return chat.toolActivities.filter(tool => tool.seq > seq)
    .map(tool => chat.toolCalls[tool.callId]?.name ?? tool.name)
    .filter(name => toolState(name) !== 'thinking')
    .at(-1) ?? ''
}

const moods = [
  [/学习|阅读|看书|考试|复习|读书|论文/u, '📚', '我来理一理'],
  [/账单|记账|花费|预算|账本|开销/u, '🧾', '我来算一算'],
  [/出差|机票|行程|酒店|旅行/u, '✈️', '我来捋捋行程'],
  [/提醒|日程|会议|待办/u, '🗓️', '我来看看安排'],
  [/邮件|发信|收件|邮箱/u, '✉️', '我来看看'],
  [/写|草稿|总结|方案/u, '✍️', '让我想想怎么写'],
  [/累|难受|崩溃|焦虑/u, '🫂', '我在听'],
] as const

export function assistantWaitingMood(tool: string, text: string) {
  switch (toolState(tool)) {
    case 'mail': return { emoji: '✉️', text: '正在翻邮件' }
    case 'web': return { emoji: '🌐', text: '正在查网页' }
    case 'daily':
      if (tool === 'manage_ledger') return { emoji: '🧾', text: '正在核对账本' }
      if (tool.startsWith('drive_')) return { emoji: '📂', text: '正在查看网盘' }
      if (tool.includes('clipping')) return { emoji: '🔖', text: '正在整理剪藏' }
      return { emoji: '🗓️', text: '正在核对安排' }
  }
  const mood = moods.find(([pattern]) => pattern.test(text))
  return mood ? { emoji: mood[1], text: mood[2] } : { emoji: '💭', text: '正在思考' }
}
