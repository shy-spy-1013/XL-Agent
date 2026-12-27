export type PersonalSkillTriggerMode = 'manual' | 'schedule' | 'mail'
export const SKILL_BASE_CAPABILITIES = ['daily','clippings','schedule','watches','mail-steward','cloud-drive','calendar','browser','files'] as const
export interface MailTriggerFilter {
  accountIds?: string[]
  senderKeywords: string[]
  subjectKeywords: string[]
  screeningPrompt?: string
  dailyLimit: number
}
export interface PersonalSkillInput {
  id?: string
  slug?: string
  name: string
  summary: string
  instructions: string
  capabilities?: string[]
  triggerMode?: PersonalSkillTriggerMode
  mailFilter?: Partial<MailTriggerFilter> | null
  enabled?: boolean
}
export interface PersonalSkillView extends Required<PersonalSkillInput> {
  mailFilter: MailTriggerFilter | null
  linkedScheduleId: string | null
  linkedScheduleOwned?: boolean
  version: number
  createdAt: number
  updatedAt: number
  lastRunAt: number | null
  lastRunStatus: PersonalSkillRunView['status'] | null
  lastRunSummary: string | null
}
export const ASSISTANT_SKILL_NOTICE_RECORD_TYPE = 'plugin:personal/skill-notice'
export type SkillRecordedWrite = {
  writeId: string
  kind: 'todo' | 'ledger' | 'calendar'
  targetId: string
  label: string
  undone?: boolean
  expectedVersion?: number
  snapshot?: Record<string, unknown>
  undoState?: 'idle' | 'undoing' | 'undone' | 'conflict' | 'missing'
  undoConflict?: { message: string; diffs: Array<{ field: string; before: string; after: string }> }
  undoUpdatedAt?: number
  undoNote?: string
}
export interface SkillNoticePayload {
  kind: 'created' | 'updated' | 'executed'
  skillId?: string
  slug?: string
  name: string
  triggerMode: PersonalSkillTriggerMode
  summary: string
  bullets?: string[]
  recordedWrites?: SkillRecordedWrite[]
  runId?: string
  turn: number | null
  createdAt: number
}
export interface PersonalSkillRunView {
  id: string
  skillId: string
  triggerSource: PersonalSkillTriggerMode
  status: 'silent' | 'notified' | 'failed' | 'skipped'
  summary: string
  bullets: string[]
  recordedWrites: SkillRecordedWrite[]
  mailUid: number | null
  createdAt: number
}

// 只用于在保存前提示同标识冲突。最终标识仍由服务端生成。
export function slugOf(name: string) {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')
  if (ascii && /^[\x00-\x7f]+$/u.test(name)) return ascii
  let hash = 0
  for (const c of name) hash = (Math.imul(31, hash) + c.codePointAt(0)!) >>> 0
  return (ascii || 'skill') + '-' + hash.toString(36)
}
// 导入时只预检可执行字段和标识，完整声明语法及能力过滤由 ImportMarkdown 统一执行。
export function inspectMarkdown(text: string) {
  const head = /^\uFEFF?---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/u.exec(text.replace(/\r\n?/gu,'\n'))?.[1]
  if (!head) return { error: '请用两行 --- 包围流程卡头部，并在下方填写正文。' }
  const meta: Record<string,string> = {}
  for (const line of head.split('\n')) {
    if (line.trimStart().startsWith('#')) continue
    if (/(?:^|[{,\s-])["']?(?:scripts?|commands?|exec|entrypoint|shell|run|hooks?|code)["']?\s*:/iu.test(line))
      return { error: '流程卡不能包含脚本、命令或其他可执行字段。' }
    const pair = /^(name|slug):\s*(.*)$/u.exec(line)
    if (!pair) continue
    const value = pair[2].trim()
    try {
      meta[pair[1]] = value.startsWith('"') ? JSON.parse(value)
        : value.startsWith("'") && value.endsWith("'") ? value.slice(1,-1).replaceAll("''","'") : value
    } catch { return { error: '请检查名称和标识的引号。' } }
  }
  if (typeof meta.name !== 'string' || !meta.name.trim()) return { error: '请在文件头部填写流程卡名称。' }
  return { slug: meta.slug ?? slugOf(meta.name.trim()) }
}
