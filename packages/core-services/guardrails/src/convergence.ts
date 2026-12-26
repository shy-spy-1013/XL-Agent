/**
 * M1：**防空转死循环与运行收敛**（纯引擎）。
 *
 * 一句话：把「工具调用步数预算 + 两层零成本空转检测 + 先软后硬状态机」从编排层
 * 拆成可单测的纯内存状态机；`task-runtime` 只负责把每次工具调用 / 结果喂进来，
 * 以及硬收敛后落库 / 转人工 / 告警。
 *
 * 硬约束（沿用本包 §7.1）：
 * - 零第三方依赖、零 I/O、零网络、零落库、零 LLM；
 * - 纯函数 + 小内存态，无时钟依赖；
 * - 参数 / 输出指纹一律用**稳定序列化 + 稳定哈希**，不读取原始参数内容作为展示；
 * - 只返回结构化决策，中文人话与证据由调用方按场景落库。
 */

export type ConvergenceTier = 'CHAT' | 'TASK' | 'CODING'

/** 本轮 / 本步工具预算（方案 A 默认值：纯聊天 8 / 普通任务 20 / 编码任务 40）。 */
export interface ConvergenceBudgets {
  chat: number
  task: number
  coding: number
}

/** 用户「继续任务」时按同档位追加的一档预算（避免恢复后第一下就撞墙）。 */
export interface ConvergenceResumeBonus {
  chat: number
  task: number
  coding: number
}

/** 运行时 / 测试可覆盖的收敛阈值（不传 = 生产严格默认）。 */
export interface ConvergenceThresholds {
  budgets?: Partial<ConvergenceBudgets>
  resumeBonus?: Partial<ConvergenceResumeBonus>
  /** 同一工具 + 规范化参数连续重复多少次触发第 1 层空转（默认 3）。 */
  repeatThreshold?: number
  /** 连续多少次「无有效新产出」触发第 2 层空转（默认 4）。 */
  noProgressThreshold?: number
  /** 单轮 / 单步软提醒上限（默认 2；用完仍空转则硬收敛）。 */
  softReminderLimit?: number
}

export interface ResolvedConvergenceThresholds {
  budgets: ConvergenceBudgets
  resumeBonus: ConvergenceResumeBonus
  repeatThreshold: number
  noProgressThreshold: number
  softReminderLimit: number
}

/**
 * 生产默认阈值。**这三个数字是用户拍板的方案 A**：
 * 纯聊天 8 / 普通任务 20 / 编码任务 40；继续任务按同档追加一档。
 */
export const CONVERGENCE_DEFAULT_THRESHOLDS: ResolvedConvergenceThresholds = {
  budgets: { chat: 8, task: 20, coding: 40 },
  resumeBonus: { chat: 8, task: 20, coding: 40 },
  repeatThreshold: 3,
  noProgressThreshold: 4,
  softReminderLimit: 2,
}

/** 硬收敛写入 `circuit_events` 的两种 kind（与 task-domain 的运行时断路词表同源）。 */
export const CONVERGENCE_CIRCUIT_KINDS = ['TOOL_CONVERGENCE_LOOP', 'STEP_TOOL_BUDGET'] as const
export type ConvergenceCircuitKind = (typeof CONVERGENCE_CIRCUIT_KINDS)[number]

export function isConvergenceCircuitKind(value: unknown): value is ConvergenceCircuitKind {
  return typeof value === 'string'
    && (CONVERGENCE_CIRCUIT_KINDS as readonly string[]).includes(value.trim().toUpperCase())
}

/**
 * 面向用户的中文人话：把内部断路 code 翻成一句人话。
 *
 * 时间线 / 通知 / 暂停卡片都只展示这里的结果；原始 code 只留在结构化 `evidence`
 * 或默认折叠的技术细节里，绝不裸露在用户可见文案中。
 */
export function describeCircuitKind(kind: unknown): string {
  const normalized = typeof kind === 'string' ? kind.trim().toUpperCase() : ''
  switch (normalized) {
    case 'TOOL_CONVERGENCE_LOOP': return '连续多次工具调用重复或没有产生新进展'
    case 'STEP_TOOL_BUDGET': return '本步工具调用次数已达到预算上限'
    case 'TASK_TOKENS': return '任务 token 预算已超限'
    case 'GLOBAL_BUDGET': return '全局预算已超限'
    case 'RATE_WINDOW': return '模型请求速率已达每分钟上限'
    case 'TOOL_FAILURE_STREAK': return '工具连续执行失败'
    default: {
      const raw = typeof kind === 'string' ? kind.trim() : ''
      // 已写成人话（含中文 / 空格 / 标点）的事实原样保留；只剩机器码时给通用人话。
      if (raw.length === 0) return '运行护栏已触发'
      if (/[\u4e00-\u9fff]/u.test(raw) || /\s/u.test(raw)) return raw
      return '运行护栏已触发'
    }
  }
}

export type ConvergenceDecisionKind = 'ALLOW' | 'STEER' | 'HARD_STOP'

/** 一次工具调用所属的收敛作用域（纯聊天按轮 / 正式任务按步骤）。 */
export interface ConvergenceScope {
  sessionId: string
  /** null = 纯聊天。 */
  taskId: string | null
  /** null = 任务还没有步骤（按轮兜底）。 */
  stepId: string | null
  turnKey: string | null
  tier: ConvergenceTier
  /**
   * 本轮临时作用域（PENDING 未批准任务的纯调研轮）：按 `turnKey` 独立建账，
   * 硬收敛只终止本轮，**不永久锁死**尚未启动的任务步骤。
   */
  ephemeral?: boolean
  /** 定时 / 无人值守轮：硬收敛后额外触发 Watchdog 告警。 */
  scheduled?: boolean
}

export interface ConvergenceCall {
  tool: string
  args: unknown
}

export interface ConvergenceObservation extends ConvergenceCall {
  value?: unknown
  text?: string
  isError?: boolean
}

/** 结构化证据：计数 / 档位 / 指纹只在证据里，不进用户人话。 */
export interface ConvergenceEvidence {
  tier: ConvergenceTier
  task_id: string | null
  step_id: string | null
  /** PENDING 调研轮 = true：本轮硬停只拦本轮，不落持久断路、不锁任务步骤。 */
  ephemeral: boolean
  scheduled: boolean
  tool: string
  budget_limit: number
  budget_used: number
  soft_reminders: number
  soft_reminder_limit: number
  repeat_threshold: number
  repeat_streak: number
  no_progress_threshold: number
  no_progress_streak: number
  call_fingerprint: string
  output_fingerprint: string | null
  output_empty: boolean | null
}

export interface ConvergenceDecision {
  kind: ConvergenceDecisionKind
  /** 硬收敛 kind；软纠偏固定为 `TOOL_CONVERGENCE_LOOP`。 */
  code?: ConvergenceCircuitKind
  /** 给模型看的纠偏 / 收口指令。 */
  instruction: string
  /** 给用户看的人话（只用于暂停原因 / 告警摘要，不含计数与指纹）。 */
  humanMessage: string
  evidence: ConvergenceEvidence
  scopeKey: string
}

/** 软纠偏指令：要求换思路或直接收口，不立刻杀任务。 */
export const CONVERGENCE_STEER_INSTRUCTION = '检测到最近多次工具调用重复或未产生新进展。请不要继续相同尝试：'
  + '换一种思路，或直接基于目前已拿到的信息向用户总结回答。'

/** 纯聊天硬收口：模型必须停止工具调用并总结。 */
export const CONVERGENCE_CHAT_HARD_INSTRUCTION = '本轮工具调用已连续空转或达到单轮工具预算上限。'
  + '为防止继续产生费用，已停止继续调用工具：请立刻基于目前已经拿到的信息给出总结回答，不要再调用工具。'

/** 有人值守正式任务硬收敛：暂停等人工确认。 */
export const CONVERGENCE_TASK_HARD_INSTRUCTION = '检测到工具调用连续空转或达到本步工具预算上限。'
  + '为防止继续烧费用，已暂停任务并等你确认：你可以点「继续任务」按一档追加预算继续，或直接收尾。'

/** 无人值守 / 定时任务硬收敛：停止空转，带证据收口并告警。 */
export const CONVERGENCE_SCHEDULED_HARD_INSTRUCTION = '定时任务检测到工具调用连续空转或达到本步工具预算上限。'
  + '已停止继续调用工具并记录告警：请立刻基于已有信息收口本轮，不要再调用工具。'

export const CONVERGENCE_STEER_HUMAN_MESSAGE = '检测到最近多次工具调用重复或没有产生新进展，已先提醒模型换一种思路。'

export const CONVERGENCE_TASK_HUMAN_MESSAGE = '连续多次工具调用重复或没有产生新进展，已暂停任务以防继续产生费用。'
  + '你可以点「继续任务」按一档追加工具预算继续，或直接收尾。'

export const CONVERGENCE_BUDGET_TASK_HUMAN_MESSAGE = '本步工具调用次数已达到预算上限，已暂停任务以防继续产生费用。'
  + '你可以点「继续任务」按一档追加工具预算继续，或直接收尾。'

export const CONVERGENCE_SCHEDULED_HUMAN_MESSAGE = '定时任务连续多次工具调用没有产生新进展，已停止空转并记录告警。'

/** 用户等待卡片 / 暂停原因的人话（按硬收敛 kind 区分「空转」与「预算」）。 */
export function describeConvergencePause(kind: unknown): string {
  const normalized = typeof kind === 'string' ? kind.trim().toUpperCase() : ''
  if (normalized === 'STEP_TOOL_BUDGET') return CONVERGENCE_BUDGET_TASK_HUMAN_MESSAGE
  return CONVERGENCE_TASK_HUMAN_MESSAGE
}

/** 非空预算 / 阈值：覆盖值必须是正整数，否则回退默认（生产默认不会被测试配置意外放宽）。 */
function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : fallback
}

export function resolveConvergenceThresholds(input?: ConvergenceThresholds): ResolvedConvergenceThresholds {
  const budgets = input?.budgets ?? {}
  const resumeBonus = input?.resumeBonus ?? {}
  return {
    budgets: {
      chat: positive(budgets.chat, CONVERGENCE_DEFAULT_THRESHOLDS.budgets.chat),
      task: positive(budgets.task, CONVERGENCE_DEFAULT_THRESHOLDS.budgets.task),
      coding: positive(budgets.coding, CONVERGENCE_DEFAULT_THRESHOLDS.budgets.coding),
    },
    resumeBonus: {
      chat: positive(resumeBonus.chat, CONVERGENCE_DEFAULT_THRESHOLDS.resumeBonus.chat),
      task: positive(resumeBonus.task, CONVERGENCE_DEFAULT_THRESHOLDS.resumeBonus.task),
      coding: positive(resumeBonus.coding, CONVERGENCE_DEFAULT_THRESHOLDS.resumeBonus.coding),
    },
    repeatThreshold: positive(input?.repeatThreshold, CONVERGENCE_DEFAULT_THRESHOLDS.repeatThreshold),
    noProgressThreshold: positive(input?.noProgressThreshold, CONVERGENCE_DEFAULT_THRESHOLDS.noProgressThreshold),
    softReminderLimit: positive(input?.softReminderLimit, CONVERGENCE_DEFAULT_THRESHOLDS.softReminderLimit),
  }
}

// ───────────────────────── 稳定序列化 / 哈希 / 结果特征 ─────────────────────────

/** 规范化 JSON：对象键排序、丢弃 undefined；同一参数不同书写顺序得到同一指纹。 */
export function canonicalizeForFingerprint(value: unknown): string {
  const seen = new WeakSet<object>()
  const walk = (item: unknown): string => {
    if (item === undefined) return 'undefined'
    if (item === null) return 'null'
    if (typeof item === 'string') return JSON.stringify(item)
    if (typeof item === 'number') return Number.isFinite(item) ? String(item) : JSON.stringify(String(item))
    if (typeof item === 'boolean') return item ? 'true' : 'false'
    if (typeof item === 'bigint') return `bigint:${item.toString()}`
    if (typeof item === 'function') return '[function]'
    if (typeof item === 'symbol') return '[symbol]'
    if (Array.isArray(item)) return `[${item.map((entry) => walk(entry)).join(',')}]`
    if (typeof item === 'object') {
      if (seen.has(item)) return '[circular]'
      seen.add(item)
      const record = item as Record<string, unknown>
      const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort()
      const body = keys.map((key) => `${JSON.stringify(key)}:${walk(record[key])}`).join(',')
      seen.delete(item)
      return `{${body}}`
    }
    return JSON.stringify(String(item))
  }
  return walk(value)
}

/** 64 位 FNV-1a（稳定、零依赖；只作为指纹，不作安全哈希）。 */
export function stableHash64(text: string): string {
  let hash = 0xcbf29ce484222325n
  const prime = 0x100000001b3n
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    hash ^= BigInt(code)
    hash = BigInt.asUintN(64, hash * prime)
  }
  return hash.toString(16).padStart(16, '0')
}

/** 工具名 + 规范化参数的调用指纹（只进证据，不回显原始参数）。 */
export function fingerprintToolCall(tool: string, args: unknown): string {
  return stableHash64(`${tool}\u0000${canonicalizeForFingerprint(args)}`)
}

export interface ConvergenceOutputFeature {
  /** 空结果 / 错误 / 无有效产出。 */
  empty: boolean
  /** 结果文本或结构化值的稳定指纹（空结果也给出，便于证据排障）。 */
  fingerprint: string
}

const EMPTY_COUNT_KEYS = ['count', 'total', 'returned', 'hits', 'matched', 'resultcount', 'result_count'] as const
const EMPTY_CONTAINER_KEYS = [
  'results',
  'items',
  'matches',
  'sources',
  'notes',
  'content',
  'data',
  'list',
  'entries',
  'records',
  'files',
  'rows',
  'nodes',
  'edges',
  'messages',
] as const
/**
 * 结构化检索结果的「实际命中条目」容器：指纹优先按这些条目算，
 * 忽略外层带 query / retrieved_at 的展示 `text`（否则换关键词就换指纹）。
 */
const RETRIEVAL_CONTAINER_KEYS = ['hits', 'items', 'results', 'matches', 'sources'] as const
/**
 * P1-4：真实 `search_history` 只返回 `{ count, text }`（没有结构化命中数组）。
 *
 * 有命中数组时**永远以数组为实际产出**（外层裸 `count` 不能提前短路跳过它）；
 * 没有数组时才退回按 `count` 判空 / 正文指纹。
 */
const RETRIEVAL_TEXT_KEYS = ['text', 'content', 'output'] as const
/** 渲染文本里的展示型挥发行（换关键词 / 换时间都会变），绝不能进正文指纹。 */
const RETRIEVAL_TEXT_NOISE_LINES = /^(retrieved_at|retrievedAt|searched_at|searchedAt|query|q|hits|timestamp|time|created_at|createdAt)\s*:/iu
/**
 * 展示 / 审计 / 计时等挥发字段：每次调用都不同，绝不能进产出指纹。
 * 键名统一按小写比较（`rawLogPath` / `raw_log_path` 视为同一类）。
 */
const FINGERPRINT_METADATA_KEYS = new Set([
  'retrievedat',
  'retrieved_at',
  'truncated',
  'trust_level',
  'status',
  'durationms',
  'duration_ms',
  'startedat',
  'started_at',
  'auditid',
  'audit_id',
  'callid',
  'call_id',
  'runid',
  'run_id',
  'taskid',
  'task_id',
  'stepid',
  'step_id',
  'rawlogpath',
  'raw_log_path',
  'createdat',
  'created_at',
  'updatedat',
  'updated_at',
  'timestamp',
  'time',
  'projection',
  'concludesturn',
  'meta',
])

const EMPTY_IGNORED_KEYS = new Set([
  ...FINGERPRINT_METADATA_KEYS,
  'stdout',
  'stderr',
  'output',
  'exitcode',
  'exit_code',
])

/** `invoke_tool` 执行外壳的 status 词表（外壳不是产出物本身）。 */
const INVOKE_SHELL_STATUS = new Set([
  'EXECUTED',
  'FAILED',
  'REJECTED',
  'BLOCKED',
  'NEED_AUTH',
  'EXECUTION_APPROVAL_REQUIRED',
])

/**
 * 递归解包 `invoke_tool` 的 `{ status: 'EXECUTED', tool, result, auditId }` 外壳。
 * 只解一层是不够的：真实执行面可能在外面再包一层（嵌套 invoke_tool / 工具回放）。
 */
function unwrapInvocationPayload(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object' || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  const status = typeof record.status === 'string' ? record.status.trim().toUpperCase() : ''
  if (INVOKE_SHELL_STATUS.has(status) && Object.hasOwn(record, 'result')) {
    return unwrapInvocationPayload(record.result, depth + 1)
  }
  return value
}

function normalizeOutputPayload(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => normalizeOutputPayload(entry))
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(record)) {
      if (FINGERPRINT_METADATA_KEYS.has(key.toLowerCase())) continue
      normalized[key] = normalizeOutputPayload(entry)
    }
    return normalized
  }
  return value
}

interface RetrievalPayload {
  /** 命中数组优先；只有裸 count 时才按 `COUNT` 判空 / 取正文。 */
  source: 'HITS' | 'COUNT'
  containers: Array<{ key: string; entries: readonly unknown[] }>
  counts: Array<{ key: string; value: number }>
}

/**
 * 找出「结构化检索结果」的实际命中条目（含嵌套在 `result` / `data` 里的形状）。
 *
 * P1-4：两遍扫描——**先找命中数组**（`hits` / `items` / `results` / `matches` / `sources`），
 * 找不到才退回裸 `count`。外层 `{ count, text, result: { hits } }` 这类形状必须优先
 * 命中 inner 数组，否则不同 query 命中的不同资料都会被算成同一个 `{ count }` 指纹。
 */
function findRetrievalPayload(value: unknown, depth = 0): RetrievalPayload | null {
  return findHitPayload(value, depth) ?? findCountPayload(value, depth)
}

function findHitPayload(value: unknown, depth: number): RetrievalPayload | null {
  if (depth > 6 || value === null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findHitPayload(entry, depth + 1)
      if (found !== null) return found
    }
    return null
  }
  const record = value as Record<string, unknown>
  const containers: RetrievalPayload['containers'] = []
  for (const key of RETRIEVAL_CONTAINER_KEYS) {
    const field = record[key]
    if (Array.isArray(field)) containers.push({ key, entries: field })
  }
  if (containers.length > 0) {
    const counts: RetrievalPayload['counts'] = []
    for (const key of EMPTY_COUNT_KEYS) {
      const field = record[key]
      if (typeof field === 'number' && Number.isFinite(field)) counts.push({ key, value: field })
    }
    return { source: 'HITS', containers, counts }
  }
  for (const entry of Object.values(record)) {
    const found = findHitPayload(entry, depth + 1)
    if (found !== null) return found
  }
  return null
}

function findCountPayload(value: unknown, depth: number): RetrievalPayload | null {
  if (depth > 6 || value === null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = findCountPayload(entry, depth + 1)
      if (found !== null) return found
    }
    return null
  }
  const record = value as Record<string, unknown>
  const counts: RetrievalPayload['counts'] = []
  for (const key of EMPTY_COUNT_KEYS) {
    const field = record[key]
    if (typeof field === 'number' && Number.isFinite(field)) counts.push({ key, value: field })
  }
  if (counts.length > 0) return { source: 'COUNT', containers: [], counts }
  for (const entry of Object.values(record)) {
    const found = findCountPayload(entry, depth + 1)
    if (found !== null) return found
  }
  return null
}

/**
 * P1-4：剥离命中正文里的展示型挥发噪声（首行 query / retrieved_at / hits 等）。
 * 结构化 JSON 文本先按 JSON 归一（同一份资料不同书写顺序仍同指纹）。
 */
function stripRetrievalTextNoise(text: string): string {
  const trimmed = text.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return canonicalizeForFingerprint(normalizeOutputPayload(JSON.parse(trimmed)))
    } catch {
      // 不是合法 JSON：按渲染文本逐行剥离。
    }
  }
  return text
    .split(/\r?\n/u)
    .filter((line) => !RETRIEVAL_TEXT_NOISE_LINES.test(line))
    .map((line) => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .trim()
}

/**
 * 裸 `count > 0` 时的**正文指纹视图**：保留 text / content / output 等实际内容，
 * 仅剥离查询词 / 时间戳等挥发噪声与元数据键（不丢真实命中资料）。
 */
function normalizeRetrievalContent(value: unknown, depth = 0): unknown {
  if (depth > 6) return value
  if (Array.isArray(value)) return value.map((entry) => normalizeRetrievalContent(entry, depth + 1))
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const normalized: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(record)) {
      const lower = key.toLowerCase()
      if (FINGERPRINT_METADATA_KEYS.has(lower)) continue
      if ((RETRIEVAL_TEXT_KEYS as readonly string[]).includes(lower) && typeof entry === 'string') {
        normalized[key] = stripRetrievalTextNoise(entry)
        continue
      }
      normalized[key] = normalizeRetrievalContent(entry, depth + 1)
    }
    return normalized
  }
  return value
}

function retrievalFingerprintView(payload: RetrievalPayload, owner: Record<string, unknown>): Record<string, unknown> {
  if (payload.source === 'HITS') {
    // 命中数组就是实际产出：外层 count 是统计，不是资料本身。
    const view: Record<string, unknown> = {}
    for (const container of payload.containers) view[container.key] = container.entries
    return view
  }
  return normalizeRetrievalContent(owner) as Record<string, unknown>
}

function isEmptyStructured(value: unknown, text: string): boolean {
  const unwrapped = unwrapInvocationPayload(value)
  if (unwrapped === null || unwrapped === undefined) return text.trim().length === 0
  if (typeof unwrapped === 'string') return unwrapped.trim().length === 0
  if (typeof unwrapped === 'number') return false
  if (typeof unwrapped === 'boolean') return false
  if (Array.isArray(unwrapped)) return unwrapped.length === 0
  if (typeof unwrapped !== 'object') return text.trim().length === 0
  const record = unwrapped as Record<string, unknown>
  // 结构化检索结果按实际命中条目 / 总数判空，忽略外层展示 text。
  const retrieval = findRetrievalPayload(record)
  if (retrieval !== null) {
    if (retrieval.source === 'HITS') {
      // 有命中数组就以数组为唯一判空依据：`length === 0` 就是空，外层 count 不得短路。
      return !retrieval.containers.some((container) => container.entries.length > 0)
    }
    return (retrieval.counts[0]?.value ?? 0) <= 0
  }
  for (const key of EMPTY_COUNT_KEYS) {
    const count = record[key]
    if (typeof count === 'number' && Number.isFinite(count) && count <= 0) return true
  }
  for (const key of ['stdout', 'stderr', 'output'] as const) {
    const field = record[key]
    if (typeof field === 'string' && field.trim().length > 0) return false
  }
  for (const key of EMPTY_CONTAINER_KEYS) {
    const field = record[key]
    if (Array.isArray(field) && field.length === 0) return true
    if (typeof field === 'string' && field.trim().length === 0) return true
  }
  if (text.trim().length > 0) return false
  // 文本投影为空时，只要还有「有意义」的非空字段，就不能误判为空。
  return Object.keys(record).every((key) => {
    if (EMPTY_IGNORED_KEYS.has(key.toLowerCase())) return true
    const field = record[key]
    if (field === null || field === undefined) return true
    if (typeof field === 'string') return field.trim().length === 0
    if (Array.isArray(field)) return field.length === 0
    if (typeof field === 'object') return canonicalizeForFingerprint(field) === '{}'
    return false
  })
}

/**
 * 零成本产出特征（**绝不调 LLM**）：
 * - 「空结果 / 错误 / 空列表 / 0 命中 / stdout+stderr 都为空」→ `empty:true`；
 * - `invoke_tool` 的 `{ status:'EXECUTED', result }` 外壳先解包，外壳字段不进指纹；
 * - 结构化检索结果优先按**实际命中条目**算指纹（外层 query / 时间戳 / 展示 text 忽略）；
 * - 其余情况：指纹优先结构化 `value`，没有结构化值才用渲染文本；两者都规范化后哈希。
 */
export function extractConvergenceOutput(input: {
  value?: unknown
  text?: string
  isError?: boolean
}): ConvergenceOutputFeature {
  const rawText = typeof input.text === 'string' ? input.text.replace(/\s+/gu, ' ').trim() : ''
  const value = unwrapInvocationPayload(input.value)
  if (input.isError === true) {
    return {
      empty: true,
      fingerprint: stableHash64(`E:${rawText || canonicalizeForFingerprint(value)}`),
    }
  }
  const empty = isEmptyStructured(value, rawText)
  let normalized: string
  if (value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const retrieval = findRetrievalPayload(record)
    if (retrieval === null) {
      normalized = canonicalizeForFingerprint(normalizeOutputPayload(record))
    } else if (retrieval.source === 'HITS') {
      // 有结构化命中数组：按剥掉挥发字段后的实际条目算指纹（外层 count 不提前短路）。
      normalized = canonicalizeForFingerprint(normalizeOutputPayload(retrievalFingerprintView(retrieval, record)))
    } else if ((retrieval.counts[0]?.value ?? 0) <= 0) {
      // P1-4：count === 0 归一化为空检索指纹，忽略含 query / 时间戳的展示 text。
      normalized = ''
    } else {
      // P1-4：count > 0 绝不能丢正文！保留 text / content / output（剥离 query / 时间戳噪声）。
      normalized = canonicalizeForFingerprint(normalizeOutputPayload(retrievalFingerprintView(retrieval, record)))
    }
  } else {
    normalized = value === undefined ? rawText : canonicalizeForFingerprint(normalizeOutputPayload(value))
  }
  return {
    empty,
    fingerprint: stableHash64(`${empty ? 'EMPTY' : 'VALUE'}:${normalized}`),
  }
}

// ───────────────────────── 档位分类 ─────────────────────────

/**
 * 明确的编码步骤类型（领域 / 组合层可以直接给的结构化信号）。
 * 只有「明确写了这是编码步骤」才按 40 档，不靠标题里的模糊子串猜。
 */
const CODING_STEP_KINDS = new Set([
  'code',
  'coding',
  'implementation',
  'implement',
  'write',
  'edit',
  'refactor',
  'patch',
  'modify',
  'development',
  'dev',
  '编码',
  '代码',
  '实现',
  '修改',
  '重构',
])

/** 明确的编码 / 写工具行为（工具名本身就是结构化信号）。 */
const CODING_TOOL_NAMES = new Set([
  'run_code',
  'apply_patch',
  'write_file',
  'edit_file',
  'str_replace_editor',
  'str_replace_based_edit_tool',
  'notebook_edit',
  'worktree_create',
  'delegate',
])

/** 中文写动作 + 写对象（"修改代码" 是编码；"阅读代码" 不是）。 */
const CHINESE_WRITE_ACTION_PATTERN = /(修改|改写|重构|修复|实现|写入|编写|新建|删除|优化|调整|补丁|改动|外包)[^，。；\n]{0,20}(代码|编码|文件|模块|函数|脚本|src|架构|测试|bug|缺陷|agent)/iu
/** 英文写动词（词边界：`credit` 里的 `edit` 不算）。 */
const ENGLISH_WRITE_ACTION_PATTERN = /\b(coding|implement(?:ing|ation)?|refactor(?:ing)?|rewrite(?:ing)?|modify(?:ing)?|patch(?:ing)?|debug(?:ging)?|worktree|delegate|write(?:ing)?|edit(?:ing)?)\b/iu
/** 纯调研措辞（读代码 / 整理架构 / review credit risk 这类不是编码）。 */
const RESEARCH_ONLY_PATTERN = /(阅读|浏览|查看|整理|梳理|分析|调研|评估|综述|review|read|browse|analy[sz]e|summari[sz]e|survey)[^，。；\n]{0,24}(代码|架构|说明|文档|资料|风险|credit|risk|code|architecture|docs?|documentation)/iu

/**
 * 步骤档位（纯函数）：
 * - 无任务 → 纯聊天 8；
 * - **明确信号优先**：编码任务记录（`hasCodeTask` / `isCodeTask`）、明确步骤类型、
 *   明确编码 / 写工具 → 40；
 * - 文本回退只按「写动作 + 写对象」或**词边界**英文写动词判定，纯调研措辞
 *   （阅读代码 / 整理架构 / Review credit risk）严格归 20；
 * - 其余正式任务步骤 → 20。
 */
export function classifyConvergenceTier(input: {
  taskId: string | null
  hasCodeTask?: boolean
  isCodeTask?: boolean
  stepKind?: string | null
  stepTitle?: string | null
  taskTitle?: string | null
  taskObjective?: string | null
  toolNames?: readonly string[]
}): ConvergenceTier {
  if (input.taskId === null) return 'CHAT'
  if (input.hasCodeTask === true || input.isCodeTask === true) return 'CODING'
  const stepKind = typeof input.stepKind === 'string' ? input.stepKind.trim().toLowerCase() : ''
  if (stepKind.length > 0 && CODING_STEP_KINDS.has(stepKind)) return 'CODING'
  if (Array.isArray(input.toolNames) && input.toolNames.some((name) => CODING_TOOL_NAMES.has(String(name).trim().toLowerCase()))) {
    return 'CODING'
  }
  const text = [input.stepTitle, input.taskTitle, input.taskObjective]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
  if (CHINESE_WRITE_ACTION_PATTERN.test(text) || ENGLISH_WRITE_ACTION_PATTERN.test(text)) return 'CODING'
  if (RESEARCH_ONLY_PATTERN.test(text)) return 'TASK'
  return 'TASK'
}

// ───────────────────────── 状态机 ─────────────────────────

interface ConvergenceState {
  key: string
  /** 账本档位：同一账本内只升不降（TASK → CODING），切回只读工具不降级。 */
  tier: ConvergenceTier
  budgetLimit: number
  budgetUsed: number
  repeatStreak: number
  lastCallFingerprint: string | null
  noProgressStreak: number
  seenOutputs: Set<string>
  softReminders: number
  hardStopped: boolean
  hardStopCode: ConvergenceCircuitKind | null
  lastUsedAt: number
}

interface ResumeGrant {
  taskId: string
  stepId: string | null
  tier: ConvergenceTier
  bonus: number
  pauseEventId: string
}

/** 活跃作用域上限（LRU / FIFO 淘汰，防止跨会话无限累积）。 */
export const CONVERGENCE_MAX_ACTIVE_SCOPES = 256
/** 待生效的「继续任务」加预算授权上限（FIFO 淘汰）。 */
export const CONVERGENCE_MAX_RESUME_GRANTS = 256
/** 已处理暂停事件幂等键上限（FIFO 淘汰；同一事件不会重复加预算）。 */
const MAX_GRANTED_PAUSES = 512

/**
 * 任务级稳定建账键：`task:<taskId>:step:<stepId|task-root>`。
 *
 * **绝不掺 `tier`**：同一步骤交替调用只读（TASK）/ 编码（CODING）工具时，
 * 账本必须保持同一份——换档只单调抬升预算上限，不重建账本、不清零计数。
 *
 * 定时 occurrence 由它自己的专用 Step（`occurrenceStepIdOf`，同一 occurrence 稳定、
 * 不同 occurrence 必不同）承接，账本因此天然按 occurrence 隔离。
 */
function taskGrantKey(taskId: string, stepId: string | null): string {
  return `task:${taskId}:step:${stepId ?? 'task-root'}`
}

function scopeKeyOf(scope: ConvergenceScope): string {
  if (scope.taskId === null) {
    return `chat:${scope.sessionId}:${scope.turnKey ?? 'no-turn'}`
  }
  if (scope.ephemeral === true) {
    // PENDING 未批准任务：按轮独立建账，硬停只终止本轮，不永久锁死尚未启动的步骤。
    return `ephemeral:${scope.sessionId}:${scope.turnKey ?? 'no-turn'}:${scope.taskId}`
  }
  // 正式任务：稳定键（taskId + stepId），跨轮 / 跨会话 / 换档续跑都命中同一份账本。
  return taskGrantKey(scope.taskId, scope.stepId)
}

function tierKey(tier: ConvergenceTier): keyof ConvergenceBudgets {
  return tier === 'CHAT' ? 'chat' : tier === 'CODING' ? 'coding' : 'task'
}

/** 档位单调排序：同一账本里只升不降。 */
function tierRank(tier: ConvergenceTier): number {
  return tier === 'CODING' ? 2 : tier === 'TASK' ? 1 : 0
}

function evictOldest<T>(map: Map<string, T>, limit: number): void {
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) return
    map.delete(oldest)
  }
}

function evictOldestSet(set: Set<string>, limit: number): void {
  while (set.size > limit) {
    const oldest = set.values().next().value
    if (oldest === undefined) return
    set.delete(oldest)
  }
}

export class ConvergenceGuard {
  private readonly thresholds: ResolvedConvergenceThresholds
  private readonly states = new Map<string, ConvergenceState>()
  private readonly resumeGrants = new Map<string, ResumeGrant>()
  private readonly grantedPauses = new Set<string>()
  private tick = 0

  constructor(thresholds?: ConvergenceThresholds) {
    this.thresholds = resolveConvergenceThresholds(thresholds)
  }

  /** 只读阈值视图（测试 / 状态页用）。 */
  thresholdsView(): ResolvedConvergenceThresholds {
    return {
      budgets: { ...this.thresholds.budgets },
      resumeBonus: { ...this.thresholds.resumeBonus },
      repeatThreshold: this.thresholds.repeatThreshold,
      noProgressThreshold: this.thresholds.noProgressThreshold,
      softReminderLimit: this.thresholds.softReminderLimit,
    }
  }

  /** 观察面：当前作用域计数（不触发任何状态变化）。 */
  snapshot(scope: ConvergenceScope): {
    tier: ConvergenceTier
    budgetUsed: number
    budgetLimit: number
    softReminders: number
    repeatStreak: number
    noProgressStreak: number
    hardStopped: boolean
    hardStopCode: ConvergenceCircuitKind | null
  } | null {
    const state = this.states.get(scopeKeyOf(scope))
    if (state === undefined) return null
    return {
      tier: state.tier,
      budgetUsed: state.budgetUsed,
      budgetLimit: state.budgetLimit,
      softReminders: state.softReminders,
      repeatStreak: state.repeatStreak,
      noProgressStreak: state.noProgressStreak,
      hardStopped: state.hardStopped,
      hardStopCode: state.hardStopCode,
    }
  }

  /** 工具执行前：预算 / 精确重复 / 已硬停。 */
  beginCall(scope: ConvergenceScope, call: ConvergenceCall): ConvergenceDecision {
    const state = this.activate(scope)
    const fingerprint = fingerprintToolCall(call.tool, call.args)
    if (state.hardStopped) {
      return this.decisionOf(scope, state, call, fingerprint, null, null, 'HARD_STOP', state.hardStopCode ?? 'TOOL_CONVERGENCE_LOOP')
    }
    if (state.budgetUsed >= state.budgetLimit) {
      state.hardStopped = true
      state.hardStopCode = 'STEP_TOOL_BUDGET'
      return this.decisionOf(scope, state, call, fingerprint, null, null, 'HARD_STOP', 'STEP_TOOL_BUDGET')
    }
    state.budgetUsed += 1
    const streak = fingerprint === state.lastCallFingerprint ? state.repeatStreak + 1 : 1
    state.repeatStreak = streak
    state.lastCallFingerprint = fingerprint
    if (streak >= this.thresholds.repeatThreshold) {
      if (state.softReminders >= this.thresholds.softReminderLimit) {
        state.hardStopped = true
        state.hardStopCode = 'TOOL_CONVERGENCE_LOOP'
        return this.decisionOf(scope, state, call, fingerprint, null, null, 'HARD_STOP', 'TOOL_CONVERGENCE_LOOP')
      }
      state.softReminders += 1
      const decision = this.decisionOf(scope, state, call, fingerprint, null, null, 'STEER', 'TOOL_CONVERGENCE_LOOP')
      state.repeatStreak = 0
      state.lastCallFingerprint = null
      state.noProgressStreak = 0
      return decision
    }
    return this.decisionOf(scope, state, call, fingerprint, null, null, 'ALLOW')
  }

  /** 工具执行后：产出物空 / 重复指纹 → 无进展计数；达阈值即软纠偏或硬收敛。 */
  observeResult(scope: ConvergenceScope, observation: ConvergenceObservation): ConvergenceDecision {
    const state = this.activate(scope)
    const fingerprint = fingerprintToolCall(observation.tool, observation.args)
    const output = extractConvergenceOutput({
      ...(observation.value === undefined ? {} : { value: observation.value }),
      ...(observation.text === undefined ? {} : { text: observation.text }),
      ...(observation.isError === undefined ? {} : { isError: observation.isError }),
    })
    if (state.hardStopped) {
      return this.decisionOf(scope, state, observation, fingerprint, output.fingerprint, output.empty, 'HARD_STOP', state.hardStopCode ?? 'TOOL_CONVERGENCE_LOOP')
    }

    let noProgress = false
    if (output.empty) {
      noProgress = true
    } else if (state.seenOutputs.has(output.fingerprint)) {
      // 换了参数 / 关键词，但产出指纹与本轮 / 本步已有产出完全相同 → 没有有效增量。
      noProgress = true
    } else {
      state.seenOutputs.add(output.fingerprint)
      if (state.seenOutputs.size > 128) {
        const oldest = state.seenOutputs.values().next().value
        if (oldest !== undefined) state.seenOutputs.delete(oldest)
      }
    }

    if (!noProgress) {
      state.noProgressStreak = 0
      return this.decisionOf(scope, state, observation, fingerprint, output.fingerprint, false, 'ALLOW')
    }
    state.noProgressStreak += 1
    if (state.noProgressStreak >= this.thresholds.noProgressThreshold) {
      if (state.softReminders >= this.thresholds.softReminderLimit) {
        state.hardStopped = true
        state.hardStopCode = 'TOOL_CONVERGENCE_LOOP'
        return this.decisionOf(scope, state, observation, fingerprint, output.fingerprint, output.empty, 'HARD_STOP', 'TOOL_CONVERGENCE_LOOP')
      }
      state.softReminders += 1
      const decision = this.decisionOf(scope, state, observation, fingerprint, output.fingerprint, output.empty, 'STEER', 'TOOL_CONVERGENCE_LOOP')
      state.noProgressStreak = 0
      state.repeatStreak = 0
      state.lastCallFingerprint = null
      return decision
    }
    return this.decisionOf(scope, state, observation, fingerprint, output.fingerprint, output.empty, 'ALLOW')
  }

  /**
   * 用户恢复 / 自动恢复：按当前档位追加一档预算，清空连撞窗与软提醒计数。
   *
   * `pauseEventId` 是幂等键（同一条 circuit_events 只加一次预算，双击继续不会重复加）。
   */
  grantResume(input: {
    taskId: string
    stepId: string | null
    tier: ConvergenceTier
    pauseEventId: string
    bonus?: number
  }): boolean {
    const pauseEventId = input.pauseEventId.trim()
    if (pauseEventId.length === 0 || this.grantedPauses.has(pauseEventId)) return false
    this.grantedPauses.add(pauseEventId)
    evictOldestSet(this.grantedPauses, MAX_GRANTED_PAUSES)
    const bonus = positive(input.bonus, this.thresholds.resumeBonus[tierKey(input.tier)])
    const state = this.findStateForTask(input.taskId, input.stepId)
    if (state !== null) {
      this.applyResumeToState(state, bonus)
      return true
    }
    this.resumeGrants.set(
      taskGrantKey(input.taskId, input.stepId),
      { ...input, bonus, pauseEventId },
    )
    evictOldest(this.resumeGrants, CONVERGENCE_MAX_RESUME_GRANTS)
    return true
  }

  /** 轮末：纯聊天 / PENDING 调研轮状态随轮清理；正式任务按步骤保留到任务结束。 */
  endTurn(sessionId: string, turnKey: string | null): void {
    const chatPrefix = `chat:${sessionId}:${turnKey ?? 'no-turn'}`
    const pendingPrefix = `ephemeral:${sessionId}:${turnKey ?? 'no-turn'}`
    for (const key of this.states.keys()) {
      if (key === chatPrefix || key.startsWith(`${chatPrefix}:`) || key === pendingPrefix || key.startsWith(`${pendingPrefix}:`)) {
        this.states.delete(key)
      }
    }
  }

  /** 任务终态 / 取消：清掉该任务的全部内存状态与待加预算授权。 */
  forgetTask(taskId: string): void {
    const needle = `:${taskId}:`
    for (const key of this.states.keys()) {
      if (key.includes(needle) || key.endsWith(`:${taskId}`)) this.states.delete(key)
    }
    for (const key of this.resumeGrants.keys()) {
      if (key.startsWith(taskGrantKey(taskId, '')) || key.startsWith(`${taskId}:`)) this.resumeGrants.delete(key)
    }
  }

  /** 步骤替换 / 计划结构修订：清掉该任务所有「待生效的加预算授权」（旧步骤不会再来取）。 */
  forgetTaskStepGrants(taskId: string): void {
    const prefix = `task:${taskId}:step:`
    for (const key of this.resumeGrants.keys()) {
      if (key.startsWith(prefix) || key.startsWith(`${taskId}:`)) this.resumeGrants.delete(key)
    }
  }

  /** 测试 / 状态页：当前内存作用域数量（上限 {@link CONVERGENCE_MAX_ACTIVE_SCOPES}）。 */
  size(): number {
    return this.states.size
  }

  /** 测试 / 状态页：待生效的加预算授权数量（上限 {@link CONVERGENCE_MAX_RESUME_GRANTS}）。 */
  resumeGrantsSize(): number {
    return this.resumeGrants.size
  }

  /** 运行时 dispose：清空全部内存状态，绝不把授权 / 计数留给下一个实例。 */
  dispose(): void {
    this.states.clear()
    this.resumeGrants.clear()
    this.grantedPauses.clear()
    this.tick = 0
  }

  private activate(scope: ConvergenceScope): ConvergenceState {
    const key = scopeKeyOf(scope)
    const existing = this.states.get(key)
    const base = this.thresholds.budgets[tierKey(scope.tier)]
    const grantKey = scope.taskId === null || scope.ephemeral === true
      ? ''
      : taskGrantKey(scope.taskId, scope.stepId)
    if (existing !== undefined) {
      existing.lastUsedAt = this.nextTick()
      // Map 的插入序做 LRU：重新插入即移到队尾。
      this.states.delete(key)
      this.states.set(key, existing)
      /**
       * 同一步骤换档（例如 TASK 20 → CODING 40）：**只单调抬升预算上限与档位**并保留账本，
       * 绝不清零 `budgetUsed` / `repeatStreak` / `noProgressStreak` / `softReminders` /
       * `hardStopped`。切回只读工具（CODING → TASK）也不降级、不重建账本。
       */
      if (tierRank(scope.tier) > tierRank(existing.tier)) existing.tier = scope.tier
      if (base > existing.budgetLimit) existing.budgetLimit = base
      const grant = grantKey.length === 0 ? undefined : this.resumeGrants.get(grantKey)
      if (grant !== undefined) {
        this.resumeGrants.delete(grantKey)
        this.applyResumeToState(existing, grant.bonus)
      }
      return existing
    }
    if (scope.taskId !== null && scope.ephemeral !== true) {
      // 步骤切换：同一任务只保留当前步骤的内存态，旧步骤计数 / 指纹立即清理。
      const prefix = `task:${scope.taskId}:`
      for (const stale of this.states.keys()) {
        if (stale.startsWith(prefix) && stale !== key) this.states.delete(stale)
      }
      // 旧步骤的待加预算授权同样作废（步骤已被替换 / 已是历史步骤，不会再来取）。
      const grantPrefix = `task:${scope.taskId}:step:`
      const currentGrantKey = taskGrantKey(scope.taskId, scope.stepId)
      for (const staleGrant of this.resumeGrants.keys()) {
        if (!staleGrant.startsWith(grantPrefix)) continue
        if (staleGrant !== currentGrantKey) this.resumeGrants.delete(staleGrant)
      }
    }
    const grant = grantKey.length === 0 ? undefined : this.resumeGrants.get(grantKey)
    const state: ConvergenceState = {
      key,
      tier: scope.tier,
      budgetLimit: base + (grant?.bonus ?? 0),
      budgetUsed: 0,
      repeatStreak: 0,
      lastCallFingerprint: null,
      noProgressStreak: 0,
      seenOutputs: new Set(),
      softReminders: 0,
      hardStopped: false,
      hardStopCode: null,
      lastUsedAt: this.nextTick(),
    }
    if (grant !== undefined) this.resumeGrants.delete(grantKey)
    this.states.set(key, state)
    evictOldest(this.states, CONVERGENCE_MAX_ACTIVE_SCOPES)
    return state
  }

  private findStateForTask(taskId: string, stepId: string | null): ConvergenceState | null {
    const exact = this.states.get(taskGrantKey(taskId, stepId))
    if (exact !== undefined) return exact
    // 暂停证据缺少步骤（无步骤任务）：退化到该任务最近使用的账本。
    if (stepId !== null) return null
    const prefix = `task:${taskId}:step:`
    let latest: ConvergenceState | null = null
    for (const [key, state] of this.states) {
      if (!key.startsWith(prefix)) continue
      if (latest === null || state.lastUsedAt >= latest.lastUsedAt) latest = state
    }
    return latest
  }

  private applyResumeToState(state: ConvergenceState, bonus: number): void {
    state.budgetLimit += bonus
    state.softReminders = 0
    state.repeatStreak = 0
    state.lastCallFingerprint = null
    state.noProgressStreak = 0
    state.hardStopped = false
    state.hardStopCode = null
    state.lastUsedAt = this.nextTick()
  }

  private nextTick(): number {
    this.tick += 1
    return this.tick
  }

  private decisionOf(
    scope: ConvergenceScope,
    state: ConvergenceState,
    call: ConvergenceCall,
    callFingerprint: string,
    outputFingerprint: string | null,
    outputEmpty: boolean | null,
    kind: ConvergenceDecisionKind,
    code?: ConvergenceCircuitKind,
  ): ConvergenceDecision {
    const evidence: ConvergenceEvidence = {
      tier: state.tier,
      task_id: scope.taskId,
      step_id: scope.stepId,
      ephemeral: scope.ephemeral === true,
      scheduled: scope.scheduled === true,
      tool: call.tool,
      budget_limit: state.budgetLimit,
      budget_used: state.budgetUsed,
      soft_reminders: state.softReminders,
      soft_reminder_limit: this.thresholds.softReminderLimit,
      repeat_threshold: this.thresholds.repeatThreshold,
      repeat_streak: state.repeatStreak,
      no_progress_threshold: this.thresholds.noProgressThreshold,
      no_progress_streak: state.noProgressStreak,
      call_fingerprint: callFingerprint,
      output_fingerprint: outputFingerprint,
      output_empty: outputEmpty,
    }
    return {
      kind,
      ...(code === undefined ? {} : { code }),
      instruction: this.instructionOf(scope, kind),
      humanMessage: this.humanMessageOf(scope, kind, code),
      evidence,
      scopeKey: state.key,
    }
  }

  private instructionOf(scope: ConvergenceScope, kind: ConvergenceDecisionKind): string {
    if (kind === 'ALLOW') return ''
    if (kind === 'STEER') return CONVERGENCE_STEER_INSTRUCTION
    // PENDING 未批准任务的纯调研轮：按纯聊天收口，只结束本轮，不暂停任务。
    if (scope.taskId === null || scope.ephemeral === true) return CONVERGENCE_CHAT_HARD_INSTRUCTION
    if (scope.scheduled === true) return CONVERGENCE_SCHEDULED_HARD_INSTRUCTION
    return CONVERGENCE_TASK_HARD_INSTRUCTION
  }

  private humanMessageOf(scope: ConvergenceScope, kind: ConvergenceDecisionKind, code?: ConvergenceCircuitKind): string {
    if (kind === 'ALLOW') return ''
    if (kind === 'STEER') return CONVERGENCE_STEER_HUMAN_MESSAGE
    if (scope.taskId === null || scope.ephemeral === true) {
      return '本轮工具调用已连续空转或达到单轮预算上限，已停止继续调用工具以免继续产生费用。'
    }
    if (scope.scheduled === true) return CONVERGENCE_SCHEDULED_HUMAN_MESSAGE
    return code === 'STEP_TOOL_BUDGET' ? CONVERGENCE_BUDGET_TASK_HUMAN_MESSAGE : CONVERGENCE_TASK_HUMAN_MESSAGE
  }
}
