import { createHash } from 'node:crypto'
import { DomainError } from './errors.ts'
import {
  canonicalJsonText,
  normalizeVerifierDeclaration,
  type CommandVerifierDeclaration,
} from './verifier-declarations.ts'


// ───────────────────────── 状态词表与状态边 ─────────────────────────

export const COMPENSATION_STATUSES = [
  'DECLARED',
  'INITIATED',
  'EXECUTED',
  'VERIFIED',
  'RESTORED',
  'FAILED',
] as const
export type CompensationStatus = (typeof COMPENSATION_STATUSES)[number]

/**
 * 合法状态边。
 *
 * - `INITIATED → INITIATED`：**执行重试尝试**（只在「能证明上一轮没执行」时由运行时写）；
 * - `EXECUTED → EXECUTED`：**验证重试尝试**（验证器异常 / 授权拒绝时保留 EXECUTED，
 *   绝不因为「重试验证」而把补偿命令再跑一遍）；
 * - `FAILED → DECLARED`：**人工重置**（契约要求失败转人工；人明确选择重来才允许，自动路径禁用）；
 * - `VERIFIED` 没有到 `FAILED` 的边：验证已通过之后不存在「补偿失败」的新事实。
 */
export const COMPENSATION_TRANSITIONS: Readonly<Record<CompensationStatus, readonly CompensationStatus[]>> = {
  DECLARED: ['INITIATED', 'FAILED'],
  INITIATED: ['INITIATED', 'EXECUTED', 'FAILED'],
  EXECUTED: ['EXECUTED', 'VERIFIED', 'FAILED'],
  VERIFIED: ['RESTORED'],
  RESTORED: [],
  FAILED: ['DECLARED'],
}

/** 只有人工显式重试才允许的边（自动路径必须拒绝）。 */
export const COMPENSATION_MANUAL_RESET_TARGETS: readonly CompensationStatus[] = ['DECLARED']

export function readCompensationStatus(raw: unknown): CompensationStatus {
  const normalized = String(raw ?? '').toUpperCase()
  if (!(COMPENSATION_STATUSES as readonly string[]).includes(normalized)) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `补偿状态取值 ${JSON.stringify(raw)} 不在 ${COMPENSATION_STATUSES.join(' / ')} 内`,
    )
  }
  return normalized as CompensationStatus
}

export function isCompensationStatus(raw: unknown): raw is CompensationStatus {
  return typeof raw === 'string' && (COMPENSATION_STATUSES as readonly string[]).includes(raw.toUpperCase())
}

/**
 * 状态边校验（纯）。
 *
 * `manualReset` 只由运行时的 `retryFailed` 分支传 true——`FAILED → DECLARED` 是「人工决定重来」，
 * 不是自动恢复路径。自动流程传 false 时这条边直接拒绝。
 */
export function assertCompensationTransition(
  from: CompensationStatus,
  to: CompensationStatus,
  options: { manualReset?: boolean } = {},
): void {
  if (from === to) {
    if (from !== 'INITIATED' && from !== 'EXECUTED') {
      throw new DomainError(
        'EXIT_ILLEGAL_TRANSITION',
        `补偿状态不能重复写 ${from}：只有 INITIATED（执行重试）/ EXECUTED（验证重试）允许同状态新边`,
      )
    }
    return
  }
  const allowed = COMPENSATION_TRANSITIONS[from]
  if (!allowed.includes(to)) {
    throw new DomainError(
      'EXIT_ILLEGAL_TRANSITION',
      `补偿非法转移 ${from} → ${to}；白名单允许：${allowed.length === 0 ? '（终态，无出边）' : allowed.join(' / ')}`,
    )
  }
  if (COMPENSATION_MANUAL_RESET_TARGETS.includes(to) && options.manualReset !== true) {
    throw new DomainError(
      'EXIT_ILLEGAL_TRANSITION',
      `补偿 ${from} → ${to} 只允许人工显式重试（retryFailed）：自动路径不得把失败洗成已声明`,
    )
  }
}

/** 给模型面 / 网页卡片的状态文案：**只有 RESTORED 能说「已恢复原状」**。 */
export function describeCompensationStatus(status: CompensationStatus): string {
  switch (status) {
    case 'DECLARED':
      return '已声明（尚未发起补偿）'
    case 'INITIATED':
      return '已发起补偿（尚未恢复原状）'
    case 'EXECUTED':
      return '补偿命令已执行（尚未验证，未恢复原状）'
    case 'VERIFIED':
      return '补偿结果已验证（尚未标记恢复）'
    case 'RESTORED':
      return '已恢复原状'
    case 'FAILED':
      return '补偿失败（未恢复原状，需人工处理）'
  }
}

// ───────────────────────── 失败分类 ─────────────────────────

export const COMPENSATION_FAILURE_KINDS = [
  'execution_failed',
  'execution_nonzero',
  'execution_interrupted',
  'execution_unknown',
  'authorization_required',
  'blocked',
  'verification_failed',
  'verification_error',
  'verification_not_run',
  'internal_error',
] as const
export type CompensationFailureKind = (typeof COMPENSATION_FAILURE_KINDS)[number]

export function describeCompensationFailure(kind: CompensationFailureKind | null): string | null {
  if (kind === null) return null
  switch (kind) {
    case 'execution_failed':
      return '补偿命令未能启动'
    case 'execution_nonzero':
      return '补偿命令非零退出'
    case 'execution_interrupted':
      return '补偿命令被中断（结果不完整）'
    case 'execution_unknown':
      return '补偿执行结果未知（不自动重放）'
    case 'authorization_required':
      return '补偿需要用户授权'
    case 'blocked':
      return '补偿被确定性拒绝'
    case 'verification_failed':
      return '补偿验证未通过'
    case 'verification_error':
      return '补偿验证器自身异常'
    case 'verification_not_run':
      return '补偿验证未运行'
    case 'internal_error':
      return '补偿内部错误'
  }
}

/** 「在等什么」：授权 / 确定性拒绝 / 验证器异常 / 执行结果未知。 */
export const COMPENSATION_AWAITING = ['authorization', 'blocked', 'verification', 'unknown'] as const
export type CompensationAwaiting = (typeof COMPENSATION_AWAITING)[number]

// ───────────────────────── 声明解析 ─────────────────────────

/**
 * 补偿声明的规范化形状（契约 §6 的「命令/操作」落在 run_command 沙箱里）：
 *
 * ```json
 * {
 *   "action": { "tool": "run_command", "command": ["sh", "-c", "rm -f out.txt"] },
 *   "verification": { "command": ["sh", "-c", "test ! -e out.txt"], "expected_exit_code": 0 },
 *   "compensation": { "...": "引擎维护的状态镜像（可选；本 Lane 不写）" }
 * }
 * ```
 *
 * 为什么 `verification` 是**必填**：契约要求「验证通过才可标 VERIFIED→RESTORED」。
 * 没有验证的补偿最多停在 INITIATED/EXECUTED，不允许被当成「已恢复」，所以直接判声明无效
 * （fail-closed：不执行一个无法验收的补偿）。
 */
export interface NormalizedCompensatingAction {
  action: {
    tool: 'run_command'
    command: string[]
    /** 可选：与 run_command 的沙箱超时同口径；省略 = 执行器默认。 */
    timeoutMs?: number
  }
  verification: CommandVerifierDeclaration
  /** 原样保留声明对象（写回 step 时不能丢未知字段）。 */
  raw: Record<string, unknown>
  /** 声明里可能存在的状态镜像（本 Lane 不写；只做交叉核对用）。 */
  embeddedStatus: CompensationStatus | null
}

export type CompensationParseResult =
  | { ok: true; declaration: NormalizedCompensatingAction; declarationHash: string }
  | { ok: false; code: 'missing' | 'invalid'; reason: string }

function invalid(message: string): never {
  throw new DomainError('EXIT_INVALID_COMMAND', message)
}

function requireObject(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid(`${what} 必须是对象`)
  return value as Record<string, unknown>
}

function requireCommandArray(value: unknown, what: string): string[] {
  if (!Array.isArray(value) || value.length === 0) invalid(`${what} 必须是非空字符串数组（argv，不经 shell）`)
  return value.map((item, index) => {
    if (typeof item !== 'string' || item.length === 0) invalid(`${what}[${index}] 必须是非空字符串`)
    return item
  })
}

function optionalPositiveInteger(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) invalid(`${what} 必须是正整数`)
  return value
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * 解析并规范化 `step.compensating_action`。不抛异常：返回结构化的「缺声明 / 声明非法」，
 * 让运行时能在**不执行任何命令**的情况下把原因如实报给用户（并保持步骤状态不变）。
 */
export function normalizeCompensatingAction(value: unknown): CompensationParseResult {
  if (value === undefined || value === null) {
    return { ok: false, code: 'missing', reason: '步骤没有声明 compensating_action：没有可执行的补偿动作' }
  }
  let record: Record<string, unknown>
  try {
    record = requireObject(value, 'compensating_action')
  } catch (error) {
    return { ok: false, code: 'invalid', reason: errorText(error) }
  }

  try {
    const actionRaw = requireObject(record.action, 'compensating_action.action')
    const toolRaw = actionRaw.tool
    if (toolRaw !== undefined && toolRaw !== null && String(toolRaw) !== 'run_command') {
      invalid(`compensating_action.action.tool 只支持 run_command，收到 ${JSON.stringify(toolRaw)}`)
    }
    // `argv` 是给「已经按旧写法声明」的调用方的同义字段；语义与 command 完全相同。
    const command = requireCommandArray(actionRaw.command ?? actionRaw.argv, 'compensating_action.action.command')
    if (actionRaw.cwd !== undefined && actionRaw.cwd !== null) {
      invalid('compensating_action.action.cwd 不支持：补偿命令固定在本任务工作区执行（防止声明把命令挪到边界外）')
    }
    const actionTimeout = optionalPositiveInteger(
      actionRaw.timeout_ms,
      'compensating_action.action.timeout_ms',
    )

    const verificationRaw = requireObject(record.verification, 'compensating_action.verification')
    const verifierType = verificationRaw.type
    if (verifierType !== undefined && verifierType !== null && String(verifierType).toUpperCase() !== 'COMMAND') {
      invalid(
        `compensating_action.verification.type 只支持 COMMAND（可执行的等价验证），收到 ${JSON.stringify(verifierType)}`,
      )
    }
    const verification = normalizeVerifierDeclaration({
      type: 'COMMAND',
      command: requireCommandArray(verificationRaw.command, 'compensating_action.verification.command'),
      ...(verificationRaw.expected_exit_code === undefined
        ? {}
        : { expected_exit_code: verificationRaw.expected_exit_code }),
      ...(verificationRaw.timeout_ms === undefined ? {} : { timeout_ms: verificationRaw.timeout_ms }),
      ...(verificationRaw.version === undefined ? {} : { version: verificationRaw.version }),
    }) as CommandVerifierDeclaration

    const embedded = record.compensation
    const embeddedStatus =
      embedded !== null && typeof embedded === 'object' && !Array.isArray(embedded)
        && isCompensationStatus((embedded as Record<string, unknown>).status)
        ? String((embedded as Record<string, unknown>).status).toUpperCase() as CompensationStatus
        : null

    const declaration: NormalizedCompensatingAction = {
      action: {
        tool: 'run_command',
        command,
        ...(actionTimeout === undefined ? {} : { timeoutMs: actionTimeout }),
      },
      verification,
      raw: record,
      embeddedStatus,
    }
    /**
     * 哈希只覆盖**语义字段**（action / verification），不含 `compensation` 状态镜像与未知扩展键。
     * 这样：改补偿动作或验证器 → 旧证据失效（安全方向）；只改展示性字段 → 不误伤历史证据。
     */
    const declarationHash = sha256Hex(canonicalJsonText({
      action: {
        tool: 'run_command',
        command,
        ...(actionTimeout === undefined ? {} : { timeout_ms: actionTimeout }),
      },
      verification: {
        command: verification.command,
        expected_exit_code: verification.expected_exit_code,
        timeout_ms: verification.timeout_ms,
        version: verification.version,
      },
    }))
    return { ok: true, declaration, declarationHash }
  } catch (error) {
    return { ok: false, code: 'invalid', reason: errorText(error) }
  }
}

// ───────────────────────── 证据边（audit_records 投影） ─────────────────────────

/** 执行证据（一次真实沙箱执行的结果；来自**真实执行审计行**，不是状态边）。 */
export interface CompensationExecutionAudit {
  auditId: string
  toolCallId: string | null
  /** 沙箱判决：EXECUTED / BLOCKED / NEED_AUTH / FAILED（库内字符串原样）。 */
  verdict: string
  exitCode: number | null
  signal: string | null
  startedAt: number
}

/** 一次执行的归一证据（写进状态边 / 返回给调用方）。 */
export interface CompensationExecutionEvidence {
  toolCallId: string | null
  auditId: string | null
  sandboxStatus: 'EXECUTED' | 'BLOCKED' | 'NEED_AUTH' | 'UNKNOWN'
  exitCode: number | null
  signal: string | null
  durationMs: number | null
  authorizationId: string | null
  action: string | null
  rawLogPath: string | null
}

/** 验证证据（COMMAND 验证器的 VerifierOutcome 摘要）。 */
export interface CompensationVerificationEvidence {
  status: 'PASS' | 'FAIL' | 'ERROR' | 'NOT_RUN' | 'PENDING_HUMAN'
  verifierVersion: string
  evidence: Record<string, unknown>
  auditId: string | null
}

/**
 * 一条状态边（落在 `audit_records`：`decision_path=compensation`、`rule=compensation:<STATUS>`、
 * `stdout` = 本对象的 JSON）。追加式：不改旧行，只追加新边。
 */
export interface CompensationEdge {
  version: 1
  stepId: string
  status: CompensationStatus
  /** 同一 (task, step, declaration) 内单调递增；重试 = 新 sequence。 */
  sequence: number
  attempt: number
  at: number
  declarationHash: string
  restored: boolean
  execution: CompensationExecutionEvidence | null
  verification: CompensationVerificationEvidence | null
  failureKind: CompensationFailureKind | null
  awaiting: CompensationAwaiting | null
  reason: string | null
  toolCallId: string | null
  auditId: string | null
  /** 人工重置：被重置的 FAILED 边 sequence / 批准人 / 说明（自动路径为 null）。 */
  resetOf: number | null
  resetBy: string | null
  resetNote: string | null
}

export function serializeCompensationEdge(edge: CompensationEdge): Record<string, unknown> {
  return {
    version: 1,
    step_id: edge.stepId,
    status: edge.status,
    sequence: edge.sequence,
    attempt: edge.attempt,
    at: edge.at,
    declaration_hash: edge.declarationHash,
    restored: edge.restored,
    execution: edge.execution === null
      ? null
      : {
          tool_call_id: edge.execution.toolCallId,
          audit_id: edge.execution.auditId,
          sandbox_status: edge.execution.sandboxStatus,
          exit_code: edge.execution.exitCode,
          signal: edge.execution.signal,
          duration_ms: edge.execution.durationMs,
          authorization_id: edge.execution.authorizationId,
          action: edge.execution.action,
          raw_log_path: edge.execution.rawLogPath,
        },
    verification: edge.verification === null
      ? null
      : {
          status: edge.verification.status,
          verifier_version: edge.verification.verifierVersion,
          evidence: edge.verification.evidence,
          audit_id: edge.verification.auditId,
        },
    failure_kind: edge.failureKind,
    awaiting: edge.awaiting,
    reason: edge.reason,
    tool_call_id: edge.toolCallId,
    audit_id: edge.auditId,
    reset_of: edge.resetOf,
    reset_by: edge.resetBy,
    reset_note: edge.resetNote,
  }
}

/** 最小审计行形状（避免领域层依赖 persistence 的行类型；运行时做适配）。 */
export interface CompensationAuditRowLike {
  id: string
  decisionPath: string
  rule: string | null
  verdict: string
  stdout: string | null
  stderr: string | null
  exitCode: number | null
  toolCallId: string | null
  startedAt: number
  createdAt: number
  unsupportedLimits?: readonly string[] | null
}

export const COMPENSATION_DECISION_PATH = 'compensation'
export const COMPENSATION_RULE_PREFIX = 'compensation:'
export const COMPENSATION_TOOL_NAME = 'compensation_command'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 状态边的规则名（写审计行 / 解析时共用一份，防两处漂移）。 */
export function compensationRuleOf(status: CompensationStatus): string {
  return `${COMPENSATION_RULE_PREFIX}${status}`
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value === null || typeof value !== 'object' || Array.isArray(value)
    ? null
    : value as Record<string, unknown>
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 从审计行解析状态边；不是状态边（真实执行行 / 其它 decision_path）返回 null。 */
export function parseCompensationEdge(row: CompensationAuditRowLike): CompensationEdge | null {
  if (row.decisionPath !== COMPENSATION_DECISION_PATH) return null
  if (row.rule === null || !row.rule.startsWith(COMPENSATION_RULE_PREFIX)) return null
  if (row.stdout === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(row.stdout)
  } catch {
    return null
  }
  const root = asRecord(parsed)
  const payload = root === null ? null : asRecord(root.compensation)
  if (payload === null) return null
  const statusRaw = payload.status
  if (!isCompensationStatus(statusRaw)) return null
  const status = String(statusRaw).toUpperCase() as CompensationStatus
  if (row.rule !== compensationRuleOf(status)) return null

  const executionRaw = asRecord(payload.execution)
  const execution: CompensationExecutionEvidence | null = executionRaw === null
    ? null
    : {
        toolCallId: optionalString(executionRaw.tool_call_id),
        auditId: optionalString(executionRaw.audit_id),
        sandboxStatus: readSandboxStatus(executionRaw.sandbox_status),
        exitCode: optionalNumber(executionRaw.exit_code),
        signal: optionalString(executionRaw.signal),
        durationMs: optionalNumber(executionRaw.duration_ms),
        authorizationId: optionalString(executionRaw.authorization_id),
        action: optionalString(executionRaw.action),
        rawLogPath: optionalString(executionRaw.raw_log_path),
      }
  const verificationRaw = asRecord(payload.verification)
  const verification: CompensationVerificationEvidence | null = verificationRaw === null
    ? null
    : {
        status: readVerifierStatusValue(verificationRaw.status),
        verifierVersion: String(verificationRaw.verifier_version ?? ''),
        evidence: asRecord(verificationRaw.evidence) ?? {},
        auditId: optionalString(verificationRaw.audit_id),
      }
  const failureKindRaw = payload.failure_kind
  const failureKind =
    typeof failureKindRaw === 'string'
    && (COMPENSATION_FAILURE_KINDS as readonly string[]).includes(failureKindRaw)
      ? failureKindRaw as CompensationFailureKind
      : null
  const awaitingRaw = payload.awaiting
  const awaiting =
    typeof awaitingRaw === 'string' && (COMPENSATION_AWAITING as readonly string[]).includes(awaitingRaw)
      ? awaitingRaw as CompensationAwaiting
      : null

  return {
    version: 1,
    stepId: String(payload.step_id ?? ''),
    status,
    sequence: optionalNumber(payload.sequence) ?? 0,
    attempt: optionalNumber(payload.attempt) ?? 0,
    at: optionalNumber(payload.at) ?? row.startedAt,
    declarationHash: String(payload.declaration_hash ?? ''),
    restored: payload.restored === true,
    execution,
    verification,
    failureKind,
    awaiting,
    reason: optionalString(payload.reason),
    toolCallId: optionalString(payload.tool_call_id) ?? execution?.toolCallId ?? null,
    auditId: optionalString(payload.audit_id) ?? execution?.auditId ?? null,
    resetOf: optionalNumber(payload.reset_of),
    resetBy: optionalString(payload.reset_by),
    resetNote: optionalString(payload.reset_note),
  }
}

function readSandboxStatus(raw: unknown): 'EXECUTED' | 'BLOCKED' | 'NEED_AUTH' | 'UNKNOWN' {
  const value = String(raw ?? '').toUpperCase()
  return value === 'EXECUTED' || value === 'BLOCKED' || value === 'NEED_AUTH' ? value : 'UNKNOWN'
}

function readVerifierStatusValue(raw: unknown): CompensationVerificationEvidence['status'] {
  const value = String(raw ?? '').toUpperCase()
  return value === 'PASS' || value === 'FAIL' || value === 'ERROR' || value === 'NOT_RUN' || value === 'PENDING_HUMAN'
    ? value
    : 'NOT_RUN'
}

/**
 * 从审计行解析**真实执行证据**（`decision_path=compensation` 且 `rule` **不是** `compensation:*`）。
 *
 * 为什么要看 rule 前缀而不是只看 null：沙箱拒绝（NEED_AUTH / BLOCKED）的执行行会带
 * 黑名单 / 策略的 rule（如 `policy-deny`），它们仍是**不可改的执行事实**；
 * 只有 `compensation:<状态>` 才是本状态机写下的状态边。
 */
export function parseCompensationExecution(row: CompensationAuditRowLike): CompensationExecutionAudit | null {
  if (row.decisionPath !== COMPENSATION_DECISION_PATH) return null
  if (row.rule !== null && row.rule.startsWith(COMPENSATION_RULE_PREFIX)) return null
  const signal = (row.unsupportedLimits ?? [])
    .map((item) => /^runtime:signal=(.+)$/.exec(item)?.[1] ?? null)
    .find((item): item is string => item !== null) ?? null
  return {
    auditId: row.id,
    toolCallId: row.toolCallId,
    verdict: row.verdict,
    exitCode: row.exitCode,
    signal,
    startedAt: row.startedAt,
  }
}

// ───────────────────────── 状态投影 ─────────────────────────

export interface CompensationProjectionInput {
  declarationHash: string
  /** 全部状态边（可含其它声明的历史边；本函数按 declarationHash 过滤）。 */
  edges: readonly CompensationEdge[]
  /** 全部真实执行审计（同一 step；用于崩溃窗口的证据回收）。 */
  executions?: readonly CompensationExecutionAudit[]
}

export interface CompensationProjection {
  status: CompensationStatus
  restored: boolean
  executed: boolean
  verified: boolean
  /** 当前声明的有效边（按 sequence 升序）。 */
  edges: CompensationEdge[]
  lastEdge: CompensationEdge | null
  /** INITIATED 的细分：是否有可证明「没执行」的证据（授权拒绝 / 确定性拒绝）。 */
  retryable: boolean
  /** 上一轮是否「可能已执行、结果未知」（禁止自动重放）。 */
  unknown: boolean
  /** 崩溃窗口里从真实执行审计回收出的执行证据。 */
  recoveredExecution: CompensationExecutionAudit | null
  execution: CompensationExecutionEvidence | null
  verification: CompensationVerificationEvidence | null
  failureKind: CompensationFailureKind | null
  awaiting: CompensationAwaiting | null
  /** 证据链自相矛盾（非法状态边 / 重复 sequence）：运行时必须拒绝继续，不猜。 */
  integrityError: string | null
  /** step JSON 里的状态镜像（交叉核对用；本 Lane 不写）。 */
  mirrorStatus: CompensationStatus | null
}

const EMPTY_PROJECTION: Omit<CompensationProjection, 'mirrorStatus'> = {
  status: 'DECLARED',
  restored: false,
  executed: false,
  verified: false,
  edges: [],
  lastEdge: null,
  retryable: false,
  unknown: false,
  recoveredExecution: null,
  execution: null,
  verification: null,
  failureKind: null,
  awaiting: null,
  integrityError: null,
}

/**
 * 由证据投影当前补偿状态（纯函数）。
 *
 * 关键判定：
 * - 只认**当前声明哈希**的边（换声明 = 旧证据失效，回到 DECLARED）；
 * - 状态边按 sequence 升序回放并校验合法性；非法链返回 `integrityError`，不猜；
 * - `INITIATED` 时用真实执行审计回收崩溃窗口：有审计且 exit 0 → 等价 EXECUTED；
 *   有审计且非零/中断 → 等价 FAILED；**没有审计** → 结果未知（`unknown=true`，禁止自动重放）。
 */
export function compensationStateOf(input: CompensationProjectionInput): CompensationProjection {
  const edges = input.edges
    .filter((edge) => edge.declarationHash === input.declarationHash)
    .slice()
    .sort((left, right) => left.sequence - right.sequence || left.at - right.at)

  if (edges.length === 0) {
    return { ...EMPTY_PROJECTION, mirrorStatus: null }
  }

  let integrityError: string | null = null
  let previous: CompensationEdge | null = null
  let lastSequence = -1
  for (const edge of edges) {
    if (edge.sequence <= lastSequence) {
      integrityError = `补偿证据链 sequence 非单调：${edge.sequence} 出现在 ${lastSequence} 之后`
    }
    lastSequence = Math.max(lastSequence, edge.sequence)
    if (previous !== null) {
      try {
        assertCompensationTransition(previous.status, edge.status, {
          // 证据回放只校验边是否存在；人工重置的合法性由 reset 字段单独核对。
          manualReset: edge.resetOf !== null,
        })
      } catch (error) {
        integrityError = integrityError ?? errorText(error)
      }
      if (edge.status === 'DECLARED' && edge.resetOf === null) {
        integrityError = integrityError ?? '补偿证据链出现无人工依据的 FAILED → DECLARED 重置边'
      }
    }
    previous = edge
  }

  const lastEdge = edges[edges.length - 1] ?? null
  if (lastEdge === null) return { ...EMPTY_PROJECTION, mirrorStatus: null }

  const executions = input.executions ?? []
  const recoveredExecution = lastEdge.status === 'INITIATED'
    ? recoverExecution(lastEdge, executions)
    : null

  let status: CompensationStatus = lastEdge.status
  let failureKind = lastEdge.failureKind
  let awaiting = lastEdge.awaiting
  let unknown = false
  let retryable = lastEdge.status === 'INITIATED'
    && (lastEdge.awaiting === 'authorization' || lastEdge.awaiting === 'blocked')

  if (lastEdge.status === 'INITIATED' && recoveredExecution !== null) {
    if (recoveredExecution.verdict === 'EXECUTED' && recoveredExecution.exitCode === 0 && recoveredExecution.signal === null) {
      status = 'EXECUTED'
      retryable = false
      unknown = false
    } else if (recoveredExecution.verdict === 'EXECUTED') {
      status = 'FAILED'
      failureKind = recoveredExecution.signal !== null ? 'execution_interrupted' : 'execution_nonzero'
      retryable = false
      awaiting = null
    } else if (recoveredExecution.verdict === 'NEED_AUTH' || recoveredExecution.verdict === 'BLOCKED') {
      // 沙箱明确拒绝 = 命令根本没跑：可以安全重试（仍须显式调用，不自动）。
      status = 'INITIATED'
      retryable = true
      awaiting = recoveredExecution.verdict === 'NEED_AUTH' ? 'authorization' : 'blocked'
      failureKind = recoveredExecution.verdict === 'NEED_AUTH' ? 'authorization_required' : 'blocked'
    } else {
      unknown = true
    }
  } else if (lastEdge.status === 'INITIATED' && recoveredExecution === null) {
    // 没有执行审计：可能没发，也可能跑了但没来得及落证据 → 只能当未知。
    unknown = !retryable
  }

  /**
   * 「本次尝试」的边：人工重置（FAILED → DECLARED）之前的旧证据不能给新尝试背书。
   * 否则「上次执行过 + 这次只写 VERIFIED」也能混过恢复门（历史证据洗白）。
   */
  const attemptEdges = edges.slice(lastManualResetIndex(edges) + 1)
  const executed = attemptEdges.some((edge) => edge.status === 'EXECUTED' || edge.status === 'VERIFIED' || edge.status === 'RESTORED')
    || (recoveredExecution !== null && status === 'EXECUTED')
    || status === 'EXECUTED' || status === 'VERIFIED' || status === 'RESTORED'
  const verified = attemptEdges.some((edge) => edge.status === 'VERIFIED' || edge.status === 'RESTORED')
    || status === 'VERIFIED' || status === 'RESTORED'

  // 证据要能「带下去」：RESTORED 边本身不重复执行/验证证据，但读面仍要看到最近一次真实执行与验证。
  const latestExecution = [...attemptEdges].reverse().find((edge) => edge.execution !== null)?.execution
    ?? (recoveredExecution === null ? null : executionEvidenceOf(recoveredExecution))
  const latestVerification = [...attemptEdges].reverse().find((edge) => edge.verification !== null)?.verification ?? null

  return {
    status,
    restored: status === 'RESTORED',
    executed,
    verified,
    edges,
    lastEdge,
    retryable,
    unknown,
    recoveredExecution,
    execution: latestExecution,
    verification: latestVerification,
    failureKind,
    awaiting,
    integrityError,
    mirrorStatus: null,
  }
}

function recoverExecution(
  initiated: CompensationEdge,
  executions: readonly CompensationExecutionAudit[],
): CompensationExecutionAudit | null {
  if (initiated.toolCallId === null) return null
  return executions
    .filter((execution) => execution.toolCallId === initiated.toolCallId)
    .sort((left, right) => left.startedAt - right.startedAt)
    .at(-1) ?? null
}

function executionEvidenceOf(execution: CompensationExecutionAudit): CompensationExecutionEvidence {
  return {
    toolCallId: execution.toolCallId,
    auditId: execution.auditId,
    sandboxStatus: execution.verdict === 'EXECUTED' || execution.verdict === 'BLOCKED' || execution.verdict === 'NEED_AUTH'
      ? execution.verdict
      : 'UNKNOWN',
    exitCode: execution.exitCode,
    signal: execution.signal,
    durationMs: null,
    authorizationId: null,
    action: null,
    rawLogPath: null,
  }
}

/**
 * 恢复终态的**唯一门槛**：当前边必须是 VERIFIED，且证据链里真的存在
 * 「exit 0 的 EXECUTED 边」+「PASS 的 VERIFIED 边」。
 *
 * 「已发起」不写成「已恢复」在这里落成硬判定：INITIATED / EXECUTED / 未知一律抛错。
 */
export function assertRestoreEvidence(projection: CompensationProjection): void {
  if (projection.integrityError !== null) {
    throw new DomainError('EXIT_INVALID_COMMAND', `补偿证据链不可信，拒绝标 RESTORED：${projection.integrityError}`)
  }
  if (projection.status !== 'VERIFIED') {
    throw new DomainError(
      'EXIT_ILLEGAL_TRANSITION',
      `只有 VERIFIED 可标 RESTORED；当前 ${projection.status}（${describeCompensationStatus(projection.status)}）`,
    )
  }
  // 只认「本次尝试」（最后一次人工重置之后）的证据：旧尝试的 EXECUTED 不能给新声明背书。
  const attemptEdges = projection.edges.slice(lastManualResetIndex(projection.edges) + 1)
  const executedIndex = attemptEdges.findIndex(
    (edge) => edge.status === 'EXECUTED' && edge.execution?.exitCode === 0 && edge.execution?.signal === null,
  )
  if (executedIndex < 0) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      '补偿证据链缺少「exit 0 的真实执行」边：不能把「已发起」写成「已恢复」',
    )
  }
  const verifiedEdge = attemptEdges
    .slice(executedIndex + 1)
    .find((edge) => edge.status === 'VERIFIED' && edge.verification?.status === 'PASS')
  if (verifiedEdge === undefined) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      '补偿证据链缺少「验证 PASS」边：不能把「已执行」写成「已恢复」',
    )
  }
}

/** 最后一次人工重置（FAILED → DECLARED，且带 reset_of）的索引；没有则 -1。 */
function lastManualResetIndex(edges: readonly CompensationEdge[]): number {
  let index = -1
  for (let position = 0; position < edges.length; position += 1) {
    const edge = edges[position]
    if (edge !== undefined && edge.status === 'DECLARED' && edge.resetOf !== null) index = position
  }
  return index
}

// ───────────────────────── step JSON 镜像（供集成者接领域命令） ─────────────────────────

/**
 * 生成写回 `step.compensating_action` 的载荷（契约 §6 的「执行状态字段扩展」）。
 *
 * 为什么本 Lane 不直接写：`task_steps.compensating_action` 只能经 `step.transition` 的载荷写，
 * 而 `step.transition` 要求步骤状态发生**合法变更**（同状态自环不在白名单），
 * `domain.ts` 又属 T01 的独占写。集成者新增「同状态更新补偿状态」的领域命令后，
 * 直接把本函数的返回值当 `compensating_action` 载荷即可（证据仍以审计边为真源）。
 *
 * 建议的最小命令（集成面，约 15 行 handler + 3 行注册）：
 * ```
 * 类型：'step.compensation'
 * 信封：{ task_id, expected_task_version, payload: { step_id, compensating_action, note? } }
 * 语义：assertTaskMutable → loadStepForCommand → 版本门 → step.compensatingAction = 载荷
 *       → saveStepRecord → bumpTask → 事件（note 写 `compensation:<status>`）
 * ```
 * 本函数只产出 `{ compensating_action }`，不写库；状态边仍以 `audit_records` 为真源，
 * 镜像写失败时 `runCompensation` 会按「镜像与证据不一致」拒绝继续（fail-closed）。
 */
export function compensationStepPatch(
  declaration: NormalizedCompensatingAction,
  projection: CompensationProjection,
  now: number,
): { compensating_action: Record<string, unknown> } {
  return {
    compensating_action: {
      ...declaration.raw,
      compensation: {
        version: 1,
        status: projection.status,
        status_text: describeCompensationStatus(projection.status),
        restored: projection.restored,
        failure_kind: projection.failureKind,
        awaiting: projection.awaiting,
        updated_at: now,
        // 只镜像最近 20 条边：step JSON 是读面，不是第二份证据库（真相在 audit_records）。
        edges: projection.edges.slice(-20).map((edge) => ({
          sequence: edge.sequence,
          status: edge.status,
          attempt: edge.attempt,
          at: edge.at,
          restored: edge.restored,
          failure_kind: edge.failureKind,
          tool_call_id: edge.toolCallId,
          audit_id: edge.auditId,
        })),
      },
    },
  }
}
