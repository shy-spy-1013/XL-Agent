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
export interface SkillMailRunView {
  id: string
  skillId: string
  accountId: string
  accountEpoch: number
  uidValidity: string
  mailUid: number
  beijingDay: string
  stage: 'running' | 'filtered_llm' | 'silent' | 'notified' | 'failed'
  reason: string
  summary: string
  recordedWrites: SkillRecordedWrite[]
  createdAt: number
}
export type SkillMailScreenResult = { match: boolean; reason?: string }
export type SkillWorkerResult = (
  | { action: 'silent'; reason?: string; summary?: string }
  | { action: 'notify'; title: string; summary: string; bullets: string[] }
) & { recordedWrites?: SkillRecordedWrite[] }

export class SkillInputError extends Error {
  override name = 'SkillInputError'
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SkillInputError(message)
}
function field(value: unknown, label: string, limit: number) {
  check(typeof value === 'string' && value.trim(), '请填写' + label + '。')
  check(Array.from(value.trim()).length <= limit, label + '不能超过 ' + limit + ' 字。')
  return value.trim()
}
function words(value: unknown): string[] {
  if (value === undefined) return []
  check(Array.isArray(value) && value.every(w => typeof w === 'string'), '关键词、账户和能力请使用文字列表。')
  return [...new Set(value.map(w => w.trim()).filter(Boolean))]
}
function slugOf(name: string) {
  const ascii = name.toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')
  if (ascii && /^[\x00-\x7f]+$/u.test(name)) return ascii
  let hash = 0
  for (const c of name) hash = (Math.imul(31, hash) + c.codePointAt(0)!) >>> 0
  return (ascii || 'skill') + '-' + hash.toString(36)
}
export function normalizeSkill(input: PersonalSkillInput, friend = false) {
  const name = field(input?.name, '流程卡名称', 100)
  const slug = input.slug ?? slugOf(name)
  check(typeof slug === 'string' && /^[a-z0-9-]+$/u.test(slug) && slug !== 'list', '流程卡标识只能用小写字母、数字和短横线，不能用保留名 list。')
  const summary = field(input.summary, '简介', 200)
  const instructions = field(input.instructions, '流程正文', 8000)
  const triggerMode = input.triggerMode ?? 'manual'
  check(['manual','schedule','mail'].includes(triggerMode), '请选择手动、定时或新邮件触发。')
  const capabilities = words(input.capabilities).filter(c => SKILL_BASE_CAPABILITIES.some(base => base === c)
    || (!friend && /^mcp:[\w-]+$/u.test(c)))
  let mailFilter: MailTriggerFilter | null = null
  if (triggerMode === 'mail') {
    const f = input.mailFilter ?? {}
    const senderKeywords = words(f.senderKeywords)
    const subjectKeywords = words(f.subjectKeywords)
    check(senderKeywords.length || subjectKeywords.length, '邮件流程卡至少填写一个发件人或主题关键词。')
    const limit = Number(f.dailyLimit ?? 5)
    mailFilter = { senderKeywords, subjectKeywords,
      ...(f.accountIds === undefined ? {} : { accountIds: words(f.accountIds) }),
      ...(f.screeningPrompt ? { screeningPrompt: field(f.screeningPrompt, '筛查要求', 8000) } : {}),
      dailyLimit: Number.isFinite(limit) ? Math.max(1, Math.min(20, Math.trunc(limit))) : 5 }
  }
  check(input.enabled === undefined || typeof input.enabled === 'boolean', '请选择是否启用流程卡。')
  return { name, slug, summary, instructions, triggerMode, capabilities, mailFilter, enabled: input.enabled ?? true }
}

// 只接收声明式字段，不解析标签、锚点、合并键或任意 YAML 对象。
const allowed = ['name','slug','description','trigger','capabilities','mail_filter']
const filters = ['senderKeywords','subjectKeywords','accountIds','screeningPrompt','dailyLimit']
function scalar(text: string): unknown {
  if (text.startsWith('"') || text.startsWith('{') || text.startsWith('[')) {
    try { return JSON.parse(text) } catch {
      if (text.startsWith('[') && text.endsWith(']')) return text.slice(1, -1).split(',').map(s => scalar(s.trim()))
      throw new SkillInputError('流程卡头部的引号或列表格式不完整。')
    }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'")
  check(!/^[!&*]/u.test(text), '流程卡头部不支持脚本、标签或引用。')
  return text
}
function filterKey(key: string) {
  const normalized = key.replace(/_([a-z])/gu, (_, c: string) => c.toUpperCase())
  check(filters.includes(normalized), '邮件筛查中不能包含脚本、命令或未声明字段。')
  return normalized
}
export function parsePersonalSkillMarkdown(markdown: string): PersonalSkillInput {
  const match = /^\uFEFF?---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)([\s\S]*)$/u.exec(markdown.replace(/\r\n?/gu, '\n'))
  check(match, '请用两行 --- 包围流程卡头部，并在下方填写正文。')
  const meta: Record<string, unknown> = Object.create(null)
  let top = ''
  let list: unknown[] | undefined
  for (const line of match[1].split('\n')) {
    const text = line.trim()
    if (!text || text.startsWith('#')) continue
    check(!/(?:^|[{,\s-])["']?(?:scripts?|commands?|exec|entrypoint|shell|run|hooks?|code)["']?\s*:/iu.test(text),
      '流程卡不能包含脚本、命令或其他可执行字段。')
    if (text.startsWith('- ')) {
      check(list, '请检查流程卡列表的缩进。')
      list.push(scalar(text.slice(2).trim()))
      continue
    }
    const pair = /^([\w-]+):\s*(.*)$/u.exec(text)
    check(pair, '流程卡头部仅支持声明式字段，请检查格式。')
    const nested = /^\s/u.test(line)
    check(!nested || top === 'mail_filter', '请检查流程卡头部的缩进。')
    const key = nested ? filterKey(pair[1]) : pair[1]
    if (!nested) {
      check(allowed.includes(key), '流程卡头部含未声明字段，不能导入脚本或命令。')
      top = key
    }
    const dest = nested ? meta.mail_filter as Record<string, unknown> : meta
    check(!Object.hasOwn(dest, key), '流程卡头部有重复字段。')
    list = undefined
    if (key === 'mail_filter') {
      const filter = pair[2] ? scalar(pair[2]) : {}
      check(filter && typeof filter === 'object' && !Array.isArray(filter), '请检查邮件筛查格式。')
      dest[key] = Object.fromEntries(Object.entries(filter).map(([k,v]) => [filterKey(k), v]))
    } else if (!pair[2]) dest[key] = list = []
    else dest[key] = scalar(pair[2])
  }
  return normalizeSkill({ name: meta.name as string, slug: meta.slug as string, summary: meta.description as string,
    triggerMode: meta.trigger as PersonalSkillTriggerMode, instructions: match[2],
    capabilities: meta.capabilities as string[], mailFilter: meta.mail_filter as MailTriggerFilter })
}
export function serializePersonalSkillMarkdown(input: PersonalSkillInput) {
  const skill = normalizeSkill(input)
  const json = JSON.stringify
  return ['---', 'name: ' + json(skill.name), 'slug: ' + skill.slug, 'description: ' + json(skill.summary),
    'trigger: ' + skill.triggerMode, 'capabilities: ' + json(skill.capabilities),
    ...(skill.mailFilter ? ['mail_filter: ' + json(skill.mailFilter)] : []), '---', '', skill.instructions, ''].join('\n')
}
export const STARTER_SKILL_TEMPLATES: PersonalSkillInput[] = [
  { slug: 'weekly-expense-review', name: '每周花销复盘', triggerMode: 'schedule', capabilities: ['daily'],
    summary: '按类别汇总最近一周支出，与前一周比较。', instructions: '按北京时间分别查过去两个完整周的账本。比较支出总额和变化最大的三类，列出可调整的一笔消费。缺数据时说明范围。' },
  { slug: 'bill-invoice-mail-screen', name: '账单与发票邮件筛查', triggerMode: 'mail', capabilities: ['mail-steward','daily'],
    mailFilter: { senderKeywords: [], subjectKeywords: ['账单','发票','invoice'], dailyLimit: 5, screeningPrompt: '只保留真实账单或开票通知，排除营销。' },
    summary: '提取账单金额和截止日期，提醒待处理事项。', instructions: '核实发件人、账单周期、金额及到期日。排除营销。查询待办查重，仅为明确未支付且有截止日的账单新增待办，不自动付款。' },
  { slug: 'trip-prep-checklist', name: '出行前准备清单', triggerMode: 'manual', capabilities: ['daily','calendar'],
    summary: '结合日程和已有待办，整理行前准备。', instructions: '查近期行程与待办，核对交通、住宿、证件和出发时间。按时间列出缺项，标注需要本人确认的事项。' },
]

export function parseSkillWorkerResult(raw: string): SkillWorkerResult {
  const safe = (v: unknown): v is string => typeof v === 'string' && !!v.trim()
    && !/[{}]|\b[\da-f]{8}-[\da-f-]{27,}|\b(?:uid|[a-z]+_?id)\s*[:=]|\b(?:skill|run|task|mail|todo|ledger|evt|cal|apr|write)_[\w-]+/iu.test(v)
  try {
    const value = JSON.parse(raw)
    if (value.action === 'silent' && safe(value.reason)) return { action: 'silent', reason: value.reason.slice(0, 300) }
    if (value.action === 'notify' && safe(value.title) && safe(value.summary)
      && Array.isArray(value.bullets) && value.bullets.every(safe)) {
      return { action: 'notify', title: value.title.slice(0, 100), summary: value.summary.slice(0, 1000),
        bullets: value.bullets.slice(0, 12).map((s: string) => s.slice(0, 300)) }
    }
  } catch { /* 不回显模型原文 */ }
  return { action: 'notify', title: '流程卡执行提示', summary: '未能整理出完整结果，请查看运行记录并核对新增项目。', bullets: [] }
}
