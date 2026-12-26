import { beijingCalendar, modelTiming, resolveMemoryTiming, type MemoryTiming } from './calendar.ts'
import { attributedTo, borrowedDetail, evidenceClause, memorySubject, safetySignal, sameOwner, type MemorySubject } from './safety.ts'
import { selectDeduplicationCandidates } from './recall.ts'
import {
  allowedScopesOf,
  containsSpokenSecret,
  dedupeKeyOf,
  MEMORY_NATURES,
  MAX_CONTENT_LENGTH,
  preferenceKey,
  topicTitle,
  type MemoryEvidence,
  type MemoryNature,
  PERSONAL_MEMORY_CATEGORIES,
  type PersonalMemoryCategory,
  type PersonalMemoryRow,
  type PersonalMemoryStore,
} from './store.ts'
import { toToolItem, type ToolMemoryItem } from './tools.ts'


export interface ExtractorTurn {
  /** 该用户消息在会话日志里的持久 seq（水位线比较用）。 */
  seq: number
  text: string
  at?: number
}

export interface PersonalMemoryModelUsage {
  providerId: string
  modelId: string
  usage: unknown
  costReporting: 'exact' | 'estimated' | 'unavailable'
}

/**
 * 轻模型调用结果：既要正文，也要用量。
 *
 * 兼容 `string` 返回值（旧实现 / 单测注入），此时视为「没有用量信息」。
 */
export type PersonalMemoryModelResult = string | { text: string; usage?: unknown }

export interface PersonalMemoryModelRunner {
  (input: {
    system: string
    user: string
    maxTokens: number
    timeoutMs: number
    signal: AbortSignal
    sessionId?: string
  }): Promise<PersonalMemoryModelResult>
}

export interface AutoSavedItem {
  kind: 'added' | 'updated'
  memory: PersonalMemoryRow
  item: ToolMemoryItem
}

export interface ExtractResult {
  status: 'skipped' | 'extracted' | 'failed' | 'locked'
  reason?: string
  added: number
  updated: number
  skipped: number
  items: AutoSavedItem[]
}

export interface PersonalMemoryIdleScheduler {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface PersonalMemoryExtractorOptions {
  runModel?: PersonalMemoryModelRunner
  budgetCheck?: () => boolean
  /** 新增用户发言达到多少轮触发；生产 3，测试可注入小值。 */
  threshold?: number
  /** 发给模型的最近对话轮数（默认 6）。 */
  recentTurns?: number
  onAutoSaved?: (items: readonly AutoSavedItem[]) => void
  /** 提炼调用的用量（入口据此写 `recordMemoryCheckUsage`，纳入全局预算与限流）。 */
  onUsage?: (usage: unknown, meta?: { readonly sessionId?: string }) => void
  /** 单次提炼的硬超时（毫秒；默认 15s，测试可注入小值）。 */
  timeoutMs?: number
  /** 停机等待上限（毫秒；默认 1500ms，绝不阻塞 dispose / 关库）。 */
  shutdownGraceMs?: number
  /** 单会话无新交互后的自动补提炼闲置时长（毫秒；默认 10 分钟，测试可注入小值/假时钟）。 */
  idleMs?: number
  /** 补提炼失败后的退避冷却时长（毫秒；默认 10 分钟，测试可注入时钟验证）。 */
  failureCooldownMs?: number
  /** 定时器调度器（默认全局 setTimeout + unref；测试可注入可控假时钟）。 */
  scheduler?: PersonalMemoryIdleScheduler
  now?: () => number
}

export const EXTRACTOR_SYSTEM_PROMPT = [
  '你是个人 Agent 的个人记忆提炼助手，从给定的用户原话里找出值得长期记住的事。宁缺毋滥：大多数对话没有需要记的内容，输出 [] 是正常结果。',
  '每条候选必须同时通过三关，任何一关不过就不记：',
  '1. 是谁的事：只记用户本人或其家人（配偶、子女、父母等）的事实。不记同事、朋友、网上人物的资料，不记新闻、用户转述的别人的话、你自己的猜测。用户明确说「记住」的除外。替别人办事时提到的对方情况（如帮朋友订餐时说「他对虾过敏」）是别人的事，不是用户本人的偏好。',
  '2. 下次还用得上吗：换个话题、隔一周再聊仍然有帮助才记，例如稳定的习惯偏好、个人与家人背景、长期在做的事、踩过的坑。只服务这一次任务的细节（比价结果、行程草稿、一次性指令、临时情绪）不记。',
  '3. 以前记过没有：对照下面的「已有个人记忆」，说过的就跳过；用户改口时用 update 更新原条，不要新增。',
  '例外：用户本人或家人的健康与安全情况（过敏、用药、慢性病、医生交代的禁忌）说一次就记；别人的不适用这条例外。',
  '每条都写 "subject"：用户本人写 "self"，家人写 "family"，其他人写 "other"。content 里写清楚是谁（「女儿对花生过敏」「朋友小李对虾过敏」），不要省掉主语。',
  '判断是谁的事时要结合「前情」：前情里说了是替谁安排（如「周六表姐来吃饭」），后面「去掉虾」「不要辣」这类要求就是那个人的，不是用户本人的。原话和前情都看不出是用户本人的，宁可不记，不要默认写成用户的偏好。',
  '同一件事的几个细节合成一条写，不要拆成好几条；同一轮里说的同一话题只出一条。',
  '密码、验证码、门禁或账号口令等一律不记。',
  '正例：「我对青霉素过敏」「女儿在读三年级」「我周报都是周五交」。反例：「同事小王的简历里写了五年经验」「这三款里 A 最便宜」「今天好累」「帮我把这段翻译成英文」。',
  '对每条要记的内容再判断一次：晓灵如果忘了这条，会不会给用户造成伤害、损失或明显麻烦？会就加 "critical": true，不会就不写这个字段。',
  '严重过敏、用药禁忌或其他高危安全约束单独写 "safetyCritical":true，保留适用对象、风险和限制原文，不与短期安排混写。',
  '时间：只有「有时限的近况」才写有效期。保留相对时间原话，绝不心算日期。以用户那句话的 seq 为基准，写 "relation":"day_offset","offsetDays":1 表示明天（今天为0，昨天为-1），单日无需结束偏移，连续多天加 untilOffsetDays 表示末日距原话天数（含当日）。仅明确绝对日期写 valid_from 和 valid_until（YYYY-MM-DD）。',
  '长期的事实、习惯、背景不写有效期，即使句子里有「今天」「现在」（如「今天搬到杭州了」是长期背景）。近况说不清什么时候结束（如「最近在减肥」）就不写日期，改写 "time_uncertain": true。',
  '近况与已有的长期偏好不冲突时单独 add，不要用 update 覆盖长期偏好（「明天开会改线上」不改掉「平时喜欢线下开会」）。请按下面的格式注明来源。',
  '为每条记忆生成 summary（话题型标题，限 2～6 字纯名词话题名）和 tags（2-4 个简短场景标签）。summary 只概括主题领域，严禁出现动词、形容词或状态/结论词，禁止把偏好结论写进标题。具体状态、偏好内容或做法结论只写在 content 中。',
  '标题示例：✓「职业规划」「讲解节奏」「咖啡口味」「过敏情况」；✗「脱产学习转行」「喜欢美式不加糖」「先框架后细节」。',
  '每条必填 sourceSeq（本批用户原话的 seq 数字）、evidence（连续原文，含主语和事实，不能引用前情）、subject、nature（long_term 长期事实 / recent 短期近况 / one_off 一次性事项 / exception 临时例外）。一次性操作和常识直接跳过。',
  '按主体（家人精确到个人）、范围、话题、分类和标签对比已有事实。新事实用 add；有对应旧条时写 update、replacesId 和 operation：duplicate 同义重复复用，supplement 只补细节保留旧事实，exception 临时例外单独记录，change 仅限原话明确长期改变。不同事实分开；同一事实的碎片用相同 factKey（简短话题）标记。',
  '严格只输出一个 JSON 数组，不要 Markdown 代码围栏、不要解释。',
  '数组元素形状：{"action":"add","sourceSeq":12,"evidence":"含主语的原文","nature":"long_term","subject":"self|family|other","content":"一句话事实","summary":"2-6字纯名词话题","tags":["标签1","标签2"],"category":"preference|profile|project|lesson","factKey":"简短话题"}（critical / valid_from / valid_until / time_uncertain 按上面的规则可省略）',
  '或 {"action":"update","sourceSeq":12,"evidence":"含主语的原文","nature":"long_term","subject":"self|family|other","content":"修正后的事实","summary":"2-6字纯名词话题","tags":["标签1","标签2"],"category":"...","replacesId":"已有记忆 id","operation":"supplement"}（更新近况且日期变了就重写有效期；没写就沿用原来的）',
  '或 {"action":"skip"}。没有值得记住的内容就输出 []。',
].join('\n')

const PINNED_CONSOLIDATION_SIGNATURE_KEY = 'pinned_consolidation_signature'

const PINNED_CONSOLIDATION_SYSTEM_PROMPT = '你是个人记忆整理助手：只合并确实是同一话题、合并后不丢任何事实的常驻记忆。严格只输出 JSON 数组，不要解释。'

interface ModelEntry {
  action: 'add' | 'update' | 'skip'
  content?: string
  summary?: string
  tags?: string[]
  category?: PersonalMemoryCategory
  replacesId?: string
  critical?: boolean
  sourceSeq?: number
  evidence?: string
  nature?: MemoryNature
  operation?: string
  factKey?: string
  correctionIndex?: number
  subject?: 'self' | 'family' | 'other'
  timing: MemoryTiming
  safetyCritical: boolean
}

export class ExtractionFormatError extends Error {}

/**
 * 从文本里逐个找出完整的顶层 `{...}` 对象（忽略字符串里的括号）。
 * 用于抢救被截断或夹杂说明文字的输出：能解析的条目照收，残缺的那条丢掉。
 */
function salvageObjects(text: string): unknown[] {
  const objects: unknown[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!
    if (inString) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{') {
      if (depth === 0) start = index
      depth += 1
    } else if (char === '}' && depth > 0) {
      depth -= 1
      if (depth === 0 && start >= 0) {
        try {
          objects.push(JSON.parse(text.slice(start, index + 1)))
        } catch {
          // 单条坏掉不影响其余条目。
        }
        start = -1
      }
    }
  }
  return objects
}

function parseModelArray(text: string): unknown[] {
  const trimmed = text.trim().replace(/^```(?:json)?/iu, '').replace(/```\s*$/u, '').trim()
  const start = trimmed.indexOf('[')
  const end = trimmed.lastIndexOf(']')
  if (start >= 0 && end > start) {
    try {
      const parsed: unknown = JSON.parse(trimmed.slice(start, end + 1))
      if (Array.isArray(parsed)) return parsed
    } catch {
      // 落到下方逐条抢救。
    }
  }
  const salvaged = salvageObjects(start >= 0 ? trimmed.slice(start) : trimmed)
  if (salvaged.length > 0) return salvaged
  throw new ExtractionFormatError('模型没有返回 JSON 数组')
}

function parseModelEntries(text: string): ModelEntry[] {
  const parsed = parseModelArray(text)
  const entries: ModelEntry[] = []
  for (const raw of parsed) {
    if (typeof raw !== 'object' || raw === null) continue
    const record = raw as Record<string, unknown>
    const action = record.action
    if (action !== 'add' && action !== 'update' && action !== 'skip') continue
    const content = typeof record.content === 'string' ? record.content.trim() : undefined
    const summary = typeof record.summary === 'string' ? record.summary.trim() : undefined
    const tags = Array.isArray(record.tags)
      ? record.tags
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined
    const category = typeof record.category === 'string' && (PERSONAL_MEMORY_CATEGORIES as readonly string[]).includes(record.category)
      ? record.category as PersonalMemoryCategory
      : undefined
    const replacesId = typeof record.replacesId === 'string' ? record.replacesId.trim() : undefined
    const sourceSeq = record.sourceSeq
    entries.push({
      action,
      ...(content === undefined || content.length === 0 ? {} : { content }),
      ...(summary === undefined || summary.length === 0 ? {} : { summary }),
      ...(tags === undefined || tags.length === 0 ? {} : { tags }),
      ...(category === undefined ? {} : { category }),
      ...(replacesId === undefined || replacesId.length === 0 ? {} : { replacesId }),
      ...(record.critical === true ? { critical: true } : {}),
      subject: memorySubject(record.subject),
      nature: MEMORY_NATURES.find((value) => value === record.nature),
      evidence: typeof record.evidence === 'string' ? record.evidence.trim() : undefined,
      operation: typeof record.operation === 'string' ? record.operation : undefined,
      factKey: typeof record.factKey === 'string' ? record.factKey.trim() : undefined,
      correctionIndex: typeof record.correctionIndex === 'number' ? record.correctionIndex : undefined,
      sourceSeq: typeof sourceSeq === 'number' && Number.isSafeInteger(sourceSeq) ? sourceSeq : undefined,
      safetyCritical: record.safetyCritical === true || record.safety_critical === true,
      timing: modelTiming(record),
    })
  }
  return entries
}

type VerifiedEntry = ModelEntry & {
  content: string
  category: PersonalMemoryCategory
  subject: MemorySubject
  nature: MemoryNature
  sources: MemoryEvidence[]
  validity: ReturnType<typeof resolveMemoryTiming>
  target?: PersonalMemoryRow
}

const SHORT = /这次|本次|这回|临时|暂时|仅限|今天|今晚|明天|后天|本周|这周|下周|最近|这几天|这两天|这段时间|出差期间/u
const CHANGE = /以后|今后|从今|从此|永久|长期改|一直改|不再|改成|改为|换成|改掉|从现在起|搬到|搬去/u

function sharesDetail(a: string, b: string): boolean {
  const left = dedupeKeyOf(a)
  const right = dedupeKeyOf(b)
  for (let i = 1; i < left.length; i++) {
    if (right.includes(left.slice(i - 1, i + 1))) return true
  }
  return false
}

function verifyEntry(entry: ModelEntry, turns: readonly ExtractorTurn[], related: PersonalMemoryRow[], scope: string): VerifiedEntry | string {
  const { sourceSeq, evidence, subject, nature, content, category } = entry
  if (entry.action === 'skip' || nature === 'one_off') return 'skip'
  if (!subject || !nature || !content || !category) return '缺主体、性质、正文或分类'
  const turn = turns.find((t) => t.seq === sourceSeq)
  if (!turn || sourceSeq === undefined || turns.filter((t) => t.seq === sourceSeq).length !== 1) return 'sourceSeq 必须是本批唯一原话编号'
  if (!evidence || dedupeKeyOf(evidence).length < 2 || !turn.text.includes(evidence)) return 'evidence 必须逐字出自对应消息'
  if (containsSpokenSecret(evidence) || containsSpokenSecret(content)) return 'skip'
  if (subject === 'other' && !explicitlyAskedToRemember(turn.text)) return 'skip'
  if (!attributedTo(subject, turn.text, evidence, content) || !sharesDetail(content, evidence)
    || (subject !== 'other' && borrowedDetail(content, evidence, turns))) return '主体或事实与原话冲突，请引用包含具体对象的分句'
  const clause = evidenceClause(turn.text, evidence)
  if (/(?:帮我|请你?|给我)(?:把.{0,18})?(?:翻译|搜索|查一下|订餐|订票|转发|总结一下|计算一下)/u.test(clause)) return 'skip'
  const validity = resolveMemoryTiming(entry.timing, turn.at)
  const dated = !!(validity.validFrom || validity.validUntil || validity.timeUncertain)
  let target = related.find((row) => row.id === entry.replacesId)
  let kind = nature
  if (entry.operation === 'exception' || nature === 'exception') {
    kind = 'exception'
    target = undefined
  } else if (entry.replacesId || entry.action === 'update' || entry.operation) {
    if (!target || target.scope !== scope || target.subject !== subject || target.category !== category
      || !sameOwner(subject, target.content, content)) return '旧条编号、范围、分类或具体对象不匹配'
    // 通用去重键会抹掉负号、小数点等，补充更新留给完整分句比较。
    if (entry.operation === 'duplicate' || (entry.operation !== 'supplement' && dedupeKeyOf(content) === dedupeKeyOf(target.content))) return 'skip'
    if (entry.operation !== 'supplement' && entry.operation !== 'change') return '请明确 operation'
    if (entry.operation === 'change' && target.summary !== entry.summary
      && !target.tags.some((tag) => entry.tags?.includes(tag))
      && !sharesDetail(target.content, content.replace(/用户|本人|我|喜欢|偏好|以后|改成|改为/gu, ''))) {
      return '新旧事实话题无对应，请核对旧条编号'
    }
    if (entry.operation === 'change' && (nature !== 'long_term' || dated || SHORT.test(clause)
      || !CHANGE.test(evidence) || /[?？]|是否|如果|假如|没打算|不要改|不想改|考虑|也许|可能|打算/u.test(clause))) return '没有明确长期改变的原话'
    if (nature === 'recent' && !dated && (target.validFrom || target.validUntil)) {
      validity.validFrom = target.validFrom
      validity.validUntil = target.validUntil
    }
  }
  if (kind === 'long_term' && (dated || (SHORT.test(clause) && !/搬到|搬去|从今天起|从今天开始/u.test(evidence)))) return '短期事项须说明时间范围，不得作为长期事实'
  if (kind === 'exception' && !validity.validUntil) return '临时例外须有明确结束日期'
  if (kind === 'recent' && !validity.validFrom && !validity.validUntil) validity.timeUncertain = true
  return { ...entry, subject, nature: kind, content, category, target, validity, sources: [{ sourceSeq, evidence }] }
}

function appendSupplement(previous: string, incoming: string): string {
  const clauses = (text: string) => text.normalize('NFKC').split(/[。;!]+/u).map(s => s.trim()).filter(Boolean)
  const seen = new Set(clauses(previous))
  const extra: string[] = []
  for (const clause of clauses(incoming)) {
    if (seen.has(clause)) continue
    seen.add(clause)
    extra.push(clause)
  }
  return extra.length ? [previous.replace(/[。；;！!\s]+$/u, ''), ...extra].join('；') : previous
}

function combineFragments(entries: VerifiedEntry[]): VerifiedEntry[] {
  const groups: VerifiedEntry[] = []
  for (const next of entries) {
    const key = dedupeKeyOf(next.content)
    const group = groups.find((g) => {
      if (g.subject !== next.subject || g.category !== next.category || g.nature !== next.nature
        || g.target?.id !== next.target?.id || g.operation !== next.operation
        || g.validity.validFrom !== next.validity.validFrom || g.validity.validUntil !== next.validity.validUntil
        || g.validity.timeUncertain !== next.validity.timeUncertain || !sameOwner(g.subject, g.content, next.content)) return false
      if (dedupeKeyOf(g.content) === key) return true
      if (g.safetyCritical || next.safetyCritical || safetySignal(g.content) || safetySignal(next.content)) return false
      if (g.category === 'preference' && preferenceKey(g.content) === preferenceKey(next.content)) return true
      if (g.factKey && next.factKey && g.factKey !== next.factKey) return false
      const sameTopic = g.factKey && g.factKey === next.factKey
        || (topicTitle(g.summary) && g.summary === next.summary && (g.sourceSeq === next.sourceSeq
          || sharesDetail(g.content, next.content) || g.tags?.some((tag) => next.tags?.includes(tag))))
      return !!(g.target || sameTopic) && [...g.content, ...next.content].length < MAX_CONTENT_LENGTH
    })
    if (!group) { groups.push(next); continue }
    const samePreference = group.category === 'preference' && preferenceKey(group.content) === preferenceKey(next.content)
    if (group.operation === 'supplement') {
      group.content = appendSupplement(group.content, next.content)
    } else if (!samePreference && !dedupeKeyOf(group.content).includes(key)) {
      group.content = key.includes(dedupeKeyOf(group.content)) ? next.content : group.content + '；' + next.content
    }
    group.sources.push(...next.sources)
    group.tags = [...new Set([...(group.tags ?? []), ...(next.tags ?? [])])]
    group.critical ||= next.critical
    group.safetyCritical ||= next.safetyCritical
  }
  return groups
}

export function formatSaidAtForModel(ms: number): string {
  const { date, weekday, time } = beijingCalendar(ms)
  return `${date} 周${weekday} ${time}`
}

function validityNoteForModel(row: { validFrom: string | null; validUntil: string | null; timeUncertain: boolean }): string {
  if (row.validFrom !== null || row.validUntil !== null) return `（近况，有效期 ${row.validFrom ?? '?'} ~ ${row.validUntil ?? '?'}）`
  return row.timeUncertain ? '（近况，时间不确定）' : ''
}

const EXPLICIT_REMEMBER = /记住|记一下|记下|别忘|帮我记/u

export function explicitlyAskedToRemember(text: string): boolean {
  return EXPLICIT_REMEMBER.test(text) && !/(?:不用|不要|别|无需|不必)(?:帮我)?记/u.test(text)
}

interface TrackedSessionEntry {
  sessionId: string
  getTurns: () => readonly ExtractorTurn[]
  workspaceId: string | null
  timer: unknown
}

const DEFAULT_IDLE_FLUSH_MS = 10 * 60 * 1_000
const DEFAULT_FAILURE_COOLDOWN_MS = 10 * 60 * 1_000
const MAX_TRACKED_SESSIONS = 128
const MAX_CHUNKS_PER_RUN = 4
const MAX_CHUNK_FAILURES = 3
const EXTRACTOR_MAX_OUTPUT_TOKENS = 1_500
const EXTRACTOR_CONTEXT_TURNS = 6
const EXTRACTOR_CONTEXT_CHARS = 300
const EXTRACTOR_FORMAT_NUDGE = '【格式提醒】上一次输出不是合法的 JSON 数组。不要解释、不要 Markdown 代码框，只输出一个 JSON 数组；没有值得记住的内容就输出 []。'

const DEFAULT_SCHEDULER: PersonalMemoryIdleScheduler = {
  setTimeout(callback, ms) {
    const timer = setTimeout(callback, ms)
    timer.unref?.()
    return timer
  },
  clearTimeout(handle) {
    if (handle !== null && handle !== undefined) {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    }
  },
}

export class PersonalMemoryExtractor {
  private readonly store: PersonalMemoryStore
  private readonly runModel: PersonalMemoryModelRunner | undefined
  private readonly budgetCheck: (() => boolean) | undefined
  private readonly threshold: number
  private readonly recentTurns: number
  private readonly onAutoSaved: ((items: readonly AutoSavedItem[]) => void) | undefined
  private readonly onUsage: ((usage: unknown, meta?: { readonly sessionId?: string }) => void) | undefined
  private readonly timeoutMs: number
  private readonly shutdownGraceMs: number
  private readonly idleMs: number
  private readonly failureCooldownMs: number
  private readonly scheduler: PersonalMemoryIdleScheduler
  private readonly now: () => number
  private readonly inflight = new Map<string, Promise<ExtractResult>>()
  private readonly controllers = new Set<AbortController>()
  private readonly trackedSessions = new Map<string, TrackedSessionEntry>()
  private readonly failureCooldownUntil = new Map<string, number>()
  private readonly chunkFailures = new Map<string, { seq: number; count: number }>()
  private disposed = false

  constructor(store: PersonalMemoryStore, options: PersonalMemoryExtractorOptions = {}) {
    this.store = store
    this.runModel = options.runModel
    this.budgetCheck = options.budgetCheck
    this.threshold = Math.max(1, Math.trunc(options.threshold ?? 3))
    this.recentTurns = Math.max(1, Math.trunc(options.recentTurns ?? 6))
    this.onAutoSaved = options.onAutoSaved
    this.onUsage = options.onUsage
    this.timeoutMs = Math.max(1, Math.trunc(options.timeoutMs ?? 60_000))
    this.shutdownGraceMs = Math.max(0, Math.trunc(options.shutdownGraceMs ?? 1_500))
    this.idleMs = Math.max(1, Math.trunc(options.idleMs ?? DEFAULT_IDLE_FLUSH_MS))
    this.failureCooldownMs = Math.max(1, Math.trunc(options.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS))
    this.scheduler = options.scheduler ?? DEFAULT_SCHEDULER
    this.now = options.now ?? (() => Date.now())
  }

  /** 当前仍保留待处理 / 定时任务的会话数（测试与诊断用）。 */
  get trackedSessionCount(): number {
    return this.trackedSessions.size
  }

  trackSession(input: {
    sessionId: string
    getTurns: () => readonly ExtractorTurn[]
    workspaceId?: string | null
  }): void {
    if (this.disposed) return
    const sessionId = input.sessionId.trim()
    if (sessionId.length === 0) return
    const existing = this.trackedSessions.get(sessionId)
    if (existing !== undefined) {
      if (existing.timer !== null) this.scheduler.clearTimeout(existing.timer)
      this.trackedSessions.delete(sessionId)
    } else if (this.trackedSessions.size >= MAX_TRACKED_SESSIONS) {
      const oldestKey = this.trackedSessions.keys().next().value
      if (typeof oldestKey === 'string') {
        const oldest = this.trackedSessions.get(oldestKey)
        if (oldest !== undefined && oldest.timer !== null) this.scheduler.clearTimeout(oldest.timer)
        this.trackedSessions.delete(oldestKey)
        this.failureCooldownUntil.delete(oldestKey)
      }
    }
    const entry: TrackedSessionEntry = {
      sessionId,
      getTurns: input.getTurns,
      workspaceId: input.workspaceId ?? null,
      timer: null,
    }
    entry.timer = this.scheduler.setTimeout(() => {
      entry.timer = null
      void this.flushSession(sessionId).catch(() => undefined)
    }, this.idleMs)
    this.trackedSessions.set(sessionId, entry)
  }

  async flushSession(sessionId: string, options: { respectCooldown?: boolean } = {}): Promise<ExtractResult> {
    if (this.disposed) {
      return { status: 'skipped', reason: 'extractor-disposed', added: 0, updated: 0, skipped: 0, items: [] }
    }
    const entry = this.trackedSessions.get(sessionId)
    if (entry === undefined) {
      return { status: 'skipped', reason: 'untracked-session', added: 0, updated: 0, skipped: 0, items: [] }
    }
    if (entry.timer !== null) {
      this.scheduler.clearTimeout(entry.timer)
      entry.timer = null
    }
    const cooldownUntil = this.failureCooldownUntil.get(sessionId)
    if (cooldownUntil !== undefined) {
      if (options.respectCooldown === true && this.now() < cooldownUntil) {
        return { status: 'skipped', reason: 'cooldown', added: 0, updated: 0, skipped: 0, items: [] }
      }
      this.failureCooldownUntil.delete(sessionId)
    }
    if (!this.store.getSettings().autoExtractEnabled) {
      return { status: 'skipped', reason: 'disabled', added: 0, updated: 0, skipped: 0, items: [] }
    }
    const turns = entry.getTurns()
    if (turns.length === 0) {
      if (this.trackedSessions.get(sessionId) === entry && entry.timer === null) {
        this.trackedSessions.delete(sessionId)
      }
      return { status: 'skipped', reason: 'no-turns', added: 0, updated: 0, skipped: 0, items: [] }
    }
    const result = await this.maybeExtract({
      sessionId: entry.sessionId,
      turns,
      workspaceId: entry.workspaceId,
      thresholdOverride: 1,
    })
    const settledNoPending =
      result.status === 'extracted'
      || (result.status === 'skipped' && (result.reason === 'below-threshold' || result.reason === 'no-turns'))
    if (settledNoPending && this.trackedSessions.get(sessionId) === entry && entry.timer === null) {
      this.trackedSessions.delete(sessionId)
    }
    return result
  }

  /** 新建对话或切换到另一会话发消息时，给所有其它「有未提炼发言」的会话补提炼。 */
  async flushOtherSessions(activeSessionId?: string | null): Promise<ExtractResult[]> {
    if (this.disposed) return []
    const otherIds = [...this.trackedSessions.keys()].filter((id) => id !== activeSessionId)
    if (otherIds.length === 0) return []
    const settled = await Promise.allSettled(otherIds.map((id) => this.flushSession(id, { respectCooldown: true })))
    return settled
      .filter((item): item is PromiseFulfilledResult<ExtractResult> => item.status === 'fulfilled')
      .map((item) => item.value)
  }

  /** 后台调度入口：同一会话互斥，重复调用直接返回 locked。 */
  maybeExtract(input: {
    sessionId: string
    turns: readonly ExtractorTurn[]
    workspaceId?: string | null
    /** 补提炼场景传 1（只要有 ≥1 句未提炼发言即可），正常轮末默认走 `this.threshold`（3）。 */
    thresholdOverride?: number
  }): Promise<ExtractResult> {
    if (this.disposed) return Promise.resolve({ status: 'skipped', reason: 'extractor-disposed', added: 0, updated: 0, skipped: 0, items: [] })
    const existing = this.inflight.get(input.sessionId)
    if (existing !== undefined) return Promise.resolve({ status: 'locked', added: 0, updated: 0, skipped: 0, items: [] })
    const task = this.run(input).finally(() => {
      this.inflight.delete(input.sessionId)
    })
    this.inflight.set(input.sessionId, task)
    return task
  }

  /**
   * 优雅停机：中止在途模型调用，并且**有界等待**（默认 1500ms）。
   *
   * 为什么必须封顶：`dispose()` 之后要关独立库；若模型对 abort 不合作（第三方适配器常见），
   * 无界 `await` 会把进程关停卡死。超时后直接放弃等待——后台提炼本身是可丢失的工作。
   */
  async shutdown(): Promise<void> {
    this.disposed = true
    for (const entry of this.trackedSessions.values()) {
      if (entry.timer !== null) {
        this.scheduler.clearTimeout(entry.timer)
        entry.timer = null
      }
    }
    this.trackedSessions.clear()
    this.failureCooldownUntil.clear()
    for (const controller of this.controllers) controller.abort()
    const pending = Promise.allSettled([...this.inflight.values()])
    let timer: NodeJS.Timeout | undefined
    const grace = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.shutdownGraceMs)
      timer.unref?.()
    })
    try {
      await Promise.race([pending, grace])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      this.controllers.clear()
    }
  }

  private async run(input: {
    sessionId: string
    turns: readonly ExtractorTurn[]
    workspaceId?: string | null
    thresholdOverride?: number
  }): Promise<ExtractResult> {
    let chunkSeq: number | null = null
    try {
      const settings = this.store.getSettings()
      if (!settings.autoExtractEnabled) {
        return { status: 'skipped', reason: 'disabled', added: 0, updated: 0, skipped: 0, items: [] }
      }
      if (this.runModel === undefined) {
        return { status: 'skipped', reason: 'no-model', added: 0, updated: 0, skipped: 0, items: [] }
      }
      const effectiveThreshold = Math.max(1, Math.trunc(input.thresholdOverride ?? this.threshold))
      const watermark = this.store.getWatermark(input.sessionId)
      const fresh = input.turns
        .filter((turn) => Number.isFinite(turn.seq) && turn.seq > watermark.lastSeq && turn.text.trim().length > 0)
        .sort((left, right) => left.seq - right.seq)
      if (fresh.length < effectiveThreshold) {
        return { status: 'skipped', reason: 'below-threshold', added: 0, updated: 0, skipped: 0, items: [] }
      }
      if (!this.budgetAllows()) {
        return { status: 'skipped', reason: 'budget-exceeded', added: 0, updated: 0, skipped: 0, items: [] }
      }

      const total: ExtractResult = { status: 'extracted', added: 0, updated: 0, skipped: 0, items: [] }
      let pending = fresh
      for (let round = 0; round < MAX_CHUNKS_PER_RUN && pending.length > 0; round += 1) {
        const chunk = pending.slice(0, this.recentTurns)
        chunkSeq = chunk[chunk.length - 1]!.seq
        if (round > 0 && !this.budgetAllows()) return total
        const firstSeq = chunk[0]!.seq
        const context = input.turns
          .filter((turn) => Number.isFinite(turn.seq) && turn.seq < firstSeq && turn.text.trim().length > 0)
          .sort((left, right) => left.seq - right.seq)
          .slice(-EXTRACTOR_CONTEXT_TURNS)
        const result = await this.extractChunk(input, chunk, context)
        if (result.status !== 'extracted') return round === 0 ? result : total
        this.chunkFailures.delete(input.sessionId)
        total.added += result.added
        total.updated += result.updated
        total.skipped += result.skipped
        total.items.push(...result.items)
        if (result.items.length > 0) {
          try {
            this.onAutoSaved?.(result.items)
          } catch {
            // 通知失败不影响落库事实。
          }
        }
        pending = pending.slice(chunk.length)
      }
      this.failureCooldownUntil.delete(input.sessionId)
      return total
    } catch (error) {
      // 模型异常 / JSON 坏 → 水位线不推进（保留重试机会），并记一次失败。
      const reason = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)
      // 只有「模型给不出合格结果」才计入跳批；网络 / 超时等临时故障只冷却、下次重试，不丢这批发言。
      if (chunkSeq !== null && error instanceof ExtractionFormatError) {
        const previous = this.chunkFailures.get(input.sessionId)
        const count = previous !== undefined && previous.seq === chunkSeq ? previous.count + 1 : 1
        if (count >= MAX_CHUNK_FAILURES) {
          this.chunkFailures.delete(input.sessionId)
          try {
            this.store.setWatermark(input.sessionId, { lastSeq: chunkSeq })
          } catch {
            // 写水位失败时保留下次重试。
          }
          this.failureCooldownUntil.delete(input.sessionId)
          return { status: 'failed', reason: `连续 ${MAX_CHUNK_FAILURES} 次提炼失败，已跳过这一批：${reason}`.slice(0, 300), added: 0, updated: 0, skipped: 0, items: [] }
        }
        this.chunkFailures.set(input.sessionId, { seq: chunkSeq, count })
      }
      this.failureCooldownUntil.set(input.sessionId, this.now() + this.failureCooldownMs)
      return { status: 'failed', reason, added: 0, updated: 0, skipped: 0, items: [] }
    }
  }

  /** 提炼一批发言并落库；格式不合格会当场提醒重试一次，仍不合格则抛出由上层记失败。 */
  private async extractChunk(
    input: { sessionId: string; workspaceId?: string | null },
    chunk: readonly ExtractorTurn[],
    context: readonly ExtractorTurn[] = [],
  ): Promise<ExtractResult> {
    const latestSeq = chunk[chunk.length - 1]!.seq
    const recent = chunk
    const allowedScopes = allowedScopesOf(input.workspaceId ?? null)
    /**
     * 候选记忆必须与召回 / 工具同一口径：`global` + 当前工作区，
     * 先按本轮发言关键词检索相关旧记忆再与近期条目合并去重（避免 20+ 条后漏掉早年记忆）。
     */
    const queryText = recent.map((turn) => turn.text).join('\n')
    const related = selectDeduplicationCandidates(this.store, {
      query: queryText,
      scopes: allowedScopes,
      relevantLimit: 15,
      recentLimit: 15,
      maxTotal: 25,
    })
    const existingLines = related.length === 0
      ? '（暂无已有记忆）'
      : related.map((row) => `- id=${row.id} [${row.category}] subject=${row.subject ?? '未知'} scope=${row.scope} 话题=${row.summary} 标签=${row.tags.join('、')} ${row.content}${validityNoteForModel(row)}`).join('\n')
    const user = [
      ...(context.length === 0
        ? []
        : [
            '【前情（同一对话里更早的几句，只用来判断是谁的事、在说什么，不要从这里提取）】',
            ...context.map((turn) => `- ${turn.text.slice(0, EXTRACTOR_CONTEXT_CHARS)}`),
            '',
          ]),
      '【最近几轮用户原话】（北京时间）',
      ...recent.map((turn, index) => {
        const said = typeof turn.at === 'number' && Number.isFinite(turn.at) ? `，说于 ${formatSaidAtForModel(turn.at)}` : ''
        return `第${index + 1}轮（seq ${turn.seq}${said}）：${turn.text.slice(0, 1_000)}`
      }),
      '',
      '【已有个人记忆（用于判断覆盖 / 重复，不要重复添加）】',
      existingLines,
      '',
      '请只输出 JSON 数组。',
    ].join('\n')

    let retried = false
    let entries: ModelEntry[]
    let raw = await this.callModel(input.sessionId, user)
    if (raw === null) return { status: 'skipped', reason: 'extractor-disposed', added: 0, updated: 0, skipped: 0, items: [] }
    try {
      entries = parseModelEntries(raw)
    } catch (error) {
      if (!(error instanceof ExtractionFormatError)) throw error
      if (!this.budgetAllows()) throw error
      retried = true
      raw = await this.callModel(input.sessionId, `${user}\n\n${EXTRACTOR_FORMAT_NUDGE}`)
      if (raw === null) return { status: 'skipped', reason: 'extractor-disposed', added: 0, updated: 0, skipped: 0, items: [] }
      entries = parseModelEntries(raw)
    }
    const scope = input.workspaceId ? 'workspace:' + input.workspaceId : 'global'
    const verified: VerifiedEntry[] = []
    const issues: Array<{ correctionIndex: number; reason: string; entry: ModelEntry; fallback?: VerifiedEntry }> = []
    for (const entry of entries) {
      const value = verifyEntry(entry, recent, related, scope)
      if (value === 'skip') continue
      if (typeof value !== 'string' && topicTitle(value.summary) && value.summary !== value.content) verified.push(value)
      else issues.push({ correctionIndex: issues.length, entry,
        reason: typeof value === 'string' ? value : 'summary 仅填 2～6 字话题名，不能包含结论或具体细节',
        fallback: typeof value === 'string' ? undefined : value })
    }
    // 格式和定向纠正共用一次重试。只接收对应问题的结果，标题修复不允许变更事实。
    if (issues.length && !retried && !this.disposed && this.store.getSettings().autoExtractEnabled && this.budgetAllows()) {
      const request = issues.map(({ correctionIndex, reason, entry }) => ({ correctionIndex, reason, content: entry.content, sourceSeq: entry.sourceSeq }))
      try {
        const fixed = await this.callModel(input.sessionId, user + '\n【定向纠正】只返回下列问题条目，带上 correctionIndex，无法确认就跳过。\n' + JSON.stringify(request))
        if (fixed !== null) {
          for (const [index, entry] of parseModelEntries(fixed).entries()) {
            const issue = issues[entry.correctionIndex ?? index]
            if (!issue || entry.action === 'skip') continue
            const sameEvidence = entry.correctionIndex !== undefined && entry.sourceSeq === issue.entry.sourceSeq
              && !!entry.evidence && issue.entry.evidence === entry.evidence
            if (issue.entry.content !== entry.content && !sameEvidence) continue
            if (issue.fallback) {
              if (topicTitle(entry.summary)) issue.fallback.summary = entry.summary
            } else {
              const value = verifyEntry(entry, recent, related, scope)
              if (typeof value !== 'string') issue.fallback = value
            }
          }
        }
      } catch {
        // 纠正服务不可用时仍保留已验证事实，标题由存储层兜底。
      }
    }
    for (const issue of issues) if (issue.fallback) verified.push(issue.fallback)
    if (this.disposed || !this.store.getSettings().autoExtractEnabled) {
      return { status: 'skipped', reason: this.disposed ? 'extractor-disposed' : 'disabled', added: 0, updated: 0, skipped: 0, items: [] }
    }

    const items: AutoSavedItem[] = []
    let added = 0
    let updated = 0
    const groups = combineFragments(verified)
    let skipped = entries.length - groups.length
    for (const entry of groups) {
      const old = entry.target
      const autoPin = entry.critical === true && entry.nature !== 'exception'
        && (entry.subject === 'self' || (entry.subject === 'family' && entry.nature === 'long_term'))
      const supplement = old && entry.operation === 'supplement'
      const content = supplement ? appendSupplement(old.content, entry.content) : entry.content
      if (supplement && content === old.content) { skipped++; continue }
      try {
        const result = this.store.save({
          content, category: entry.category, scope, allowedScopes,
          summary: entry.summary, tags: supplement ? [...old.tags, ...(entry.tags ?? [])] : entry.tags,
          pinned: autoPin || old?.pinned === true, pinnedSource: 'critical',
          source: 'auto', sourceSessionId: input.sessionId, sources: entry.sources, nature: entry.nature,
          subject: entry.subject, safetyCritical: entry.safetyCritical, replacesId: old?.id,
          expectedTarget: old, ...entry.validity,
        })
        if (result.merged) { skipped++; continue }
        if (old) updated++
        else added++
        items.push({ kind: old ? 'updated' : 'added', memory: result.memory, item: toToolItem(result.memory, this.store.todayDate()) })
      } catch {
        skipped++
      }
    }
    this.store.setWatermark(input.sessionId, { lastSeq: latestSeq })
    if (this.store.listPendingPins().length > 0) await this.consolidatePinned(input.sessionId)
    return { status: 'extracted', added, updated, skipped, items }
  }

  private async consolidatePinned(sessionId: string): Promise<void> {
    try {
      const pinned = this.store.list({ limit: 500 })
        .filter((row) => row.pinned && row.status === 'active' && row.subject !== null && row.subject !== 'other' && !row.safetyCritical && !safetySignal(row.content))
      if (pinned.length < 2) return
      /**
       * 节流（独立验收 P1）：常驻和待补的组合与上次尝试时一样，说明上次已经判过「没有可合并的」，
       * 不再重复调用模型——否则常驻长期满着时，每批提炼都会多一次模型调用。
       */
      const signature = [
        ...pinned.map((row) => row.id).sort(),
        '|',
        ...this.store.listPendingPins().map((row) => row.id).sort(),
      ].join(',')
      if (this.store.getMeta(PINNED_CONSOLIDATION_SIGNATURE_KEY) === signature) return
      if (!this.budgetAllows()) return
      this.store.setMeta(PINNED_CONSOLIDATION_SIGNATURE_KEY, signature)
      const user = [
        '常驻记忆已满。下面是全部常驻记忆，请找出说的是同一话题、合成一条也不会丢失任何信息的几组（每组至少 2 条）。',
        '仅限相同具体对象、范围、有效期，标题为2～6字话题名。合并后的 content 必须保留每条原有的全部事实；拿不准就不要合并。没有可合并的就输出 []。',
        '严格只输出 JSON 数组：[{"ids":["id1","id2"],"content":"合并后的一句或几句话","summary":"话题标题","category":"preference|profile|project|lesson"}]',
        '',
        ...pinned.map((row) => `- id=${row.id} [${row.category}]（${row.summary}，${row.subject}，${row.scope}）${row.content}${validityNoteForModel(row)}`),
      ].join('\n')
      const raw = await this.callModel(sessionId, user, PINNED_CONSOLIDATION_SYSTEM_PROMPT)
      if (raw === null) return
      // 模型跑的这段时间里，用户可能关掉了「自动整理」或正在关停：不再改动常驻。
      if (this.disposed || !this.store.getSettings().autoExtractEnabled) return
      const known = new Map(pinned.map((row) => [row.id, row]))
      const used = new Set<string>()
      for (const value of parseModelArray(raw)) {
        if (typeof value !== 'object' || value === null) continue
        const record = value as Record<string, unknown>
        const ids = Array.isArray(record.ids)
          ? [...new Set(record.ids.filter((id): id is string => typeof id === 'string' && known.has(id) && !used.has(id)))]
          : []
        const content = typeof record.content === 'string' ? record.content.trim() : ''
        const category = typeof record.category === 'string' && (PERSONAL_MEMORY_CATEGORIES as readonly string[]).includes(record.category)
          ? record.category as PersonalMemoryCategory
          : undefined
        if (!Array.isArray(record.ids) || ids.length !== record.ids.length || ids.length < 2 || !content || !category) continue
        try {
          this.store.mergePinned({
            ids,
            expectedSources: ids.map((id) => known.get(id)!),
            content,
            ...(typeof record.summary === 'string' && record.summary.trim().length > 0 ? { summary: record.summary.trim() } : {}),
            category,
          })
          for (const id of ids) used.add(id)
        } catch {
          // 单组合并失败（如作用范围不同）跳过，不影响其它组。
        }
      }
    } catch {
      // 合并是锦上添花：模型失败 / 格式不合格都只是这次不合并。
    } finally {
      try {
        this.store.fillPendingCriticalPins()
      } catch {
        // 补位失败不影响本次提炼结果，下次再补。
      }
    }
  }

  /** 预算门禁：未配置视为放行；检查本身出错视为不放行。 */
  private budgetAllows(): boolean {
    if (this.budgetCheck === undefined) return true
    try {
      return this.budgetCheck() === true
    } catch {
      return false
    }
  }

  /** 调一次轻模型（硬超时 + 用量入账）；停机中返回 null。 */
  private async callModel(sessionId: string, user: string, system: string = EXTRACTOR_SYSTEM_PROMPT): Promise<string | null> {
    if (this.runModel === undefined) throw new Error('没有可用的提炼模型')
    const controller = new AbortController()
    this.controllers.add(controller)
    let raw = ''
    let usage: unknown
    try {
      /**
       * 硬超时：不依赖模型遵守 `signal`。
       * 适配器可能吞掉 abort、或者卡在读 socket 上；`Promise.race` 让调用方拿回控制权。
       */
      let timer: NodeJS.Timeout | undefined
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort()
          reject(new Error(`提炼超时（${Math.round(this.timeoutMs / 1000)} 秒内模型没有返回）`))
        }, this.timeoutMs)
        timer.unref?.()
      })
      try {
        const result = await Promise.race([
          this.runModel({
            system,
            user,
            maxTokens: EXTRACTOR_MAX_OUTPUT_TOKENS,
            timeoutMs: this.timeoutMs,
            signal: controller.signal,
            sessionId,
          }),
          timeout,
        ])
        if (typeof result === 'string') raw = result
        else {
          raw = result.text
          usage = result.usage
        }
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    } finally {
      this.controllers.delete(controller)
    }
    if (this.disposed) return null
    // 用量先入账（即使随后被关掉开关或输出不合格，这次模型调用确实发生了，成本不能凭空消失）。
    if (usage !== undefined && this.onUsage !== undefined) {
      try {
        this.onUsage(usage, { sessionId })
      } catch {
        // 记账失败不影响提炼结果；绝不向主对话抛错。
      }
    }
    return raw
  }

}
