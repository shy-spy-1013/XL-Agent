import { beijingDateOf, isMemoryDate } from './calendar.ts'
import { memorySubject, safetySignal, sameOwner, type MemorySubject } from './safety.ts'
import { isDeepStrictEqual } from 'node:util'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { redactText } from '@personal/backup'

export { beijingDateOf, isMemoryDate } from './calendar.ts'


export const PERSONAL_MEMORY_CATEGORIES = ['preference', 'profile', 'project', 'lesson'] as const
export type PersonalMemoryCategory = (typeof PERSONAL_MEMORY_CATEGORIES)[number]

export const PERSONAL_MEMORY_SOURCES = ['user', 'agent', 'auto'] as const
export type PersonalMemorySource = (typeof PERSONAL_MEMORY_SOURCES)[number]

export type PersonalMemoryStatus = 'active' | 'archived'

export type PersonalMemoryPinnedSource = 'user' | 'auto' | 'critical'

export type PersonalMemorySummarySource = 'model' | 'fallback'

export const MEMORY_NATURES = ['long_term', 'recent', 'one_off', 'exception'] as const
export type MemoryNature = typeof MEMORY_NATURES[number]
export interface MemoryEvidence {
  sourceSeq: number
  evidence: string
}

export interface PersonalMemoryRow {
  /** 与 sourceSessionId 配套，旧记录不猜测证据。 */
  sourceSeq: number | null
  evidence: string | null
  sources: MemoryEvidence[]
  nature: MemoryNature | null
  id: string
  content: string
  /** 话题型简短标题（新写入 2～6 字）。 */
  summary: string
  /** 标题来源：`'model'`（模型/显式指定）| `'fallback'`（分类与场景）。 */
  summarySource: PersonalMemorySummarySource
  /** 场景标签（2–4 个；缺省空数组）。 */
  tags: string[]
  category: PersonalMemoryCategory
  scope: string
  scopeLabel: string
  pinned: boolean
  safetyCritical: boolean
  subject: MemorySubject | null
  pinnedSource: PersonalMemoryPinnedSource | null
  pinPending: boolean
  saidAt: number | null
  validFrom: string | null
  validUntil: string | null
  timeUncertain: boolean
  /** 用户手动取消置顶 / 撤销自动晋升后永久阻止该条再次自动晋升。 */
  autoPromoteBlocked: boolean
  source: PersonalMemorySource
  sourceSessionId: string | null
  sourceTurn: number | null
  status: PersonalMemoryStatus
  replacesId: string | null
  recallCount: number
  lastRecalledAt: number | null
  createdAt: number
  updatedAt: number
}

export interface SaveMemoryInput {
  readonly id?: string
  sources?: readonly MemoryEvidence[]
  nature?: MemoryNature
  /** 模型看到的原条，写锁内再次核实，避免用过时正文覆盖用户编辑。 */
  expectedTarget?: PersonalMemoryRow
  content: string
  category: PersonalMemoryCategory
  summary?: string
  tags?: readonly string[]
  scope?: string
  scopeLabel?: string
  pinned?: boolean
  safetyCritical?: boolean
  subject?: MemorySubject
  pinnedSource?: 'user' | 'critical'
  saidAt?: number | null
  validFrom?: string | null
  validUntil?: string | null
  timeUncertain?: boolean
  source?: PersonalMemorySource
  sourceSessionId?: string | null
  sourceTurn?: number | null
  /** 新事实替换旧事实：同事务把旧条归档。 */
  replacesId?: string | null
  /**
   * 允许写入 / 替换的作用域白名单（`global` + 当前会话已绑定的 `workspace:<id>`）。
   *
   * 传了就是**硬边界**：新条目的 `scope`、以及 `replacesId` 指向的旧条目，都必须在白名单内，
   * 否则直接报错——绝不允许工作区 A 覆盖工作区 B 的记忆。
   */
  allowedScopes?: readonly string[]
}

export interface SaveMemoryResult {
  memory: PersonalMemoryRow
  /** 同作用域存在规范化文本完全一致的 active 条目 → 合并（不新建）。 */
  merged: boolean
  /** `replacesId` 实际归档的旧条 id。 */
  replacedId: string | null
  pinDeferred?: boolean
}

export interface UpdateMemoryPatch {
  content?: string
  summary?: string
  tags?: readonly string[]
  category?: PersonalMemoryCategory
  scope?: string
  scopeLabel?: string
  pinned?: boolean
  validFrom?: string | null
  validUntil?: string | null
  timeUncertain?: boolean
}

export interface RestoreMemoryResult {
  memory: PersonalMemoryRow
  /** 恢复时置顶已满 → 自动降级为不置顶。 */
  pinDropped: boolean
  message: string
}

export interface ListMemoryInput {
  category?: PersonalMemoryCategory
  scope?: string
  /** 作用域白名单（与 `scope` 同时出现时取交集；空数组 = 什么都不返回）。 */
  scopes?: readonly string[]
  query?: string
  includeArchived?: boolean
  limit?: number
}

export interface PersonalMemorySettings {
  autoExtractEnabled: boolean
}

export interface RecallWatermark {
  lastSeq: number
  inFlight?: boolean
}

export const PINNED_LIMIT = 20
export const AUTO_PROMOTE_MIN_SESSIONS = 3
export const AUTO_PROMOTE_MIN_DAYS = 3
export const AUTO_PROMOTE_CATEGORIES: readonly PersonalMemoryCategory[] = ['preference', 'profile']
export const MAX_CONTENT_LENGTH = 500
const LEGACY_SUMMARY_LENGTH = 20
export const MAX_SUMMARY_LENGTH = 6
export const FALLBACK_SUMMARY_LENGTH = MAX_SUMMARY_LENGTH
export const MAX_TAGS_COUNT = 4
export const MAX_TAG_LENGTH = 12
/** 作用范围标签（`scopeLabel`）长度上限：它会被写进 SQLite / FTS / Markdown 导出。 */
export const MAX_SCOPE_LABEL_LENGTH = 60
const FTS_REPLACEMENT = '[已脱敏凭证]'

/**
 * 纯凭证赋值前缀（键名 + 分隔符）：`api_key=` / `password:` / `Authorization: Bearer` 等。
 *
 * 脱敏后剩下的往往只有这些「键名 + 冒号」噪声；判定「还有没有有效语义」时必须一起剥掉，
 * 否则 `API_KEY=sk-xxxx` 脱敏后还剩 `API_KEY=`，会被误当成一条有意义的记忆存下来。
 */
const CREDENTIAL_ASSIGNMENT_PREFIX =
  /(?:api[_\-\s]?key|apikey|access[_\-\s]?key|secret[_\-\s]?key|client[_\-\s]?secret|secret|token|passw(?:or)?d|passwd|pwd|bearer|authorization|cookie|set-cookie|private[_\-\s]?key)\s*[:=：]\s*['"“”‘’]?/giu

/**
 * 环境变量 / 头字段形态的「键名 + 分隔符」噪声。
 *
 * 例：`FOO_TOKEN=` / `AWS_SECRET_ACCESS_KEY=` / `Cookie:` / `Set-Cookie:` / `Authorization:`。
 * 脱敏后往往只剩这些键名；判定「还有没有有效语义」时必须一起剥掉，否则整条纯凭证赋值
 * 会被误当成一条有意义的记忆存下来。
 */
const ASSIGNMENT_NAME_NOISE: readonly RegExp[] = [
  // 带连字符的头字段名（`Set-Cookie:`）必须整段剥掉，否则会残留 `Set` 被当成有效语义。
  /\b(?:set-cookie|cookie|authorization|proxy-authorization|www-authenticate)\s*[:=]\s*['"“”‘’]?/giu,
  /\b[A-Za-z_][A-Za-z0-9_]*\s*[:=]\s*['"“”‘’]?/giu,
  /\bBearer\s+/giu,
]

/**
 * 剥掉脱敏占位符、凭证赋值前缀与所有空白 / 标点 / 符号后，判断还剩多少「有效语义」。
 *
 * 空串 = 这条内容除了凭证什么都不剩（必须拒收）。
 */
export function meaningfulResidueOf(text: string): string {
  let output = String(text ?? '')
    .replaceAll(FTS_REPLACEMENT, '')
    .replaceAll('[REDACTED]', '')
  /**
   * 先剥「整段键名 + 分隔符」，否则 `FOO_TOKEN=` 会被凭证前缀规则只吃掉 `TOKEN=`，
   * 留下 `FOO_` 被当成有效语义（这正是纯环境变量赋值漏拒的根因）。
   */
  for (const pattern of ASSIGNMENT_NAME_NOISE) output = output.replace(pattern, '')
  output = output.replace(CREDENTIAL_ASSIGNMENT_PREFIX, '')
  return output.replace(/[\s\p{P}\p{S}]/gu, '')
}

/**
 * 凭证赋值（含带引号 / 短值 / 环境变量形态）。
 *
 * 既有 `@personal/backup` 的 credential-assignment 只红 **8 位以上**的值，
 * 于是 `password="abc"` / `pwd='123'` 这类短密码会原样留下；这里补一条更宽但键名受限的规则：
 * 只有键名明确指向凭证（KEY / TOKEN / SECRET / PASSWORD / PWD / COOKIE / AUTH）才脱敏，
 * 避免把普通 `分类: 习惯偏好` 之类的内容误红。
 */
const CREDENTIAL_ASSIGNMENT_WITH_VALUE =
  /(\b(?:[A-Za-z_][A-Za-z0-9_]*)?(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|COOKIE|AUTH)[A-Za-z0-9_]*\b\s*[:=：]\s*)(['"“”‘’]?)([A-Za-z0-9_\-./+!@#$%^&*]{1,256})\2/giu

/** 在 `@personal/backup` 既有规则之外补的个人记忆增量规则（URL 明文密码 / ark / 短 Bearer）。 */
const EXTRA_SECRET_PATTERNS: readonly RegExp[] = [
  // scheme://user:password@host → 只红密码，保留用户名与主机（人还能看懂是哪条链接）。
  /\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)([^\s@/]+)(@)/giu,
  // 火山方舟 / 常见的 `ark-...` 凭据形态。
  /\bark-[A-Za-z0-9_-]{10,}\b/gu,
  // Bearer 短令牌：既有规则只红 ≥8 位，这里按任何长度保守脱敏。
  /\bBearer\s+[A-Za-z0-9._~+/=-]+/giu,
]

/**
 * 强制脱敏：命中即替换为 `[已脱敏凭证]`。
 *
 * 复用 `@personal/backup` 的保守规则集（私钥整块 / Bearer / sk- / ghp_ / 键值赋值 / env），
 * 再补两条个人记忆常见规则；`[REDACTED]` 统一映射为中文占位符（面向用户不露英文黑话）。
 */
export function sanitizeMemoryContent(input: string): { text: string; redactions: number; rejected: boolean } {
  let output = String(input ?? '')
  let redactions = 0
  output = output.replace(CREDENTIAL_ASSIGNMENT_WITH_VALUE, (_whole, prefix: string, quote: string) => {
    redactions += 1
    return `${prefix}${quote}${FTS_REPLACEMENT}${quote}`
  })
  for (const pattern of EXTRA_SECRET_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags)
    if (regex.source.includes('://')) {
      output = output.replace(regex, (_whole, prefix: string, _secret: string, at: string) => {
        redactions += 1
        return `${prefix}${FTS_REPLACEMENT}${at}`
      })
    } else {
      output = output.replace(regex, () => {
        redactions += 1
        return FTS_REPLACEMENT
      })
    }
  }
  const redacted = redactText(output)
  output = redacted.text
  redactions += redacted.report.redactions
  output = output.replaceAll('[REDACTED]', FTS_REPLACEMENT)
  return { text: output, redactions, rejected: meaningfulResidueOf(output).length === 0 }
}

const SPOKEN_SECRET_KEYWORDS = /(?:密码|口令|暗码|验证码|校验码|动态码|取件码|提货码|开门码|密钥|pin\s*码|\bpin\b|password|passcode)/giu
const SECRET_UNIT_AFTER = /^\s*(?:年|月|日|号|位|个|次|岁|元|块|分钟|小时|天)/u

export function containsSpokenSecret(text: string): boolean {
  const source = String(text ?? '').normalize('NFKC')
  for (const match of source.matchAll(SPOKEN_SECRET_KEYWORDS)) {
    const start = (match.index ?? 0) + match[0].length
    // 数字中间夹空格（「382 915」）按一串算。
    const windowText = source.slice(start, start + 12 + 32).replace(/(\d)[ \u3000]+(?=\d)/gu, '$1')
    // 路径、文件名、邮箱这类带符号的整串不算口令（「~/.ssh/id_ed25519」）。
    const tokens = windowText.matchAll(/[A-Za-z0-9_./~@:\\-]+/gu)
    for (const token of tokens) {
      if ((token.index ?? 0) > 12) break
      const value = token[0]
      if (!/^[A-Za-z0-9]+$/u.test(value)) continue
      // 手机号不是口令（「验证码发到 13812345678」）。
      if (/^1[3-9]\d{9}$/u.test(value)) continue
      const digits = value.replace(/\D/gu, '').length
      const isCode = (digits === value.length && value.length >= 4) || (value.length >= 6 && digits >= 2)
      if (!isCode) continue
      const after = windowText.slice((token.index ?? 0) + value.length)
      if (digits === value.length && SECRET_UNIT_AFTER.test(after)) continue
      return true
    }
  }
  return false
}

export const SPOKEN_SECRET_REJECTION = '这条内容含密码、验证码等口令，按规定不记。如果里面还有别的值得记的事，请去掉口令后只记那部分。'

/** 规范化文本：NFKC + 折叠空白；长度按 Unicode 码点计。 */
export function normalizeMemoryContent(input: string): string {
  return String(input ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim()
}

export function contentLengthOf(text: string): number {
  return [...text].length
}

// 标题会常驻目录。只采用话题词或名词性结尾，不直接展示原文、标签或金额。
export function topicTitle(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\p{Script=Han}{2,6}$/u.test(value)
    || /(?<!周)[零〇一二三四五六七八九十百千万亿元块]|喜欢|爱吃|不|禁止|必须|只能|改为|改成|需要|先.+后|住在|过敏(?!情况$)|忌食|脱产|少糖|无糖|加糖|严重|每天|周末去/u.test(value)) return false
  if (value.includes('过敏')) return /^(?:家人|本人|女儿|儿子|妈妈|爸爸)?过敏情况$/u.test(value)
  if (/我|本人|已婚|未婚|离异|在.+工作|忌吃|只喝|只吃|常喝|爱喝|的预算/u.test(value)) return false
  return /(?:规划|节奏|口味|情况|习惯|偏好|忌口|格式|安排|选择|计划|要求|风格|方式|进度|项目|工作|职业|健康|饮食|用药|限制|禁忌|时间|地点|城市|位置|住所|地址|背景|近况|经验|教训|兴趣|活动|爱好|预算|开支|费用|财务|目标|方向|学习|运动|检查|家长会|周报|月报|咖啡|茶饮|出行|日程|作息|提醒|安全|电池|保险|车险|语言|主题|策略|原则|规则|关系|资料|信息|设置|需求|沟通|回答|讲解|阅读|写作|技能|研究|论文|任务|反馈|事项)$/u.test(value)
}

export function fallbackSummaryOf(content: string, category: PersonalMemoryCategory = 'profile', tags: readonly string[] = []): string {
  const scene = [...tags, content].join(' ')
  if (safetySignal(content)) return /过敏/u.test(content) ? '过敏情况' : '用药限制'
  if (/咖啡|美式|拿铁/u.test(scene)) return '咖啡口味'
  if (/饮食|口味|忌口|吃|喝|餐/u.test(scene)) return '饮食口味'
  if (/职业|求职|转行/u.test(scene)) return '职业规划'
  if (/讲解|解释/u.test(scene)) return '讲解节奏'
  if (/回答|回复|汇报|周报/u.test(scene)) return '回复格式'
  return { preference: '个人偏好', profile: '个人背景', project: '项目进度', lesson: '经验教训' }[category]
}

function truncateCodePoints(text: string, limit: number): string {
  const chars = [...text]
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit).join('')
}

function prepareSummary(raw: unknown, content: string, category: PersonalMemoryCategory, tags?: readonly string[]): Pick<PersonalMemoryRow, 'summary' | 'summarySource'> {
  const title = typeof raw === 'string' ? normalizeMemoryContent(raw) : ''
  return topicTitle(title) && title !== content
    ? { summary: title, summarySource: 'model' }
    : { summary: fallbackSummaryOf(content, category, tags), summarySource: 'fallback' }
}

function prepareTags(rawTags: unknown): string[] {
  if (!Array.isArray(rawTags)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of rawTags) {
    if (typeof raw !== 'string') continue
    const normalized = normalizeMemoryContent(raw)
    if (normalized.length === 0) continue
    const sanitized = sanitizeMemoryContent(normalized)
    if (sanitized.rejected) continue
    const tag = truncateCodePoints(sanitized.text.trim(), MAX_TAG_LENGTH)
    if (tag.length === 0) continue
    const key = tag.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(tag)
    if (result.length >= MAX_TAGS_COUNT) break
  }
  return result
}

function parseStoredTags(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return prepareTags(parsed)
  } catch {
    return []
  }
}

/** 去空格标点小写的比较键（近重复合并口径）。 */
export function dedupeKeyOf(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
}

// 只折叠明确等价的偏好引导词，保留否定、程度之外的数量与具体限制。
export function preferenceKey(text: string): string {
  return dedupeKeyOf(text).replace(/^(?:用户本人|本人|用户|我|自己)?(?:最喜欢|喜欢|偏爱|最爱|偏好)/u, '喜欢')
}

export function normalizeScope(input: string | undefined, fallbackWorkspaceId?: string | null): string {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw.length === 0) return fallbackWorkspaceId !== undefined && fallbackWorkspaceId !== null && fallbackWorkspaceId.length > 0
    ? `workspace:${fallbackWorkspaceId}`
    : 'global'
  if (raw === 'global') return 'global'
  if (raw.startsWith('workspace:')) {
    const id = raw.slice('workspace:'.length).trim()
    if (id.length === 0) throw new Error('记忆作用域不合法：workspace: 后必须写明工作区标识')
    /**
     * 工作区标识只允许安全字符集：它会被原样写进 SQLite 的 `scope` 列。
     * 放行任意字符串等于给「把凭证塞进作用域」留侧门（`workspace:sk-...` / `workspace:AKIA...`）。
     * 这里做严格白名单：字符集 + 长度 + 明显的 AWS / 密钥前缀形态一律拒绝。
     */
    const looksLikeCredential =
      /(?:^|[-_.:])(?:sk|ark|ghp|gho|ghu|ghs|ghr|xoxb|xoxp|akia|asia)[-_]/iu.test(id)
      || /(?:AKIA|ASIA)[0-9A-Z]{16}/u.test(id)
      || /(?:^|[-_.:])eyJ[A-Za-z0-9_-]{6,}/u.test(id)
    if (id.length > 64 || !/^[\w.@:-]+$/u.test(id) || looksLikeCredential) {
      throw new Error('记忆作用域不合法：工作区标识只能包含字母、数字、下划线、短横线、点与冒号')
    }
    return `workspace:${id}`
  }
  throw new Error('记忆作用域不合法：只能是 global 或 workspace:<工作区标识>')
}

export function truncateScopeLabel(text: string, limit = MAX_SCOPE_LABEL_LENGTH): string {
  const chars = [...String(text ?? '')]
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit).join('')
}

export function defaultScopeLabel(scope: string): string {
  if (scope === 'global') return '所有对话'
  return truncateScopeLabel(`工作区 ${scope.slice('workspace:'.length)}`)
}

/**
 * 某次会话允许触达的作用域集合（`global` + 当前绑定工作区）。
 *
 * 唯一口径：工具的检索 / 忘掉 / 覆盖、后台提炼的候选与替换、网页写入的替换校验全都用它，
 * 绝不出现「工作区 A 能改工作区 B」的路径。
 */
export function allowedScopesOf(workspaceId?: string | null): string[] {
  return workspaceId !== undefined && workspaceId !== null && workspaceId.length > 0
    ? ['global', `workspace:${workspaceId}`]
    : ['global']
}

export function isScopeAllowed(scope: string, allowed: readonly string[]): boolean {
  return allowed.includes(scope)
}

export function categoryLabel(category: PersonalMemoryCategory): string {
  switch (category) {
    case 'preference':
      return '习惯偏好'
    case 'profile':
      return '个人背景'
    case 'project':
      return '项目与事'
    case 'lesson':
      return '经验踩坑'
  }
}

export type MemoryTimeState = 'none' | 'current' | 'future' | 'expired' | 'uncertain'

export function memoryTimeStateOf(
  row: { validFrom: string | null; validUntil: string | null; timeUncertain: boolean },
  today: string,
): MemoryTimeState {
  if (row.validUntil !== null && row.validUntil < today) return 'expired'
  if (row.validFrom !== null && row.validFrom > today) return 'future'
  if (row.validFrom !== null || row.validUntil !== null) return 'current'
  return row.timeUncertain ? 'uncertain' : 'none'
}

/** 工具原文与独立安全区共用完整时间线。旧库只有记录日期时，不把它当作说话日期。 */
export function memoryTimeline(row: PersonalMemoryRow, today: string): string {
  const state = memoryTimeStateOf(row, today)
  const status = {
    future: '未生效', current: '生效中', expired: '已过期（历史信息，不再作为现行禁令）',
    uncertain: '期限不明', none: '期限不明（未记录起止，不得推定已过期）',
  }[state]
  return [
    `记录日期 ${beijingDateOf(row.createdAt)}`, `说话日期 ${row.saidAt === null ? '未知' : beijingDateOf(row.saidAt)}`,
    `有效期 ${row.validFrom ?? '未知'} 至 ${row.validUntil ?? '未知'}（含当日）`,
    `当前北京时间日期 ${today}`, `时效状态 ${status}`,
  ].join('，')
}

function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`
}

export function memoryTimeNoteOf(
  row: { saidAt: number | null; validFrom: string | null; validUntil: string | null; timeUncertain: boolean },
  today: string,
): string | undefined {
  const state = memoryTimeStateOf(row, today)
  const saidOn = row.saidAt === null ? null : beijingDateOf(row.saidAt)
  switch (state) {
    case 'expired':
      return `已过期：${monthDay(row.validUntil as string)}结束，是之前的事`
    case 'future':
      return `${monthDay(row.validFrom as string)}起${row.validUntil === null ? '' : `，到${monthDay(row.validUntil)}`}`
    case 'current':
      return row.validUntil === null ? '近况' : `近况，有效到${monthDay(row.validUntil)}`
    case 'uncertain':
      return saidOn === null ? '近况，时间不确定' : `你于${monthDay(saidOn)}提到，时间不确定`
    default:
      return undefined
  }
}

function normalizeValidity(from: unknown, until: unknown): { validFrom: string | null; validUntil: string | null } {
  let validFrom = isMemoryDate(from) ? from : null
  let validUntil = isMemoryDate(until) ? until : null
  if (validFrom !== null && validUntil !== null && validFrom > validUntil) [validFrom, validUntil] = [validUntil, validFrom]
  return { validFrom, validUntil }
}

function isCategory(value: unknown): value is PersonalMemoryCategory {
  return typeof value === 'string' && (PERSONAL_MEMORY_CATEGORIES as readonly string[]).includes(value)
}

function isSource(value: unknown): value is PersonalMemorySource {
  return typeof value === 'string' && (PERSONAL_MEMORY_SOURCES as readonly string[]).includes(value)
}

interface RawRow {
  id: string
  content: string
  summary?: string | null
  summary_source?: string | null
  tags?: string | null
  category: string
  scope: string
  scope_label: string
  pinned: number
  pinned_source?: string | null
  auto_promote_blocked?: number | null
  source: string
  source_session_id: string | null
  source_turn: number | null
  status: string
  replaces_id: string | null
  safety_critical?: number
  evidence_json?: string | null
  nature?: string | null
  subject?: string | null
  said_at?: number | null
  valid_from?: string | null
  valid_until?: string | null
  time_uncertain?: number | null
  recall_count: number
  last_recalled_at: number | null
  created_at: number
  updated_at: number
}

function toPinnedSource(raw: unknown, pinned: boolean): PersonalMemoryPinnedSource | null {
  if (!pinned) return null
  if (raw === 'auto' || raw === 'user' || raw === 'critical') return raw
  return null
}

function toSummarySource(raw: unknown): PersonalMemorySummarySource {
  return raw === 'model' ? 'model' : 'fallback'
}

function evidenceOf(raw: RawRow): MemoryEvidence[] {
  if (!raw.evidence_json) return []
  try {
    const values = JSON.parse(raw.evidence_json)
    return Array.isArray(values) ? values.filter((v) => Number.isSafeInteger(v?.sourceSeq) && typeof v.evidence === 'string') : []
  } catch { return [] }
}

function toRow(raw: RawRow): PersonalMemoryRow {
  const pinned = Number(raw.pinned) === 1
  const sources = evidenceOf(raw)
  const tags = parseStoredTags(raw.tags)
  const summaryRaw = typeof raw.summary === 'string' ? normalizeMemoryContent(raw.summary) : ''
  const hasSummary = summaryRaw.length > 0
  return {
    id: raw.id,
    sources,
    sourceSeq: sources[0]?.sourceSeq ?? (raw.source === 'auto' ? raw.source_turn : null),
    evidence: sources[0]?.evidence ?? null,
    nature: MEMORY_NATURES.find((value) => value === raw.nature) ?? null,
    content: raw.content,
    summary: hasSummary ? truncateCodePoints(summaryRaw, LEGACY_SUMMARY_LENGTH) : fallbackSummaryOf(raw.content, raw.category as PersonalMemoryCategory, tags),
    summarySource: hasSummary ? toSummarySource(raw.summary_source) : 'fallback',
    tags,
    category: raw.category as PersonalMemoryCategory,
    scope: raw.scope,
    scopeLabel: raw.scope_label,
    pinned,
    pinnedSource: toPinnedSource(raw.pinned_source, pinned),
    pinPending: !pinned && raw.pinned_source === 'critical' && raw.status === 'active' && Number(raw.auto_promote_blocked ?? 0) !== 1,
    autoPromoteBlocked: Number(raw.auto_promote_blocked ?? 0) === 1,
    source: raw.source as PersonalMemorySource,
    sourceSessionId: raw.source_session_id,
    sourceTurn: raw.source_turn === null ? null : Number(raw.source_turn),
    status: raw.status as PersonalMemoryStatus,
    replacesId: raw.replaces_id,
    recallCount: Number(raw.recall_count),
    lastRecalledAt: raw.last_recalled_at === null ? null : Number(raw.last_recalled_at),
    createdAt: Number(raw.created_at),
    safetyCritical: raw.safety_critical === 1,
    subject: memorySubject(raw.subject) ?? null,
    saidAt: raw.said_at === null || raw.said_at === undefined ? null : Number(raw.said_at),
    validFrom: isMemoryDate(raw.valid_from) ? raw.valid_from : null,
    validUntil: isMemoryDate(raw.valid_until) ? raw.valid_until : null,
    timeUncertain: Number(raw.time_uncertain ?? 0) === 1,
    updatedAt: Number(raw.updated_at),
  }
}

export interface PersonalMemoryStoreOptions {
  /** 独立库文件路径；`':memory:'` 表示测试内存库。 */
  dbPath: string
  now?: () => number
}

export function isBackgroundWorkerSessionId(sessionId?: string | null): boolean {
  return sessionId?.trim().toLowerCase().startsWith('bgt-') === true
}

const UPSERT_DAY_RECALL = `INSERT INTO personal_memory_day_recalls(memory_id, recall_day, first_recalled_at)
  VALUES (?, ?, ?)
  ON CONFLICT(memory_id, recall_day) DO UPDATE SET first_recalled_at = excluded.first_recalled_at
  WHERE excluded.first_recalled_at < personal_memory_day_recalls.first_recalled_at`

export class PersonalMemoryStore {
  readonly dbPath: string
  private readonly db: DatabaseSync
  readonly now: () => number
  private closed = false
  getMutationRevision(): number {
    return Number(this.getMeta('mutation_revision') ?? '0')
  }

  private commitMemoryChange(changed = true): void {
    if (changed) this.db.exec("UPDATE personal_memory_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'mutation_revision'")
    this.db.exec('COMMIT')
  }

  constructor(options: PersonalMemoryStoreOptions) {
    this.dbPath = options.dbPath
    this.now = options.now ?? (() => Date.now())
    if (this.dbPath !== ':memory:') {
      mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(this.dbPath)
    if (this.dbPath !== ':memory:') {
      try {
        chmodSync(this.dbPath, 0o600)
      } catch {
        // 文件系统不支持 chmod（少数容器挂载）时保持可用，不阻断记忆功能。
      }
    }
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS personal_memories (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        summary TEXT,
        summary_source TEXT,
        tags TEXT NOT NULL DEFAULT '[]',
        category TEXT NOT NULL,
        scope TEXT NOT NULL,
        scope_label TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        pinned_source TEXT,
        auto_promote_blocked INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL,
        source_session_id TEXT,
        source_turn INTEGER,
        status TEXT NOT NULL,
        replaces_id TEXT,
        recall_count INTEGER NOT NULL DEFAULT 0,
        last_recalled_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_personal_memories_scope ON personal_memories(scope, status, pinned);
      CREATE INDEX IF NOT EXISTS idx_personal_memories_updated ON personal_memories(updated_at);
      CREATE VIRTUAL TABLE IF NOT EXISTS personal_memory_fts USING fts5(
        memory_id UNINDEXED,
        content,
        scope_label,
        tokenize = 'trigram'
      );
      CREATE TABLE IF NOT EXISTS personal_memory_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS personal_memory_session_recalls (
        memory_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        first_recalled_at INTEGER NOT NULL,
        PRIMARY KEY (memory_id, session_id)
      );
      CREATE INDEX IF NOT EXISTS idx_personal_memory_session_recalls_memory
        ON personal_memory_session_recalls(memory_id);
      CREATE TABLE IF NOT EXISTS personal_memory_day_recalls (
        memory_id TEXT NOT NULL,
        recall_day TEXT NOT NULL,
        first_recalled_at INTEGER NOT NULL,
        PRIMARY KEY (memory_id, recall_day)
      );
      CREATE INDEX IF NOT EXISTS idx_personal_memory_day_recalls_day
        ON personal_memory_day_recalls(recall_day);
      CREATE TABLE IF NOT EXISTS personal_memory_merges (
        merged_id TEXT NOT NULL,
        source_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (merged_id, source_id)
      );
    `)
    // 老表只有每个会话的首次召回，不推断其他日期的活动。
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec("DELETE FROM personal_memory_session_recalls WHERE session_id LIKE 'bgt-%'")
      const recordDay = this.db.prepare(UPSERT_DAY_RECALL)
      const sessions = this.db.prepare('SELECT memory_id, first_recalled_at FROM personal_memory_session_recalls')
      for (const row of sessions.iterate()) {
        const at = Number(row.first_recalled_at)
        recordDay.run(row.memory_id, beijingDateOf(at), at)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.migrateColumns()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    this.db.exec("INSERT OR IGNORE INTO personal_memory_meta(key, value) VALUES ('mutation_revision', '0')")
    this.db.prepare("INSERT OR IGNORE INTO personal_memory_meta(key, value) VALUES ('auto_extract_enabled', '1')").run()
  }

  private migrateColumns(): void {
    const columns = new Set(
      (this.db.prepare('PRAGMA table_info(personal_memories)').all() as unknown as Array<{ name: string }>).map(
        (column) => column.name,
      ),
    )
    if (!columns.has('pinned_source')) {
      this.db.exec('ALTER TABLE personal_memories ADD COLUMN pinned_source TEXT')
    }
    if (!columns.has('auto_promote_blocked')) {
      this.db.exec('ALTER TABLE personal_memories ADD COLUMN auto_promote_blocked INTEGER NOT NULL DEFAULT 0')
    }
    if (!columns.has('summary')) {
      this.db.exec('ALTER TABLE personal_memories ADD COLUMN summary TEXT')
    }
    if (!columns.has('summary_source')) {
      this.db.exec('ALTER TABLE personal_memories ADD COLUMN summary_source TEXT')
    }
    if (!columns.has('tags')) {
      this.db.exec("ALTER TABLE personal_memories ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'")
    }
    if (!columns.has('safety_critical')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN safety_critical INTEGER NOT NULL DEFAULT 0')
    if (!columns.has('subject')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN subject TEXT')
    if (!columns.has('said_at')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN said_at INTEGER')
    if (!columns.has('valid_from')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN valid_from TEXT')
    if (!columns.has('valid_until')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN valid_until TEXT')
    if (!columns.has('time_uncertain')) {
      this.db.exec('ALTER TABLE personal_memories ADD COLUMN time_uncertain INTEGER NOT NULL DEFAULT 0')
    }
    if (!columns.has('evidence_json')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN evidence_json TEXT')
    if (!columns.has('nature')) this.db.exec('ALTER TABLE personal_memories ADD COLUMN nature TEXT')
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      this.db.close()
    } catch {
      // 已关闭 / 断连时保持幂等。
    }
  }

  /** FTS 全量重建（写入 / 归档 / 恢复异常后的自愈入口）。 */
  rebuildFts(): void {
    // 只重建派生索引，失败时保留旧索引，不递增记忆版本。
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec('DELETE FROM personal_memory_fts')
      this.db.exec(`
        INSERT INTO personal_memory_fts(memory_id, content, scope_label)
        SELECT id, content, scope_label FROM personal_memories WHERE status = 'active'
      `)
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* 保留重建失败的原始错误 */ }
      throw error
    }
  }

  private syncFts(row: PersonalMemoryRow): void {
    this.db.prepare('DELETE FROM personal_memory_fts WHERE memory_id = ?').run(row.id)
    if (row.status !== 'active') return
    this.db
      .prepare('INSERT INTO personal_memory_fts(memory_id, content, scope_label) VALUES (?, ?, ?)')
      .run(row.id, row.content, row.scopeLabel)
  }

  private countActivePinned(excludeIds: readonly string[] = []): number {
    const placeholders = excludeIds.length === 0 ? '' : ` AND id NOT IN (${excludeIds.map(() => '?').join(', ')})`
    const raw = this.db
      .prepare(`SELECT COUNT(*) AS n FROM personal_memories WHERE status = 'active' AND pinned = 1${placeholders}`)
      .get(...excludeIds) as unknown as { n: number } | undefined
    return Number(raw?.n ?? 0)
  }

  get(id: string): PersonalMemoryRow | undefined {
    const raw = this.db.prepare('SELECT * FROM personal_memories WHERE id = ?').get(id) as unknown as RawRow | undefined
    return raw === undefined ? undefined : toRow(raw)
  }

  /**
   * 冻结快照下按旧 ID 读取最新记忆状态：
   * - 若该条仍 active，直接返回；
   * - 若已被替换（记忆页编辑会以 replacesId 归档旧条并新建新条），沿替换链追踪至最新 active 条目；
   * - 已被真正删除（无后续 active 版本）时返回 `status: 'deleted'`。
   */
  resolveLatestById(
    id: string,
  ): { status: 'active'; memory: PersonalMemoryRow; replacedFromId: string | null } | { status: 'deleted' } {
    const initial = this.get(id)
    if (initial === undefined) return { status: 'deleted' }
    if (initial.status === 'active') return { status: 'active', memory: initial, replacedFromId: null }
    let cursor = initial
    const visited = new Set<string>([cursor.id])
    for (let depth = 0; depth < 8; depth += 1) {
      const nextRaw = this.db
        .prepare('SELECT * FROM personal_memories WHERE replaces_id = ? ORDER BY updated_at DESC LIMIT 1')
        .get(cursor.id) as unknown as RawRow | undefined
      if (nextRaw === undefined) return { status: 'deleted' }
      const next = toRow(nextRaw)
      if (visited.has(next.id)) return { status: 'deleted' }
      visited.add(next.id)
      if (next.status === 'active') {
        return { status: 'active', memory: next, replacedFromId: id }
      }
      cursor = next
    }
    return { status: 'deleted' }
  }

  private prepareContent(input: unknown): { text: string; redactions: number } {
    const normalized = normalizeMemoryContent(String(input ?? ''))
    if (normalized.length === 0) throw new Error('记忆内容不能为空')
    const sanitized = sanitizeMemoryContent(normalized)
    if (sanitized.rejected) {
      throw new Error('这条内容只有敏感凭证，已拒绝保存（请删掉密钥后重试）')
    }
    if (contentLengthOf(sanitized.text) > MAX_CONTENT_LENGTH) {
      throw new Error(`记忆内容最多 ${MAX_CONTENT_LENGTH} 字，当前 ${contentLengthOf(sanitized.text)} 字`)
    }
    return { text: sanitized.text, redactions: sanitized.redactions }
  }

  /**
   * 作用范围标签（`scopeLabel`）与正文同等的敏感凭证脱敏 + 长度校验。
   *
   * 为什么必须一起管：`scope_label` 会同时写入 SQLite、FTS5 索引与 Markdown 导出，
   * 是用户可自由填写的字段。只脱敏 `content` 等于留了一条明文入库侧门。
   */
  private prepareScopeLabel(input: unknown, scope: string): string {
    const normalized = normalizeMemoryContent(String(input ?? ''))
    /**
     * 省略时自动派生的工作区标签同样要过一遍脱敏与截断：
     * `scope_label` 会写进 SQLite / FTS / Markdown 导出，不存在「服务端派生就天然安全」的例外。
     */
    const source = normalized.length === 0 ? defaultScopeLabel(scope) : normalized
    const sanitized = sanitizeMemoryContent(source)
    if (sanitized.rejected) {
      throw new Error('作用范围名称只有敏感凭证，已拒绝保存（请删掉密钥后重试）')
    }
    return truncateScopeLabel(sanitized.text)
  }

  private insertRow(input: {
    id?: string
    content: string
    summary: string
    summarySource: PersonalMemorySummarySource
    tags: readonly string[]
    category: PersonalMemoryCategory
    scope: string
    scopeLabel: string
    pinned: boolean
    pinnedSource: PersonalMemoryPinnedSource | null
    /** 未置顶但记为「很重要、待补常驻」。 */
    pinPending?: boolean
    autoPromoteBlocked: boolean
    source: PersonalMemorySource
    sourceSessionId: string | null
    sourceTurn: number | null
    replacesId: string | null
    now: number
    safetyCritical?: boolean
    sources?: readonly MemoryEvidence[]
    nature?: MemoryNature
    subject?: MemorySubject
    saidAt?: number | null
    validFrom?: string | null
    validUntil?: string | null
    timeUncertain?: boolean
  }): PersonalMemoryRow {
    const id = input.id ?? `pmem_${randomBytes(6).toString('hex')}`
    this.db
      .prepare(
        `INSERT INTO personal_memories(
          id, content, summary, summary_source, tags, category, scope, scope_label, pinned, pinned_source, auto_promote_blocked,
          source, source_session_id, source_turn,
          status, replaces_id, recall_count, last_recalled_at, created_at, updated_at,
          safety_critical, subject, said_at, valid_from, valid_until, time_uncertain, evidence_json, nature
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.content,
        input.summary,
        input.summarySource,
        JSON.stringify(input.tags),
        input.category,
        input.scope,
        input.scopeLabel,
        input.pinned ? 1 : 0,
        input.pinned ? input.pinnedSource : input.pinPending === true ? 'critical' : null,
        input.autoPromoteBlocked ? 1 : 0,
        input.source,
        input.sourceSessionId,
        input.sourceTurn,
        input.replacesId,
        input.now,
        input.now,
        input.safetyCritical || safetySignal(input.content) ? 1 : 0,
        input.subject ?? null,
        input.saidAt === undefined ? input.now : input.saidAt,
        input.validFrom ?? null,
        input.validUntil ?? null,
        input.timeUncertain === true ? 1 : 0,
        input.sources?.length ? JSON.stringify(input.sources.map(({ sourceSeq, evidence }) => ({ sourceSeq, evidence }))) : null,
        input.nature ?? null,
      )
    const row = this.get(id)
    if (row === undefined) throw new Error('写入个人记忆失败：新条目无法读回')
    this.syncFts(row)
    return row
  }

  /**
   * 保存一条个人记忆。
   *
   * 顺序：脱敏/长度 → 范围/分类 → `BEGIN IMMEDIATE` 内：覆盖校验 → 置顶上限 → 覆盖归档 → 近重复合并 → 新建。
   *
   * **置顶上限在写事务内部复核**：事务外先查一次只是快速失败（报错更早），
   * 真正的判定必须在 `BEGIN IMMEDIATE` 之后——否则两个并发写会各自看到 19 条、各插一条，突破 20。
   */
  save(input: SaveMemoryInput): SaveMemoryResult {
    const id = input.id
    if (id !== undefined && (typeof id !== 'string' || !/^pmem_[0-9a-f]{12}$/u.test(id))) {
      throw new Error('记忆 ID 格式不合法，须为 pmem_ 加 12 位小写十六进制字符')
    }
    if (!isCategory(input.category)) {
      throw new Error(`记忆分类不合法：只能是 ${PERSONAL_MEMORY_CATEGORIES.join(' / ')}`)
    }
    const source = input.source === undefined ? 'user' : input.source
    if (!isSource(source)) throw new Error('记忆来源不合法：只能是 user / agent / auto')
    const scope = normalizeScope(input.scope)
    const allowedScopes = input.allowedScopes
    if (allowedScopes !== undefined && !isScopeAllowed(scope, allowedScopes)) {
      throw new Error('这条记忆的作用范围不在当前会话允许的范围内（只能在所有对话或当前工作区里记）')
    }
    if (source !== 'user' && [input.content, input.summary ?? '', ...(input.tags ?? [])].some((text) => containsSpokenSecret(String(text)))) {
      throw new Error(SPOKEN_SECRET_REJECTION)
    }
    if (source === 'auto' && (!memorySubject(input.subject) || !input.sources?.length
      || !input.nature || !MEMORY_NATURES.includes(input.nature) || input.nature === 'one_off')) {
      throw new Error('自动记忆需要明确的主体、来源证据和可保存的信息性质')
    }
    for (const { sourceSeq, evidence } of input.sources ?? []) {
      if (!Number.isSafeInteger(sourceSeq) || sourceSeq < 1 || !evidence.trim() || containsSpokenSecret(evidence)
        || sanitizeMemoryContent(evidence).redactions) throw new Error('证据无效或含敏感凭证')
    }
    const scopeLabel = this.prepareScopeLabel(input.scopeLabel ?? '', scope)
    const prepared = this.prepareContent(input.content)
    const hasExplicitSummary = typeof input.summary === 'string' && normalizeMemoryContent(input.summary).length > 0
    const initialSummary = prepareSummary(input.summary, prepared.text, input.category, input.tags)
    const hasExplicitTags = Array.isArray(input.tags)
    const initialTags = prepareTags(input.tags)
    const hasExplicitValidity = input.validFrom !== undefined || input.validUntil !== undefined
    const explicitValidity = normalizeValidity(input.validFrom, input.validUntil)
    let effectiveValidity = explicitValidity
    let effectiveUncertain = input.timeUncertain === true
    let safetyCritical = input.safetyCritical === true || safetySignal(prepared.text)
    let subject = memorySubject(input.subject)
    let effectiveSaidAt = typeof input.saidAt === 'number' && Number.isFinite(input.saidAt) ? input.saidAt : input.saidAt === null ? null : undefined
    let pinned = input.pinned === true
    const requestedPinSource: PersonalMemoryPinnedSource = input.pinnedSource === 'critical' ? 'critical' : 'user'
    const softPin = pinned && (requestedPinSource === 'critical' || safetyCritical)
    let pinPending = false
    const now = this.now()

    const replacesId = typeof input.replacesId === 'string' && input.replacesId.trim().length > 0
      ? input.replacesId.trim()
      : null

    if (pinned && !softPin && this.countActivePinned(replacesId === null ? [] : [replacesId]) >= PINNED_LIMIT) {
      throw new Error(`常驻记忆最多 ${PINNED_LIMIT} 条：请先取消一条常驻，或把这条保存为普通记忆`)
    }

    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (id !== undefined && this.get(id) !== undefined) throw new Error('记忆 ID 已存在，不能重复保存')
      let replacedId: string | null = null
      let inheritedPinnedSource: PersonalMemoryPinnedSource | null = pinned ? requestedPinSource : null
      let inheritedBlocked = false
      let freedPin = false
      let effectiveSummary = initialSummary
      let effectiveTags = initialTags
      if (replacesId !== null) {
        const old = this.get(replacesId)
        if (old === undefined) throw new Error('要替换的旧记忆不存在（可能已被删除）')
        if (allowedScopes !== undefined && !isScopeAllowed(old.scope, allowedScopes)) {
          throw new Error('不能覆盖其它工作区的记忆：这条旧记忆不在当前会话允许的范围内')
        }
        if (old.status !== 'active') throw new Error('旧记忆已失效')
        if (input.expectedTarget && !isDeepStrictEqual(old, input.expectedTarget)) throw new Error('旧记忆已变动')
        if (old.subject && subject && old.subject !== subject) throw new Error('适用对象不同，请分开记录')
        if (old.category === 'preference' && !old.validFrom && !old.validUntil && !old.timeUncertain
          && (explicitValidity.validFrom || explicitValidity.validUntil || effectiveUncertain || input.nature === 'exception')) {
          throw new Error('临时例外不能替换长期偏好。若是长期改口替换旧偏好，请去掉 validFrom/validUntil/timeUncertain 等时间范围字段，直接带 replacesId 覆盖旧条；若只是短期临时例外，请去掉 replacesId 另记一条并写清时间范围')
        }
        if (source !== 'user') {
          if (old.scope !== scope) throw new Error('不能跨作用范围替换')
          if ((source === 'auto' || old.subject || subject) && (old.subject !== subject || !subject || !sameOwner(subject, old.content, prepared.text))) {
            throw new Error('适用对象不明确或不一致')
          }
          if ((hasExplicitValidity && (explicitValidity.validFrom !== old.validFrom || explicitValidity.validUntil !== old.validUntil))
            || (input.timeUncertain !== undefined && effectiveUncertain !== old.timeUncertain)
            || input.nature === 'exception' || input.nature === 'one_off'
            || (input.nature && input.nature !== (old.nature ?? (old.validFrom || old.validUntil || old.timeUncertain ? 'recent' : 'long_term')))) {
            throw new Error('不能跨时间范围替换记忆')
          }
          if (source === 'auto' && old.autoPromoteBlocked && !old.pinned) pinned = false
        }
        if (!hasExplicitSummary && old.summarySource === 'model' && (source === 'user' || topicTitle(old.summary))) {
          effectiveSummary = { summary: old.summary, summarySource: 'model' }
        }
        if (!hasExplicitTags && old.tags.length > 0) {
          effectiveTags = old.tags
        }
        if (effectiveSaidAt === undefined) effectiveSaidAt = old.saidAt
        safetyCritical ||= old.safetyCritical
        subject ??= old.subject ?? undefined
        if (!hasExplicitValidity) effectiveValidity = { validFrom: old.validFrom, validUntil: old.validUntil }
        if (input.timeUncertain === undefined) effectiveUncertain = old.timeUncertain
        if (softPin && !old.pinned && old.autoPromoteBlocked) pinned = false
        if (softPin && !old.pinned && pinned && this.countActivePinned([replacesId]) >= PINNED_LIMIT) {
          pinned = false
          pinPending = true
        }
        if (!pinned && !softPin && old.pinPending) pinPending = true
        inheritedBlocked = old.autoPromoteBlocked || (old.pinned && !pinned)
        freedPin = old.pinned && old.status === 'active' && !pinned
        if (pinned) {
          inheritedPinnedSource = old.pinned ? (old.pinnedSource ?? 'user') : requestedPinSource
        } else {
          inheritedPinnedSource = null
        }
        this.db.prepare("UPDATE personal_memories SET status = 'archived', updated_at = ? WHERE id = ?").run(now, replacesId)
        replacedId = replacesId
        this.syncFts({ ...old, status: 'archived', updatedAt: now })
        /**
         * 事务内复核置顶上限（并发双写的唯一正确判定点）。
         *
         * 必须放在「旧条已归档」之后、且**无条件执行**：替换一条仍生效的**非置顶**记忆时，
         * 置顶总数不会因归档而变化；旧实现只在 `old.status !== 'active'` 时复核，
         * 于是「事务外预检 19 → 并发写成 20 → 这里直接插第 21 条」的窗口仍然存在。
         */
        if (pinned && this.countActivePinned([replacesId]) >= PINNED_LIMIT) {
          throw new Error(`常驻记忆最多 ${PINNED_LIMIT} 条：请先取消一条常驻`)
        }
      } else if (softPin && this.countActivePinned() >= PINNED_LIMIT) {
        pinned = false
        pinPending = true
      } else if (pinned && this.countActivePinned() >= PINNED_LIMIT) {
        // 事务内再审一次：并发场景下事务外的预检可能已经过时。
        throw new Error(`常驻记忆最多 ${PINNED_LIMIT} 条：请先取消一条常驻，或把这条保存为普通记忆`)
      }

      if (replacesId === null) {
        const key = dedupeKeyOf(prepared.text)
        const candidates = this.db
          .prepare("SELECT * FROM personal_memories WHERE status = 'active' AND scope = ? ORDER BY updated_at DESC")
          .all(scope) as unknown as RawRow[]
        // 同一句话可能适用于不同人或不同日期，精确命中也不能改动其他范围。
        const preference = source === 'auto' && input.category === 'preference' && !safetyCritical
          ? preferenceKey(prepared.text) : undefined
        const duplicate = candidates.map(toRow).find((row) => (dedupeKeyOf(row.content) === key
          || (preference && !row.safetyCritical && row.category === 'preference' && preferenceKey(row.content) === preference))
          && (row.subject === (subject ?? null) || (source === 'auto' && row.subject === null && row.autoPromoteBlocked))
          && row.validFrom === explicitValidity.validFrom && row.validUntil === explicitValidity.validUntil
          && row.timeUncertain === effectiveUncertain
          && (!row.nature || !input.nature || row.nature === input.nature))
        if (duplicate !== undefined) {
          if (source === 'auto') {
            this.commitMemoryChange(false)
            return { memory: duplicate, merged: true, replacedId: null }
          }
          // 软置顶：重复命中的旧条被用户取消过常驻 → 尊重用户，不再置顶。
          if (softPin && !duplicate.pinned && duplicate.autoPromoteBlocked) pinned = false
          // 上面「无重复」分支可能已因置顶满把软置顶降为待补；命中重复时按旧条重新判定。
          if (softPin && !duplicate.pinned && !duplicate.autoPromoteBlocked) {
            pinned = this.countActivePinned([duplicate.id]) < PINNED_LIMIT
            pinPending = !pinned
          }
          if (pinned && !duplicate.pinned && this.countActivePinned([duplicate.id]) >= PINNED_LIMIT) {
            throw new Error(`常驻记忆最多 ${PINNED_LIMIT} 条：请先取消一条常驻`)
          }
          const nextPinned = pinned || duplicate.pinned
          const nextPinnedSource = duplicate.pinned
            ? duplicate.pinnedSource
            : pinned
              ? requestedPinSource
              : pinPending || duplicate.pinPending
                ? 'critical'
                : null
          const nextSummary = hasExplicitSummary && initialSummary.summarySource === 'model'
            ? initialSummary
            : { summary: duplicate.summary, summarySource: duplicate.summarySource }
          const nextTags = hasExplicitTags && initialTags.length > 0 ? initialTags : duplicate.tags
          const nextValidity = hasExplicitValidity ? explicitValidity : { validFrom: duplicate.validFrom, validUntil: duplicate.validUntil }
          const nextUncertain = input.timeUncertain === undefined ? duplicate.timeUncertain : input.timeUncertain === true
          const nextSaidAt = effectiveSaidAt === undefined ? duplicate.saidAt : effectiveSaidAt
          this.db
            .prepare('UPDATE personal_memories SET safety_critical = ?, subject = ?, said_at = ?, valid_from = ?, valid_until = ?, time_uncertain = ? WHERE id = ?')
            .run(safetyCritical || duplicate.safetyCritical ? 1 : 0, subject ?? duplicate.subject, nextSaidAt, nextValidity.validFrom, nextValidity.validUntil, nextUncertain ? 1 : 0, duplicate.id)
          this.db
            .prepare('UPDATE personal_memories SET updated_at = ?, pinned = ?, pinned_source = ?, category = ?, scope_label = ?, summary = ?, summary_source = ?, tags = ? WHERE id = ?')
            .run(
              now,
              nextPinned ? 1 : 0,
              nextPinnedSource,
              input.category,
              scopeLabel,
              nextSummary.summary,
              nextSummary.summarySource,
              JSON.stringify(nextTags),
              duplicate.id,
            )
          const mergedRow = this.get(duplicate.id)
          if (mergedRow === undefined) throw new Error('合并个人记忆失败：条目无法读回')
          this.syncFts(mergedRow)
          this.commitMemoryChange(!isDeepStrictEqual({ ...duplicate, updatedAt: now }, mergedRow))
          return {
            memory: mergedRow,
            merged: true,
            replacedId: null,
            ...(mergedRow.pinPending && softPin ? { pinDeferred: true } : {}),
          }
        }
      }

      const row = this.insertRow({
        id,
        content: prepared.text,
        summary: effectiveSummary.summary,
        summarySource: effectiveSummary.summarySource,
        tags: effectiveTags,
        category: input.category,
        scope,
        scopeLabel,
        pinned,
        pinnedSource: inheritedPinnedSource,
        pinPending,
        autoPromoteBlocked: inheritedBlocked,
        source,
        sourceSessionId: input.sourceSessionId ?? null,
        sourceTurn: input.sources?.[0]?.sourceSeq ?? input.sourceTurn ?? null,
        sources: input.sources,
        nature: input.nature,
        replacesId,
        now,
        safetyCritical,
        subject,
        saidAt: effectiveSaidAt,
        validFrom: effectiveValidity.validFrom,
        validUntil: effectiveValidity.validUntil,
        timeUncertain: effectiveUncertain,
      })
      if (replacesId !== null) {
        this.db
          .prepare(
            `INSERT OR IGNORE INTO personal_memory_session_recalls(memory_id, session_id, first_recalled_at)
             SELECT ?, session_id, first_recalled_at FROM personal_memory_session_recalls WHERE memory_id = ?`,
          )
          .run(row.id, replacesId)
        this.db.prepare(
          `INSERT INTO personal_memory_day_recalls(memory_id, recall_day, first_recalled_at)
           SELECT ?, recall_day, first_recalled_at FROM personal_memory_day_recalls WHERE memory_id = ?`,
        ).run(row.id, replacesId)
      }
      this.commitMemoryChange()
      if (freedPin) this.tryFillPendingCriticalPins()
      return { memory: row, merged: false, replacedId, ...(pinPending && softPin ? { pinDeferred: true } : {}) }
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
  }

  update(id: string, patch: UpdateMemoryPatch): PersonalMemoryRow {
    const current = this.get(id)
    if (current === undefined) throw new Error('要修改的个人记忆不存在')
    let content = current.content
    if (patch.content !== undefined) content = this.prepareContent(patch.content).text
    let summary = current.summary
    let summarySource: PersonalMemorySummarySource = current.summarySource
    if (patch.summary !== undefined) {
      const preparedSummary = prepareSummary(patch.summary, content, patch.category ?? current.category, patch.tags ?? current.tags)
      summary = preparedSummary.summary
      summarySource = preparedSummary.summarySource
    } else if (patch.content !== undefined && current.summarySource !== 'model') {
      summary = fallbackSummaryOf(content, patch.category ?? current.category, patch.tags ?? current.tags)
      summarySource = 'fallback'
    }
    const tags = patch.tags === undefined ? current.tags : prepareTags(patch.tags)
    const category = patch.category === undefined ? current.category : patch.category
    if (!isCategory(category)) throw new Error('记忆分类不合法')
    const scope = patch.scope === undefined ? current.scope : normalizeScope(patch.scope)
    const scopeLabel = patch.scopeLabel === undefined
      ? (scope === current.scope ? current.scopeLabel : this.prepareScopeLabel('', scope))
      : this.prepareScopeLabel(patch.scopeLabel, scope)
    const pinned = patch.pinned === undefined ? current.pinned : patch.pinned
    const unpinnedNow = current.pinned && patch.pinned === false
    const pinnedSource: PersonalMemoryPinnedSource | null = !pinned
      ? (current.pinPending && patch.pinned === undefined ? 'critical' : null)
      : !current.pinned && patch.pinned === true
        ? 'user'
        : current.pinnedSource
    const autoPromoteBlocked = current.autoPromoteBlocked || unpinnedNow
    const validity = patch.validFrom !== undefined || patch.validUntil !== undefined
      ? normalizeValidity(
          patch.validFrom === undefined ? current.validFrom : patch.validFrom,
          patch.validUntil === undefined ? current.validUntil : patch.validUntil,
        )
      : { validFrom: current.validFrom, validUntil: current.validUntil }
    const timeUncertain = patch.timeUncertain === undefined ? current.timeUncertain : patch.timeUncertain
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (pinned && !current.pinned && this.countActivePinned([id]) >= PINNED_LIMIT) {
        throw new Error(`常驻记忆最多 ${PINNED_LIMIT} 条：请先取消一条常驻`)
      }
      this.db
        .prepare(
          'UPDATE personal_memories SET content = ?, summary = ?, summary_source = ?, tags = ?, category = ?, scope = ?, scope_label = ?, pinned = ?, pinned_source = ?, auto_promote_blocked = ?, updated_at = ? WHERE id = ?',
        )
        .run(
          content,
          summary,
          summarySource,
          JSON.stringify(tags),
          category,
          scope,
          scopeLabel,
          pinned ? 1 : 0,
          pinnedSource,
          autoPromoteBlocked ? 1 : 0,
          now,
          id,
        )
      this.db
        .prepare('UPDATE personal_memories SET safety_critical = ?, subject = ?, valid_from = ?, valid_until = ?, time_uncertain = ? WHERE id = ?')
        .run(current.safetyCritical || safetySignal(content) ? 1 : 0, content === current.content ? current.subject : null,
          validity.validFrom, validity.validUntil, timeUncertain ? 1 : 0, id)
      if (content !== current.content) {
        this.db.prepare('UPDATE personal_memories SET evidence_json = NULL, nature = NULL, source_turn = NULL WHERE id = ?').run(id)
      } else if (current.nature && (validity.validFrom !== current.validFrom || validity.validUntil !== current.validUntil || timeUncertain !== current.timeUncertain)) {
        const nature = validity.validFrom || validity.validUntil || timeUncertain ? 'recent' : 'long_term'
        this.db.prepare('UPDATE personal_memories SET nature = ? WHERE id = ?').run(nature, id)
      }
      this.commitMemoryChange(!isDeepStrictEqual({ ...current, updatedAt: now }, this.get(id)))
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    if (unpinnedNow) this.fillPendingCriticalPins()
    const row = this.get(id)
    if (row === undefined) throw new Error('修改个人记忆失败：条目无法读回')
    this.syncFts(row)
    return row
  }

  /**
   * 撤销常驻（或手动取消置顶）：记忆保留在长期记忆库，并永久阻止该条再次被自动晋升。
   */
  unpin(id: string): PersonalMemoryRow {
    const current = this.get(id)
    if (current === undefined) throw new Error('要取消常驻的个人记忆不存在')
    if (current.status !== 'active') throw new Error('已删除的个人记忆不能取消常驻')
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare('UPDATE personal_memories SET pinned = 0, pinned_source = NULL, auto_promote_blocked = 1, updated_at = ? WHERE id = ?')
        .run(now, id)
      this.commitMemoryChange(current.pinned || !current.autoPromoteBlocked)
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    this.fillPendingCriticalPins()
    const row = this.get(id)
    if (row === undefined) throw new Error('取消常驻失败：条目无法读回')
    return row
  }

  activeMergedSourceIds(): Set<string> {
    const rows = this.db.prepare(`SELECT m.source_id FROM personal_memory_merges m
      JOIN personal_memories pm ON pm.id = m.merged_id WHERE pm.status = 'active'`).all()
    return new Set(rows.map(row => String(row.source_id)))
  }

  purge(id: string): PersonalMemoryRow {
    this.db.exec('BEGIN IMMEDIATE')
    let current: PersonalMemoryRow | undefined
    try {
      current = this.get(id)
      if (!current) throw new Error('要彻底清除的个人记忆不存在')
      this.db.prepare('DELETE FROM personal_memory_fts WHERE memory_id = ?').run(id)
      this.db.prepare('DELETE FROM personal_memory_session_recalls WHERE memory_id = ?').run(id)
      this.db.prepare('DELETE FROM personal_memory_day_recalls WHERE memory_id = ?').run(id)
      this.db.prepare('DELETE FROM personal_memory_merges WHERE merged_id = ? OR source_id = ?').run(id, id)
      this.db.prepare('UPDATE personal_memories SET replaces_id = NULL WHERE replaces_id = ?').run(id)
      this.db.prepare('DELETE FROM personal_memories WHERE id = ?').run(id)
      this.commitMemoryChange(true)
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch { /* 保留清除失败的原始错误。 */ }
      throw error
    }
    if (current.status === 'active' && current.pinned) this.tryFillPendingCriticalPins()
    return current
  }

  archive(id: string): PersonalMemoryRow {
    this.db.exec('BEGIN IMMEDIATE')
    let row: PersonalMemoryRow
    try {
      const current = this.get(id)
      if (!current) throw new Error('要删除的个人记忆不存在')
      row = current
      if (current.status === 'active') {
        this.db.prepare("UPDATE personal_memories SET status = 'archived', updated_at = ? WHERE id = ?").run(this.now(), id)
        row = this.get(id)!
        this.syncFts(row)
      }
      this.commitMemoryChange(current.status === 'active')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (row.pinned) this.fillPendingCriticalPins()
    return row
  }

  /**
   * 撤销「更新」这一动作：归档新条 + 同事务恢复被它替代的旧条。
   *
   * 为什么必须同事务：只归档新条会让旧事实凭空消失（用户的记忆被撤销操作吃掉）；
   * 只用两次独立写，中途失败会留下「新条已删、旧条仍归档」的空档。
   */
  archiveWithRestore(id: string, restoreId: string): { archived: PersonalMemoryRow; restored: RestoreMemoryResult } {
    if (id === restoreId) throw new Error('撤销目标与要恢复的记忆是同一条，无需恢复')
    const current = this.get(id)
    if (current === undefined) throw new Error('要删除的个人记忆不存在')
    const restoreTarget = this.get(restoreId)
    if (restoreTarget === undefined) throw new Error('要恢复的旧记忆不存在')
    /**
     * 只认真实的替换链：撤销「更新」的前提是新条确实写了 `replaces_id = 旧条`。
     * 否则任意两条记忆都能被拼成一次「撤销」，等于给用户一个能凭空复活 / 归档任意条目的后门。
     */
    if (current.replacesId !== restoreId) {
      throw new Error('这两条记忆之间没有真实的替换关系，无法撤销这次更新')
    }
    const now = this.now()
    let pinDropped = false
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare("UPDATE personal_memories SET status = 'archived', updated_at = ? WHERE id = ?").run(now, id)
      let pinned = restoreTarget.pinned
      if (pinned && this.countActivePinned([restoreId]) >= PINNED_LIMIT) {
        pinned = false
        pinDropped = true
      }
      this.db
        .prepare("UPDATE personal_memories SET status = 'active', pinned = ?, updated_at = ? WHERE id = ?")
        .run(pinned ? 1 : 0, now, restoreId)
      this.commitMemoryChange(current.status === 'active' || restoreTarget.status === 'archived' || pinned !== restoreTarget.pinned)
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    const archived = this.get(id)
    const restored = this.get(restoreId)
    if (archived === undefined || restored === undefined) throw new Error('撤销更新失败：条目无法读回')
    this.syncFts(archived)
    this.syncFts(restored)
    return {
      archived,
      restored: {
        memory: restored,
        pinDropped,
        message: pinDropped
          ? `已撤销，但常驻记忆已满 ${PINNED_LIMIT} 条，旧版本先放回长期记忆库（不设为常驻）`
          : '已撤销，并恢复了被替代的旧记忆',
      },
    }
  }

  /**
   * 恢复一条软删记忆。
   *
   * 两条硬约束：
   * 1. **版本唯一**：若这条新记忆带 `replaces_id`，恢复它时旧条仍在生效 → 同事务把旧条重新归档，
   *    绝不允许「撤销更新 → 重新记住新版本」之后新旧两条同时 active（用户会看到同一事实的两个版本）。
   * 2. **置顶上限与写入同事务**：旧条归档后才复核 20 条上限，预检与写入之间没有可抢占的窗口。
   */
  restore(id: string): RestoreMemoryResult {
    const current = this.get(id)
    if (current === undefined) throw new Error('要恢复的个人记忆不存在')
    const now = this.now()
    let pinned = current.pinned
    let pinDropped = false
    const syncIds = new Set<string>([id])
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (current.replacesId !== null) {
        const old = this.get(current.replacesId)
        if (old !== undefined && old.status === 'active') {
          this.db
            .prepare("UPDATE personal_memories SET status = 'archived', updated_at = ? WHERE id = ?")
            .run(now, old.id)
          syncIds.add(old.id)
        }
      }
      if (current.status === 'archived' && pinned && this.countActivePinned([id]) >= PINNED_LIMIT) {
        pinned = false
        pinDropped = true
      }
      this.db
        .prepare("UPDATE personal_memories SET status = 'active', pinned = ?, updated_at = ? WHERE id = ?")
        .run(pinned ? 1 : 0, now, id)
      this.commitMemoryChange(current.status === 'archived' || syncIds.size > 1)
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    for (const syncId of syncIds) {
      const row = this.get(syncId)
      if (row !== undefined) this.syncFts(row)
    }
    const row = this.get(id)
    if (row === undefined) throw new Error('恢复个人记忆失败：条目无法读回')
    return {
      memory: row,
      pinDropped,
      message: pinDropped
        ? `已恢复，但常驻记忆已满 ${PINNED_LIMIT} 条，这条先放回长期记忆库（不设为常驻）`
        : '已恢复',
    }
  }

  list(input: ListMemoryInput = {}): PersonalMemoryRow[] {
    if (input.category !== undefined && !isCategory(input.category)) {
      throw new Error('记忆分类不合法')
    }
    const clauses: string[] = []
    const params: SQLInputValue[] = []
    if (input.includeArchived !== true) clauses.push("status = 'active'")
    if (input.category !== undefined) {
      clauses.push('category = ?')
      params.push(input.category)
    }
    if (typeof input.scope === 'string' && input.scope.trim().length > 0) {
      clauses.push('scope = ?')
      params.push(input.scope.trim())
    }
    if (input.scopes !== undefined) {
      if (input.scopes.length === 0) return []
      clauses.push(`scope IN (${input.scopes.map(() => '?').join(', ')})`)
      params.push(...input.scopes)
    }
    const query = normalizeMemoryContent(input.query ?? '')
    if (query.length > 0) {
      clauses.push('(content LIKE ? ESCAPE \'\\\' OR scope_label LIKE ? ESCAPE \'\\\' OR COALESCE(summary, \'\') LIKE ? ESCAPE \'\\\' OR COALESCE(tags, \'\') LIKE ? ESCAPE \'\\\')')
      const escaped = query.replace(/[\\%_]/gu, (match) => `\\${match}`)
      params.push(`%${escaped}%`, `%${escaped}%`, `%${escaped}%`, `%${escaped}%`)
    }
    const where = clauses.length === 0 ? '' : ` WHERE ${clauses.join(' AND ')}`
    const limit = Math.min(500, Math.max(1, Math.trunc(input.limit ?? 200)))
    const rows = this.db
      .prepare(`SELECT * FROM personal_memories${where} ORDER BY pinned DESC, updated_at DESC LIMIT ${limit}`)
      .all(...params) as unknown as RawRow[]
    return rows.map(toRow)
  }

  /** 召回候选：active 且范围命中（global + 指定工作区）。 */
  listForRecall(workspaceId?: string | null): PersonalMemoryRow[] {
    const scopes = ['global']
    if (workspaceId !== undefined && workspaceId !== null && workspaceId.length > 0) scopes.push(`workspace:${workspaceId}`)
    const placeholders = scopes.map(() => '?').join(', ')
    const rows = this.db
      .prepare(`SELECT * FROM personal_memories WHERE status = 'active' AND scope IN (${placeholders})`)
      .all(...scopes) as unknown as RawRow[]
    return rows.map(toRow)
  }

  markRecalled(ids: readonly string[]): void {
    if (ids.length === 0) return
    const now = this.now()
    const statement = this.db.prepare('UPDATE personal_memories SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id = ?')
    for (const id of ids) statement.run(now, id)
  }

  /** 召回入口共用。后台读取既不增加常用度，也不触发已达标记忆晋升。 */
  recordRecalls(ids: readonly string[], sessionId?: string | null): PersonalMemoryRow[] {
    if (ids.length === 0 || isBackgroundWorkerSessionId(sessionId)) return []
    this.markRecalled(ids)
    if (!sessionId?.trim()) return []
    this.recordSessionRecalls(ids, sessionId)
    return this.evaluateAutoPromotions(ids)
  }

  /** 会话与北京自然日独立去重。同一主对话跨日时仍要记下新的一天。 */
  recordSessionRecalls(ids: readonly string[], sessionId?: string | null): void {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (sid.length === 0 || isBackgroundWorkerSessionId(sid) || ids.length === 0) return
    const uniqueIds = [...new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0))]
    if (uniqueIds.length === 0) return
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const stmt = this.db.prepare(
        'INSERT OR IGNORE INTO personal_memory_session_recalls(memory_id, session_id, first_recalled_at) VALUES (?, ?, ?)',
      )
      const recordDay = this.db.prepare(UPSERT_DAY_RECALL)
      const day = beijingDateOf(now)
      for (const id of uniqueIds) {
        stmt.run(id, sid, now)
        recordDay.run(id, day, now)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
  }

  countDistinctRecallDays(memoryId: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM personal_memory_day_recalls WHERE memory_id = ?').get(memoryId)
    return Number(row?.n ?? 0)
  }

  countDistinctRecallSessions(memoryId: string): number {
    const raw = this.db
      .prepare('SELECT COUNT(*) AS n FROM personal_memory_session_recalls WHERE memory_id = ?')
      .get(memoryId) as unknown as { n: number } | undefined
    return Number(raw?.n ?? 0)
  }

  fillPendingCriticalPins(): PersonalMemoryRow[] {
    const filled: string[] = []
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const remaining = PINNED_LIMIT - this.countActivePinned()
      if (remaining > 0) {
        const rows = this.db
          .prepare(
            `SELECT id FROM personal_memories
             WHERE status = 'active' AND pinned = 0 AND pinned_source = 'critical' AND auto_promote_blocked = 0
               AND (valid_until IS NULL OR valid_until >= ?)
             ORDER BY updated_at ASC, id ASC LIMIT ?`,
          )
          .all(beijingDateOf(now), remaining) as unknown as Array<{ id: string }>
        const update = this.db.prepare('UPDATE personal_memories SET pinned = 1, updated_at = ? WHERE id = ?')
        for (const entry of rows) {
          update.run(now, entry.id)
          filled.push(entry.id)
        }
      }
      this.commitMemoryChange(filled.length > 0)
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    return filled.map((id) => this.get(id)).filter((row): row is PersonalMemoryRow => row !== undefined)
  }

  releaseExpiredPins(): number {
    const today = beijingDateOf(this.now())
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    let released = 0
    try {
      released = Number(
        this.db
          .prepare(
            `UPDATE personal_memories SET pinned = 0, pinned_source = NULL, updated_at = ?
             WHERE status = 'active' AND pinned = 1 AND valid_until IS NOT NULL AND valid_until < ?`,
          )
          .run(now, today).changes,
      )
      const cleared = this.db
        .prepare(
          `UPDATE personal_memories SET pinned_source = NULL
           WHERE status = 'active' AND pinned = 0 AND pinned_source = 'critical' AND valid_until IS NOT NULL AND valid_until < ?`,
        )
        .run(today)
      this.commitMemoryChange(released > 0 || Number(cleared.changes) > 0)
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    if (released > 0) this.tryFillPendingCriticalPins()
    return released
  }

  /** 补位是锦上添花：在主写入已提交之后调用，失败不影响那次写入的结果。 */
  private tryFillPendingCriticalPins(): void {
    try {
      this.fillPendingCriticalPins()
    } catch {
      // 下次取消常驻 / 合并 / 提炼时会再补。
    }
  }

  todayDate(): string {
    return beijingDateOf(this.now())
  }

  getMeta(key: string): string | null {
    const raw = this.db.prepare('SELECT value FROM personal_memory_meta WHERE key = ?').get(key) as unknown as { value: string } | undefined
    return raw?.value ?? null
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO personal_memory_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  listPendingPins(): PersonalMemoryRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM personal_memories
         WHERE status = 'active' AND pinned = 0 AND pinned_source = 'critical' AND auto_promote_blocked = 0
         ORDER BY updated_at ASC, id ASC`,
      )
      .all() as unknown as RawRow[]
    return rows.map(toRow)
  }

  mergePinned(input: {
    ids: readonly string[]
    expectedSources?: readonly PersonalMemoryRow[]
    content: string
    summary?: string
    category: PersonalMemoryCategory
  }): PersonalMemoryRow {
    const ids = [...new Set(input.ids)]
    if (ids.length < 2) throw new Error('合并至少需要两条常驻记忆')
    if (!isCategory(input.category)) throw new Error('记忆分类不合法')
    if (containsSpokenSecret(input.content) || containsSpokenSecret(input.summary ?? '')) throw new Error(SPOKEN_SECRET_REJECTION)
    const prepared = this.prepareContent(input.content)
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const sources = ids.map((id) => this.get(id))
      if (sources.some((row) => row === undefined || row.status !== 'active' || !row.pinned)) {
        throw new Error('只能合并仍生效的常驻记忆')
      }
      const rows = sources as PersonalMemoryRow[]
      if (input.expectedSources && !isDeepStrictEqual(input.expectedSources, rows)) throw new Error('待合并记忆已变动')
      if (rows.some((row) => row.safetyCritical || safetySignal(row.content))) throw new Error('安全约束须保留独立原文，不能合并')
      const first = rows[0]!
      const scope = first.scope
      if (!first.subject || rows.some((row) => row.subject !== first.subject || !sameOwner(row.subject, row.content, prepared.text))) {
        throw new Error('常驻记忆适用对象不一致或不明确')
      }
      if (rows.some((row) => row.validFrom !== first.validFrom || row.validUntil !== first.validUntil
        || row.timeUncertain || row.nature !== first.nature)) throw new Error('常驻记忆时间范围不兼容')
      if (rows.some((row) => row.scope !== scope)) throw new Error('不同作用范围的记忆不能合并')
      const pinnedSource: PersonalMemoryPinnedSource = rows.some((row) => row.pinnedSource === 'user')
        ? 'user'
        : rows.some((row) => row.pinnedSource === 'critical')
          ? 'critical'
          : 'auto'
      const archive = this.db.prepare("UPDATE personal_memories SET status = 'archived', updated_at = ? WHERE id = ?")
      for (const row of rows) {
        archive.run(now, row.id)
        this.syncFts({ ...row, status: 'archived', updatedAt: now })
      }
      const summary = prepareSummary(input.summary, prepared.text, input.category, rows.flatMap((row) => row.tags))
      const merged = this.insertRow({
        content: prepared.text,
        summary: summary.summary,
        summarySource: summary.summarySource,
        tags: [...new Set(rows.flatMap((row) => row.tags))].slice(0, 4),
        category: input.category,
        scope,
        scopeLabel: rows[0]!.scopeLabel,
        pinned: true,
        pinnedSource,
        autoPromoteBlocked: false,
        source: 'auto',
        sourceSessionId: null,
        sourceTurn: null,
        replacesId: first.id,
        subject: first.subject,
        nature: first.nature ?? undefined,
        validFrom: first.validFrom,
        validUntil: first.validUntil,
        timeUncertain: first.timeUncertain,
        saidAt: first.saidAt,
        now,
      })
      const record = this.db.prepare('INSERT OR IGNORE INTO personal_memory_merges(merged_id, source_id, created_at) VALUES (?, ?, ?)')
      for (const row of rows) record.run(merged.id, row.id, now)
      this.commitMemoryChange()
      return merged
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
  }

  undoMerge(mergedId: string): PersonalMemoryRow[] {
    const merged = this.get(mergedId)
    if (merged === undefined || merged.status !== 'active') throw new Error('要撤销的合并记忆不存在或已删除')
    const sourceIds = (this.db
      .prepare('SELECT source_id FROM personal_memory_merges WHERE merged_id = ? ORDER BY source_id')
      .all(mergedId) as unknown as Array<{ source_id: string }>).map((row) => row.source_id)
    if (sourceIds.length === 0) throw new Error('这条记忆不是合并出来的，无法撤销合并')
    const now = this.now()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare("UPDATE personal_memories SET status = 'archived', updated_at = ? WHERE id = ?").run(now, mergedId)
      this.syncFts({ ...merged, status: 'archived', updatedAt: now })
      const restore = this.db.prepare(
        "UPDATE personal_memories SET status = 'active', pinned = 0, pinned_source = NULL, updated_at = ? WHERE id = ?",
      )
      for (const id of sourceIds) restore.run(now, id)
      this.db.prepare('DELETE FROM personal_memory_merges WHERE merged_id = ?').run(mergedId)
      this.commitMemoryChange()
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    const restored = sourceIds.map((id) => this.get(id)).filter((row): row is PersonalMemoryRow => row !== undefined)
    for (const row of restored) this.syncFts(row)
    this.fillPendingCriticalPins()
    return restored
  }

  mergedSourceCounts(): Map<string, number> {
    const rows = this.db
      .prepare(
        `SELECT m.merged_id AS id, COUNT(*) AS n FROM personal_memory_merges m
         JOIN personal_memories pm ON pm.id = m.merged_id
         WHERE pm.status = 'active' GROUP BY m.merged_id`,
      )
      .all() as unknown as Array<{ id: string; n: number }>
    return new Map(rows.map((row) => [row.id, Number(row.n)]))
  }

  /**
   * 检查并执行核心画像自动晋升：
   * 1. 类别仅限 `preference`（习惯偏好）或 `profile`（个人背景）；
   * 2. 在 ≥ 3 个北京自然日或 ≥ 3 个非后台会话中被召回；
   * 3. 当前核心画像未满 20 条，且该条未被用户取消置顶阻止（`auto_promote_blocked = 0`）。
   */
  evaluateAutoPromotions(candidateIds?: readonly string[]): PersonalMemoryRow[] {
    if (candidateIds !== undefined && candidateIds.length === 0) return []
    const uniqueCandidates = candidateIds === undefined
      ? undefined
      : [...new Set(candidateIds.filter((id) => typeof id === 'string' && id.length > 0))]
    if (uniqueCandidates !== undefined && uniqueCandidates.length === 0) return []
    const now = this.now()
    const promotedIds: string[] = []
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const activePinned = this.countActivePinned()
      const remaining = PINNED_LIMIT - activePinned
      if (remaining > 0) {
        const filterSql = uniqueCandidates === undefined
          ? ''
          : ` AND pm.id IN (${uniqueCandidates.map(() => '?').join(', ')})`
        const categoryPlaceholders = AUTO_PROMOTE_CATEGORIES.map(() => '?').join(', ')
        const rows = this.db
          .prepare(
            `SELECT pm.id
             FROM personal_memories pm
             WHERE pm.status = 'active'
               AND pm.pinned = 0
               AND pm.auto_promote_blocked = 0
               AND (pm.valid_until IS NULL OR pm.valid_until >= ?)
               AND pm.category IN (${categoryPlaceholders})${filterSql}
               AND ((SELECT COUNT(*) FROM personal_memory_day_recalls dr WHERE dr.memory_id = pm.id) >= ?
                 OR (SELECT COUNT(*) FROM personal_memory_session_recalls sr
                     WHERE sr.memory_id = pm.id AND sr.session_id NOT LIKE 'bgt-%') >= ?)
             ORDER BY pm.updated_at DESC, pm.id ASC
             LIMIT ?`,
          )
          .all(
            beijingDateOf(this.now()),
            ...AUTO_PROMOTE_CATEGORIES,
            ...(uniqueCandidates ?? []),
            AUTO_PROMOTE_MIN_DAYS,
            AUTO_PROMOTE_MIN_SESSIONS,
            remaining,
          ) as unknown as Array<{ id: string }>
        const update = this.db.prepare(
          "UPDATE personal_memories SET pinned = 1, pinned_source = CASE WHEN pinned_source = 'critical' THEN 'critical' ELSE 'auto' END, updated_at = ? WHERE id = ?",
        )
        for (const entry of rows) {
          update.run(now, entry.id)
          promotedIds.push(entry.id)
        }
      }
      this.commitMemoryChange(promotedIds.length > 0)
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        // 回滚失败时保留原始错误。
      }
      throw error
    }
    const promoted: PersonalMemoryRow[] = []
    for (const id of promotedIds) {
      const row = this.get(id)
      if (row !== undefined) promoted.push(row)
    }
    return promoted
  }

  getSettings(): PersonalMemorySettings {
    const raw = this.db.prepare("SELECT value FROM personal_memory_meta WHERE key = 'auto_extract_enabled'").get() as unknown as
      | { value: string }
      | undefined
    return { autoExtractEnabled: raw?.value !== '0' }
  }

  setAutoExtractEnabled(enabled: boolean): PersonalMemorySettings {
    this.db
      .prepare("INSERT INTO personal_memory_meta(key, value) VALUES ('auto_extract_enabled', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(enabled ? '1' : '0')
    return this.getSettings()
  }

  getWatermark(sessionId: string): RecallWatermark {
    const raw = this.db
      .prepare("SELECT value FROM personal_memory_meta WHERE key = ?")
      .get(`watermark:${sessionId}`) as unknown as { value: string } | undefined
    if (raw === undefined) return { lastSeq: -1 }
    try {
      const parsed = JSON.parse(raw.value) as { lastSeq?: unknown; inFlight?: unknown }
      const lastSeq = typeof parsed.lastSeq === 'number' && Number.isFinite(parsed.lastSeq) ? parsed.lastSeq : -1
      return { lastSeq, ...(parsed.inFlight === true ? { inFlight: true } : {}) }
    } catch {
      return { lastSeq: -1 }
    }
  }

  setWatermark(sessionId: string, watermark: RecallWatermark): void {
    this.db
      .prepare("INSERT INTO personal_memory_meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(`watermark:${sessionId}`, JSON.stringify(watermark))
  }

  /** FTS5 trigram 检索（≥3 字符的短语；短词由调用方走子串回退）。 */
  searchFtsIds(text: string, limit = 100): string[] {
    const phrase = String(text ?? '').trim()
    if (phrase.length === 0) return []
    const quoted = `"${phrase.replaceAll('"', '""')}"`
    try {
      const rows = this.db
        .prepare('SELECT memory_id FROM personal_memory_fts WHERE personal_memory_fts MATCH ? LIMIT ?')
        .all(quoted, Math.max(1, Math.trunc(limit))) as unknown as Array<{ memory_id: string }>
      return rows.map((row) => row.memory_id)
    } catch {
      // FTS 查询语法异常 / 索引损坏：回退到子串评分，不阻断召回。
      return []
    }
  }

  /**
   * Markdown 备份导出（纯字符串，绝不写磁盘 / 绝不碰 Obsidian 笔记库）。
   */
  exportMarkdown(): string {
    const rows = this.list({ limit: 500 })
    const pinned = rows.filter((row) => row.pinned)
    const others = rows.filter((row) => !row.pinned)
    const stamp = new Date(this.now()).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    const lines: string[] = ['# 个人记忆备份', '', `> 导出时间：${stamp} · 共 ${rows.length} 条（常驻记忆 ${pinned.length} 条）`, '']
    lines.push('> 导出为当前时刻快照，不会同步后续删除或修改。', '')
    lines.push('## 📌 常驻记忆（每次对话都会带上）', '')
    if (pinned.length === 0) lines.push('（暂无）')
    for (const row of pinned) lines.push(`- [${categoryLabel(row.category)}] ${row.content}（${row.scopeLabel}）`)
    lines.push('', '## 🗂️ 长期记忆库（聊到相关话题自动想起）', '')
    if (others.length === 0) lines.push('（暂无）')
    for (const category of PERSONAL_MEMORY_CATEGORIES) {
      const group = others.filter((row) => row.category === category)
      if (group.length === 0) continue
      lines.push(`### ${categoryLabel(category)}`, '')
      for (const row of group) lines.push(`- ${row.content}（${row.scopeLabel}）`)
      lines.push('')
    }
    return `${lines.join('\n').trimEnd()}\n`
  }
}
