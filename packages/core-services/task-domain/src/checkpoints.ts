import { DomainError } from './errors.ts'


/** 检查点里的 JSON 记录必须是**普通对象**（数组/标量/时间对象都拒：那是调用方拼错了）。 */
export function requireJsonObject(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new DomainError('EXIT_INVALID_COMMAND', `${what} 必须是对象（JSON 记录，不能是数组或标量）`)
  }
  return value as Record<string, unknown>
}

/** 可选的 JSON 记录：undefined / null 都是「没带」。 */
export function optionalJsonObject(value: unknown, what: string): Record<string, unknown> | null {
  if (value === undefined || value === null) return null
  return requireJsonObject(value, what)
}

/** 检查点 id：`<run_id>-cp-<n>`（同一 Run 内从 1 递增，便于人工按 run 回看进度）。 */
export function nextCheckpointId(runId: string, existingCount: number): string {
  return `${runId}-cp-${existingCount + 1}`
}
