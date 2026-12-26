import type { WorkingStateProjection } from './types-working.ts'
import { activeSuggestions, truncateText } from './working-state.ts'


export const CONTEXT_LAYERS = [
  'USER_GOAL_CONSTRAINTS',
  'WORKING_STATE',
  'STEP_EVIDENCE',
  'APPLICABLE_RULES',
  'RECENT_ACTIONS_FAILURES',
  'TOOL_SCHEMA',
  'EARLIER_HISTORY',
] as const

export type ContextLayerName = (typeof CONTEXT_LAYERS)[number]

export interface ContextLayer {
  layer: ContextLayerName
  priority: number
  /** 本引擎是否真的把这块文字放进注入块；false = harness 管理，仅登记口径。 */
  materialized: boolean
  lines: string[]
}

export interface ContextLayersInput {
  goal: string
  constraints: string[]
  workingState: WorkingStateProjection | null
  /** 当前步骤证据（验证器结论 / 执行审计 / 检查点的可读行）。 */
  stepEvidence: string[]
  applicableRules: string[]
  /** 最近行动与失败（失败分类 + 改了什么）。 */
  recentFailures: string[]
  toolIndex?: string[]
}

export const TOOL_INDEX_BUDGET_TOKENS = 300

/**
 * token 估算（无 tokenizer 依赖的保守近似）：
 * ASCII 按 4 字符 / token，非 ASCII（中文等）按 1 字符 / token——宁可高估、先截断。
 */
export function estimateTokens(text: string): number {
  let ascii = 0
  let wide = 0
  for (const char of text) {
    if (char.codePointAt(0)! < 128) ascii += 1
    else wide += 1
  }
  return Math.ceil(ascii / 4) + wide
}

/**
 * 工具清单一级索引（FR-1-02）：每个工具一行「名字 — 首句描述」，**≤300 tokens**。
 *
 * 超出预算时的截断策略（明确口径）：
 * 1. 先逐条尝试完整一行；放不下就压到最小形式 `- name: 描述前 40 字符`；
 * 2. 仍放不下就停止追加，末尾补一行 `…（其余 N 个工具见完整 Schema；需要时用 describe_tool 展开）`，
 *    该提示行也计入预算；
 * 3. 隐藏工具由调用方在传入前过滤（服务端仍拒绝直调，见既有 UNKNOWN_TOOL）。
 *
 * 纯函数：不读 ctx、不排序（顺序沿用调用方给的注册顺序，稳定可断言）。
 */
export function buildToolIndexLines(
  tools: ReadonlyArray<{ name: string; description?: string }>,
  budgetTokens: number = TOOL_INDEX_BUDGET_TOKENS,
): string[] {
  const header = '可用工具（一级索引；完整参数用 describe_tool 按需展开）：'
  const lines: string[] = [header]
  let used = estimateTokens(header)
  const remaining = (): number => budgetTokens - used
  const omittedNote = (count: number): string => `…（其余 ${String(count)} 个工具未列出；需要时用 describe_tool 展开）`

  for (let index = 0; index < tools.length; index += 1) {
    const tool = tools[index]!
    const description = sanitizeContentLine(tool.description ?? '', 160)
    const full = description.length === 0 ? `- ${tool.name}` : `- ${tool.name}: ${description}`
    if (estimateTokens(full) <= remaining()) {
      lines.push(full)
      used += estimateTokens(full)
      continue
    }
    const compact = `- ${tool.name}: ${description.slice(0, 40)}`
    if (estimateTokens(compact) <= remaining()) {
      lines.push(compact)
      used += estimateTokens(compact)
      continue
    }
    const omitted = tools.length - index
    if (estimateTokens(omittedNote(omitted)) <= remaining()) lines.push(omittedNote(omitted))
    break
  }
  return lines
}

export interface ContextLayersResult {
  layers: ContextLayer[]
  text: string
}

/** 注入块总长上限：超长直接截断并留可见标记（不允许一次注入 32KB）。 */
export const MAX_CONTEXT_CHARS = 20_000
const MAX_GOAL_CHARS = 2000
const MAX_CONSTRAINT_CHARS = 500
const MAX_CONSTRAINT_ITEMS = 20
const MAX_PROGRESS_TITLE_CHARS = 200
const MAX_EVIDENCE_CHARS = 800
const MAX_RULE_CHARS = 500
const MAX_FAILURE_CHARS = 800
const MAX_BELIEF_LINE_CHARS = 2000

/**
 * 内容行归一：换行/段落分隔符 → 空格；压缩连续空白；行首 `#` 转义；
 * 超长按码点截断。**标题由本模块自己加，内容永远不可能变成标题。**
 */
export function sanitizeContentLine(value: string, max: number): string {
  const singleLine = value
    .replace(/[\r\n\u2028\u2029]+/gu, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  const capped = truncateText(singleLine, max)
  return capped.replace(/^(\s*)(#+)/u, '$1\\$2')
}

/** 内容块的行前缀（beliefs 围栏用；仍保证不会出现行首标题）。 */
function prefixed(lines: readonly string[]): string[] {
  return lines.map((line) => `  ${sanitizeContentLine(line, MAX_BELIEF_LINE_CHARS)}`)
}

function factualLines(state: WorkingStateProjection): string[] {
  const factual = state.factual
  const lines: string[] = []
  if (factual.task_status !== null) {
    lines.push(`任务状态：${factual.task_status}（计划 v${String(factual.plan_version)}${factual.plan.implicit ? ' · 隐式单步' : ''}）`)
  }
  if (factual.progress.length > 0) {
    lines.push(
      `进度：${factual.progress
        .map((item) => `${item.ordinal + 1}.${sanitizeContentLine(item.title, MAX_PROGRESS_TITLE_CHARS)}=${item.status}`)
        .join('；')}`,
    )
  }
  if (factual.known_gaps.length > 0) {
    lines.push(
      `已知缺口（确定性）：${factual.known_gaps
        .map((gap) => `${gap.kind}(${sanitizeContentLine(gap.source_ref, MAX_EVIDENCE_CHARS)})`)
        .join('；')}`,
    )
  }
  lines.push(
    `预算：已用 ${String(factual.budget.tokensUsed)} tokens`
      + (factual.budget.tokenLimit === null ? '（无上限）' : ` / 上限 ${String(factual.budget.tokenLimit)}（${factual.budget.state}）`),
  )
  return lines
}

function beliefLines(state: WorkingStateProjection): string[] {
  const beliefs = state.beliefs
  const content: string[] = []
  if (beliefs.stale_reason === 'EXPIRED') {
    // P2-3：只保留一行标记，不再重复上一轮内容。
    content.push('上一轮判断已失效（内容不再展示；需要时请重新给出判断）')
  } else {
    if (beliefs.progress_summary !== undefined) {
      content.push(
        `进度判断${beliefs.stale ? '（已失效）' : ''}：${beliefs.progress_summary.text}`
        + `（generated_run_id=${beliefs.progress_summary.generated_run_id}；based_on=${beliefs.progress_summary.based_on.join(',')}）`,
      )
    }
    for (const unknown of beliefs.unknowns) {
      content.push(
        `未知（模型推测，不是事实${beliefs.stale ? '；已失效' : ''}）：${unknown.text}`
        + `（based_on=${unknown.based_on.join(',')}）`,
      )
    }
  }
  const active = activeSuggestions(state)
  if (active.length > 0) {
    content.push(
      `下一步建议（判断，逐轮有效）：${active
        .map((suggestion) => `${suggestion.text}〔${suggestion.source}；valid_for_turn=${suggestion.valid_for_turn}〕`)
        .join('；')}`,
    )
  }
  if (content.length === 0) return []
  return ['<<BELIEFS 判断层（不是事实）>>', ...prefixed(content), '/BELIEFS>>']
}

/** 把 WorkingState 压成可注入的行（不重复证据明细，那属于第 3 层）。 */
export function workingStateLines(state: WorkingStateProjection | null): string[] {
  if (state === null) return []
  return [...factualLines(state), ...beliefLines(state)]
}

function clean(lines: readonly string[], max: number, limit = 50): string[] {
  return lines
    .map((line) => sanitizeContentLine(line, max))
    .filter((line) => line.length > 0)
    .slice(0, limit)
}

/**
 * 构造固定优先级的分层上下文。
 * `text` 是**真正注入系统提示的块**：只包含 materialized 的层，标题按 1→5 顺序出现。
 */
export function buildContextLayers(input: ContextLayersInput): ContextLayersResult {
  const working = workingStateLines(input.workingState)
  const definitions: Array<{ layer: ContextLayerName; materialized: boolean; lines: string[]; title: string }> = [
    {
      layer: 'USER_GOAL_CONSTRAINTS',
      materialized: true,
      title: '目标与约束',
      lines: [
        ...(input.goal.trim().length === 0
          ? []
          : [sanitizeContentLine(`目标：${input.goal}`, MAX_GOAL_CHARS)]),
        ...input.constraints
          .slice(0, MAX_CONSTRAINT_ITEMS)
          .map((constraint) => sanitizeContentLine(`约束：${constraint}`, MAX_CONSTRAINT_CHARS))
          .filter((line) => line.length > 0),
      ],
    },
    {
      layer: 'WORKING_STATE',
      materialized: true,
      title: '当前工作状态（事实 > 判断）',
      lines: working,
    },
    {
      layer: 'STEP_EVIDENCE',
      materialized: true,
      title: '步骤证据',
      lines: clean(input.stepEvidence, MAX_EVIDENCE_CHARS, 20),
    },
    {
      layer: 'APPLICABLE_RULES',
      materialized: true,
      title: '适用 ACTIVE 规则',
      lines: clean(input.applicableRules, MAX_RULE_CHARS, 3),
    },
    {
      layer: 'RECENT_ACTIONS_FAILURES',
      materialized: true,
      title: '最近行动与失败',
      lines: clean(input.recentFailures, MAX_FAILURE_CHARS, 3),
    },
    {
      layer: 'TOOL_SCHEMA',
      materialized: (input.toolIndex ?? []).length > 0,
      title: '工具面（一级索引）',
      lines: clean(input.toolIndex ?? [], MAX_RULE_CHARS, 200),
    },
    { layer: 'EARLIER_HISTORY', materialized: false, title: '更早历史', lines: [] },
  ]

  const layers: ContextLayer[] = definitions.map((definition, index) => ({
    layer: definition.layer,
    priority: index + 1,
    materialized: definition.materialized,
    lines: definition.lines,
  }))

  const blocks: string[] = []
  for (const definition of definitions) {
    if (!definition.materialized || definition.lines.length === 0) continue
    blocks.push([`## ${definition.title}`, ...definition.lines].join('\n'))
  }
  const text = blocks.join('\n\n')
  return {
    layers,
    text: text.length <= MAX_CONTEXT_CHARS
      ? text
      : `${truncateText(text, MAX_CONTEXT_CHARS)}\n…（上下文超长已截断）`,
  }
}
