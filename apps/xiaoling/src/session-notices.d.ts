import '@deepseek-ai/dsh-session'

// Presentation events attached to a conversation turn.
declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    'plugin:personal/memory-notice': {
      kind: 'recalled' | 'saved' | 'updated' | 'forgotten' | 'promoted'
      turn: number | null
      items: Array<{ id: string; content: string; category: string; pinned?: boolean; replacesId?: string }>
      createdAt: number
    }
    'plugin:personal/vision-proxy-notice': {
      turn: number
      imageCount: number
      createdAt: number
    }
  }
}
