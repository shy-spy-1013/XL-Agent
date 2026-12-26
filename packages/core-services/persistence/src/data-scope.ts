import type { DatabaseSync } from 'node:sqlite'

export const TASK_ATTACHED_TABLES: ReadonlyArray<{ table: string; column: string }> = [
  // 1) 无外键依附的归属行（先删，计数才准确：外键级联会让后续显式 DELETE 变成 0 行）。
  { table: 'authorization_records', column: 'task_id' },
  { table: 'audit_records', column: 'task_id' },
  { table: 'task_domain_events', column: 'task_id' },
  { table: 'agent_decisions', column: 'task_id' },
  { table: 'user_questions', column: 'task_id' },
  { table: 'evidence_conflicts', column: 'task_id' },
  { table: 'policy_snapshots', column: 'task_id' },
  { table: 'working_state_snapshots', column: 'task_id' },
  { table: 'applicable_rule_sets', column: 'task_id' },
  { table: 'rule_enforcement_results', column: 'task_id' },
  { table: 'code_tasks', column: 'task_id' },
  { table: 'code_diffs', column: 'task_id' },
  { table: 'code_feedback', column: 'task_id' },
  { table: 'code_reclaims', column: 'task_id' },
  { table: 'artifact_versions', column: 'task_id' },
  // U9（schema v30）：大文件覆盖的写前快照是**任务侧证据**（随任务数据同生命周期；
  // append-only，清理走删除链，不新增独立清理入口）。
  { table: 'task_write_snapshots', column: 'task_id' },
  { table: 'schedule_occurrences', column: 'task_id' },
  { table: 'task_claims', column: 'task_id' },
  { table: 'notifications', column: 'task_id' },
  { table: 'watchdog_triggers', column: 'task_id' },
  // 2) Step 的子记录（必须先于 task_steps 删，否则被级联吞掉、计数失真）。
  { table: 'side_effect_intents', column: 'task_id' },
  { table: 'checkpoints', column: 'task_id' },
  { table: 'verifier_results', column: 'task_id' },
  { table: 'failure_records', column: 'task_id' },
  { table: 'completion_proposals', column: 'task_id' },
  // 3) 五实体行（tool_calls → runs → task_steps；任务行最后删，外键级联兜底）。
  { table: 'tool_calls', column: 'task_id' },
  { table: 'runs', column: 'task_id' },
  { table: 'task_steps', column: 'task_id' },
  // 4) 任务直属的其余 FK 表。
  { table: 'task_contracts', column: 'task_id' },
  { table: 'plan_revisions', column: 'task_id' },
  { table: 'turns', column: 'task_id' },
  { table: 'usage_ledger', column: 'task_id' },
  { table: 'circuit_events', column: 'task_id' },
  { table: 'degradation_log', column: 'task_id' },
]

/** 明确**不随任务删除**的表（结果里如实列出，用户可另行要求）。 */
export const TASK_PURGE_PRESERVED_TABLES: ReadonlyArray<{ table: string; reason: string }> = [
  { table: 'memories', reason: '结构化记忆 KV：用户长期事实，不属于单个任务' },
  { table: 'memory_assets', reason: '已批准 / 草案的记忆资产：可跨任务复用，不是任务附属数据' },
  { table: 'memory_asset_versions', reason: '记忆版本历史：与资产同生命周期' },
  { table: 'correction_cases', reason: '纠偏原始事实：被已批准记忆的 source_refs 引用（删了会让规则悬空）' },
  { table: 'session_events', reason: '会话日志按会话归属；删任务不删整段会话（会话仍可用于纯聊天）' },
  // K2（schema v29）：知识库写操作事实与写前恢复副本是文件级既成事实，不是任务附属数据。
  // 显式声明「任务清除时保留」——删任务不销毁写审计 / 恢复证据（与 vault 绑定表同口径）。
  { table: 'vault_operations', reason: '知识库写操作事实：按 vault / 文件归属，不是任务附属数据（对账证据）' },
  { table: 'vault_backups', reason: '写前恢复副本：短期安全证据，按 vault 保留；任务清除不销毁' },
]

function placeholders(count: number): string {
  return new Array(count).fill('?').join(', ')
}

function tableExists(db: DatabaseSync, table: string): boolean {
  return db.prepare("SELECT 1 AS hit FROM sqlite_master WHERE name = ?").get(table) !== undefined
}

function columnExists(db: DatabaseSync, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
    .some((row) => String(row.name) === column)
}

/**
 * 删除给定任务的附属行，返回 `{ table: changes }`（只列实际删到行的表）。
 *
 * 顺序：先删子表 / 无外键的归属行，最后删 `tasks`（让外键级联做兜底）。
 * 调用方负责把它包在一个事务里（删除链与 `deletion_records` 同事务）。
 */
export function deleteTaskAttachedRows(
  db: DatabaseSync,
  taskIds: readonly string[],
): { rows: Record<string, number>; total: number } {
  const rows: Record<string, number> = {}
  let total = 0
  if (taskIds.length === 0) return { rows, total }
  for (const entry of TASK_ATTACHED_TABLES) {
    if (!tableExists(db, entry.table)) continue
    if (!columnExists(db, entry.table, entry.column)) continue
    // SQLite 变量上限 999：任务集合很大时分批（个人规模通常一次就够）。
    let changes = 0
    for (let offset = 0; offset < taskIds.length; offset += 500) {
      const chunk = taskIds.slice(offset, offset + 500)
      const statement = db.prepare(
        `DELETE FROM ${entry.table} WHERE ${entry.column} IN (${placeholders(chunk.length)})`,
      )
      changes += Number(statement.run(...chunk).changes)
    }
    if (changes > 0) rows[entry.table] = changes
    total += changes
  }
  if (tableExists(db, 'tasks')) {
    let changes = 0
    for (let offset = 0; offset < taskIds.length; offset += 500) {
      const chunk = taskIds.slice(offset, offset + 500)
      changes += Number(db.prepare(`DELETE FROM tasks WHERE id IN (${placeholders(chunk.length)})`).run(...chunk).changes)
    }
    if (changes > 0) rows.tasks = changes
    total += changes
  }
  return { rows, total }
}

/** 某个任务在哪些会话里留下过执行痕迹（turns 是任务→会话的权威归属）。 */
export function taskSessions(db: DatabaseSync, taskIds: readonly string[]): Array<{ taskId: string; sessionId: string; start: number; end: number }> {
  if (taskIds.length === 0 || !tableExists(db, 'turns')) return []
  const rows: Array<{ taskId: string; sessionId: string; start: number; end: number }> = []
  for (let offset = 0; offset < taskIds.length; offset += 500) {
    const chunk = taskIds.slice(offset, offset + 500)
    // turns 没有 session 列；会话归属取 `tasks.created_session_id`（建单会话）与
    // `schedule_session_id`（定时执行会话）。时间窗取该任务 turns 的 min/max。
    const found = db
      .prepare(
        `SELECT t.id AS task_id, t.created_session_id AS created_session_id,
                t.schedule_session_id AS schedule_session_id,
                (SELECT MIN(created_at) FROM turns WHERE task_id = t.id) AS start_at,
                (SELECT MAX(COALESCE(updated_at, created_at)) FROM turns WHERE task_id = t.id) AS end_at
           FROM tasks t WHERE t.id IN (${placeholders(chunk.length)})`,
      )
      .all(...chunk) as Array<Record<string, unknown>>
    for (const row of found) {
      const start = row.start_at === null || row.start_at === undefined ? 0 : Number(row.start_at)
      const end = row.end_at === null || row.end_at === undefined ? Number.MAX_SAFE_INTEGER : Number(row.end_at)
      for (const candidate of [row.created_session_id, row.schedule_session_id]) {
        if (candidate === null || candidate === undefined) continue
        rows.push({ taskId: String(row.task_id), sessionId: String(candidate), start, end })
      }
    }
  }
  return rows
}

/**
 * 删除三个 FTS 索引里属于这些任务的行。
 *
 * - `task_log_fts` / `artifact_fts`：直接按 task_id；
 * - `event_fts`：会话消息没有 task_id，按「任务 turns 的时间窗 + 会话」删除
 *   （任务执行期间写入的消息）。窗口外的同会话闲聊不删——那不是这个任务的附属数据。
 */
export function deleteTaskFtsRows(
  db: DatabaseSync,
  taskIds: readonly string[],
  windows: ReadonlyArray<{ sessionId: string; start: number; end: number }>,
): Record<string, number> {
  const removed: Record<string, number> = {}
  if (taskIds.length === 0) return removed
  const deleteChunked = (table: string): number => {
    if (!tableExists(db, table)) return 0
    let changes = 0
    for (let offset = 0; offset < taskIds.length; offset += 500) {
      const chunk = taskIds.slice(offset, offset + 500)
      changes += Number(db.prepare(`DELETE FROM ${table} WHERE task_id IN (${placeholders(chunk.length)})`).run(...chunk).changes)
    }
    return changes
  }
  const taskLog = deleteChunked('task_log_fts')
  if (taskLog > 0) removed.task_log_fts = taskLog
  const artifacts = deleteChunked('artifact_fts')
  if (artifacts > 0) removed.artifact_fts = artifacts
  let events = 0
  if (tableExists(db, 'event_fts')) {
    const statement = db.prepare('DELETE FROM event_fts WHERE session_id = ? AND time >= ? AND time <= ?')
    for (const window of windows) {
      events += Number(statement.run(window.sessionId, window.start, window.end).changes)
    }
  }
  if (events > 0) removed.event_fts = events
  return removed
}

/** 导出副本里「只保留范围内任务」的裁剪（派生索引只按剩下的会话 / 任务清理）。 */
export function pruneDatabaseToTasks(db: DatabaseSync, taskIds: readonly string[]): Record<string, number> {
  const removed: Record<string, number> = {}
  if (taskIds.length === 0) return removed
  // 范围任务放进临时表：避免 IN (...) 的变量上限，也让 NOT IN 在任意规模下都正确。
  db.exec('CREATE TEMP TABLE IF NOT EXISTS __export_scope_tasks (id TEXT PRIMARY KEY)')
  db.exec('DELETE FROM __export_scope_tasks')
  const insertScope = db.prepare('INSERT OR IGNORE INTO __export_scope_tasks (id) VALUES (?)')
  for (const taskId of taskIds) insertScope.run(taskId)
  try {
    for (const entry of TASK_ATTACHED_TABLES) {
      if (!tableExists(db, entry.table)) continue
      if (!columnExists(db, entry.table, entry.column)) continue
      // 可空 task_id 的行（会话级审计 / 纯聊天 usage 等）`NOT IN` 天然不命中，保持原样。
      const changes = Number(
        db.prepare(`DELETE FROM ${entry.table} WHERE ${entry.column} NOT IN (SELECT id FROM __export_scope_tasks)`).run().changes,
      )
      if (changes > 0) removed[entry.table] = changes
    }
    const tasks = Number(
      db.prepare('DELETE FROM tasks WHERE id NOT IN (SELECT id FROM __export_scope_tasks)').run().changes,
    )
    if (tasks > 0) removed.tasks = tasks
  } finally {
    db.exec('DROP TABLE IF EXISTS __export_scope_tasks')
  }
  // 会话：只保留仍有任务归属（created_session_id / schedule_session_id）的会话。
  if (tableExists(db, 'sessions')) {
    const sessions = Number(
      db.prepare(
        `DELETE FROM sessions WHERE id <> '__engine__'
           AND id NOT IN (SELECT created_session_id FROM tasks WHERE created_session_id IS NOT NULL
                          UNION SELECT schedule_session_id FROM tasks WHERE schedule_session_id IS NOT NULL)`,
      ).run().changes,
    )
    if (sessions > 0) removed.sessions = sessions
  }
  if (tableExists(db, 'compaction_records')) {
    const compactions = Number(
      db.prepare('DELETE FROM compaction_records WHERE session_id NOT IN (SELECT id FROM sessions)').run().changes,
    )
    if (compactions > 0) removed.compaction_records = compactions
  }
  for (const table of ['event_fts', 'task_log_fts', 'artifact_fts']) {
    if (!tableExists(db, table)) continue
    const changes = table === 'event_fts'
      ? Number(db.prepare('DELETE FROM event_fts WHERE session_id NOT IN (SELECT id FROM sessions)').run().changes)
      : Number(db.prepare(`DELETE FROM ${table} WHERE task_id NOT IN (SELECT id FROM tasks)`).run().changes)
    if (changes > 0) removed[table] = changes
  }
  return removed
}
