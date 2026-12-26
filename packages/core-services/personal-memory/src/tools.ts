import { modelTiming, resolveMemoryTiming, type MemoryTiming } from './calendar.ts'
import { memorySubject, subjectLabel, type MemorySubject } from './safety.ts'
import {
  allowedScopesOf,
  beijingDateOf,
  categoryLabel,
  memoryTimeline,
  memoryTimeNoteOf,
  type PersonalMemoryCategory,
  type PersonalMemoryRow,
  type PersonalMemoryStore,
  defaultScopeLabel,
  normalizeScope,
} from './store.ts'
import { extractQueryTerms } from './recall.ts'


export const SEARCH_MEMORY_TOOL = 'search_memory'
export const SAVE_MEMORY_TOOL = 'save_memory'
export const FORGET_MEMORY_TOOL = 'forget_memory'

export interface ToolTextValue {
  text: string
}

export interface ToolMemoryItem {
  id: string
  content: string
  summary: string
  tags: string[]
  category: PersonalMemoryCategory
  categoryLabel: string
  scope: string
  pinned: boolean
  updatedAt: number
  timeNote?: string
}

export function toToolItem(row: PersonalMemoryRow, today?: string): ToolMemoryItem {
  return {
    id: row.id,
    content: row.content,
    summary: row.summary,
    tags: [...row.tags],
    category: row.category,
    categoryLabel: categoryLabel(row.category),
    scope: row.scope,
    pinned: row.pinned,
    updatedAt: row.updatedAt,
    ...timeNoteField(row, today),
  }
}

function timeNoteField(row: PersonalMemoryRow, today?: string): { timeNote?: string } {
  const note = memoryTimeNoteOf(row, today ?? beijingDateOf(Date.now()))
  return note === undefined ? {} : { timeNote: note }
}

export interface SearchMemoryArgs {
  ids?: string[]
  query?: string
  category?: PersonalMemoryCategory
  limit?: number
}

const MAX_SEARCH_IDS = 20

export function parseSearchMemoryArgs(raw: unknown): SearchMemoryArgs {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const ids: string[] = []
  const seenIds = new Set<string>()
  if (Array.isArray(record.ids)) {
    for (const item of record.ids) {
      if (typeof item !== 'string') continue
      const trimmed = item.trim()
      if (trimmed.length === 0 || seenIds.has(trimmed)) continue
      seenIds.add(trimmed)
      ids.push(trimmed)
      if (ids.length >= MAX_SEARCH_IDS) break
    }
  }
  const query = typeof record.query === 'string' ? record.query.trim() : ''
  if (ids.length === 0 && query.length === 0) {
    throw new Error('search_memory 需要提供 ids 或 query 之一')
  }
  const category = typeof record.category === 'string' ? record.category.trim() : undefined
  if (category !== undefined && category.length > 0 && !['preference', 'profile', 'project', 'lesson'].includes(category)) {
    throw new Error('search_memory 的 category 只能是 preference / profile / project / lesson')
  }
  const limitRaw = typeof record.limit === 'number' ? record.limit : Number(record.limit ?? 5)
  const limit = Number.isFinite(limitRaw) ? Math.min(10, Math.max(1, Math.trunc(limitRaw))) : 5
  return {
    ...(ids.length === 0 ? {} : { ids }),
    ...(query.length === 0 ? {} : { query }),
    ...(category === undefined || category.length === 0 ? {} : { category: category as PersonalMemoryCategory }),
    limit,
  }
}

/** 太常见、单独命中说明不了相关性的两字词片。 */
const LOOSE_STOP_TERMS = new Set([
  '我的', '一下', '一个', '什么', '怎么', '时候', '记录', '记得', '之前', '以前', '上次', '这个', '那个', '有没', '没有',
  '关于', '情况', '事情', '东西', '还是', '可以', '需要', '的时', '了吗', '是不', '不是', '我们', '你们', '他们',
])

export function looseSearchRows(
  store: PersonalMemoryStore,
  query: string,
  scopes: readonly string[],
  category: PersonalMemoryCategory | undefined,
  limit: number,
  exclude: ReadonlyMap<string, unknown> = new Map(),
): PersonalMemoryRow[] {
  if (limit <= 0) return []
  const terms = extractQueryTerms(query).filter((term) => !LOOSE_STOP_TERMS.has(term.text))
  if (terms.length === 0) return []
  const scored: Array<{ row: PersonalMemoryRow; score: number }> = []
  for (const row of store.list({ scopes, limit: 500, ...(category === undefined ? {} : { category }) })) {
    if (exclude.has(row.id)) continue
    const haystack = `${row.content}\n${row.summary}\n${row.tags.join(' ')}`.toLowerCase()
    let score = 0
    for (const term of terms) if (haystack.includes(term.text)) score += term.weight
    if (score > 0) scored.push({ row, score })
  }
  scored.sort((a, b) => b.score - a.score || b.row.updatedAt - a.row.updatedAt)
  return scored.slice(0, limit).map((entry) => entry.row)
}

export interface SaveMemoryArgs extends MemoryTiming {
  safetyCritical?: boolean
  subject?: MemorySubject
  sourceSeq?: unknown
  content: string
  category: PersonalMemoryCategory
  summary?: string
  tags?: string[]
  pinned?: boolean
  important?: boolean
  replacesId?: string
  nature?: 'exception'
  scope?: string
}

export function describeMissingSaveMemoryFields(raw: unknown, options: { requireSummary?: boolean } = {}): string | null {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const missing: string[] = []
  if (typeof record.content !== 'string' || record.content.trim().length === 0) missing.push('content（一句话事实）')
  if (typeof record.category !== 'string' || !['preference', 'profile', 'project', 'lesson'].includes(record.category.trim())) {
    missing.push('category（preference / profile / project / lesson 之一）')
  }
  if (options.requireSummary === true && (typeof record.summary !== 'string' || record.summary.trim().length === 0)) {
    missing.push('summary（只写话题的简短标题）')
  }
  if (missing.length === 0) return null
  return [
    `没有保存：缺少 ${missing.join('、')}。请一次填齐后重新调用 save_memory，例如：`,
    '{"content":"女儿对青霉素过敏","category":"profile","summary":"女儿过敏情况","subject":"family","safetyCritical":true,"important":true}',
  ].join('\n')
}

export function parseSaveMemoryArgs(raw: unknown): SaveMemoryArgs {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const content = typeof record.content === 'string' ? record.content : ''
  if (content.trim().length === 0) throw new Error('save_memory 的 content 不能为空')
  const category = typeof record.category === 'string' ? record.category.trim() : ''
  if (!['preference', 'profile', 'project', 'lesson'].includes(category)) {
    throw new Error('save_memory 的 category 只能是 preference / profile / project / lesson')
  }
  const summary = typeof record.summary === 'string' && record.summary.trim().length > 0
    ? record.summary.trim()
    : undefined
  const tags = Array.isArray(record.tags)
    ? record.tags
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter((item) => item.length > 0)
    : undefined
  return {
    content,
    category: category as PersonalMemoryCategory,
    ...(summary === undefined ? {} : { summary }),
    ...(tags === undefined || tags.length === 0 ? {} : { tags }),
    ...(record.pinned === true ? { pinned: true } : {}),
    ...(record.important === true ? { important: true } : {}),
    ...modelTiming(record),
    ...(record.nature === 'exception' ? { nature: 'exception' as const } : {}),
    safetyCritical: record.safetyCritical === true,
    subject: memorySubject(record.subject),
    sourceSeq: record.sourceSeq,
    ...(typeof record.replacesId === 'string' && record.replacesId.trim().length > 0
      ? { replacesId: record.replacesId.trim() }
      : {}),
    ...(typeof record.scope === 'string' && record.scope.trim().length > 0 ? { scope: record.scope.trim() } : {}),
  }
}

export interface ForgetMemoryArgs {
  id?: string
  query?: string
}

export function parseForgetMemoryArgs(raw: unknown): ForgetMemoryArgs {
  const record = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  const query = typeof record.query === 'string' ? record.query.trim() : ''
  if (id.length === 0 && query.length === 0) throw new Error('forget_memory 需要 id 或 query 之一')
  return { ...(id.length === 0 ? {} : { id }), ...(query.length === 0 ? {} : { query }) }
}

export interface MemoryToolContext {
  /** 仅由宿主从用户事件注入，禁止用模型生成的时间戳作为基准。 */
  sourceTurns?: readonly { seq: number; at?: number }[]
  currentSourceAt?: number
  /** 后台任务可以读记忆，但不能影响用户的召回统计。 */
  backgroundWorker?: boolean
  sessionId?: string | null
  workspaceId?: string | null
  turn?: number | null
}

export interface MemoryToolCallbacks {
  onSaved?: (kind: 'saved' | 'updated' | 'forgotten', items: ToolMemoryItem[]) => void
}

export interface PersonalMemoryToolHandlers {
  search(args: unknown, context?: MemoryToolContext): {
    count: number
    items: ToolMemoryItem[]
    deletedIds: string[]
    promotedItems: ToolMemoryItem[]
    text: string
  }
  save(args: unknown, context?: MemoryToolContext): {
    ok: true
    merged: boolean
    pinDeferred: boolean
    item: ToolMemoryItem
    /** 实际被替代的旧记忆 id（撤销「更新」时要连它一起恢复）。 */
    replacesId: string | null
    text: string
  }
  forget(args: unknown, context?: MemoryToolContext): {
    ok: boolean
    forgotten: ToolMemoryItem[]
    text: string
  }
}

/**
 * 工具的作用域口径（与工具描述逐字一致）：
 *
 * - 不传 `scope` → **默认 `global`**（所有对话都能想起）；
 * - 传 `scope: 'workspace'` → 当前会话已绑定的 `workspace:<id>`；没绑定就直接报错；
 * - 传 `workspace:<id>` → 只允许与当前绑定一致（跨工作区写入一律拒绝）。
 */
function scopeFor(context: MemoryToolContext | undefined, explicit?: string): string {
  const raw = explicit === undefined ? '' : explicit.trim()
  if (raw.length === 0) return 'global'
  if (raw === 'workspace') {
    const workspaceId = context?.workspaceId
    if (workspaceId === undefined || workspaceId === null || workspaceId.length === 0) {
      throw new Error('当前对话还没有绑定工作区，不能把记忆只记到某个工作区')
    }
    return `workspace:${workspaceId}`
  }
  return normalizeScope(raw)
}

/** 三把工具的执行体（运行时注入 store；网页 / 单测共用同一套语义）。 */
export function createPersonalMemoryToolHandlers(
  store: PersonalMemoryStore,
  callbacks: MemoryToolCallbacks = {},
): PersonalMemoryToolHandlers {
  return {
    search(raw, context) {
      const args = parseSearchMemoryArgs(raw)
      const scopes = allowedScopesOf(context?.workspaceId ?? null)
      const foundMap = new Map<string, PersonalMemoryRow>()
      const looseIds = new Set<string>()
      const deletedIds: string[] = []

      if (args.ids !== undefined && args.ids.length > 0) {
        for (const requestedId of args.ids) {
          const resolved = store.resolveLatestById(requestedId)
          if (resolved.status === 'deleted' || !scopes.includes(resolved.memory.scope)) {
            deletedIds.push(requestedId)
            continue
          }
          if (args.category !== undefined && resolved.memory.category !== args.category) {
            continue
          }
          if (!foundMap.has(resolved.memory.id)) {
            foundMap.set(resolved.memory.id, resolved.memory)
          }
        }
      }

      if (args.query !== undefined && args.query.length > 0) {
        const queryRows = store.list({
          query: args.query,
          limit: args.limit,
          scopes,
          ...(args.category === undefined ? {} : { category: args.category }),
        })
        for (const row of queryRows) {
          if (!foundMap.has(row.id)) {
            foundMap.set(row.id, row)
          }
        }
        const wanted = args.limit ?? 5
        if (queryRows.length < wanted) {
          for (const row of looseSearchRows(store, args.query, scopes, args.category, wanted - queryRows.length, foundMap)) {
            foundMap.set(row.id, row)
            looseIds.add(row.id)
          }
        }
      }

      const rows = [...foundMap.values()]
      const foundIds = rows.filter((row) => !looseIds.has(row.id)).map((row) => row.id)
      const promotedItems = context?.backgroundWorker
        ? []
        : store.recordRecalls(foundIds, context?.sessionId).map((row) => toToolItem(row, store.todayDate()))

      const today = store.todayDate()
      const items = rows.map((row) => ({
        ...toToolItem(row, today),
        timeNote: `适用对象 ${subjectLabel(row.subject)}，${memoryTimeline(row, today)}`,
      }))
      const lines: string[] = []
      if (items.length > 0) {
        lines.push(
          args.ids !== undefined && args.query === undefined
            ? `已读取 ${items.length} 条个人记忆详情：`
            : `找到 ${items.length} 条相关的个人记忆：`,
        )
        for (const item of items) {
          const loose = looseIds.has(item.id) ? '（按部分关键词找到，请自行判断是否相关）' : ''
          lines.push(`- [${item.categoryLabel}]${item.pinned ? '（常驻）' : ''} ${item.content}（id: ${item.id}）〔${item.timeNote}〕${loose}`)
        }
      }
      if (deletedIds.length > 0) {
        if (lines.length > 0) lines.push('')
        for (const id of deletedIds) {
          lines.push(`- ${id}：这条记忆已被删除`)
        }
      }
      const text = lines.length > 0
        ? lines.join('\n')
        : `没有找到与「${args.query ?? ''}」相关的个人记忆。`

      return { count: items.length, items, deletedIds, promotedItems, text }
    },
    save(raw, context) {
      const args = parseSaveMemoryArgs(raw)
      const scopes = allowedScopesOf(context?.workspaceId ?? null)
      const scope = scopeFor(context, args.scope)
      const sourceAt = args.sourceSeq === undefined
        ? context?.currentSourceAt
        : context?.sourceTurns?.find((turn) => turn.seq === args.sourceSeq)?.at
      const result = store.save({
        safetyCritical: args.safetyCritical,
        subject: args.subject,
        content: args.content,
        category: args.category,
        ...(args.summary === undefined ? {} : { summary: args.summary }),
        ...(args.tags === undefined ? {} : { tags: args.tags }),
        scope,
        scopeLabel: defaultScopeLabel(scope),
        pinned: args.pinned === true || args.important === true,
        ...(args.pinned !== true && args.important === true ? { pinnedSource: 'critical' as const } : {}),
        source: 'agent',
        sourceSessionId: context?.sessionId ?? null,
        sourceTurn: context?.turn ?? null,
        allowedScopes: scopes,
        ...(args.replacesId === undefined ? {} : { replacesId: args.replacesId }),
        nature: args.nature,
        ...resolveMemoryTiming(args, sourceAt),
      })
      const item = toToolItem(result.memory, store.todayDate())
      /**
       * 合并（规范化文本命中已有记忆）**不算新写入**：没有新行、没有可撤销的新条，
       * 因此不发「已记住」轻提示（否则用户点撤销会误删那条老记忆）。
       */
      if (!result.merged) {
        callbacks.onSaved?.(result.replacedId !== null ? 'updated' : 'saved', [item])
      }
      const deferredNote = result.pinDeferred === true && !result.memory.safetyCritical
        ? '（常驻记忆已满，这条暂未常驻，空出位置后会自动补上）' : ''
      const timeNote = result.memory.timeUncertain || result.memory.validFrom || result.memory.validUntil
        ? `〔${memoryTimeline(result.memory, store.todayDate())}〕` : ''
      return {
        ok: true,
        merged: result.merged,
        pinDeferred: result.pinDeferred === true,
        item,
        replacesId: result.replacedId,
        text: (result.merged
          ? `这条已经记过了，已合并到已有的个人记忆：${item.content}（id: ${item.id}）`
          : result.replacedId === null
            ? `已记住：${item.content}（id: ${item.id}）`
            : `已更新个人记忆：${item.content}（id: ${item.id}，替换 ${result.replacedId}）`) + deferredNote + timeNote,
      }
    },
    forget(raw, context) {
      const args = parseForgetMemoryArgs(raw)
      const scopes = allowedScopesOf(context?.workspaceId ?? null)
      let targets: PersonalMemoryRow[] = []
      if (args.id !== undefined) {
        const row = store.get(args.id)
        if (row === undefined || row.status !== 'active') {
          return { ok: false, forgotten: [], text: `没有找到这条个人记忆（id: ${args.id}），可能已经删过了。` }
        }
        if (!scopes.includes(row.scope)) {
          return { ok: false, forgotten: [], text: '这条记忆不属于当前对话的范围，不能在这里忘掉它。' }
        }
        targets = [row]
      } else if (args.query !== undefined) {
        targets = store.list({ query: args.query, limit: 3, scopes })
      }
      if (targets.length === 0) {
        return { ok: false, forgotten: [], text: `没有找到与「${args.query ?? ''}」匹配的个人记忆。` }
      }
      const forgotten: ToolMemoryItem[] = []
      for (const row of targets) {
        const archived = store.archive(row.id)
        forgotten.push(toToolItem(archived, store.todayDate()))
      }
      callbacks.onSaved?.('forgotten', forgotten)
      return {
        ok: true,
        forgotten,
        text: [
          `已忘掉 ${forgotten.length} 条个人记忆（可撤销）：`,
          ...forgotten.map((item) => `- ${item.content}（id: ${item.id}）`),
        ].join('\n'),
      }
    },
  }
}

export const ASSISTANT_SAVE_MEMORY_DESCRIPTION = [
  '新增只在用户明确要你记住时调用。长期改口用核准的旧记忆replacesId替换，禁传时间范围。临时例外另记，禁传replacesId。summary限2～6字话题（默认按场景生成），禁写金额、过敏原或结论。✓「咖啡口味」✗「喜欢燕麦拿铁少糖」。',
  '严重过敏、用药禁忌等高危约束单记，传safetyCritical=true和subject，保留对象与限制原文。',
  '相对时间保留原话，禁心算。明天传relation=day_offset、offsetDays=1。仅绝对日期传relation=absolute，填首末日validFrom/validUntil（YYYY-MM-DD，含末日），模糊传relation=uncertain，长期不填。',
].join('')

/** 工具目录里给模型看的简短说明（核心披露面 ≤ 600 tokens 预算内尽量短）。 */
export const PERSONAL_MEMORY_TOOL_SPECS = [
  {
    name: SEARCH_MEMORY_TOOL,
    description: '只读长期个人记忆原文，优先按目录ids批读，或用query搜关键词，可选category限分类。',
    parameters: {
      ids: {
        type: 'array' as const,
        items: { type: 'string' as const },
        description: '记忆目录中的 id 列表（优先，批量直读详情）',
      },
      query: { type: 'string' as const, description: '关键词（中文 2 字以上或英文；目录未列出时兜底检索）' },
      category: {
        type: 'string' as const,
        enum: ['preference', 'profile', 'project', 'lesson'],
        description: '限定分类（可省略）',
      },
      limit: { type: 'integer' as const, description: '按关键词检索时的返回条数（1..10，缺省 5）' },
    },
  },
  {
    name: SAVE_MEMORY_TOOL,
    description: '立即记住一条长期有价值的个人事实或偏好。用户明确要求记住、或出现稳定偏好 / 重要背景 / 项目事实 / 踩坑经验时调用（无需审批，立即生效）。',
    parameters: {
      content: { type: 'string' as const, required: true, description: '一句话事实（≤500 字，自然语言）' },
      category: {
        type: 'string' as const,
        required: true,
        enum: ['preference', 'profile', 'project', 'lesson'],
        description: '分类：preference=习惯偏好 / profile=个人背景 / project=项目与事 / lesson=经验踩坑',
      },
      summary: { type: 'string' as const, description: '话题型简短标题（2～6 字，只写话题名如「咖啡口味」，不要把结论写进标题）' },
      tags: {
        type: 'array' as const,
        items: { type: 'string' as const },
        description: '2-4 个简短场景标签',
      },
      pinned: { type: 'boolean' as const, description: '是否设为常驻记忆（每次对话都带上；总上限 20 条）' },
      replacesId: { type: 'string' as const, description: '新事实替换旧事实时，填旧记忆 id' },
      scope: {
        type: 'string' as const,
        enum: ['global', 'workspace'] as const,
        description: '不传默认 global（所有对话）；传 workspace 只记到当前已绑定的工作区',
      },
    },
  },
  {
    name: FORGET_MEMORY_TOOL,
    description: '用户明确要求忘掉或彻底放弃旧习惯时，核对原文按精确id归档（可撤销软删），禁凭模糊关键词删除。',
    parameters: {
      id: { type: 'string' as const, description: '记忆 id（优先）' },
      query: { type: 'string' as const, description: '按关键词匹配（最多归档 3 条）' },
    },
  },
] as const
