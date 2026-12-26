
import type { QuestionView, TaskDetailCheckpoint, TaskDetailDegradation, TaskDetailRun } from './board-contract.ts'
import { describeCircuitKind } from '@personal/task-domain'
import { usageViewOf, questionViewOf } from './board-view.ts'
import {
  ACTIVITY_KINDS,
  TASK_PAGE_ACTIVITY_LIMIT,
  TASK_PAGE_AUDIT_LIMIT,
  type ActivityItem,
  type ActivityKind,
  type ApprovalEvent,
  type TaskPageAudit,
  type TaskPageConclusion,
  type TaskPageMark,
  type TaskPageOverview,
  type TaskPageResponse,
  type TaskPageBudgetContext,
  type TaskPageRetry,
  type TaskPageStep,
  type TaskPageVerificationCounts,
  type TaskPageReconcileCandidate,
} from './task-page-contract.ts'
import type { EventCursorV2 } from './task-page-contract.ts'

/**
 * wire 形状的**唯一真源**在 `task-page-contract.ts`（纯类型，浏览器可安全引用）；
 * 这里原样再导出，服务端与既有调用方只认一个入口，不存在两份定义。
 */
export {
  ACTIVITY_KINDS,
  TASK_PAGE_ACTIVITY_LIMIT,
  TASK_PAGE_AUDIT_LIMIT,
} from './task-page-contract.ts'
export type {
  ActivityItem,
  ActivityKind,
  ApprovalEvent,
  ApprovalKind,
  EventCursorV2,
  TaskPageAudit,
  TaskPageBudgetContext,
  TaskPageConclusion,
  TaskPageExtras,
  TaskPageLogs,
  TaskPageMark,
  TaskPageOverview,
  TaskPagePlan,
  TaskPageResponse,
  TaskPageRetry,
  TaskPageStep,
  TaskPageUsage,
  TaskPageVerification,
  TaskPageVerificationCounts,
  TaskPageReconcileCandidate,
} from './task-page-contract.ts'
import { BUS_EVENT_RECORD_TYPE, BUSINESS_EVENT_TYPES } from './envelope.ts'
import {
  getGuardrailConfigRecord,
  getTaskRecord,
  latestCompletionProposalRecord,
  latestGuardrailConfigRecord,
  listAgentDecisionRecords,
  listAuditRecords,
  listCheckpointRecords,
  listDomainEventTailRecords,
  listDegradationLogRecords,
  listFailureRecords,
  listQuestionRecords,
  listRunRecords,
  listStepRecords,
  listTaskClaimSessionIds,
  listTaskEventSessionCandidates,
  listUsageLedgerRecords,
  listVerifierResultRecords,
  sumUsageByTaskModelRecords,
  sumUsageByTaskRecord,
  type AuditRecordRow,
  type CheckpointRecord,
  type CompletionProposalRecord,
  type DegradationLogRecord,
  type DomainEventRecord,
  type EngineStore,
  type FailureRecord,
  type QuestionRecordRow,
  type RunRecord,
  type StepRecord,
  type TaskRecord,
  type UsageTotalsRecord,
  type VerifierResultRecord,
} from '@personal/persistence'
import { pluginRecordOf, type SessionEvent } from '@deepseek-ai/dsh-session'

// ───────────────────────── wire 形状（七段 + 水位） ─────────────────────────

/** 任务九状态（与看板同一套枚举；唯一真源在领域层，这里只做校验）。 */
const TASK_STATUSES = [
  'PENDING',
  'RUNNING',
  'WAITING_HUMAN',
  'SCHEDULED_POLL',
  'SCHEDULED_ONCE',
  'FAILED_HALT',
  'COMPLETED',
  'CANCELLING',
  'CANCELLED',
] as const

// ───────────────────────── 常数 ─────────────────────────

/** 一轮会话日志的倒读块大小（够容纳通常一段业务事件，又不把整份日志读进内存）。 */
const SESSION_READ_CHUNK = 200

// ───────────────────────── 小工具 ─────────────────────────

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function textOf(payload: Record<string, unknown> | null, key: string): string | null {
  const value = payload?.[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function numberOf(payload: Record<string, unknown> | null, key: string): number | null {
  const value = payload?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function stringArrayOf(payload: Record<string, unknown> | null, key: string): string[] {
  const value = payload?.[key]
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/** 任务状态：九状态之外 fail loud（库被绕过领域层写过要立刻暴露）。 */
function taskStatusOf(task: TaskRecord): string {
  const status = task.status.toUpperCase()
  if (!(TASK_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`任务 ${task.id} 的状态 ${JSON.stringify(task.status)} 不在九状态枚举内（库被绕过领域层写过）`)
  }
  return status
}

/** 三个 mark 取最差：unavailable > estimated > exact（不把不可用混成精确）。 */
function worstMark(left: TaskPageMark, right: TaskPageMark): TaskPageMark {
  const rank: Record<TaskPageMark, number> = { exact: 0, estimated: 1, unavailable: 2 }
  return rank[left] >= rank[right] ? left : right
}

// ───────────────────────── 概览 / 计划 / 日志 / 验证 / 用量 ─────────────────────────

/** 结论的唯一来源：最新完成提议（没有就是 null）。 */
function conclusionOf(proposal: CompletionProposalRecord | null): TaskPageConclusion | null {
  if (proposal === null) return null
  return {
    proposalId: proposal.id,
    contractVersion: proposal.contractVersion,
    complete: proposal.complete,
    unmet: [...proposal.unmet],
    residualRisks: [...proposal.residualRisks],
    note: proposal.note,
    createdAt: proposal.createdAt,
  }
}

/** 主要模型：按 (provider, model) 汇总后取 token 最多的一组（有降级时不会只看最后一次）。 */
function dominantModelOf(byModel: readonly { providerId: string; modelId: string; totalTokens: number }[]): string | null {
  let best: { providerId: string; modelId: string; totalTokens: number } | null = null
  for (const entry of byModel) {
    if (best === null || entry.totalTokens > best.totalTokens) best = entry
  }
  return best === null ? null : `${best.providerId}/${best.modelId}`
}

/** 调度规则身份投影：只认 ONCE / POLL / CRON，其余（含历史脏值）不带到页面。 */
function scheduleKindOf(task: TaskRecord): 'ONCE' | 'POLL' | 'CRON' | null {
  const kind = (task.scheduleKind ?? '').toUpperCase()
  return kind === 'ONCE' || kind === 'POLL' || kind === 'CRON' ? kind : null
}

function overviewOf(input: {
  task: TaskRecord
  conclusion: TaskPageConclusion | null
  model: string | null
  originSessionId: string | null
}): TaskPageOverview {
  return {
    objective: input.task.objective,
    title: input.task.title,
    status: taskStatusOf(input.task),
    mode: input.task.interactionMode,
    workspace: input.task.originWorkspace,
    model: input.model,
    conclusion: input.conclusion,
    originSessionId: input.originSessionId,
    createdAt: input.task.createdAt,
    updatedAt: input.task.updatedAt,
    contractVersion: input.task.contractVersion,
    approvedPlanVersion: input.task.approvedPlanVersion,
    approvedContractVersion: input.task.approvedContractVersion,
    approvedAt: input.task.approvedAt,
    scheduleKind: scheduleKindOf(input.task),
    scheduledAt: input.task.scheduledAt,
    cancellingSince: input.task.cancellingSince,
  }
}

function stepOf(step: StepRecord): TaskPageStep {
  return {
    stepId: step.id,
    title: step.title,
    status: step.status,
    ordinal: step.ordinal,
    verifier: step.verifier,
    dependsOn: [...step.dependsOn],
    artifactPath: step.artifactPath,
    optional: step.optional,
    implicit: step.implicit,
    summary: step.summary,
    activeRunId: step.activeRunId,
    updatedAt: step.updatedAt,
  }
}

/** 审计行投影：`TaskDetailAudit` 的字段一一对应 + `rawLogPath`（契约要求补齐的缺口）。 */
function auditOf(audit: AuditRecordRow): TaskPageAudit {
  return {
    id: audit.id,
    runId: audit.runId,
    toolCallId: audit.toolCallId,
    argv: [...audit.argv],
    cwd: audit.cwd,
    verdict: audit.verdict,
    rule: audit.rule,
    action: audit.action,
    exitCode: audit.exitCode,
    durationMs: audit.durationMs,
    decisionPath: audit.decisionPath,
    startedAt: audit.startedAt,
    stdout: audit.stdout,
    stderr: audit.stderr,
    truncated: audit.truncated,
    rawLogPath: audit.rawLogPath,
  }
}

function retryOf(failure: FailureRecord): TaskPageRetry {
  return {
    id: failure.id,
    stepId: failure.stepId,
    runId: failure.runId,
    attempt: failure.attempt,
    category: failure.category,
    changeNote: failure.changeNote,
    expectedNewInfo: failure.expectedNewInfo,
    note: failure.note,
    createdAt: failure.createdAt,
  }
}

/** 逐状态计数（枚举外进 other，不折进 PASS）。 */
export function countVerifierStatuses(results: readonly { status: string }[]): TaskPageVerificationCounts {
  const counts: TaskPageVerificationCounts = {
    PASS: 0,
    FAIL: 0,
    ERROR: 0,
    NOT_RUN: 0,
    PENDING_HUMAN: 0,
    other: 0,
    total: results.length,
  }
  for (const result of results) {
    const status = result.status.toUpperCase()
    switch (status) {
      case 'PASS':
      case 'FAIL':
      case 'ERROR':
      case 'NOT_RUN':
      case 'PENDING_HUMAN':
        counts[status] += 1
        break
      default:
        counts.other += 1
    }
  }
  return counts
}

function budgetContextOf(config: { version: number; content: unknown } | null): TaskPageBudgetContext | null {
  if (config === null) return null
  const content = asRecord(config.content)
  const thresholds = asRecord(content?.['thresholds'] ?? null)
  const taskTokenMax = thresholds?.['task_token_max']
  const globalCostMaxUsd = thresholds?.['global_cost_max_usd']
  return {
    guardrailConfigVersion: config.version,
    taskTokenMax: typeof taskTokenMax === 'number' ? taskTokenMax : null,
    globalCostMaxUsd: typeof globalCostMaxUsd === 'number' ? globalCostMaxUsd : null,
  }
}

// ───────────────────────── 活动流（统一时间线） ─────────────────────────

/** 会话业务事件（已从 session 日志形状里解出来；领域事件之外的证据来源）。 */
export interface TaskActivityEvent {
  type: string
  seq: number
  time: number
  payload: Record<string, unknown>
  sessionId?: string
}

/**
 * 领域事件 → 可下钻原记录（T03）。只映射真实存在的记录类型；推断不出时省略，
 * 前端会退回 `ref`（时间线坐标）而不是伪造一个点不开的按钮。
 */
function domainRecordRefOf(type: string, payload: Record<string, unknown> | null): string | undefined {
  const runId = textOf(payload, 'run_id')
  const stepId = textOf(payload, 'step_id')
  switch (type) {
    case 'tool_call.recorded':
    case 'tool_call.transitioned': {
      const callId = textOf(payload, 'call_id')
      if (callId !== null) return `TOOL_CALL:${callId}`
      break
    }
    case 'verifier.recorded':
    case 'verifier.human_resolved': {
      const resultId = textOf(payload, 'result_id')
      if (resultId !== null) return `VERIFIER:${resultId}`
      break
    }
    default:
      break
  }
  if (runId !== null) return `RUN:${runId}`
  if (stepId !== null) return `STEP:${stepId}`
  return undefined
}

/** 领域事件 → 活动条目（未知类型归 other，摘要保留类型名，不丢事实）。 */
function domainActivityOf(event: DomainEventRecord): ActivityItem {
  const payload = asRecord(event.payload)
  const base = {
    seq: event.id,
    time: event.createdAt,
    ref: `domain:${event.id}`,
  }
  const runId = textOf(payload, 'run_id')
  const stepId = textOf(payload, 'step_id')
  const recordRef = domainRecordRefOf(event.type, payload)
  const withRun = {
    ...base,
    ...(runId === null ? {} : { runId }),
    ...(stepId === null ? {} : { stepId }),
    ...(recordRef === undefined ? {} : { recordRef }),
  }
  switch (event.type) {
    case 'task.created':
      return { ...withRun, kind: 'task', summary: `任务已创建（计划 v${String(numberOf(payload, 'plan_version') ?? 0)}${payload?.['implicit_plan'] === true ? '，隐式单步' : ''}）` }
    case 'task.transitioned':
      return { ...withRun, kind: 'task', summary: `状态 ${String(payload?.['from'] ?? '?')} → ${String(payload?.['to'] ?? '?')}${textOf(payload, 'note') === null ? '' : `：${textOf(payload, 'note') as string}`}` }
    case 'task.cancelling':
      return { ...withRun, kind: 'task', summary: '进入取消中（宽限期开始）' }
    case 'task.scheduled':
      return { ...withRun, kind: 'task', summary: payload?.['cleared'] === true ? '定时调度已清除' : `已排程（${String(payload?.['schedule_kind'] ?? '?')}）` }
    case 'step.created':
      return { ...withRun, kind: 'step', summary: `步骤已登记：${String(payload?.['title'] ?? payload?.['step_id'] ?? '')}` }
    case 'step.transitioned':
      return { ...withRun, kind: 'step', summary: `步骤 ${String(payload?.['from'] ?? '?')} → ${String(payload?.['to'] ?? '?')}${textOf(payload, 'note') === null ? '' : `：${textOf(payload, 'note') as string}`}` }
    case 'step.compensation_mirrored':
      return { ...withRun, kind: 'step', summary: `补偿状态镜像：${String(payload?.['compensation_status'] ?? '?')}${textOf(payload, 'request_note') === null ? '' : `（${textOf(payload, 'request_note') as string}）`}` }
    case 'run.started':
      return { ...withRun, kind: 'run', summary: `Run 启动（第 ${String(numberOf(payload, 'attempt') ?? 1)} 次尝试）${textOf(payload, 'note') === null ? '' : `：${textOf(payload, 'note') as string}`}` }
    case 'run.transitioned':
      return { ...withRun, kind: 'run', summary: `Run ${String(payload?.['from'] ?? '?')} → ${String(payload?.['to'] ?? '?')}${textOf(payload, 'note') === null ? '' : `：${textOf(payload, 'note') as string}`}` }
    case 'run.recovered':
      return { ...withRun, kind: 'run', summary: `崩溃恢复裁决：${String(payload?.['verdict'] ?? '?')}` }
    case 'run.force_terminated':
      return { ...withRun, kind: 'run', summary: `Run 被强制终止（${String(payload?.['from'] ?? '?')} → CANCELLED）` }
    case 'run.lease.claimed':
      return { ...withRun, kind: 'run', summary: 'Run 领取执行租约' }
    case 'run.lease.renewed':
      return { ...withRun, kind: 'run', summary: 'Run 续租心跳' }
    case 'run.lease.released':
      return { ...withRun, kind: 'run', summary: 'Run 释放执行租约' }
    case 'turn.created':
      return { ...withRun, kind: 'turn', summary: '新的一轮开始' }
    case 'turn.finished':
      return { ...withRun, kind: 'turn', summary: `一轮结束（${String(payload?.['finish_reason'] ?? '?')}）` }
    case 'tool_call.recorded':
      return { ...withRun, kind: 'tool', summary: `工具调用已登记：${String(payload?.['name'] ?? '?')}` }
    case 'tool_call.transitioned':
      return { ...withRun, kind: 'tool', summary: `工具调用 ${String(payload?.['name'] ?? '')} ${String(payload?.['from'] ?? '?')} → ${String(payload?.['to'] ?? '?')}` }
    case 'plan.revised':
    case 'plan.replan_requested':
      return { ...withRun, kind: 'plan', summary: `${event.type === 'plan.revised' ? '计划已修订' : '请求重新规划'}（v${String(numberOf(payload, 'base_plan_version') ?? '?')} → v${String(numberOf(payload, 'result_plan_version') ?? '?')}）：${String(payload?.['reason'] ?? '')}` }
    case 'plan.approved':
      return { ...withRun, kind: 'plan', summary: `计划已批准（v${String(numberOf(payload, 'approved_plan_version') ?? '?')}）` }
    case 'contract.revised':
      return { ...withRun, kind: 'plan', summary: `契约已修订（v${String(numberOf(payload, 'from') ?? '?')} → v${String(numberOf(payload, 'to') ?? '?')}）：${String(payload?.['reason'] ?? '')}` }
    case 'checkpoint.written':
      return { ...withRun, kind: 'checkpoint', summary: `检查点已写入（计划 v${String(numberOf(payload, 'plan_version') ?? '?')}）` }
    case 'verifier.recorded':
      return { ...withRun, kind: 'verification', summary: `验证 ${String(payload?.['verifier_type'] ?? '?')}：${String(payload?.['status'] ?? '?')}` }
    case 'verifier.human_resolved':
      return { ...withRun, kind: 'verification', summary: `人工裁决：${String(payload?.['decision'] ?? '?')}` }
    case 'completion.proposed':
      return {
        ...withRun,
        kind: 'verification',
        summary: payload?.['complete'] === true ? '提出完成（自评完成）' : `提出完成但未满足 ${stringArrayOf(payload, 'unmet').length} 项`,
      }
    case 'failure.recorded':
      return { ...withRun, kind: 'run', summary: `失败已分类：${String(payload?.['category'] ?? '?')}（${String(payload?.['change_note'] ?? '')}）` }
    case 'usage.recorded':
      return { ...withRun, kind: 'usage', summary: `用量落账：${String(payload?.['provider_id'] ?? '?')}/${String(payload?.['model_id'] ?? '?')} 入 ${String(numberOf(payload, 'input_tokens') ?? 0)} 出 ${String(numberOf(payload, 'output_tokens') ?? 0)}` }
    case 'circuit.broken':
      // P2-4：用户可见时间线只写中文人话；原始断路 code 仍留在事件 payload / 折叠证据里。
      return { ...withRun, kind: 'circuit', summary: `熔断触发（${describeCircuitKind(payload?.['kind'])}）：任务转人工` }
    case 'model.degraded':
      return { ...withRun, kind: 'degradation', summary: `模型降级：${formatEndpoint(payload?.['from'])} → ${formatEndpoint(payload?.['to'])}（${String(payload?.['reason_code'] ?? '?')}）` }
    case 'guardrail.config.revised':
      return { ...withRun, kind: 'policy', summary: `护栏配置修订到 v${String(numberOf(payload, 'version') ?? '?')}` }
    case 'guardrail.config.applied':
      return { ...withRun, kind: 'policy', summary: `护栏配置生效到 v${String(numberOf(payload, 'version') ?? '?')}` }
    case 'policy.snapshot.taken':
      return { ...withRun, kind: 'policy', summary: '策略快照已固化' }
    case 'policy.applied':
      return { ...withRun, kind: 'policy', summary: `策略已应用（快照 ${String(payload?.['policy_snapshot_id'] ?? '?')}）` }
    case 'interaction_mode.changed':
      return { ...withRun, kind: 'policy', summary: `交互模式 ${String(payload?.['from_mode'] ?? '?')} → ${String(payload?.['to_mode'] ?? '?')}` }
    case 'user_question.asked':
      return { ...withRun, kind: 'question', summary: `提出问题：${String(payload?.['prompt'] ?? '')}` }
    case 'user_question.resolved':
      return { ...withRun, kind: 'question', summary: `问题已解决（${String(payload?.['status'] ?? '?')}）` }
    case 'authorization.granted':
      return { ...withRun, kind: 'authorization', summary: `已授权：${String(payload?.['tool'] ?? '?')} ${String(payload?.['action'] ?? '')} ${String(payload?.['resource'] ?? '')}` }
    case 'authorization.revoked':
      return { ...withRun, kind: 'authorization', summary: `授权已撤销：${String(payload?.['tool'] ?? '?')} ${String(payload?.['resource'] ?? '')}` }
    case 'command.rejected':
      return { ...withRun, kind: 'command', summary: `命令被拒绝：${String(asRecord(payload?.['error'])?.['code'] ?? '?')}` }
    case 'side_effect.intended':
      return { ...withRun, kind: 'tool', summary: `外部副作用意图：${String(payload?.['operation'] ?? '?')}` }
    case 'side_effect.sent':
      return { ...withRun, kind: 'tool', summary: `外部副作用已发送：${String(payload?.['intent_id'] ?? '?')}` }
    case 'side_effect.result':
      return { ...withRun, kind: 'tool', summary: `外部副作用结果：${String(payload?.['to'] ?? '?')}` }
    case 'schedule.triggered':
      return { ...withRun, kind: 'task', summary: '定时触发：任务恢复运行' }
    case 'schedule.skipped':
      return { ...withRun, kind: 'task', summary: '定时触发被跳过' }
    case 'schedule.missed':
      return { ...withRun, kind: 'task', summary: '错过定时触发：任务转人工' }
    case 'schedule.woken':
      return { ...withRun, kind: 'task', summary: `定时唤醒已受理（${String(payload?.['action'] ?? '?')}）` }
    default:
      return { ...withRun, kind: 'other', summary: `领域事件 ${event.type}` }
  }
}

function formatEndpoint(value: unknown): string {
  const record = asRecord(value)
  if (record === null) return '?'
  return `${String(record['provider_id'] ?? '?')}/${String(record['model_id'] ?? '?')}`
}

/**
 * 会话业务事件 → 活动条目。
 *
 * `dedupeKey` 非空表示「领域事件里同一条事实已有权威条目」——由调用方按
 * `domainDedupeKeys` 过滤，避免同一事实在时间线里出现两遍。
 */
function sessionRecordRefOf(payload: Record<string, unknown>, runId: string | null, stepId: string | null): string | undefined {
  const callId = textOf(payload, 'call_id') ?? textOf(asRecord(payload['card']), 'call_id')
  if (callId !== null) return `TOOL_CALL:${callId}`
  if (runId !== null) return `RUN:${runId}`
  if (stepId !== null) return `STEP:${stepId}`
  return undefined
}

function sessionActivityOf(event: TaskActivityEvent): { item: ActivityItem; dedupeKey: string | null } | null {
  const payload = event.payload
  // 跨 Session 聚合时两个会话可能各有 seq=2：带 sessionId 时把身份并入 ref，
  // 否则时间线 key 冲突（React 重复 key / 去重误判）。单会话旧路径保持原形状。
  const ref = event.sessionId === undefined
    ? `session:${event.seq}`
    : `session:${event.sessionId}:${event.seq}`
  const base = { seq: event.seq, time: event.time, ref }
  const taskId = textOf(payload, 'task_id')
  const runIdOfCard = asRecord(payload['card'])
  const runId = textOf(payload, 'run_id') ?? (typeof runIdOfCard?.['run_id'] === 'string' ? runIdOfCard['run_id'] : null)
  const stepId = textOf(payload, 'step_id') ?? (typeof runIdOfCard?.['step_id'] === 'string' ? runIdOfCard['step_id'] : null)
  const recordRef = sessionRecordRefOf(payload, runId, stepId)
  const withScope = {
    ...base,
    ...(event.sessionId === undefined ? {} : { sessionId: event.sessionId }),
    ...(runId === null ? {} : { runId }),
    ...(stepId === null ? {} : { stepId }),
    ...(recordRef === undefined ? {} : { recordRef }),
  }
  switch (event.type) {
    case 'TOOL_CALL':
      return {
        item: { ...withScope, kind: 'tool', summary: `${payload['replayed'] === true ? '（幂等重放）' : ''}工具调用：${String(payload['tool'] ?? '?')}` },
        dedupeKey: `tool:${String(payload['call_id'] ?? '')}`,
      }
    case 'TOOL_RESULT': {
      const card = asRecord(payload['card'])
      const findings = stringArrayOf(card, 'key_findings')
      return {
        item: {
          ...withScope,
          kind: 'tool',
          summary: `工具结果：${String(card?.['summary'] ?? '')}${findings.length === 0 ? '' : `（${findings.length} 条要点）`}`,
        },
        // 卡片是会话侧独有证据（ProjectionCard）：不与领域 tool_call.* 去重。
        dedupeKey: null,
      }
    }
    case 'PLAN_REVISED':
      return {
        item: { ...withScope, kind: 'plan', summary: `计划修订：v${String(payload['base_plan_version'] ?? '?')} → v${String(payload['plan_version'] ?? '?')}（${String(payload['reason'] ?? '')}）` },
        dedupeKey: `plan:${String(payload['plan_version'] ?? '')}`,
      }
    case 'PLAN_APPROVED':
      return {
        item: { ...withScope, kind: 'plan', summary: `计划已批准（v${String(payload['approved_plan_version'] ?? '?')}）` },
        dedupeKey: `plan-approved:${String(payload['approved_plan_version'] ?? '')}`,
      }
    case 'USER_QUESTION':
      return {
        item: { ...withScope, kind: 'question', summary: `提出问题：${String(payload['prompt'] ?? '')}` },
        dedupeKey: `question:${String(payload['question_id'] ?? '')}`,
      }
    case 'USER_QUESTION_RESOLVED':
      return {
        item: { ...withScope, kind: 'question', summary: `问题已解决（${String(payload['status'] ?? '?')}）` },
        dedupeKey: `question-resolved:${String(payload['question_id'] ?? '')}`,
      }
    case 'MODEL_FALLBACK':
      return {
        item: { ...withScope, kind: 'degradation', summary: `模型降级：${String(payload['from'] ?? '?')} → ${String(payload['to'] ?? '?')}（${String(payload['reason'] ?? '?')}）` },
        dedupeKey: `degradation:${String(payload['from'] ?? '')}->${String(payload['to'] ?? '')}`,
      }
    case 'CIRCUIT_BREAK':
      return {
        item: { ...withScope, kind: 'circuit', summary: `熔断触发（${describeCircuitKind(payload['reason'])}）：任务转人工` },
        // 熔断是「本轮发生了什么」的独立信号（域事件只记录状态转换），保留。
        dedupeKey: null,
      }
    case 'COST_UPDATE':
      return {
        item: {
          ...withScope,
          kind: 'usage',
          summary: `成本快照：${String(payload['total_tokens'] ?? '?')} tokens${payload['est_cost'] === null || payload['est_cost'] === undefined ? '' : ` · $${String(payload['est_cost'])}`}（${String(payload['cost_confidence'] ?? '?')}）`,
        },
        dedupeKey: null,
      }
    case 'TASK_CHECKLIST_UPDATE':
      return {
        item: { ...withScope, kind: 'plan', summary: `清单更新（${String(payload['overall_status'] ?? '?')}，计划 v${String(payload['plan_version'] ?? '?')}）` },
        dedupeKey: null,
      }
    case 'HUMAN_INPUT_REQUIRED':
      return {
        item: { ...withScope, kind: 'question', summary: `${payload['resolved'] === true ? '（已处理）' : ''}${String(payload['prompt'] ?? '')}` },
        dedupeKey: null,
      }
    case 'INTERACTION_MODE_CHANGED':
      return {
        item: { ...withScope, kind: 'policy', summary: `交互模式 ${String(payload['from_mode'] ?? '?')} → ${String(payload['to_mode'] ?? '?')}（${String(payload['reason'] ?? '')}）` },
        dedupeKey: `mode:${String(payload['from_mode'] ?? '')}->${String(payload['to_mode'] ?? '')}`,
      }
    case 'POLICY_ESCALATED':
      return {
        item: { ...withScope, kind: 'policy', summary: `自主权档位变化：${String(payload['from_mode'] ?? '?')} → ${String(payload['to_mode'] ?? '?')}（${String(payload['reason'] ?? '')}）` },
        dedupeKey: null,
      }
    case 'POLICY_SNAPSHOT_CHANGED':
      return {
        item: { ...withScope, kind: 'policy', summary: `策略快照更换：${String(payload['from_policy_snapshot_id'] ?? '?')} → ${String(payload['to_policy_snapshot_id'] ?? '?')}` },
        dedupeKey: null,
      }
    case 'SCENARIO_CONFIG_CHANGED':
      return {
        item: { ...withScope, kind: 'policy', summary: `场景 / 工作区配置变更（${String(payload['scenario_id'] ?? '?')} v${String(payload['scenario_version'] ?? '?')}）` },
        dedupeKey: null,
      }
    case 'MEMORY_ASSET_STATE_CHANGED':
      return {
        item: { ...withScope, kind: 'policy', summary: `记忆资产状态 ${String(payload['from_state'] ?? '新增')} → ${String(payload['to_state'] ?? '?')}` },
        dedupeKey: null,
      }
    default:
      if (taskId === null) return null
      return { item: { ...withScope, kind: 'other', summary: `业务事件 ${event.type}` }, dedupeKey: null }
  }
}

/** 领域事件里「已被会话侧权威条目覆盖」的去重键（与 sessionActivityOf 的键同构）。 */
function domainDedupeKeysOf(event: DomainEventRecord): string[] {
  const payload = asRecord(event.payload)
  switch (event.type) {
    case 'tool_call.recorded':
      return [`tool:${String(payload?.['call_id'] ?? '')}`]
    case 'plan.revised':
      return [`plan:${String(numberOf(payload, 'result_plan_version') ?? '')}`]
    case 'plan.approved':
      return [`plan-approved:${String(numberOf(payload, 'approved_plan_version') ?? '')}`]
    case 'user_question.asked':
      return [`question:${String(payload?.['question_id'] ?? '')}`]
    case 'user_question.resolved':
      return [`question-resolved:${String(payload?.['question_id'] ?? '')}`]
    case 'model.degraded':
      return [`degradation:${formatEndpoint(payload?.['from'])}->${formatEndpoint(payload?.['to'])}`]
    case 'interaction_mode.changed':
      return [`mode:${String(payload?.['from_mode'] ?? '')}->${String(payload?.['to_mode'] ?? '')}`]
    default:
      return []
  }
}

function compareActivity(left: ActivityItem, right: ActivityItem): number {
  // 时间优先；同毫秒用来源引用做稳定序（不依赖两个 seq 坐标可比）。
  return left.time - right.time || left.ref.localeCompare(right.ref)
}

export interface BuildActivityInput {
  domainEvents: readonly DomainEventRecord[]
  sessionEvents: readonly TaskActivityEvent[]
  /** 只保留该任务的会话事件；不传 = 不按任务过滤（纯合并单测用）。 */
  taskId?: string
  limit?: number
}

/** 会话事件显式声明的任务归属（顶层 `task_id` 优先，其次 ProjectionCard）；没有为 null。 */
function sessionTaskIdOf(event: TaskActivityEvent): string | null {
  const direct = textOf(event.payload, 'task_id')
  if (direct !== null) return direct
  return textOf(asRecord(event.payload['card']), 'task_id')
}

/** 该会话事件是否属于这个任务（未声明归属的保留，声明了别的任务的不进本任务）。 */
function sessionEventInScope(event: TaskActivityEvent, taskId?: string): boolean {
  if (taskId === undefined) return true
  const eventTaskId = sessionTaskIdOf(event)
  return eventTaskId === null || eventTaskId === taskId
}

/**
 * 合并 + 去重 + 排序（**不截断**）。
 *
 * 与 `buildActivityTimeline` 分开是为了让调用方能先看到「合并后一共多少条」：
 * 只有知道真实条数，才能诚实回答「是否被截断」——用 `domainEventTotal > activity.length`
 * 反推会在会话证据多的时候误判（会话事件也算进 `activity.length`）。
 */
function collectActivityItems(
  domainEvents: readonly DomainEventRecord[],
  sessionEvents: readonly TaskActivityEvent[],
  taskId?: string,
): ActivityItem[] {
  const domainKeys = new Set<string>()
  for (const event of domainEvents) {
    for (const key of domainDedupeKeysOf(event)) domainKeys.add(key)
  }
  const items: ActivityItem[] = domainEvents.map(domainActivityOf)
  for (const event of sessionEvents) {
    // 同一会话可能先后/并行承载多个任务：显式声明了别的 task_id 的事件不能进本任务时间线。
    // 没有 task_id 的（如 TOOL_CALL）保留：它们无法归属到别的任务，丢掉反而会漏证据。
    if (!sessionEventInScope(event, taskId)) continue
    const projected = sessionActivityOf(event)
    if (projected === null) continue
    if (projected.dedupeKey !== null && domainKeys.has(projected.dedupeKey)) continue
    items.push(projected.item)
  }
  items.sort(compareActivity)
  return items
}

/**
 * 统一时间线：领域事件（权威）与会话业务事件（证据）合并、去重、按时序排。
 *
 * 去重方向：**领域侧保留，会话侧丢弃**同名事实——领域事件带版本与状态机语义，
 * 会话侧是同一事实的广播；反过来会让时间线读起来像「同一件事发生了两次」。
 */
export function buildActivityTimeline(input: BuildActivityInput): ActivityItem[] {
  const limit = input.limit ?? TASK_PAGE_ACTIVITY_LIMIT
  const items = collectActivityItems(input.domainEvents, input.sessionEvents, input.taskId)
  // 长任务：只给最近 N 条（前端明示截断，不假装完整）。
  return items.length <= limit ? items : items.slice(items.length - limit)
}

// ───────────────────────── 纯投影（七段） ─────────────────────────

export interface TaskPageInput {
  task: TaskRecord
  steps: readonly StepRecord[]
  runs: readonly RunRecord[]
  verifierResults: readonly VerifierResultRecord[]
  retries: readonly FailureRecord[]
  completionProposal: CompletionProposalRecord | null
  degradations: readonly DegradationLogRecord[]
  usageTotals: UsageTotalsRecord
  usageByModel?: readonly { providerId: string; modelId: string; totalTokens: number }[]
  /** 最新一条该任务的 COST_UPDATE（金额事实来源；没有为 null）。 */
  costSignal?: { costUsd: number | null; mark: TaskPageMark } | null
  /** 生效护栏配置（预算上下文；版本取任务固化版，缺失取 latest）。 */
  guardrail?: { version: number; content: unknown } | null
  audits: readonly AuditRecordRow[]
  questions: readonly QuestionRecordRow[]
  checkpoints: readonly CheckpointRecord[]
  domainEvents: readonly DomainEventRecord[]
  sessionEvents: readonly TaskActivityEvent[]
  originSessionId?: string | null
  relatedSessions?: readonly string[]
  /** 该任务领域事件总数（只用于 `extras.activityTruncated` 的诚实判断）。 */
  domainEventTotal?: number
  reconcileCandidates?: readonly TaskPageReconcileCandidate[]
  now?: number
  activityLimit?: number
  auditLimit?: number
}

/** 七段的唯一折叠（`bus/taskPage` 的投影；纯函数、零 I/O）。 */
export function buildTaskPage(input: TaskPageInput): TaskPageResponse {
  const now = input.now ?? 0
  const activityLimit = input.activityLimit ?? TASK_PAGE_ACTIVITY_LIMIT
  const auditLimit = input.auditLimit ?? TASK_PAGE_AUDIT_LIMIT
  const conclusion = conclusionOf(input.completionProposal)
  // 先按任务收窄会话事件：别的任务的事件既不进时间线，也不推进本任务的事件水位。
  const scopedSessionEvents = input.sessionEvents.filter((event) => sessionEventInScope(event, input.task.id))
  const mergedActivity = collectActivityItems(input.domainEvents, scopedSessionEvents, input.task.id)
  const activity = mergedActivity.length <= activityLimit
    ? mergedActivity
    : mergedActivity.slice(mergedActivity.length - activityLimit)
  const audits = input.audits.map(auditOf)
  const lastRawLogPath = [...audits].reverse().find((audit) => audit.rawLogPath !== null)?.rawLogPath ?? null
  const tokens = usageViewOf(input.usageTotals)
  const costMark: TaskPageMark = input.costSignal?.mark ?? 'unavailable'
  const costUsd = input.costSignal?.costUsd ?? null
  const domainEventTotal = input.domainEventTotal ?? input.domainEvents.length
  // 两重截断都要明示：①领域事件窗口只读了尾部（更早的没进合并）；②合并后超过显示上限。
  // 不用 `domainEventTotal > activity.length` 反推——会话证据会让后者偏大，把截断藏掉。
  const activityTruncated = domainEventTotal > input.domainEvents.length || mergedActivity.length > activity.length

  return {
    taskId: input.task.id,
    taskVersion: input.task.taskVersion,
    eventCursor: eventCursorOf(input.domainEvents, scopedSessionEvents),
    ...(input.relatedSessions === undefined
      ? {}
      : {
          eventCursorV2: eventCursorV2Of({
            domainEvents: input.domainEvents,
            sessions: input.relatedSessions,
            sessionEvents: scopedSessionEvents,
          }),
        }),
    generatedAt: now,
    overview: overviewOf({
      task: input.task,
      conclusion,
      model: dominantModelOf(input.usageByModel ?? []),
      originSessionId: input.originSessionId ?? null,
    }),
    plan: {
      steps: input.steps.map(stepOf),
      approvals: approvalsOf(input.domainEvents),
      planVersion: input.task.planVersion,
      checkpoints: input.checkpoints.map((checkpoint) => ({
        id: checkpoint.id,
        runId: checkpoint.runId,
        stepId: checkpoint.stepId,
        cursor: checkpoint.cursor,
        planVersion: checkpoint.planVersion,
        note: checkpoint.note,
        createdAt: checkpoint.createdAt,
      })),
    },
    activity,
    logs: {
      audits,
      rawLogPath: lastRawLogPath,
      truncated: audits.some((audit) => audit.truncated === true),
    },
    verification: {
      results: input.verifierResults.map((result) => ({
        id: result.id,
        stepId: result.stepId,
        verifierType: result.verifierType,
        status: result.status,
        evidence: result.evidence,
        createdAt: result.createdAt,
      })),
      retries: input.retries.map(retryOf),
      completionProposal: conclusion,
      counts: countVerifierStatuses(input.verifierResults),
    },
    usage: {
      tokens,
      costUsd,
      costMark,
      mark: worstMark(tokens.mark, costMark),
      budgetContext: budgetContextOf(input.guardrail ?? null),
    },
    extras: {
      runs: input.runs.map((run) => ({
        runId: run.id,
        stepId: run.stepId,
        attempt: run.attempt,
        status: run.status,
        startedAt: run.startedAt,
        endedAt: run.endedAt,
        error: run.error,
      })),
      checkpoints: input.checkpoints.map((checkpoint) => ({
        id: checkpoint.id,
        runId: checkpoint.runId,
        stepId: checkpoint.stepId,
        cursor: checkpoint.cursor,
        planVersion: checkpoint.planVersion,
        note: checkpoint.note,
        createdAt: checkpoint.createdAt,
      })),
      degradations: input.degradations.map((degradation) => ({
        id: degradation.id,
        runId: degradation.runId,
        fromProvider: degradation.fromProvider,
        fromModel: degradation.fromModel,
        toProvider: degradation.toProvider,
        toModel: degradation.toModel,
        reasonCode: degradation.reasonCode,
        note: degradation.note,
        createdAt: degradation.createdAt,
      })),
      questions: input.questions.map((question) =>
        questionViewOf(question, {
          now,
          taskTitle: input.task.title,
          taskVersion: input.task.taskVersion,
        }),
      ),
      activityLimit,
      activityTruncated,
      domainEventTotal,
      auditLimit,
    },
    reconcile: {
      candidates: (input.reconcileCandidates ?? []).map((candidate) => ({ ...candidate })),
    },
  }
}

/** 批准 / 修订时间线（只取「改变了有效计划/契约/授权」的领域事件）。 */
export function approvalsOf(events: readonly DomainEventRecord[]): ApprovalEvent[] {
  const approvals: ApprovalEvent[] = []
  for (const event of events) {
    const payload = asRecord(event.payload)
    const base = {
      at: event.createdAt,
      ref: `domain:${event.id}`,
    }
    switch (event.type) {
      case 'plan.approved':
        approvals.push({
          ...base,
          kind: 'PLAN_APPROVED',
          planVersion: numberOf(payload, 'approved_plan_version'),
          contractVersion: numberOf(payload, 'approved_contract_version'),
          by: textOf(payload, 'approved_by'),
          reason: null,
          summary: `计划 v${String(numberOf(payload, 'approved_plan_version') ?? '?')} 已批准（执行门打开）`,
        })
        break
      case 'plan.revised':
        approvals.push({
          ...base,
          kind: 'PLAN_REVISED',
          planVersion: numberOf(payload, 'result_plan_version'),
          contractVersion: null,
          by: null,
          reason: textOf(payload, 'reason'),
          summary: `计划 v${String(numberOf(payload, 'base_plan_version') ?? '?')} → v${String(numberOf(payload, 'result_plan_version') ?? '?')}：${String(textOf(payload, 'reason') ?? '')}`,
        })
        break
      case 'plan.replan_requested':
        approvals.push({
          ...base,
          kind: 'PLAN_REPLAN_REQUESTED',
          planVersion: numberOf(payload, 'result_plan_version'),
          contractVersion: null,
          by: null,
          reason: textOf(payload, 'reason'),
          summary: `请求重新规划：${String(textOf(payload, 'reason') ?? '')}`,
        })
        break
      case 'contract.revised':
        approvals.push({
          ...base,
          kind: 'CONTRACT_REVISED',
          planVersion: null,
          contractVersion: numberOf(payload, 'to'),
          by: null,
          reason: textOf(payload, 'reason'),
          summary: `契约 v${String(numberOf(payload, 'from') ?? '?')} → v${String(numberOf(payload, 'to') ?? '?')}`,
        })
        break
      case 'policy.applied':
        approvals.push({
          ...base,
          kind: 'POLICY_APPLIED',
          planVersion: null,
          contractVersion: null,
          by: null,
          reason: null,
          summary: `策略已应用（快照 ${String(payload?.['policy_snapshot_id'] ?? '?')}）`,
        })
        break
      case 'authorization.granted':
        approvals.push({
          ...base,
          kind: 'AUTHORIZATION_GRANTED',
          planVersion: null,
          contractVersion: null,
          by: null,
          reason: null,
          summary: `已授权：${String(payload?.['tool'] ?? '?')} ${String(payload?.['action'] ?? '')}`,
        })
        break
      case 'authorization.revoked':
        approvals.push({
          ...base,
          kind: 'AUTHORIZATION_REVOKED',
          planVersion: null,
          contractVersion: null,
          by: null,
          reason: null,
          summary: `授权已撤销：${String(payload?.['tool'] ?? '?')}`,
        })
        break
      default:
        break
    }
  }
  return approvals
}

/** 统一游标：领域事件最大 id + 会话业务事件最大 seq（两者都不可能回退）。 */
export function eventCursorOf(
  domainEvents: readonly { id: number }[],
  sessionEvents: readonly { seq: number }[],
): string {
  const maxDomain = domainEvents.reduce((max, event) => (event.id > max ? event.id : max), 0)
  const maxSession = sessionEvents.reduce((max, event) => (event.seq > max ? event.seq : max), 0)
  return `${maxDomain}:${maxSession}`
}

/** 游标比较：右侧不比左侧新 → `stale`（客户端据此丢弃旧水位响应）。 */
export function compareEventCursor(left: string, right: string): -1 | 0 | 1 {
  const parse = (cursor: string): [number, number] => {
    const [domain, session] = cursor.split(':')
    const a = Number(domain)
    const b = Number(session)
    return [Number.isFinite(a) ? a : 0, Number.isFinite(b) ? b : 0]
  }
  const [leftDomain, leftSession] = parse(left)
  const [rightDomain, rightSession] = parse(right)
  if (leftDomain !== rightDomain) return leftDomain < rightDomain ? -1 : 1
  if (leftSession !== rightSession) return leftSession < rightSession ? -1 : 1
  return 0
}

// ───────────────────────── 读取（DB seam；集成者一行接线） ─────────────────────────

export type TaskPageReadResult =
  | { ok: true; page: TaskPageResponse }
  | { ok: false; code: string; message: string; taskId?: string }

export interface ReadTaskPageInput {
  store: EngineStore
  taskId?: string
  now?: number
  /** 覆盖会话业务事件来源（单测直接注入；缺省按任务会话从库倒读）。 */
  sessionEvents?: readonly TaskActivityEvent[]
  /** 覆盖会话归属（缺省按决策记录 / 账本推断）。 */
  originSessionId?: string | null
  activityLimit?: number
  auditLimit?: number
}

/**
 * `bus/taskPage` 的唯一读取实现（错误码原样给 `RemoteError` 用）。
 *
 * 查询纪律：所有段来自**同一次调用**的同步读；`eventCursor` 取「读到的最大游标」，
 * 所以同一 taskId 在同一时刻的两份响应必然同水位（单测直接断言）。
 * 会话日志按块**倒读**（只读到够 `activityLimit` 条业务事件为止），长会话不会整份进内存。
 */
export function readTaskPage(input: ReadTaskPageInput): TaskPageReadResult {
  const taskId = input.taskId
  if (typeof taskId !== 'string' || taskId.length === 0) {
    return { ok: false, code: 'bus/invalid-args', message: 'bus/taskPage: taskId 必须是非空字符串' }
  }
  const store = input.store
  const task = getTaskRecord(store, taskId)
  if (task === undefined) {
    return { ok: false, code: 'bus/task-not-found', message: `bus/taskPage: 任务不存在 ${taskId}`, taskId }
  }
  const now = input.now ?? Date.now()
  const activityLimit = input.activityLimit ?? TASK_PAGE_ACTIVITY_LIMIT
  const auditLimit = input.auditLimit ?? TASK_PAGE_AUDIT_LIMIT

  const originSessionId = input.originSessionId ?? resolveOriginSession(store, taskId)
  const relatedSessions = relatedTaskSessionsOf(store, taskId)
  const domainRead = readLatestDomainEvents(store, taskId, Math.max(activityLimit, 1))
  const sessionEvents = input.sessionEvents ?? relatedSessions.flatMap((sessionId) =>
    readLatestBusinessEvents(store, sessionId, activityLimit).map((event) => ({ ...event, sessionId })))
  const guardrailVersion = task.guardrailConfigVersion
  const guardrail = guardrailVersion === null
    ? latestGuardrailConfigRecord(store) ?? null
    : getGuardrailConfigRecord(store, guardrailVersion) ?? latestGuardrailConfigRecord(store) ?? null
  const reconcileCandidates = readReconcileCandidates(store, taskId, relatedSessions)

  const page = buildTaskPage({
    task,
    steps: listStepRecords(store, taskId),
    runs: listRunRecords(store, { taskId }),
    verifierResults: listVerifierResultRecords(store, { taskId }),
    retries: listFailureRecords(store, { taskId }),
    // 完成提议按「任务当前契约版本」取（领域层同口径）：跨契约版本的旧提议不是本任务的结论。
    completionProposal: latestCompletionProposalRecord(store, taskId, task.contractVersion) ?? null,
    degradations: listDegradationLogRecords(store, { taskId }),
    usageTotals: sumUsageByTaskRecord(store, taskId),
    usageByModel: sumUsageByTaskModelRecords(store, taskId),
    costSignal: latestCostSignalOf(sessionEvents, taskId),
    guardrail,
    // 排障要「最新优先」：先取最新 N 行，再回时间正序（与 taskDetail 同口径）。
    audits: listAuditRecords(store, { taskId, limit: auditLimit, order: 'desc' }).reverse(),
    questions: listQuestionRecords(store, { taskId }),
    checkpoints: listCheckpointRecords(store, { taskId }),
    domainEvents: domainRead.events,
    sessionEvents,
    originSessionId,
    relatedSessions,
    domainEventTotal: domainRead.total,
    reconcileCandidates,
    now,
    activityLimit,
    auditLimit,
  })
  return { ok: true, page }
}

export function readReconcileCandidates(
  store: EngineStore,
  taskId: string,
  relatedSessions: readonly string[],
): TaskPageReconcileCandidate[] {
  const candidates: TaskPageReconcileCandidate[] = []
  const sessions = relatedSessions.filter((sessionId) => typeof sessionId === 'string' && sessionId.length > 0)
  const placeholders = sessions.map(() => '?').join(', ')
  const rows = store.db
    .prepare(
      `SELECT id, name, status, run_id, created_at FROM tool_calls
        WHERE status = 'UNKNOWN'
          AND (task_id = ?${sessions.length === 0 ? '' : ` OR (task_id IS NULL AND session_id IN (${placeholders}))`})
        ORDER BY created_at DESC LIMIT 20`,
    )
    .all(taskId, ...sessions) as Array<{ id?: string; name?: string; status?: string; run_id?: string | null; created_at?: number }>
  for (const row of rows) {
    if (typeof row.id !== 'string' || row.id.length === 0) continue
    candidates.push({
      targetId: row.id,
      kind: 'MCP',
      label: String(row.name ?? ''),
      status: String(row.status ?? 'UNKNOWN'),
      stepId: null,
      createdAt: Number(row.created_at ?? 0),
    })
  }
  const intents = store.db
    .prepare(
      `SELECT id, operation, status, step_id, created_at FROM side_effect_intents
        WHERE task_id = ? AND status IN ('INTENDED', 'SENT', 'UNKNOWN')
        ORDER BY created_at DESC LIMIT 20`,
    )
    .all(taskId) as Array<{ id?: string; operation?: string; status?: string; step_id?: string | null; created_at?: number }>
  for (const row of intents) {
    if (typeof row.id !== 'string' || row.id.length === 0) continue
    candidates.push({
      targetId: row.id,
      kind: 'DELEGATE',
      label: String(row.operation ?? 'delegate'),
      status: String(row.status ?? 'UNKNOWN'),
      stepId: typeof row.step_id === 'string' && row.step_id.length > 0 ? row.step_id : null,
      createdAt: Number(row.created_at ?? 0),
    })
  }
  return candidates.sort((left, right) => right.createdAt - left.createdAt).slice(0, 20)
}

/**
 * 任务统一事件水位（契约 §2）：`<领域事件最大 id>:<按任务过滤的会话业务事件最大 seq>`。
 *
 * 与 `readTaskPage` 的 `eventCursor` **完全同口径**——`bus/taskPage` 与 `bus/taskFiles`
 * 必须返回同形水位字符串，否则全页顶部与文件段会出现两种游标（集成接线取舍 4 的定案：
 * 统一为本函数，task-files 不再用「仅领域最大 id」的旧口径）。
 */
export function taskEventCursor(store: EngineStore, taskId: string): string {
  const domainRow = store.db.prepare('SELECT MAX(id) AS id FROM task_domain_events WHERE task_id = ?').get(taskId) as
    | { id: number | null }
    | undefined
  const domainMax = domainRow?.id ?? 0
  const originSessionId = resolveOriginSession(store, taskId)
  if (originSessionId === null) return `${domainMax}:0`
  const sessionEvents = readLatestBusinessEvents(store, originSessionId, TASK_PAGE_ACTIVITY_LIMIT)
  const sessionMax = sessionEvents
    .filter((event) => sessionEventInScope(event, taskId))
    .reduce((max, event) => (event.seq > max ? event.seq : max), 0)
  return `${domainMax}:${sessionMax}`
}

/**
 * 任务所属会话解析的观察口（可选）。
 *
 * 事件流在**多个会话**都出现同一个 task_id 时（同一任务被跨会话引用 / 旧误投的残留），
 * 解析器保守取最早一条并继续；调用方可用 `onAmbiguous` 留一行诊断，便于事后排障。
 */
export interface SessionResolutionOptions {
  onAmbiguous?: (taskId: string, candidates: readonly string[]) => void
}

export function resolveOriginSession(
  store: EngineStore,
  taskId: string,
  options: SessionResolutionOptions = {},
): string | null {
  for (const decision of listAgentDecisionRecords(store, { taskId, limit: 50, order: 'desc' })) {
    if (decision.sessionId !== null && decision.sessionId.length > 0) return decision.sessionId
  }
  const eventCandidates = listTaskEventSessionCandidates(store, taskId, BUS_EVENT_RECORD_TYPE)
  if (eventCandidates.length > 0) {
    if (eventCandidates.length > 1) options.onAmbiguous?.(taskId, eventCandidates)
    return eventCandidates[0] ?? null
  }
  for (const entry of listUsageLedgerRecords(store, { taskId, limit: 50 })) {
    if (entry.sessionId !== null && entry.sessionId.length > 0) return entry.sessionId
  }
  return null
}

/** 跨 Session 相关主题上限（冻结契约 §3.4：上限 20）。 */
export const TASK_PAGE_RELATED_SESSION_LIMIT = 20

/**
 * 任务全页的**跨 Session 相关集合**（冻结契约 §3.4）。
 *
 * 顺序：origin（决策 / 事件流推断）→ 事件流出现过的 Session → task_claims →
 * schedule_occurrences（route / executed）→ usage_ledger。去重后最多 20 个；
 * 历史日志不搬迁，任务页只是**聚合读取**。
 */
export function relatedTaskSessionsOf(store: EngineStore, taskId: string): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()
  const push = (sessionId: string | null | undefined): void => {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || seen.has(sessionId)) return
    if (ordered.length >= TASK_PAGE_RELATED_SESSION_LIMIT) return
    seen.add(sessionId)
    ordered.push(sessionId)
  }
  push(resolveOriginSession(store, taskId))
  for (const sessionId of listTaskEventSessionCandidates(store, taskId, BUS_EVENT_RECORD_TYPE)) push(sessionId)
  for (const sessionId of listTaskClaimSessionIds(store, taskId)) push(sessionId)
  const occurrences = store.db
    .prepare(
      `SELECT route_session_id AS route_session_id, executed_session_id AS executed_session_id
         FROM schedule_occurrences WHERE task_id = ? ORDER BY requested_at, occurrence_key`,
    )
    .all(taskId) as Array<{ route_session_id: string | null; executed_session_id: string | null }>
  for (const occurrence of occurrences) {
    push(occurrence.executed_session_id)
    push(occurrence.route_session_id)
  }
  const usage = store.db
    .prepare(
      `SELECT DISTINCT session_id FROM usage_ledger
        WHERE task_id = ? AND session_id IS NOT NULL ORDER BY session_id`,
    )
    .all(taskId) as Array<{ session_id: string | null }>
  for (const row of usage) push(row.session_id)
  return ordered
}

/**
 * `eventCursorV2`：领域最大 id + 每个相关 Session 的事件 seq。
 *
 * `sessions` 必须包含**所有**相关 Session（没有事件的按 0 返回）——客户端因此能分辨
 * 「已知 Session 没有新事件」与「出现了一个 cursor 里没有的新 Session」，
 * 后者触发全量重同步（冻结契约 §3.4）。
 */
export function eventCursorV2Of(input: {
  domainEvents: readonly { id: number }[]
  sessions: readonly string[]
  sessionEvents?: readonly TaskActivityEvent[]
}): EventCursorV2 {
  const domainMax = input.domainEvents.reduce((max, event) => (event.id > max ? event.id : max), 0)
  const perSession = new Map<string, number>()
  for (const sessionId of input.sessions) perSession.set(sessionId, 0)
  for (const event of input.sessionEvents ?? []) {
    // TaskActivityEvent 的 seq 是会话坐标，但没有 session 归属；调用方传入时必须先
    // 把 sessionId 绑在事件上（readTaskPage 的跨 Session 读取会做这一层）。
    const sessionId = (event as TaskActivityEvent & { sessionId?: string }).sessionId
    if (sessionId === undefined) continue
    const current = perSession.get(sessionId) ?? 0
    if (event.seq > current) perSession.set(sessionId, event.seq)
  }
  return {
    domainMax,
    sessions: [...perSession.entries()].map(([sessionId, eventSeq]) => ({ sessionId, eventSeq })),
  }
}

/**
 * 最近 N 条领域事件（**尾部窗口**；读模型的显示与游标都以最新端为准）。
 *
 * SQL 归 persistence（权威数据层的唯一拥有者）：这里只调 `listDomainEventTailRecords`，
 * 不自己拼 SELECT，也不自己解 JSON 列——否则同一张表会长出第二套解码纪律。
 */
function readLatestDomainEvents(
  store: EngineStore,
  taskId: string,
  limit: number,
): { events: DomainEventRecord[]; total: number } {
  return listDomainEventTailRecords(store, taskId, limit)
}

/** 会话日志 → 任务业务事件（`plugin:personal/bus-event` 且类型在词表内）。 */
function businessEventOf(event: SessionEvent): TaskActivityEvent | null {
  const record = pluginRecordOf(event)
  if (record === undefined || record.type !== BUS_EVENT_RECORD_TYPE) return null
  const data = asRecord(record.data)
  const type = typeof data?.['type'] === 'string' ? data['type'] : ''
  if (!(BUSINESS_EVENT_TYPES as readonly string[]).includes(type)) return null
  const payload = asRecord(data?.['payload'])
  if (payload === null) return null
  return { type, seq: record.seq, time: record.time, payload }
}

/**
 * 最近 N 条业务事件（按 session 日志**倒读**，读到够数即停）。
 *
 * 返回正序；`seq` 保留 session 坐标（会话内连续），与领域事件 id 不同源。
 */
export function readLatestBusinessEvents(
  store: EngineStore,
  sessionId: string,
  want: number,
): TaskActivityEvent[] {
  const row = store.sessionRow(sessionId)
  if (row === undefined) return []
  let end = row.nextSeq
  const collected: TaskActivityEvent[] = []
  while (end > 0 && collected.length < want) {
    const start = Math.max(0, end - SESSION_READ_CHUNK)
    const events = store.readEvents(sessionId, start, end - start)
    for (let index = events.length - 1; index >= 0 && collected.length < want; index -= 1) {
      const projected = businessEventOf(events[index] as SessionEvent)
      if (projected !== null) collected.push(projected)
    }
    end = start
  }
  collected.reverse()
  return collected
}

/** 最新一条该任务的成本快照（会话业务事件里 COST_UPDATE;金额缺失时 null + unavailable）。 */
export function latestCostSignalOf(
  events: readonly TaskActivityEvent[],
  taskId: string,
): { costUsd: number | null; mark: TaskPageMark } | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event === undefined || event.type !== 'COST_UPDATE') continue
    if (event.payload['task_id'] !== taskId) continue
    const confidence = event.payload['cost_confidence']
    const mark: TaskPageMark = confidence === 'exact' || confidence === 'estimated' || confidence === 'unavailable'
      ? confidence
      : 'unavailable'
    const cost = event.payload['est_cost']
    return { costUsd: typeof cost === 'number' && Number.isFinite(cost) ? cost : null, mark }
  }
  return null
}
