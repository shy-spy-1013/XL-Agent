import { DomainError } from './errors.ts'

export interface TaskContractContent {
  goal: string
  constraints: string[]
  deliverables: string[]
  acceptance: string[]
}

function asStringArray(value: unknown, field: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new DomainError('EXIT_INVALID_COMMAND', `契约 ${field} 必须是字符串数组`)
  return value.map((item) => {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new DomainError('EXIT_INVALID_COMMAND', `契约 ${field} 的每一项都必须是非空字符串`)
    }
    return item
  })
}

/** 校验并归一契约内容（宽松输入 → 固定形状；不合法直接拒绝命令）。 */
export function normalizeContract(value: unknown): TaskContractContent {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', '契约必须是对象（{goal, constraints, deliverables, acceptance}）')
  }
  const record = value as Record<string, unknown>
  const goal = record.goal
  if (typeof goal !== 'string' || goal.trim().length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', '契约 goal 必须是非空字符串（用户原始目标）')
  }
  return {
    goal,
    constraints: asStringArray(record.constraints, 'constraints'),
    deliverables: asStringArray(record.deliverables, 'deliverables'),
    acceptance: asStringArray(record.acceptance, 'acceptance'),
  }
}
