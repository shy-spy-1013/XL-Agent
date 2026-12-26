export const USER_REACTION_RECORD_TYPE = 'plugin:personal/user-reaction'

export interface UserReactionPayload {
  userSeq: number
  userMessageId?: string
  emoji: string
  createdAt: number
}

// Unicode RGI 按完整序列匹配，包含肤色、国旗、ZWJ 组合，不把任意拼接的字符当成表情。
export function isReactionEmoji(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 32 || /^\p{Emoji_Component}$/u.test(value)) return false
  try {
    return new RegExp('^\\p{RGI_Emoji}$', 'v').test(value)
  } catch {
    // 不支持 Unicode 字符串属性的旧浏览器只显示单码点表情。
    return /^\p{Extended_Pictographic}\uFE0F?$/u.test(value)
  }
}

export function parseReactionJson(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length > 512) return null
  // 强制单字段，拒绝重复键、代码围栏、前后缀和第二段对象。
  if (!/^\s*\{\s*"emoji"\s*:\s*"(?:[^"\\]|\\u[\da-fA-F]{4})*"\s*\}\s*$/u.test(raw)) return null
  try {
    const { emoji } = JSON.parse(raw)
    return isReactionEmoji(emoji) ? emoji : null
  } catch {
    return null
  }
}

export function formatWeixinReplyWithReaction(text: string, emoji: string | null | undefined): string {
  const body = text.trim()
  if (!body || body === '本轮没有完成，请在网页查看。' || !isReactionEmoji(emoji) || body.startsWith(emoji)) return text
  return `${emoji} ${text}`
}
