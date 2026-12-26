
export const RETRY_BASIS_CATEGORIES = [
  { value: 'TRANSIENT_ENVIRONMENT', label: '临时环境' },
  { value: 'PARAMETER_MISUSE', label: '参数使用' },
  { value: 'PERMISSION', label: '权限' },
  { value: 'INFO_GAP', label: '信息不足' },
  { value: 'ASSUMPTION_OVERTURNED', label: '假设被推翻' },
  { value: 'TOOL_CAPABILITY', label: '工具能力' },
  { value: 'PLAN_ERROR', label: '计划错误' },
] as const

export type RetryBasisCategory = (typeof RETRY_BASIS_CATEGORIES)[number]['value']

/** 与运行时 `normalizeRetryBasisInput` 同形（wire 字段名 camelCase）。 */
export interface RetryBasisInput {
  category: string
  changeNote: string
  expectedNewInfo?: string
}

/** occurrence 结算时写下的收敛标记（`schedule_occurrences.last_error`）。 */
export const VERIFIER_CONVERGENCE_OCCURRENCE_MARKER = 'verifier_convergence'

/** 收敛闸拒绝码：任务命令原样 `EXIT_RETRY_UNJUSTIFIED`；schedule 命令经总线映射为 `bus/retry-unjustified`。 */
export function isRetryUnjustified(code: string | null | undefined): boolean {
  return code === 'EXIT_RETRY_UNJUSTIFIED' || code === 'bus/retry-unjustified'
}

/** occurrence 是否是「定时链撞上验证器收敛」而停在 WAITING_HUMAN（读面已有标记）。 */
export function occurrenceNeedsRetryBasis(occurrence: {
  status: string
  lastError: string | null
}): boolean {
  return occurrence.status.toUpperCase() === 'WAITING_HUMAN'
    && occurrence.lastError === VERIFIER_CONVERGENCE_OCCURRENCE_MARKER
}

/** 表单本地校验（只挡空白；词表合法性最终仍由服务端判定）。 */
export function retryBasisProblem(category: string, changeNote: string): string | null {
  if (category.trim().length === 0) return '先选择失败分类'
  if (changeNote.trim().length === 0) return '说明这次相对上次改了什么（必填）'
  return null
}
