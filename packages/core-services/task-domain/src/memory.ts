import { DomainError } from './errors.ts'


export const MEMORY_ASSET_KINDS = ['PREFERENCE', 'CORRECTION', 'WORKFLOW'] as const
export type MemoryAssetKind = (typeof MEMORY_ASSET_KINDS)[number]

export const MEMORY_ASSET_STATES = ['DRAFT', 'ACTIVE', 'SUSPECT', 'DISABLED', 'RETIRED', 'REJECTED'] as const
export type MemoryAssetState = (typeof MEMORY_ASSET_STATES)[number]

/** 日 / 周 / 月整理周期（冻结契约 §2.2 / §6）。 */
export const MEMORY_MAINTENANCE_KINDS = ['DAILY', 'WEEKLY', 'MONTHLY'] as const
export type MemoryMaintenanceKind = (typeof MEMORY_MAINTENANCE_KINDS)[number]

export function isMemoryMaintenanceKind(value: unknown): value is MemoryMaintenanceKind {
  return typeof value === 'string' && (MEMORY_MAINTENANCE_KINDS as readonly string[]).includes(value.toUpperCase())
}

export function readMemoryMaintenanceKind(value: unknown): MemoryMaintenanceKind {
  const upper = typeof value === 'string' ? value.toUpperCase() : ''
  if (!(MEMORY_MAINTENANCE_KINDS as readonly string[]).includes(upper)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `maintenance kind 必须是 ${MEMORY_MAINTENANCE_KINDS.join(' / ')} 之一，收到 ${JSON.stringify(value)}`,
    )
  }
  return upper as MemoryMaintenanceKind
}

/** GC 年龄阈值（冻结契约 §6.3）：DRAFT>90 天；SUSPECT / DISABLED>30 天。ACTIVE 永不自动退役。 */
export const DRAFT_GC_AGE_MS = 90 * 24 * 60 * 60 * 1000
export const SUSPECT_GC_AGE_MS = 30 * 24 * 60 * 60 * 1000
export const DISABLED_GC_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** 周整理的「长期未验证」阈值（只报告，不改变状态）。 */
export const LONG_UNVERIFIED_AGE_MS = 90 * 24 * 60 * 60 * 1000

/** 版本行的最小年龄事实（兼容存储行 / 纯函数输入）。 */
export interface MemoryVersionAgeRow {
  version: number
  state: string
  createdAt: number
  /** 可选：版本行当时的 scope（月度「过度泛化」判定用）。 */
  scope?: string
  /** 可选：SUSPECT 版本行的反例证据 refs（周整理下钻用）。 */
  suspectEvidenceRefs?: readonly string[]
}

/**
 * `state_entered_at`：**进入当前状态的那条版本行**的 `created_at`。
 *
 * 实现：从最高版本倒着找当前状态的连续区间，取区间里版本最小的那一行。
 * 例：DRAFT(v1,100d) → ACTIVE(v2,5d) → DISABLED(v3,2d) 的 state_entered_at = v3 的时间，
 * 不能拿资产创建时间判 30 天——那会把刚停用的老规则误退役。
 */
export function stateEnteredAtOf(
  versions: readonly MemoryVersionAgeRow[],
  fallback: number,
): number {
  if (versions.length === 0) return fallback
  const sorted = [...versions].sort((left, right) => left.version - right.version)
  const latestState = sorted[sorted.length - 1]!.state.toUpperCase()
  let enteredAt = sorted[sorted.length - 1]!.createdAt
  for (let index = sorted.length - 1; index >= 0; index -= 1) {
    const row = sorted[index]!
    if (row.state.toUpperCase() !== latestState) break
    enteredAt = row.createdAt
  }
  return enteredAt
}

export type MemoryGcVerdict =
  | { action: 'RETIRE'; reason: string; ageMs: number; thresholdMs: number }
  | { action: 'ARCHIVE_ONLY'; reason: string }
  | { action: 'SKIP'; reason: string }

/**
 * 纯函数 GC 判定（冻结契约 §6.3）。**只在月整理使用**；ACTIVE 永远 SKIP。
 * REJECTED / RETIRED 只在报告里记归档，不改资产行。
 */
export function memoryGcVerdict(state: string, stateEnteredAt: number, now: number): MemoryGcVerdict {
  const normalized = state.toUpperCase()
  const ageMs = now - stateEnteredAt
  if (normalized === 'ACTIVE') return { action: 'SKIP', reason: 'ACTIVE 永不自动退役' }
  if (normalized === 'REJECTED' || normalized === 'RETIRED') {
    return { action: 'ARCHIVE_ONLY', reason: `${normalized} 只在整理报告归档，不改资产行` }
  }
  const threshold = normalized === 'DRAFT'
    ? DRAFT_GC_AGE_MS
    : normalized === 'SUSPECT'
      ? SUSPECT_GC_AGE_MS
      : normalized === 'DISABLED'
        ? DISABLED_GC_AGE_MS
        : null
  if (threshold === null) return { action: 'SKIP', reason: `未知状态 ${normalized}：不处理` }
  if (ageMs <= threshold) {
    return {
      action: 'SKIP',
      reason: `${normalized} 进入当前状态 ${Math.floor(ageMs / (24 * 60 * 60 * 1000))} 天，未超过 ${Math.floor(threshold / (24 * 60 * 60 * 1000))} 天`,
    }
  }
  return {
    action: 'RETIRE',
    reason: `GC：${normalized} 进入当前状态超过 ${Math.floor(threshold / (24 * 60 * 60 * 1000))} 天`,
    ageMs,
    thresholdMs: threshold,
  }
}

/** `maint:<kind>:<YYYY-MM-DD>:v<version>`（冻结契约 §2.2；重跑只递增 version）。 */
export function memoryMaintenanceRunId(kind: MemoryMaintenanceKind | string, date: string, version: number): string {
  return `maint:${String(kind).toUpperCase()}:${date}:v${version}`
}

/** ISO 周键（`YYYY-Www`），用于「本周是否已跑过 WEEKLY」。 */
export function isoWeekKeyOfDate(date: string): string {
  const parsed = parseDateKey(date)
  const day = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day))
  const weekday = day.getUTCDay() === 0 ? 7 : day.getUTCDay()
  day.setUTCDate(day.getUTCDate() + 4 - weekday)
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1))
  const week = Math.ceil((((day.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7)
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** 月键（`YYYY-MM`），用于「本月是否已跑过 MONTHLY」。 */
export function monthKeyOfDate(date: string): string {
  const parsed = parseDateKey(date)
  return `${parsed.year}-${String(parsed.month).padStart(2, '0')}`
}

function parseDateKey(date: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date)
  if (match === null) {
    throw new DomainError('EXIT_INVALID_COMMAND', `日期必须是 YYYY-MM-DD，收到 ${JSON.stringify(date)}`)
  }
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

export const MEMORY_STATE_TRANSITIONS: Readonly<Record<MemoryAssetState, readonly MemoryAssetState[]>> = {
  DRAFT: ['ACTIVE', 'REJECTED', 'RETIRED'],
  // ACTIVE→ACTIVE 只由 `memory.approve` 解释为 **re-scope**（晋升全局 / 降域）：
  // 版本 +1、scope 变更、事件 ACTIVE→ACTIVE（reason='re-scoped'）。其他命令不指向 ACTIVE。
  ACTIVE: ['ACTIVE', 'SUSPECT', 'DISABLED', 'RETIRED'],
  SUSPECT: ['ACTIVE', 'RETIRED'],
  DISABLED: ['RETIRED'],
  REJECTED: ['RETIRED'],
  RETIRED: [],
}

export const INJECTION_POINTS = ['TASK_PLANNING', 'STEP_EXECUTION', 'VERIFICATION'] as const
export type InjectionPoint = (typeof INJECTION_POINTS)[number]

export const ENFORCEMENT_KINDS = [
  'DETERMINISTIC_VALIDATOR',
  'WORKFLOW_CONSTRAINT',
  'LLM_SEMANTIC_CHECK',
  'REFERENCE_ONLY',
] as const
export type EnforcementKind = (typeof ENFORCEMENT_KINDS)[number]

export const ENFORCEMENT_ON_FAILURE = ['BLOCK_COMPLETION', 'REPAIR', 'ASK_USER', 'RECORD_ONLY'] as const
export type EnforcementOnFailure = (typeof ENFORCEMENT_ON_FAILURE)[number]

/** 全局作用域字面量。 */
export const GLOBAL_RULE_SCOPE = 'global'

export function isMemoryAssetKind(value: unknown): value is MemoryAssetKind {
  return typeof value === 'string' && (MEMORY_ASSET_KINDS as readonly string[]).includes(value.toUpperCase())
}

/** 读边界归一：大小写不敏感（库内值不可信，非法值 fail loud）。 */
export function readMemoryAssetKind(value: unknown): MemoryAssetKind {
  const upper = typeof value === 'string' ? value.toUpperCase() : ''
  if (!isMemoryAssetKind(upper)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `asset_kind 必须是 ${MEMORY_ASSET_KINDS.join(' / ')} 之一，收到 ${JSON.stringify(value)}`,
    )
  }
  return upper as MemoryAssetKind
}

export function isMemoryAssetState(value: unknown): value is MemoryAssetState {
  return typeof value === 'string' && (MEMORY_ASSET_STATES as readonly string[]).includes(value.toUpperCase())
}

export function readMemoryAssetState(value: unknown): MemoryAssetState {
  const upper = typeof value === 'string' ? value.toUpperCase() : ''
  if (!isMemoryAssetState(upper)) {
    throw new Error(`memory_assets.state 不是六态之一：${JSON.stringify(value)}（库内数据不可信）`)
  }
  return upper as MemoryAssetState
}

/** 合法迁移判定（纯函数；命令层在事务内调用，非法即 EXIT_INVALID_COMMAND）。 */
export function canMemoryTransition(from: MemoryAssetState, to: MemoryAssetState): boolean {
  return MEMORY_STATE_TRANSITIONS[from].includes(to)
}

export function assertMemoryTransition(from: MemoryAssetState, to: MemoryAssetState): void {
  if (canMemoryTransition(from, to)) return
  throw new DomainError(
    'EXIT_INVALID_COMMAND',
    `记忆资产状态迁移非法：${from} → ${to}（${from} 允许：${MEMORY_STATE_TRANSITIONS[from].join(' / ') || '无出边'}）`,
  )
}

export function workspaceRuleScope(memoryScopeId: string): string {
  const id = memoryScopeId.trim()
  if (id.length === 0) throw new DomainError('EXIT_INVALID_COMMAND', 'memory_scope_id 不能为空')
  if (id.includes('workspace:') || /\s/u.test(id)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `memory_scope_id 形状非法：${JSON.stringify(memoryScopeId)}`)
  }
  return `workspace:${id}`
}

export function validateRuleScope(scope: unknown): { ok: true; scope: string } | { ok: false; reason: string } {
  if (typeof scope !== 'string' || scope.trim().length === 0) {
    return { ok: false, reason: 'scope 必须是非空字符串（global / workspace: / project: / task:）' }
  }
  const text = scope.trim()
  if (text === GLOBAL_RULE_SCOPE) return { ok: true, scope: text }
  if (text.startsWith('task_type:')) {
    return { ok: false, reason: 'task_type 不能单独作为 scope：请用 project:<workspace_id>:task_type:<scenarioId>' }
  }
  if (text.startsWith('workspace:')) {
    const memoryScopeId = text.slice('workspace:'.length)
    if (!isScopeId(memoryScopeId)) {
      return { ok: false, reason: `workspace scope 的 memory_scope_id 非法：${JSON.stringify(memoryScopeId)}` }
    }
    return { ok: true, scope: `workspace:${memoryScopeId}` }
  }
  if (text.startsWith('project:')) {
    const rest = text.slice('project:'.length)
    const marker = ':task_type:'
    const markerIndex = rest.indexOf(marker)
    if (markerIndex === -1) {
      if (!isScopeId(rest)) {
        return { ok: false, reason: `project scope 的 workspace_id 非法：${JSON.stringify(rest)}` }
      }
      return { ok: true, scope: `project:${rest}` }
    }
    const workspaceId = rest.slice(0, markerIndex)
    const scenarioId = rest.slice(markerIndex + marker.length)
    if (!isScopeId(workspaceId) || !isScopeId(scenarioId)) {
      return {
        ok: false,
        reason: `project:...:task_type: 的 workspace_id / scenarioId 非法：${JSON.stringify({ workspaceId, scenarioId })}`,
      }
    }
    return { ok: true, scope: `project:${workspaceId}:task_type:${scenarioId}` }
  }
  if (text.startsWith('task:')) {
    const taskId = text.slice('task:'.length)
    if (!isScopeId(taskId)) {
      return { ok: false, reason: `task scope 的 taskId 非法：${JSON.stringify(taskId)}` }
    }
    return { ok: true, scope: `task:${taskId}` }
  }
  return {
    ok: false,
    reason: `scope 必须是 global / workspace:<memory_scope_id> / project:<workspace_id>[:task_type:<scenarioId>] / task:<taskId>，收到 ${JSON.stringify(scope)}`,
  }
}

function isScopeId(value: string): boolean {
  return value.trim().length > 0 && !/\s/u.test(value) && !value.includes(':')
}

/** 解析后的 scope 形状（命令层的存在性校验用它分支；纯函数不做 I/O）。 */
export type RuleScopeShape =
  | { kind: 'global' }
  | { kind: 'workspace'; memoryScopeId: string }
  | { kind: 'project'; workspaceId: string; taskType: string | null }
  | { kind: 'task'; taskId: string }

export function parseRuleScope(scope: string): RuleScopeShape {
  const checked = requireRuleScope(scope)
  if (checked === GLOBAL_RULE_SCOPE) return { kind: 'global' }
  if (checked.startsWith('workspace:')) {
    return { kind: 'workspace', memoryScopeId: checked.slice('workspace:'.length) }
  }
  if (checked.startsWith('project:')) {
    const rest = checked.slice('project:'.length)
    const marker = ':task_type:'
    const index = rest.indexOf(marker)
    if (index === -1) return { kind: 'project', workspaceId: rest, taskType: null }
    return { kind: 'project', workspaceId: rest.slice(0, index), taskType: rest.slice(index + marker.length) }
  }
  return { kind: 'task', taskId: checked.slice('task:'.length) }
}

export function requireRuleScope(scope: unknown): string {
  const checked = validateRuleScope(scope)
  if (!checked.ok) throw new DomainError('EXIT_INVALID_COMMAND', checked.reason)
  return checked.scope
}

/** 披露匹配上下文（项目 / 任务类型 / 任务三种 scope 需要它；workspace 仍按 memory_scope_id）。 */
export interface RuleScopeContext {
  memoryScopeId?: string | null
  workspaceId?: string | null
  taskType?: string | null
  taskId?: string | null
}

export function ruleScopeMatches(
  scope: string,
  memoryScopeId: string | null,
  context: Omit<RuleScopeContext, 'memoryScopeId'> = {},
): boolean {
  if (scope === GLOBAL_RULE_SCOPE) return true
  if (scope.startsWith('workspace:')) {
    return memoryScopeId !== null && scope === `workspace:${memoryScopeId}`
  }
  if (scope.startsWith('project:')) {
    if (context.workspaceId === undefined || context.workspaceId === null) return false
    const parsed = parseRuleScope(scope)
    if (parsed.kind !== 'project' || parsed.workspaceId !== context.workspaceId) return false
    if (parsed.taskType === null) return true
    return context.taskType !== undefined && context.taskType !== null && parsed.taskType === context.taskType
  }
  if (scope.startsWith('task:')) {
    return context.taskId !== undefined && context.taskId !== null && scope === `task:${context.taskId}`
  }
  return false
}

/** 作用域具体度（数值越小越优先）：task > project+task_type > project/workspace > global。 */
export function ruleScopeRank(scope: string): number {
  if (scope.startsWith('task:')) return 0
  if (scope.startsWith('project:')) return scope.includes(':task_type:') ? 1 : 2
  if (scope.startsWith('workspace:')) return 2
  return 3
}

// ───────────────────────── 内容形状（按 asset_kind 的最小契约） ─────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyText(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function optionalStringArray(value: unknown): boolean {
  return value === undefined || value === null
    || (Array.isArray(value) && value.every((item) => typeof item === 'string'))
}

export function validateMemoryContent(kind: MemoryAssetKind, content: unknown): string[] {
  if (!isRecord(content)) return ['content 必须是对象']
  const errors: string[] = []
  switch (kind) {
    case 'PREFERENCE':
      if (!nonEmptyText(content.trigger)) errors.push('PREFERENCE 需要非空的 trigger')
      if (!nonEmptyText(content.action)) errors.push('PREFERENCE 需要非空的 action')
      if (!optionalStringArray(content.exceptions)) errors.push('PREFERENCE 的 exceptions 必须是字符串数组（可省略）')
      return errors
    case 'CORRECTION':
      if (!nonEmptyText(content.applicability)) errors.push('CORRECTION 需要非空的 applicability（适用范围）')
      if (!nonEmptyText(content.requirement)) errors.push('CORRECTION 需要非空的 requirement（要求的做法）')
      if (content.prohibition !== undefined && content.prohibition !== null && !nonEmptyText(content.prohibition)) {
        errors.push('CORRECTION 的 prohibition 必须是非空字符串（可省略）')
      }
      if (!optionalStringArray(content.exceptions)) errors.push('CORRECTION 的 exceptions 必须是字符串数组（可省略）')
      if (!optionalStringArray(content.source_case_ids)) {
        errors.push('CORRECTION 的 source_case_ids 必须是字符串数组（可省略）')
      }
      return errors
    case 'WORKFLOW': {
      const triggerOk = nonEmptyText(content.trigger) || (isRecord(content.trigger) && Object.keys(content.trigger).length > 0)
      if (!triggerOk) errors.push('WORKFLOW 需要非空的 trigger（字符串或对象）')
      if (!Array.isArray(content.inputs)) errors.push('WORKFLOW 需要 inputs 数组')
      if (!Array.isArray(content.fixed_steps) || content.fixed_steps.length === 0) {
        errors.push('WORKFLOW 需要非空的 fixed_steps 数组')
      }
      if (content.acceptance !== undefined && content.acceptance !== null && !Array.isArray(content.acceptance)) {
        errors.push('WORKFLOW 的 acceptance 必须是数组（可省略）')
      }
      if (content.branches !== undefined && content.branches !== null && !Array.isArray(content.branches)) {
        errors.push('WORKFLOW 的 branches 必须是数组（可省略）')
      }
      if (content.deliverables !== undefined && content.deliverables !== null && !Array.isArray(content.deliverables)) {
        errors.push('WORKFLOW 的 deliverables 必须是数组（可省略）')
      }
      if (
        content.exception_policy !== undefined
        && content.exception_policy !== null
        && typeof content.exception_policy !== 'string'
        && !isRecord(content.exception_policy)
      ) {
        errors.push('WORKFLOW 的 exception_policy 必须是对象或字符串（可省略）')
      }
      if (!optionalStringArray(content.source_task_ids)) {
        errors.push('WORKFLOW 的 source_task_ids 必须是字符串数组（可省略）')
      }
      return errors
    }
    default:
      return [`未知 asset_kind：${String(kind)}`]
  }
}

// ───────────────────────── 执行绑定形状 ─────────────────────────

export interface MemoryEnforcementInput {
  kind: EnforcementKind
  validatorRef?: string
  workflowStepId?: string
  onFailure: EnforcementOnFailure
}

export function readEnforcementKind(value: unknown): EnforcementKind {
  const upper = typeof value === 'string' ? value.toUpperCase() : ''
  if (!(ENFORCEMENT_KINDS as readonly string[]).includes(upper)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `enforcement.kind 必须是 ${ENFORCEMENT_KINDS.join(' / ')} 之一，收到 ${JSON.stringify(value)}`,
    )
  }
  return upper as EnforcementKind
}

export function readEnforcementOnFailure(value: unknown): EnforcementOnFailure {
  const upper = typeof value === 'string' ? value.toUpperCase() : ''
  if (!(ENFORCEMENT_ON_FAILURE as readonly string[]).includes(upper)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `enforcement.on_failure 必须是 ${ENFORCEMENT_ON_FAILURE.join(' / ')} 之一，收到 ${JSON.stringify(value)}`,
    )
  }
  return upper as EnforcementOnFailure
}

// ───────────────────────── 渐进披露：ApplicableRuleSet 的代码过滤 ─────────────────────────

/**
 * buildApplicableRuleSet 的输入资产（存储行 → 纯函数面的投影）。
 * `state` 是原始字符串：库内值不可信，但披露过滤**不抛错**——非 ACTIVE 直接不入选
 * （一个坏行不该让整次任务建链失败；读边界校验仍由命令层负责）。
 */
export interface ApplicableRuleAsset {
  assetId: string
  assetKind: string
  version: number
  state: string
  scope: string
  enforcementIds: readonly string[]
  content: unknown
  supersedes?: string | null
  enforcement?: readonly ApplicableRuleEnforcement[]
  evidenceRefs?: readonly string[]
}

/** 披露项里的执行绑定快照（完整对象，不只 id）。 */
export interface ApplicableRuleEnforcement {
  enforcementId: string
  version: number
  kind: string
  validatorRef: string | null
  workflowStepId: string | null
  onFailure: string
}

export interface ApplicableRuleItem {
  assetId: string
  version: number
  enforcementIds: string[]
  injectionPoint: InjectionPoint
  reason: string
  assetKind: string
  state: string
  scope: string
  trigger: string | null
  exceptions: string[]
  evidenceRefs: string[]
  enforcement: ApplicableRuleEnforcement[]
}

/** 供模型面渲染的精简行（不含原始案例 / 完整 examples）。 */
export interface ApplicableRuleLine {
  assetId: string
  assetKind: string
  version: number
  text: string
}

export interface ApplicableRuleSelection {
  items: ApplicableRuleItem[]
  lines: ApplicableRuleLine[]
  caseRefs: Array<{ correctionId: string; reason: string }>
}

/** 披露项的 trigger 文本（BehaviorRule / Workflow 的 trigger；Correction 的 applicability）。 */
export function ruleTriggerOf(assetKind: string, content: unknown): string | null {
  if (!isRecord(content)) return null
  const key = assetKind.toUpperCase() === 'CORRECTION' ? 'applicability' : 'trigger'
  const value = content[key]
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  if (value !== null && typeof value === 'object') return JSON.stringify(value)
  return null
}

export function ruleExceptionsOf(content: unknown): string[] {
  if (!isRecord(content) || !Array.isArray(content.exceptions)) return []
  return content.exceptions.filter((item): item is string => typeof item === 'string')
}

/** `supersedes` 指针的资产 id（兼容 `<id>` / `<id>@v<version>` / `<id>#v<version>`）。 */
export function supersededAssetIdOf(pointer: string | null | undefined): string | null {
  if (typeof pointer !== 'string') return null
  const text = pointer.trim()
  if (text.length === 0) return null
  const at = text.indexOf('@')
  const hash = text.indexOf('#')
  const cut = at === -1 ? hash : hash === -1 ? at : Math.min(at, hash)
  return cut === -1 ? text : text.slice(0, cut)
}

export function ruleTextOf(assetKind: string, content: unknown): string | null {
  if (!isRecord(content)) return null
  switch (assetKind.toUpperCase()) {
    case 'PREFERENCE': {
      if (nonEmptyText(content.action)) return String(content.action).trim()
      if (nonEmptyText(content.trigger)) return String(content.trigger).trim()
      return null
    }
    case 'CORRECTION':
      return nonEmptyText(content.requirement) ? String(content.requirement).trim() : null
    case 'WORKFLOW':
      if (nonEmptyText(content.trigger)) return String(content.trigger).trim()
      if (nonEmptyText(content.workflow_id)) return String(content.workflow_id).trim()
      return null
    default:
      return null
  }
}

export function buildApplicableRuleSet(input: {
  assets: readonly ApplicableRuleAsset[]
  memoryScopeId: string | null
  injectionPoint?: InjectionPoint
  workspaceId?: string | null
  taskType?: string | null
  taskId?: string | null
}): ApplicableRuleSelection {
  const injectionPoint = input.injectionPoint ?? 'STEP_EXECUTION'
  const context: Omit<RuleScopeContext, 'memoryScopeId'> = {
    workspaceId: input.workspaceId ?? null,
    taskType: input.taskType ?? null,
    taskId: input.taskId ?? null,
  }
  /**
   * 排序 = **scope 具体度优先**（task > project+task_type > project/workspace > global），
   * 同度内按 assetId 稳定排序。为什么必须在这里排：模型面只展示前 3 条
   * （`MAX_APPLICABLE_RULES`），先按 assetId 排会把更具体的规则挤出窗口。
   */
  const activeAssets = input.assets.filter((asset) => asset.state.toUpperCase() === 'ACTIVE')
  const supersededByActive = new Set<string>()
  for (const asset of activeAssets) {
    const replaced = supersededAssetIdOf(asset.supersedes)
    if (replaced !== null && replaced !== asset.assetId) supersededByActive.add(replaced)
  }
  const selected = activeAssets
    .filter((asset) => !supersededByActive.has(asset.assetId))
    .filter((asset) => ruleScopeMatches(asset.scope, input.memoryScopeId, context))
    .slice()
    .sort((left, right) => ruleScopeRank(left.scope) - ruleScopeRank(right.scope) || left.assetId.localeCompare(right.assetId))

  const items: ApplicableRuleItem[] = []
  const lines: ApplicableRuleLine[] = []
  const caseRefs: Array<{ correctionId: string; reason: string }> = []
  const seenCases = new Set<string>()
  for (const asset of selected) {
    items.push({
      assetId: asset.assetId,
      version: asset.version,
      enforcementIds: [...asset.enforcementIds],
      injectionPoint,
      reason: 'ACTIVE and in scope',
      assetKind: asset.assetKind,
      state: asset.state.toUpperCase(),
      scope: asset.scope,
      trigger: ruleTriggerOf(asset.assetKind, asset.content),
      exceptions: ruleExceptionsOf(asset.content),
      evidenceRefs: [...(asset.evidenceRefs ?? [])],
      enforcement: [...(asset.enforcement ?? [])],
    })
    const text = ruleTextOf(asset.assetKind, asset.content)
    if (text !== null) {
      lines.push({ assetId: asset.assetId, assetKind: asset.assetKind, version: asset.version, text })
    }
    if (asset.assetKind.toUpperCase() === 'CORRECTION' && isRecord(asset.content)) {
      const sourceCaseIds = asset.content.source_case_ids
      if (Array.isArray(sourceCaseIds)) {
        for (const caseId of sourceCaseIds) {
          if (typeof caseId !== 'string' || caseId.trim().length === 0 || seenCases.has(caseId)) continue
          seenCases.add(caseId)
          caseRefs.push({
            correctionId: caseId,
            reason: `规则 ${asset.assetId} 的来源案例；仅在规则歧义 / 同一错误复发 / 用户复盘时按需展开`,
          })
        }
      }
    }
  }
  return { items, lines, caseRefs }
}

// ───────────────────────── 生效预览（与真实注入同源） ─────────────────────────

/** 系统提示层单条上限（与 agent-policy context.ts 的 MAX_RULE_CHARS 一致）。 */
export const MEMORY_PREVIEW_SYSTEM_CHARS = 500
/** 工具尾部单条上限（与运行时 render 的 80 字符一致）。 */
export const MEMORY_PREVIEW_TOOL_CHARS = 80
export const MEMORY_PREVIEW_MAX_ITEMS = 3

/**
 * 单行化 + 行首标题转义 + 截断（**镜像** agent-policy 的 `sanitizeContentLine`）。
 *
 * 为什么不直接 import：agent-policy 依赖 task-domain（方向不能反过来）。两处口径由
 * 「同一份渲染测试」钉住：预览的 systemText 必须等于真实上下文层的规则行。
 */
function sanitizePreviewLine(value: string, max: number): string {
  const singleLine = value
    .replace(/[\r\n\u2028\u2029]+/gu, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  const chars = [...singleLine]
  const capped = chars.length <= max ? singleLine : `${chars.slice(0, Math.max(0, max - 1)).join('')}…`
  return capped.replace(/^(\s*)(#+)/u, '$1\\$2')
}

/** 工具尾部单行渲染（与 `renderApplicableRuleLines` 同口径：≤80，超长补 `…`）。 */
function renderToolRuleLine(value: string): string {
  const text = value.trim()
  return text.length <= MEMORY_PREVIEW_TOOL_CHARS ? text : `${text.slice(0, MEMORY_PREVIEW_TOOL_CHARS)}…`
}

export interface MemoryRulePreview {
  items: ApplicableRuleItem[]
  lines: ApplicableRuleLine[]
  caseRefs: Array<{ correctionId: string; reason: string }>
  /** 系统提示层（每条 ≤500 字，最多 3 条）。 */
  systemLines: string[]
  /** 工具结果尾部（每条 ≤80 字，最多 3 条）。 */
  toolLines: string[]
  systemText: string
  toolText: string
}

/**
 * `memoryPreview` 与真实注入的**同一份纯函数**：只做投影，不读库、不写披露记录。
 * 返回完整 items（asset/version/state/trigger/scope/exceptions/evidence_refs/enforcement）
 * 与两种渲染，验收逐项比较预览和真实请求 / 工具结果。
 */
export function buildMemoryRulePreview(selection: ApplicableRuleSelection): MemoryRulePreview {
  const selected = selection.lines.slice(0, MEMORY_PREVIEW_MAX_ITEMS)
  const systemLines = selected.map((line) => sanitizePreviewLine(line.text, MEMORY_PREVIEW_SYSTEM_CHARS))
  const toolLines = selected.map((line) => renderToolRuleLine(line.text))
  return {
    items: selection.items.slice(0, MEMORY_PREVIEW_MAX_ITEMS),
    lines: selected,
    caseRefs: selection.caseRefs,
    systemLines,
    toolLines,
    systemText: systemLines.join('\n'),
    toolText: toolLines.join('\n'),
  }
}

export interface MemoryMaintenanceReport {
  kind?: MemoryMaintenanceKind
  generatedAt: number
  countsByState: Record<string, number>
  duplicateCandidates: Array<{ assetKind: string; scope: string; assetIds: string[]; fingerprint: string }>
  activeConflicts: Array<{ assetKind: string; scope: string; subject: string; assetIds: string[]; reason: string }>
  suspectAssetIds: string[]
  /** DAILY：去重建议（只建议人工合并 / 拒绝，不自动处理）。 */
  duplicateSuggestions?: Array<{
    assetKind: string
    scope: string
    assetIds: string[]
    action: string
  }>
  /** WEEKLY：长期未验证（超过 LONG_UNVERIFIED_AGE_MS 未重新批准）的 ACTIVE。 */
  longUnverified?: Array<{ assetId: string; state: string; enteredAt: number; ageMs: number; reason: string }>
  /** WEEKLY：需要新验证的 SUSPECT（进决策中心，不在整理里恢复）。 */
  suspectNeedingReverification?: Array<{
    assetId: string
    suspectSince: number
    ageMs: number
    evidenceRefs: string[]
  }>
  /** MONTHLY：规范化摘要（只读统计）。 */
  normalizedSummary?: {
    assetCount: number
    byState: Record<string, number>
    byKind: Record<string, number>
    byScope: Record<string, number>
    duplicateGroups: number
    activeConflicts: number
  }
  /** MONTHLY：低价值 / 过度泛化 / 失效 / 已拒绝 / 已退役的归档候选（只报告）。 */
  archiveCandidates?: Array<{
    assetId: string
    state: string
    category: 'LOW_VALUE' | 'OVER_GENERALIZED' | 'INVALID' | 'REJECTED' | 'RETIRED'
    enteredAt: number
    ageMs: number
    reason: string
  }>
  /** MONTHLY：将被确定性 GC 处理的目标（before 事实；实际结果在 gc_actions_json）。 */
  gcTargets?: Array<{ assetId: string; state: string; stateEnteredAt: number; reason: string }>
}

function contentFingerprint(asset: ApplicableRuleAsset): string {
  return JSON.stringify(asset.content ?? null)
}

/** 规则「主题」：BehaviorRule 的 trigger / CorrectionRule 的 applicability / Workflow 的 trigger。 */
function ruleSubjectOf(assetKind: string, content: unknown): string | null {
  if (!isRecord(content)) return null
  const key = assetKind.toUpperCase() === 'CORRECTION' ? 'applicability' : 'trigger'
  const value = content[key]
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  return null
}

export interface MemoryMaintenanceAssetInput extends ApplicableRuleAsset {
  createdAt?: number
  updatedAt?: number
  approvedAt?: number | null
  /** 该资产的不可变版本行（用于 state_entered_at / 过度泛化判定）。 */
  versions?: readonly MemoryVersionAgeRow[]
}

export function buildMemoryMaintenanceReport(input: {
  assets: readonly MemoryMaintenanceAssetInput[]
  now: number
  kind?: MemoryMaintenanceKind
}): MemoryMaintenanceReport {
  const kind = input.kind ?? 'DAILY'
  const countsByState: Record<string, number> = {}
  for (const asset of input.assets) {
    const state = asset.state.toUpperCase()
    countsByState[state] = (countsByState[state] ?? 0) + 1
  }

  const duplicateGroups = new Map<string, string[]>()
  for (const asset of input.assets) {
    if (asset.state.toUpperCase() !== 'DRAFT') continue
    const key = `${asset.assetKind.toUpperCase()}\u0000${asset.scope}\u0000${contentFingerprint(asset)}`
    const ids = duplicateGroups.get(key) ?? []
    ids.push(asset.assetId)
    duplicateGroups.set(key, ids)
  }
  const duplicateCandidates = [...duplicateGroups.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([key, ids]) => {
      const [assetKind, scope, fingerprint] = key.split('\u0000')
      return { assetKind: assetKind ?? '', scope: scope ?? '', assetIds: ids, fingerprint: fingerprint ?? '' }
    })

  const conflictGroups = new Map<string, { kind: string; scope: string; subject: string; assets: ApplicableRuleAsset[] }>()
  for (const asset of input.assets) {
    if (asset.state.toUpperCase() !== 'ACTIVE') continue
    const subject = ruleSubjectOf(asset.assetKind, asset.content)
    if (subject === null) continue
    const key = `${asset.assetKind.toUpperCase()}\u0000${asset.scope}\u0000${subject}`
    const group = conflictGroups.get(key) ?? {
      kind: asset.assetKind.toUpperCase(),
      scope: asset.scope,
      subject,
      assets: [],
    }
    group.assets.push(asset)
    conflictGroups.set(key, group)
  }
  const activeConflicts = [...conflictGroups.values()]
    .filter((group) => new Set(group.assets.map((asset) => contentFingerprint(asset))).size > 1)
    .map((group) => ({
      assetKind: group.kind,
      scope: group.scope,
      subject: group.subject,
      assetIds: group.assets.map((asset) => asset.assetId).sort(),
      reason: '同一适用范围/触发条件存在多条 ACTIVE 且内容不同——需人工判定冲突（不自动激活或删除）',
    }))

  const enteredAtOf = (asset: MemoryMaintenanceAssetInput): number =>
    stateEnteredAtOf(asset.versions ?? [], asset.createdAt ?? input.now)
  const ageOf = (asset: MemoryMaintenanceAssetInput): number =>
    Math.max(0, input.now - enteredAtOf(asset))

  const report: MemoryMaintenanceReport = {
    kind,
    generatedAt: input.now,
    countsByState,
    duplicateCandidates,
    activeConflicts,
    suspectAssetIds: input.assets
      .filter((asset) => asset.state.toUpperCase() === 'SUSPECT')
      .map((asset) => asset.assetId)
      .sort(),
  }

  if (kind === 'DAILY') {
    report.duplicateSuggestions = duplicateCandidates.map((group) => ({
      ...group,
      action: '建议人工比较后保留一条、拒绝其余；整理不自动合并或激活',
    }))
    return report
  }

  const activeAssets = input.assets.filter((asset) => asset.state.toUpperCase() === 'ACTIVE')
  const suspectAssets = input.assets.filter((asset) => asset.state.toUpperCase() === 'SUSPECT')

  if (kind === 'WEEKLY') {
    report.longUnverified = activeAssets
      .filter((asset) => {
        const verifiedAt = asset.approvedAt ?? asset.updatedAt ?? enteredAtOf(asset)
        return input.now - verifiedAt > LONG_UNVERIFIED_AGE_MS
      })
      .map((asset) => ({
        assetId: asset.assetId,
        state: 'ACTIVE',
        enteredAt: enteredAtOf(asset),
        ageMs: ageOf(asset),
        reason: `超过 ${Math.floor(LONG_UNVERIFIED_AGE_MS / 86_400_000)} 天没有重新批准 / 新验证证据——建议人工复核，不自动降级`,
      }))
    report.suspectNeedingReverification = suspectAssets.map((asset) => {
      const suspectVersion = [...(asset.versions ?? [])]
        .sort((left, right) => left.version - right.version)
        .reverse()
        .find((row) => row.state.toUpperCase() === 'SUSPECT')
      return {
        assetId: asset.assetId,
        suspectSince: enteredAtOf(asset),
        ageMs: ageOf(asset),
        evidenceRefs: [...(suspectVersion?.suspectEvidenceRefs ?? asset.evidenceRefs ?? [])],
      }
    })
    return report
  }

  // MONTHLY：规范化摘要 + 归档候选 + GC 目标。
  const byKind: Record<string, number> = {}
  const byScope: Record<string, number> = {}
  for (const asset of input.assets) {
    byKind[asset.assetKind.toUpperCase()] = (byKind[asset.assetKind.toUpperCase()] ?? 0) + 1
    byScope[asset.scope] = (byScope[asset.scope] ?? 0) + 1
  }
  report.normalizedSummary = {
    assetCount: input.assets.length,
    byState: { ...countsByState },
    byKind,
    byScope,
    duplicateGroups: duplicateCandidates.length,
    activeConflicts: activeConflicts.length,
  }

  const archiveCandidates: NonNullable<MemoryMaintenanceReport['archiveCandidates']> = []
  const gcTargets: NonNullable<MemoryMaintenanceReport['gcTargets']> = []
  for (const asset of input.assets) {
    const state = asset.state.toUpperCase()
    const enteredAt = enteredAtOf(asset)
    const ageMs = ageOf(asset)
    const verdict = memoryGcVerdict(state, enteredAt, input.now)
    if (verdict.action === 'RETIRE') {
      gcTargets.push({ assetId: asset.assetId, state, stateEnteredAt: enteredAt, reason: verdict.reason })
      archiveCandidates.push({
        assetId: asset.assetId,
        state,
        category: state === 'DRAFT' ? 'LOW_VALUE' : 'INVALID',
        enteredAt,
        ageMs,
        reason: verdict.reason,
      })
      continue
    }
    if (verdict.action === 'ARCHIVE_ONLY') {
      archiveCandidates.push({
        assetId: asset.assetId,
        state,
        category: state === 'RETIRED' ? 'RETIRED' : 'REJECTED',
        enteredAt,
        ageMs,
        reason: verdict.reason,
      })
      continue
    }
    // 过度泛化：ACTIVE 从更窄 scope 晋升到 global（版本历史可证；没有历史不猜）。
    if (state === 'ACTIVE' && asset.scope === GLOBAL_RULE_SCOPE) {
      const versions = [...(asset.versions ?? [])].sort((left, right) => left.version - right.version)
      const narrower = versions.some((row) => row.version !== asset.version
        && typeof (row as MemoryVersionAgeRow & { scope?: string }).scope === 'string'
        && (row as MemoryVersionAgeRow & { scope: string }).scope !== GLOBAL_RULE_SCOPE)
      if (narrower) {
        archiveCandidates.push({
          assetId: asset.assetId,
          state,
          category: 'OVER_GENERALIZED',
          enteredAt,
          ageMs,
          reason: '该规则从更窄 scope 晋升为 global：报告过度泛化风险，不自动降级',
        })
      }
    }
    // 低价值：长期 DRAFT 且没有来源证据（不自动处理，仅归档建议）。
    if (state === 'DRAFT' && ageMs > 30 * 86_400_000 && (asset.evidenceRefs ?? []).length === 0) {
      archiveCandidates.push({
        assetId: asset.assetId,
        state,
        category: 'LOW_VALUE',
        enteredAt,
        ageMs,
        reason: 'DRAFT 超过 30 天且没有来源证据：建议人工拒绝或补充证据',
      })
    }
  }
  report.archiveCandidates = archiveCandidates
  report.gcTargets = gcTargets
  return report
}

// ───────────────────────── 三入口：来源任务 → WorkflowSpec DRAFT ─────────────────────────

export interface WorkflowSourceStep {
  stepId: string
  title: string
  ordinal: number
  status: string
}

export interface WorkflowSourceTask {
  taskId: string
  title: string
  objective: string | null
  steps: readonly WorkflowSourceStep[]
  /** 最新任务契约的 content（goal / constraints / deliverables / acceptance）；没有则为 null。 */
  contract: unknown | null
}

export interface WorkflowSpecDraft {
  trigger: string
  inputs: Array<{ name: string; description: string; required: boolean }>
  fixed_steps: Array<{
    step_id: string
    title: string
    ordinal: number
    source_refs: string[]
  }>
  branches: Array<{
    branch_id: string
    condition: string
    options: Array<{ source_task_id: string; title: string }>
  }>
  deliverables: string[]
  acceptance: string[]
  exception_policy: {
    on_failure: 'ASK_USER'
    retry: 'none'
    escalate_to: 'USER'
    note: string
  }
  source_task_ids: string[]
}

function textArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
}

/**
 * 确定性组装 WorkflowSpec（不调用模型）：把 A/B/C 任务的真实步骤与契约拼成可复用流程。
 *
 * 六段结构（冻结契约 §4.3）：trigger / inputs / fixed_steps / branches / deliverables /
 * acceptance / exception_policy + source_task_ids。**只产结构，不判断语义质量**；
 * 模型归纳只在用户显式触发、预算内、脱敏后追加（本函数零 LLM）。
 */
export function buildWorkflowSpecFromTasks(input: {
  tasks: readonly WorkflowSourceTask[]
}): WorkflowSpecDraft {
  if (input.tasks.length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'WorkflowSpec 至少需要一个来源任务')
  }
  const sourceTaskIds = input.tasks.map((task) => task.taskId)
  const withSteps = input.tasks.filter((task) => task.steps.length > 0)
  if (withSteps.length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', '来源任务没有任何步骤，不能生成 WorkflowSpec')
  }
  const primary = input.tasks[0]!
  const goalText = primary.objective?.trim().length ? primary.objective.trim() : primary.title
  const trigger = `当出现与「${goalText}」同类的任务时`

  const inputs: WorkflowSpecDraft['inputs'] = [
    { name: 'task_goal', description: '本次任务目标（沿用来源任务的真实目标）', required: true },
  ]
  const constraints = new Set<string>()
  const deliverables = new Set<string>()
  const acceptance = new Set<string>()
  for (const task of input.tasks) {
    if (!isRecord(task.contract)) continue
    for (const item of textArray(task.contract.constraints)) constraints.add(item)
    for (const item of textArray(task.contract.deliverables)) deliverables.add(item)
    for (const item of textArray(task.contract.acceptance)) acceptance.add(item)
  }
  if (constraints.size > 0) {
    inputs.push({ name: 'constraints', description: `来源任务约束：${[...constraints].join('；')}`, required: false })
  }

  const ordinals = [...new Set(withSteps.flatMap((task) => task.steps.map((step) => step.ordinal)))]
    .sort((left, right) => left - right)
  const fixedSteps: WorkflowSpecDraft['fixed_steps'] = []
  const branches: WorkflowSpecDraft['branches'] = []
  for (const ordinal of ordinals) {
    const variants = withSteps
      .map((task) => {
        const step = task.steps.find((candidate) => candidate.ordinal === ordinal)
        return step === undefined ? null : { task, step }
      })
      .filter((entry): entry is { task: WorkflowSourceTask; step: WorkflowSourceStep } => entry !== null)
    const first = variants[0]!
    fixedSteps.push({
      step_id: `step-${String(ordinal + 1)}`,
      title: first.step.title,
      ordinal,
      source_refs: variants.map((entry) => `task:${entry.task.taskId}#step:${entry.step.stepId}`),
    })
    const distinctTitles = [...new Set(variants.map((entry) => entry.step.title))]
    const missing = withSteps.length !== variants.length
    if (distinctTitles.length > 1 || missing) {
      branches.push({
        branch_id: `step-${String(ordinal + 1)}-variant`,
        condition: `来源任务在步骤 ${String(ordinal + 1)} 的做法不一致或缺失`,
        options: variants.map((entry) => ({ source_task_id: entry.task.taskId, title: entry.step.title })),
      })
    }
  }

  if (deliverables.size === 0) {
    // 不伪造产物：明确写出「来源任务没有声明交付物」，让批准者补全。
    deliverables.add('（来源任务未声明交付物：批准前请补全）')
  }
  if (acceptance.size === 0) acceptance.add('所有步骤按来源任务证据核验通过')
  acceptance.add('原始来源任务与步骤引用可回溯')

  return {
    trigger,
    inputs,
    fixed_steps: fixedSteps,
    branches,
    deliverables: [...deliverables],
    acceptance: [...acceptance],
    exception_policy: {
      on_failure: 'ASK_USER',
      retry: 'none',
      escalate_to: 'USER',
      note: '默认不自动重试 / 不扩权；失败事实交回用户判断（整理与提议都不自动激活）',
    },
    source_task_ids: sourceTaskIds,
  }
}

// ───────────────────────── 案例敏感内容边界 ─────────────────────────

/** 与 apps/boot `redactText` 同形态的最小文本脱敏（本包不能反向依赖 boot）。 */
export function redactMemoryText(text: string): string {
  if (text.length === 0) return text
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gu, '[REDACTED PRIVATE KEY]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gu, '[REDACTED]')
    .replace(/(Bearer\s+)([A-Za-z0-9._~+/-]{8,}=*)/giu, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(/(x-api-key["']?\s*[:=]\s*["']?)([^\s"',}]{8,})/giu, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(/("(?:api[-_]?key|apikey|secret|token|password|authorization)"\s*:\s*")([^"]{4,})(")/giu, (_match, prefix: string, _value: string, suffix: string) => `${prefix}[REDACTED]${suffix}`)
    .replace(/\b([A-Za-z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD))\s*=\s*([^\s"']{8,})/gu, (_match, name: string) => `${name}=[REDACTED]`)
    .replace(/\bAKIA[0-9A-Z]{16}\b/gu, '[REDACTED]')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/gu, '[REDACTED]')
}

/** 敏感内容检测（只判断「是否存在」，不返回原文）。 */
export function scanMemorySensitiveText(text: string): boolean {
  if (text.length === 0) return false
  return /-----BEGIN [^-]*PRIVATE KEY-----|\bsk-[A-Za-z0-9_-]{8,}\b|Bearer\s+[A-Za-z0-9._~+/-]{8,}|\bAKIA[0-9A-Z]{16}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*=\s*[^\s"']{8,}/iu
    .test(text)
}

/** 递归扫描任意 JSON 值里的敏感文本（案例 context 用）。 */
export function scanMemorySensitiveValue(value: unknown): boolean {
  if (typeof value === 'string') return scanMemorySensitiveText(value)
  if (Array.isArray(value)) return value.some((item) => scanMemorySensitiveValue(item))
  if (isRecord(value)) return Object.values(value).some((item) => scanMemorySensitiveValue(item))
  return false
}
