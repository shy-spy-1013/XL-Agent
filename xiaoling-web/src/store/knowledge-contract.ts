import type {
  VaultCandidate,
  VaultIndexState,
  VaultOperation,
  VaultOperationStatus,
  VaultOperationsResponse,
  VaultQueryResponse,
  VaultReadResponse,
  VaultSetWritableResponse,
  VaultStatusEntry,
  VaultSyncReport,
  VaultWriteKind,
} from '@personal/event-bus/vault-contract'
import type { RpcOutcome } from '../protocol/rpc.ts'

/**
 * K1 · 知识库前端契约解码（Lane 3）。
 *
 * 形状真源 = `packages/core-services/event-bus/src/vault-contract.ts`（冻结 wire 契约）；
 * 本文件**不重写字段**，只做「桥回来的 unknown → 契约类型」的窄化和人话错误映射。
 *
 * 纪律：
 * - 后端没实现 / 方法不存在 → 如实显示「不可用」，绝不用假候选 / 假命中填充页面；
 * - 字段缺一个就当解码失败（`knowledge/invalid-response`），不猜默认值；
 * - **K2（2026-11-12）新增写入语义**：只投影契约里的 `writable` / `VaultOperation` /
 *   `VaultSetWritableResponse`；笔记写入仍只经模型工具 + 逐次授权卡，本层没有第二写通道。
 * - 向后兼容（本 worktree 后端是 K1 旧代码）：`writable` 缺省按 `false`（只读）处理；
 *   `bus/vaultSetWritable` / `bus/vaultOperations` 不存在时如实报 404 人话，不造假结果。
 */

export interface KnowledgeFailureView {
  code: string
  message: string
}

/** 一条知识库绑定在界面上的状态投影（字段与 `VaultStatusEntry` 一一对应）。 */
export type VaultStatusView = VaultStatusEntry

export interface VaultDiscoverView {
  available: boolean
  candidates: VaultCandidate[]
  scannedRoots: string[]
}

export interface VaultQueryView {
  available: boolean
  hits: VaultQueryResponse['hits']
  total: number
  truncated: boolean
  notice?: VaultQueryResponse['notice']
}

export interface VaultReadView extends VaultReadResponse {}

export interface VaultSyncView {
  report: VaultSyncReport
}

/**
 * 写操作投影（K2）。
 *
 * `patch` 是**契约外可选扩展**：冻结的 `VaultOperation` 只有 `diffRef`，当前
 * `bus/vaultOperations` 不回传统一 diff 文本。页面因此对 diff 入口做容错——
 * 有 `patch` 才显示「查看差异」，没有就不出现入口（绝不伪造差异内容）。
 */
export interface VaultOperationView extends VaultOperation {
  patch?: string
}

export interface VaultOperationsView {
  available: boolean
  operations: VaultOperationView[]
}

export interface VaultSetWritableView {
  available: boolean
  vaultId: string
  writable: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const items: string[] = []
  for (const item of value) {
    if (!isString(item)) return null
    items.push(item)
  }
  return items
}

function nullableNumber(value: unknown): number | null | undefined {
  if (value === null) return null
  return isFiniteNumber(value) ? value : undefined
}

/**
 * 解码一条 `VaultStatusEntry`。
 * 返回 undefined = 形状不合法（调用方按整体解码失败处理，不补默认值）。
 */
export function decodeVaultEntry(value: unknown): VaultStatusView | undefined {
  if (!isRecord(value)) return undefined
  const vaultId = value.vaultId
  const rootPath = value.rootPath
  const displayName = value.displayName
  const fileCount = value.fileCount
  const chunkCount = value.chunkCount
  const lastSyncAt = nullableNumber(value.lastSyncAt)
  const indexing = value.indexing
  if (!isString(vaultId) || !isString(rootPath) || !isString(displayName)) return undefined
  if (!isFiniteNumber(fileCount) || !isFiniteNumber(chunkCount)) return undefined
  if (lastSyncAt === undefined) return undefined
  if (typeof indexing !== 'boolean') return undefined
  let lastError: VaultStatusEntry['lastError'] = null
  if (value.lastError === null) {
    lastError = null
  } else if (isRecord(value.lastError) && isString(value.lastError.code) && isString(value.lastError.message)) {
    lastError = { code: value.lastError.code, message: value.lastError.message }
  } else {
    // 缺失（undefined）不是合法的「健康」：整条按解码失败处理。
    return undefined
  }
  return {
    vaultId,
    rootPath,
    displayName,
    fileCount,
    chunkCount,
    lastSyncAt,
    lastError,
    writable: value.writable === true,
    indexing,
  }
}

export function decodeVaultDiscover(value: unknown): VaultDiscoverView | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  if (!Array.isArray(value.candidates)) return undefined
  const candidates: VaultCandidate[] = []
  for (const item of value.candidates) {
    if (!isRecord(item) || !isString(item.path) || !isString(item.name)) return undefined
    candidates.push({ path: item.path, name: item.name })
  }
  const scannedRoots = stringArray(value.scannedRoots)
  if (scannedRoots === null) return undefined
  return { available: value.available, candidates, scannedRoots }
}

export function decodeVaultStatus(value: unknown): { available: boolean; vaults: VaultStatusView[] } | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  if (!Array.isArray(value.vaults)) return undefined
  const vaults: VaultStatusView[] = []
  for (const item of value.vaults) {
    const entry = decodeVaultEntry(item)
    if (entry === undefined) return undefined
    vaults.push(entry)
  }
  return { available: value.available, vaults }
}

export function decodeVaultQuery(value: unknown): VaultQueryView | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  if (!Array.isArray(value.hits)) return undefined
  if (!isFiniteNumber(value.total)) return undefined
  if (typeof value.truncated !== 'boolean') return undefined
  const notice = value.notice === undefined || value.notice === null
    ? undefined
    : value.notice === 'query-too-short' || value.notice === 'index-empty'
      ? value.notice
      : null
  if (notice === null) return undefined
  const hits: VaultQueryResponse['hits'] = []
  for (const item of value.hits) {
    if (!isRecord(item) || !isRecord(item.sourceRef)) return undefined
    hits.push(item as unknown as VaultQueryResponse['hits'][number])
  }
  return { available: value.available, hits, total: value.total, truncated: value.truncated, ...(notice === undefined ? {} : { notice }) }
}

export function decodeVaultRead(value: unknown): VaultReadView | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  if (!isString(value.vaultId) || !isString(value.path) || !isString(value.content)) return undefined
  if (value.title !== null && !isString(value.title)) return undefined
  if (stringArray(value.headingPath) === null) return undefined
  if (!isFiniteNumber(value.lineStart) || !isFiniteNumber(value.lineEnd) || !isFiniteNumber(value.totalLines)) return undefined
  if (typeof value.truncated !== 'boolean' || typeof value.stale !== 'boolean') return undefined
  if (!isString(value.sha256) || !isFiniteNumber(value.mtimeMs)) return undefined
  const previous = value.previous
  if (previous !== null && (!isRecord(previous) || !isString(previous.sha256) || !isString(previous.snippet))) return undefined
  const continuation = value.continuation
  if (continuation !== null && (!isRecord(continuation) || !isFiniteNumber(continuation.lineStart) || !isFiniteNumber(continuation.lineEnd))) return undefined
  return value as unknown as VaultReadView
}

export function decodeVaultSync(value: unknown): VaultSyncView | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  const report = value.report
  if (!isRecord(report)) return undefined
  if (!isString(report.vaultId) || typeof report.full !== 'boolean') return undefined
  for (const key of ['added', 'updated', 'removed', 'unchanged', 'chunks', 'durationMs', 'completedAt'] as const) {
    if (!isFiniteNumber(report[key])) return undefined
  }
  return { report: report as unknown as VaultSyncReport }
}

// ── K2 写入投影（只解码，不补默认值；非法即整条失败） ───────────────────────

const WRITE_KINDS: readonly VaultWriteKind[] = ['create', 'append', 'edit', 'delete']
const OPERATION_STATUSES: readonly VaultOperationStatus[] = ['RUNNING', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'CONFLICT']
const INDEX_STATES: readonly VaultIndexState[] = ['SYNCED', 'PENDING', 'FAILED']

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null
  return isString(value) ? value : undefined
}

/**
 * 解码一条 `VaultOperation`（任务卡 §6.1 的事实行）。
 *
 * `patch` 不在冻结契约里：只有后端额外附带时才收（用于 diff 入口），否则整行照常可用。
 */
export function decodeVaultOperation(value: unknown): VaultOperationView | undefined {
  if (!isRecord(value)) return undefined
  const operationId = value.operationId
  const vaultId = value.vaultId
  const relPath = value.relPath
  const kind = value.kind
  const status = value.status
  const indexState = value.indexState
  if (!isString(operationId) || !isString(vaultId) || !isString(relPath)) return undefined
  if (typeof kind !== 'string' || !WRITE_KINDS.includes(kind as VaultWriteKind)) return undefined
  if (typeof status !== 'string' || !OPERATION_STATUSES.includes(status as VaultOperationStatus)) return undefined
  if (typeof indexState !== 'string' || !INDEX_STATES.includes(indexState as VaultIndexState)) return undefined
  const expectedSha256 = nullableString(value.expectedSha256)
  const newSha256 = nullableString(value.newSha256)
  const backupRef = nullableString(value.backupRef)
  const diffRef = nullableString(value.diffRef)
  const auditRef = nullableString(value.auditRef)
  const taskId = nullableString(value.taskId)
  if (expectedSha256 === undefined || newSha256 === undefined) return undefined
  if (backupRef === undefined || diffRef === undefined || auditRef === undefined) return undefined
  if (taskId === undefined) return undefined
  if (!isFiniteNumber(value.createdAt) || !isFiniteNumber(value.updatedAt)) return undefined
  let error: VaultOperation['error'] = null
  if (value.error === null) {
    error = null
  } else if (isRecord(value.error) && isString(value.error.code) && isString(value.error.message)) {
    error = { code: value.error.code, message: value.error.message }
  } else {
    return undefined
  }
  const operation: VaultOperationView = {
    operationId,
    vaultId,
    relPath,
    kind: kind as VaultWriteKind,
    status: status as VaultOperationStatus,
    expectedSha256,
    newSha256,
    backupRef,
    diffRef,
    auditRef,
    indexState: indexState as VaultIndexState,
    taskId,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    error,
  }
  // 契约外扩展：只接受字符串，不改写契约行其它字段。
  if (isString(value.patch) && value.patch.length > 0) operation.patch = value.patch
  return operation
}

export function decodeVaultOperations(value: unknown): VaultOperationsView | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  const raw = value.operations
  if (!Array.isArray(raw)) return undefined
  const operations: VaultOperationsView['operations'] = []
  for (const item of raw) {
    const operation = decodeVaultOperation(item)
    if (operation === undefined) return undefined
    operations.push(operation)
  }
  // 显式对照契约形状，防止字段改名后悄悄「解码成功」。
  const shaped = { available: value.available, operations } satisfies VaultOperationsResponse
  return shaped
}

export function decodeVaultSetWritable(value: unknown): VaultSetWritableView | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.available !== 'boolean') return undefined
  if (!isString(value.vaultId) || value.vaultId.length === 0) return undefined
  if (typeof value.writable !== 'boolean') return undefined
  const shaped = { available: value.available, vaultId: value.vaultId, writable: value.writable } satisfies VaultSetWritableResponse
  return shaped
}

export const VAULT_WRITE_KIND_LABELS: Record<VaultWriteKind, string> = {
  create: '新建',
  append: '追加',
  edit: '修改',
  delete: '移入回收站',
}

export const VAULT_OPERATION_STATUS_LABELS: Record<VaultOperationStatus, string> = {
  RUNNING: '写入中',
  SUCCEEDED: '写入成功',
  FAILED: '写入失败',
  UNKNOWN: '待对账（结果未知）',
  CONFLICT: '冲突（未覆盖）',
}

export const VAULT_INDEX_STATE_LABELS: Record<VaultIndexState, string> = {
  SYNCED: '索引已同步',
  PENDING: '索引待同步',
  FAILED: '索引失败',
}

/**
 * 结构化错误的人话映射（`bus/vault-<code>` 与工具错误码同源）。
 * 拿不到已知码就原样显示后端消息；不吞掉事实。
 */
export function humanizeVaultError(code: string, message: string): KnowledgeFailureView {
  const normalized = code.replace(/^bus\/vault-/u, '').replace(/^vault\//u, '')
  switch (normalized) {
    case 'unavailable':
      return { code, message: '知识库插件不可用（当前组合没有装载 obsidian-vault 插件）；普通聊天与项目工作区不受影响。' }
    case 'not-a-vault':
      return { code, message: '这个目录不是 Obsidian 库（没有找到 `.obsidian/`）；换一个库目录再试。' }
    case 'not-bound':
      return { code, message: '还没有连接知识库：先在「功能 → 知识库」里连接一个库。' }
    case 'already-bound':
      return { code, message: '这个库已经连接过了；同一目录不允许重复绑定。' }
    case 'vault-not-found':
      return { code, message: '找不到这个知识库绑定（可能已被断开）：刷新状态后再试。' }
    case 'path-escape':
      return { code, message: '路径越出库根（拒绝 `../` / 绝对路径注入 / 出库符号链接）；没有读取任何内容。' }
    case 'not-markdown':
      return { code, message: '只支持库内的 Markdown 文件（`.md` / `.markdown`）；这个文件不在读取范围。' }
    case 'read-too-large':
      return { code, message: '这次阅读超过单次上限（400 行 / 64 KiB）：请缩小行范围或分段读取。' }
    case 'line-range-invalid':
      return { code, message: '行范围不合法（行号从 1 开始、结束行不能小于起始行）。' }
    case 'stale-ref':
      return { code, message: '这条引文对应的原文已变化：用新版本或移除引用后再发送。' }
    case 'index-behind':
      return { code, message: '索引暂时落后于磁盘（watcher 可能漏了事件）：先执行一次「同步」或「全量对账」。' }
    case 'io-error':
      return { code, message: '库目录不可读或文件读取失败：检查目录权限 / 磁盘，然后重试。' }
    case 'bind-failed':
      return { code, message: '连接失败：没有建立绑定；可以重试或换一个目录。' }
    case 'invalid-args':
      return { code, message: '请求参数不合法：没有执行任何读取。' }
    // K2（2026-11-12）：写入 / 授权 / 冲突 / 对账的人话；写入永不静默失败。
    case 'writable-disabled':
      return { code, message: '这个知识库现在是只读（写入开关未开启）：先在「功能 → 知识库」开启写入，再重试。' }
    case 'conflict':
      return { code, message: '磁盘上的笔记已被别人修改（版本不一致）：这次写入没有覆盖任何内容；请重新读取后再改。' }
    case 'target-exists':
      return { code, message: '目标笔记已存在：新建不会覆盖已有文件；换一个路径或改用追加 / 修改。' }
    case 'target-not-unique':
      return { code, message: '要改的那段文字出现了不止一次（或多段同时命中）：本次修改已拒绝，请给出更精确的原文。' }
    case 'section-not-found':
      return { code, message: '没有找到指定的章节标题：本次追加已拒绝（不会悄悄追加到全文末尾）。' }
    case 'unknown-unreconciled':
      return { code, message: '上一次写入结果还没对账（可能已落盘也可能没有）：先查文件与执行记录，确认前不能再次追加。' }
    case 'operation-not-found':
      return { code, message: '找不到这次写操作记录（可能已被清理）：以磁盘上的笔记与实际审计为准。' }
    case 'content-too-large':
      return { code, message: '这次写入的内容超过单次上限：没有写入任何内容，请拆分后再写。' }
    case 'rules-missing':
      return { code, message: '这个库没有可读的库级规则文件：分类与路径需要你先确认，Agent 不会自行发明分类。' }
    case 'vault-writable-disabled':
      return { code, message: '写入开关没有开启：这次没有执行任何写入。' }
    default:
      return { code, message: message.length > 0 ? message : `知识库命令失败（${code}）` }
  }
}

/** 桥/传输失败 → 人话失败（404 = 方法不存在；401 = 会话失效）。 */
export function knowledgeFailureOf(outcome: RpcOutcome<unknown>, command: string): KnowledgeFailureView {
  if (!outcome.ok) {
    const error = outcome.error
    if (error !== undefined && error !== null) return humanizeVaultError(error.code, error.message)
    if (outcome.status === 404) {
      return {
        code: 'knowledge/method-unavailable',
        message: `总线没有提供 ${command}（HTTP 404）：当前组合可能还没装载知识库插件；聊天与项目工作区不受影响。`,
      }
    }
    if (outcome.status === 401) {
      return { code: 'knowledge/unauthorized', message: '会话已失效（HTTP 401）：刷新页面重新鉴权后再试。' }
    }
    return { code: `knowledge/http-${outcome.status}`, message: `${command} 失败（HTTP ${outcome.status}）` }
  }
  return { code: 'knowledge/invalid-response', message: `${command} 的回执不是可识别的结构；没有展示任何假数据。` }
}

export function transportKnowledgeFailure(error: unknown, command: string): KnowledgeFailureView {
  return {
    code: 'knowledge/unreachable',
    message: `${command} 没有送达：${error instanceof Error ? error.message : String(error)}`,
  }
}

export function formatVaultTime(value: number | null): string {
  if (value === null || value <= 0) return '还没有同步过'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}

export function vaultStateLabel(entry: VaultStatusView): string {
  if (entry.indexing) return '索引中'
  if (entry.lastError !== null) return '同步 / 索引异常'
  return '索引健康'
}

export function vaultStateTone(entry: VaultStatusView): 'busy' | 'error' | 'ok' {
  if (entry.indexing) return 'busy'
  if (entry.lastError !== null) return 'error'
  return 'ok'
}

/** 同步报告的人话摘要（本次运行事实，不是「永远健康」）。 */
export function vaultSyncSummary(report: VaultSyncReport): string {
  return `新增 ${report.added} · 更新 ${report.updated} · 删除 ${report.removed} · 未变 ${report.unchanged} · chunk ${report.chunks} · 用时 ${Math.max(1, Math.round(report.durationMs))}ms`
}

/** K2：写开关的界面文案（只读是默认，可写必须显式开启）。 */
export function vaultWritableLabel(writable: boolean): string {
  return writable ? '可写（每次写入需授权）' : '只读 · 写入未开启'
}

/** K2：写操作时间（本地时区，秒级足够；不显示「还没有同步过」那种语义）。 */
export function formatOperationTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '—'
  return new Date(value).toLocaleString('zh-CN', { hour12: false })
}
