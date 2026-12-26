import { readStepStatus } from './states.ts'


export interface ReadySetStep {
  step_id: string
  status: string
  depends_on?: readonly string[]
  /** 该步骤是否可选（取消后不影响下游，D5）。 */
  optional?: boolean
}

/**
 * @returns 可立即执行的 step_id（PENDING 且依赖全满足），按 step_id 升序。
 */
export function readySet(steps: readonly ReadySetStep[]): string[] {
  const statusById = new Map<string, string>()
  const optionalById = new Map<string, boolean>()
  for (const step of steps) {
    // 读边界归一大写：库内可能是小写存量（D3）。
    statusById.set(step.step_id, readStepStatus(step.status))
    optionalById.set(step.step_id, step.optional === true)
  }

  const ready: string[] = []
  for (const step of steps) {
    if (readStepStatus(step.status) !== 'PENDING') continue
    const dependsOn = step.depends_on ?? []
    const satisfied = dependsOn.every((dependencyId) => {
      const status = statusById.get(dependencyId)
      if (status === 'CHECKED') return true
      // optional 读的是**依赖步骤**的标志：它的 CANCELLED 是「主动放弃」，不是「破损」。
      return status === 'CANCELLED' && optionalById.get(dependencyId) === true
    })
    if (satisfied) ready.push(step.step_id)
  }
  return ready.sort((left, right) => left.localeCompare(right))
}
