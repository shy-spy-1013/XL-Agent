
/** 瞬态事件（不占 seq，表为准，前端只当重查信号——同 NOTIFICATION_CHANGED 纪律）。 */
export const VAULT_STATE_CHANGED = 'vault.state.changed'

export type VaultStateChangeReason =
  | 'bind'
  | 'unbind'
  | 'sync'
  | 'sync-failed'
  | 'index-error'
  /** K2：写开关切换（默认只读 → 可写 / 回只读；前端重查 vaultStatus）。 */
  | 'writable'

export interface VaultStateChangedEvent {
  actor: string
  vaultId?: string
  reason: VaultStateChangeReason
}

/** 段落级引文指针（任务卡 §6.2 字段集；version 从 1 起）。 */
export interface VaultSourceRef {
  sourceRefVersion: 1
  vaultId: string
  /** 库内相对路径（正斜杠、不含 vaultRoot 前缀；允许空格与中文）。 */
  relPath: string
  /** 整文件/整节阅读没有 chunk 语义时为 null。 */
  chunkId: string | null
  title: string
  /** 从库根到当前小节的标题路径（不含笔记自身标题）。 */
  headingPath: string[]
  /** 1-based、闭区间；对应当次 sha256 的文件内容。 */
  lineStart: number
  lineEnd: number
  mtimeMs: number
  sha256: string
  snippet: string
}

/** `@` 选中后随消息发送的结构化引用（任务卡 §6.4）。 */
export interface KnowledgeRef {
  sourceRef: VaultSourceRef
  displayTitle: string
  /** 用户在联想里收窄的行范围；未收窄时缺省 = sourceRef 自身范围。 */
  selectedRange?: { lineStart: number; lineEnd: number }
}

// ---------------------------------------------------------------------------
// bus/vault* RPC（7 个；实现可合并读面，不得新增写语义）
// ---------------------------------------------------------------------------

/** 发现：只读候选目录的必要元数据（`.obsidian/` 存在性），绝不递归读正文。 */
export interface VaultCandidate {
  path: string
  name: string
}

export interface VaultDiscoverResponse {
  available: boolean
  candidates: VaultCandidate[]
  scannedRoots: string[]
}

export interface VaultStatusEntry {
  vaultId: string
  rootPath: string
  displayName: string
  fileCount: number
  chunkCount: number
  lastSyncAt: number | null
  /** 最近一次扫描/对账的结构化错误；null = 索引健康。 */
  lastError: { code: string; message: string } | null
  /** 本进程内是否正在扫描（重启后不自认 syncing，以库状态对账）。 */
  indexing: boolean
  /** K2：写开关（按库独立，默认 false=只读；绑定本身不开启写入）。 */
  writable: boolean
}

export interface VaultStatusResponse {
  available: boolean
  vaults: VaultStatusEntry[]
}

export interface VaultBindRequest {
  rootPath: string
  displayName?: string
  commandId: string
}

export interface VaultBindResponse {
  available: boolean
  vault: VaultStatusEntry
  /** 首次索引是否已随绑定启动（K1 绑定后自动建索引；进度走 vaultStatus 轮询）。 */
  initialSyncStarted: boolean
}

export interface VaultUnbindRequest {
  vaultId: string
  commandId: string
}

export interface VaultUnbindResponse {
  available: boolean
  ok: true
  removedFiles: number
  removedChunks: number
}

export interface VaultSyncReport {
  vaultId: string
  full: boolean
  added: number
  updated: number
  removed: number
  unchanged: number
  chunks: number
  durationMs: number
  completedAt: number
}

export interface VaultSyncRequest {
  vaultId?: string
  /** true = 全量对账（watcher 之外的对账补偿）；缺省 = 增量。 */
  full?: boolean
  commandId: string
}

export interface VaultSyncResponse {
  available: boolean
  report: VaultSyncReport
}

export interface VaultQueryRequest {
  vaultId?: string
  query: string
  folder?: string
  tag?: string
  /** 默认 5，最大 15。 */
  limit?: number
}

export interface VaultSearchHit {
  sourceRef: VaultSourceRef
}

export interface VaultQueryResponse {
  available: boolean
  hits: VaultSearchHit[]
  total: number
  truncated: boolean
  /** trigram 分词对 <3 字符查询不命中；此时 hits 为空并带提示，不算错误。 */
  notice?: 'query-too-short' | 'index-empty'
}

export interface VaultReadRequest {
  vaultId?: string
  /** sourceRef 与 path 至少提供一个；提供 sourceRef 时回读并校验版本。 */
  sourceRef?: Pick<
    VaultSourceRef,
    'sourceRefVersion' | 'vaultId' | 'relPath' | 'chunkId' | 'lineStart' | 'lineEnd' | 'sha256'
  >
  path?: string
  section?: string
  lineStart?: number
  lineEnd?: number
}

export interface VaultReadResponse {
  available: boolean
  vaultId: string
  path: string
  title: string | null
  headingPath: string[]
  content: string
  lineStart: number
  lineEnd: number
  totalLines: number
  truncated: boolean
  continuation: { lineStart: number; lineEnd: number } | null
  /** 当前磁盘内容的版本指纹（引文预览用它判断 STALE）。 */
  sha256: string
  mtimeMs: number
  /** true = 请求里的 sourceRef.sha256 与当前文件不一致（原文已变化）。 */
  stale: boolean
  /** stale 时携带旧版本摘要（来自请求 sourceRef 的 chunk 记录），供双栏对比。 */
  previous: { sha256: string; snippet: string } | null
}

// ---------------------------------------------------------------------------
// 结构化错误码（bus 层包成 `bus/vault-<code>`；工具层原样返回 code）
// ---------------------------------------------------------------------------

export const VAULT_ERROR_CODES = [
  'invalid-args',
  'unavailable',
  'not-bound',
  'vault-not-found',
  'already-bound',
  'not-a-vault',
  'path-escape',
  'not-markdown',
  'read-too-large',
  'line-range-invalid',
  'stale-ref',
  'index-behind',
  'io-error',
  'bind-failed',
] as const

export type VaultErrorCode = (typeof VAULT_ERROR_CODES)[number]

// ---------------------------------------------------------------------------
// 三个只读模型工具的参数/输出形状（任务卡 §6.3；工具输出即模型可见 JSON）
// ---------------------------------------------------------------------------

export interface ObsidianSearchArgs {
  query: string
  vaultId?: string
  tag?: string
  folder?: string
  /** 默认 5，最大 15。 */
  limit?: number
}

export interface ObsidianSearchResult {
  hits: VaultSearchHit[]
  total: number
  truncated: boolean
  notice?: 'query-too-short' | 'index-empty'
}

export interface ObsidianReadNoteArgs {
  sourceRef?: VaultReadRequest['sourceRef']
  vaultId?: string
  path?: string
  section?: string
  lineStart?: number
  lineEnd?: number
}

export interface ObsidianReadNoteResult {
  path: string
  title: string | null
  headingPath: string[]
  content: string
  lineStart: number
  lineEnd: number
  totalLines: number
  truncated: boolean
  continuation: { lineStart: number; lineEnd: number } | null
  sourceRef: VaultSourceRef
  /** 带 sourceRef 请求且文件已变化时为 true；此时 content 是当前版本。 */
  stale: boolean
}

export interface ObsidianListNotesArgs {
  vaultId?: string
  folder?: string
  /** 默认 true。 */
  recursive?: boolean
  cursor?: string
  /** 默认 50，最大 100。 */
  limit?: number
}

export interface ObsidianNoteEntry {
  path: string
  title: string
  mtimeMs: number
}

export interface ObsidianListNotesResult {
  notes: ObsidianNoteEntry[]
  cursor: string | null
  truncated: boolean
}

// ---------------------------------------------------------------------------
// 常量上限（任务卡 §6.3；纯库与工具共同执行）
// ---------------------------------------------------------------------------

export const VAULT_LIMITS = {
  searchLimitDefault: 5,
  searchLimitMax: 15,
  listLimitDefault: 50,
  listLimitMax: 100,
  readMaxLines: 400,
  readMaxBytes: 64 * 1024,
  chunkTargetMinChars: 300,
  chunkTargetMaxChars: 600,
  /** 随消息发送的结构化引用上限（对齐 attachments 的 8）。 */
  knowledgeRefsPerMessage: 8,
} as const

// ---------------------------------------------------------------------------
// K2（2026-11-12）：安全写入——四个写工具 + operation 幂等/对账 + 写开关。
// 边界（任务卡 K2 §3）：只允许「新建 / 追加 / 定点修改 / 软删除」；无永久删除参数；
// FULL_ACCESS 除外」逐次出卡（复用既有授权记录机制）。K1 的「不得新增写语义」由本段取代。
// ---------------------------------------------------------------------------

export type VaultWriteKind = 'create' | 'append' | 'edit' | 'delete'

export type VaultOperationStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN' | 'CONFLICT'

export type VaultIndexState = 'SYNCED' | 'PENDING' | 'FAILED'

/** 一次笔记写操作的持久事实（幂等 / 对账 / 证据的锚点）。 */
export interface VaultOperation {
  operationId: string
  vaultId: string
  relPath: string
  kind: VaultWriteKind
  status: VaultOperationStatus
  /** 写前版本前置校验用的期望值（create 为 null=要求目标不存在）。 */
  expectedSha256: string | null
  newSha256: string | null
  /** 恢复副本引用 = `vault-backup:<operationId>`；内容在 vault_backups 表（短期保留）。 */
  backupRef: string | null
  /** 统一 diff（前→后）；delete 为 null；超长截断并标注。 */
  diffRef: string | null
  auditRef: string | null
  indexState: VaultIndexState
  taskId: string | null
  createdAt: number
  updatedAt: number
  error: { code: string; message: string } | null
}

/** 写开关（K2 §3.2）：按库独立，默认只读；绑定本身不开启写入。 */
export interface VaultSetWritableRequest {
  vaultId: string
  writable: boolean
  commandId: string
}

export interface VaultSetWritableResponse {
  available: boolean
  vaultId: string
  writable: boolean
}

export interface VaultOperationsRequest {
  vaultId?: string
  /** 默认 20，最大 100。 */
  limit?: number
}

export interface VaultOperationsResponse {
  available: boolean
  operations: VaultOperation[]
}

// —— 四个写工具的参数 / 结果（§6.2–6.5；operationId 由运行时生成，不采信模型自带值）——

export interface ObsidianCreateNoteArgs {
  path: string
  content: string
  /** 知识库 id（省略 = 唯一绑定的库；多库时必须显式指定）。 */
  vaultId?: string
  title?: string
  tags?: string[]
  /** 模型读到的库级规则文件版本（sha 前 8 位）；与当前不一致时结果带 rulesChanged 警示。 */
  expectedRulesVersion?: string
}

export interface ObsidianWriteResult {
  path: string
  /** 写后回读生成的新版 SourceRef（create/edit/append 有；delete 无）。 */
  sourceRef: VaultSourceRef
  operation: VaultOperation
  /** 库级规则文件版本与 expectedRulesVersion 不一致时 true（仅提示，不阻断）。 */
  rulesChanged?: boolean
}

export interface ObsidianAppendNoteArgs {
  path: string
  content: string
  /** 知识库 id（省略 = 唯一绑定的库）。 */
  vaultId?: string
  /** 指定章节标题（按 Markdown 结构定位）；缺省=追加到全文末尾。 */
  targetSection?: string
  /** 必须来自最近一次真实读取；缺失即拒绝（§6.1）。 */
  expectedSha256: string
}

export interface ObsidianEditNoteArgs {
  path: string
  /** 知识库 id（省略 = 唯一绑定的库）。 */
  vaultId?: string
  /** 必须恰好匹配一次；零次或多次均拒绝。 */
  targetText: string
  replacementText: string
  expectedSha256: string
}

export interface ObsidianDeleteNoteArgs {
  path: string
  /** 知识库 id（省略 = 唯一绑定的库）。 */
  vaultId?: string
  expectedSha256: string
}

export interface ObsidianDeleteNoteResult {
  originalPath: string
  /** 实际回收站路径（本版本一律库内 `.trash/`；系统回收站未实现，如实标注）。 */
  trashPath: string
  usedObsidianNativeTrash: false
  /**
   * 从 `.obsidian/app.json` 读到的 `trashOption`（仅如实标注，不改变行为）：
   * `system` / `obsidian` / `none` 等原文；读不到或非法 JSON = `unknown`。
   */
  detectedTrashOption: string
  operation: VaultOperation
}

export interface VaultSetWritableResult extends VaultSetWritableResponse {}

// K2 错误码增量（bus 层仍包成 `bus/vault-<code>`）。
export const VAULT_ERROR_CODES_K2 = [
  'writable-disabled',
  'conflict',
  'target-exists',
  'target-not-unique',
  'section-not-found',
  'unknown-unreconciled',
  'operation-not-found',
  'content-too-large',
  'rules-missing',
] as const

export type VaultErrorCodeK2 = (typeof VAULT_ERROR_CODES_K2)[number]
