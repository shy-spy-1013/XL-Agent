import {
  getAuditRecord,
  getNotificationRecord,
  getRunRecord,
  getScheduleOccurrenceRecord,
  getStepRecord,
  getTaskRecord,
  getToolCallRecord,
  getVerifierResultRecord,
  getWatchdogReportRecord,
  listAuditRecords,
  listRunRecords,
  listStepRecords,
  listToolCallRecords,
  listTurnRecords,
  listVerifierResultRecords,
  notificationIdOf,
  type EngineStore,
} from '@personal/persistence'
import {
  createTaskFilesService,
  type FileReadResponse,
} from './task-files.ts'
import { readLatestBusinessEvents, relatedTaskSessionsOf } from './task-page.ts'


export const TASK_EVIDENCE_KINDS = [
  'REPORT',
  'TASK',
  'RUN',
  'STEP',
  'TOOL_CALL',
  'AUDIT',
  'ARTIFACT',
  'FILE',
  'VERIFIER',
  'OCCURRENCE',
  'SESSION',
  'NOTIFICATION',
  'SYSTEM',
] as const

export type TaskEvidenceKind = (typeof TASK_EVIDENCE_KINDS)[number]

export interface TaskEvidenceRequest {
  ref: string
  /** FILE 裸路径没有任务归属时的上下文；ARTIFACT 的 ref 也可写成 `<taskId>:<entryId>`。 */
  taskId?: string
  cursor?: string
  limit?: number
}

export interface TaskEvidenceField {
  label: string
  value: string
}

export interface TaskEvidenceItem {
  /** 稳定记录引用（能继续下钻时是合法 `<KIND>:<id>`；否则是同一记录内的稳定子引用）。 */
  ref: string
  kind: string
  title: string
  summary: string | null
  time: number | null
  status: string | null
  fields: TaskEvidenceField[]
  /** 相关原记录引用（点击可继续下钻）。 */
  linkRefs: string[]
}

export type TaskEvidenceContent =
  | {
      kind: 'text'
      text: string
      truncated: boolean
      bytes: number | null
      sha256: string | null
      mime: string | null
      code: null
      message: null
    }
  | {
      kind: 'image' | 'binary'
      text: null
      truncated: false
      bytes: number | null
      sha256: string | null
      mime: string | null
      code: null
      message: null
    }
  | {
      kind: 'error'
      text: null
      truncated: false
      bytes: null
      sha256: null
      mime: null
      code: string
      message: string
    }

export interface TaskEvidenceDegradation {
  code: string
  message: string
}

export interface TaskEvidenceView {
  ref: string
  kind: TaskEvidenceKind
  /** 记录归属任务（SESSION／SYSTEM／REPORT 可为 null；FILE 裸路径按请求上下文）。 */
  taskId: string | null
  title: string
  summary: string | null
  status: string | null
  time: number | null
  fields: TaskEvidenceField[]
  items: TaskEvidenceItem[]
  content: TaskEvidenceContent | null
  nextCursor: string | null
  hasMore: boolean
  truncated: boolean
  degradation: TaskEvidenceDegradation | null
  generatedAt: number
}

export class TaskEvidenceError extends Error {
  readonly code: 'EVIDENCE_INVALID_REF' | 'EVIDENCE_INVALID_INPUT'
  constructor(code: 'EVIDENCE_INVALID_REF' | 'EVIDENCE_INVALID_INPUT', message: string) {
    super(message)
    this.name = 'TaskEvidenceError'
    this.code = code
  }
}

const DEFAULT_LIMIT = 25
const MAX_LIMIT = 100
const CONTENT_MAX_CHARS = 64 * 1024
const FIELD_MAX_CHARS = 2000

function requireText(name: string, value: unknown, maxChars: number): string {
  if (typeof value !== 'string') throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', `${name} 必须是字符串`)
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', `${name} 不能为空`)
  if (trimmed.length > maxChars) throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', `${name} 超过 ${maxChars} 字符上限`)
  return trimmed
}

function optionalText(value: unknown, maxChars: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', 'taskId 必须是字符串')
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed.length > maxChars) throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', `taskId 超过 ${maxChars} 字符上限`)
  return trimmed
}

/** 只切第一个冒号：id 本身可以再含冒号（artifact entry id 就含）。 */
export function parseEvidenceRef(ref: string): { kind: TaskEvidenceKind; id: string } | null {
  if (typeof ref !== 'string') return null
  const separator = ref.indexOf(':')
  if (separator <= 0) return null
  const kind = ref.slice(0, separator).toUpperCase()
  const id = ref.slice(separator + 1).trim()
  if (id.length === 0) return null
  if (!(TASK_EVIDENCE_KINDS as readonly string[]).includes(kind)) return null
  return { kind: kind as TaskEvidenceKind, id }
}

function textOf(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function clip(value: string, maxChars = FIELD_MAX_CHARS): string {
  const chars = Array.from(value)
  return chars.length <= maxChars ? value : `${chars.slice(0, maxChars).join('')}…`
}

function field(label: string, value: unknown): TaskEvidenceField | null {
  const text = textOf(value)
  if (text === null) return null
  return { label, value: clip(text) }
}

function fieldsOf(entries: Array<TaskEvidenceField | null>): TaskEvidenceField[] {
  return entries.filter((entry): entry is TaskEvidenceField => entry !== null)
}

function stableJson(value: unknown, maxChars = FIELD_MAX_CHARS): string | null {
  if (value === undefined) return null
  try {
    const text = JSON.stringify(value)
    return text === undefined ? null : clip(text, maxChars)
  } catch {
    return null
  }
}

function itemOf(input: Omit<TaskEvidenceItem, 'fields' | 'linkRefs'> & {
  fields?: Array<TaskEvidenceField | null>
  linkRefs?: Array<string | null | undefined>
}): TaskEvidenceItem {
  return {
    ref: input.ref,
    kind: input.kind,
    title: input.title,
    summary: input.summary,
    time: input.time,
    status: input.status,
    fields: fieldsOf(input.fields ?? []),
    linkRefs: [...new Set((input.linkRefs ?? []).filter((ref): ref is string => typeof ref === 'string' && parseEvidenceRef(ref) !== null))],
  }
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined || cursor.length === 0) return 0
  const match = /^offset:(\d+)$/u.exec(cursor)
  if (match === null) throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', `cursor 不合法（收到 ${JSON.stringify(cursor)}）`)
  const offset = Number(match[1])
  if (!Number.isSafeInteger(offset)) throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', 'cursor 超出安全整数范围')
  return offset
}

function paginate<T>(items: readonly T[], cursor: string | undefined, limit: number): {
  page: T[]
  nextCursor: string | null
  hasMore: boolean
} {
  const offset = parseCursor(cursor)
  const page = items.slice(offset, offset + limit)
  const nextOffset = offset + page.length
  return {
    page,
    nextCursor: nextOffset < items.length ? `offset:${String(nextOffset)}` : null,
    hasMore: nextOffset < items.length,
  }
}

function contentOfFileRead(result: FileReadResponse): TaskEvidenceContent {
  if (result.kind === 'error') {
    return { kind: 'error', text: null, truncated: false, bytes: null, sha256: null, mime: null, code: result.code, message: result.message }
  }
  if (result.kind === 'text') {
    const chars = Array.from(result.text)
    const text = chars.length > CONTENT_MAX_CHARS ? `${chars.slice(0, CONTENT_MAX_CHARS).join('')}…` : result.text
    return {
      kind: 'text',
      text,
      truncated: result.truncated || chars.length > CONTENT_MAX_CHARS,
      bytes: result.bytes,
      sha256: result.sha256,
      mime: result.mime,
      code: null,
      message: null,
    }
  }
  return {
    kind: result.kind === 'image' ? 'image' : 'binary',
    text: null,
    truncated: false,
    bytes: result.bytes,
    sha256: result.sha256,
    mime: result.mime,
    code: null,
    message: null,
  }
}

function missingView(input: {
  ref: string
  kind: TaskEvidenceKind
  taskId: string | null
  title: string
  message: string
  now: number
  code?: string
}): TaskEvidenceView {
  return {
    ref: input.ref,
    kind: input.kind,
    taskId: input.taskId,
    title: input.title,
    summary: null,
    status: null,
    time: null,
    fields: [],
    items: [],
    content: null,
    nextCursor: null,
    hasMore: false,
    truncated: false,
    degradation: { code: input.code ?? 'EVIDENCE_NOT_FOUND', message: input.message },
    generatedAt: input.now,
  }
}

/** 报告里的 findings / model calls / repairs → 可下钻的条目（不复制报告快照）。 */
function reportItems(record: {
  findings: unknown
  modelCalls: unknown
  repairs: unknown
  reportId: string
}): TaskEvidenceItem[] {
  const items: TaskEvidenceItem[] = []
  const findings = Array.isArray(record.findings) ? record.findings : []
  for (const raw of findings) {
    if (typeof raw !== 'object' || raw === null) continue
    const finding = raw as Record<string, unknown>
    const refs = Array.isArray(finding['evidence_refs'])
      ? finding['evidence_refs'].filter((ref): ref is string => typeof ref === 'string')
      : []
    items.push(itemOf({
      ref: `finding:${record.reportId}:${String(finding['finding_id'] ?? items.length)}`,
      kind: 'finding',
      title: String(finding['summary'] ?? finding['rule_id'] ?? '异常发现'),
      summary: String(finding['rule_id'] ?? ''),
      time: null,
      status: String(finding['severity'] ?? ''),
      fields: [
        field('finding_id', finding['finding_id']),
        field('rule_id', finding['rule_id']),
        field('requires_action', finding['requires_action']),
      ],
      linkRefs: refs,
    }))
  }
  const calls = Array.isArray(record.modelCalls) ? record.modelCalls : []
  for (const raw of calls) {
    if (typeof raw !== 'object' || raw === null) continue
    const call = raw as Record<string, unknown>
    const refs = Array.isArray(call['evidence_refs'])
      ? call['evidence_refs'].filter((ref): ref is string => typeof ref === 'string')
      : []
    if (typeof call['artifact_ref'] === 'string') refs.push(call['artifact_ref'])
    items.push(itemOf({
      ref: `model-call:${record.reportId}:${String(call['call_id'] ?? items.length)}`,
      kind: 'model-call',
      title: `模型深读 ${String(call['provider'] ?? '?')}/${String(call['model'] ?? '?')}`,
      summary: String(call['rationale'] ?? call['reason'] ?? ''),
      time: null,
      status: String(call['verdict'] ?? ''),
      fields: [
        field('call_id', call['call_id']),
        field('finding_id', call['finding_id']),
        field('input_tokens', call['input_tokens']),
        field('output_tokens', call['output_tokens']),
        field('cached_tokens', call['cached_tokens']),
        field('reasoning_tokens', call['reasoning_tokens']),
        field('cost_reporting', call['cost_reporting']),
        field('artifact_ref', call['artifact_ref']),
      ],
      linkRefs: refs,
    }))
  }
  const repairs = Array.isArray(record.repairs) ? record.repairs : []
  for (const raw of repairs) {
    if (typeof raw !== 'object' || raw === null) continue
    const repair = raw as Record<string, unknown>
    const refs = Array.isArray(repair['evidence_refs'])
      ? repair['evidence_refs'].filter((ref): ref is string => typeof ref === 'string')
      : []
    if (typeof repair['notification_id'] === 'string') refs.push(`NOTIFICATION:${repair['notification_id']}`)
    items.push(itemOf({
      ref: `repair:${record.reportId}:${String(repair['repair_id'] ?? items.length)}`,
      kind: 'repair',
      title: `修复核查 ${String(repair['action_id'] ?? '?')}`,
      summary: '',
      time: null,
      status: String(repair['status'] ?? ''),
      fields: [
        field('repair_id', repair['repair_id']),
        field('finding_id', repair['finding_id']),
        field('notification_id', repair['notification_id']),
        field('transitions', Array.isArray(repair['transitions']) ? `${repair['transitions'].length} 次` : null),
      ],
      linkRefs: refs,
    }))
  }
  return items
}

function findArtifactByEntryId(service: ReturnType<typeof createTaskFilesService>, taskId: string, entryId: string) {
  let cursor: string | undefined
  for (let round = 0; round < 20; round += 1) {
    const page = service.taskFiles({ taskId, limit: 200, ...(cursor === undefined ? {} : { cursor }) })
    const found = page.entries.find((entry) => entry.id === entryId)
    if (found !== undefined) return found
    if (page.nextCursor === undefined) return undefined
    cursor = page.nextCursor
  }
  return undefined
}

export interface ReadTaskEvidenceInput extends TaskEvidenceRequest {
  store: EngineStore
  now?: number
}

/**
 * `bus/taskEvidenceGet` 的唯一读取实现（纯同步读；错误码供 RemoteError 映射）。
 *
 * 返回结构化的 `degradation` 而不是抛错，是为了让 UI 可以区分「记录丢失」与
 * 「这次请求非法」：前者是证据事实的一部分，后者才是调用问题。
 */
export function readTaskEvidence(input: ReadTaskEvidenceInput): TaskEvidenceView {
  const store = input.store
  const now = input.now ?? Date.now()
  const ref = requireText('ref', input.ref, 2048)
  const parsed = parseEvidenceRef(ref)
  if (parsed === null) {
    throw new TaskEvidenceError('EVIDENCE_INVALID_REF', `ref 必须是 <KIND>:<id>，KIND 属于 ${TASK_EVIDENCE_KINDS.join(' / ')}（收到 ${JSON.stringify(ref)}）`)
  }
  const limit = input.limit === undefined ? DEFAULT_LIMIT : input.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new TaskEvidenceError('EVIDENCE_INVALID_INPUT', `limit 必须是 1..${MAX_LIMIT} 的整数`)
  }
  const contextTaskId = optionalText(input.taskId, 256)
  const { kind, id } = parsed

  switch (kind) {
    case 'REPORT': {
      const record = getWatchdogReportRecord(store, id)
      if (record === undefined) {
        return missingView({ ref, kind, taskId: null, title: `报告 ${id}`, message: '报告不存在（任务删除不会自动删除报告；按 ref 判缺失）', now })
      }
      const allItems = reportItems({
        findings: record.findings,
        modelCalls: record.modelCalls,
        repairs: record.repairs,
        reportId: record.reportId,
      })
      const page = paginate(allItems, input.cursor, limit)
      const notificationRef = `NOTIFICATION:${watchdogReportNotificationId(record.reportId)}`
      return {
        ref,
        kind,
        taskId: null,
        title: record.title,
        summary: record.summary,
        status: record.status,
        time: record.createdAt,
        fields: fieldsOf([
          field('report_id', record.reportId),
          field('severity', record.severity),
          field('requires_action', record.requiresAction),
          field('version', record.version),
          field('trigger_id', record.triggerId),
          field('incident_key', record.incidentKey),
          field('resolved_at', record.resolvedAt),
          field('resolved_by', record.resolvedBy),
          field('notification', notificationRef),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'TASK': {
      const task = getTaskRecord(store, id)
      if (task === undefined) {
        return missingView({ ref, kind, taskId: id, title: `任务 ${id}`, message: '任务不存在或已被删除', now })
      }
      const runs = listRunRecords(store, { taskId: id, limit: 200 })
      const steps = listStepRecords(store, id)
      const verifiers = listVerifierResultRecords(store, { taskId: id, limit: 200 })
      const items: TaskEvidenceItem[] = [
        ...runs.map((run) => itemOf({
          ref: `RUN:${run.id}`,
          kind: 'run',
          title: `Run ${run.id}`,
          summary: run.error ?? '',
          time: run.startedAt,
          status: run.status,
          fields: [field('step_id', run.stepId), field('attempt', run.attempt), field('claim_id', run.claimId ?? null)],
          linkRefs: [`STEP:${run.stepId}`],
        })),
        ...steps.map((step) => itemOf({
          ref: `STEP:${step.id}`,
          kind: 'step',
          title: step.title,
          summary: step.summary ?? '',
          time: step.updatedAt,
          status: step.status,
          fields: [field('ordinal', step.ordinal), field('artifact_path', step.artifactPath), field('active_run_id', step.activeRunId)],
          linkRefs: [],
        })),
        ...verifiers.map((verifier) => itemOf({
          ref: `VERIFIER:${verifier.id}`,
          kind: 'verifier',
          title: `${verifier.verifierType} ${verifier.status}`,
          summary: '',
          time: verifier.createdAt,
          status: verifier.status,
          fields: [field('step_id', verifier.stepId), field('run_id', verifier.runId)],
          linkRefs: [`STEP:${verifier.stepId}`],
        })),
      ].sort((left, right) => (left.time ?? 0) - (right.time ?? 0))
      const page = paginate(items, input.cursor, limit)
      const sessions = relatedTaskSessionsOf(store, id)
      return {
        ref,
        kind,
        taskId: id,
        title: task.title,
        summary: task.objective,
        status: task.status,
        time: task.updatedAt,
        fields: fieldsOf([
          field('task_id', task.id),
          field('status', task.status),
          field('task_version', task.taskVersion),
          field('interaction_mode', task.interactionMode),
          field('workspace', task.originWorkspace),
          field('schedule_kind', task.scheduleKind),
          field('scheduled_at', task.scheduledAt),
          field('related_sessions', sessions.join(', ')),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'RUN': {
      const run = getRunRecord(store, id)
      if (run === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `Run ${id}`, message: 'Run 不存在或已被清理', now })
      }
      const toolCalls = listToolCallRecords(store, { runId: run.id, limit: 200 })
      const audits = listAuditRecords(store, { runId: run.id, limit: 200 })
      const items: TaskEvidenceItem[] = [
        ...toolCalls.map((call) => itemOf({
          ref: `TOOL_CALL:${call.id}`,
          kind: 'tool-call',
          title: call.name,
          summary: call.resultRef ?? '',
          time: call.createdAt,
          status: call.status,
          fields: [field('args_digest', call.argsDigest), field('exit_code', call.exitCode)],
          linkRefs: run.taskId === null ? [] : [`TASK:${run.taskId}`],
        })),
        ...audits.map((audit) => itemOf({
          ref: `AUDIT:${audit.id}`,
          kind: 'audit',
          title: audit.argv.join(' '),
          summary: audit.decisionPath,
          time: audit.startedAt,
          status: audit.verdict,
          fields: [field('exit_code', audit.exitCode), field('rule', audit.rule)],
          linkRefs: run.taskId === null ? [] : [`TASK:${run.taskId}`],
        })),
      ].sort((left, right) => (left.time ?? 0) - (right.time ?? 0))
      const page = paginate(items, input.cursor, limit)
      return {
        ref,
        kind,
        taskId: run.taskId ?? null,
        title: `Run ${run.id}`,
        summary: run.error,
        status: run.status,
        time: run.startedAt,
        fields: fieldsOf([
          field('run_id', run.id),
          field('task_id', run.taskId),
          field('step_id', run.stepId),
          field('attempt', run.attempt),
          field('claim_id', run.claimId ?? null),
          field('started_at', run.startedAt),
          field('ended_at', run.endedAt),
          field('occurrence_key', run.occurrenceKey ?? null),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'STEP': {
      const step = getStepRecord(store, id)
      if (step === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `步骤 ${id}`, message: '步骤不存在或已被清理', now })
      }
      const verifiers = listVerifierResultRecords(store, { stepId: step.id, limit: 200 })
      const items = verifiers.map((verifier) => itemOf({
        ref: `VERIFIER:${verifier.id}`,
        kind: 'verifier',
        title: `${verifier.verifierType} ${verifier.status}`,
        summary: stableJson(verifier.evidence) ?? '',
        time: verifier.createdAt,
        status: verifier.status,
        fields: [field('verifier_version', verifier.verifierVersion), field('input_hash', verifier.inputHash)],
        linkRefs: [`TASK:${step.taskId}`],
      })).sort((left, right) => (left.time ?? 0) - (right.time ?? 0))
      const page = paginate(items, input.cursor, limit)
      return {
        ref,
        kind,
        taskId: step.taskId,
        title: step.title,
        summary: step.summary,
        status: step.status,
        time: step.updatedAt,
        fields: fieldsOf([
          field('step_id', step.id),
          field('task_id', step.taskId),
          field('ordinal', step.ordinal),
          field('artifact_path', step.artifactPath),
          field('verifier', stableJson(step.verifier)),
          field('active_run_id', step.activeRunId),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'TOOL_CALL': {
      const call = getToolCallRecord(store, id)
      if (call === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `工具调用 ${id}`, message: '工具调用记录不存在或已被清理', now })
      }
      const audits = listAuditRecords(store, { toolCallId: call.id, limit: 200 })
      const page = paginate(audits.map((audit) => itemOf({
        ref: `AUDIT:${audit.id}`,
        kind: 'audit',
        title: audit.argv.join(' '),
        summary: audit.decisionPath,
        time: audit.startedAt,
        status: audit.verdict,
        fields: [field('exit_code', audit.exitCode), field('rule', audit.rule), field('authorization_id', audit.authorizationId)],
        linkRefs: call.taskId === null ? [] : [`TASK:${call.taskId}`],
      })), input.cursor, limit)
      return {
        ref,
        kind,
        taskId: call.taskId ?? contextTaskId ?? null,
        title: call.name,
        summary: call.resultRef,
        status: call.status,
        time: call.createdAt,
        fields: fieldsOf([
          field('tool_call_id', call.id),
          field('run_id', call.runId),
          field('task_id', call.taskId),
          field('session_id', call.sessionId),
          field('args_digest', call.argsDigest),
          field('idempotency_key', call.idempotencyKey),
          field('result_ref', call.resultRef),
          field('exit_code', call.exitCode),
          field('usage', stableJson(call.usage)),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'AUDIT': {
      const audit = getAuditRecord(store, id)
      if (audit === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `审计 ${id}`, message: '审计记录不存在或已被清理', now })
      }
      const output = [audit.stdout ?? '', audit.stderr === null ? '' : `[stderr]\n${audit.stderr}`]
        .filter((part) => part.length > 0)
        .join('\n')
      const chars = Array.from(output)
      const text = chars.length > CONTENT_MAX_CHARS ? `${chars.slice(0, CONTENT_MAX_CHARS).join('')}…` : output
      return {
        ref,
        kind,
        taskId: audit.taskId,
        title: audit.argv.join(' '),
        summary: audit.decisionPath,
        status: audit.verdict,
        time: audit.startedAt,
        fields: fieldsOf([
          field('audit_id', audit.id),
          field('run_id', audit.runId),
          field('tool_call_id', audit.toolCallId),
          field('rule', audit.rule),
          field('action', audit.action),
          field('authorization_id', audit.authorizationId),
          field('exit_code', audit.exitCode),
          field('duration_ms', audit.durationMs),
          field('cwd', audit.cwd),
          field('raw_log_path', audit.rawLogPath),
          field('truncated', audit.truncated),
        ]),
        items: [],
        content: output.length === 0
          ? null
          : {
              kind: 'text',
              text,
              truncated: chars.length > CONTENT_MAX_CHARS || audit.truncated === true,
              bytes: null,
              sha256: null,
              mime: 'text/plain; charset=utf-8',
              code: null,
              message: null,
            },
        nextCursor: null,
        hasMore: false,
        truncated: chars.length > CONTENT_MAX_CHARS || audit.truncated === true,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'VERIFIER': {
      const verifier = getVerifierResultRecord(store, id)
      if (verifier === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `验证 ${id}`, message: '验证结论不存在或已被清理', now })
      }
      return {
        ref,
        kind,
        taskId: verifier.taskId,
        title: `${verifier.verifierType} ${verifier.status}`,
        summary: stableJson(verifier.evidence),
        status: verifier.status,
        time: verifier.createdAt,
        fields: fieldsOf([
          field('verifier_result_id', verifier.id),
          field('task_id', verifier.taskId),
          field('step_id', verifier.stepId),
          field('run_id', verifier.runId),
          field('verifier_type', verifier.verifierType),
          field('verifier_version', verifier.verifierVersion),
          field('input_hash', verifier.inputHash),
          field('human_decision', stableJson(verifier.humanDecision)),
        ]),
        items: [],
        content: null,
        nextCursor: null,
        hasMore: false,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'OCCURRENCE': {
      const occurrence = getScheduleOccurrenceRecord(store, id)
      if (occurrence === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `执行记录 ${id}`, message: 'occurrence 不存在或已被清理', now })
      }
      const runs = listRunRecords(store, { taskId: occurrence.taskId, limit: 200 })
        .filter((run) => run.occurrenceKey === occurrence.occurrenceKey)
      const turns = listTurnRecords(store, { taskId: occurrence.taskId, limit: 200 })
        .filter((turn) => turn.occurrenceKey === occurrence.occurrenceKey)
      const items: TaskEvidenceItem[] = [
        ...runs.map((run) => itemOf({
          ref: `RUN:${run.id}`,
          kind: 'run',
          title: `Run ${run.id}`,
          summary: run.error ?? '',
          time: run.startedAt,
          status: run.status,
          fields: [field('step_id', run.stepId), field('attempt', run.attempt), field('claim_id', run.claimId ?? null)],
          linkRefs: [`TASK:${occurrence.taskId}`, ...(occurrence.occurrenceStepId === null ? [] : [`STEP:${occurrence.occurrenceStepId}`])],
        })),
        ...turns.map((turn) => itemOf({
          ref: `turn:${occurrence.taskId}:${turn.id}`,
          kind: 'turn',
          title: `Turn ${turn.id}`,
          summary: turn.inputRef,
          time: turn.createdAt,
          status: turn.finishReason,
          fields: [field('claim_id', turn.claimId ?? null)],
          linkRefs: [`TASK:${occurrence.taskId}`],
        })),
      ].sort((left, right) => (left.time ?? 0) - (right.time ?? 0))
      const page = paginate(items, input.cursor, limit)
      return {
        ref,
        kind,
        taskId: occurrence.taskId,
        title: occurrence.occurrenceKey,
        summary: occurrence.lastError,
        status: occurrence.status,
        time: occurrence.requestedAt,
        fields: fieldsOf([
          field('occurrence_key', occurrence.occurrenceKey),
          field('task_id', occurrence.taskId),
          field('trigger_kind', occurrence.triggerKind),
          field('schedule_kind', occurrence.scheduleKind),
          field('scheduled_for', occurrence.scheduledFor),
          field('scheduled_local', occurrence.scheduledLocal),
          field('schedule_time_zone', occurrence.scheduleTimeZone),
          field('route_session_id', occurrence.routeSessionId),
          field('executed_session_id', occurrence.executedSessionId),
          field('attempt_count', occurrence.attemptCount),
          field('version', occurrence.version),
          field('last_error', occurrence.lastError),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'SESSION': {
      const row = store.sessionRow(id)
      if (row === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `会话 ${id}`, message: '会话不存在或已被删除', now })
      }
      const header = row.header as unknown as Record<string, unknown>
      const title = typeof header['title'] === 'string' && header['title'].length > 0 ? header['title'] : id
      const events = readLatestBusinessEvents(store, id, 500)
      const items = events.map((event) => itemOf({
        ref: `event:${id}:${event.seq}`,
        kind: 'session-event',
        title: event.type,
        summary: stableJson(event.payload) ?? '',
        time: event.time,
        status: null,
        fields: [field('seq', event.seq)],
        linkRefs: [],
      })).sort((left, right) => (left.time ?? 0) - (right.time ?? 0))
      const page = paginate(items, input.cursor, limit)
      return {
        ref,
        kind,
        taskId: contextTaskId ?? null,
        title,
        summary: id,
        status: null,
        time: row.updatedAt,
        fields: fieldsOf([
          field('session_id', id),
          field('events', row.nextSeq),
          field('created_at', row.createdAt),
          field('updated_at', row.updatedAt),
        ]),
        items: page.page,
        content: null,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        truncated: page.hasMore,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'NOTIFICATION': {
      const notification = getNotificationRecord(store, id)
      if (notification === undefined) {
        return missingView({ ref, kind, taskId: contextTaskId ?? null, title: `通知 ${id}`, message: '通知不存在或已被清理', now })
      }
      return {
        ref,
        kind,
        taskId: notification.taskId,
        title: notification.summary,
        summary: `${notification.sourceKind}:${notification.sourceId}`,
        status: notification.deliveryState,
        time: notification.createdAt,
        fields: fieldsOf([
          field('notification_id', notification.notificationId),
          field('kind', notification.notificationKind),
          field('severity', notification.severity),
          field('delivery_state', notification.deliveryState),
          field('recipient_session_id', notification.recipientSessionId),
          field('target', `${notification.targetKind}:${notification.targetId}`),
          field('last_error', notification.lastError),
          field('read_at', notification.readAt),
        ]),
        items: [],
        content: null,
        nextCursor: null,
        hasMore: false,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'SYSTEM': {
      return {
        ref,
        kind,
        taskId: contextTaskId ?? null,
        title: `系统证据 ${id}`,
        summary: 'Watchdog 规则引用的系统健康 / 备份引用；具体状态在自动化监督报告中呈现',
        status: null,
        time: null,
        fields: fieldsOf([field('system_ref', id)]),
        items: [],
        content: null,
        nextCursor: null,
        hasMore: false,
        truncated: false,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'ARTIFACT': {
      // artifact entry id 不是全局唯一：ref 写成 `ARTIFACT:<taskId>:<entryId>`。
      const separator = id.indexOf(':')
      if (separator <= 0) {
        return missingView({
          ref,
          kind,
          taskId: null,
          title: `产物 ${id}`,
          message: 'ARTIFACT ref 必须写成 ARTIFACT:<taskId>:<entryId>（条目 id 本身含冒号）',
          now,
          code: 'EVIDENCE_CONTEXT_REQUIRED',
        })
      }
      const taskId = id.slice(0, separator)
      const entryId = id.slice(separator + 1)
      if (getTaskRecord(store, taskId) === undefined) {
        return missingView({ ref, kind, taskId, title: `产物 ${entryId}`, message: `任务 ${taskId} 不存在`, now })
      }
      const service = createTaskFilesService({ store })
      const entry = findArtifactByEntryId(service, taskId, entryId)
      if (entry === undefined) {
        return missingView({ ref, kind, taskId, title: `产物 ${entryId}`, message: '产物条目不在当前文件 / 产物列表里（可能已丢失或登记被清理）', now })
      }
      const refused = entry.readable === false || entry.source === 'audit' || entry.source === 'raw_log'
      const content: TaskEvidenceContent | null = refused
        ? {
            kind: 'error',
            text: null,
            truncated: false,
            bytes: null,
            sha256: null,
            mime: null,
            code: 'EVIDENCE_FORBIDDEN',
            message: entry.detail ?? '该条目只提供元信息：内容通道不开放（敏感 / 工作区外 / 虚拟指针）',
          }
        : contentOfFileRead(service.fileRead({ taskId, path: entry.path }))
      return {
        ref,
        kind,
        taskId,
        title: entry.path,
        summary: entry.detail ?? '',
        status: entry.status,
        time: entry.createdAt ?? null,
        fields: fieldsOf([
          field('entry_id', entry.id),
          field('path', entry.path),
          field('source', entry.source),
          field('sha256', entry.sha256),
          field('bytes', entry.bytes),
          field('mime', entry.mime),
          field('run_id', entry.runId),
          field('step_id', entry.stepId),
          field('readable', entry.readable === undefined ? true : entry.readable),
        ]),
        items: [],
        content,
        nextCursor: null,
        hasMore: false,
        truncated: content?.truncated === true,
        degradation: null,
        generatedAt: now,
      }
    }

    case 'FILE': {
      // `FILE:<taskId>:<path>`（推荐）；裸 `FILE:<path>` 需要请求上下文 taskId。
      const separator = id.indexOf(':')
      let taskId = contextTaskId ?? null
      let path = id
      if (separator > 0) {
        const candidateTask = id.slice(0, separator)
        const candidatePath = id.slice(separator + 1)
        if (getTaskRecord(store, candidateTask) !== undefined && candidatePath.length > 0) {
          taskId = candidateTask
          path = candidatePath
        }
      }
      if (taskId === null || taskId.length === 0) {
        return missingView({
          ref,
          kind,
          taskId: null,
          title: `文件 ${path}`,
          message: 'FILE 证据需要任务上下文：用 FILE:<taskId>:<path> 或请求带 taskId（不按服务器绝对路径猜工作区）',
          now,
          code: 'EVIDENCE_CONTEXT_REQUIRED',
        })
      }
      if (getTaskRecord(store, taskId) === undefined) {
        return missingView({ ref, kind, taskId, title: `文件 ${path}`, message: `任务 ${taskId} 不存在`, now })
      }
      const service = createTaskFilesService({ store })
      const read = service.fileRead({ taskId, path })
      return {
        ref,
        kind,
        taskId,
        title: path,
        summary: read.kind === 'error' ? read.message : '',
        status: read.kind === 'error' ? 'REFUSED' : 'READABLE',
        time: null,
        fields: fieldsOf([field('task_id', taskId), field('path', path)]),
        items: [],
        content: contentOfFileRead(read),
        nextCursor: null,
        hasMore: false,
        truncated: read.kind === 'text' ? read.truncated : false,
        degradation: read.kind === 'error'
          ? { code: read.code === 'sensitive_path' ? 'EVIDENCE_FORBIDDEN' : `EVIDENCE_${read.code.toUpperCase()}`, message: read.message }
          : null,
        generatedAt: now,
      }
    }

    default: {
      // 类型闭集已穷尽；保留一个显式 branch 防止将来新增 kind 时静默落到空视图。
      return missingView({ ref, kind, taskId: null, title: ref, message: `证据类型 ${String(kind)} 尚未实现下钻`, now })
    }
  }
}

/** 报告通知 ID 的唯一派生口径（与 `watchdog-report.ts` 的 viewOf 同源）。 */
function watchdogReportNotificationId(reportId: string): string {
  return notificationIdOf({
    channel: 'IN_APP',
    notificationKind: 'WATCHDOG_REPORT',
    sourceKind: 'WATCHDOG_REPORT',
    sourceId: reportId,
  })
}
