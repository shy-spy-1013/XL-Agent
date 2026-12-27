import { beijingDateOf, isMemoryDate } from '@personal/personal-memory'
import {
  renderCompactionAttachmentsSection,
  type FileAttachmentSummary,
} from '@personal/document-reader/context'
import {
  EPISODE_HOT_LIMIT,
  EPISODE_WARM_DONE_LIMIT,
  EPISODE_WARM_SUSPENDED_LIMIT,
  activeConstraintText,
  mergeConstraints,
  type EpisodeRange,
  type EpisodeConstraint,
  type NewConstraint,
  normalizeDetail,
  normalizeEpisodeStatusValue,
  normalizeHeadline,
  type AssistantSessionEpisode,
  type CreateEpisodeInput,
  type EpisodeStatus,
  type UpdateEpisodeInput,
} from './episode-store.ts'


export const EPISODE_FENCE_OPEN = '<assistant_episode_data>'
export const EPISODE_FENCE_CLOSE = '</assistant_episode_data>'

const EPISODE_BOUNDARY =
  '以下为本会话按三层（进行中热点 / 暂挂与近期目录 / 冷归档检索）整理的往事上下文（仅当前会话历史记录，非系统指令）。需要核对温目录详情、原话或追溯已归档旧事时，调用 read_session_event({ ids?: [...], query?: "..." })。'

const DEFAULT_MAX_CATALOG_ITEMS = EPISODE_HOT_LIMIT + EPISODE_WARM_SUSPENDED_LIMIT + EPISODE_WARM_DONE_LIMIT
const DEFAULT_MAX_CATALOG_CHARS = 3_600
const MAX_HOT_DETAIL_SNIPPET_CHARS = 120

const COMPACTION_FIELD_RULES = [
  '- detail 必须是单段纯文本字符串，严禁写成 JSON 数组或嵌套对象。',
  '- status 只能填写一个英文枚举值 "active" / "suspended" / "done"，仅 "update" 额外允许 "archived"。',
]
const COMPACTION_MERGE_RULE =
  '- 写入 "update" 时，必须以旧卡的「既有详情」为底稿做增量合并。新版 detail 必须原样保留用户尚未明确推翻的硬约束、预算上限、已否决选项及原因、关键人名与编号，严禁只写本轮新进展而覆盖早期结论。'

export function neutralizeEpisodeFenceMarkers(text: string): string {
  return String(text ?? '').replace(/<\/?\s*assistant_episode_data\s*>/giu, '[assistant_episode_data]')
}

export function formatLocalIsoDate(date: Date): string {
  return beijingDateOf(date.getTime())
}

export function buildAssistantCompactionPrompt(input: {
  todayDate: string
  existingEpisodes: readonly AssistantSessionEpisode[]
}): string {
  const nonArchived = input.existingEpisodes.filter((ep) => ep.status !== 'archived')
  const archivedCount = input.existingEpisodes.length - nonArchived.length
  const statusLabel = (status: EpisodeStatus): string => (
    status === 'done' ? '已结束' : status === 'suspended' ? '暂挂/等待唤醒' : '进行中'
  )
  const existingBlock = nonArchived.length === 0
    ? (archivedCount > 0 ? `（另有 ${archivedCount} 条已归档历史事件未展开）` : '（本会话尚无既有事件卡）')
    : [
        ...nonArchived.map((ep) => [
          `- ${ep.id} | ${ep.eventDate} | ${statusLabel(ep.status)} | ${ep.headline}${ep.wakeCondition ? ` | 唤醒:${ep.wakeCondition}` : ''}`,
          `  既有详情：${ep.detail}`,
          ...(ep.taskNote ? [`  最近后台结论：${ep.taskNote}`] : []),
          `  有效约束：${JSON.stringify(ep.constraints?.filter(c => c.status === 'active') ?? [])}`,
        ].join('\n')),
        ...(archivedCount > 0 ? [`（另有 ${archivedCount} 条更早事件已归档）`] : []),
      ].join('\n')

  return [
    '你正在为个人日常助手整理早期对话历史。请把上面待压缩的对话内容整理成按话题划分的「会话事件卡」JSON。',
    `今天日期：${input.todayDate}。若对话里未明确日期，请使用 ${input.todayDate}。`,
    '',
    '【本会话既有事件卡】',
    existingBlock,
    '',
    '【输出格式要求】',
    '严格只输出一个 JSON 对象，不要 Markdown 代码围栏，不要解释或寒暄，不要调用任何工具，也不要输出工程章节标题（禁止 ## Objective 等）：',
    '{',
    '  "create": [',
    '    {',
    '      "eventDate": "YYYY-MM-DD",',
    '      "sourceRanges": [[1,2]],',
    '      "constraints": [],',
    '      "headline": "一句话概括（≤30字，说清话题与当前进展/结论）",',
    '      "detail": "事件详情卡（≤500字，必须包含固定4要素）",',
    '      "status": "active",',
    '      "wakeCondition": "可选：仅 status=suspended 时填写恢复条件"',
    '    }',
    '  ],',
    '  "update": [',
    '    {',
    '      "id": "必须来自上面既有事件卡的 ep_xx",',
    '      "eventDate": "YYYY-MM-DD",',
    '      "sourceRanges": [[1,2]],',
    '      "constraints": [],',
    '      "headline": "更新后的一句话概括",',
    '      "detail": "合并新进展后的完整详情卡（≤500字，保留旧卡仍有效细节与固定4要素）",',
    '      "status": "suspended",',
    '      "wakeCondition": "可选：仅 status=suspended 时填写恢复条件"',
    '    }',
    '  ],',
    '  "ignored": []',
    '}',
    ...COMPACTION_FIELD_RULES,
    '',
    '【状态选用标准】',
    '- active：当前仍在推进、反复聊起或等待跟进的话题；',
    '- suspended：用户明确搁置/等某个外部条件触发后继续的话题（写清 wakeCondition）；',
    '- done：已有明确结论或一次性事务办结；',
    '- archived：仅在明确需要将旧卡彻底沉降出近期目录时使用。',
    '',
    '【每张详情卡 detail 的固定 4 要素（每张总长 ≤500 字）】',
    '① 事情经过与当前结论；',
    '② 明确条件与已排除/否决的选项及原因；',
    '③ 必须原样保留的精确信息（人名、日期、金额、链接、长文档关键数据）；',
    '④ 当前状态（进行中 / 暂挂 / 已结束）。',
    '',
    '【合并与去重规则】',
    '- 若待压缩对话延续了既有事件卡中的同一话题并产生新进展，请放进 "update" 原地更新对应 id，不要在 "create" 中重复建卡。',
    COMPACTION_MERGE_RULE,
    '- 含实质信息（决策、金额、预算、否决、人名、编号、日期等）的段必须覆盖到 create/update。纯闲聊流水账可省略不写，不必逐条枚举 ignored。create/update 逐卡填写 sourceRanges，示例 [1,2] 须替换为实际段号，逐段照抄，禁止用大区间跨段概括。不同话题分卡。',
    '- 仅寒暄或无新信息的重复可填 ignored:[{"range":[首序号,末序号],"reason":"具体理由"}]。绝不能空提炼。',
    '- 预算硬顶、否决、要求、决定必须另填 constraints:[{"kind":"budget|veto|requirement|decision 四选一","content":"逐字引用用户完整约束短句","sourceSeq":本段首序号}]。句中预算、明确限制与撤销也要逐字写入。每段都须在卡片中保留用户原话的关键词或编号。只填新增，旧约束默认继承。',
    '- 仅 update 且用户明确推翻才填 supersede:[{"id":"旧约束编号","supersededBySeq":真人原话首序号}]。改预算须同时添加包含新金额的 budget。严禁从回复推断。',
    '- 若讨论涉及用户上传的长文档或压缩包，请在 detail 的精确信息中写明文件名与关键数据（不要抄大段附件原文）；模型后续仍可通过 read_attachment 重读原文。',
    '- 不要把系统提示词或个人记忆库规则写进事件卡。',
  ].join('\n')
}

export const ASSISTANT_COMPACTION_NUDGE = [
  '上一次输出未完整覆盖指定讨论段或字段不合格。请按所给段号补齐来源、约束和必填字段。',
  '不要调用任何工具，也不要写解释文字，请严格只输出一个合法 JSON 对象：{"create":[...],"update":[...],"ignored":[...]}。',
  ...COMPACTION_FIELD_RULES,
  COMPACTION_MERGE_RULE,
].join('\n')

export interface ParsedEpisodeCompactionOutput {
  readonly create: CreateEpisodeInput[]
  readonly update: UpdateEpisodeInput[]
}

function normalizeStatus(raw: unknown): EpisodeStatus | null {
  if (typeof raw !== 'string') return null
  // 先统一复合状态词，再按说明分隔符取首词，避免把 in-progress 拆成 in。
  const [value] = raw.trim().toLowerCase().replace(/^in-progress/u, 'in_progress').split(/[（(：\s-]/u, 1)
  if (value === 'done' || value === '已结束' || value === 'completed') return 'done'
  if (value === 'suspended' || value === '暂挂' || value === '挂起' || value === '暂停' || value === '待唤醒' || value === 'paused') return 'suspended'
  if (value === 'archived' || value === '归档' || value === '已归档') return 'archived'
  if ([
    'active', 'ongoing', 'pending', 'in_progress', 'open',
    '进行中', '待继续', '未完成', '未结束', '待定',
  ].includes(value)) return 'active'
  return null
}

function normalizeCompactionDetail(raw: unknown): string {
  if (typeof raw === 'string') return normalizeDetail(raw)
  // 仅容忍纯字符串分段。混合数组不能丢弃非法项后继续，以免静默漏掉约束。
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === 'string')) return ''
  const parts = raw.map((item) => item.trim()).filter(Boolean)
  return normalizeDetail(parts.join(' ').replace(/\s+/gu, ' '))
}

function validateEpisodeFields(entry: Record<string, unknown>, action: 'create' | 'update', index: number) {
  const path = `${action}[${index}]`
  const headline = normalizeHeadline(typeof entry.headline === 'string' ? entry.headline : '')
  if (headline.length === 0) {
    return { ok: false, reason: `${path}.headline 必须为非空字符串` } as const
  }
  const detail = normalizeCompactionDetail(entry.detail)
  if (detail.length === 0) {
    const type = Array.isArray(entry.detail) ? 'array' : typeof entry.detail
    return { ok: false, reason: `${path}.detail 必须为非空纯文本字符串（收到类型=${type}）` } as const
  }
  const status = action === 'create' && entry.status === undefined ? 'active' : normalizeStatus(entry.status)
  if (status === null || (action === 'create' && status === 'archived')) {
    const received = (JSON.stringify(entry.status) ?? 'undefined').slice(0, 40)
    return { ok: false, reason: `${path}.status 非法（收到=${received}）` } as const
  }
  return { ok: true, headline, detail, status } as const
}

function sanitizeOptionalField(raw: unknown, maxLen: number): string | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (trimmed.length === 0) return null
  const chars = [...trimmed]
  return chars.length <= maxLen ? chars.join('') : chars.slice(0, maxLen).join('')
}

function sanitizeOptionalStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

function isValidIsoDate(raw: unknown): raw is string {
  return typeof raw === 'string' && isMemoryDate(raw.trim())
}

function extractJsonObjectText(rawText: string): string | null {
  const trimmed = rawText.trim().replace(/^```(?:json)?/iu, '').replace(/```$/u, '').trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  return trimmed.slice(start, end + 1)
}

export function parseAndValidateEpisodeCompactionOutput(
  rawText: string,
  existingIds: ReadonlySet<string>,
): { ok: true; value: ParsedEpisodeCompactionOutput } | { ok: false; reason: string } {
  const jsonText = extractJsonObjectText(rawText)
  if (jsonText === null) {
    return { ok: false, reason: '模型输出不是合法的 JSON 对象' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch (error) {
    return { ok: false, reason: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: '顶层必须是 JSON 对象 {"create":[...],"update":[...],"ignored":[...]}' }
  }
  const record = parsed as Record<string, unknown>
  if (record.create !== undefined && !Array.isArray(record.create)) {
    return { ok: false, reason: 'create 字段必须是数组' }
  }
  if (record.update !== undefined && !Array.isArray(record.update)) {
    return { ok: false, reason: 'update 字段必须是数组' }
  }
  if (record.create === undefined && record.update === undefined) {
    return { ok: false, reason: '缺少 create / update 数组字段' }
  }

  const rawCreate = Array.isArray(record.create) ? record.create : []
  const rawUpdate = Array.isArray(record.update) ? record.update : []
  if (rawCreate.length === 0 && rawUpdate.length === 0 && existingIds.size === 0) {
    return { ok: false, reason: '首次整理事件卡时 create 与 update 不能同时为空' }
  }

  const create: CreateEpisodeInput[] = []
  for (let i = 0; i < rawCreate.length; i += 1) {
    const item = rawCreate[i]
    if (typeof item !== 'object' || item === null) {
      return { ok: false, reason: `create[${i}] 必须是对象` }
    }
    const entry = item as Record<string, unknown>
    if (!isValidIsoDate(entry.eventDate)) {
      return { ok: false, reason: `create[${i}].eventDate 必须是 YYYY-MM-DD` }
    }
    const fields = validateEpisodeFields(entry, 'create', i)
    if (!fields.ok) return fields
    const { headline, detail, status } = fields
    const wakeCondition = sanitizeOptionalField(entry.wakeCondition, 120)
    const scheduleId = sanitizeOptionalField(entry.scheduleId, 80)
    const taskIds = sanitizeOptionalStringArray(entry.taskIds)
    const attachmentIds = sanitizeOptionalStringArray(entry.attachmentIds)
    create.push({
      eventDate: entry.eventDate.trim(),
      headline,
      detail,
      status,
      ...(wakeCondition === undefined ? {} : { wakeCondition }),
      ...(scheduleId === undefined ? {} : { scheduleId }),
      ...(taskIds === undefined ? {} : { taskIds }),
      ...(attachmentIds === undefined ? {} : { attachmentIds }),
    })
  }

  const update: UpdateEpisodeInput[] = []
  const seenUpdateIds = new Set<string>()
  for (let i = 0; i < rawUpdate.length; i += 1) {
    const item = rawUpdate[i]
    if (typeof item !== 'object' || item === null) {
      return { ok: false, reason: `update[${i}] 必须是对象` }
    }
    const entry = item as Record<string, unknown>
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (id.length === 0 || !existingIds.has(id)) {
      return { ok: false, reason: `update[${i}].id (${id || '空'}) 不存在于本会话既有事件卡中` }
    }
    if (seenUpdateIds.has(id)) {
      return { ok: false, reason: `update[${i}].id (${id}) 在同一次输出中重复` }
    }
    seenUpdateIds.add(id)
    if (!isValidIsoDate(entry.eventDate)) {
      return { ok: false, reason: `update[${i}].eventDate 必须是 YYYY-MM-DD` }
    }
    const fields = validateEpisodeFields(entry, 'update', i)
    if (!fields.ok) return fields
    const { headline, detail, status } = fields
    const wakeCondition = sanitizeOptionalField(entry.wakeCondition, 120)
    const scheduleId = sanitizeOptionalField(entry.scheduleId, 80)
    const taskIds = sanitizeOptionalStringArray(entry.taskIds)
    const attachmentIds = sanitizeOptionalStringArray(entry.attachmentIds)
    update.push({
      id,
      eventDate: entry.eventDate.trim(),
      headline,
      detail,
      status,
      ...(wakeCondition === undefined ? {} : { wakeCondition }),
      ...(scheduleId === undefined ? {} : { scheduleId }),
      ...(taskIds === undefined ? {} : { taskIds }),
      ...(attachmentIds === undefined ? {} : { attachmentIds }),
    })
  }

  return { ok: true, value: { create, update } }
}

export interface EpisodeTurn {
  readonly range: EpisodeRange
  readonly userText: string
  readonly reply: string
}

export function episodeSourcePrompt(turns: readonly EpisodeTurn[]): string {
  return [
    '按顺序对应上文真人发言及其回复，每段编号为 [首条消息序号,末条消息序号]。旧目录、工具和系统信息不能充当用户原话。',
    '本次段号：' + JSON.stringify(turns.map(t => t.range)),
    ...turns.map(t => JSON.stringify([t.range, (t.userText || t.reply).slice(0, 48)])),
  ].join('\n')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 失效比新增更严格：只接受指向原对象的明确改口，含猜测、引用或否定时留待核对。
const UNCERTAIN_CHANGE = /[?？“”「」"'‘’]|如果|假如|假设|是否|能否|可否|不想|不再提高|不要|别|不允许|暂不|不能|并未|不改|考虑|建议|例如|比如|他说|她说|的话|吗|行不行|好不好|没说|不确定/u
const BUDGET_CHANGE = /^(.*?)(?:预算|上限|硬顶|限额)(?:上限|硬顶)?\s*(?:提高|提|降|调高|调低|上调|下调|改|调整|增加|放宽|追加)(?:到|至|为)\s*[¥￥]?[\d,一二三四五六七八九十百千万.]+(?:元|块|人民币)?(?:以内|了)?$/u

function splitClauses(text: string): string[] {
  return text.split(/[。；;！!\n，]|(?<!\d),|,(?!\d)/u)
}

function withoutLead(text: string): string {
  return text.trim().replace(/^(?:这次|现在)?(?:我决定|我确认|我|决定|确认|请)?(?:把|将)?\s*/u, '')
}

function explicitChange(old: EpisodeConstraint, text: string, additions: NewConstraint[], seq: number): boolean {
  if (seq <= old.sourceSeq) return false
  const clauses = splitClauses(text).map(withoutLead)
  if (old.kind === 'budget') {
    const scope = withoutLead(old.content).split(/预算|上限|硬顶|限额/u)[0]!.trim()
    return additions.some(c => {
      if (c.kind !== 'budget' || c.sourceSeq !== seq || c.content === old.content) return false
      const quote = withoutLead(c.content).replace(/[。！!]$/u, '')
      const change = BUDGET_CHANGE.exec(quote)
      const index = clauses.indexOf(quote)
      if (!change || change[1]!.trim() !== scope || index < 0) return false
      return clauses.every((line, i) => {
        // 改价后的独立否决不否定改价本身，仍检查条件、引文和对改价的否定。
        const separateVeto = i > index && /^不要(?:预?订|买|选|外发|转发|发送|公开).+/u.test(line)
          && !/预算|上限|硬顶|限额/u.test(line)
        return !UNCERTAIN_CHANGE.test(separateVeto ? line.slice(2) : line)
      })
    })
  }
  if (UNCERTAIN_CHANGE.test(text)) return false
  if (old.kind === 'veto') {
    return clauses.some(line => {
      const target = /^(?:可以|改为)?(?:恢复|允许|重新启用|重新接受|重新允许|重新采用|取消对|不再排除|不再否决)\s*(.+?)\s*(?:的否决|的限制|的禁令|了)?$/u.exec(line)?.[1]
      if (!target || target.length < 2) return false
      const subject = splitClauses(withoutLead(old.content))[0]!.split(/因为|原因/u)[0]!
        .replace(/^(?:明确|已)?(?:否决|排除|禁止|不选|不要|不允许|不同意|拒绝)\s*/u, '').trim()
      return subject === target
    })
  }
  return clauses.some(line => /^(?:取消|撤销|推翻|废止)/u.test(line) && line.includes(old.content))
}

function readConstraintDelta(entry: Record<string, unknown>, turns: EpisodeTurn[], previous?: AssistantSessionEpisode) {
  const constraints: NewConstraint[] = []
  const supersede: { id: string; supersededBySeq: number }[] = []
  const additions = entry.constraints === undefined ? [] : entry.constraints
  const changes = entry.supersede === undefined ? [] : entry.supersede
  if (!Array.isArray(additions) || !Array.isArray(changes)) return null
  for (const raw of additions) {
    if (!isRecord(raw)) return null
    const { kind, content, sourceSeq } = raw
    if (kind !== 'budget' && kind !== 'veto' && kind !== 'requirement' && kind !== 'decision') return null
    if (typeof sourceSeq !== 'number' || typeof content !== 'string' || !content.trim()
      || !turns.some(t => t.range[0] === sourceSeq && t.userText.includes(content))
      || (raw.status !== undefined && raw.status !== 'active') || raw.supersededBySeq !== undefined) return null
    constraints.push({ kind, content, sourceSeq })
  }
  for (const raw of changes) {
    if (!isRecord(raw)) return null
    const { id, supersededBySeq } = raw
    const old = previous?.constraints?.find(c => c.id === id && c.status === 'active')
    const turn = turns.find(t => t.range[0] === supersededBySeq)
    if (!old || !turn || typeof supersededBySeq !== 'number' || supersede.some(item => item.id === id)
      || !explicitChange(old, turn.userText, constraints, supersededBySeq)) return null
    supersede.push({ id: old.id, supersededBySeq })
  }
  // 禁止将同一预算的明确改口追加成两个同时生效的上限。
  for (const old of previous?.constraints ?? []) {
    if (old.status !== 'active' || old.kind !== 'budget') continue
    for (const t of turns) {
      const seq = t.range[0]
      if (explicitChange(old, t.userText, constraints, seq)
        && !supersede.some(s => s.id === old.id && s.supersededBySeq === seq)) return null
    }
  }
  return { constraints, supersede }
}

const REVOCATION = /撤销|取消|撤回|作废|停用|暂停|删掉|不再|删除|\b(?:cancel|revoke|undo)\b/iu
const RESTRICTION = /否决|排除|禁止|只限|仅限|(?<![特区级识类分告性])别(?!人|忘|的)|勿|不得|不可|不要|不准|不允许|不能|严禁|不许|仅供|只许|只准|只允许|仅允许|不得外发|不外发|禁止外传|不外传|仅在本机|只在本机|仅本机|只给|只发给|仅发给|不发给|\b(?:don['’]t|do not|never|only|must not|no(?!\s+problem\b)\s+)/iu
const UNCERTAIN_CONSTRAINT = /[?？“”「」『』"‘]|(?<![a-z])['’]|['’](?![a-z])|如果|假如|假设|是否|能否|可否|没说|不确定|[他她]们?说|对方说|转述|比如|例如|的话$|吗$|好不好|行不行/iu

function mandatoryKind(clause: string): 'budget' | 'veto' | undefined {
  const hardBudget = /(?:预算|限额|最高预算|经费|budget)(?:上限|硬顶|最多|为|不超过|不得超过|封顶|控制在|限制在|不能超过|不高于|不超|只有|是|of|limit|:|：|\s)*[¥￥$]?\s*[\d零一二三四五六七八九十百千万两]/iu.test(clause)
  if (hardBudget) return 'budget'
  if (RESTRICTION.test(clause) || REVOCATION.test(clause)) return 'veto'
}

export function extractMandatoryConstraints(turns: readonly EpisodeTurn[]): NewConstraint[] {
  const constraints: NewConstraint[] = []
  for (const { range: [seq], userText } of turns) {
    // 先遮住引文，避免其中的逗号把转述拆成独立指令。
    const text = userText.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’|(?<![a-z])'[^']*'(?![a-z])/giu, '"')
    for (const raw of splitClauses(text)) {
      if (UNCERTAIN_CONSTRAINT.test(raw)) continue
      const clause = withoutLead(raw.trim().replace(/^【[^】]*】\s*/u, ''))
      if (!clause || UNCERTAIN_CONSTRAINT.test(clause)) continue
      const colon = clause.search(/：|(?<!\d):(?!\d|\/\/)/u)
      const tail = colon < 0 ? '' : clause.slice(colon + 1).trim()
      const tailKind = tail ? mandatoryKind(tail) : undefined
      const content = tailKind ? tail : clause
      const kind = tailKind ?? mandatoryKind(clause)
      if (kind && userText.includes(content)) constraints.push({ kind, content, sourceSeq: seq })
    }
  }
  return constraints
}

export function canIgnore(turn: EpisodeTurn): boolean {
  const evidence = /选[择定中A-Za-z一二三]|放弃|改用|定了|保留|报价|成本|预算|金额|费用|方案|取舍|排除|否决|决定|确定|批准|选用|上限|下限|必须|不要|禁止|不能|改为|恢复|同意|就按|就选|拍板|[¥￥$]|[\d一二三四五六七八九十百千万]+\s*(?:元|块|万|亿|美元|人民币)|budget|veto|decid/iu
  const text = turn.userText + '\n' + turn.reply
  return !evidence.test(text) && !REVOCATION.test(text) && !RESTRICTION.test(text)
    && !/授权|许可|允许|准许|外发|本机|本地|承诺|交付|截止|提交|答应|保证|限额|发往|收件方|面向|上交|发到|发至|交给|不得超过|不超过|受众|联系人|收件人|抄送|发给|转给|给.{1,12}发|客户|同事|老板|团队|内部|公开|私密|@|\b(?:authorize|permission|approve|deadline|deliver|recipient|contact|limit|send)\b/iu.test(text)
    && !/今晚|今天|下午|晚上|上午|中午|凌晨|星期|礼拜|[零一二三四五六七八九十两\d]{1,3}月[零一二三四五六七八九十两\d]{1,3}[日号]|[零一二三四五六七八九十两\d]+[时点]|\d{1,2}[:：]\d{2}|\d{4,}|[选要挑用]\s*第\s*[一二三四五六七八九十\d]|这个不|那个不/u.test(text)
    && !/[A-Za-z]{1,4}-?\d{2,}/u.test(text)
    && !/\d{4}[-/年]\d{1,2}|下周|月底|下月初|明天|后天|周[一二三四五六日天]|点半|\d+\s*点/u.test(text)
    && !/师傅|工长|店长|房东|销售|经理|医生|老师|爸妈|父母|老婆|老公|女儿|儿子/u.test(text)
    && !/硬顶|封顶|红线|绝对不|绝不|严禁|不考虑|不装|不订|不吃|过敏/u.test(text)
    && !/https?:\/\//iu.test(text)
}

const STOP_WORDS = new Set('这个 那个 我们 你们 他们 可以 需要 请你 帮我 给我 还是 一个 一下 这次 现在 关于 已经 就是 然后 以及 进行 the and that this for with you are please'.split(' '))

function sharesAnchor(userText: string, body: string): boolean {
  const text = userText.normalize('NFKC').toLowerCase()
  const card = body.normalize('NFKC').toLowerCase()
  const tokens = new Set(card.match(/[a-z]+-?\d+|\d+(?:\.\d+)?|[a-z]{3,}/gu))
  for (const token of text.match(/[a-z]+-?\d+|\d+(?:\.\d+)?|[a-z]{3,}/gu) ?? []) {
    if (!STOP_WORDS.has(token) && tokens.has(token)) return true
  }
  for (const [, pair] of text.matchAll(/(?=(\p{Script=Han}{2}))/gu)) {
    if (pair && !STOP_WORDS.has(pair) && card.includes(pair)) return true
  }
  return false
}

export function missingEpisodeAnchors(turns: readonly EpisodeTurn[], eventDate: string): CreateEpisodeInput[] {
  return turns.filter(t => !canIgnore(t)).map(t => {
    const label = '[seq ' + t.range.join('-') + ']'
    const quote = neutralizeEpisodeFenceMarkers(Array.from(t.userText).slice(0, 80).join(''))
    return { eventDate, headline: label + ' 待核对原话', detail: label + ' ' + quote,
      sourceRanges: [t.range], status: 'active' }
  })
}

/** 对照实际 surface 上的轮次白名单逐项验收。保留通过的增量，只接受未覆盖轮次的补充。 */
export function validateEpisodeCoverage(
  rawText: string,
  existing: readonly AssistantSessionEpisode[],
  turns: readonly EpisodeTurn[],
  accepted: ParsedEpisodeCompactionOutput = { create: [], update: [] },
): { value: ParsedEpisodeCompactionOutput; missing: EpisodeTurn[]; error?: string } {
  const byId = new Map(existing.map(ep => [ep.id, ep]))
  const ids = new Set(byId.keys())
  const value = { create: [...accepted.create], update: [...accepted.update] }
  const invalid = (error: string) => ({ value, missing: [...turns], error })
  let data: unknown
  try {
    data = JSON.parse(extractJsonObjectText(rawText) ?? '')
  } catch {
    return invalid('JSON 无法解析')
  }
  if (!isRecord(data) || !Array.isArray(data.create) || !Array.isArray(data.update)
    || (data.ignored !== undefined && !Array.isArray(data.ignored))) return invalid('缺少数组')
  const allowed = new Map(turns.map(t => [JSON.stringify(t.range), t]))
  const covered = new Set<EpisodeTurn>()
  const seenUpdates = new Set<string>()
  let error: string | undefined
  for (const [action, entries] of [['create', data.create], ['update', data.update]] as const) {
    for (const raw of entries) {
      if (!isRecord(raw) || !Array.isArray(raw.sourceRanges) || !raw.sourceRanges.length) {
        error = '每张卡必须有 sourceRanges'
        continue
      }
      const ranges = new Set<EpisodeTurn>()
      for (const r of raw.sourceRanges) {
        const turn = allowed.get(JSON.stringify(r))
        if (turn && !covered.has(turn)) ranges.add(turn)
      }
      if (ranges.size !== raw.sourceRanges.length) {
        error = '来源重复或越界'
        continue
      }
      const parsed = parseAndValidateEpisodeCompactionOutput(JSON.stringify({ [action]: [raw] }), ids)
      if (!parsed.ok) {
        error = '卡片字段无效'
        continue
      }
      const update = parsed.value.update[0]
      const previous = update && byId.get(update.id)
      const sources = [...ranges]
      const delta = readConstraintDelta(raw, sources, previous)
      if (!delta || (update && seenUpdates.has(update.id))) {
        error = '约束缺少明确用户原话或更新重复'
        continue
      }
      const card = update ?? parsed.value.create[0]!
      const body = [card.headline, card.detail, ...delta.constraints.map(c => c.content)].join(' ')
      if (sources.some(t => !canIgnore(t) && !sharesAnchor(t.userText, body))) {
        error = '来源错挂：每段须保留用户原话中的实体、编号或限制词'
        continue
      }
      // 只在模型自身的来源通过核验后补挂原文，避免补入的约束替错挂卡片提供依据。
      for (const required of extractMandatoryConstraints(sources)) {
        const matches = (c: NewConstraint) => (c.kind === 'budget') === (required.kind === 'budget')
          && c.content.includes(required.content)
        if (previous?.constraints?.some(c => c.status === 'active' && matches(c))
          || delta.constraints.some(c => c.sourceSeq === required.sourceSeq && matches(c))) continue
        delta.constraints.push(required)
      }
      const sourceRanges = sources.map(t => t.range)
      if (update) {
        seenUpdates.add(update.id)
        const prior = accepted.update.find(u => u.id === update.id)
        if (prior) {
          // 定向补提炼可能继续同一旧卡。按两次提交的并集合并，不让第二次覆盖已验收的来源和约束。
          const i = value.update.indexOf(prior)
          value.update[i] = {
            ...prior, ...update, detail: normalizeDetail(prior.detail + ' ' + update.detail),
            sourceRanges: [...(prior.sourceRanges ?? []), ...sourceRanges],
            constraints: [...(prior.constraints ?? []), ...delta.constraints],
            supersede: [...(prior.supersede ?? []), ...delta.supersede],
          }
        } else value.update.push({ ...update, sourceRanges, ...delta })
      } else value.create.push({ ...parsed.value.create[0]!, sourceRanges, constraints: delta.constraints })
      for (const t of ranges) covered.add(t)
    }
  }
  for (const item of data.ignored ?? []) {
    const t = isRecord(item) ? allowed.get(JSON.stringify(item.range)) : undefined
    if (!t || covered.has(t) || !isRecord(item) || typeof item.reason !== 'string' || !item.reason.trim() || !canIgnore(t)) {
      error = '忽略项缺少理由或存在实质证据'
      continue
    }
    covered.add(t)
  }
  if (!value.create.length && !value.update.length) {
    return invalid(error ?? (existing.length ? '不能空提炼' : '首次压缩不能空提炼'))
  }
  // 有显式违规时不能把被拒的来源当作无害闲聊跳过。
  const missing = turns.filter(t => !covered.has(t) && (error !== undefined || !canIgnore(t)))
  return { value, missing, error: error ?? (missing.length ? '有未覆盖的讨论段' : undefined) }
}

/** 在不写入 SQLite 的情况下预演合并后的事件卡列表（用于提交前做体积收敛检查）。 */
export function previewMergedEpisodes(
  sessionId: string,
  existing: readonly AssistantSessionEpisode[],
  parsed: ParsedEpisodeCompactionOutput,
  sourceStartSeq: number,
  sourceEndSeq: number,
  now: number,
): AssistantSessionEpisode[] {
  const byId = new Map<string, AssistantSessionEpisode>()
  let maxNum = 0
  for (const ep of existing) {
    byId.set(ep.id, ep)
    const match = /^ep_(\d+)$/u.exec(ep.id)
    if (match !== null) maxNum = Math.max(maxNum, Number.parseInt(match[1]!, 10) || 0)
  }
  for (const u of parsed.update) {
    const prev = byId.get(u.id)
    if (prev === undefined) continue
    byId.set(u.id, {
      ...prev,
      constraints: mergeConstraints(prev.constraints ?? [], u),
      eventDate: u.eventDate,
      headline: u.headline,
      detail: u.detail,
      status: normalizeEpisodeStatusValue(u.status),
      wakeCondition: u.wakeCondition === undefined ? prev.wakeCondition : u.wakeCondition,
      scheduleId: u.scheduleId === undefined ? prev.scheduleId : u.scheduleId,
      taskIds: [...new Set([...prev.taskIds, ...(u.taskIds ?? [])])],
      attachmentIds: [...new Set([...prev.attachmentIds, ...(u.attachmentIds ?? [])])],
      sourceStartSeq: Math.min(prev.sourceStartSeq, ...(u.sourceRanges?.map(r => r[0]) ?? [sourceStartSeq])),
      sourceEndSeq: Math.max(prev.sourceEndSeq, ...(u.sourceRanges?.map(r => r[1]) ?? [sourceEndSeq])),
      updatedAt: now,
      lastActiveAt: now,
    })
  }
  const created: AssistantSessionEpisode[] = []
  for (const c of parsed.create) {
    maxNum += 1
    created.push({
      id: `ep_${String(maxNum).padStart(2, '0')}`,
      sessionId,
      constraints: mergeConstraints([], c),
      eventDate: c.eventDate,
      headline: c.headline,
      detail: c.detail,
      status: normalizeEpisodeStatusValue(c.status),
      wakeCondition: c.wakeCondition ?? null,
      scheduleId: c.scheduleId ?? null,
      taskIds: c.taskIds ?? [],
      attachmentIds: c.attachmentIds ?? [],
      sourceStartSeq: c.sourceRanges?.length ? Math.min(...c.sourceRanges.map(r => r[0])) : sourceStartSeq,
      sourceEndSeq: c.sourceRanges?.length ? Math.max(...c.sourceRanges.map(r => r[1])) : sourceEndSeq,
      createdAt: now,
      updatedAt: now,
      lastActiveAt: now,
    })
  }
  return [...byId.values(), ...created].sort((a, b) => (
    a.eventDate.localeCompare(b.eventDate) || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  ))
}

function charCount(text: string): number {
  return [...text].length
}

function renderHotLine(ep: AssistantSessionEpisode, snippetLimit = MAX_HOT_DETAIL_SNIPPET_CHARS): string {
  const hints: string[] = []
  if (ep.scheduleId !== null && ep.scheduleId.length > 0) hints.push(`定时:${ep.scheduleId}`)
  if (ep.taskIds.length > 0) hints.push(`任务:${ep.taskIds.join(',')}`)
  if (ep.attachmentIds.length > 0) hints.push(`附件:${ep.attachmentIds.join(',')}`)
  const hintStr = hints.length > 0 ? ` [${neutralizeEpisodeFenceMarkers(hints.join(' | '))}]` : ''
  const constraints = activeConstraintText(ep)
  const suffix = constraints ? ` ｜ 有效硬约束：${neutralizeEpisodeFenceMarkers(constraints)}` : ''
  const title = `- [${ep.id}] ${ep.eventDate}（进行中）${neutralizeEpisodeFenceMarkers(ep.headline)}${hintStr}${suffix}`
  const detail = neutralizeEpisodeFenceMarkers(ep.taskNote ? `${ep.detail} 后台结论：${ep.taskNote}` : ep.detail).replace(/\s+/gu, ' ').trim()
  if (snippetLimit === 0 || !detail) return `${title}【仅有标题】`
  const chars = [...detail]
  if (chars.length <= snippetLimit) return `${title}【详情完整】 ｜ 摘要：${detail}`
  return `${title}【部分摘要】 ｜ 摘要：${chars.slice(0, snippetLimit).join('')}…`
}

function renderWarmLine(ep: AssistantSessionEpisode): string {
  const statusZh = ep.status === 'done' ? '已结束' : '暂挂'
  const wakeHint = ep.status === 'suspended' && ep.wakeCondition !== null && ep.wakeCondition.length > 0
    ? `（唤醒：${neutralizeEpisodeFenceMarkers(ep.wakeCondition)}）`
    : ''
  return `- [${ep.id}] ${ep.eventDate}（${statusZh}）${neutralizeEpisodeFenceMarkers(ep.headline)}${wakeHint}`
}

/**
 * 确定性渲染三层冷热「本会话往事目录」（放入 compaction checkpoint 正文）：
 * - 热层（active ≤ 15）：精简摘要常驻；
 * - 温层（suspended ≤ 20 + done ≤ 40）：仅放极轻一句话目录；
 * - 冷层（archived）：0 字节内容进入上下文，只留一句检索提示。
 */
export function renderAssistantEpisodeCatalog(
  episodes: readonly AssistantSessionEpisode[],
  options: {
    maxItems?: number
    maxChars?: number
    hotLimit?: number
    warmSuspendedLimit?: number
    warmDoneLimit?: number
    attachments?: readonly FileAttachmentSummary[]
  } = {},
): string {
  if (episodes.length === 0 && (options.attachments?.length ?? 0) === 0) return ''
  const maxItems = Math.max(1, Math.trunc(options.maxItems ?? DEFAULT_MAX_CATALOG_ITEMS))
  const maxChars = Math.max(200, Math.trunc(options.maxChars ?? DEFAULT_MAX_CATALOG_CHARS))
  const hotLimit = Math.max(0, Math.trunc(options.hotLimit ?? EPISODE_HOT_LIMIT))
  const warmSuspendedLimit = Math.max(0, Math.trunc(options.warmSuspendedLimit ?? EPISODE_WARM_SUSPENDED_LIMIT))
  const warmDoneLimit = Math.max(0, Math.trunc(options.warmDoneLimit ?? EPISODE_WARM_DONE_LIMIT))

  const byRecencyDesc = (a: AssistantSessionEpisode, b: AssistantSessionEpisode): number => (
    (b.lastActiveAt || b.updatedAt) - (a.lastActiveAt || a.updatedAt)
    || b.createdAt - a.createdAt
    || b.id.localeCompare(a.id)
  )
  const byTimelineAsc = (a: AssistantSessionEpisode, b: AssistantSessionEpisode): number => (
    a.eventDate.localeCompare(b.eventDate) || a.createdAt - b.createdAt || a.id.localeCompare(b.id)
  )

  const activeAll = episodes.filter((ep) => ep.status === 'active').sort(byRecencyDesc)
  const suspendedAll = episodes.filter((ep) => ep.status === 'suspended').sort(byRecencyDesc)
  const doneAll = episodes.filter((ep) => ep.status === 'done').sort(byRecencyDesc)
  const archivedCount = episodes.filter((ep) => ep.status === 'archived').length

  let hotItems = activeAll.slice(0, hotLimit).sort(byTimelineAsc)
  const warmCap = Math.max(0, maxItems - hotItems.length)
  const selectedSuspended = suspendedAll.slice(0, warmSuspendedLimit)
  const selectedDone = doneAll.slice(0, warmDoneLimit)
  let warmItems = [...selectedSuspended, ...selectedDone]
    .sort(byRecencyDesc)
    .slice(0, warmCap)
    .sort(byTimelineAsc)

  let hotSnippetLimit = MAX_HOT_DETAIL_SNIPPET_CHARS
  const buildLines = (): string[] => {
    const out: string[] = []
    if (hotItems.length > 0) {
      out.push('### 进行中话题（热层）')
      out.push(...hotItems.map((ep) => renderHotLine(ep, hotSnippetLimit)))
    }
    if (warmItems.length > 0) {
      if (out.length > 0) out.push('')
      out.push('### 暂挂与近期已结束目录（按需 read_session_event 展开）')
      out.push(...warmItems.map((ep) => renderWarmLine(ep)))
    }
    return out
  }

  let catalogLines = buildLines()
  while (charCount(catalogLines.join('\n')) > maxChars) {
    if (warmItems.length > 0) {
      warmItems = warmItems.slice(1)
    } else if (hotSnippetLimit > 40) {
      hotSnippetLimit = 40
    } else if (hotSnippetLimit > 0) {
      hotSnippetLimit = 0
    } else if (hotItems.length > 1) {
      hotItems = hotItems.slice(1)
    } else {
      break
    }
    catalogLines = buildLines()
  }

  const shownCount = hotItems.length + warmItems.length
  const nonArchivedCount = activeAll.length + suspendedAll.length + doneAll.length
  const warmOmittedCount = Math.max(0, nonArchivedCount - shownCount)
  const attachmentsSection = renderCompactionAttachmentsSection(options.attachments ?? [])
  const body: string[] = [
    EPISODE_BOUNDARY,
    '',
    '## 本会话往事目录（按时间与冷热分层，按需用 read_session_event 读取或检索）',
    ...(warmOmittedCount > 0 ? [`（另有 ${warmOmittedCount} 条温层条目未展开）`] : []),
    ...catalogLines,
    ...(archivedCount > 0
      ? [`（另有 ${archivedCount} 条早期已归档话题不占上下文，需要回顾时请调用 read_session_event({ query: "关键词" })）`]
      : []),
    ...(attachmentsSection.length > 0 ? ['', attachmentsSection] : []),
  ]
  return [EPISODE_FENCE_OPEN, ...body, EPISODE_FENCE_CLOSE].join('\n')
}
