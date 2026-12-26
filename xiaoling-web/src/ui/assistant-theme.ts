
export type AssistantTheme = 'light' | 'dark'

export const ASSISTANT_THEME_STORAGE_KEY = 'personal.assistant.theme'

export function parseAssistantTheme(raw: string | null | undefined): AssistantTheme {
  return raw === 'dark' ? 'dark' : 'light'
}

export function readAssistantTheme(): AssistantTheme {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return 'light'
    return parseAssistantTheme(window.localStorage.getItem(ASSISTANT_THEME_STORAGE_KEY))
  } catch {
    return 'light'
  }
}

export function writeAssistantTheme(theme: AssistantTheme): void {
  if (typeof document !== 'undefined') {
    const color = theme === 'dark' ? '#111112' : '#FAF9F5'
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color)
    document.body.style.backgroundColor = color
  }
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return
    window.localStorage.setItem(ASSISTANT_THEME_STORAGE_KEY, theme)
  } catch {
    // 隐私模式或存储配额满时保持本次会话切换有效，不打断用户使用。
  }
}

export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 11) return '早上好，想聊点什么？'
  if (hour >= 11 && hour < 14) return '中午好，想聊点什么？'
  if (hour >= 14 && hour < 18) return '下午好，想聊点什么？'
  return '晚上好，想聊点什么？'
}
