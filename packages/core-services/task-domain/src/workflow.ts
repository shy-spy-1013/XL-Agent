import { DomainError } from './errors.ts'
import type { PlanStepSpec } from './plan-revisions.ts'
import { normalizeVerifierDeclaration } from './verifier-declarations.ts'


export const WORKFLOW_STEP_STATES = ['PENDING', 'RUNNING', 'SUCCEEDED', 'SKIPPED', 'FAILED'] as const
export type WorkflowStepState = (typeof WORKFLOW_STEP_STATES)[number]

export const WORKFLOW_RUN_STATES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const
export type WorkflowRunState = (typeof WORKFLOW_RUN_STATES)[number]

export interface NormalizedWorkflowInput {
  name: string
  description: string
  required: boolean
}

export interface NormalizedWorkflowStep {
  stepId: string
  title: string
  ordinal: number
  sourceRefs: string[]
}

export interface NormalizedWorkflowBranchOption {
  sourceTaskId: string
  title: string
}

export interface NormalizedWorkflowBranch {
  branchId: string
  condition: string
  options: NormalizedWorkflowBranchOption[]
  /** 决策点锚定的步骤（显式 `step_id` 或 branch_id 的步骤前缀）；null = 任意当前步。 */
  afterStepId: string | null
}

export interface NormalizedWorkflowAcceptance {
  criterion: string
  /** 结构化验收自带的验证器声明（对象形状）；字符串验收为 null。 */
  verifier: unknown | null
  /** 显式锚定的步骤 id；null = 默认最后一个步骤。 */
  stepId: string | null
}

export interface NormalizedWorkflowSpec {
  trigger: string
  inputs: NormalizedWorkflowInput[]
  fixedSteps: NormalizedWorkflowStep[]
  branches: NormalizedWorkflowBranch[]
  deliverables: string[]
  acceptance: NormalizedWorkflowAcceptance[]
  exceptionPolicy: string | null
  sourceTaskIds: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(message: string): never {
  throw new DomainError('EXIT_INVALID_COMMAND', message)
}

function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function stringArray(value: unknown): string[] {
  if (typeof value === 'string') return [value.trim()].filter((item) => item.length > 0)
  if (!Array.isArray(value)) return []
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length > 0)
}

function safeStepId(value: string): boolean {
  return /^[A-Za-z0-9._-]+$/u.test(value) && value !== '.' && value !== '..' && value.length <= 120
}

/**
 * 归一化 WorkflowSpec 八段。
 *
 * 兼容的输入形状（冻结契约：UI 手动草案提交字符串数组）：
 * - `inputs`: `['name', ...]` 或 `[{name, description?, required?}]`；
 * - `fixed_steps`: `['标题', ...]` 或 `[{step_id?, title, ordinal?, source_refs?}]`；
 * - `branches`: `[{branch_id, condition, options:[...]}]`（options 可为字符串或对象）；
 * - `acceptance`: `['验收项', ...]` 或 `[{criterion, verifier?, step_id?}]`（也接受裸 verifier 声明）。
 */
export function normalizeWorkflowSpec(content: unknown): NormalizedWorkflowSpec {
  if (!isRecord(content)) invalid('WORKFLOW content 必须是对象')
  const trigger = nonEmptyText(content.trigger)
    ?? (isRecord(content.trigger) && Object.keys(content.trigger).length > 0 ? JSON.stringify(content.trigger) : null)
  if (trigger === null) invalid('WORKFLOW 需要非空的 trigger（字符串或对象）')

  const rawInputs = content.inputs
  if (rawInputs !== undefined && rawInputs !== null && !Array.isArray(rawInputs)) {
    invalid('WORKFLOW 的 inputs 必须是数组')
  }
  const inputs: NormalizedWorkflowInput[] = []
  const seenInputs = new Set<string>()
  for (const [index, item] of (Array.isArray(rawInputs) ? rawInputs : []).entries()) {
    let name: string | null = null
    let description = ''
    let required = false
    if (typeof item === 'string') {
      name = nonEmptyText(item)
    } else if (isRecord(item)) {
      name = nonEmptyText(item.name) ?? nonEmptyText(item.slot) ?? nonEmptyText(item.id)
      description = nonEmptyText(item.description) ?? ''
      required = item.required === true
    }
    if (name === null) invalid(`WORKFLOW 的 inputs[${String(index)}] 需要非空字符串或 {name} 对象`)
    if (seenInputs.has(name)) invalid(`WORKFLOW 的 inputs 重复：${name}`)
    seenInputs.add(name)
    inputs.push({ name, description, required })
  }

  const rawSteps = content.fixed_steps
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) invalid('WORKFLOW 需要非空的 fixed_steps 数组')
  const steps: NormalizedWorkflowStep[] = []
  const seenStepIds = new Set<string>()
  for (const [index, item] of rawSteps.entries()) {
    let title: string | null = null
    let explicitId: string | null = null
    let ordinal: number | null = null
    let sourceRefs: string[] = []
    if (typeof item === 'string') {
      title = nonEmptyText(item)
    } else if (isRecord(item)) {
      title = nonEmptyText(item.title) ?? nonEmptyText(item.name) ?? nonEmptyText(item.step_id)
      explicitId = nonEmptyText(item.step_id) ?? nonEmptyText(item.stepId) ?? nonEmptyText(item.id)
      const rawOrdinal = item.ordinal
      ordinal = typeof rawOrdinal === 'number' && Number.isInteger(rawOrdinal) && rawOrdinal >= 0 ? rawOrdinal : null
      sourceRefs = stringArray(item.source_refs ?? item.sourceRefs ?? item.refs)
    }
    if (title === null) invalid(`WORKFLOW 的 fixed_steps[${String(index)}] 需要非空标题`)
    const stepId = explicitId ?? `step-${String(index + 1)}`
    if (!safeStepId(stepId)) invalid(`WORKFLOW 的步骤 id 不合法（只允许字母数字 . _ -）：${stepId}`)
    if (seenStepIds.has(stepId)) invalid(`WORKFLOW 的 steps 重复：${stepId}`)
    seenStepIds.add(stepId)
    steps.push({ stepId, title, ordinal: ordinal ?? index, sourceRefs })
  }
  // ordinal 允许重复（并行 v1 不支持，但保持原样排序）；同 ordinal 按原始顺序稳定。
  steps.sort((left, right) => left.ordinal - right.ordinal || left.stepId.localeCompare(right.stepId))

  const rawBranches = content.branches
  if (rawBranches !== undefined && rawBranches !== null && !Array.isArray(rawBranches)) {
    invalid('WORKFLOW 的 branches 必须是数组')
  }
  const branches: NormalizedWorkflowBranch[] = []
  const seenBranches = new Set<string>()
  for (const [index, item] of (Array.isArray(rawBranches) ? rawBranches : []).entries()) {
    if (!isRecord(item)) invalid(`WORKFLOW 的 branches[${String(index)}] 必须是对象`)
    const branchId = nonEmptyText(item.branch_id) ?? nonEmptyText(item.branchId) ?? `branch-${String(index + 1)}`
    if (seenBranches.has(branchId)) invalid(`WORKFLOW 的 branches 重复：${branchId}`)
    seenBranches.add(branchId)
    const condition = nonEmptyText(item.condition) ?? nonEmptyText(item.question) ?? nonEmptyText(item.description) ?? ''
    if (condition.length === 0) invalid(`WORKFLOW 的 branches[${String(index)}] 需要非空 condition`)
    const rawOptions = Array.isArray(item.options) ? item.options : []
    const options: NormalizedWorkflowBranchOption[] = []
    for (const [optionIndex, option] of rawOptions.entries()) {
      if (typeof option === 'string') {
        const title = nonEmptyText(option)
        if (title === null) invalid(`WORKFLOW 的 branches[${String(index)}].options[${String(optionIndex)}] 为空`)
        options.push({ sourceTaskId: '', title })
        continue
      }
      if (!isRecord(option)) {
        invalid(`WORKFLOW 的 branches[${String(index)}].options[${String(optionIndex)}] 必须是字符串或对象`)
      }
      const title = nonEmptyText(option.title) ?? nonEmptyText(option.label) ?? nonEmptyText(option.source_task_id)
      if (title === null) invalid(`WORKFLOW 的 branches[${String(index)}].options[${String(optionIndex)}] 需要标题`)
      options.push({
        sourceTaskId: nonEmptyText(option.source_task_id) ?? nonEmptyText(option.sourceTaskId) ?? '',
        title,
      })
    }
    if (options.length === 0) invalid(`WORKFLOW 的 branches[${String(index)}] 至少一个选项`)
    const explicitStep = nonEmptyText(item.after_step_id) ?? nonEmptyText(item.step_id) ?? nonEmptyText(item.afterStepId)
    const prefixStep = [...steps]
      .sort((left, right) => right.stepId.length - left.stepId.length)
      .find((step) => branchId === step.stepId || branchId.startsWith(`${step.stepId}-`) || branchId.startsWith(`${step.stepId}_`))
    branches.push({
      branchId,
      condition,
      options,
      afterStepId: explicitStep !== null && seenStepIds.has(explicitStep) ? explicitStep : (prefixStep?.stepId ?? null),
    })
  }

  const rawAcceptance = content.acceptance
  const acceptanceItems: unknown[] = typeof rawAcceptance === 'string'
    ? [rawAcceptance]
    : Array.isArray(rawAcceptance)
      ? rawAcceptance
      : []
  const acceptance: NormalizedWorkflowAcceptance[] = []
  for (const [index, item] of acceptanceItems.entries()) {
    if (typeof item === 'string') {
      const criterion = nonEmptyText(item)
      if (criterion !== null) acceptance.push({ criterion, verifier: null, stepId: null })
      continue
    }
    if (!isRecord(item)) invalid(`WORKFLOW 的 acceptance[${String(index)}] 必须是字符串或对象`)
    const explicitVerifier = item.verifier ?? item.validator ?? null
    // 裸验证器声明（`{type:'COMMAND', ...}`）：criterion 用类型名，仍作为机器验收项。
    const nakedVerifier = explicitVerifier === null && typeof item.type === 'string' ? item : null
    const criterion = nonEmptyText(item.criterion)
      ?? nonEmptyText(item.text)
      ?? nonEmptyText(item.item)
      ?? (nakedVerifier === null ? null : `${nakedVerifier.type} 验证器`)
    if (criterion === null) invalid(`WORKFLOW 的 acceptance[${String(index)}] 需要非空验收描述`)
    const verifier = nakedVerifier ?? explicitVerifier
    const stepId = nonEmptyText(item.step_id) ?? nonEmptyText(item.stepId) ?? null
    acceptance.push({ criterion, verifier, stepId })
  }

  const deliverables = stringArray(content.deliverables)
  const exceptionPolicyRaw = content.exception_policy
  const exceptionPolicy = typeof exceptionPolicyRaw === 'string'
    ? exceptionPolicyRaw
    : exceptionPolicyRaw === undefined || exceptionPolicyRaw === null
      ? null
      : JSON.stringify(exceptionPolicyRaw)

  return {
    trigger,
    inputs,
    fixedSteps: steps,
    branches,
    deliverables,
    acceptance,
    exceptionPolicy,
    sourceTaskIds: stringArray(content.source_task_ids ?? content.sourceTaskIds),
  }
}

/** 输入槽校验：返回缺失的必填项（空串 / 只有空白 = 缺失；不替用户猜默认值）。 */
export function missingWorkflowInputs(
  spec: NormalizedWorkflowSpec,
  inputs: Readonly<Record<string, unknown>> | undefined,
): NormalizedWorkflowInput[] {
  const provided = inputs ?? {}
  return spec.inputs.filter((slot) => {
    if (!slot.required) return false
    const value = provided[slot.name]
    if (value === undefined || value === null) return true
    return typeof value === 'string' ? value.trim().length === 0 : false
  })
}

/** 输入值归一成字符串（数字 / 布尔允许；对象 / 数组 fail loud——工作流输入是标量槽）。 */
export function normalizeWorkflowInputValues(
  inputs: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(inputs ?? {})) {
    if (value === undefined || value === null) continue
    if (typeof value === 'string') {
      if (value.trim().length > 0) result[key] = value.trim()
      continue
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      result[key] = String(value)
      continue
    }
    invalid(`workflowStart 的输入 ${JSON.stringify(key)} 必须是字符串 / 数字 / 布尔（收到 ${Array.isArray(value) ? '数组' : '对象'}）`)
  }
  return result
}

export interface WorkflowAcceptanceBinding {
  criterion: string
  stepId: string
  verifier: unknown
}

export interface WorkflowTaskPlan {
  title: string
  objective: string
  /** 任务契约的验收项（仅未被机器验证器覆盖的条目；完成门仍按既有机制聚合）。 */
  contractAcceptance: string[]
  steps: PlanStepSpec[]
  /** spec 步骤 → 真实 Task 步骤的映射（workflow_run_steps 的 task_step 映射来源）。 */
  mappings: Array<{ specStepId: string; taskStepId: string; ordinal: number; title: string; hasVerifier: boolean }>
  acceptanceBindings: WorkflowAcceptanceBinding[]
}

/** 验证器声明是否属于「确定性优先」的一类（结构化执行器）。 */
function isDeterministicVerifier(declaration: unknown): boolean {
  if (!isRecord(declaration)) return false
  const type = String(declaration.type ?? '').toUpperCase()
  return type === 'COMMAND' || type === 'SCHEMA' || type === 'SOURCE' || type === 'CUSTOM'
}

/**
 * 把验收项映射到步骤验证器（DETERMINISTIC_VALIDATOR 优先）。
 *
 * 规则：
 * - 验收项自带 `verifier` → 绑定到显式 `step_id` 或最后一个步骤；同一步骤多个声明时
 *   优先确定性类型（COMMAND / SCHEMA / SOURCE / CUSTOM），HUMAN 只作为兜底；
 * - 字符串验收项 → 进任务契约 `acceptance`（沿用既有完成门：逐项 MET 证据 / 人工验收）；
 * - 被验证器覆盖的验收项不再进契约 acceptance，避免「机器已验证又被要求人工代签」。
 */
export function planWorkflowTask(
  spec: NormalizedWorkflowSpec,
  options: { taskId: string },
): WorkflowTaskPlan {
  if (spec.fixedSteps.length === 0) invalid('WORKFLOW 没有可执行步骤')
  const byStepId = new Map(spec.fixedSteps.map((step) => [step.stepId, step]))
  const lastStepId = spec.fixedSteps[spec.fixedSteps.length - 1]!.stepId
  const verifierBySpecStep = new Map<string, unknown>()
  const bindings: WorkflowAcceptanceBinding[] = []
  const contractAcceptance: string[] = []
  for (const item of spec.acceptance) {
    if (item.verifier === null) {
      contractAcceptance.push(item.criterion)
      continue
    }
    const target = item.stepId ?? lastStepId
    if (!byStepId.has(target)) {
      invalid(`WORKFLOW 的 acceptance 锚定到不存在的步骤：${target}`)
    }
    const declared = normalizeVerifierDeclaration(item.verifier)
    const existing = verifierBySpecStep.get(target)
    if (existing === undefined || (!isDeterministicVerifier(existing) && isDeterministicVerifier(declared))) {
      verifierBySpecStep.set(target, item.verifier)
    }
    bindings.push({ criterion: item.criterion, stepId: target, verifier: item.verifier })
  }

  const steps: PlanStepSpec[] = spec.fixedSteps.map((step) => {
    const taskStepId = `${options.taskId}#${step.stepId}`
    const verifier = verifierBySpecStep.get(step.stepId)
    return {
      step_id: taskStepId,
      title: step.title,
      ordinal: step.ordinal,
      ...(verifier === undefined ? {} : { verifier }),
    }
  })

  return {
    title: spec.trigger.length > 80 ? `${spec.trigger.slice(0, 79)}…` : spec.trigger,
    objective: spec.trigger,
    contractAcceptance: [...new Set(contractAcceptance)],
    steps,
    mappings: spec.fixedSteps.map((step) => ({
      specStepId: step.stepId,
      taskStepId: `${options.taskId}#${step.stepId}`,
      ordinal: step.ordinal,
      title: step.title,
      hasVerifier: verifierBySpecStep.has(step.stepId),
    })),
    acceptanceBindings: bindings,
  }
}

/** 任务步骤状态 → 工作流步骤状态（WAITING_HUMAN 视为已开始、仍在等）。 */
export function workflowStepStateFromTaskStep(status: string): WorkflowStepState {
  switch (status.toUpperCase()) {
    case 'PENDING':
      return 'PENDING'
    case 'RUNNING':
    case 'WAITING_HUMAN':
      return 'RUNNING'
    case 'CHECKED':
      return 'SUCCEEDED'
    case 'FAILED':
      return 'FAILED'
    case 'CANCELLED':
      return 'SKIPPED'
    default:
      return 'RUNNING'
  }
}

/**
 * 汇总运行状态：任何步骤 FAILED → 运行 FAILED；全部 SUCCEEDED / SKIPPED → SUCCEEDED；
 * 任务终态（FAILED_HALT / CANCELLED）优先于步骤状态；否则 RUNNING。
 */
export function summarizeWorkflowRun(input: {
  taskStatus: string | null
  steps: ReadonlyArray<{ stepId: string; ordinal: number; state: string }>
}): { state: WorkflowRunState; currentStep: string | null } {
  const taskStatus = (input.taskStatus ?? '').toUpperCase()
  const ordered = [...input.steps].sort((left, right) => left.ordinal - right.ordinal || left.stepId.localeCompare(right.stepId))
  const current = ordered.find((step) => step.state === 'PENDING' || step.state === 'RUNNING')?.stepId ?? null
  if (taskStatus === 'CANCELLED' || taskStatus === 'CANCELLING') return { state: 'CANCELLED', currentStep: null }
  if (taskStatus === 'FAILED_HALT') return { state: 'FAILED', currentStep: current }
  if (taskStatus === 'COMPLETED') return { state: 'SUCCEEDED', currentStep: null }
  if (ordered.some((step) => step.state === 'FAILED') && taskStatus !== 'RUNNING' && taskStatus !== 'PENDING' && taskStatus !== 'WAITING_HUMAN') {
    return { state: 'FAILED', currentStep: current }
  }
  if (ordered.length > 0 && ordered.every((step) => step.state === 'SUCCEEDED' || step.state === 'SKIPPED')) {
    return { state: 'SUCCEEDED', currentStep: null }
  }
  return { state: 'RUNNING', currentStep: current }
}

/** 分支决策点：显式锚定步骤优先；没有锚定的分支只在「当前步骤」上可被选择。 */
export function branchDecisionPoints(
  spec: NormalizedWorkflowSpec,
  currentStepId: string | null,
): NormalizedWorkflowBranch[] {
  return spec.branches.filter((branch) => branch.afterStepId === null
    || (currentStepId !== null && branch.afterStepId === currentStepId))
}

/** 模型轮上下文（编排注入；≤ 1200 字符，避免挤占规则注入窗口）。 */
export function renderWorkflowContext(input: {
  spec: NormalizedWorkflowSpec
  runId: string
  specAssetId: string
  specVersion: number
  inputs: Readonly<Record<string, string>>
  steps: ReadonlyArray<{ stepId: string; ordinal: number; title: string; state: string; branchId: string | null }>
  currentStepId: string | null
}): string {
  const lines: string[] = []
  lines.push(`【工作流运行 ${input.runId}】`)
  lines.push(`Spec: ${input.specAssetId}@v${String(input.specVersion)} · 触发: ${input.spec.trigger}`)
  const inputEntries = Object.entries(input.inputs)
  if (inputEntries.length > 0) {
    lines.push(`输入: ${inputEntries.map(([key, value]) => `${key}=${value}`).join('；')}`)
  }
  const ordered = [...input.steps].sort((left, right) => left.ordinal - right.ordinal || left.stepId.localeCompare(right.stepId))
  const currentIndex = ordered.findIndex((step) => step.stepId === input.currentStepId)
  lines.push(`步骤 ${currentIndex === -1 ? '—' : String(currentIndex + 1)}/${String(ordered.length)}：`
    + (currentIndex === -1 ? '（已完成 / 未开始）' : ordered[currentIndex]!.title))
  if (input.spec.deliverables.length > 0) lines.push(`交付物: ${input.spec.deliverables.join('；')}`)
  const pendingBranches = branchDecisionPoints(input.spec, input.currentStepId)
    .filter((branch) => !ordered.some((step) => step.stepId === input.currentStepId && step.branchId === branch.branchId))
  if (pendingBranches.length > 0) {
    lines.push('分支决策点（由你评估 condition，并调用 workflow_branch 记录选择；引擎不替代你判断）：')
    for (const branch of pendingBranches) {
      lines.push(`- ${branch.branchId}：${branch.condition}`)
      lines.push(`  选项: ${branch.options.map((option) => option.title).join(' / ')}`)
    }
    lines.push('若工具列表里没有 workflow_branch：用 invoke_tool 请求它（name=workflow_branch）。')
  }
  const text = lines.join('\n')
  return text.length <= 1_200 ? text : `${text.slice(0, 1_199)}…`
}

/** dry-run 预览：步骤序列 + 将注入的规则 / 工具披露 + 将执行的命令类别（零副作用）。 */
export function renderWorkflowDryRun(input: {
  spec: NormalizedWorkflowSpec
  plan: WorkflowTaskPlan
  missingInputs: readonly NormalizedWorkflowInput[]
}): {
  steps: Array<{
    step_id: string
    ordinal: number
    title: string
    task_step_id: string
    verifier: string | null
    command_categories: string[]
    tool_disclosures: string[]
    rule_injections: string[]
  }>
  branches: NormalizedWorkflowBranch[]
  missing_inputs: string[]
} {
  const steps = input.plan.mappings.map((mapping) => {
    const specStep = input.spec.fixedSteps.find((step) => step.stepId === mapping.specStepId)!
    const verifier = input.plan.steps.find((step) => step.step_id === mapping.taskStepId)?.verifier
    const verifierType = isRecord(verifier) && typeof verifier.type === 'string' ? String(verifier.type).toUpperCase() : null
    const commandCategories: string[] = []
    if (verifierType !== null) {
      commandCategories.push(
        verifierType === 'COMMAND'
          ? `verifier_command:${JSON.stringify((verifier as Record<string, unknown>).command ?? [])}`
          : `verifier_${verifierType.toLowerCase()}`,
      )
    }
    commandCategories.push('run_command:shell')
    return {
      step_id: specStep.stepId,
      ordinal: specStep.ordinal,
      title: specStep.title,
      task_step_id: mapping.taskStepId,
      verifier: verifierType,
      command_categories: commandCategories,
      // 工作流不扩权：披露面只有运行时核心工具（run_command）；Skill 的权限清单独立生效。
      tool_disclosures: ['run_command'],
      rule_injections: [
        `触发: ${input.spec.trigger}`,
        ...(input.spec.deliverables.length === 0 ? [] : [`交付物: ${input.spec.deliverables.join('；')}`]),
        ...(input.spec.acceptance.length === 0
          ? []
          : [`验收: ${input.spec.acceptance.map((item) => item.criterion).join('；')}`]),
      ],
    }
  })
  return {
    steps,
    branches: input.spec.branches,
    missing_inputs: input.missingInputs.map((slot) => slot.name),
  }
}
