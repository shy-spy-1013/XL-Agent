import { createHash } from 'node:crypto'
import type { SideEffectIntentRecord } from '@personal/persistence'
import { DomainError } from './errors.ts'
import { parseTargetStatus, type SideEffectStatus } from './states.ts'


/** 结果回填允许的三种状态（其余状态不是「结果」，回填路径不认）。 */
export const SIDE_EFFECT_RESULT_STATUSES = ['SUCCEEDED', 'FAILED', 'UNKNOWN'] as const

/**
 * 稳定派生键：`sha256("<task_id>/<step_id>/<operation>/<args_digest>")`，输出 64 位十六进制。
 * 纯函数、无随机、无 attempt —— 测试可以直接算期望值核对。
 */
export function deriveSideEffectIdempotencyKey(input: {
  taskId: string
  stepId: string
  operation: string
  argsDigest: string
}): string {
  const material = `${input.taskId}/${input.stepId}/${input.operation}/${input.argsDigest}`
  return createHash('sha256').update(material, 'utf8').digest('hex')
}

/** 结果回填的目标状态：非法枚举值属于命令不合法（EXIT_INVALID_COMMAND）。 */
export function parseSideEffectResultStatus(raw: unknown): SideEffectStatus {
  return parseTargetStatus(SIDE_EFFECT_RESULT_STATUSES, raw, 'payload.status')
}

/** 意图 id：`<task_id>#sei-<n>`（按任务内条数递增；可读、可预测、便于测试与人工核对）。 */
export function nextSideEffectIntentId(taskId: string, existingCount: number): string {
  return `${taskId}#sei-${existingCount + 1}`
}

/**
 * 同键复用 vs 键语义矛盾（任务卡 §7 / §8）：
 * - 四个派生因子全都一致 → 是同一个逻辑操作 → 幂等返回既有记录（不新建、不回退状态）；
 * - 任一不一致 → 调用方在误用别人的键（可能把两件事混成一件）→ EXIT_INVALID_COMMAND。
 */
export function assertSameLogicalOperation(
  existing: SideEffectIntentRecord,
  expected: { taskId: string; stepId: string; operation: string; argsDigest: string },
): void {
  const mismatches: string[] = []
  if (existing.taskId !== expected.taskId) mismatches.push(`task_id（库内 ${existing.taskId}）`)
  if (existing.stepId !== expected.stepId) mismatches.push(`step_id（库内 ${existing.stepId}）`)
  if (existing.operation !== expected.operation) mismatches.push(`operation（库内 ${existing.operation}）`)
  if (existing.argsDigest !== expected.argsDigest) mismatches.push(`args_digest（库内 ${existing.argsDigest}）`)
  if (mismatches.length === 0) return
  throw new DomainError(
    'EXIT_INVALID_COMMAND',
    `幂等键 ${existing.idempotencyKey} 已被另一件事占用：${mismatches.join('、')} 与本次请求不一致；`
    + '同一个键只能代表同一个逻辑操作（换参数请换参数摘要，不要复用旧键）。',
  )
}

export function intentSummary(record: SideEffectIntentRecord): Record<string, unknown> {
  return {
    intentId: record.id,
    idempotencyKey: record.idempotencyKey,
    taskId: record.taskId,
    stepId: record.stepId,
    runId: record.runId,
    operation: record.operation,
    argsDigest: record.argsDigest,
    status: record.status,
    externalRequestId: record.externalRequestId,
    externalResultRef: record.externalResultRef,
  }
}
