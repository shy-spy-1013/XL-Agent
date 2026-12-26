import { randomUUID } from 'node:crypto'
import {
  findActiveSessionClaimRecord,
  findOccupyingTaskClaimRecord,
  getRunRecord,
  getTaskClaimRecord,
  insertTaskClaimRecord,
  listRunRecords,
  listTaskClaimRecords,
  listToolCallRecords,
  listTurnRecords,
  saveRunRecord,
  saveTaskClaimRecord,
  type EngineStore,
  type TaskClaimRecord,
  type TaskRecord,
} from '@personal/persistence'


export const TASK_CLAIM_KINDS = ['SESSION', 'MANUAL', 'SCHEDULED'] as const
export type TaskClaimKind = (typeof TASK_CLAIM_KINDS)[number]

export const TASK_CLAIM_STATUSES = ['ACTIVE', 'RECONCILE_REQUIRED', 'RELEASED', 'EXPIRED'] as const
export type TaskClaimStatus = (typeof TASK_CLAIM_STATUSES)[number]

/** 占用槽：同一任务在任一时刻只允许一条（库层部分唯一索引同口径）。 */
export const CLAIM_OCCUPYING_STATUSES: readonly TaskClaimStatus[] = ['ACTIVE', 'RECONCILE_REQUIRED']

/** claim 默认 TTL：只用于判疑点，不自动安全释放。 */
export const DEFAULT_CLAIM_TTL_MS = 5 * 60_000

export type ClaimErrorCode =
  | 'task/actor-session-required'
  | 'task/claim-required'
  | 'task/claim-held'
  | 'task/claim-not-found'
  | 'task/claim-stale'
  | 'task/claim-conflict'
  | 'task/session-busy'
  | 'task/claim-busy'
  | 'task/terminal'

export class ClaimError extends Error {
  readonly code: ClaimErrorCode
  readonly details: Record<string, unknown>

  constructor(code: ClaimErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'ClaimError'
    this.code = code
    this.details = details
  }
}

export function isClaimError(error: unknown): error is ClaimError {
  return error instanceof ClaimError
}

export function readClaimKind(value: string): TaskClaimKind | null {
  const normalized = value.trim().toUpperCase()
  return (TASK_CLAIM_KINDS as readonly string[]).includes(normalized) ? (normalized as TaskClaimKind) : null
}

export function readClaimStatus(value: string): TaskClaimStatus | null {
  const normalized = value.trim().toUpperCase()
  return (TASK_CLAIM_STATUSES as readonly string[]).includes(normalized) ? (normalized as TaskClaimStatus) : null
}

/** 执行写入的 authority 意图：`execute` / `write` 要求占用；`read` 永远允许。 */
export type ClaimIntent = 'read' | 'write' | 'execute'

export interface ClaimAuthorityInput {
  taskId: string
  /** 缺省 = 引擎 INTERNAL（scheduler / recovery）；不伪造用户 actor。 */
  actorSessionId?: string | null
  internal?: boolean
  intent?: ClaimIntent
  /**
   * 无 claim 时是否放行非执行写（兼容旧的决策中心 / 配置面）。
   * **执行写入永远不放行**：没有 claim 就不能建 Run / 执行工具。
   */
  allowUnclaimed?: boolean
}

/**
 * 运行时 / 总线的唯一 authority 判定。
 *
 * - 有占用且 actor 不是 holder → `task/claim-held`（RECONCILE_REQUIRED 同样只允许对账）；
 * - 无占用 + 执行写入 → `task/claim-required`；
 * - 缺失 actor → `task/actor-session-required`（能推断 topic 的 WS 层由服务端补齐后调用）。
 *
 * 返回占用的 claim（无占用时 undefined），调用方据此绑定 `claim_id`。
 */
export function authorizeTaskWrite(
  store: EngineStore,
  input: ClaimAuthorityInput,
): TaskClaimRecord | undefined {
  const intent = input.intent ?? 'write'
  if (intent === 'read') return findOccupyingTaskClaimRecord(store, input.taskId)
  const claim = findOccupyingTaskClaimRecord(store, input.taskId)
  if (input.internal === true) return claim
  if (claim !== undefined) {
    if (claim.status === 'RECONCILE_REQUIRED') {
      throw new ClaimError(
        'task/claim-held',
        `任务 ${input.taskId} 的执行占用处于 RECONCILE_REQUIRED（${claim.claimId}）：先对账，` +
          '对账前不允许任何执行 / 写入',
        { claimId: claim.claimId, holderSessionId: claim.sessionId, status: claim.status },
      )
    }
    if (input.actorSessionId === undefined || input.actorSessionId === null || input.actorSessionId.length === 0) {
      throw new ClaimError(
        'task/actor-session-required',
        `任务 ${input.taskId} 正被 Session ${claim.sessionId} 执行：写命令必须显式声明 actorSessionId`,
        { claimId: claim.claimId, holderSessionId: claim.sessionId },
      )
    }
    if (claim.sessionId !== input.actorSessionId) {
      throw new ClaimError(
        'task/claim-held',
        `任务 ${input.taskId} 正被 Session ${claim.sessionId} 执行（claim ${claim.claimId}）：` +
          `Session ${input.actorSessionId} 只能只读；等待释放或由 holder 继续`,
        { claimId: claim.claimId, holderSessionId: claim.sessionId, actorSessionId: input.actorSessionId },
      )
    }
    return claim
  }
  if (intent === 'execute' || input.allowUnclaimed !== true) {
    throw new ClaimError(
      'task/claim-required',
      `任务 ${input.taskId} 当前没有执行认领：执行写入必须先 task.claim（或由普通轮隐式获取 SESSION claim）`,
      { taskId: input.taskId },
    )
  }
  return undefined
}

/** claim holder 或引擎 INTERNAL 才能调用；其它人一律 claim-held。 */
export function authorizeClaimHolder(
  claim: TaskClaimRecord,
  input: { actorSessionId?: string | null; internal?: boolean },
): void {
  if (input.internal === true) return
  if (input.actorSessionId === undefined || input.actorSessionId === null || input.actorSessionId.length === 0) {
    throw new ClaimError(
      'task/actor-session-required',
      `claim ${claim.claimId} 的操作必须显式声明 actorSessionId`,
      { claimId: claim.claimId },
    )
  }
  if (claim.status === 'ACTIVE' && claim.sessionId !== input.actorSessionId) {
    throw new ClaimError(
      'task/claim-held',
      `claim ${claim.claimId} 由 Session ${claim.sessionId} 持有：Session ${input.actorSessionId} 不能释放 / 续租`,
      { claimId: claim.claimId, holderSessionId: claim.sessionId, actorSessionId: input.actorSessionId },
    )
  }
}

// ───────────────────────── 获取 / 心跳 ─────────────────────────

export interface AcquireClaimInput {
  taskId: string
  /** 普通轮 = SESSION；跨 Session 显式 = MANUAL；定时路由自动 = SCHEDULED。 */
  kind: TaskClaimKind
  sessionId: string
  instanceId: string
  /** 由运行时注入 `TaskDomain` 的同一时钟；缺省 Date.now（纯函数之外没有第二个时钟源）。 */
  now?: number
  ttlMs?: number
  /** 显式绑定当前 Run（MANUAL 认领时可为空，runTurn / run.start 后写）。 */
  currentRunId?: string | null
}

export interface ClaimMutationResult {
  claim: TaskClaimRecord
  /** true = 命中已有同 Session / 同任务占用（幂等，不新增行）。 */
  reused: boolean
}

/**
 * 获取（或复用）一次执行占用。
 *
 * 唯一槽在**事务里二次校验**，由库层部分唯一索引兜底（跨进程也不会双写）：
 * - 同任务已有 ACTIVE / RECONCILE_REQUIRED：同 Session + ACTIVE 幂等复用；否则拒绝。
 * - 同 Session 已有 ACTIVE：同任务复用；不同任务 `task/session-busy`。
 * - 终态任务拒绝（不能复活已收口任务——重开是新 Task）。
 * - 有 UNKNOWN / 在途副作用疑点 → 拒绝认领（先对账）。
 */
export function acquireTaskClaim(store: EngineStore, input: AcquireClaimInput): ClaimMutationResult {
  const now = input.now ?? Date.now()
  const ttlMs = input.ttlMs ?? DEFAULT_CLAIM_TTL_MS
  const task = store.db.prepare('SELECT status FROM tasks WHERE id = ?').get(input.taskId) as
    | { status: string }
    | undefined
  if (task === undefined) throw new ClaimError('task/claim-not-found', `任务不存在：${input.taskId}`, { taskId: input.taskId })
  const taskStatus = String(task.status).toUpperCase()
  if (taskStatus === 'COMPLETED' || taskStatus === 'CANCELLED') {
    throw new ClaimError('task/terminal', `任务 ${input.taskId} 已终态（${taskStatus}）：不能重新认领`, {
      taskId: input.taskId,
    })
  }
  if (hasUnknownExecution(store, input.taskId)) {
    throw new ClaimError(
      'task/claim-held',
      `任务 ${input.taskId} 有用量/副作用结果未知（UNKNOWN）：先提交对账证据，不能直接认领（不自动重放）`,
      { taskId: input.taskId },
    )
  }

  return store.transaction(() => {
    const occupying = findOccupyingTaskClaimRecord(store, input.taskId)
    if (occupying !== undefined) {
      if (occupying.status === 'RECONCILE_REQUIRED') {
        throw new ClaimError(
          'task/claim-held',
          `任务 ${input.taskId} 处于 RECONCILE_REQUIRED（claim ${occupying.claimId}）：未对账不得重新认领`,
          { claimId: occupying.claimId, taskId: input.taskId, holderSessionId: occupying.sessionId },
        )
      }
      if (occupying.sessionId !== input.sessionId) {
        throw new ClaimError(
          'task/claim-held',
          `任务 ${input.taskId} 正被 Session ${occupying.sessionId} 执行（claim ${occupying.claimId}）`,
          { claimId: occupying.claimId, taskId: input.taskId, holderSessionId: occupying.sessionId },
        )
      }
      // 同 Session 幂等复用：不新增行，不改变版本（heartbeat 由 runtime 单独续）。
      return { claim: occupying, reused: true }
    }

    const sessionActive = findActiveSessionClaimRecord(store, input.sessionId)
    if (sessionActive !== undefined) {
      if (sessionActive.taskId === input.taskId) return { claim: sessionActive, reused: true }
      /**
       * 终态任务不再占 Session 槽：崩溃 / 测试夹具 / 历史遗留的 ACTIVE claim
       * 若指向 COMPLETED / CANCELLED 任务，直接终止（不把新任务拖成 session-busy）。
       */
      const previousTask = store.db.prepare('SELECT status FROM tasks WHERE id = ?').get(sessionActive.taskId) as
        | { status: string }
        | undefined
      if (previousTask === undefined || isTerminalTaskStatus(String(previousTask.status))) {
        saveTaskClaimRecord(store, {
          ...sessionActive,
          status: 'EXPIRED',
          releasedAt: now,
          releaseReason: 'TASK_TERMINAL',
          currentRunId: null,
          version: sessionActive.version + 1,
          updatedAt: now,
        })
      } else {
        throw new ClaimError(
          'task/session-busy',
          `Session ${input.sessionId} 正在执行任务 ${sessionActive.taskId}（claim ${sessionActive.claimId}）：同一 Session 同时只允许一个任务`,
          { claimId: sessionActive.claimId, taskId: sessionActive.taskId },
        )
      }
    }

    const claim: TaskClaimRecord = {
      claimId: `claim-${randomUUID()}`,
      taskId: input.taskId,
      sessionId: input.sessionId,
      claimKind: input.kind,
      status: 'ACTIVE',
      ownerInstanceId: input.instanceId,
      currentRunId: input.currentRunId ?? null,
      acquiredAt: now,
      heartbeatAt: now,
      expiresAt: now + Math.max(1, ttlMs),
      releasedAt: null,
      releaseReason: null,
      reconciledAt: null,
      reconcileEvidence: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    }
    insertTaskClaimRecord(store, claim)
    return { claim, reused: false }
  })
}

/**
 * 显式 MANUAL 认领可以把同 Session 的 ACTIVE SESSION claim 升级为 MANUAL（审计口径），
 * 但不改变 Session / Task 与版本之外的任何东西。
 */
export function upgradeClaimKind(
  store: EngineStore,
  claimId: string,
  kind: TaskClaimKind,
  expectedVersion: number,
  now = Date.now(),
): TaskClaimRecord {
  const claim = requireClaim(store, claimId)
  assertExpectedVersion(claim, expectedVersion)
  if (claim.status !== 'ACTIVE') {
    throw new ClaimError('task/claim-held', `claim ${claimId} 当前 ${claim.status}，不能改写类型`, { claimId })
  }
  if (claim.claimKind === kind) return claim
  const next: TaskClaimRecord = { ...claim, claimKind: kind, version: claim.version + 1, updatedAt: now }
  saveTaskClaimRecord(store, next)
  return next
}

export interface HeartbeatClaimInput {
  claimId: string
  expectedVersion?: number
  currentRunId?: string | null
  now?: number
  ttlMs?: number
}

/** 心跳 / 绑定 Run。只续 ACTIVE；RECONCILE_REQUIRED 必须先对账。 */
export function heartbeatTaskClaim(store: EngineStore, input: HeartbeatClaimInput): TaskClaimRecord {
  const claim = requireClaim(store, input.claimId)
  if (input.expectedVersion !== undefined) assertExpectedVersion(claim, input.expectedVersion)
  if (claim.status !== 'ACTIVE') {
    throw new ClaimError('task/claim-held', `claim ${claim.claimId} 不是 ACTIVE（${claim.status}）：不能续租`, {
      claimId: claim.claimId,
    })
  }
  const now = input.now ?? Date.now()
  const ttlMs = input.ttlMs ?? Math.max(1, (claim.expiresAt ?? now) - claim.heartbeatAt)
  const next: TaskClaimRecord = {
    ...claim,
    currentRunId: input.currentRunId === undefined ? claim.currentRunId : input.currentRunId,
    heartbeatAt: now,
    expiresAt: now + Math.max(1, ttlMs),
    version: claim.version + 1,
    updatedAt: now,
  }
  saveTaskClaimRecord(store, next)
  return next
}

// ───────────────────────── 释放 / 对账 ─────────────────────────

export interface ReleaseClaimInput {
  claimId: string
  actorSessionId?: string | null
  internal?: boolean
  expectedVersion?: number
  reason?: string
  /** 运行时已知的额外在途（delegate / 模型流）；domain 看不到的那部分由调用方如实传入。 */
  extraInFlight?: boolean
  /** 任务已终态（CANCELLED / COMPLETED）时允许终止占用：不再有执行语义。 */
  force?: boolean
  now?: number
}

/**
 * 释放执行占用：**只有执行链全部收尾**才允许。
 *
 * 释放 ≠ 完成：任务可能仍是 RUNNING / WAITING_HUMAN；它只表示「别的 Session 可以接着做」。
 * 未收尾（Run / Turn / ToolCall / SideEffect 任一在途）→ `task/claim-busy`，不得提前放锁。
 */
export function releaseTaskClaim(store: EngineStore, input: ReleaseClaimInput): TaskClaimRecord {
  return store.transaction(() => {
    const claim = requireClaim(store, input.claimId)
    authorizeClaimHolder(claim, input)
    if (input.expectedVersion !== undefined) assertExpectedVersion(claim, input.expectedVersion)
    if (claim.status !== 'ACTIVE') {
      throw new ClaimError('task/claim-held', `claim ${input.claimId} 当前 ${claim.status}：不能按 ACTIVE 释放`, {
        claimId: claim.claimId,
      })
    }
    const inFlight = claimInFlight(store, claim)
    if ((inFlight.length > 0 || input.extraInFlight === true) && input.force !== true) {
      throw new ClaimError(
        'task/claim-busy',
        `claim ${claim.claimId} 仍有在途执行（${inFlight.join(', ') || 'delegate/模型流'}）：收尾后才能释放`,
        { claimId: claim.claimId, inFlight },
      )
    }
    const now = input.now ?? Date.now()
    const next: TaskClaimRecord = {
      ...claim,
      status: 'RELEASED',
      releasedAt: now,
      releaseReason: input.reason ?? 'NORMAL_TURN_END',
      currentRunId: null,
      version: claim.version + 1,
      updatedAt: now,
    }
    saveTaskClaimRecord(store, next)
    return next
  })
}

export interface ReconcileClaimInput {
  claimId: string
  actorSessionId: string
  instanceId: string
  decision: 'RESUME' | 'RELEASE'
  expectedVersion?: number
  evidence?: Record<string, unknown>
  /** RESUME 必须给新 Run（同一事务把 claim 的 session / owner / current_run_id 转移过去）。 */
  newRunId?: string
  now?: number
  ttlMs?: number
}

/**
 * 对账（RECONCILE_REQUIRED 的唯一出口）。
 *
 * - **任一 Session** 都可以对孤儿提交证据（避免 owner 不存在导致永久卡死）；
 * - `RELEASE` 只释放，不重放；
 * - `RESUME` 是**认领转移**：同一事务改 claim.session_id / owner_instance_id / current_run_id，
 *   且仅当 actor 没有其它 ACTIVE claim 时允许（actor 忙只能 RELEASE，不能撞 Session 唯一槽）。
 */
export function reconcileTaskClaim(store: EngineStore, input: ReconcileClaimInput): TaskClaimRecord {
  const now = input.now ?? Date.now()
  const ttlMs = input.ttlMs ?? DEFAULT_CLAIM_TTL_MS
  if (input.actorSessionId.trim().length === 0) {
    throw new ClaimError('task/actor-session-required', '对账必须显式声明 actorSessionId', { claimId: input.claimId })
  }
  return store.transaction(() => {
    const claim = requireClaim(store, input.claimId)
    if (input.expectedVersion !== undefined) assertExpectedVersion(claim, input.expectedVersion)
    assertReconcileRequired(claim)
    if (input.decision === 'RELEASE') {
      const next: TaskClaimRecord = {
        ...claim,
        status: 'RELEASED',
        releasedAt: now,
        releaseReason: 'RECONCILED_RELEASE',
        currentRunId: null,
        reconciledAt: now,
        reconcileEvidence: input.evidence ?? { decision: 'RELEASE' },
        version: claim.version + 1,
        updatedAt: now,
      }
      saveTaskClaimRecord(store, next)
      return next
    }

    assertActorSessionFree(store, input.actorSessionId)
    if (input.newRunId === undefined || input.newRunId.length === 0) {
      throw new ClaimError('task/claim-conflict', 'RESUME 必须提供 newRunId（不得自动重放旧 Run）', {
        claimId: claim.claimId,
      })
    }
    const run = getRunRecord(store, input.newRunId)
    if (run === undefined || run.taskId !== claim.taskId) {
      throw new ClaimError('task/claim-conflict', `RESUME 的新 Run ${input.newRunId} 不存在或不属于任务 ${claim.taskId}`, {
        claimId: claim.claimId,
        runId: input.newRunId,
      })
    }
    if (String(run.status).toUpperCase() !== 'RUNNING') {
      throw new ClaimError('task/claim-conflict', `RESUME 的新 Run ${input.newRunId} 必须是 RUNNING`, {
        claimId: claim.claimId,
        runId: input.newRunId,
      })
    }
    saveRunRecord(store, { ...run, claimId: claim.claimId })
    const next: TaskClaimRecord = {
      ...claim,
      sessionId: input.actorSessionId,
      ownerInstanceId: input.instanceId,
      currentRunId: input.newRunId,
      status: 'ACTIVE',
      heartbeatAt: now,
      expiresAt: now + Math.max(1, ttlMs),
      reconciledAt: now,
      reconcileEvidence: input.evidence ?? { decision: 'RESUME' },
      version: claim.version + 1,
      updatedAt: now,
    }
    saveTaskClaimRecord(store, next)
    return next
  })
}

/**
 * 对账 RESUME 的**只读前置检查**（U8）：只读 claim 行，不写任何东西。
 *
 * 与 `reconcileTaskClaim` 的 RESUME guard 同源（顺序、文案、错误码都由同一组私有原语产出）：
 * 版本 → `task/claim-stale`；状态非 RECONCILE_REQUIRED → `task/claim-conflict`；
 * actor 已有 ACTIVE claim → `task/session-busy`。
 *
 * 调用方（运行时 RESUME 入口）在 `transitionTask` 之前先跑一遍，让正确的错误码先开口；
 * 写面 guard 仍照常执行（纵深防御）。预检本身不建 Run、不改 claim，命中时由外层事务回滚。
 */
export function assertReconcileResumePreconditions(
  store: EngineStore,
  input: { claimId: string; actorSessionId: string; expectedVersion?: number },
): TaskClaimRecord {
  const claim = requireClaim(store, input.claimId)
  if (input.expectedVersion !== undefined) assertExpectedVersion(claim, input.expectedVersion)
  assertReconcileRequired(claim)
  assertActorSessionFree(store, input.actorSessionId)
  return claim
}

/** ACTIVE → RECONCILE_REQUIRED（启动恢复发现疑点时；不自动释放、不重放）。 */
export function markClaimReconcileRequired(
  store: EngineStore,
  claimId: string,
  reason: string,
  now = Date.now(),
): TaskClaimRecord {
  const claim = requireClaim(store, claimId)
  if (claim.status !== 'ACTIVE') return claim
  const next: TaskClaimRecord = {
    ...claim,
    status: 'RECONCILE_REQUIRED',
    releaseReason: reason,
    version: claim.version + 1,
    updatedAt: now,
  }
  saveTaskClaimRecord(store, next)
  return next
}

// ───────────────────────── 启动恢复 ─────────────────────────

export interface ClaimRecoveryEntry {
  claimId: string
  taskId: string
  sessionId: string
  outcome: 'EXPIRED_SAFE' | 'RECONCILE_REQUIRED' | 'UNCHANGED'
  inFlight: string[]
}

export interface ClaimRecoveryReport {
  scanned: number
  expiredSafe: number
  reconcileRequired: number
  unchanged: number
  entries: ClaimRecoveryEntry[]
}

/**
 * 启动时对全部 ACTIVE claim 做孤儿判定。
 *
 * **必须**在 `recoverScheduledOccurrences` 与 generic recovery 之前调用（冻结契约 §2.1）：
 * 否则 generic recovery 会先把 Run 判 FAILED，claim 的疑点证据就丢了。
 *
 * 单后端实例 + 全局锁已保证「启动时存在的 ACTIVE claim 全部属于已退出实例」；
 * 仍按证据分级：无在途 Run / Turn / ToolCall / SideEffect 才 EXPIRED_SAFE，否则
 * RECONCILE_REQUIRED（UNKNOWN 不得自动释放或重放）。
 */
export function recoverTaskClaims(
  store: EngineStore,
  input: { now?: number; instanceId?: string } = {},
): ClaimRecoveryReport {
  const now = input.now ?? Date.now()
  const active = listTaskClaimRecords(store, { status: 'ACTIVE', limit: 10_000 })
  const entries: ClaimRecoveryEntry[] = []
  let expiredSafe = 0
  let reconcileRequired = 0
  let unchanged = 0
  for (const claim of active) {
    if (input.instanceId !== undefined && claim.ownerInstanceId === input.instanceId) {
      unchanged += 1
      entries.push({
        claimId: claim.claimId,
        taskId: claim.taskId,
        sessionId: claim.sessionId,
        outcome: 'UNCHANGED',
        inFlight: [],
      })
      continue
    }
    const inFlight = claimInFlight(store, claim)
    if (inFlight.length === 0) {
      const next: TaskClaimRecord = {
        ...claim,
        status: 'EXPIRED',
        releasedAt: now,
        releaseReason: 'ORPHAN_SAFE',
        currentRunId: null,
        version: claim.version + 1,
        updatedAt: now,
      }
      saveTaskClaimRecord(store, next)
      expiredSafe += 1
      entries.push({
        claimId: claim.claimId,
        taskId: claim.taskId,
        sessionId: claim.sessionId,
        outcome: 'EXPIRED_SAFE',
        inFlight,
      })
    } else {
      markClaimReconcileRequired(store, claim.claimId, 'ORPHAN_UNKNOWN', now)
      reconcileRequired += 1
      entries.push({
        claimId: claim.claimId,
        taskId: claim.taskId,
        sessionId: claim.sessionId,
        outcome: 'RECONCILE_REQUIRED',
        inFlight,
      })
    }
  }
  return { scanned: active.length, expiredSafe, reconcileRequired, unchanged, entries }
}

// ───────────────────────── 证据判定 ─────────────────────────

/** 执行链在途证据（Run / Turn / ToolCall / SideEffect）。delegate / 模型流由运行时补充。 */
export function claimInFlight(store: EngineStore, claim: TaskClaimRecord): string[] {
  const inFlight: string[] = []
  const runs = listRunRecords(store, { taskId: claim.taskId, limit: 10_000 }).filter(
    (run) => run.claimId === claim.claimId || (claim.currentRunId !== null && run.id === claim.currentRunId),
  )
  for (const run of runs) {
    if (String(run.status).toUpperCase() === 'RUNNING') inFlight.push(`run:${run.id}`)
  }
  const turns = listTurnRecords(store, { taskId: claim.taskId, limit: 10_000 }).filter(
    (turn) => turn.claimId === claim.claimId && turn.finishReason === null,
  )
  for (const turn of turns) inFlight.push(`turn:${turn.id}`)
  for (const run of runs) {
    const calls = listToolCallRecords(store, { runId: run.id, limit: 10_000 })
    for (const call of calls) {
      if (String(call.status).toUpperCase() === 'RUNNING') inFlight.push(`tool_call:${call.id}`)
    }
  }
  const intents = store.db
    .prepare("SELECT id, status FROM side_effect_intents WHERE task_id = ? AND status IN ('INTENDED', 'SENT', 'UNKNOWN')")
    .all(claim.taskId) as Array<{ id: string; status: string }>
  for (const intent of intents) inFlight.push(`side_effect:${String(intent.id)}`)
  return inFlight
}

/** 是否有 UNKNOWN 执行事实阻挡认领（UNKNOWN ToolCall / SENT·UNKNOWN 副作用）。 */
export function hasUnknownExecution(store: EngineStore, taskId: string): boolean {
  const unknownCalls = store.db
    .prepare(
      `SELECT COUNT(*) AS n FROM tool_calls t
        JOIN runs r ON r.id = t.run_id
       WHERE r.task_id = ? AND upper(t.status) = 'UNKNOWN'`,
    )
    .get(taskId) as { n: number }
  if (Number(unknownCalls.n) > 0) return true
  const unknownIntents = store.db
    .prepare(
      `SELECT COUNT(*) AS n FROM side_effect_intents
        WHERE task_id = ? AND upper(status) IN ('SENT', 'UNKNOWN')`,
    )
    .get(taskId) as { n: number }
  return Number(unknownIntents.n) > 0
}

// ───────────────────────── 读面 / 工具 ─────────────────────────

export function getClaim(store: EngineStore, claimId: string): TaskClaimRecord | undefined {
  return getTaskClaimRecord(store, claimId)
}

export function listClaims(
  store: EngineStore,
  filter: { taskId?: string; sessionId?: string; status?: string | readonly string[]; limit?: number } = {},
): TaskClaimRecord[] {
  return listTaskClaimRecords(store, filter)
}

export function occupyingClaimOf(store: EngineStore, taskId: string): TaskClaimRecord | undefined {
  return findOccupyingTaskClaimRecord(store, taskId)
}

export function activeClaimOfSession(store: EngineStore, sessionId: string): TaskClaimRecord | undefined {
  return findActiveSessionClaimRecord(store, sessionId)
}

/** 任务是否可被某 Session 只读查看（永远 true；写面另走 authority）。 */
export function canReadTask(_store: EngineStore, _taskId: string): boolean {
  return true
}

/** claim 的 wire 形状（bus / 事件共用；snake_case 与既有业务事件一致）。 */
export function claimPayload(claim: TaskClaimRecord): Record<string, unknown> {
  return {
    claim_id: claim.claimId,
    task_id: claim.taskId,
    session_id: claim.sessionId,
    claim_kind: claim.claimKind,
    status: claim.status,
    owner_instance_id: claim.ownerInstanceId,
    current_run_id: claim.currentRunId,
    version: claim.version,
    acquired_at: claim.acquiredAt,
    heartbeat_at: claim.heartbeatAt,
    expires_at: claim.expiresAt,
    released_at: claim.releasedAt,
    release_reason: claim.releaseReason,
    reconciled_at: claim.reconciledAt,
  }
}

/** 任务终态判定（与 states.ts 同一口径，避免把 CANCELLED 当可认领）。 */
export function isTerminalTaskStatus(status: string): boolean {
  const normalized = status.trim().toUpperCase()
  return normalized === 'COMPLETED' || normalized === 'CANCELLED'
}

/** 任务当前是否有执行占用（诊断 / 只读 UI）。 */
export function isTaskOccupied(store: EngineStore, task: Pick<TaskRecord, 'id'>): boolean {
  return findOccupyingTaskClaimRecord(store, task.id) !== undefined
}

function requireClaim(store: EngineStore, claimId: string): TaskClaimRecord {
  const claim = getTaskClaimRecord(store, claimId)
  if (claim === undefined) {
    throw new ClaimError('task/claim-not-found', `claim 不存在：${claimId}`, { claimId })
  }
  return claim
}

/** 对账门：只有 RECONCILE_REQUIRED 需要 / 允许对账（写面 guard 与只读预检共用）。 */
function assertReconcileRequired(claim: TaskClaimRecord): void {
  if (claim.status !== 'RECONCILE_REQUIRED') {
    throw new ClaimError(
      'task/claim-conflict',
      `claim ${claim.claimId} 当前 ${claim.status}：只有 RECONCILE_REQUIRED 需要 / 允许对账`,
      { claimId: claim.claimId, status: claim.status },
    )
  }
}

/** Session 单槽：actor 已有 ACTIVE claim 时不能再 RESUME（忙时只能 RELEASE）。 */
function assertActorSessionFree(store: EngineStore, actorSessionId: string): void {
  const active = findActiveSessionClaimRecord(store, actorSessionId)
  if (active !== undefined) {
    throw new ClaimError(
      'task/session-busy',
      `Session ${actorSessionId} 已有 ACTIVE claim ${active.claimId}（任务 ${active.taskId}）：` +
        '忙时只能 RELEASE，不能 RESUME',
      { claimId: active.claimId, taskId: active.taskId },
    )
  }
}

function assertExpectedVersion(claim: TaskClaimRecord, expected: number): void {
  if (claim.version !== expected) {
    throw new ClaimError(
      'task/claim-stale',
      `claim ${claim.claimId} 版本冲突：期望 ${expected}，当前 ${claim.version}`,
      { claimId: claim.claimId, expectedVersion: expected, currentVersion: claim.version },
    )
  }
}
