import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SessionFileView } from '@personal/session-files/contract'
import {
  DEFAULT_MAX_BG_TASK_STEPS,
  type AssistantTaskSource,
  type AssistantTaskStatus,
  type AssistantTaskTimelineEntry,
  type AssistantTaskView,
} from './contract.ts'

/**
 * 阶段 1a · 晓灵后台长任务独立持久账本（`assistant-tasks.db`）。
 *
 * 与 `assistant-episodes.db` 同级存放（无持久化时退回 `:memory:`），不修改主库 schema v33。
 */

export interface AssistantTaskStoreOptions {
  readonly dbPath: string
  readonly now?: () => number
}

interface RawTaskRow {
  id: string
  source_session_id: string
  source_session_title: string
  title: string
  goal: string
  source?: string | null
  schedule_id?: string | null
  episode_id?: string | null
  origin_device_id?: string | null
  origin_channel?: string | null
  status: string
  step: number
  max_steps: number
  current_step_text: string
  coarse_phase?: string | null
  model_label: string
  summary: string
  bullets_json: string
  full_report: string
  files_json: string
  timeline_json: string
  error_friendly: string | null
  error_tech: string | null
  source_turn: number | null
  started_at: number | null
  completed_at: number | null
  read_at: number | null
  attempt: number
  created_at: number
  updated_at: number
}

export interface InsertAssistantTaskInput {
  idempotencyKey?: string
  readonly id: string
  readonly sourceSessionId: string
  readonly sourceSessionTitle: string
  readonly title: string
  readonly goal: string
  readonly afterApproval?: string
  readonly source?: AssistantTaskSource
  readonly scheduleId?: string | null
  readonly episodeId?: string | null
  readonly originDeviceId?: string | null
  readonly originChannel?: string | null
  readonly status?: AssistantTaskStatus
  readonly maxSteps?: number
  readonly currentStepText: string
  readonly coarsePhase?: string
  readonly modelLabel?: string
  readonly timeline?: readonly AssistantTaskTimelineEntry[]
  readonly sourceTurn: number | null
  readonly now: number
}

interface TaskApproval {
  actionNo: number
  approvalPhase: 'open' | 'readonly' | 'closed'
  afterApproval: string
}

export interface UpdateAssistantTaskPatch extends Partial<TaskApproval> {
  readonly goal?: string
  readonly source?: AssistantTaskSource
  readonly scheduleId?: string | null
  readonly episodeId?: string | null
  readonly originDeviceId?: string | null
  readonly originChannel?: string | null
  readonly status?: AssistantTaskStatus
  readonly step?: number
  readonly maxSteps?: number
  readonly currentStepText?: string
  readonly coarsePhase?: string
  readonly modelLabel?: string
  readonly summary?: string
  readonly bullets?: readonly string[]
  readonly fullReport?: string
  readonly files?: readonly SessionFileView[]
  readonly timeline?: readonly AssistantTaskTimelineEntry[]
  readonly errorFriendly?: string | null
  readonly errorTech?: string | null
  readonly startedAt?: number | null
  readonly completedAt?: number | null
  readonly readAt?: number | null
  readonly attempt?: number
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function toTaskView(row: RawTaskRow): AssistantTaskView {
  const status = (
    row.status === 'queued'
    || row.status === 'running'
    || row.status === 'waiting_approval'
    || row.status === 'done'
    || row.status === 'failed'
    || row.status === 'cancelled'
      ? row.status
      : 'failed'
  ) satisfies AssistantTaskStatus
  const source: AssistantTaskSource = row.source === 'schedule' ? 'schedule' : 'manual'
  const coarsePhase = typeof row.coarse_phase === 'string' && row.coarse_phase.trim().length > 0
    ? row.coarse_phase.trim()
    : (status === 'done'
      ? '已完成'
      : status === 'failed'
        ? '未完成'
        : status === 'cancelled'
          ? '已取消'
          : status === 'waiting_approval'
            ? '等待你确认'
            : status === 'queued'
              ? '准备开始'
              : '正在查资料与整理')
  return {
    id: row.id,
    sourceSessionId: row.source_session_id,
    sourceSessionTitle: row.source_session_title,
    title: row.title,
    goal: row.goal,
    source,
    scheduleId: typeof row.schedule_id === 'string' && row.schedule_id.length > 0 ? row.schedule_id : null,
    episodeId: typeof row.episode_id === 'string' && row.episode_id.length > 0 ? row.episode_id : null,
    originDeviceId: typeof row.origin_device_id === 'string' && row.origin_device_id.length > 0 ? row.origin_device_id : null,
    originChannel: typeof row.origin_channel === 'string' && row.origin_channel.length > 0 ? row.origin_channel : null,
    status,
    step: Number(row.step),
    maxSteps: Number(row.max_steps),
    currentStepText: row.current_step_text,
    coarsePhase,
    modelLabel: row.model_label,
    summary: row.summary,
    bullets: parseJsonArray<string>(row.bullets_json),
    fullReport: row.full_report,
    files: parseJsonArray<SessionFileView>(row.files_json),
    timeline: parseJsonArray<AssistantTaskTimelineEntry>(row.timeline_json),
    errorFriendly: row.error_friendly,
    errorTech: row.error_tech,
    sourceTurn: row.source_turn === null ? null : Number(row.source_turn),
    startedAt: row.started_at === null ? null : Number(row.started_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
    readAt: row.read_at === null ? null : Number(row.read_at),
    attempt: Number(row.attempt),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

export class AssistantTaskStore {
  private readonly db: DatabaseSync
  private readonly now: () => number
  private closed = false

  constructor(options: AssistantTaskStoreOptions) {
    this.now = options.now ?? Date.now
    if (options.dbPath !== ':memory:') {
      mkdirSync(dirname(options.dbPath), { recursive: true })
    }
    this.db = new DatabaseSync(options.dbPath)
    if (options.dbPath !== ':memory:') {
      try {
        chmodSync(options.dbPath, 0o600)
      } catch {
        // 个别测试夹具文件系统不支持 chmod 时忽略
      }
      this.db.exec('PRAGMA journal_mode = WAL;')
    }
    this.db.exec('PRAGMA busy_timeout = 5000;')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS assistant_background_tasks (
        id TEXT PRIMARY KEY,
        source_session_id TEXT NOT NULL,
        source_session_title TEXT NOT NULL,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'manual',
        schedule_id TEXT,
        episode_id TEXT,
        origin_device_id TEXT,
        origin_channel TEXT,
        status TEXT NOT NULL,
        step INTEGER NOT NULL DEFAULT 0,
        max_steps INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_BG_TASK_STEPS},
        current_step_text TEXT NOT NULL,
        coarse_phase TEXT NOT NULL DEFAULT '准备开始',
        model_label TEXT NOT NULL DEFAULT '',
        summary TEXT NOT NULL DEFAULT '',
        bullets_json TEXT NOT NULL DEFAULT '[]',
        full_report TEXT NOT NULL DEFAULT '',
        files_json TEXT NOT NULL DEFAULT '[]',
        timeline_json TEXT NOT NULL DEFAULT '[]',
        error_friendly TEXT,
        error_tech TEXT,
        source_turn INTEGER,
        started_at INTEGER,
        completed_at INTEGER,
        read_at INTEGER,
        attempt INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;

      CREATE INDEX IF NOT EXISTS assistant_bg_tasks_status_idx
        ON assistant_background_tasks (status, updated_at DESC);

      CREATE INDEX IF NOT EXISTS assistant_bg_tasks_session_idx
        ON assistant_background_tasks (source_session_id, created_at DESC);
    `)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.ensureColumns()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private ensureColumns(): void {
    const existing = new Set(
      (this.db.prepare('PRAGMA table_info(assistant_background_tasks)').all() as Array<{ name: string }>)
        .map((col) => col.name),
    )
    const additions: Array<[string, string]> = [
      ['idempotency_key', 'ALTER TABLE assistant_background_tasks ADD COLUMN idempotency_key TEXT'],
      ['action_no', 'ALTER TABLE assistant_background_tasks ADD COLUMN action_no INTEGER NOT NULL DEFAULT 1'],
      ['approval_phase', "ALTER TABLE assistant_background_tasks ADD COLUMN approval_phase TEXT NOT NULL DEFAULT 'open'"],
      ['after_approval', "ALTER TABLE assistant_background_tasks ADD COLUMN after_approval TEXT NOT NULL DEFAULT ''"],
      ['source', "ALTER TABLE assistant_background_tasks ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'"],
      ['schedule_id', 'ALTER TABLE assistant_background_tasks ADD COLUMN schedule_id TEXT'],
      ['episode_id', 'ALTER TABLE assistant_background_tasks ADD COLUMN episode_id TEXT'],
      ['coarse_phase', "ALTER TABLE assistant_background_tasks ADD COLUMN coarse_phase TEXT NOT NULL DEFAULT '准备开始'"],
      ['origin_device_id', 'ALTER TABLE assistant_background_tasks ADD COLUMN origin_device_id TEXT'],
      ['origin_channel', 'ALTER TABLE assistant_background_tasks ADD COLUMN origin_channel TEXT'],
    ]
    for (const [col, ddl] of additions) {
      if (!existing.has(col)) this.db.exec(ddl)
    }
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS assistant_bg_tasks_idem_uidx
      ON assistant_background_tasks(idempotency_key) WHERE idempotency_key IS NOT NULL`)
    if (!existing.has('approval_phase')) {
      // 旧版成功回调把结果拼入目标。迁移后即使重试，也只能做只读收尾。
      this.db.exec("UPDATE assistant_background_tasks SET approval_phase='readonly' WHERE instr(goal,'【审批结果（已由系统处理')>0")
    }
  }

  findByIdempotencyKey(key: string) {
    const row = this.db.prepare('SELECT * FROM assistant_background_tasks WHERE idempotency_key=?').get(key)
    return row && toTaskView(row as unknown as RawTaskRow)
  }

  idempotencyKey(id: string) {
    const key = this.db.prepare('SELECT idempotency_key FROM assistant_background_tasks WHERE id=?').get(id)?.idempotency_key
    return typeof key === 'string' ? key : undefined
  }

  insertTask(input: InsertAssistantTaskInput): AssistantTaskView {
    const status = input.status ?? 'queued'
    const maxSteps = input.maxSteps ?? DEFAULT_MAX_BG_TASK_STEPS
    const timeline = JSON.stringify(input.timeline ?? [])
    const inserted = this.db.prepare(`
      INSERT INTO assistant_background_tasks (
        idempotency_key,
        id, source_session_id, source_session_title, title, goal, source, schedule_id, episode_id, origin_device_id, origin_channel,
        status, step, max_steps, current_step_text, coarse_phase, model_label,
        summary, bullets_json, full_report, files_json, timeline_json,
        error_friendly, error_tech, source_turn, started_at, completed_at,
        read_at, attempt, after_approval, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, '', '[]', '', '[]', ?, NULL, NULL, ?, NULL, NULL, NULL, 1, ?, ?, ?)
      ON CONFLICT(idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    `).run(
      input.idempotencyKey ?? null,
      input.id,
      input.sourceSessionId,
      input.sourceSessionTitle,
      input.title,
      input.goal,
      input.source ?? 'manual',
      input.scheduleId ?? null,
      input.episodeId ?? null,
      input.originDeviceId ?? null,
      input.originChannel ?? null,
      status,
      maxSteps,
      input.currentStepText,
      input.coarsePhase ?? '准备开始',
      input.modelLabel ?? '',
      timeline,
      input.sourceTurn,
      input.afterApproval ?? '',
      input.now,
      input.now,
    )
    return inserted.changes ? this.getTask(input.id)! : this.findByIdempotencyKey(input.idempotencyKey!)!
  }

  taskApproval(id: string): TaskApproval | undefined {
    if (this.closed) return undefined
    return this.db.prepare(`SELECT action_no AS actionNo, approval_phase AS approvalPhase, after_approval AS afterApproval
      FROM assistant_background_tasks WHERE id=?`).get(id) as unknown as TaskApproval | undefined
  }

  getTask(id: string): AssistantTaskView | undefined {
    if (this.closed) return undefined
    const row = this.db
      .prepare('SELECT * FROM assistant_background_tasks WHERE id = ?')
      .get(id) as RawTaskRow | undefined
    return row === undefined ? undefined : toTaskView(row)
  }

  listWaitingApprovalTasks(): AssistantTaskView[] {
    const rows = this.db.prepare("SELECT * FROM assistant_background_tasks WHERE status='waiting_approval'").all() as unknown as RawTaskRow[]
    return rows.map(toTaskView)
  }

  listTasks(limit = 100): AssistantTaskView[] {
    if (this.closed) return []
    const rows = this.db
      .prepare('SELECT * FROM assistant_background_tasks ORDER BY created_at DESC LIMIT ?')
      .all(limit) as unknown as RawTaskRow[]
    return rows.map(toTaskView)
  }

  listTasksBySession(sessionId: string, limit = 10): AssistantTaskView[] {
    if (this.closed) return []
    const rows = this.db
      .prepare('SELECT * FROM assistant_background_tasks WHERE source_session_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(sessionId, limit) as unknown as RawTaskRow[]
    return rows.map(toTaskView)
  }

  // 先筛选活跃任务再限量，较新的完成记录不能挤掉仍在处理的任务。
  listActiveTasksBySession(sessionId: string, limit: number): AssistantTaskView[] {
    if (this.closed) return []
    const rows = this.db.prepare(`
      SELECT * FROM assistant_background_tasks
      WHERE source_session_id = ? AND status IN ('queued', 'running', 'waiting_approval')
      ORDER BY created_at DESC LIMIT ?
    `).all(sessionId, limit) as unknown as RawTaskRow[]
    return rows.map(toTaskView)
  }

  nextQueuedTask(source?: AssistantTaskSource): AssistantTaskView | undefined {
    if (this.closed) return undefined
    const row = (source === undefined
      ? this.db
          .prepare("SELECT * FROM assistant_background_tasks WHERE status = 'queued' ORDER BY created_at ASC LIMIT 1")
          .get()
      : this.db
          .prepare("SELECT * FROM assistant_background_tasks WHERE status = 'queued' AND source = ? ORDER BY created_at ASC LIMIT 1")
          .get(source)) as RawTaskRow | undefined
    return row === undefined ? undefined : toTaskView(row)
  }

  updateTask(id: string, patch: UpdateAssistantTaskPatch, now = this.now()): AssistantTaskView | undefined {
    if (this.closed) return undefined
    const current = this.getTask(id)
    if (current === undefined) return undefined
    this.db.prepare(`
      UPDATE assistant_background_tasks
         SET goal = ?,
             source = ?,
             schedule_id = ?,
             episode_id = ?,
             origin_device_id = ?,
             origin_channel = ?,
             status = ?,
             step = ?,
             max_steps = ?,
             current_step_text = ?,
             coarse_phase = ?,
             model_label = ?,
             summary = ?,
             bullets_json = ?,
             full_report = ?,
             files_json = ?,
             timeline_json = ?,
             error_friendly = ?,
             error_tech = ?,
             started_at = ?,
             completed_at = ?,
             read_at = ?,
             attempt = ?,
             action_no = COALESCE(?, action_no),
             approval_phase = COALESCE(?, approval_phase),
             after_approval = COALESCE(?, after_approval),
             updated_at = ?
       WHERE id = ?
    `).run(
      patch.goal ?? current.goal,
      patch.source ?? current.source,
      patch.scheduleId !== undefined ? patch.scheduleId : current.scheduleId,
      patch.episodeId !== undefined ? patch.episodeId : current.episodeId,
      patch.originDeviceId !== undefined ? patch.originDeviceId : current.originDeviceId,
      patch.originChannel !== undefined ? patch.originChannel : current.originChannel,
      patch.status ?? current.status,
      patch.step ?? current.step,
      patch.maxSteps ?? current.maxSteps,
      patch.currentStepText ?? current.currentStepText,
      patch.coarsePhase ?? current.coarsePhase,
      patch.modelLabel ?? current.modelLabel,
      patch.summary ?? current.summary,
      JSON.stringify(patch.bullets ?? current.bullets),
      patch.fullReport ?? current.fullReport,
      JSON.stringify(patch.files ?? current.files),
      JSON.stringify(patch.timeline ?? current.timeline),
      patch.errorFriendly !== undefined ? patch.errorFriendly : current.errorFriendly,
      patch.errorTech !== undefined ? patch.errorTech : current.errorTech,
      patch.startedAt !== undefined ? patch.startedAt : current.startedAt,
      patch.completedAt !== undefined ? patch.completedAt : current.completedAt,
      patch.readAt !== undefined ? patch.readAt : current.readAt,
      patch.attempt ?? current.attempt,
      patch.actionNo ?? null,
      patch.approvalPhase ?? null,
      patch.afterApproval ?? null,
      now,
      id,
    )
    return this.getTask(id)
  }

  markRead(id: string, now = this.now()): AssistantTaskView | undefined {
    if (this.closed) return undefined
    const current = this.getTask(id)
    if (current === undefined) return undefined
    if (current.readAt !== null) return current
    return this.updateTask(id, { readAt: now }, now)
  }

  /** 服务重启恢复：将上次进程中断时遗留的 queued / running 任务诚实标为 failed，供一键重试。 */
  recoverInterruptedTasks(now = this.now()): AssistantTaskView[] {
    if (this.closed) return []
    const rows = this.db
      .prepare("SELECT * FROM assistant_background_tasks WHERE status IN ('queued', 'running') ORDER BY created_at ASC")
      .all() as unknown as RawTaskRow[]
    const recovered: AssistantTaskView[] = []
    const friendly = '服务器刚才重启，这项后台任务没来得及跑完（已保存当时进度，点「一键重试」可重新执行）。'
    for (const raw of rows) {
      const view = toTaskView(raw)
      const baseMs = view.startedAt ?? view.createdAt
      const elapsedSec = Math.max(0, Math.round((now - baseMs) / 1000))
      const cleanedTimeline = view.timeline.map((item) => (item.state === 'running' ? { ...item, state: 'done' as const } : item))
      cleanedTimeline.push({ at: now, elapsedSec, text: friendly, state: 'failed' })
      const updated = this.updateTask(view.id, {
        status: 'failed',
        currentStepText: '服务重启中断，可点击「一键重试」',
        timeline: cleanedTimeline,
        errorFriendly: friendly,
        errorTech: `SERVER_RESTART_INTERRUPTED · previous_status=${view.status} · step=${view.step}/${view.maxSteps}`,
        completedAt: now,
        readAt: null,
      }, now)
      if (updated !== undefined) recovered.push(updated)
    }
    return recovered
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}
