import type { EngineStore } from '@personal/persistence'


export const EVIDENCE_CONFLICT_STATUSES = ['OPEN', 'RESOLVED', 'UNRESOLVED'] as const
export type EvidenceConflictStatus = (typeof EVIDENCE_CONFLICT_STATUSES)[number]

export function isEvidenceConflictStatus(value: unknown): value is EvidenceConflictStatus {
  return typeof value === 'string' && (EVIDENCE_CONFLICT_STATUSES as readonly string[]).includes(value.toUpperCase())
}

/** 冲突事实（wire / 领域共用的最小投影）。 */
export interface EvidenceConflictRecord {
  conflictId: string
  taskId: string
  runId: string | null
  claim: string
  sourceRefs: string[]
  differences: string[]
  verificationAttempted: string[]
  decisionImpact: string
  recommendedAction: string | null
  status: EvidenceConflictStatus
  resolutionRef: string | null
  createdAt: number
  resolvedAt: number | null
}

export interface EvidenceConflictRow {
  conflict_id: string
  task_id: string
  run_id: string | null
  claim: string
  source_refs: string
  differences: string
  verification_attempted: string
  decision_impact: string
  recommended_action: string | null
  status: string
  resolution_ref: string | null
  created_at: number
  resolved_at: number | null
}

function parseStringArray(raw: unknown, what: string): string[] {
  if (typeof raw !== 'string') throw new Error(`${what} 不是 JSON 文本`)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch (error) {
    throw new Error(`${what} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new Error(`${what} 必须是字符串数组`)
  }
  return parsed as string[]
}

function rowOf(row: EvidenceConflictRow): EvidenceConflictRecord {
  const status = String(row.status).toUpperCase()
  if (!isEvidenceConflictStatus(status)) {
    throw new Error(`evidence_conflicts.status 不在词表内：${JSON.stringify(row.status)}`)
  }
  return {
    conflictId: String(row.conflict_id),
    taskId: String(row.task_id),
    runId: row.run_id === null ? null : String(row.run_id),
    claim: String(row.claim),
    sourceRefs: parseStringArray(row.source_refs, 'source_refs'),
    differences: parseStringArray(row.differences, 'differences'),
    verificationAttempted: parseStringArray(row.verification_attempted, 'verification_attempted'),
    decisionImpact: String(row.decision_impact),
    recommendedAction: row.recommended_action === null ? null : String(row.recommended_action),
    status,
    resolutionRef: row.resolution_ref === null ? null : String(row.resolution_ref),
    createdAt: Number(row.created_at),
    resolvedAt: row.resolved_at === null ? null : Number(row.resolved_at),
  }
}

/** 新建冲突（供 `evidence.conflict.create` 同一事务内调用）。 */
export function insertEvidenceConflictRecord(store: EngineStore, record: EvidenceConflictRecord): void {
  store.db.prepare(`
    INSERT INTO evidence_conflicts (
      conflict_id, task_id, run_id, claim, source_refs, differences, verification_attempted,
      decision_impact, recommended_action, status, resolution_ref, created_at, resolved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.conflictId,
    record.taskId,
    record.runId,
    record.claim,
    JSON.stringify(record.sourceRefs),
    JSON.stringify(record.differences),
    JSON.stringify(record.verificationAttempted),
    record.decisionImpact,
    record.recommendedAction,
    record.status,
    record.resolutionRef,
    record.createdAt,
    record.resolvedAt,
  )
}

export function getEvidenceConflictRecord(store: EngineStore, conflictId: string): EvidenceConflictRecord | undefined {
  const row = store.db
    .prepare('SELECT * FROM evidence_conflicts WHERE conflict_id = ?')
    .get(conflictId) as EvidenceConflictRow | undefined
  return row === undefined ? undefined : rowOf(row)
}

export interface ListEvidenceConflictsOptions {
  taskId?: string
  /** 缺省 = 全部状态；给了就按集合过滤（大小写不敏感）。 */
  statuses?: readonly EvidenceConflictStatus[]
  limit?: number
}

/** 按任务 / 状态读冲突；`created_at` 升序（同刻按 id 稳定）。 */
export function listEvidenceConflictRecords(
  store: EngineStore,
  options: ListEvidenceConflictsOptions = {},
): EvidenceConflictRecord[] {
  const where: string[] = []
  const params: Array<string | number> = []
  if (options.taskId !== undefined) {
    where.push('task_id = ?')
    params.push(options.taskId)
  }
  if (options.statuses !== undefined && options.statuses.length > 0) {
    where.push(`status IN (${options.statuses.map(() => '?').join(', ')})`)
    params.push(...options.statuses.map((status) => status.toUpperCase()))
  }
  const limit = Math.max(1, Math.trunc(options.limit ?? 10_000))
  const sql = `SELECT * FROM evidence_conflicts${where.length === 0 ? '' : ` WHERE ${where.join(' AND ')}`}`
    + ' ORDER BY created_at ASC, conflict_id ASC LIMIT ?'
  const rows = store.db.prepare(sql).all(...params, limit) as unknown as EvidenceConflictRow[]
  return rows.map(rowOf)
}

/**
 * 单次解决：只有 OPEN 行可被改。返回是否真的改到（0 行 = 已被解决 / 不存在）。
 *
 * 为什么不查后写：两个并发 resolve 都先读到 OPEN 时会双写；条件 UPDATE 把
 * 「单次解决」交给库的原子性，领域层只负责把 0 行翻译成可判定拒绝。
 */
export function resolveEvidenceConflictRecord(
  store: EngineStore,
  input: {
    conflictId: string
    status: 'RESOLVED' | 'UNRESOLVED'
    resolutionRef: string
    resolvedAt: number
  },
): boolean {
  const result = store.db.prepare(`
    UPDATE evidence_conflicts
       SET status = ?, resolution_ref = ?, resolved_at = ?
     WHERE conflict_id = ? AND status = 'OPEN'
  `).run(input.status, input.resolutionRef, input.resolvedAt, input.conflictId)
  return Number(result.changes) > 0
}

/**
 * 完成门聚合：把未决冲突写成 `residual_risks` 行（确定性、可去重）。
 *
 * 只读 OPEN / UNRESOLVED；RESOLVED 不冒充风险。行前缀固定，便于调用方按 id 去重。
 */
export function evidenceConflictRiskLines(
  conflicts: readonly EvidenceConflictRecord[],
): string[] {
  return conflicts
    .filter((conflict) => conflict.status === 'OPEN' || conflict.status === 'UNRESOLVED')
    .map((conflict) => `未解决来源冲突 ${conflict.conflictId}（${conflict.status}）：${conflict.claim}`)
}

/** 同一任务内按 claim + source_refs 找开着的冲突（生产者工具幂等复用）。 */
export function findOpenEvidenceConflictByClaim(
  store: EngineStore,
  input: { taskId: string; claim: string; sourceRefs: readonly string[] },
): EvidenceConflictRecord | undefined {
  const wanted = [...new Set(input.sourceRefs)].sort()
  return listEvidenceConflictRecords(store, { taskId: input.taskId, statuses: ['OPEN'] })
    .find((conflict) =>
      conflict.claim === input.claim
      && JSON.stringify([...new Set(conflict.sourceRefs)].sort()) === JSON.stringify(wanted))
}
