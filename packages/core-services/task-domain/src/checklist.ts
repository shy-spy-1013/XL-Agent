import type { StepRecord, TaskRecord } from '@personal/persistence'
import { readSideEffectClass, readStepStatus, readTaskStatus, SCHEDULE_KINDS, SIDE_EFFECT_CLASSES, STEP_STATUSES, TASK_STATUSES } from './states.ts'


export const CHECKLIST_SCHEMA_VERSION = 'personal-agent/task-checklist@1'

export interface ChecklistStep {
  step_id: string
  title: string
  status: string
  artifact_path: string | null
  summary: string | null
  human_prompt: string | null
  schedule_resume_at: number | null
  depends_on: string[]
  verifier: unknown | null
  idempotency_key: string | null
  side_effect_class: string
  active_run_id: string | null
  artifact_manifest: unknown[] | null
}

export interface TaskChecklist {
  schema_version: string
  task_id: string
  title: string
  origin_workspace?: string
  created_at: number
  overall_status: string
  current_step_index: number | null
  rule_snapshot_id: string | null
  composition_snapshot_id: string | null
  policy_snapshot_id: string | null
  task_version: number
  contract_version: number
  plan_version: number
  active_question_ids: string[]
  schedule_kind: string | null
  token_usage: number
  steps: ChecklistStep[]
}

export function projectChecklist(task: TaskRecord, steps: readonly StepRecord[]): TaskChecklist {
  // 只在 occurrence 历史 / 任务全页证据段展示。
  const visibleSteps = steps.filter((step) => !(step.ordinal === -1 && step.implicit))
  const checklist: TaskChecklist = {
    schema_version: CHECKLIST_SCHEMA_VERSION,
    task_id: task.id,
    title: task.title,
    created_at: task.createdAt,
    overall_status: readTaskStatus(task.status),
    current_step_index: task.currentStepIndex,
    rule_snapshot_id: task.ruleSnapshotId,
    composition_snapshot_id: task.compositionSnapshotId,
    policy_snapshot_id: task.policySnapshotId,
    task_version: task.taskVersion,
    contract_version: task.contractVersion,
    plan_version: task.planVersion,
    active_question_ids: [...task.activeQuestionIds],
    schedule_kind: task.scheduleKind,
    token_usage: task.tokenInput + task.tokenOutput,
    steps: visibleSteps.map((step) => ({
      step_id: step.id,
      title: step.title,
      status: readStepStatus(step.status),
      artifact_path: step.artifactPath,
      summary: step.summary,
      human_prompt: step.humanPrompt,
      schedule_resume_at: step.scheduleResumeAt,
      depends_on: [...step.dependsOn],
      verifier: step.verifier,
      idempotency_key: step.idempotencyKey,
      side_effect_class: readSideEffectClass(step.sideEffectClass),
      active_run_id: step.activeRunId,
      artifact_manifest: null,
    })),
  }
  if (task.originWorkspace !== null) checklist.origin_workspace = task.originWorkspace
  return checklist
}

// ───────────────────────── 校验器 ─────────────────────────

export type ChecklistValidation = { ok: true } | { ok: false; errors: string[] }

const REQUIRED_TASK_FIELDS = [
  'task_id',
  'title',
  'overall_status',
  'task_version',
  'contract_version',
  'plan_version',
  'steps',
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function checkNullableString(record: Record<string, unknown>, key: string, path: string, errors: string[]): void {
  if (!(key in record) || record[key] === undefined) return
  const value = record[key]
  if (value !== null && typeof value !== 'string') errors.push(`${path}.${key} 必须是字符串或 null`)
}

function checkNullableInteger(record: Record<string, unknown>, key: string, path: string, errors: string[]): void {
  if (!(key in record) || record[key] === undefined) return
  const value = record[key]
  if (value !== null && !isInteger(value)) errors.push(`${path}.${key} 必须是整数或 null`)
}

function validateStep(step: unknown, index: number, errors: string[]): void {
  const path = `steps[${index}]`
  if (!isRecord(step)) {
    errors.push(`${path} 必须是对象`)
    return
  }
  for (const field of ['step_id', 'title', 'status'] as const) {
    if (!(field in step) || step[field] === undefined) {
      errors.push(`${path} 缺少必填字段 ${field}`)
    }
  }
  if (typeof step.step_id !== 'string' || step.step_id.length === 0) {
    errors.push(`${path}.step_id 必须是非空字符串`)
  }
  if (typeof step.title !== 'string' || step.title.length === 0) {
    errors.push(`${path}.title 必须是非空字符串`)
  }
  if (typeof step.status === 'string') {
    if (!(STEP_STATUSES as readonly string[]).includes(step.status)) {
      errors.push(`${path}.status 取值 ${JSON.stringify(step.status)} 不在六状态枚举内`)
    }
  } else if (step.status !== undefined) {
    errors.push(`${path}.status 必须是字符串`)
  }

  checkNullableString(step, 'artifact_path', path, errors)
  checkNullableString(step, 'summary', path, errors)
  checkNullableString(step, 'human_prompt', path, errors)
  checkNullableString(step, 'idempotency_key', path, errors)
  checkNullableString(step, 'active_run_id', path, errors)
  checkNullableInteger(step, 'schedule_resume_at', path, errors)

  if ('depends_on' in step && step.depends_on !== undefined) {
    if (!isStringArray(step.depends_on)) errors.push(`${path}.depends_on 必须是字符串数组`)
    else {
      for (const dependency of step.depends_on) {
        if (dependency.length === 0) errors.push(`${path}.depends_on 里有空字符串`)
      }
    }
  }

  if ('verifier' in step && step.verifier !== undefined) {
    const verifier = step.verifier
    if (verifier !== null && !isRecord(verifier)) errors.push(`${path}.verifier 必须是对象或 null`)
  }

  if ('side_effect_class' in step && step.side_effect_class !== undefined) {
    const value = step.side_effect_class
    if (typeof value !== 'string' || !(SIDE_EFFECT_CLASSES as readonly string[]).includes(value)) {
      errors.push(`${path}.side_effect_class 取值 ${JSON.stringify(value)} 不在 ${SIDE_EFFECT_CLASSES.join(' / ')} 内`)
    }
  }

  if ('artifact_manifest' in step && step.artifact_manifest !== undefined) {
    const manifest = step.artifact_manifest
    if (manifest !== null && !Array.isArray(manifest)) errors.push(`${path}.artifact_manifest 必须是数组或 null`)
  }
}

/** 依赖图成环检测（DFS；三色标记，遇到回边即环）。 */
function findDependencyCycle(edges: Map<string, string[]>): string[] | undefined {
  const state = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []

  const visit = (node: string): string[] | undefined => {
    const current = state.get(node) ?? 0
    if (current === 2) return undefined
    if (current === 1) {
      const start = stack.indexOf(node)
      return [...stack.slice(start === -1 ? 0 : start), node]
    }
    state.set(node, 1)
    stack.push(node)
    for (const next of edges.get(node) ?? []) {
      const cycle = visit(next)
      if (cycle !== undefined) return cycle
    }
    stack.pop()
    state.set(node, 2)
    return undefined
  }

  for (const node of edges.keys()) {
    const cycle = visit(node)
    if (cycle !== undefined) return cycle
  }
  return undefined
}

export function validateChecklist(value: unknown): ChecklistValidation {
  const errors: string[] = []

  if (!isRecord(value)) return { ok: false, errors: ['清单必须是对象'] }

  for (const field of REQUIRED_TASK_FIELDS) {
    if (!(field in value) || value[field] === undefined) errors.push(`缺少必填字段 ${field}`)
  }

  if (typeof value.task_id !== 'string' || value.task_id.length === 0) errors.push('task_id 必须是非空字符串')
  if (typeof value.title !== 'string' || value.title.length === 0) errors.push('title 必须是非空字符串')

  if (typeof value.overall_status === 'string') {
    if (!(TASK_STATUSES as readonly string[]).includes(value.overall_status)) {
      errors.push(`overall_status 取值 ${JSON.stringify(value.overall_status)} 不在九状态枚举内`)
    }
  } else if (value.overall_status !== undefined) {
    errors.push('overall_status 必须是字符串')
  }

  for (const field of ['task_version', 'contract_version', 'plan_version'] as const) {
    const current = value[field]
    if (current === undefined) continue
    if (!isInteger(current) || current < 0) errors.push(`${field} 必须是非负整数`)
    else if (field !== 'plan_version' && current < 1) errors.push(`${field} 必须 ≥ 1`)
  }

  if ('created_at' in value && value.created_at !== undefined && !isInteger(value.created_at)) {
    errors.push('created_at 必须是整数')
  }
  if ('schema_version' in value && value.schema_version !== undefined && typeof value.schema_version !== 'string') {
    errors.push('schema_version 必须是字符串')
  }
  if ('origin_workspace' in value && value.origin_workspace !== undefined && typeof value.origin_workspace !== 'string') {
    errors.push('origin_workspace 必须是字符串')
  }
  checkNullableInteger(value, 'current_step_index', '清单', errors)
  checkNullableString(value, 'rule_snapshot_id', '清单', errors)
  checkNullableString(value, 'composition_snapshot_id', '清单', errors)
  checkNullableString(value, 'policy_snapshot_id', '清单', errors)

  if ('active_question_ids' in value && value.active_question_ids !== undefined) {
    if (!isStringArray(value.active_question_ids)) errors.push('active_question_ids 必须是字符串数组')
  }

  if ('schedule_kind' in value && value.schedule_kind !== undefined) {
    const kind = value.schedule_kind
    if (kind !== null && (typeof kind !== 'string' || !(SCHEDULE_KINDS as readonly string[]).includes(kind))) {
      errors.push(`schedule_kind 取值 ${JSON.stringify(kind)} 必须是 ${SCHEDULE_KINDS.join(' / ')} / null`)
    }
  }

  if ('token_usage' in value && value.token_usage !== undefined && !isInteger(value.token_usage)) {
    errors.push('token_usage 必须是整数')
  }

  const steps = value.steps
  if (steps === undefined) return { ok: errors.length === 0, errors }
  if (!Array.isArray(steps)) {
    errors.push('steps 必须是数组')
    return { ok: false, errors }
  }

  steps.forEach((step, index) => validateStep(step, index, errors))

  // ── 图级校验：依赖引用、自依赖、成环 ──
  const stepRecords = steps.filter(isRecord)
  const ids = new Set<string>()
  for (const step of stepRecords) {
    if (typeof step.step_id !== 'string') continue
    if (ids.has(step.step_id)) errors.push(`step_id 重复：${step.step_id}`)
    ids.add(step.step_id)
  }

  const edges = new Map<string, string[]>()
  for (const step of stepRecords) {
    if (typeof step.step_id !== 'string') continue
    const dependsOn = isStringArray(step.depends_on) ? step.depends_on : []
    edges.set(step.step_id, dependsOn)
    for (const dependency of dependsOn) {
      if (dependency === step.step_id) errors.push(`步骤 ${step.step_id} 依赖了自己`)
      else if (!ids.has(dependency)) errors.push(`步骤 ${step.step_id} 依赖了不存在的 step_id ${dependency}`)
    }
  }
  const cycle = findDependencyCycle(edges)
  if (cycle !== undefined) errors.push(`依赖图成环：${cycle.join(' → ')}`)

  // ── 组合校验：定时语义必须自洽 ──
  const scheduleKind = typeof value.schedule_kind === 'string' ? value.schedule_kind : null
  if (value.overall_status === 'SCHEDULED_POLL' && scheduleKind !== 'POLL' && scheduleKind !== 'CRON') {
    errors.push('overall_status=SCHEDULED_POLL 时 schedule_kind 必须是 POLL 或 CRON')
  }
  if (value.overall_status === 'SCHEDULED_ONCE' && scheduleKind !== 'ONCE') {
    errors.push('overall_status=SCHEDULED_ONCE 时 schedule_kind 必须是 ONCE')
  }

  // ── 组合校验：取消态与运行中步骤互斥 ──
  // 取舍（本包定案）：任务已 CANCELLED 却还有步骤在 RUNNING/WAITING_HUMAN，
  // 说明取消没有收口（Run 还在跑），清单会误导看板。命令层同样按此拦截
  // （task.transition → CANCELLED 前要求无运行中步骤，EXIT_PROTECTED_NODE）。
  if (value.overall_status === 'CANCELLED') {
    for (const step of stepRecords) {
      if (step.status === 'RUNNING' || step.status === 'WAITING_HUMAN') {
        errors.push(`任务已 CANCELLED，但步骤 ${String(step.step_id)} 仍处于 ${String(step.status)}`)
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}
