export const sources = ['chat', 'clippings', 'memory', 'daily', 'watches', 'files', 'calendar', 'skills'] as const
type Kind = typeof sources[number]
export type SearchInput = { query: string; scopes?: Kind[]; includeCalendar?: boolean; includeSkills?: boolean; limit?: number }
export type SearchHit = { kind: Kind; id: string; title: string; snippet: string; timestamp: number; locator: Record<string, string | number> }

export interface ShareTokenPort {
  get(): { endpoint: string; configured: boolean }
  rotate(): { endpoint: string; token: string }
  revoke(): { endpoint: string; configured: boolean }
}
