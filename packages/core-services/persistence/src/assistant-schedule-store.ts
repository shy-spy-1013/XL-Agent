import { randomUUID } from 'node:crypto'
// SQL 里直接写表名（字段权威矩阵的静态扫描按字面表名找写点），与 constants.ts 的表名常量保持一致。
import type { EngineStore } from './engine-store.ts'
import { withImmediateTransaction } from './schema.ts'

/** 单事务执行（到点裁决 + 推进 next_at 必须原子）。 */
export function withAssistantScheduleTransaction<T>(store: EngineStore, run: () => T): T {
  return withImmediateTransaction(store.db, run)
}

export interface AssistantScheduleRow {
  id: string
  kind: string
  status: string
  title: string
  body: string
  ruleJson: string
  sourceSessionId: string | null
  resultSessionId: string | null
  push: boolean
  missedPolicy: string
  nextAt: number | null
  lastFireAt: number | null
  lastResult: string | null
  lastError: string | null
  version: number
  createdAt: number
  updatedAt: number
}

export interface AssistantScheduleFireRow {
  id: string
  scheduleId: string
  occurrenceAt: number
  dueAt: number
  firedAt: number
  status: string
  detail: string | null
  snoozeCount: number
  readAt: number | null
}

type Raw = Record<string, unknown>

const num = (value: unknown): number => (typeof value === 'bigint' ? Number(value) : Number(value))
const numOrNull = (value: unknown): number | null => (value === null || value === undefined ? null : num(value))
const strOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))

function scheduleFromRow(row: Raw): AssistantScheduleRow {
  return {
    id: String(row.id),
    kind: String(row.kind),
    status: String(row.status),
    title: String(row.title),
    body: String(row.body),
    ruleJson: String(row.rule_json),
    sourceSessionId: strOrNull(row.source_session_id),
    resultSessionId: strOrNull(row.result_session_id),
    push: num(row.push) === 1,
    missedPolicy: String(row.missed_policy),
    nextAt: numOrNull(row.next_at),
    lastFireAt: numOrNull(row.last_fire_at),
    lastResult: strOrNull(row.last_result),
    lastError: strOrNull(row.last_error),
    version: num(row.version),
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  }
}

function fireFromRow(row: Raw): AssistantScheduleFireRow {
  return {
    id: String(row.id),
    scheduleId: String(row.schedule_id),
    occurrenceAt: num(row.occurrence_at),
    dueAt: num(row.due_at),
    firedAt: num(row.fired_at),
    status: String(row.status),
    detail: strOrNull(row.detail),
    snoozeCount: num(row.snooze_count),
    readAt: numOrNull(row.read_at),
  }
}

export interface AssistantScheduleInsert {
  id?: string
  kind: string
  status: string
  title: string
  body: string
  ruleJson: string
  sourceSessionId: string | null
  resultSessionId: string | null
  push: boolean
  missedPolicy: string
  nextAt: number | null
  now: number
}

export function insertAssistantSchedule(store: EngineStore, input: AssistantScheduleInsert): AssistantScheduleRow {
  const id = input.id ?? `sch_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  store.db
    .prepare(
      `INSERT INTO assistant_schedules
        (id, kind, status, title, body, rule_json, source_session_id, result_session_id, push, missed_policy,
         next_at, last_fire_at, last_result, last_error, version, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?, ?)`,
    )
    .run(
      id, input.kind, input.status, input.title, input.body, input.ruleJson,
      input.sourceSessionId, input.resultSessionId, input.push ? 1 : 0, input.missedPolicy,
      input.nextAt, input.now, input.now,
    )
  return getAssistantSchedule(store, id)!
}

export function getAssistantSchedule(store: EngineStore, id: string): AssistantScheduleRow | undefined {
  const row = store.db.prepare(`SELECT * FROM assistant_schedules WHERE id = ?`).get(id) as Raw | undefined
  return row === undefined ? undefined : scheduleFromRow(row)
}

/** 列出未软删的规则（按创建时间倒序）。 */
export function listAssistantSchedules(store: EngineStore, options: { includeDeleted?: boolean } = {}): AssistantScheduleRow[] {
  const sql = options.includeDeleted === true
    ? `SELECT * FROM assistant_schedules ORDER BY created_at DESC`
    : `SELECT * FROM assistant_schedules WHERE status <> 'deleted' ORDER BY created_at DESC`
  return (store.db.prepare(sql).all() as Raw[]).map(scheduleFromRow)
}

/** 到期规则：启用中且 next_at ≤ now（走 `(status, next_at)` 索引）。 */
export function listDueAssistantSchedules(store: EngineStore, now: number): AssistantScheduleRow[] {
  return (store.db
    .prepare(`SELECT * FROM assistant_schedules WHERE status = 'active' AND next_at IS NOT NULL AND next_at <= ? ORDER BY next_at`)
    .all(now) as Raw[]).map(scheduleFromRow)
}

export type AssistantSchedulePatch = Partial<Pick<AssistantScheduleRow,
  'status' | 'title' | 'body' | 'ruleJson' | 'resultSessionId' | 'push' | 'missedPolicy' | 'nextAt' | 'lastFireAt' | 'lastResult' | 'lastError'>>

const PATCH_COLUMNS: Record<keyof AssistantSchedulePatch, string> = {
  status: 'status',
  title: 'title',
  body: 'body',
  ruleJson: 'rule_json',
  resultSessionId: 'result_session_id',
  push: 'push',
  missedPolicy: 'missed_policy',
  nextAt: 'next_at',
  lastFireAt: 'last_fire_at',
  lastResult: 'last_result',
  lastError: 'last_error',
}

/** 按字段打补丁并 version+1；返回更新后的行（不存在返回 undefined）。 */
export function updateAssistantSchedule(
  store: EngineStore,
  id: string,
  patch: AssistantSchedulePatch,
  now: number,
  expected?: { version: number; status: string },
): AssistantScheduleRow | undefined {
  const sets: string[] = []
  const values: Array<string | number | null> = []
  for (const [key, column] of Object.entries(PATCH_COLUMNS) as Array<[keyof AssistantSchedulePatch, string]>) {
    if (!(key in patch)) continue
    const value = patch[key]
    sets.push(`${column} = ?`)
    values.push(typeof value === 'boolean' ? (value ? 1 : 0) : (value ?? null) as string | number | null)
  }
  sets.push('version = version + 1', 'updated_at = ?')
  values.push(now, id)
  const guard = expected ? ' AND version = ? AND status = ?' : ''
  if (expected) values.push(expected.version, expected.status)
  const result = store.db.prepare(`UPDATE assistant_schedules SET ${sets.join(', ')} WHERE id = ?${guard}`).run(...values)
  if (result.changes !== 1) return undefined
  return getAssistantSchedule(store, id)
}

export interface AssistantScheduleFireInsert {
  scheduleId: string
  occurrenceAt: number
  dueAt: number
  firedAt: number
  status: string
  detail?: string | null
}

/**
 * 插入一次到点记录；同一 `(schedule_id, occurrence_at)` 已存在时返回 undefined（=已被别处触发）。
 */
export function insertAssistantScheduleFire(store: EngineStore, input: AssistantScheduleFireInsert): AssistantScheduleFireRow | undefined {
  const id = `fire_${randomUUID().replaceAll('-', '').slice(0, 16)}`
  const result = store.db
    .prepare(
      `INSERT OR IGNORE INTO assistant_schedule_fires
        (id, schedule_id, occurrence_at, due_at, fired_at, status, detail, snooze_count, read_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)`,
    )
    .run(id, input.scheduleId, input.occurrenceAt, input.dueAt, input.firedAt, input.status, input.detail ?? null)
  if (num(result.changes) === 0) return undefined
  return getAssistantScheduleFire(store, id)
}

export function getAssistantScheduleFire(store: EngineStore, id: string): AssistantScheduleFireRow | undefined {
  const row = store.db.prepare(`SELECT * FROM assistant_schedule_fires WHERE id = ?`).get(id) as Raw | undefined
  return row === undefined ? undefined : fireFromRow(row)
}

export function updateAssistantScheduleFire(
  store: EngineStore,
  id: string,
  patch: Partial<Pick<AssistantScheduleFireRow, 'status' | 'detail' | 'dueAt' | 'snoozeCount' | 'readAt'>>,
): AssistantScheduleFireRow | undefined {
  const map: Record<string, string> = { status: 'status', detail: 'detail', dueAt: 'due_at', snoozeCount: 'snooze_count', readAt: 'read_at' }
  const sets: string[] = []
  const values: Array<string | number | null> = []
  for (const [key, column] of Object.entries(map)) {
    if (!(key in patch)) continue
    sets.push(`${column} = ?`)
    values.push((patch as Record<string, string | number | null>)[key] ?? null)
  }
  if (sets.length === 0) return getAssistantScheduleFire(store, id)
  values.push(id)
  store.db.prepare(`UPDATE assistant_schedule_fires SET ${sets.join(', ')} WHERE id = ?`).run(...values)
  return getAssistantScheduleFire(store, id)
}

/** 网页到点收件箱：未读、已到显示时间的提醒类到点记录。 */
export function listUnreadAssistantScheduleFires(store: EngineStore, now: number, limit = 20): AssistantScheduleFireRow[] {
  return (store.db
    .prepare(
      `SELECT * FROM assistant_schedule_fires
        WHERE read_at IS NULL AND due_at <= ? AND status = 'reminded'
        ORDER BY due_at DESC LIMIT ?`,
    )
    .all(now, limit) as Raw[]).map(fireFromRow)
}

/** 独立于网页收件箱的 20 条显示上限，避免更早到期的稍后提醒被挤掉。 */
export function listDueSnoozedFires(store: EngineStore, now: number): AssistantScheduleFireRow[] {
  return (store.db.prepare(`
    SELECT * FROM assistant_schedule_fires
    WHERE read_at IS NULL AND due_at <= ? AND status = 'reminded' AND snooze_count > 0
    ORDER BY due_at
  `).all(now) as Raw[]).map(fireFromRow)
}

/** 某条规则最近的到点记录。 */
export function listAssistantScheduleFires(store: EngineStore, scheduleId: string, limit = 10): AssistantScheduleFireRow[] {
  return (store.db
    .prepare(`SELECT * FROM assistant_schedule_fires WHERE schedule_id = ? ORDER BY occurrence_at DESC LIMIT ?`)
    .all(scheduleId, limit) as Raw[]).map(fireFromRow)
}

/** 删除规则时把它未读的提醒一并标记已读（不再弹）。 */
export function markAssistantScheduleFiresRead(store: EngineStore, scheduleId: string, now: number): void {
  store.db
    .prepare(`UPDATE assistant_schedule_fires SET read_at = ? WHERE schedule_id = ? AND read_at IS NULL`)
    .run(now, scheduleId)
}

export function compareAndUpdateAssistantSchedule(
  store: EngineStore, id: string, expected: { version: number; status: string }, patch: AssistantSchedulePatch, now: number,
) {
  return updateAssistantSchedule(store, id, patch, now, expected)
}

export function listPendingDispatchFires(store: EngineStore) {
  return store.db.prepare(`SELECT * FROM assistant_schedule_fires WHERE status IN ('pending_dispatch','dispatching')
    ORDER BY rowid`).all().map(fireFromRow)
}

export function listEnqueuedFires(store: EngineStore) {
  return store.db.prepare("SELECT * FROM assistant_schedule_fires WHERE status='enqueued'").all().map(fireFromRow)
}

export function findAssistantScheduleFire(store: EngineStore, inputId: string) {
  return getAssistantScheduleFire(store, inputId.replace(/^assistant-schedule:/u, ''))
}

export function compareAndUpdateAssistantScheduleFire(
  store: EngineStore, id: string, expectedStatus: string, status: string, detail: string | null,
) {
  return store.db.prepare('UPDATE assistant_schedule_fires SET status=?,detail=? WHERE id=? AND status=?')
    .run(status, detail, id, expectedStatus).changes === 1
}

export function isLatestAssistantScheduleFire(store: EngineStore, fire: AssistantScheduleFireRow) {
  return store.db.prepare('SELECT id FROM assistant_schedule_fires WHERE schedule_id=? ORDER BY rowid DESC LIMIT 1')
    .get(fire.scheduleId)?.id === fire.id
}
