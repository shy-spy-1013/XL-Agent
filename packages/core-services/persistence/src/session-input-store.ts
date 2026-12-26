/**
 * 方案 15 T01（schema v27）· Session 持久输入队列的唯一写面。
 *
 * 权威数据：`session_inputs`（队列当前状态）+ `session_input_events`（append-only 审计）。
 * 本文件是这两张表的**唯一** SQL 写点；调用方只能通过这里导出的事务性函数改队列。
 *
 * 语义（契约检查点 §2）：
 * 1. **先持久接纳再送达**：`insertSessionInputRecord` 提交即落库，返回稳定 `inputId`；
 *    同 id 同载荷返回既有行（幂等），同 id 异载荷返回 `conflict`（由调用方 fail loud 拒绝）。
 * 2. 状态机只有 ADMITTED → DELIVERED / CANCELLED / FAILED；已终态的行不再改写，
 *    重复取消 / 重复送达按幂等处理（返回既有行），不伪造新事实。
 * 3. 送达前可改档（STEER ↔ QUEUE，仅 USER_MESSAGE 且仅 ADMITTED）；控制命令恒 QUEUE。
 * 4. 每次状态变化都追加一行 `session_input_events`（接纳 / 合并 / 改档 / 送达 / 取消 / 失败），
 *    审计只 INSERT、永不 UPDATE / DELETE。
 *
 * 为什么不做外键：队列与审计是会话级事实；会话清理后仍要能对账（与会话设置同口径）。
 */
import type { DatabaseSync } from 'node:sqlite'
import { sha256Hex } from './engine-store.ts'
import { withImmediateTransaction } from './schema.ts'
import type { EngineStore } from './engine-store.ts'

export type SessionInputKind = 'USER_MESSAGE' | 'CONTROL'
export type SessionInputControlKind = 'CLEAR' | 'COMPACT'
export type SessionInputDelivery = 'STEER' | 'QUEUE'
export type SessionInputStatus = 'ADMITTED' | 'DELIVERED' | 'CANCELLED' | 'FAILED'

/** 审计动作（与表 CHECK 同源；只追加）。 */
export type SessionInputAuditAction = 'ADMITTED' | 'MERGED' | 'RECLASSIFIED' | 'DELIVERED' | 'CANCELLED' | 'FAILED'

/**
 * 结构化写入请求（U1）：**用户已确认的那一次写入**的机器可校验载荷。
 *
 * 与普通文本一起进同一条队列行：`text` 是对话里可见的人话消息（也发给模型），
 * `write` 是写入 pin（路径 / 内容 / 意图 / 所见版本）。模型看不到内容，也不需要看到——
 * 写工具只从这里的 pin 取内容与意图，模型无法改写或扩权。
 */
export interface SessionInputWritePayload {
  path: string
  content: string
  intent: 'createIfAbsent' | 'replaceIfVersion'
  expectedSha256?: string
}

/**
 * 落库载荷。普通消息 = `{ text, images?, write? }`；控制命令 = `{}`（原因与结果走审计 detail）。
 *
 * `images` 是 dsh ImageBlock 的 JSON 形状（只读透传，不在此解释附件语义）。
 */
export interface SessionInputPayload {
  text?: string
  images?: readonly unknown[]
  fileContextBlock?: string
  replyQuoteBlock?: string
  write?: SessionInputWritePayload
}

/**
 * 写入 pin 的形状门：**不可解析就降级**为普通文本（`undefined`），绝不半信半疑地执行。
 * 与「库损坏拒绝猜测」不同：payload 是客户端产物，坏形状只影响写入能力，不影响消息投递。
 */
export function parseSessionInputWritePayload(value: unknown): SessionInputWritePayload | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.path !== 'string' || record.path.trim().length === 0) return undefined
  if (typeof record.content !== 'string') return undefined
  if (record.intent !== 'createIfAbsent' && record.intent !== 'replaceIfVersion') return undefined
  if (record.expectedSha256 !== undefined && (typeof record.expectedSha256 !== 'string' || record.expectedSha256.length === 0)) return undefined
  if (record.intent === 'replaceIfVersion' && typeof record.expectedSha256 !== 'string') return undefined
  return {
    path: record.path,
    content: record.content,
    intent: record.intent,
    ...(typeof record.expectedSha256 === 'string' ? { expectedSha256: record.expectedSha256 } : {}),
  }
}

/** 一行队列事实（读面用；`payload` 已解析）。 */
export interface SessionInputRecord {
  inputId: string
  commandId: string | null
  sessionId: string
  kind: SessionInputKind
  controlKind: SessionInputControlKind | null
  delivery: SessionInputDelivery
  status: SessionInputStatus
  payload: SessionInputPayload
  createdAt: number
  updatedAt: number
  deliveredAt: number | null
  error: string | null
}

/** 一行审计事实。 */
export interface SessionInputAuditRecord {
  eventId: number
  inputId: string
  sessionId: string
  action: SessionInputAuditAction
  detail: Record<string, unknown> | null
  createdAt: number
}

export interface InsertSessionInputInput {
  inputId: string
  commandId?: string
  sessionId: string
  kind: SessionInputKind
  controlKind?: SessionInputControlKind
  delivery: SessionInputDelivery
  payload: SessionInputPayload
  now: number
}

export type InsertSessionInputResult =
  | { inserted: true; record: SessionInputRecord }
  /** 已存在同 id 同载荷：幂等命中（不是新事实）。 */
  | { inserted: false; conflict: false; record: SessionInputRecord }
  /** 已存在同 id 但载荷不同：必须由调用方 fail loud 拒绝。 */
  | { inserted: false; conflict: true; record: SessionInputRecord }

export interface SessionInputMutationResult {
  ok: boolean
  /** 行不存在 / 已终态时不改事实，原样返回当前行。 */
  record?: SessionInputRecord
  reason?: 'not-found' | 'not-admitted' | 'not-user-message' | 'same-delivery'
}

interface SessionInputRow {
  input_id: string
  command_id: string | null
  session_id: string
  kind: SessionInputKind
  control_kind: SessionInputControlKind | null
  delivery: SessionInputDelivery
  status: SessionInputStatus
  payload: string
  created_at: number
  updated_at: number
  delivered_at: number | null
  error: string | null
}

/** 两表在同一个库连接上；本函数只收 DB，便于单测直接驱动。 */
export type SessionInputDb = Pick<DatabaseSync, 'prepare' | 'exec'>

/**
 * 幂等身份：会话 + 类别 + 控制类型 + **载荷文本**。
 *
 * `delivery` 故意不参与：它是送达前可改的属性（改档是正式命令），
 * 网络重试带着原档位回来不应被判成「不同载荷」。
 */
export function sessionInputIdentityOf(row: Pick<SessionInputRow, 'session_id' | 'kind' | 'control_kind' | 'payload'>): string {
  return sha256Hex(JSON.stringify([row.session_id, row.kind, row.control_kind, row.payload]))
}

/** 确定性坏数据的稳定错误码（只用于隔离 / 审计 / 日志；绝不携带脏载荷内容）。 */
export const INBOX_PAYLOAD_CORRUPT = 'INBOX_PAYLOAD_CORRUPT'

/**
 * 单行 payload 无法解析 / 形状非法：这是**确定性坏数据**（库损坏或旧版本写入的坏形状），
 * 与 SQLite busy 之类的**暂时性存储异常**分开。调用方据此把该行隔离成 FAILED，
 * 而不是让整个队列（以及紧随其后的正常消息）永久卡死。
 */
export class SessionInputPayloadCorruptError extends Error {
  readonly code = INBOX_PAYLOAD_CORRUPT
  readonly inputId: string

  constructor(inputId: string, detail: string) {
    super(`session_inputs ${inputId} 的 payload ${detail}`)
    this.name = 'SessionInputPayloadCorruptError'
    this.inputId = inputId
  }
}

/**
 * 落库的 `write` pin：出现字段就必须是合法形状。
 *
 * 客户端入口（`sessionInbox.submit`）对坏形状是**降级为普通文本**（不产生写入）；
 * 所以库内出现「有 write 但形状非法」只可能是库损坏 / 旧版本坏写入 → 归为确定性坏数据，
 * 与坏 JSON 同口径单行隔离，绝不半信半疑地执行。
 */
function parseStoredWritePayload(value: unknown, inputId: string): SessionInputWritePayload | undefined {
  if (value === undefined) return undefined
  const parsed = parseSessionInputWritePayload(value)
  if (parsed === undefined) throw new SessionInputPayloadCorruptError(inputId, 'write 不是合法的写入 pin')
  return parsed
}

/** `ImageBlock` 的落库形状门（只做结构校验，不解释附件语义；不合法 = 确定性坏数据）。 */
function isStoredImageBlock(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const block = value as Record<string, unknown>
  if (block.type !== 'image') return false
  if (block.offloaded !== undefined && block.offloaded !== true) return false
  const attachment = block.attachment
  if (typeof attachment !== 'object' || attachment === null || Array.isArray(attachment)) return false
  const ref = attachment as Record<string, unknown>
  if (typeof ref.attachmentId !== 'string' || ref.attachmentId.length === 0) return false
  if (typeof ref.mediaType !== 'string' || !ref.mediaType.startsWith('image/')) return false
  if (!isPositiveInteger(ref.bytes) || !isPositiveInteger(ref.width) || !isPositiveInteger(ref.height)) return false
  if (ref.name !== undefined && (typeof ref.name !== 'string' || ref.name.length === 0)) return false
  const original = ref.originalDimensions
  if (original !== undefined) {
    if (typeof original !== 'object' || original === null || Array.isArray(original)) return false
    const dimensions = original as Record<string, unknown>
    if (!isPositiveInteger(dimensions.width) || !isPositiveInteger(dimensions.height)) return false
  }
  return true
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function parsePayload(text: string, inputId: string): SessionInputPayload {
  let value: unknown
  try {
    value = JSON.parse(text) as unknown
  } catch {
    throw new SessionInputPayloadCorruptError(inputId, '不是合法 JSON（库损坏，拒绝猜测）')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SessionInputPayloadCorruptError(inputId, '不是对象（库损坏，拒绝猜测）')
  }
  const record = value as { text?: unknown; images?: unknown; fileContextBlock?: unknown; replyQuoteBlock?: unknown; write?: unknown }
  if (record.text !== undefined && typeof record.text !== 'string') {
    throw new SessionInputPayloadCorruptError(inputId, 'text 不是字符串')
  }
  if (record.fileContextBlock !== undefined && (typeof record.fileContextBlock !== 'string' || record.fileContextBlock.length === 0)) {
    throw new SessionInputPayloadCorruptError(inputId, 'fileContextBlock 不是非空字符串')
  }
  if (record.replyQuoteBlock !== undefined && (typeof record.replyQuoteBlock !== 'string' || record.replyQuoteBlock.length === 0)) {
    throw new SessionInputPayloadCorruptError(inputId, 'replyQuoteBlock 不是非空字符串')
  }
  if (record.images !== undefined) {
    if (!Array.isArray(record.images)) {
      throw new SessionInputPayloadCorruptError(inputId, 'images 不是数组')
    }
    for (const [index, image] of record.images.entries()) {
      if (!isStoredImageBlock(image)) {
        throw new SessionInputPayloadCorruptError(inputId, `images[${String(index)}] 不是合法的图片块`)
      }
    }
  }
  const write = parseStoredWritePayload(record.write, inputId)
  return {
    ...(record.text === undefined ? {} : { text: record.text }),
    ...(record.images === undefined ? {} : { images: record.images }),
    ...(record.replyQuoteBlock === undefined ? {} : { replyQuoteBlock: record.replyQuoteBlock }),
    ...(record.fileContextBlock === undefined ? {} : { fileContextBlock: record.fileContextBlock }),
    ...(write === undefined ? {} : { write }),
  }
}

function toRecord(row: SessionInputRow, strict = true): SessionInputRecord {
  let payload: SessionInputPayload = {}
  let corrupt = false
  try {
    payload = parsePayload(row.payload, row.input_id)
  } catch (error) {
    if (strict || !(error instanceof SessionInputPayloadCorruptError)) throw error
    corrupt = true
  }
  return {
    inputId: row.input_id,
    commandId: row.command_id,
    sessionId: row.session_id,
    kind: row.kind,
    controlKind: row.control_kind,
    delivery: row.delivery,
    status: row.status,
    payload,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
    // 读面遇到未隔离的坏行时如实带上安全错误码（不伪造正常 payload）。
    error: row.error ?? (corrupt ? INBOX_PAYLOAD_CORRUPT : null),
  }
}

export interface PendingSessionInputScan {
  /** 能安全解析的行（按接纳顺序）。 */
  records: SessionInputRecord[]
  /** 确定性坏行：只含 id 与稳定错误码，不含原始 payload。 */
  corrupt: Array<{ inputId: string; code: string }>
}

/** 逐行解析 pending 行：坏行单独收集，**不因一行损坏丢掉整批**。存储异常仍向上抛。 */
export function scanPendingSessionInputs(
  store: Pick<EngineStore, 'db'>,
  sessionId: string,
  limit = 200,
): PendingSessionInputScan {
  const rows = store.db
    .prepare(
      `SELECT * FROM session_inputs
        WHERE session_id = ? AND status = 'ADMITTED'
        ORDER BY created_at ASC, rowid ASC LIMIT ?`,
    )
    .all(sessionId, Math.max(1, Math.trunc(limit))) as unknown as SessionInputRow[]
  return scanRows(rows)
}

/** 跨会话逐行扫描（重启恢复用）。 */
export function scanAllPendingSessionInputs(store: Pick<EngineStore, 'db'>): PendingSessionInputScan {
  const rows = store.db
    .prepare(
      `SELECT * FROM session_inputs
        WHERE status = 'ADMITTED'
        ORDER BY created_at ASC, rowid ASC`,
    )
    .all() as unknown as SessionInputRow[]
  return scanRows(rows)
}

function scanRows(rows: SessionInputRow[]): PendingSessionInputScan {
  const records: SessionInputRecord[] = []
  const corrupt: Array<{ inputId: string; code: string }> = []
  for (const row of rows) {
    try {
      records.push(toRecord(row))
    } catch (error) {
      if (!(error instanceof SessionInputPayloadCorruptError)) throw error
      corrupt.push({ inputId: row.input_id, code: error.code })
    }
  }
  return { records, corrupt }
}

/**
 * 把确定性坏 payload 的 pending 行隔离成 FAILED（附稳定码），让后续正常行立即继续投递。
 *
 * 只处理 `ADMITTED` 行；状态更新走既有 `markSessionInputFailed`（审计只追加）。
 * 返回被隔离的行 id + 错误码，调用方可安全记日志（不含原始载荷）。
 */
export function isolateCorruptPendingSessionInputs(
  store: Pick<EngineStore, 'db'>,
  options: { sessionId?: string; now?: number } = {},
): Array<{ inputId: string; code: string }> {
  const scan = options.sessionId === undefined
    ? scanAllPendingSessionInputs(store)
    : scanPendingSessionInputs(store, options.sessionId, Number.MAX_SAFE_INTEGER)
  const now = options.now ?? Date.now()
  for (const item of scan.corrupt) {
    markSessionInputFailed(store, {
      inputId: item.inputId,
      now,
      error: `${item.code}: payload 无法解析（库损坏，已隔离；原始内容不记录）`,
      detail: { code: item.code },
    })
  }
  return scan.corrupt
}


function appendAudit(
  db: SessionInputDb,
  input: { inputId: string; sessionId: string; action: SessionInputAuditAction; detail?: Record<string, unknown>; now: number },
): void {
  db.prepare(
    `INSERT INTO session_input_events (input_id, session_id, action, detail, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    input.inputId,
    input.sessionId,
    input.action,
    input.detail === undefined ? null : JSON.stringify(input.detail),
    input.now,
  )
}

export function getSessionInputRecord(store: Pick<EngineStore, 'db'>, inputId: string): SessionInputRecord | undefined {
  const row = store.db
    .prepare(`SELECT * FROM session_inputs WHERE input_id = ?`)
    .get(inputId) as SessionInputRow | undefined
  return row === undefined ? undefined : toRecord(row, false)
}

/**
 * 幂等接纳：插入新行，或返回同 id 的既有行。
 *
 * **不在这里做**「同会话 pending compact 合并」——那是 intercept 层语义（带会话锁的选择）；
 * store 只负责单行幂等，避免把队列策略塞进持久层。
 */
export function insertSessionInputRecord(
  store: Pick<EngineStore, 'db'>,
  input: InsertSessionInputInput,
): InsertSessionInputResult {
  const payloadText = JSON.stringify(input.payload)
  return withImmediateTransaction(store.db, () => {
    const existing = store.db
      .prepare(`SELECT * FROM session_inputs WHERE input_id = ?`)
      .get(input.inputId) as SessionInputRow | undefined
    if (existing !== undefined) {
      const same = sessionInputIdentityOf(existing) === sessionInputIdentityOf({
        session_id: input.sessionId,
        kind: input.kind,
        control_kind: input.controlKind ?? null,
        payload: payloadText,
      })
      return { inserted: false as const, conflict: !same, record: toRecord(existing) }
    }
    store.db.prepare(
      `INSERT INTO session_inputs
         (input_id, command_id, session_id, kind, control_kind, delivery, status, payload,
          created_at, updated_at, delivered_at, error)
       VALUES (?, ?, ?, ?, ?, ?, 'ADMITTED', ?, ?, ?, NULL, NULL)`,
    ).run(
      input.inputId,
      input.commandId ?? null,
      input.sessionId,
      input.kind,
      input.controlKind ?? null,
      input.delivery,
      payloadText,
      input.now,
      input.now,
    )
    appendAudit(store.db, {
      inputId: input.inputId,
      sessionId: input.sessionId,
      action: 'ADMITTED',
      detail: {
        kind: input.kind,
        ...(input.controlKind === undefined ? {} : { controlKind: input.controlKind }),
        delivery: input.delivery,
        ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
      },
      now: input.now,
    })
    return { inserted: true as const, record: getSessionInputRecord(store, input.inputId)! }
  })
}

/** 记一笔「重复提交命中既有 pending 行」（合并语义，不改队列事实）。 */
export function recordSessionInputMerge(
  store: Pick<EngineStore, 'db'>,
  input: { inputId: string; sessionId: string; mergedInto: string; now: number },
): void {
  appendAudit(store.db, {
    inputId: input.inputId,
    sessionId: input.sessionId,
    action: 'MERGED',
    detail: { mergedInto: input.mergedInto },
    now: input.now,
  })
}

/** 取消：仅 ADMITTED。重复取消按幂等处理（不改终态）。 */
export function cancelSessionInputRecord(
  store: Pick<EngineStore, 'db'>,
  input: { inputId: string; now: number; reason?: string },
): SessionInputMutationResult {
  return withImmediateTransaction(store.db, () => {
    const row = store.db
      .prepare(`SELECT * FROM session_inputs WHERE input_id = ?`)
      .get(input.inputId) as SessionInputRow | undefined
    if (row === undefined) return { ok: false, reason: 'not-found' as const }
    if (row.status !== 'ADMITTED') return { ok: false, reason: 'not-admitted' as const, record: toRecord(row) }
    store.db.prepare(
      `UPDATE session_inputs SET status = 'CANCELLED', updated_at = ? WHERE input_id = ? AND status = 'ADMITTED'`,
    ).run(input.now, input.inputId)
    appendAudit(store.db, {
      inputId: input.inputId,
      sessionId: row.session_id,
      action: 'CANCELLED',
      detail: input.reason === undefined ? {} : { reason: input.reason },
      now: input.now,
    })
    return { ok: true, record: getSessionInputRecord(store, input.inputId)! }
  })
}

/** 改档：仅 USER_MESSAGE 且仅 ADMITTED（已送达不伪称撤回）。 */
export function reclassifySessionInputRecord(
  store: Pick<EngineStore, 'db'>,
  input: { inputId: string; delivery: SessionInputDelivery; now: number },
): SessionInputMutationResult {
  return withImmediateTransaction(store.db, () => {
    const row = store.db
      .prepare(`SELECT * FROM session_inputs WHERE input_id = ?`)
      .get(input.inputId) as SessionInputRow | undefined
    if (row === undefined) return { ok: false, reason: 'not-found' as const }
    if (row.kind !== 'USER_MESSAGE') return { ok: false, reason: 'not-user-message' as const, record: toRecord(row) }
    if (row.status !== 'ADMITTED') return { ok: false, reason: 'not-admitted' as const, record: toRecord(row) }
    if (row.delivery === input.delivery) return { ok: false, reason: 'same-delivery' as const, record: toRecord(row) }
    store.db.prepare(
      `UPDATE session_inputs SET delivery = ?, updated_at = ? WHERE input_id = ? AND status = 'ADMITTED'`,
    ).run(input.delivery, input.now, input.inputId)
    appendAudit(store.db, {
      inputId: input.inputId,
      sessionId: row.session_id,
      action: 'RECLASSIFIED',
      detail: { from: row.delivery, to: input.delivery },
      now: input.now,
    })
    return { ok: true, record: getSessionInputRecord(store, input.inputId)! }
  })
}

/** 送达：仅 ADMITTED。重复送达按幂等处理（不重复写审计）。 */
export function markSessionInputDelivered(
  store: Pick<EngineStore, 'db'>,
  input: { inputId: string; now: number; detail?: Record<string, unknown> },
): SessionInputMutationResult {
  return withImmediateTransaction(store.db, () => {
    const row = store.db
      .prepare(`SELECT * FROM session_inputs WHERE input_id = ?`)
      .get(input.inputId) as SessionInputRow | undefined
    if (row === undefined) return { ok: false, reason: 'not-found' as const }
    if (row.status !== 'ADMITTED') return { ok: false, reason: 'not-admitted' as const, record: toRecord(row) }
    store.db.prepare(
      `UPDATE session_inputs SET status = 'DELIVERED', updated_at = ?, delivered_at = ? WHERE input_id = ? AND status = 'ADMITTED'`,
    ).run(input.now, input.now, input.inputId)
    appendAudit(store.db, {
      inputId: input.inputId,
      sessionId: row.session_id,
      action: 'DELIVERED',
      detail: input.detail ?? {},
      now: input.now,
    })
    return { ok: true, record: getSessionInputRecord(store, input.inputId)! }
  })
}

/** 失败：仅 ADMITTED；error 是**可见**原因（不吞错、不伪装成功）。 */
export function markSessionInputFailed(
  store: Pick<EngineStore, 'db'>,
  input: { inputId: string; now: number; error: string; detail?: Record<string, unknown> },
): SessionInputMutationResult {
  return withImmediateTransaction(store.db, () => {
    const row = store.db
      .prepare(`SELECT * FROM session_inputs WHERE input_id = ?`)
      .get(input.inputId) as SessionInputRow | undefined
    if (row === undefined) return { ok: false, reason: 'not-found' as const }
    if (row.status !== 'ADMITTED') return { ok: false, reason: 'not-admitted' as const, record: toRecord(row) }
    store.db.prepare(
      `UPDATE session_inputs SET status = 'FAILED', updated_at = ?, error = ? WHERE input_id = ? AND status = 'ADMITTED'`,
    ).run(input.now, input.error, input.inputId)
    appendAudit(store.db, {
      inputId: input.inputId,
      sessionId: row.session_id,
      action: 'FAILED',
      detail: { ...(input.detail ?? {}), error: input.error },
      now: input.now,
    })
    return { ok: true, record: getSessionInputRecord(store, input.inputId)! }
  })
}

/** 待投递行（ADMITTED，接纳顺序）。 */
export function listPendingSessionInputs(store: Pick<EngineStore, 'db'>, sessionId: string, limit = 200): SessionInputRecord[] {
  const rows = store.db
    .prepare(
      `SELECT * FROM session_inputs
        WHERE session_id = ? AND status = 'ADMITTED'
        ORDER BY created_at ASC, rowid ASC LIMIT ?`,
    )
    .all(sessionId, Math.max(1, Math.trunc(limit))) as unknown as SessionInputRow[]
  return rows.map((row) => toRecord(row))
}

/** 最近行（任意状态，新的在前）；`pendingOnly` 为 false 时包含终态。 */
export function listRecentSessionInputs(
  store: Pick<EngineStore, 'db'>,
  sessionId: string,
  options: { limit?: number; pendingOnly?: boolean } = {},
): SessionInputRecord[] {
  const limit = Math.max(1, Math.trunc(options.limit ?? 50))
  const where = options.pendingOnly === true ? `AND status = 'ADMITTED'` : ''
  const rows = store.db
    .prepare(
      `SELECT * FROM session_inputs
        WHERE session_id = ? ${where}
        ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(sessionId, limit) as unknown as SessionInputRow[]
  // 读面必须能展示坏行（状态/错误码）而不是整页抛错；投递读面仍用严格解析。
  return rows.map((row) => toRecord(row, false))
}

/** 跨会话恢复扫描：所有 ADMITTED 行按接纳顺序（进程重启后的恢复入口）。 */
export function listAllPendingSessionInputs(store: Pick<EngineStore, 'db'>): SessionInputRecord[] {
  const rows = store.db
    .prepare(
      `SELECT * FROM session_inputs
        WHERE status = 'ADMITTED'
        ORDER BY created_at ASC, rowid ASC`,
    )
    .all() as unknown as SessionInputRow[]
  return rows.map((row) => toRecord(row))
}

/** 审计读面（默认按追加顺序）。 */
export function listSessionInputAuditRecords(
  store: Pick<EngineStore, 'db'>,
  inputId: string,
): SessionInputAuditRecord[] {
  const rows = store.db
    .prepare(`SELECT * FROM session_input_events WHERE input_id = ? ORDER BY event_id ASC`)
    .all(inputId) as Array<{
      event_id: number
      input_id: string
      session_id: string
      action: SessionInputAuditAction
      detail: string | null
      created_at: number
    }>
  return rows.map((row) => ({
    eventId: Number(row.event_id),
    inputId: row.input_id,
    sessionId: row.session_id,
    action: row.action,
    detail: row.detail === null ? null : parseDetail(row.detail, row.event_id),
    createdAt: Number(row.created_at),
  }))
}

function parseDetail(text: string, eventId: number): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(text) as unknown
  } catch {
    throw new Error(`session_input_events ${String(eventId)} 的 detail 不是合法 JSON（库损坏）`)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { value }
  }
  return value as Record<string, unknown>
}
