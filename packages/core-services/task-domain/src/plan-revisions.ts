import type { StepRecord, TaskRecord } from '@personal/persistence'
import { optionalJsonObject } from './checkpoints.ts'
import { DomainError } from './errors.ts'
import { readStepStatus, SIDE_EFFECT_CLASSES, type SideEffectClass } from './states.ts'


export interface PlanStepSpec {
  step_id?: string
  title: string
  ordinal?: number
  depends_on?: string[]
  verifier?: unknown
  side_effect_class?: string
  optional?: boolean
  idempotency_key?: string
  artifact_path?: string
  compensating_action?: unknown
}

export type PlanOperation =
  | { op: 'ADD_STEP'; step: PlanStepSpec }
  | { op: 'INSERT_DEPENDENCY'; step_id: string; depends_on: string[] }
  | { op: 'CANCEL_STEP'; step_id: string }
  | {
      op: 'REPLACE_PENDING_STEP'
      step_id: string
      title?: string
      depends_on?: string[]
      verifier?: unknown
      side_effect_class?: string
      ordinal?: number
    }
  | { op: 'SPLIT_STEP'; step_id: string; parts: Array<{ step_id?: string; title: string; depends_on?: string[] }> }
  | { op: 'MARK_STEP_OPTIONAL'; step_id: string; optional?: boolean }
  | { op: 'REQUEST_REPLAN'; reason: string }

export const PLAN_OPERATION_TYPES = [
  'ADD_STEP',
  'INSERT_DEPENDENCY',
  'CANCEL_STEP',
  'REPLACE_PENDING_STEP',
  'SPLIT_STEP',
  'MARK_STEP_OPTIONAL',
  'REQUEST_REPLAN',
] as const

export type PlanOperationType = (typeof PLAN_OPERATION_TYPES)[number]

/** 结构性操作 = 会让 plan_version 递增的那些；REQUEST_REPLAN 不算。 */
const STRUCTURAL_OPERATIONS: ReadonlySet<PlanOperationType> = new Set([
  'ADD_STEP',
  'INSERT_DEPENDENCY',
  'CANCEL_STEP',
  'REPLACE_PENDING_STEP',
  'SPLIT_STEP',
  'MARK_STEP_OPTIONAL',
])

export interface PlanEditResult {
  /** 编辑后的完整步骤集（键 = step_id）。 */
  steps: Map<string, StepRecord>
  /** 本次新插入的 step_id（需要 INSERT）。 */
  created: Set<string>
  /** 本次修改过的既有 step_id（需要 UPDATE）。 */
  dirty: Set<string>
  /** ADD_STEP / SPLIT_STEP 新增的 step_id（按添加顺序）。 */
  added: string[]
  /** 是否发生结构变化（决定 plan_version 是否递增）。 */
  structural: boolean
}

function requireText(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是非空字符串`)
  }
  return value
}

function requireStringArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.length === 0)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是非空字符串数组`)
  }
  return [...new Set(value as string[])]
}

function requireVerifier(value: unknown): unknown {
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'verifier 必须是对象或 null（PRD §4.10 的验证器声明）')
  }
  return value
}

function parseSideEffectClass(value: unknown): SideEffectClass {
  const upper = String(value ?? '').toUpperCase()
  if (!(SIDE_EFFECT_CLASSES as readonly string[]).includes(upper)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `side_effect_class 取值 ${JSON.stringify(value)} 不在 ${SIDE_EFFECT_CLASSES.join(' / ')} 内`,
    )
  }
  return upper as SideEffectClass
}

/** 解析并校验操作数组（未知名 / 缺字段都在这里拒，避免落到具体分支时半生不熟）。 */
export function parsePlanOperations(value: unknown): PlanOperation[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'plan.revise 至少需要 1 个 operation')
  }
  return value.map((raw, index) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new DomainError('EXIT_INVALID_COMMAND', `operations[${index}] 必须是对象`)
    }
    const operation = raw as Record<string, unknown>
    const op = String(operation.op ?? '')
    if (!(PLAN_OPERATION_TYPES as readonly string[]).includes(op)) {
      throw new DomainError(
        'EXIT_INVALID_COMMAND',
        `operations[${index}].op=${JSON.stringify(operation.op)} 不是七操作之一（${PLAN_OPERATION_TYPES.join(' / ')}）`,
      )
    }
    switch (op as PlanOperationType) {
      case 'ADD_STEP': {
        if (typeof operation.step !== 'object' || operation.step === null) {
          throw new DomainError('EXIT_INVALID_COMMAND', `operations[${index}] ADD_STEP 缺少 step`)
        }
        return { op: 'ADD_STEP', step: operation.step as PlanStepSpec }
      }
      case 'INSERT_DEPENDENCY':
        return {
          op: 'INSERT_DEPENDENCY',
          step_id: requireText(operation.step_id, `operations[${index}].step_id`),
          depends_on: requireStringArray(operation.depends_on, `operations[${index}].depends_on`),
        }
      case 'CANCEL_STEP':
        return { op: 'CANCEL_STEP', step_id: requireText(operation.step_id, `operations[${index}].step_id`) }
      case 'REPLACE_PENDING_STEP':
        return {
          op: 'REPLACE_PENDING_STEP',
          step_id: requireText(operation.step_id, `operations[${index}].step_id`),
          ...(operation.title === undefined ? {} : { title: requireText(operation.title, `operations[${index}].title`) }),
          ...(operation.depends_on === undefined
            ? {}
            : { depends_on: requireStringArray(operation.depends_on, `operations[${index}].depends_on`) }),
          ...(operation.verifier === undefined ? {} : { verifier: requireVerifier(operation.verifier) }),
          ...(operation.side_effect_class === undefined
            ? {}
            : { side_effect_class: parseSideEffectClass(operation.side_effect_class) }),
          ...(operation.ordinal === undefined ? {} : { ordinal: requireInteger(operation.ordinal, `operations[${index}].ordinal`) }),
        }
      case 'SPLIT_STEP': {
        if (!Array.isArray(operation.parts) || operation.parts.length < 2) {
          throw new DomainError('EXIT_INVALID_COMMAND', `operations[${index}] SPLIT_STEP 至少需要 2 个 parts`)
        }
        return {
          op: 'SPLIT_STEP',
          step_id: requireText(operation.step_id, `operations[${index}].step_id`),
          parts: operation.parts.map((part, partIndex) => {
            if (typeof part !== 'object' || part === null || Array.isArray(part)) {
              throw new DomainError('EXIT_INVALID_COMMAND', `operations[${index}].parts[${partIndex}] 必须是对象`)
            }
            const spec = part as Record<string, unknown>
            return {
              ...(spec.step_id === undefined
                ? {}
                : { step_id: requireText(spec.step_id, `operations[${index}].parts[${partIndex}].step_id`) }),
              title: requireText(spec.title, `operations[${index}].parts[${partIndex}].title`),
              ...(spec.depends_on === undefined
                ? {}
                : { depends_on: requireStringArray(spec.depends_on, `operations[${index}].parts[${partIndex}].depends_on`) }),
            }
          }),
        }
      }
      case 'MARK_STEP_OPTIONAL':
        return {
          op: 'MARK_STEP_OPTIONAL',
          step_id: requireText(operation.step_id, `operations[${index}].step_id`),
          ...(operation.optional === undefined
            ? {}
            : { optional: requireBoolean(operation.optional, `operations[${index}].optional`) }),
        }
      case 'REQUEST_REPLAN':
        return { op: 'REQUEST_REPLAN', reason: requireText(operation.reason, `operations[${index}].reason`) }
      default:
        throw new DomainError('EXIT_INVALID_COMMAND', `未知操作 ${op}`)
    }
  })
}

function requireInteger(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是整数`)
  }
  return value
}

function requireBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是布尔值`)
  return value
}

/**
 * 把操作应用到内存计划上。任何一条不合法都抛 {@link DomainError}（调用方事务整体回滚）。
 */
export function applyPlanOperations(input: {
  task: TaskRecord
  steps: readonly StepRecord[]
  operations: readonly PlanOperation[]
  now: number
}): PlanEditResult {
  const steps = new Map<string, StepRecord>()
  for (const step of input.steps) {
    steps.set(step.id, { ...step, dependsOn: [...step.dependsOn] })
  }
  const created = new Set<string>()
  const dirty = new Set<string>()
  const added: string[] = []

  const requireStep = (stepId: string): StepRecord => {
    const step = steps.get(stepId)
    if (step === undefined) throw new DomainError('EXIT_NOT_FOUND', `步骤不存在：${stepId}`)
    return step
  }

  const requirePending = (step: StepRecord, operation: string): void => {
    const status = readStepStatus(step.status)
    if (status !== 'PENDING') {
      throw new DomainError(
        'EXIT_PROTECTED_NODE',
        `${operation} 只能作用于 PENDING 步骤；步骤 ${step.id} 当前是 ${status}（运行 / 完成节点不得被静默改写）`,
      )
    }
  }

  const assertDependenciesExist = (dependencyIds: readonly string[], ownerId?: string): void => {
    for (const dependencyId of dependencyIds) {
      if (dependencyId === ownerId) {
        throw new DomainError('EXIT_INVALID_COMMAND', `步骤 ${ownerId} 不能依赖自己`)
      }
      if (!steps.has(dependencyId)) {
        throw new DomainError('EXIT_NOT_FOUND', `依赖的步骤不存在：${dependencyId}`)
      }
    }
  }

  const nextStepId = (): string => {
    const base = input.task.id
    for (let index = steps.size + 1; ; index += 1) {
      const candidate = `${base}#step-${index}`
      if (!steps.has(candidate)) return candidate
    }
  }

  const nextOrdinal = (): number => {
    let max = -1
    for (const step of steps.values()) max = Math.max(max, step.ordinal)
    return max + 1
  }

  const markDirty = (step: StepRecord): void => {
    step.updatedAt = input.now
    if (!created.has(step.id)) dirty.add(step.id)
  }

  let structural = false

  for (const operation of input.operations) {
    const type = operation.op
    if (STRUCTURAL_OPERATIONS.has(type)) structural = true

    switch (operation.op) {
      case 'ADD_STEP': {
        const spec = operation.step
        const stepId = spec.step_id === undefined ? nextStepId() : requireText(spec.step_id, 'ADD_STEP.step.step_id')
        if (steps.has(stepId)) {
          throw new DomainError('EXIT_INVALID_COMMAND', `步骤已存在：${stepId}`)
        }
        const dependsOn = spec.depends_on === undefined ? [] : requireStringArray(spec.depends_on, 'ADD_STEP.step.depends_on')
        assertDependenciesExist(dependsOn, stepId)
        const step: StepRecord = {
          id: stepId,
          taskId: input.task.id,
          title: requireText(spec.title, 'ADD_STEP.step.title'),
          status: 'PENDING',
          ordinal: spec.ordinal === undefined ? nextOrdinal() : requireInteger(spec.ordinal, 'ADD_STEP.step.ordinal'),
          createdAt: input.now,
          updatedAt: input.now,
          artifact: null,
          dependsOn,
          verifier: spec.verifier === undefined ? null : requireVerifier(spec.verifier),
          sideEffectClass:
            spec.side_effect_class === undefined ? 'NONE' : parseSideEffectClass(spec.side_effect_class),
          activeRunId: null,
          idempotencyKey:
            spec.idempotency_key === undefined ? null : requireText(spec.idempotency_key, 'ADD_STEP.step.idempotency_key'),
          artifactPath: spec.artifact_path === undefined ? null : requireText(spec.artifact_path, 'ADD_STEP.step.artifact_path'),
          summary: null,
          humanPrompt: null,
          scheduleResumeAt: null,
          optional: spec.optional === undefined ? false : requireBoolean(spec.optional, 'ADD_STEP.step.optional'),
          implicit: false,
          compensatingAction: optionalJsonObject(
            spec.compensating_action,
            'ADD_STEP.step.compensating_action',
          ),
        }
        steps.set(step.id, step)
        created.add(step.id)
        added.push(step.id)
        break
      }

      case 'INSERT_DEPENDENCY': {
        const step = requireStep(operation.step_id)
        requirePending(step, 'INSERT_DEPENDENCY')
        assertDependenciesExist(operation.depends_on, step.id)
        step.dependsOn = [...new Set([...step.dependsOn, ...operation.depends_on])]
        markDirty(step)
        break
      }

      case 'CANCEL_STEP': {
        const step = requireStep(operation.step_id)
        requirePending(step, 'CANCEL_STEP')
        step.status = 'CANCELLED'
        markDirty(step)
        break
      }

      case 'REPLACE_PENDING_STEP': {
        const step = requireStep(operation.step_id)
        requirePending(step, 'REPLACE_PENDING_STEP')
        if (operation.title !== undefined) step.title = operation.title
        if (operation.depends_on !== undefined) {
          assertDependenciesExist(operation.depends_on, step.id)
          step.dependsOn = [...new Set(operation.depends_on)]
        }
        if (operation.verifier !== undefined) step.verifier = requireVerifier(operation.verifier)
        if (operation.side_effect_class !== undefined) step.sideEffectClass = parseSideEffectClass(operation.side_effect_class)
        if (operation.ordinal !== undefined) step.ordinal = operation.ordinal
        markDirty(step)
        break
      }

      case 'SPLIT_STEP': {
        const original = requireStep(operation.step_id)
        requirePending(original, 'SPLIT_STEP')

        const parts: StepRecord[] = []
        let previousId: string | undefined
        for (const part of operation.parts) {
          const stepId = part.step_id === undefined ? nextStepId() : requireText(part.step_id, 'SPLIT_STEP.parts[].step_id')
          if (steps.has(stepId)) throw new DomainError('EXIT_INVALID_COMMAND', `步骤已存在：${stepId}`)
          // 依赖重接：第一片继承原步骤的依赖，后续片串行依赖前一片，
          // 片自带的额外依赖叠加（用于「并行拆分」时的显式并行声明）。
          const inherited = previousId === undefined ? [...original.dependsOn] : [previousId]
          const extra = part.depends_on === undefined ? [] : requireStringArray(part.depends_on, 'SPLIT_STEP.parts[].depends_on')
          const dependsOn = [...new Set([...inherited, ...extra])]
          assertDependenciesExist(dependsOn, stepId)
          const step: StepRecord = {
            ...original,
            id: stepId,
            title: part.title,
            status: 'PENDING',
            ordinal: nextOrdinal(),
            createdAt: input.now,
            updatedAt: input.now,
            dependsOn,
            activeRunId: null,
            // 片是新步骤：原步骤的外部幂等键不能继承（否则一个键对应多个副作用）。
            idempotencyKey: null,
            artifactPath: null,
            summary: null,
            humanPrompt: null,
            optional: false,
            implicit: false,
            // 片是新步骤：可补偿声明也不继承（补偿绑定具体动作，换了动作要重新声明）。
            compensatingAction: null,
          }
          steps.set(step.id, step)
          created.add(step.id)
          added.push(step.id)
          parts.push(step)
          previousId = stepId
        }

        // 原步骤保留为 CANCELLED（不删行）：审计与历史 Run 都还指着它。
        original.status = 'CANCELLED'
        markDirty(original)

        // 依赖原步骤的节点重接到「所有新片」（保守口径：等全部片完成）。
        for (const step of steps.values()) {
          if (step.id === original.id || created.has(step.id)) continue
          if (!step.dependsOn.includes(original.id)) continue
          if (readStepStatus(step.status) !== 'PENDING') {
            throw new DomainError(
              'EXIT_PROTECTED_NODE',
              `步骤 ${step.id} 依赖被拆分步骤 ${original.id}，但它当前是 ${readStepStatus(step.status)}；运行 / 完成节点不得被静默改写`,
            )
          }
          step.dependsOn = [...new Set([...step.dependsOn.filter((id) => id !== original.id), ...parts.map((p) => p.id)])]
          markDirty(step)
        }
        break
      }

      case 'MARK_STEP_OPTIONAL': {
        const step = requireStep(operation.step_id)
        const status = readStepStatus(step.status)
        if (status !== 'PENDING' && status !== 'FAILED') {
          throw new DomainError(
            'EXIT_PROTECTED_NODE',
            `MARK_STEP_OPTIONAL 只能作用于 PENDING / FAILED 步骤；步骤 ${step.id} 当前是 ${status}`,
          )
        }
        step.optional = operation.optional ?? true
        markDirty(step)
        break
      }

      case 'REQUEST_REPLAN': {
        // 只登记请求与原因：不改 DAG、不改任何步骤记录（执行语义归 AgentLoop 集成包）。
        requireText(operation.reason, 'REQUEST_REPLAN.reason')
        break
      }
    }
  }

  // 全局成环检测：任何一条边造成环都拒绝整次修订（不做「部分应用」）。
  const cycle = findCycle(steps)
  if (cycle !== undefined) {
    throw new DomainError('EXIT_INVALID_COMMAND', `计划修订会造成依赖成环：${cycle.join(' → ')}`)
  }

  return { steps, created, dirty, added, structural }
}

/** 依赖图成环检测（返回环路径，便于错误信息直读）。 */
function findCycle(steps: Map<string, StepRecord>): string[] | undefined {
  const state = new Map<string, 0 | 1 | 2>()
  const stack: string[] = []

  const visit = (nodeId: string): string[] | undefined => {
    const current = state.get(nodeId) ?? 0
    if (current === 2) return undefined
    if (current === 1) {
      const start = stack.indexOf(nodeId)
      return [...stack.slice(start === -1 ? 0 : start), nodeId]
    }
    state.set(nodeId, 1)
    stack.push(nodeId)
    const node = steps.get(nodeId)
    for (const dependencyId of node?.dependsOn ?? []) {
      if (!steps.has(dependencyId)) continue
      const cycle = visit(dependencyId)
      if (cycle !== undefined) return cycle
    }
    stack.pop()
    state.set(nodeId, 2)
    return undefined
  }

  for (const nodeId of steps.keys()) {
    const cycle = visit(nodeId)
    if (cycle !== undefined) return cycle
  }
  return undefined
}
