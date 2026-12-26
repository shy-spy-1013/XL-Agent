import type {
  RunRecord,
  SideEffectIntentRecord,
  StepRecord,
  TaskRecord,
  ToolCallRecord,
} from '@personal/persistence'
import { hasActiveLease, leaseOf } from './lease.ts'
import { readSideEffectStatus, readStepStatus, readTaskStatus } from './states.ts'


export type RecoveryVerdict = 'FAILED' | 'UNKNOWN'

/** 一个崩溃 Run 的证据摘要（进事件 payload 与 CLI 报告，便于事后核对裁决依据）。 */
export interface RecoveryEvidence {
  running_tool_call_ids: string[]
  pending_side_effect_ids: string[]
  lease_owner: string | null
  lease_expires_at: number | null
}

export interface RecoveryCandidate {
  taskId: string
  stepId: string
  runId: string
  verdict: RecoveryVerdict
  stepFrom: string
  runFrom: string
  evidence: RecoveryEvidence
}

export interface CancellingOverdueEntry {
  taskId: string
  /** 进入 CANCELLING 的时刻。 */
  sinceMs: number
  /** now - since（超期多久）。 */
  overdueMs: number
}

export interface CompletedRunCandidate {
  taskId: string
  stepId: string
  runId: string
  stepFrom: string
  runFrom: string
  evidence: RecoveryEvidence
}

export interface RecoveryPlan {
  /** 需要裁决的崩溃 Run（按 task_id / step_id 稳定排序）。 */
  reaps: RecoveryCandidate[]
  /** CHECKED 步骤的僵尸 Run（完成窗口崩溃）：自动收口为 SUCCEEDED。 */
  completedRuns: CompletedRunCandidate[]
  /** CANCELLING 超宽限期的任务（**只报告，不自动动作**：强杀要走 run.force_terminate）。 */
  cancellingOverdue: CancellingOverdueEntry[]
}

export interface RecoveryScanInput {
  tasks: readonly TaskRecord[]
  steps: readonly StepRecord[]
  runs: readonly RunRecord[]
  toolCalls: readonly ToolCallRecord[]
  sideEffects: readonly SideEffectIntentRecord[]
  now: number
  /** 取消宽限期（毫秒）：`now - cancelling_since > grace` 才算超期；缺省 0（严格过期即超期）。 */
  cancellationGraceMs?: number
}

/**
 * 崩溃候选 = 步骤的**当前 Run** 仍是 RUNNING 但租约已不可用。
 *
 * 租约为 null 也算：Run 在跑却没人持凭证，等于「无主 Run」（进程写完 run.start 就被杀）。
 * 这两种情况都必须收尾，否则同一步骤可能被两个进程同时推进。
 */
export function isCrashCandidate(step: StepRecord, run: RunRecord, now: number): boolean {
  if (step.activeRunId === null || step.activeRunId !== run.id) return false
  if (run.status !== 'RUNNING') return false
  return !hasActiveLease(leaseOf(run), now)
}

/** 有在途副作用证据 → UNKNOWN；能证明「没发出去」→ FAILED（可重试）。 */
export function collectRecoveryEvidence(
  run: RunRecord,
  stepId: string,
  toolCalls: readonly ToolCallRecord[],
  sideEffects: readonly SideEffectIntentRecord[],
): RecoveryEvidence {
  const runningToolCallIds = toolCalls
    .filter((call) => call.runId === run.id && call.status === 'RUNNING')
    .map((call) => call.id)
  const pendingSideEffectIds = sideEffects
    .filter((intent) => {
      if (intent.stepId !== stepId) return false
      const status = readSideEffectStatus(intent.status)
      return status === 'SENT' || status === 'UNKNOWN'
    })
    .map((intent) => intent.id)
  return {
    running_tool_call_ids: runningToolCallIds,
    pending_side_effect_ids: pendingSideEffectIds,
    lease_owner: run.leaseOwner,
    lease_expires_at: run.leaseExpiresAt,
  }
}

export function decideVerdict(evidence: RecoveryEvidence): RecoveryVerdict {
  if (evidence.running_tool_call_ids.length > 0) return 'UNKNOWN'
  if (evidence.pending_side_effect_ids.length > 0) return 'UNKNOWN'
  return 'FAILED'
}

/** 扫描计划：只做判定，不落库。 */
export function planRecoveryScan(input: RecoveryScanInput): RecoveryPlan {
  const graceMs = input.cancellationGraceMs ?? 0
  const runsById = new Map(input.runs.map((run) => [run.id, run]))
  const reaps: RecoveryCandidate[] = []
  const completedRuns: CompletedRunCandidate[] = []

  const stepsByTask = new Map<string, StepRecord[]>()
  for (const step of input.steps) {
    const bucket = stepsByTask.get(step.taskId)
    if (bucket === undefined) stepsByTask.set(step.taskId, [step])
    else bucket.push(step)
  }

  for (const task of input.tasks) {
    for (const step of stepsByTask.get(task.id) ?? []) {
      if (step.activeRunId === null) continue
      const run = runsById.get(step.activeRunId)
      if (run === undefined || !isCrashCandidate(step, run, input.now)) continue
      // generic recovery 不参与裁决（否则 Run→Turn 窗口会被误判 FAILED/UNKNOWN 后重放）。
      if (run.occurrenceKey !== null && run.occurrenceKey !== undefined) continue
      const evidence = collectRecoveryEvidence(run, step.id, input.toolCalls, input.sideEffects)
      // F4：步骤已 CHECKED（终态）→ 没有「回退成 FAILED」的边；只收尾 Run，不回滚完成。
      if (readStepStatus(step.status) === 'CHECKED' && decideVerdict(evidence) === 'FAILED') {
        completedRuns.push({
          taskId: task.id,
          stepId: step.id,
          runId: run.id,
          stepFrom: 'CHECKED',
          runFrom: run.status,
          evidence,
        })
        continue
      }
      reaps.push({
        taskId: task.id,
        stepId: step.id,
        runId: run.id,
        verdict: decideVerdict(evidence),
        stepFrom: readStepStatus(step.status),
        runFrom: run.status,
        evidence,
      })
    }
  }

  reaps.sort((left, right) =>
    left.taskId === right.taskId
      ? left.stepId < right.stepId ? -1 : left.stepId > right.stepId ? 1 : 0
      : left.taskId < right.taskId ? -1 : 1,
  )
  completedRuns.sort((left, right) =>
    left.taskId === right.taskId
      ? left.stepId < right.stepId ? -1 : left.stepId > right.stepId ? 1 : 0
      : left.taskId < right.taskId ? -1 : 1,
  )

  const cancellingOverdue: CancellingOverdueEntry[] = []
  for (const task of input.tasks) {
    if (readTaskStatus(task.status) !== 'CANCELLING') continue
    if (task.cancellingSince === null) continue
    const overdueMs = input.now - task.cancellingSince
    if (overdueMs <= graceMs) continue
    cancellingOverdue.push({ taskId: task.id, sinceMs: task.cancellingSince, overdueMs })
  }
  cancellingOverdue.sort((left, right) => (left.sinceMs === right.sinceMs ? 0 : left.sinceMs - right.sinceMs))

  return { reaps, completedRuns, cancellingOverdue }
}
