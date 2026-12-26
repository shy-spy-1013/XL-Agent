
/** 前端语义命令（catalog 词表 / 桥命令名；wire 端点是 `bus/<method>`）。 */
export const COMPENSATION_BRIDGE_COMMANDS = [
  'compensation.view',
  'compensation.run',
] as const

export type CompensationBridgeCommand = (typeof COMPENSATION_BRIDGE_COMMANDS)[number]

/** MCP 健康读面的 wire 名字（桥语义名 `task.mcpHealth` → `bus/mcpHealth`）。 */
export const MCP_HEALTH_BRIDGE_COMMAND = 'task.mcpHealth' as const

export type McpConfigStatusView = 'valid' | 'invalid'
export type McpConnectionStatusView = 'connected' | 'connecting' | 'failed' | 'timeout'
export type McpToolActionView = 'read' | 'write' | 'unknown'

export interface McpHealthToolView {
  name: string
  action: McpToolActionView
}

export interface McpServerHealthView {
  name: string
  configStatus: McpConfigStatusView
  configError?: string
  connectionStatus: McpConnectionStatusView
  failureReason?: string
  tools: McpHealthToolView[]
}

/** `bus/mcpHealth` 响应：`available=false` = 当前组合没有 MCP 桥（不是错误）。 */
export interface McpHealthResponseView {
  available: boolean
  servers: McpServerHealthView[]
}

// ───────────────────────── 补偿状态机 ─────────────────────────

/** 契约 §6 的状态机（DECLARED→INITIATED→EXECUTED→VERIFIED→RESTORED | FAILED）。 */
export type CompensationStatusView = 'DECLARED' | 'INITIATED' | 'EXECUTED' | 'VERIFIED' | 'RESTORED' | 'FAILED'

export type CompensationFailureKindView =
  | 'execution_failed'
  | 'execution_nonzero'
  | 'execution_interrupted'
  | 'execution_unknown'
  | 'authorization_required'
  | 'blocked'
  | 'verification_failed'
  | 'verification_error'
  | 'verification_not_run'
  | 'internal_error'

export type CompensationAwaitingView = 'authorization' | 'blocked' | 'verification' | 'unknown'

export interface CompensationExecutionEvidenceView {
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

export interface CompensationVerificationEvidenceView {
  status: 'PASS' | 'FAIL' | 'ERROR' | 'NOT_RUN' | 'PENDING_HUMAN'
  verifierVersion: string
  evidence: Record<string, unknown>
  auditId: string | null
}

export interface CompensationEdgeView {
  sequence: number
  status: CompensationStatusView
  statusText: string
  attempt: number
  at: number
  toolCallId: string | null
  auditId: string | null
  failureKind: CompensationFailureKindView | null
}

/** 补偿声明的规范化投影（命令固定 argv、不经 shell；验证器固定 COMMAND）。 */
export interface CompensationDeclarationView {
  declarationHash: string
  action: string[]
  verification: { command: string[]; expectedExitCode: number; timeoutMs: number }
}

/** `bus/compensationView` 的视图：只读、不写库。 */
export interface CompensationViewView {
  taskId: string
  stepId: string
  stepStatus: string
  taskStatus: string
  declared: boolean
  parseError: { code: 'missing' | 'invalid'; reason: string } | null
  declaration: CompensationDeclarationView | null
  status: CompensationStatusView
  statusText: string
  /** **只有 RESTORED 为 true**（「已发起」不写成「已恢复」的 API 形状）。 */
  restored: boolean
  failureKind: CompensationFailureKindView | null
  failureText: string | null
  awaiting: CompensationAwaitingView | null
  retryable: boolean
  unknown: boolean
  integrityError: string | null
  edges: CompensationEdgeView[]
  execution: CompensationExecutionEvidenceView | null
  verification: CompensationVerificationEvidenceView | null
  /** 可手工写回 `step.compensating_action` 的载荷（服务端已自动镜像；保留供排障）。 */
  stepPatch: { compensating_action: Record<string, unknown> } | null
}

export interface CompensationViewResponse {
  /** 没有任务运行时的组合 → available:false（不是「任务不存在」）。 */
  available: boolean
  reason?: string
  /** null = 任务 / 步骤不存在（available=true 时才有意义）。 */
  view: CompensationViewView | null
}

/** 人工重试「执行结果未知」/「已判失败」的补偿（必须带批准人与理由，落可审计的重置边）。 */
export interface CompensationRetryAuthorization {
  approvedBy: string
  note: string
}

export interface CompensationRunRequest {
  taskId: string
  stepId: string
  retryUnknown?: CompensationRetryAuthorization
  retryFailed?: CompensationRetryAuthorization
}

export interface CompensationRunResultView {
  taskId: string
  stepId: string
  status: CompensationStatusView
  restored: boolean
  statusText: string
  reason?: string
  failureKind?: CompensationFailureKindView
  awaiting?: CompensationAwaitingView
  execution?: CompensationExecutionEvidenceView
  verification?: CompensationVerificationEvidenceView
  evidence?: {
    edgeAuditIds: string[]
    executionAuditId?: string
    toolCallId?: string
    rawLogPath?: string | null
    verificationAuditId?: string
  }
  alreadyRestored?: boolean
  /** 授权缺口（NEED_AUTH 时给网页授权卡片用；与 run_command 的 BLOCK 决策同源）。 */
  pendingAuthorization?: {
    action: string
    resource: string
    paramDigest: string
    argv: string[]
    auditId: string | null
  }
  taskPaused?: boolean
  /** 镜像写入失败原因（缺省 = 已同步；失败时下一次补偿会 fail-closed）。 */
  mirrorError?: string
}

export interface CompensationRunResponse {
  result: CompensationRunResultView
}
