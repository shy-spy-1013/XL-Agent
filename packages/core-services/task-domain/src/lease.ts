import type { RunRecord, StepRecord } from '@personal/persistence'
import { DomainError } from './errors.ts'


/** 租约状态的最小快照（RunRecord 与只读投影都能直接喂进来）。 */
export interface LeaseSnapshot {
  owner: string | null
  expiresAt: number | null
  heartbeatAt?: number | null
}

export function leaseOf(run: RunRecord): LeaseSnapshot {
  return { owner: run.leaseOwner, expiresAt: run.leaseExpiresAt, heartbeatAt: run.heartbeatAt }
}

/**
 * 有效 = 有 owner、有到期时间、且**还没到**到期时刻。
 * 时钟回拨（now 变小）不会让已过期租约复活成「有效」的反面：
 * 只按 `now < expiresAt` 判定，回拨期间更宽松（幂等无害，任务卡 §8）。
 */
export function hasActiveLease(lease: LeaseSnapshot, now: number): boolean {
  if (lease.owner === null || lease.expiresAt === null) return false
  return now < lease.expiresAt
}

/** 剩余时长（毫秒）；无租约 / 已过期返回 0。 */
export function leaseRemainingMs(lease: LeaseSnapshot, now: number): number {
  if (!hasActiveLease(lease, now)) return 0
  return (lease.expiresAt as number) - now
}

/**
 * 「原 ttl」的推定值：claim 时 `heartbeat_at` 与 `lease_expires_at` 是同一次写入，
 * 两者之差就是当时申请的 ttl。续租不带 ttl 时沿用它，避免租约越续越短/越长。
 */
export function defaultLeaseTtlMs(run: RunRecord, now: number): number {
  if (run.leaseExpiresAt === null) return 0
  const base = run.heartbeatAt ?? now
  return Math.max(0, run.leaseExpiresAt - base)
}

export interface LeaseWriteCheck {
  run: RunRecord
  /** 该 Run 对应的步骤（用于确认「它仍是这个步骤的当前 Run」）。 */
  step: StepRecord | undefined
  /** 命令 payload 里的 lease_owner（原样，未校验）。 */
  owner: string | undefined
  now: number
  /** 业务动作名，进错误信息（「记录 ToolCall」/「写检查点」…）。 */
  doing: string
}

export function assertLeaseAllowsWrite(check: LeaseWriteCheck): void {
  const { run, step, owner, now, doing } = check
  if (run.leaseOwner === null) return

  const fail = (reason: string): never => {
    throw new DomainError(
      'EXIT_LEASE_LOST',
      `${doing} 被拒绝：Run ${run.id} 的租约已不可用（${reason}）；`
      + `库内 owner=${run.leaseOwner} / 到期=${run.leaseExpiresAt ?? '无'} / 当前时刻=${now}。`
      + '旧 Worker 的迟到写入一律拒绝，请重新 claim 租约后再写。',
    )
  }

  if (owner === undefined || owner.length === 0) {
    fail('命令未携带 payload.lease_owner')
  }
  if (owner !== run.leaseOwner) {
    fail(`owner 不符（命令 owner=${owner}）`)
  }
  if (run.leaseExpiresAt === null || now >= run.leaseExpiresAt) {
    fail('租约已过期')
  }
  if (run.status !== 'RUNNING') {
    fail(`Run 状态已是 ${run.status}`)
  }
  if (step === undefined || step.activeRunId !== run.id) {
    fail('该 Run 已不是步骤的当前 Run（已被接管或已解绑）')
  }
}

/** 抢占失败（他人持有有效租约）。错误信息带 owner 与到期时间，便于直接判断「等多久」。 */
export function leaseHeldError(run: RunRecord, now: number): DomainError {
  return new DomainError(
    'EXIT_LEASE_HELD',
    `Run ${run.id} 的租约由 ${String(run.leaseOwner)} 持有，到期 ${String(run.leaseExpiresAt)}`
    + `（当前时刻 ${now}，剩余 ${leaseRemainingMs(leaseOf(run), now)}ms）；不能同时有两个写入者。`,
  )
}

export interface LeaseClaimOutcome {
  /** 前一个持有者（null = 本来没人持有）。 */
  previousOwner: string | null
  /** 是否为「接管已过期租约」。 */
  takenOver: boolean
  /** 是否为「同一持有者重复 claim」（幂等续期，不当作抢占）。 */
  refreshed: boolean
}

/**
 * claim：无人持有 / 已过期 → 写入；他人有效租约 → `EXIT_LEASE_HELD`。
 * 调用方负责先确认 Run 是 RUNNING（本函数只看租约）。
 *
 * 同一持有者重复 claim 按**幂等续期**处理（刷新到期与心跳）：执行层重试不该被自己的租约挡住；
 * 「他人」持有有效租约才是真正的双写冲突。
 */
export function applyLeaseClaim(run: RunRecord, owner: string, ttlMs: number, now: number): LeaseClaimOutcome {
  if (hasActiveLease(leaseOf(run), now)) {
    if (run.leaseOwner !== owner) {
      throw leaseHeldError(run, now)
    }
    run.leaseExpiresAt = now + ttlMs
    run.heartbeatAt = now
    run.updatedAt = now
    return { previousOwner: owner, takenOver: false, refreshed: true }
  }
  const previousOwner = run.leaseOwner
  run.leaseOwner = owner
  run.leaseExpiresAt = now + ttlMs
  run.heartbeatAt = now
  run.updatedAt = now
  return { previousOwner, takenOver: previousOwner !== null, refreshed: false }
}

/** renew：owner 必须匹配且租约未过期；返回新的到期时刻。 */
export function applyLeaseRenew(run: RunRecord, owner: string, ttlMs: number | undefined, now: number): number {
  if (!hasActiveLease(leaseOf(run), now)) {
    throw new DomainError(
      'EXIT_LEASE_LOST',
      `Run ${run.id} 的租约已失效（owner=${String(run.leaseOwner)} / 到期=${String(run.leaseExpiresAt)}`
      + ` / 当前时刻 ${now}），不能续租；请重新 claim（可能已被接管）。`,
    )
  }
  if (run.leaseOwner !== owner) {
    throw new DomainError(
      'EXIT_LEASE_LOST',
      `Run ${run.id} 的租约由 ${String(run.leaseOwner)} 持有，续租者 ${owner} 不是持有者（EXIT_LEASE_LOST）。`,
    )
  }
  const ttl = ttlMs !== undefined && ttlMs > 0 ? ttlMs : defaultLeaseTtlMs(run, now)
  run.leaseExpiresAt = now + ttl
  run.heartbeatAt = now
  run.updatedAt = now
  return run.leaseExpiresAt
}

/** release：owner 匹配才清空三列；不匹配 → `EXIT_LEASE_LOST`（不静默成功）。 */
export function applyLeaseRelease(run: RunRecord, owner: string, now: number): void {
  if (run.leaseOwner === null) {
    throw new DomainError('EXIT_LEASE_LOST', `Run ${run.id} 当前没有租约，没有可释放的凭证。`)
  }
  if (run.leaseOwner !== owner) {
    throw new DomainError(
      'EXIT_LEASE_LOST',
      `Run ${run.id} 的租约由 ${String(run.leaseOwner)} 持有，释放者 ${owner} 不是持有者（EXIT_LEASE_LOST）。`,
    )
  }
  run.leaseOwner = null
  run.leaseExpiresAt = null
  run.heartbeatAt = null
  run.updatedAt = now
}

/** Run 结束后租约自然失效：清空三列（不管谁持有，Run 已经不会再被推进）。 */
export function clearLease(run: RunRecord, now: number): void {
  if (run.leaseOwner === null && run.leaseExpiresAt === null && run.heartbeatAt === null) return
  run.leaseOwner = null
  run.leaseExpiresAt = null
  run.heartbeatAt = null
  run.updatedAt = now
}

/**
 * CHECKED 来源校验（任务卡 §7）：`step.transition → CHECKED` 携带 run_id 时，
 * 该 Run 必须是「已 SUCCEEDED」或「RUNNING 且持有效租约、owner 匹配」。
 * CANCELLED / UNKNOWN / FAILED 来源一律拒绝——被强杀或崩溃的步骤不得标 CHECKED。
 */
export function assertCheckedSource(
  run: RunRecord,
  step: StepRecord,
  owner: string | undefined,
  now: number,
): void {
  if (run.stepId !== step.id) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `CHECKED 来源 Run ${run.id} 属于步骤 ${run.stepId}，与本次步骤 ${step.id} 不符（不能拿别的步骤的 Run 作证）。`,
    )
  }
  if (run.status === 'SUCCEEDED') return
  if (run.status === 'RUNNING' && hasActiveLease(leaseOf(run), now) && owner !== undefined && owner === run.leaseOwner) {
    return
  }
  throw new DomainError(
    'EXIT_LEASE_LOST',
    `步骤 ${step.id} 不能凭 Run ${run.id} 标 CHECKED：该 Run 状态 ${run.status}`
    + (run.status === 'RUNNING' ? '，且没有匹配的有效租约' : '（被强杀 / 崩溃判定的来源不能作为完成证明）')
    + '；只有 SUCCEEDED 的 Run 或持有效租约的 RUNNING Run 可以证明完成。',
  )
}
