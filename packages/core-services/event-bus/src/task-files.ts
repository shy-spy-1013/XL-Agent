import { createHash } from 'node:crypto'
import { taskEventCursor } from './task-page.ts'
import {
  closeSync,
  createReadStream,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
  type ReadStream,
} from 'node:fs'
import { Readable } from 'node:stream'
import { extname, isAbsolute, resolve, sep } from 'node:path'
import type { Stats } from 'node:fs'
import {
  DEFAULT_WORKSPACE_ROOT,
  getTaskRecord,
  listAuditRecords,
  listCheckpointRecords,
  listSideEffectIntentRecords,
  listVerifierResultRecords,
  type AuditRecordRow,
  type CheckpointRecord,
  type EngineStore,
  type SideEffectIntentRecord,
  type TaskRecord,
  type VerifierResultRecord,
} from '@personal/persistence'


// ───────────────────────── 契约类型（冻结形状见契约 §3.2 / §3.3） ─────────────────────────

export type ArtifactSource = 'delegate' | 'checkpoint' | 'verifier' | 'attachment' | 'raw_log' | 'audit' | 'workspace'

export type ArtifactStatus = 'available' | 'missing' | 'hash_mismatch' | 'external_modified' | 'expired'

/**
 * 产物条目（契约 §3.2 冻结字段）。
 *
 * `detail` 是**可选的人类可读补充**（为什么不是 available / 为什么不可预览），
 * 不改变 status 语义；缺省不出现。冻结字段一个不少、语义不变。
 */
export interface ArtifactEntry {
  id: string
  path: string
  sha256?: string
  bytes?: number
  mime?: string
  source: ArtifactSource
  runId?: string
  stepId?: string
  createdAt?: number
  status: ArtifactStatus
  detail?: string
  /**
   * 是否可经内容通道读取（http / fileRead）。默认 true；工作区外指针、
   * 纯内容寻址附件、audit 虚拟指针为 false——它们只列元信息，不提供下载入口。
   */
  readable?: boolean
}

export interface TaskFilesQuery {
  taskId: string
  cursor?: string
  limit?: number
}

/**
 * 工作区文件浏览的扫描报告（修单 D2）。
 *
 * 它是**文件段为什么长这样**的事实说明（而不是第二份列表）：空列表要知道是「工作区确实没文件」
 * 还是「工作区不存在 / 不可读」；列表不全要知道是命中上限。
 */
export interface WorkspaceScanInfo {
  state: 'ok' | 'missing' | 'unreadable'
  /** 本次列出的工作区文件数（= 条目里 source='workspace' 的条数）。 */
  files: number
  /** 命中扫描上限（条目数 / 递归深度 / 读目录失败）：列表不是全量。 */
  truncated: boolean
  /** 跳过的符号链接数（不跟随、不列出）。 */
  skippedSymlinks: number
  note?: string
}

export interface TaskFilesResponse {
  entries: ArtifactEntry[]
  nextCursor?: string
  taskVersion: number
  eventCursor: string
  /** 工作区文件浏览的扫描报告（修单 D2；已登记产物段不受影响）。 */
  workspace: WorkspaceScanInfo
}

export interface FileReadQuery {
  taskId: string
  path: string
  maxBytes?: number
}

export type FileReadResponse =
  | { kind: 'text'; text: string; truncated: boolean; bytes: number; sha256: string; mime: string }
  | { kind: 'binary' | 'image'; bytes: number; sha256: string; mime: string }
  | { kind: 'error'; code: FileReadErrorCode; message: string }

export type FileReadErrorCode =
  | 'invalid_path'
  | 'outside_workspace'
  | 'sensitive_path'
  | 'not_found'
  | 'not_a_file'
  | 'workspace_unavailable'
  | 'unreadable'
  | 'task_not_found'
  | 'remote_offline'

/** 结构化错误：任务不存在 / 参数不合法（集成者映射到 `bus/task-not-found` / `bus/invalid-args`）。 */
export class TaskFilesError extends Error {
  readonly code: 'bus/task-not-found' | 'bus/invalid-args'

  constructor(code: 'bus/task-not-found' | 'bus/invalid-args', message: string) {
    super(message)
    this.name = 'TaskFilesError'
    this.code = code
  }
}

/** 任务文件/产物列表的默认页大小与硬上限（客户端给再大也不越过）。 */
export const TASK_FILES_DEFAULT_LIMIT = 50
export const TASK_FILES_MAX_LIMIT = 200

/** 文本预览默认上限（256KB）与硬上限（2MB）；超出只给前段 + truncated。 */
export const FILE_READ_DEFAULT_MAX_BYTES = 256 * 1024
export const FILE_READ_HARD_MAX_BYTES = 2 * 1024 * 1024

/** mtime 与核验时间的容差：文件系统时间精度 + 落记录耗时，避免把「同一瞬间」误判成外部修改。 */
export const MTIME_TOLERANCE_MS = 2_000

/** 状态复算哈希的大小上限（超过只比 size/mtime，避免列表读把大文件整块拖住）。 */
export const STATUS_HASH_MAX_BYTES = 128 * 1024 * 1024

/** 二进制嗅探窗口。 */
const SNIFF_BYTES = 8 * 1024

/** 附件登记输入（集成者可从附件服务/上传登记表提供；没有任务级附件表，故做成显式输入）。 */
export interface AttachmentArtifactInput {
  attachmentId: string
  /** 宿主路径（内容寻址对象落盘位置）；缺省时只能按 `exists` 判存在性。 */
  path?: string
  sha256?: string
  bytes?: number
  mime?: string
  createdAt?: number
  /** 附件过期策略存在时的到期时刻；到点后 status=expired。 */
  expiresAt?: number
  runId?: string
  stepId?: string
  /** 无宿主路径时由附件服务给出的存在性（true/false）；undefined = 未核验。 */
  exists?: boolean
}

// ───────────────────────── 条目收集（纯元数据，不碰磁盘） ─────────────────────────

interface ArtifactDraft {
  id: string
  path: string
  sha256?: string
  bytes?: number
  mime?: string
  source: ArtifactSource
  runId?: string
  stepId?: string
  createdAt?: number
  /** delegate 回收核验是否通过；false 时不得给 available。 */
  verified?: boolean
  /** 记录里的核验/写入时刻（external_modified 的比较基准）。 */
  verifiedAt?: number
  expiresAt?: number
  /** `audit:<id>` 这类虚拟指针：没有磁盘文件，存在性由记录本身决定。 */
  pointer?: boolean
  /** 工作区外指针（如 raw_log 绝对路径 / verifier 越界路径）：可列不可经内容通道读。 */
  outsideWorkspace?: boolean
  detail?: string
  /** 扫描时刚从磁盘读到的条目（status 已由扫描本身确定，不再二次 stat/hash）。 */
  fresh?: boolean
  /** 显式不可读（敏感文件只列元信息）；缺省按 pointer / outsideWorkspace 推导。 */
  readable?: boolean
}

export interface ArtifactSourcesInput {
  taskId: string
  delegateIntents?: readonly SideEffectIntentRecord[]
  checkpoints?: readonly CheckpointRecord[]
  verifierResults?: readonly VerifierResultRecord[]
  audits?: readonly AuditRecordRow[]
  attachments?: readonly AttachmentArtifactInput[]
}

const SOURCE_ORDER: readonly ArtifactSource[] = [
  'delegate',
  'checkpoint',
  'verifier',
  'attachment',
  'raw_log',
  'audit',
  'workspace',
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const SHA256_PATTERN = /^[0-9a-f]{64}$/u

function shaField(value: unknown): string | undefined {
  return typeof value === 'string' && SHA256_PATTERN.test(value) ? value : undefined
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** 记录里的相对路径：统一 `/`、去掉 `./`；绝对路径原样保留（作为工作区外指针）。 */
function displayPathOf(workspaceRoot: string | undefined, raw: string): string {
  if (!isAbsolute(raw)) {
    return raw.replace(/\\/gu, '/').replace(/^\.\//u, '')
  }
  if (workspaceRoot === undefined) return raw
  const root = resolve(workspaceRoot)
  const absolute = resolve(raw)
  if (absolute === root) return '.'
  return absolute.startsWith(`${root}${sep}`) ? absolute.slice(root.length + 1).replace(/\\/gu, '/') : raw
}

function entryId(source: ArtifactSource, path: string, runId: string | undefined, recordId: string): string {
  return `${source}:${path}:${runId ?? '-'}:${recordId}`
}

function delegateDrafts(
  intents: readonly SideEffectIntentRecord[],
  workspaceRoot: string | undefined,
): ArtifactDraft[] {
  const drafts: ArtifactDraft[] = []
  for (const intent of intents) {
    if (intent.operation !== 'delegate') continue
    const evidence = isRecord(intent.evidence) ? intent.evidence : {}
    const artifacts = Array.isArray(evidence.artifacts) ? evidence.artifacts : []
    for (const item of artifacts) {
      if (!isRecord(item) || typeof item.path !== 'string' || item.path.trim().length === 0) continue
      const path = displayPathOf(workspaceRoot, item.path)
      const met = item.met === true
      const reason = typeof item.reason === 'string' && item.reason.length > 0 ? item.reason : undefined
      const expect = item.expect === 'created' || item.expect === 'modified' ? item.expect : undefined
      drafts.push({
        id: entryId('delegate', path, intent.runId ?? undefined, intent.id),
        path,
        source: 'delegate',
        ...(intent.runId === null ? {} : { runId: intent.runId }),
        stepId: intent.stepId,
        createdAt: intent.updatedAt,
        verified: met,
        verifiedAt: intent.updatedAt,
        ...(isAbsolute(path) ? { outsideWorkspace: true } : {}),
        ...(met
          ? { detail: `delegate 回收核验通过${expect === undefined ? '' : `（expect=${expect}）`}` }
          : { detail: `delegate 回收核验未通过${expect === undefined ? '' : `（expect=${expect}）`}${reason === undefined ? '：产出的文件不是登记的那一份' : `：${reason}`}` }),
      })
    }
  }
  return drafts
}

/** checkpoint manifest 兼容 `{files:[...]}`（既有写入形状）与文件数组两种；其它形状忽略（不猜）。 */
function manifestFiles(manifest: unknown): unknown[] {
  if (Array.isArray(manifest)) return manifest
  if (isRecord(manifest) && Array.isArray(manifest.files)) return manifest.files
  return []
}

function checkpointDrafts(checkpoints: readonly CheckpointRecord[], workspaceRoot: string | undefined): ArtifactDraft[] {
  const drafts: ArtifactDraft[] = []
  for (const checkpoint of checkpoints) {
    for (const item of manifestFiles(checkpoint.artifactManifest)) {
      const raw = typeof item === 'string' ? item : isRecord(item) ? item.path : undefined
      if (typeof raw !== 'string' || raw.trim().length === 0) continue
      const path = displayPathOf(workspaceRoot, raw)
      const record = isRecord(item) ? item : {}
      drafts.push({
        id: entryId('checkpoint', path, checkpoint.runId, checkpoint.id),
        path,
        ...(shaField(record.sha256) === undefined ? {} : { sha256: shaField(record.sha256) }),
        ...(positiveNumber(record.bytes) === undefined ? {} : { bytes: positiveNumber(record.bytes) }),
        source: 'checkpoint',
        runId: checkpoint.runId,
        ...(checkpoint.stepId === null ? {} : { stepId: checkpoint.stepId }),
        createdAt: checkpoint.createdAt,
        verifiedAt: checkpoint.createdAt,
        ...(isAbsolute(path) ? { outsideWorkspace: true } : {}),
      })
    }
  }
  return drafts
}

function verifierDrafts(results: readonly VerifierResultRecord[], workspaceRoot: string | undefined): ArtifactDraft[] {
  const drafts: ArtifactDraft[] = []
  for (const result of results) {
    if (!isRecord(result.evidence)) continue
    const artifactPath = result.evidence.artifact_path
    if (typeof artifactPath !== 'string' || artifactPath.trim().length === 0) continue
    const path = displayPathOf(workspaceRoot, artifactPath)
    drafts.push({
      id: entryId('verifier', path, result.runId ?? undefined, result.id),
      path,
      ...(shaField(result.evidence.artifact_sha256) === undefined ? {} : { sha256: shaField(result.evidence.artifact_sha256) }),
      source: 'verifier',
      ...(result.runId === null ? {} : { runId: result.runId }),
      stepId: result.stepId,
      createdAt: result.createdAt,
      verifiedAt: result.createdAt,
      ...(isAbsolute(path) ? { outsideWorkspace: true } : {}),
    })
  }
  return drafts
}

function attachmentDrafts(
  attachments: readonly AttachmentArtifactInput[],
  workspaceRoot: string | undefined,
): ArtifactDraft[] {
  return attachments.map((attachment) => {
    const rawHostPath = attachment.path !== undefined && attachment.path.length > 0 ? attachment.path : undefined
    const hostPath = rawHostPath === undefined ? undefined : displayPathOf(workspaceRoot, rawHostPath)
    /** 没有宿主路径的内容寻址附件：存在性只能按附件登记，不能假装 stat 过。 */
    const registeredOnly = hostPath === undefined
    const exists = attachment.exists === true
    const unverified = registeredOnly && !exists
    return {
      id: entryId('attachment', hostPath ?? attachment.attachmentId, attachment.runId, attachment.attachmentId),
      path: hostPath ?? attachment.attachmentId,
      ...(shaField(attachment.sha256) === undefined ? {} : { sha256: shaField(attachment.sha256) }),
      ...(positiveNumber(attachment.bytes) === undefined ? {} : { bytes: positiveNumber(attachment.bytes) }),
      ...(attachment.mime === undefined ? {} : { mime: attachment.mime }),
      source: 'attachment' as const,
      ...(hostPath !== undefined && isAbsolute(hostPath) ? { outsideWorkspace: true } : {}),
      ...(attachment.runId === undefined ? {} : { runId: attachment.runId }),
      ...(attachment.stepId === undefined ? {} : { stepId: attachment.stepId }),
      ...(attachment.createdAt === undefined ? {} : { createdAt: attachment.createdAt, verifiedAt: attachment.createdAt }),
      ...(attachment.expiresAt === undefined ? {} : { expiresAt: attachment.expiresAt }),
      ...(registeredOnly && exists ? { pointer: true, detail: '内容寻址附件：没有宿主路径，按附件登记判存在' } : {}),
      ...(unverified
        ? {
            verified: false,
            detail: attachment.exists === false
              ? '附件登记记录说它已不存在'
              : '附件宿主文件未核验（登记里没有路径也没有存在性）',
          }
        : {}),
    }
  })
}

function auditDrafts(audits: readonly AuditRecordRow[]): ArtifactDraft[] {
  const drafts: ArtifactDraft[] = []
  for (const audit of audits) {
    if (audit.rawLogPath !== null && audit.rawLogPath.length > 0) {
      drafts.push({
        id: entryId('raw_log', audit.rawLogPath, audit.runId ?? undefined, audit.id),
        path: audit.rawLogPath,
        mime: 'text/plain',
        source: 'raw_log',
        ...(audit.runId === null ? {} : { runId: audit.runId }),
        createdAt: audit.createdAt,
        verifiedAt: audit.createdAt,
        outsideWorkspace: true,
        detail: `审计原文指针（verdict=${audit.verdict}）；全文走日志段，不经文件内容通道`,
      })
      continue
    }
    drafts.push({
      id: entryId('audit', `audit:${audit.id}`, audit.runId ?? undefined, audit.id),
      path: `audit:${audit.id}`,
      source: 'audit',
      ...(audit.runId === null ? {} : { runId: audit.runId }),
      createdAt: audit.createdAt,
      pointer: true,
      detail: `${audit.verdict} · ${audit.argv.join(' ')}${audit.decisionPath.length === 0 ? '' : ` · ${audit.decisionPath}`}`,
    })
  }
  return drafts
}

/** 五类来源 + raw_log/audit 指针 → 条目草稿（稳定 id；同路径不同来源各自成条）。 */
export function collectArtifactDrafts(input: ArtifactSourcesInput, workspaceRoot?: string): ArtifactDraft[] {
  const drafts = [
    ...delegateDrafts(input.delegateIntents ?? [], workspaceRoot),
    ...checkpointDrafts(input.checkpoints ?? [], workspaceRoot),
    ...verifierDrafts(input.verifierResults ?? [], workspaceRoot),
    ...attachmentDrafts(input.attachments ?? [], workspaceRoot),
    ...auditDrafts(input.audits ?? []),
  ]
  return drafts
}


/**
 * 修单 D2（2026-11-02）的硬上限。**扫描不是产物回收**：
 * - 条目数上限：一个任务工作区里通常只有几个产出文件，500 条足够覆盖真实场景；
 * - 递归深度：防止把深目录树整棵拖进一次 `taskFiles`；
 * - 单文件哈希上限 + 整次哈希预算：列表要为每个文件给 sha256，但不能把几十 GB 读穿。
 */
export const WORKSPACE_SCAN_MAX_ENTRIES = 500
export const WORKSPACE_SCAN_MAX_DEPTH = 6
export const WORKSPACE_SCAN_HASH_MAX_BYTES = 16 * 1024 * 1024
export const WORKSPACE_SCAN_HASH_BUDGET_BYTES = 64 * 1024 * 1024

/** 浏览器 / 包管理器生成的重目录不扫：不是用户产出，扫了只会挤掉真正的文件。 */
const WORKSPACE_SKIP_DIRS: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '__pycache__',
  '.venv',
  'venv',
  '.pnpm-store',
  '.cache',
  '.next',
  '.turbo',
  '.idea',
  '.vscode',
])

export interface WorkspaceScanOptions {
  maxEntries?: number
  maxDepth?: number
  hashMaxBytes?: number
  hashBudgetBytes?: number
  /** 已登记的相对路径：只用于说明「同路径也有已登记条目」，不改变来源、不隐藏文件。 */
  registeredPaths?: ReadonlySet<string>
}

export interface WorkspaceScanResult {
  drafts: ArtifactDraft[]
  info: WorkspaceScanInfo
}

function withExtraDetail(base: string | undefined, extra: string): string {
  return base === undefined || base.length === 0 ? extra : `${base}；${extra}`
}

export function scanWorkspaceFiles(workspaceRoot: string, options: WorkspaceScanOptions = {}): WorkspaceScanResult {
  const maxEntries = options.maxEntries ?? WORKSPACE_SCAN_MAX_ENTRIES
  const maxDepth = options.maxDepth ?? WORKSPACE_SCAN_MAX_DEPTH
  const hashMaxBytes = options.hashMaxBytes ?? WORKSPACE_SCAN_HASH_MAX_BYTES
  let hashBudget = options.hashBudgetBytes ?? WORKSPACE_SCAN_HASH_BUDGET_BYTES

  let rootStat: Stats
  try {
    rootStat = statSync(workspaceRoot)
  } catch {
    return {
      drafts: [],
      info: { state: 'missing', files: 0, truncated: false, skippedSymlinks: 0, note: '任务工作区不存在：没有可浏览的工作区文件' },
    }
  }
  if (!rootStat.isDirectory()) {
    return {
      drafts: [],
      info: { state: 'unreadable', files: 0, truncated: false, skippedSymlinks: 0, note: '任务工作区不是目录：无法列出工作区文件' },
    }
  }
  const root = realpathOrUndefined(workspaceRoot)
  if (root === undefined) {
    return {
      drafts: [],
      info: { state: 'unreadable', files: 0, truncated: false, skippedSymlinks: 0, note: '任务工作区不可解析（realpath 失败）：无法列出工作区文件' },
    }
  }

  const drafts: ArtifactDraft[] = []
  let truncated = false
  let skippedSymlinks = 0

  const walk = (absoluteDir: string, relativeDir: string, depth: number): void => {
    if (drafts.length >= maxEntries) {
      truncated = true
      return
    }
    let entries
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true })
    } catch {
      // 单个子目录读不了：跳过它但如实标记「列表不是全量」。
      truncated = true
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (drafts.length >= maxEntries) {
        truncated = true
        return
      }
      const relative = relativeDir.length === 0 ? entry.name : `${relativeDir}/${entry.name}`
      // 符号链接不跟随、不列出（与产物状态判定 / 内容通道同口径）。
      if (entry.isSymbolicLink()) {
        skippedSymlinks += 1
        continue
      }
      if (entry.isDirectory()) {
        if (WORKSPACE_SKIP_DIRS.has(entry.name.toLowerCase())) continue
        if (depth + 1 > maxDepth) {
          truncated = true
          continue
        }
        walk(resolve(absoluteDir, entry.name), relative, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      let stat: Stats
      try {
        stat = lstatSync(resolve(absoluteDir, entry.name))
      } catch {
        continue
      }
      if (!stat.isFile()) continue

      const sensitive = isSensitivePath(relative)
      const overHashLimit = stat.size > hashMaxBytes
      let detail: string | undefined
      let sha256: string | undefined
      if (sensitive) {
        detail = '敏感文件（密钥 / token / 凭证模式）：只列元信息，内容通道不开放'
      } else if (overHashLimit) {
        detail = '文件超过单文件哈希上限：只列元信息，未复算 sha256'
      } else if (stat.size > hashBudget) {
        detail = '本次扫描的哈希预算已用完：只列元信息，未复算 sha256'
      } else {
        try {
          sha256 = sha256FileSync(resolve(absoluteDir, entry.name))
          hashBudget -= stat.size
        } catch {
          detail = '文件不可读：只列元信息'
        }
      }
      if (options.registeredPaths?.has(relative) === true) {
        detail = withExtraDetail(detail, '同一路径也有「已登记产物」条目（见产物段）：这里按工作区真实文件列出')
      }
      const mime = mimeByExtension(relative)
      drafts.push({
        id: `workspace:${relative}`,
        path: relative,
        source: 'workspace',
        bytes: stat.size,
        // 扫描时刚 stat 过：status 由「读到了」这件事本身决定，不再二次 stat/hash。
        fresh: true,
        ...(sha256 === undefined ? {} : { sha256 }),
        ...(mime === undefined ? {} : { mime }),
        ...(sensitive ? { readable: false } : {}),
        ...(detail === undefined ? {} : { detail }),
      })
    }
  }

  walk(root, '', 0)

  return {
    drafts,
    info: {
      state: 'ok',
      files: drafts.length,
      truncated,
      skippedSymlinks,
      ...(truncated
        ? { note: '工作区文件命中扫描上限（条目数 / 递归深度 / 读目录失败）：文件段不是全量' }
        : {}),
    },
  }
}

// ───────────────────────── 状态判定（实时 stat / sha256） ─────────────────────────

export interface ArtifactStatusOptions {
  workspaceRoot: string
  now: number
  toleranceMs?: number
}

function insideRoot(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${sep}`)
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/** 同步流式哈希（1MB 块；不整读进内存）。 */
export function sha256FileSync(path: string, limitBytes?: number): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    let read = 0
    let total = 0
    while ((read = readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      const remaining = limitBytes === undefined ? read : Math.max(0, limitBytes - total)
      if (remaining <= 0) break
      hash.update(remaining >= read ? chunk.subarray(0, read) : chunk.subarray(0, remaining))
      total += read
      if (limitBytes !== undefined && total >= limitBytes) break
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

function absolutePathOf(workspaceRoot: string, path: string): string | undefined {
  if (isAbsolute(path)) {
    // 绝对指针：只有「显式登记的工作区外指针」才允许 stat（verifier / raw_log），
    // 其它绝对路径按越界处理。
    return resolve(path)
  }
  const candidate = resolve(workspaceRoot, path)
  return insideRoot(resolve(workspaceRoot), candidate) ? candidate : undefined
}

/**
 * 单条草稿 → 带 status 的条目。
 *
 * 判定顺序（越靠前越强）：
 * 1. 过期策略命中 → expired；
 * 2. 虚拟指针（audit）→ available（记录在即存在）；
 * 3. 磁盘：不存在 / 非普通文件 / 符号链接 / 越界 → missing；
 * 4. 有记录 sha256：复算不同 → hash_mismatch；相同 → available（hash 是比 mtime 更强的事实）；
 * 5. 无记录 sha256（delegate 等）：size 不符 / mtime 晚于核验时间 / 核验未通过 → external_modified；
 * 6. 其余 → available。
 */
export function statusOfDraft(draft: ArtifactDraft, options: ArtifactStatusOptions): { status: ArtifactStatus; detail?: string } {
  if (draft.expiresAt !== undefined && options.now > draft.expiresAt) {
    return { status: 'expired', detail: '按附件/产物过期策略已过期' }
  }
  if (draft.pointer === true) return { status: 'available', ...(draft.detail === undefined ? {} : { detail: draft.detail }) }
  // 工作区浏览条目：扫描时刚 stat 过，status 就是「刚读到了」；detail 说明敏感 / 超限 / 同路径已登记。
  if (draft.fresh === true) return { status: 'available', ...(draft.detail === undefined ? {} : { detail: draft.detail }) }

  const absolute = absolutePathOf(options.workspaceRoot, draft.path)
  if (absolute === undefined) {
    return { status: 'missing', detail: '路径越出任务工作区（词法边界），不读取' }
  }
  let linkStat: Stats
  try {
    linkStat = lstatSync(absolute)
  } catch {
    return { status: 'missing', detail: '磁盘上不存在这条记录指向的文件' }
  }
  if (linkStat.isSymbolicLink()) {
    return { status: 'missing', detail: '产物是符号链接：不跟随、不核验（防链接逃逸）' }
  }
  if (!linkStat.isFile()) {
    return { status: 'missing', detail: '不是普通文件（目录/设备等不当作产物）' }
  }
  const tolerance = options.toleranceMs ?? MTIME_TOLERANCE_MS
  if (draft.sha256 !== undefined) {
    if (linkStat.size > STATUS_HASH_MAX_BYTES) {
      // 超大文件：不复算哈希（避免列表读被大文件拖住），改用 size + mtime 判断并明示。
      const sizeMismatch = draft.bytes !== undefined && draft.bytes !== linkStat.size
      const touched = draft.verifiedAt !== undefined && linkStat.mtimeMs > draft.verifiedAt + tolerance
      if (sizeMismatch || touched) {
        return { status: 'external_modified', detail: '文件超过状态复算上限，且 size/mtime 与记录不一致' }
      }
      return { status: 'available', detail: '文件超过状态复算上限：只按 size/mtime 判定，未复算 sha256' }
    }
    const actual = sha256FileSync(absolute)
    if (actual !== draft.sha256) {
      return { status: 'hash_mismatch', detail: `记录 sha256=${draft.sha256.slice(0, 12)}…，当前=${actual.slice(0, 12)}…` }
    }
    return { status: 'available', ...(detailWithPointer(draft) === undefined ? {} : { detail: detailWithPointer(draft) }) }
  }
  if (draft.verified === false) {
    // 来源记录明确说「这条产物没通过回收核验」：文件即使还在磁盘上，也不是登记的那份产物。
    // 契约没有「未核验」这一档，用 missing（产物不可作为已产出证据）表达，detail 说明原因。
    return { status: 'missing', detail: draft.detail ?? '来源记录显示这条产物未通过核验，不可当作已产出证据' }
  }
  const sizeMismatch = draft.bytes !== undefined && draft.bytes !== linkStat.size
  const touched = draft.verifiedAt !== undefined && linkStat.mtimeMs > draft.verifiedAt + tolerance
  if (sizeMismatch || touched) {
    return {
      status: 'external_modified',
      detail: sizeMismatch ? '当前文件大小与记录不一致（记录下来后疑似被外部改写）' : '修改时间晚于记录时刻（记录下来后疑似被外部改动）',
    }
  }
  return { status: 'available', ...(detailWithPointer(draft) === undefined ? {} : { detail: detailWithPointer(draft) }) }
}

/** 工作区外指针（raw_log / verifier 越界路径）：可列元信息，但内容通道不开放。 */
function detailWithPointer(draft: ArtifactDraft): string | undefined {
  if (draft.outsideWorkspace !== true) return draft.detail
  return draft.detail === undefined ? '工作区外指针：只列元信息，内容通道不开放' : `${draft.detail}（工作区外指针：内容通道不开放）`
}

// ───────────────────────── 路径边界 / 敏感文件（内容通道与 fileRead 共用） ─────────────────────────

const SENSITIVE_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..*)?$/u,
  /^\.npmrc$/u,
  /^\.netrc$/u,
  /^\.pgpass$/u,
  /^\.htpasswd$/u,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/u,
  /^\.?(?:secret|secrets|credential|credentials|token|tokens|password|passwd)(?:\..*)?$/u,
  /(?:^|[._-])(?:secret|token|credential|password|passwd|private[-_]?key)(?:[._-]|$)/u,
]

const SENSITIVE_EXTENSIONS: readonly string[] = ['.pem', '.key', '.p12', '.pfx', '.keystore', '.jks', '.kdbx', '.asc', '.gpg']

const SENSITIVE_DIRS: readonly string[] = ['.ssh', '.aws', '.gnupg', '.secrets', 'secrets']

/** 路径是否命中敏感模式（.env / 密钥 / token / 凭证）；按段与文件名判定，大小写不敏感。 */
export function isSensitivePath(path: string): boolean {
  const segments = path.split(/[\\/]+/u).filter((segment) => segment.length > 0)
  for (const segment of segments) {
    const lower = segment.toLowerCase()
    if (SENSITIVE_DIRS.includes(lower)) return true
    if (SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(lower))) return true
    if (SENSITIVE_EXTENSIONS.includes(extname(lower))) return true
  }
  return false
}

export type SafePathResult =
  | { ok: true; absolute: string; relative: string; root: string }
  | { ok: false; code: Exclude<FileReadErrorCode, 'task_not_found' | 'unreadable'>; message: string }

/**
 * 词法 + realpath 双边界：
 * - 词法：拒绝绝对路径、`..`/`.`/空段，解析后必须位于根内（防 `../`）；
 * - realpath：根与目标都解析真实路径后再比一次（防符号链接逃逸）；
 * - 敏感：词法相对路径与 realpath 相对路径都查（防「无辜名字的链接指向 .env」）。
 */
export function resolveWorkspaceFile(workspaceRoot: string, rawPath: string): SafePathResult {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    return { ok: false, code: 'invalid_path', message: 'path 必须是非空字符串' }
  }
  const path = rawPath.trim()
  if (path.includes('\u0000')) return { ok: false, code: 'invalid_path', message: 'path 含 NUL 字符' }
  if (isAbsolute(path)) return { ok: false, code: 'outside_workspace', message: '只接受任务工作区内的相对路径' }
  if (path.includes('\\')) return { ok: false, code: 'invalid_path', message: 'path 不接受反斜杠（平台无关的相对路径）' }
  const segments = path.split('/')
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return { ok: false, code: 'outside_workspace', message: 'path 含空段 / `.` / `..`：拒绝越界访问' }
  }
  if (isSensitivePath(path)) {
    return { ok: false, code: 'sensitive_path', message: '敏感文件（.env / 密钥 / token / 凭证模式）不开放读取' }
  }
  const lexicalRoot = resolve(workspaceRoot)
  const lexicalTarget = resolve(lexicalRoot, path)
  if (!insideRoot(lexicalRoot, lexicalTarget) || lexicalTarget === lexicalRoot) {
    return { ok: false, code: 'outside_workspace', message: 'path 越出任务工作区' }
  }
  // 末段是符号链接：不跟随（与产物状态判定同口径）。中间目录的链接仍由下面的
  // realpath 白名单兜底——解析后必须还在工作区内。
  try {
    if (lstatSync(lexicalTarget).isSymbolicLink()) {
      return { ok: false, code: 'outside_workspace', message: '符号链接不开放读取（防链接逃逸）' }
    }
  } catch {
    return { ok: false, code: 'not_found', message: '文件不存在' }
  }
  const root = realpathOrUndefined(lexicalRoot)
  if (root === undefined) return { ok: false, code: 'workspace_unavailable', message: '任务工作区不存在或不可解析' }
  const target = realpathOrUndefined(lexicalTarget)
  if (target === undefined) return { ok: false, code: 'not_found', message: '文件不存在' }
  if (!insideRoot(root, target) || target === root) {
    return { ok: false, code: 'outside_workspace', message: 'realpath 越出任务工作区（疑似符号链接逃逸）' }
  }
  const relative = target.slice(root.length + 1).replace(/\\/gu, '/')
  if (isSensitivePath(relative)) {
    return { ok: false, code: 'sensitive_path', message: '敏感文件（.env / 密钥 / token / 凭证模式）不开放读取' }
  }
  return { ok: true, absolute: target, relative, root }
}

// ───────────────────────── MIME / 嗅探 ─────────────────────────

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.text': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jsonl': 'application/x-ndjson; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8',
  '.tsx': 'text/plain; charset=utf-8',
  '.js': 'text/plain; charset=utf-8',
  '.jsx': 'text/plain; charset=utf-8',
  '.mjs': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.sh': 'text/plain; charset=utf-8',
  '.css': 'text/plain; charset=utf-8',
  '.html': 'text/plain; charset=utf-8',
  '.htm': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
}

/** 会被浏览器当页面/脚本渲染的类型：内容通道一律降级成 text/plain（或下载）。 */
const NEVER_RENDERED_MIME = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml)/iu

function sniffImageMime(head: Uint8Array): string | undefined {
  const starts = (...bytes: number[]): boolean => bytes.every((byte, index) => head[index] === byte)
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x47, 0x49, 0x46, 0x38)) return 'image/gif'
  if (starts(0x52, 0x49, 0x46, 0x46) && [0x57, 0x45, 0x42, 0x50].every((byte, index) => head[8 + index] === byte)) return 'image/webp'
  return undefined
}

function hasNulByte(bytes: Uint8Array): boolean {
  for (const byte of bytes) {
    if (byte === 0) return true
  }
  return false
}

/** 读文件头（≤8KB），用于二进制 / 图片嗅探；不整读。 */
function readHead(path: string, maxBytes = SNIFF_BYTES): Uint8Array {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(maxBytes)
    const read = readSync(fd, buffer, 0, maxBytes, 0)
    return buffer.subarray(0, Math.max(read, 0))
  } finally {
    closeSync(fd)
  }
}

function mimeByExtension(path: string): string | undefined {
  return MIME_BY_EXTENSION[extname(path).toLowerCase()]
}

// ───────────────────────── 任务工作区解析 ─────────────────────────

/** 任务工作区 = 任务 originWorkspace（外部登记工作区允许）→ 组合 workspaceRoot → 引擎默认根。 */
export function resolveTaskWorkspaceRoot(
  store: EngineStore,
  taskId: string,
  fallbackRoot: string | undefined,
): { task: TaskRecord; workspaceRoot: string } | undefined {
  const task = getTaskRecord(store, taskId)
  if (task === undefined) return undefined
  const origin = task.originWorkspace
  const workspaceRoot = origin !== null && origin.trim().length > 0
    ? resolve(origin)
    : resolve(fallbackRoot ?? DEFAULT_WORKSPACE_ROOT)
  return { task, workspaceRoot }
}

// ───────────────────────── bus/taskFiles ─────────────────────────

export interface TaskFilesServiceOptions {
  store: EngineStore
  /** 任务没有 originWorkspace 时的兜底根（与运行时 workspaceRoot 同源）；缺省 = 引擎默认。 */
  workspaceRoot?: string
  /** 附件登记来源（可选；没有任务级附件表，集成者按需注入）。 */
  attachments?: (input: { task: TaskRecord; workspaceRoot: string }) => readonly AttachmentArtifactInput[]
  now?: () => number
}

export interface TaskFilesService {
  taskFiles(query: TaskFilesQuery): TaskFilesResponse
  fileRead(query: FileReadQuery): FileReadResponse
  /** 供 HTTP 内容通道复用的工作区解析（任务不存在 → undefined）。 */
  resolveTaskWorkspace(taskId: string): string | undefined
}

function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0
  const match = /^offset:(\d+)$/u.exec(cursor)
  if (match === null) throw new TaskFilesError('bus/invalid-args', `taskFiles: cursor 不合法（收到 ${JSON.stringify(cursor)}）`)
  const offset = Number(match[1])
  if (!Number.isSafeInteger(offset)) throw new TaskFilesError('bus/invalid-args', 'taskFiles: cursor 超出安全整数范围')
  return offset
}

function eventCursorOf(store: EngineStore, taskId: string): string {
  // 与 bus/taskPage 完全同口径（task-page.ts 的 taskEventCursor），不再用「仅领域最大 id」旧口径。
  return taskEventCursor(store, taskId)
}

function sourceRank(source: ArtifactSource): number {
  const index = SOURCE_ORDER.indexOf(source)
  return index === -1 ? SOURCE_ORDER.length : index
}

/** 稳定排序：来源 → 路径 → 记录时刻 → id（分页游标不会随两次请求漂移）。 */
export function compareArtifactDrafts(left: ArtifactDraft, right: ArtifactDraft): number {
  return sourceRank(left.source) - sourceRank(right.source)
    || left.path.localeCompare(right.path)
    || (left.createdAt ?? 0) - (right.createdAt ?? 0)
    || left.id.localeCompare(right.id)
}

export function createTaskFilesService(options: TaskFilesServiceOptions): TaskFilesService {
  const { store } = options
  const now = options.now ?? (() => Date.now())

  function requireTask(taskId: string | undefined): { task: TaskRecord; workspaceRoot: string } {
    if (typeof taskId !== 'string' || taskId.trim().length === 0) {
      throw new TaskFilesError('bus/invalid-args', 'taskFiles: taskId 必须是非空字符串')
    }
    const resolvedTask = resolveTaskWorkspaceRoot(store, taskId, options.workspaceRoot)
    if (resolvedTask === undefined) {
      throw new TaskFilesError('bus/task-not-found', `taskFiles: 任务不存在 ${taskId}`)
    }
    return resolvedTask
  }

  return {
    resolveTaskWorkspace(taskId) {
      return resolveTaskWorkspaceRoot(store, taskId, options.workspaceRoot)?.workspaceRoot
    },

    taskFiles(query) {
      const { task, workspaceRoot } = requireTask(query.taskId)
      const offset = parseCursor(query.cursor)
      const rawLimit = query.limit ?? TASK_FILES_DEFAULT_LIMIT
      if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit <= 0) {
        throw new TaskFilesError('bus/invalid-args', `taskFiles: limit 必须是正整数（收到 ${JSON.stringify(query.limit)}）`)
      }
      const limit = Math.min(rawLimit, TASK_FILES_MAX_LIMIT)

      const registered = collectArtifactDrafts({
        taskId: task.id,
        delegateIntents: listSideEffectIntentRecords(store, { taskId: task.id, limit: 1000 }),
        checkpoints: listCheckpointRecords(store, { taskId: task.id, limit: 1000 }),
        verifierResults: listVerifierResultRecords(store, { taskId: task.id, limit: 1000 }),
        audits: listAuditRecords(store, { taskId: task.id, limit: 1000 }),
        ...(options.attachments === undefined ? {} : { attachments: options.attachments({ task, workspaceRoot }) }),
      }, workspaceRoot)
      // 文件段 = 工作区真实文件（读时扫描）；产物段 = 已登记证据。两段各自成条，
      // 同路径文件会同时出现在两段（工作区条目 detail 会说明「同路径也有已登记条目」）。
      const registeredPaths = new Set(
        registered
          .filter((draft) => draft.pointer !== true && !isAbsolute(draft.path))
          .map((draft) => draft.path),
      )
      const scanned = scanWorkspaceFiles(workspaceRoot, { registeredPaths })
      const drafts = [...registered, ...scanned.drafts].sort(compareArtifactDrafts)

      const page = drafts.slice(offset, offset + limit)
      const timestamp = now()
      const entries = page.map((draft) => {
        const { status, detail } = statusOfDraft(draft, { workspaceRoot, now: timestamp })
        const mime = draft.mime ?? mimeByExtension(draft.path)
        const readable = draft.pointer !== true && draft.outsideWorkspace !== true && draft.readable !== false
        return {
          id: draft.id,
          path: draft.path,
          ...(draft.sha256 === undefined ? {} : { sha256: draft.sha256 }),
          ...(draft.bytes === undefined ? {} : { bytes: draft.bytes }),
          ...(mime === undefined ? {} : { mime }),
          source: draft.source,
          ...(draft.runId === undefined ? {} : { runId: draft.runId }),
          ...(draft.stepId === undefined ? {} : { stepId: draft.stepId }),
          ...(draft.createdAt === undefined ? {} : { createdAt: draft.createdAt }),
          status,
          ...(detail === undefined ? {} : { detail }),
          ...(readable ? {} : { readable: false }),
        } satisfies ArtifactEntry
      })

      const nextOffset = offset + entries.length
      return {
        entries,
        ...(nextOffset < drafts.length ? { nextCursor: `offset:${String(nextOffset)}` } : {}),
        taskVersion: task.taskVersion,
        eventCursor: eventCursorOf(store, task.id),
        workspace: scanned.info,
      }
    },

    fileRead(query) {
      if (typeof query.taskId !== 'string' || query.taskId.trim().length === 0) {
        return { kind: 'error', code: 'task_not_found', message: 'taskId 必须是非空字符串' }
      }
      const resolvedTask = resolveTaskWorkspaceRoot(store, query.taskId, options.workspaceRoot)
      if (resolvedTask === undefined) {
        return { kind: 'error', code: 'task_not_found', message: `任务不存在 ${query.taskId}` }
      }
      return readWorkspaceFile({
        workspaceRoot: resolvedTask.workspaceRoot,
        path: query.path,
        ...(query.maxBytes === undefined ? {} : { maxBytes: query.maxBytes }),
      })
    },
  }
}

// ───────────────────────── bus/fileRead（纯函数，HTTP 也复用判定） ─────────────────────────

export interface ReadWorkspaceFileInput {
  workspaceRoot: string
  path: string
  maxBytes?: number
}

function clampMaxBytes(maxBytes: number | undefined): number {
  if (maxBytes === undefined || !Number.isFinite(maxBytes)) return FILE_READ_DEFAULT_MAX_BYTES
  return Math.max(1, Math.min(Math.floor(maxBytes), FILE_READ_HARD_MAX_BYTES))
}

/**
 * 任务工作区内只读读取：文本给前 `maxBytes` + truncated；图片/二进制只给元信息；
 * 敏感、越界、符号链接、缺失全部结构化拒绝（不返回内容）。
 */
export function readWorkspaceFile(input: ReadWorkspaceFileInput): FileReadResponse {
  const resolved = resolveWorkspaceFile(input.workspaceRoot, input.path)
  if (!resolved.ok) return { kind: 'error', code: resolved.code, message: resolved.message }
  let stat
  try {
    stat = statSync(resolved.absolute)
  } catch {
    return { kind: 'error', code: 'not_found', message: '文件不存在' }
  }
  if (!stat.isFile()) return { kind: 'error', code: 'not_a_file', message: '不是普通文件' }
  const size = stat.size
  let head: Uint8Array
  try {
    head = readHead(resolved.absolute)
  } catch {
    return { kind: 'error', code: 'unreadable', message: '文件不可读' }
  }
  let sha256: string
  try {
    sha256 = sha256FileSync(resolved.absolute)
  } catch {
    return { kind: 'error', code: 'unreadable', message: '文件读取失败（哈希复算）' }
  }
  const sniffed = sniffImageMime(head)
  const extensionMime = mimeByExtension(resolved.relative) ?? mimeByExtension(resolved.absolute)
  if (sniffed !== undefined) {
    return { kind: 'image', bytes: size, sha256, mime: sniffed }
  }
  const binary = hasNulByte(head) || (extensionMime !== undefined && !extensionMime.startsWith('text/') && !MIME_TEXTUAL.has(extensionMime.split(';')[0] ?? ''))
  if (binary) {
    return { kind: 'binary', bytes: size, sha256, mime: extensionMime ?? 'application/octet-stream' }
  }
  const maxBytes = clampMaxBytes(input.maxBytes)
  const length = Math.min(size, maxBytes)
  let text = ''
  try {
    const fd = openSync(resolved.absolute, 'r')
    try {
      const buffer = Buffer.allocUnsafe(length)
      const read = length === 0 ? 0 : readSync(fd, buffer, 0, length, 0)
      text = buffer.subarray(0, Math.max(read, 0)).toString('utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return { kind: 'error', code: 'unreadable', message: '文件读取失败' }
  }
  return {
    kind: 'text',
    text,
    truncated: size > length,
    bytes: size,
    sha256,
    mime: extensionMime ?? 'text/plain; charset=utf-8',
  }
}

const MIME_TEXTUAL: ReadonlySet<string> = new Set([
  'text/plain',
  'text/markdown',
  'text/csv',
  'text/tab-separated-values',
  'text/yaml',
  'application/json',
  'application/x-ndjson',
  'application/xml',
])

// ───────────────────────── HTTP GET /api/file-content ─────────────────────────

export interface FileContentHandlerDeps {
  /** 任务 → 任务工作区（任务不存在必须返回 undefined）。 */
  resolveTaskWorkspace(taskId: string): string | undefined
  /** 测试注入点：记录真分段参数；缺省 = node:fs 的 createReadStream。 */
  createReadStream?: (path: string, options: { start: number; end: number }) => ReadStream
}

export interface ParsedByteRange {
  start: number
  end: number
}

/** `bytes=start-end` / `bytes=start-` / `bytes=-suffix`；无 Range → undefined，非法 → 'invalid'。 */
export function parseByteRange(header: string | null, total: number): ParsedByteRange | 'invalid' | undefined {
  if (header === null || header.trim().length === 0) return undefined
  if (total === 0) return 'invalid'
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (match === null) return 'invalid'
  const startText = match[1] ?? ''
  const endText = match[2] ?? ''
  if (startText.length === 0 && endText.length === 0) return 'invalid'
  if (startText.length === 0) {
    const suffix = Number(endText)
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid'
    return { start: Math.max(0, total - suffix), end: total - 1 }
  }
  const start = Number(startText)
  if (!Number.isInteger(start) || start < 0 || start >= total) return 'invalid'
  const end = endText.length === 0 ? total - 1 : Number(endText)
  if (!Number.isInteger(end) || end < start) return 'invalid'
  return { start, end: Math.min(end, total - 1) }
}

/**
 * `Content-Disposition` 文件名净化：去路径分隔 / 控制字符 / 引号，非 ASCII → `_`；
 * 原名另走 RFC 5987 的 `filename*`（百分号编码），两段都安全。
 */
export function sanitizeDownloadFilename(raw: string, fallback = 'download'): { ascii: string; encoded: string } {
  const base = raw.split(/[\\/]+/u).filter((part) => part.length > 0).at(-1) ?? ''
  const stripped = base
    .replace(/[\u0000-\u001f\u007f]/gu, '')
    .replace(/["\\]/gu, '')
    .replace(/;/gu, '')
    .trim()
  if (stripped.length === 0) return { ascii: fallback, encoded: encodeURIComponent(fallback) }
  const ascii = stripped.replace(/[^\x20-\x7e]/gu, '_').slice(0, 120) || fallback
  // RFC 5987 的 attr-char 不含 `'()*`；encodeURIComponent 会保留它们，这里补成百分号编码。
  const encoded = encodeURIComponent(stripped.slice(0, 120)).replace(/['()*]/gu, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return { ascii, encoded }
}

/** `bytes=a-b` 查询参数 → Range 头等价格式（只接受 `start-end` / `start-`）。 */
function byteQueryToRange(value: string | null): string | null | 'invalid' {
  if (value === null) return null
  const match = /^(\d*)-(\d*)$/u.exec(value.trim())
  if (match === null || (match[1] === '' && match[2] === '')) return 'invalid'
  return `bytes=${value.trim()}`
}

function plainText(body: string, status: number, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers },
  })
}

/**
 * `GET|HEAD /api/file-content?taskId&path[&download=1][&bytes=a-b]` 的**独立 handler**。
 *
 * 鉴权（owner token + Host/Origin fence）由 connection 的 exact Fetch route 提供——
 * 集成者一行挂载即可，handler 本身不再造第二套鉴权。响应纪律：
 * - 成功：`createReadStream(start,end)` 真分段（不 readFileSync 整读），200/206；
 * - Range 非法：416 + `content-range: bytes * /total`；
 * - HTML/HTM/SVG：非下载一律 `text/plain`，下载一律 `application/octet-stream` + attachment；
 * - 越界 / 符号链接 / 敏感文件：403（与 404「真不存在」区分）。
 */
export function createFileContentHandler(deps: FileContentHandlerDeps): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return plainText('method not allowed', 405, { allow: 'GET, HEAD' })
    }
    const url = new URL(request.url)
    const taskId = url.searchParams.get('taskId')
    const path = url.searchParams.get('path')
    if (taskId === null || taskId.trim().length === 0) return plainText('taskId is required', 400)
    if (path === null || path.trim().length === 0) return plainText('path is required', 400)
    const workspaceRoot = deps.resolveTaskWorkspace(taskId)
    if (workspaceRoot === undefined) return plainText('task not found', 404)
    const resolved = resolveWorkspaceFile(workspaceRoot, path)
    if (!resolved.ok) {
      const status = resolved.code === 'not_found' || resolved.code === 'workspace_unavailable' ? 404 : 403
      return plainText(resolved.message, status)
    }
    let stat
    try {
      stat = statSync(resolved.absolute)
    } catch {
      return plainText('file not found', 404)
    }
    if (!stat.isFile()) return plainText('not a file', 403)
    const total = stat.size

    const queryRange = byteQueryToRange(url.searchParams.get('bytes'))
    if (queryRange === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${String(total)}`, 'accept-ranges': 'bytes', 'cache-control': 'no-store' },
      })
    }
    const range = parseByteRange(queryRange ?? request.headers.get('range'), total)
    if (range === 'invalid') {
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${String(total)}`, 'accept-ranges': 'bytes', 'cache-control': 'no-store' },
      })
    }
    const start = range?.start ?? 0
    const end = range?.end ?? (total === 0 ? -1 : total - 1)
    const length = total === 0 ? 0 : end - start + 1

    const download = url.searchParams.get('download') === '1'
    let mime: string
    try {
      const head = readHead(resolved.absolute)
      mime = sniffImageMime(head) ?? mimeByExtension(resolved.relative) ?? mimeByExtension(resolved.absolute) ?? 'application/octet-stream'
    } catch {
      return plainText('file unreadable', 500)
    }
    const dangerous = isNeverRenderedPath(resolved.relative) || NEVER_RENDERED_MIME.test(mime)
    const contentType = download
      ? 'application/octet-stream'
      : dangerous
        ? 'text/plain; charset=utf-8'
        : mime
    const headers: Record<string, string> = {
      'content-type': contentType,
      'accept-ranges': 'bytes',
      'content-length': String(length),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...(range === undefined ? {} : { 'content-range': `bytes ${String(start)}-${String(end)}/${String(total)}` }),
    }
    if (download || dangerous) {
      const filename = sanitizeDownloadFilename(resolved.relative)
      headers['content-disposition'] = `attachment; filename="${filename.ascii}"; filename*=UTF-8''${filename.encoded}`
    }
    if (request.method === 'HEAD' || length === 0) {
      return new Response(null, { status: range === undefined ? 200 : 206, headers })
    }
    const streamFactory = deps.createReadStream ?? createReadStream
    const stream = streamFactory(resolved.absolute, { start, end })
    stream.on('error', () => {
      // 响应头已发出，无法再改状态；显式销毁，避免悬挂连接。
      stream.destroy()
    })
    const body = Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>
    return new Response(body as unknown as BodyInit, { status: range === undefined ? 200 : 206, headers })
  }
}

/** 供前端 / 集成者构造内容通道 URL（与 handler 的参数名同源，避免两处漂移）。 */
export function fileContentUrl(
  taskId: string,
  path: string,
  options: { download?: boolean; bytes?: { start: number; end?: number } } = {},
): string {
  const params = new URLSearchParams({ taskId, path })
  if (options.download === true) params.set('download', '1')
  if (options.bytes !== undefined) {
    params.set('bytes', `${String(options.bytes.start)}-${options.bytes.end === undefined ? '' : String(options.bytes.end)}`)
  }
  return `/api/file-content?${params.toString()}`
}

/** 文件名是否属于「浏览器可渲染但本工程永不当页面渲染」的类型（测试与前端提示共用）。 */
export function isNeverRenderedPath(path: string): boolean {
  const extension = extname(path).toLowerCase()
  if (extension === '.html' || extension === '.htm' || extension === '.xhtml' || extension === '.svg') return true
  const mime = mimeByExtension(path)
  return mime !== undefined && NEVER_RENDERED_MIME.test(mime)
}

/** 展示用短哈希（前端徽标；不是校验入口）。 */
export function shortDigest(sha256: string | undefined): string | undefined {
  return sha256 === undefined ? undefined : sha256.slice(0, 12)
}
