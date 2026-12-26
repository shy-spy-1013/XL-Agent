import type { EngineStore } from './engine-store.ts'


// ───────────────────────── skills（扫描索引） ─────────────────────────

/** Skill 的权限清单（frontmatter `permissions`）；缺省两项都为空 = 不申请任何披露。 */
export interface SkillPermissionsRecord {
  tools: string[]
  scopes: string[]
}

export interface SkillRecord {
  skillId: string
  version: string
  /** ACTIVE / DISABLED（运行时只认这两个值；未知值 fail loud）。 */
  state: string
  scope: string
  description: string
  /** `SKILL.md` 内容的 sha256（扫描器用来判断是否需要更新索引）。 */
  entryDigest: string
  permissions: SkillPermissionsRecord
  /** 辅助文件清单：`{kind, path, bytes}`（只登记，不读正文）。 */
  auxFiles: Array<{ kind: string; path: string; bytes: number }>
  /** v26：是否人工加入白名单（0/1 的库内真值；生效还要看 digest 与 ACTIVE）。 */
  whitelisted: boolean
  /** v26：进白名单时的**目录 digest**（SKILL.md + references/scripts/assets 内容）；从未确认过 = null。 */
  whitelistDigest: string | null
  /** v26：最近一次人工确认时间（毫秒）；从未确认过 = null。 */
  whitelistedAt: number | null
  /** v26：最近一次人工确认的 actor；从未确认过 = null。 */
  whitelistedBy: string | null
  createdAt: number
  updatedAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function decodeJson(text: string, column: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error(`${column} 不是合法 JSON（库内 JSON 不可信）`)
  }
}

function textArray(value: unknown, column: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new Error(`${column} 必须是字符串数组（库内 JSON 不可信）`)
  }
  return value
}

function skillFromRow(row: Record<string, unknown>): SkillRecord {
  const permissions = decodeJson(String(row.permissions), `skills.permissions`)
  const auxFiles = decodeJson(String(row.aux_files), `skills.aux_files`)
  if (!isRecord(permissions)) throw new Error(`skills.permissions 必须是对象（库内 JSON 不可信）`)
  if (!Array.isArray(auxFiles)) throw new Error(`skills.aux_files 必须是数组（库内 JSON 不可信）`)
  const aux = auxFiles.map((item) => {
    if (!isRecord(item) || typeof item.kind !== 'string' || typeof item.path !== 'string') {
      throw new Error(`skills.aux_files 条目形状非法（库内 JSON 不可信）`)
    }
    return { kind: item.kind, path: item.path, bytes: Number(item.bytes ?? 0) }
  })
  return {
    skillId: String(row.skill_id),
    version: String(row.version),
    state: String(row.state),
    scope: String(row.scope),
    description: String(row.description),
    entryDigest: String(row.entry_digest),
    permissions: {
      tools: textArray(permissions.tools ?? [], `skills.permissions.tools`),
      scopes: textArray(permissions.scopes ?? [], `skills.permissions.scopes`),
    },
    auxFiles: aux,
    // v26 列：同版本缺列修复保证存在；仍按 undefined 安全兜底（最小夹具 / 只读旧库）。
    whitelisted: Number(row.whitelisted ?? 0) === 1,
    whitelistDigest: row.whitelist_digest === null || row.whitelist_digest === undefined
      ? null
      : String(row.whitelist_digest),
    whitelistedAt: row.whitelisted_at === null || row.whitelisted_at === undefined ? null : Number(row.whitelisted_at),
    whitelistedBy: row.whitelisted_by === null || row.whitelisted_by === undefined ? null : String(row.whitelisted_by),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

/**
 * 扫描索引写入的输入：白名单四列**归白名单命令单独维护**，扫描不得覆盖。
 * 这就是为什么这里显式 Omit 它们（而不是让调用方每次记得传旧值）。
 */
export type SkillUpsertInput = Omit<
  SkillRecord,
  'createdAt' | 'updatedAt' | 'whitelisted' | 'whitelistDigest' | 'whitelistedAt' | 'whitelistedBy'
> & { updatedAt: number }

export function getSkillRecord(store: EngineStore, skillId: string): SkillRecord | undefined {
  const row = store.db.prepare(`SELECT * FROM skills WHERE skill_id = ?`).get(skillId) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : skillFromRow(row)
}

export function listSkillRecords(store: EngineStore, filter: { state?: string } = {}): SkillRecord[] {
  const rows = (filter.state === undefined
    ? store.db.prepare(`SELECT * FROM skills ORDER BY skill_id`).all()
    : store.db.prepare(`SELECT * FROM skills WHERE state = ? ORDER BY skill_id`).all(filter.state)) as
    Array<Record<string, unknown>>
  return rows.map(skillFromRow)
}

/** 扫描索引写入：已存在则保留 `created_at`，更新其余字段。返回是否是首次登记。 */
export function upsertSkillRecord(store: EngineStore, record: SkillUpsertInput): { created: boolean } {
  const existing = getSkillRecord(store, record.skillId)
  if (existing === undefined) {
    store.db
      .prepare(
        `INSERT INTO skills
          (skill_id, version, state, scope, description, entry_digest, permissions, aux_files, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.skillId,
        record.version,
        record.state,
        record.scope,
        record.description,
        record.entryDigest,
        JSON.stringify(record.permissions),
        JSON.stringify(record.auxFiles),
        record.updatedAt,
        record.updatedAt,
      )
    return { created: true }
  }
  store.db
    .prepare(
      `UPDATE skills
          SET version = ?, state = ?, scope = ?, description = ?, entry_digest = ?, permissions = ?,
              aux_files = ?, updated_at = ?
        WHERE skill_id = ?`,
    )
    .run(
      record.version,
      record.state,
      record.scope,
      record.description,
      record.entryDigest,
      JSON.stringify(record.permissions),
      JSON.stringify(record.auxFiles),
      record.updatedAt,
      record.skillId,
    )
  return { created: false }
}

/** 启用 / 禁用（只改状态与时间）；返回更新前后的状态（不存在 → undefined）。 */
export function setSkillState(
  store: EngineStore,
  skillId: string,
  state: 'ACTIVE' | 'DISABLED',
  updatedAt: number,
): { previousState: string; state: string } | undefined {
  const existing = getSkillRecord(store, skillId)
  if (existing === undefined) return undefined
  if (existing.state !== state) {
    store.db
      .prepare(`UPDATE skills SET state = ?, updated_at = ? WHERE skill_id = ?`)
      .run(state, updatedAt, skillId)
  }
  return { previousState: existing.state, state }
}

/**
 * 白名单开关（v26）：**只**改白名单四列与 `updated_at`，不碰启用状态 / 扫描索引。
 *
 * - 加入：写入当时的目录 digest（`digest` 必填）+ actor + 时间；
 * - 移出：四列一起清空（`whitelist_digest` 置 NULL），历史只由审计行保留；
 * - 返回更新前的白名单事实（存在性由调用方先判；这里返回 undefined 表示行不存在）。
 *
 * 为什么不在 `upsertSkillRecord` 里顺带写：扫描是索引重建，白名单是人工决策——
 * 两者混在一起会让「改一个脚本文件」悄悄冲掉确认记录。
 */
export function setSkillWhitelist(
  store: EngineStore,
  skillId: string,
  input: { whitelisted: boolean; digest: string | null; actor: string; now: number },
): { previousWhitelisted: boolean; previousDigest: string | null } | undefined {
  const existing = getSkillRecord(store, skillId)
  if (existing === undefined) return undefined
  store.db
    .prepare(
      `UPDATE skills
          SET whitelisted = ?, whitelist_digest = ?, whitelisted_at = ?, whitelisted_by = ?, updated_at = ?
        WHERE skill_id = ?`,
    )
    .run(
      input.whitelisted ? 1 : 0,
      input.whitelisted ? input.digest : null,
      input.whitelisted ? input.now : null,
      input.whitelisted ? input.actor : null,
      input.now,
      skillId,
    )
  return { previousWhitelisted: existing.whitelisted, previousDigest: existing.whitelistDigest }
}

// ───────────────────────── workflow_runs ─────────────────────────

export const WORKFLOW_RUN_STATES = ['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const
export type WorkflowRunState = (typeof WORKFLOW_RUN_STATES)[number]

export const WORKFLOW_RUN_STEP_STATES = ['PENDING', 'RUNNING', 'SUCCEEDED', 'SKIPPED', 'FAILED'] as const
export type WorkflowRunStepState = (typeof WORKFLOW_RUN_STEP_STATES)[number]

export interface WorkflowRunRecord {
  id: string
  specAssetId: string
  specVersion: number
  state: string
  /** 启动时填写的输入槽（原样 JSON；版本钉的一部分）。 */
  inputs: Record<string, unknown>
  /** 当前步骤 id（与 fixed_steps 的 step_id 同域）；null = 尚未开始 / 已结束。 */
  currentStep: string | null
  taskId: string
  createdAt: number
  updatedAt: number
}

export interface WorkflowRunStepRecord {
  workflowRunId: string
  stepId: string
  ordinal: number
  state: string
  /** 模型轮做出的分支选择（留痕）；null = 无分支 / 尚未选择。 */
  branchId: string | null
  /** 映射到的真实 Task 步骤 id（执行走既有 AgentLoop + run_command）。 */
  taskStepId: string | null
  startedAt: number | null
  finishedAt: number | null
}

function workflowRunFromRow(row: Record<string, unknown>): WorkflowRunRecord {
  const inputs = decodeJson(String(row.inputs), `workflow_runs.inputs`)
  if (!isRecord(inputs)) throw new Error(`workflow_runs.inputs 必须是对象（库内 JSON 不可信）`)
  return {
    id: String(row.id),
    specAssetId: String(row.spec_asset_id),
    specVersion: Number(row.spec_version),
    state: String(row.state),
    inputs,
    currentStep: row.current_step === null || row.current_step === undefined ? null : String(row.current_step),
    taskId: String(row.task_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function workflowRunStepFromRow(row: Record<string, unknown>): WorkflowRunStepRecord {
  return {
    workflowRunId: String(row.workflow_run_id),
    stepId: String(row.step_id),
    ordinal: Number(row.ordinal),
    state: String(row.state),
    branchId: row.branch_id === null || row.branch_id === undefined ? null : String(row.branch_id),
    taskStepId: row.task_step_id === null || row.task_step_id === undefined ? null : String(row.task_step_id),
    startedAt: row.started_at === null || row.started_at === undefined ? null : Number(row.started_at),
    finishedAt: row.finished_at === null || row.finished_at === undefined ? null : Number(row.finished_at),
  }
}

export function insertWorkflowRunRecord(store: EngineStore, record: WorkflowRunRecord): void {
  store.db
    .prepare(
      `INSERT INTO workflow_runs
        (id, spec_asset_id, spec_version, state, inputs, current_step, task_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      record.id,
      record.specAssetId,
      record.specVersion,
      record.state,
      JSON.stringify(record.inputs),
      record.currentStep,
      record.taskId,
      record.createdAt,
      record.updatedAt,
    )
}

export function getWorkflowRunRecord(store: EngineStore, id: string): WorkflowRunRecord | undefined {
  const row = store.db.prepare(`SELECT * FROM workflow_runs WHERE id = ?`).get(id) as
    | Record<string, unknown>
    | undefined
  return row === undefined ? undefined : workflowRunFromRow(row)
}

export function findWorkflowRunByTask(store: EngineStore, taskId: string): WorkflowRunRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM workflow_runs WHERE task_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`)
    .get(taskId) as Record<string, unknown> | undefined
  return row === undefined ? undefined : workflowRunFromRow(row)
}

export function listWorkflowRunRecords(
  store: EngineStore,
  filter: { taskId?: string; state?: string; limit?: number } = {},
): WorkflowRunRecord[] {
  const clauses: string[] = []
  const values: string[] = []
  if (filter.taskId !== undefined) {
    clauses.push('task_id = ?')
    values.push(filter.taskId)
  }
  if (filter.state !== undefined) {
    clauses.push('state = ?')
    values.push(filter.state)
  }
  const limit = Math.max(1, Math.trunc(filter.limit ?? 200))
  const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`
  const rows = store.db
    .prepare(`SELECT * FROM workflow_runs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...values, limit) as Array<Record<string, unknown>>
  return rows.map(workflowRunFromRow)
}

export function updateWorkflowRunRecord(
  store: EngineStore,
  id: string,
  patch: { state?: string; currentStep?: string | null; updatedAt: number },
): void {
  const existing = getWorkflowRunRecord(store, id)
  if (existing === undefined) throw new Error(`workflow_run 不存在：${id}`)
  store.db
    .prepare(`UPDATE workflow_runs SET state = ?, current_step = ?, updated_at = ? WHERE id = ?`)
    .run(
      patch.state ?? existing.state,
      patch.currentStep === undefined ? existing.currentStep : patch.currentStep,
      patch.updatedAt,
      id,
    )
}

export function insertWorkflowRunStepRecords(store: EngineStore, records: readonly WorkflowRunStepRecord[]): void {
  const statement = store.db.prepare(
    `INSERT INTO workflow_run_steps
      (workflow_run_id, step_id, ordinal, state, branch_id, task_step_id, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  for (const record of records) {
    statement.run(
      record.workflowRunId,
      record.stepId,
      record.ordinal,
      record.state,
      record.branchId,
      record.taskStepId,
      record.startedAt,
      record.finishedAt,
    )
  }
}

export function listWorkflowRunStepRecords(store: EngineStore, workflowRunId: string): WorkflowRunStepRecord[] {
  const rows = store.db
    .prepare(
      `SELECT * FROM workflow_run_steps
        WHERE workflow_run_id = ?
        ORDER BY ordinal, step_id`,
    )
    .all(workflowRunId) as Array<Record<string, unknown>>
  return rows.map(workflowRunStepFromRow)
}

export function updateWorkflowRunStepRecord(
  store: EngineStore,
  workflowRunId: string,
  stepId: string,
  patch: {
    state?: string
    branchId?: string | null
    startedAt?: number | null
    finishedAt?: number | null
  },
): void {
  const row = store.db
    .prepare(`SELECT * FROM workflow_run_steps WHERE workflow_run_id = ? AND step_id = ?`)
    .get(workflowRunId, stepId) as Record<string, unknown> | undefined
  if (row === undefined) throw new Error(`workflow_run_step 不存在：${workflowRunId}/${stepId}`)
  const existing = workflowRunStepFromRow(row)
  store.db
    .prepare(
      `UPDATE workflow_run_steps
          SET state = ?, branch_id = ?, started_at = ?, finished_at = ?
        WHERE workflow_run_id = ? AND step_id = ?`,
    )
    .run(
      patch.state ?? existing.state,
      patch.branchId === undefined ? existing.branchId : patch.branchId,
      patch.startedAt === undefined ? existing.startedAt : patch.startedAt,
      patch.finishedAt === undefined ? existing.finishedAt : patch.finishedAt,
      workflowRunId,
      stepId,
    )
}
