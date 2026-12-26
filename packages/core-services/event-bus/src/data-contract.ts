import type {
  BackupListResponse,
  DataExportScope,
  DiagnosticsBundleResult,
  SearchResponse,
  SearchSourceRef,
  SnapshotExpiryForecast,
  UnifiedSearchHit,
} from '@personal/persistence'
import type { PurgeConfirmResult, PurgePreview } from '@personal/task-domain'


export const DATA_MANAGEMENT_PROTOCOL_VERSION = 1

export type SearchKindWire = 'session' | 'task' | 'log' | 'artifact'

export interface SearchQueryRequest {
  q?: string
  kinds?: readonly SearchKindWire[]
  from?: number
  to?: number
  sessionId?: string
  taskId?: string
  /** 显式工作区（与当前绑定不同时需 `includeCrossScope`）。 */
  workspaceId?: string
  includeCrossScope?: boolean
  /** WS 写面 actor（可选；只用于把「当前工作区」解析到发起人会话）。 */
  actorSessionId?: string
  limit?: number
  cursor?: string
}

export interface SearchQueryResponse extends SearchResponse {
  /** 本次是否发生了跨工作区读取（true 时已写 `search.scope.cross_region_read` 审计）。 */
  crossScope: boolean
}

export interface DataPurgeRequestInput {
  taskIds?: readonly string[]
  timeRange?: { from?: number; to?: number }
  kinds?: readonly ('rows' | 'fts' | 'files')[]
  actorSessionId?: string
  commandId?: string
  topic?: string
}

export interface DataPurgeRequestResponse {
  purgeToken: string
  expiresAt: number
  preview: PurgePreview
  deduplicated: boolean
}

export interface DataPurgeConfirmInput {
  purgeToken?: string
  actorSessionId?: string
  commandId?: string
  topic?: string
}

export interface DataPurgeConfirmResponse extends PurgeConfirmResult {
  deduplicated: boolean
}

export interface DataExportInput {
  taskIds?: readonly string[]
  timeRange?: { from?: number; to?: number }
  kinds?: readonly ('task' | 'log' | 'artifact')[]
  actorSessionId?: string
  commandId?: string
  topic?: string
}

export interface DataExportResponse {
  exportId: string
  dir: string
  archivePath: string
  archiveSha256: string
  archiveBytes: number
  manifestPath: string
  scope: DataExportScope
  fileCount: number
  excluded: string[]
  warnings: string[]
  deduplicated: boolean
}

export interface SearchRebuildInput {
  actorSessionId?: string
  commandId?: string
  topic?: string
}

export interface SearchRebuildResponse {
  startedAt: number
  finishedAt: number
  durationMs: number
  indexedEvents: number
  indexedTaskLogRows: number
  indexedArtifactFiles: number
  registeredArtifactFiles: number
  excludedArtifactFiles: number
  truncated: boolean
  dropped: string[]
  deduplicated: boolean
}

export interface BackupDrillRunInput {
  snapshotId?: string
  kind?: 'monthly' | 'post-migration' | 'manual'
  actorSessionId?: string
  commandId?: string
  topic?: string
  /** 保留恢复出来的目录（排障用；缺省清理）。 */
  keepTemp?: boolean
}

export interface BackupDrillRunResponse {
  drillId: string
  kind: string
  outcome: 'PASS' | 'FAIL'
  snapshotId: string
  startedAt: number
  durationMs: number
  problems: string[]
  missing: string[]
  integrity: string
  /** `PRAGMA foreign_key_check` 违规行数（0 = 引用完整）。 */
  foreignKeyViolations: number
  schema: unknown
  pendingRunCount: number
  restoredDir: string | null
  logPath: string
  deduplicated: boolean
}

export interface DiagnosticsLogRef {
  name?: string
  path?: string
}

export interface DiagnosticsBundleInput {
  /** 需要随包脱敏的日志文件（缺省 = 不附日志；入口可显式给引擎日志）。 */
  logs?: readonly DiagnosticsLogRef[]
  actorSessionId?: string
  commandId?: string
  topic?: string
}

export interface DiagnosticsComboSnapshot {
  profile: string
  hash: string
  dump: string
}

export interface DiagnosticsBundleResponse extends DiagnosticsBundleResult {
  deduplicated: boolean
}

/** 备份治理读面（`backupList`）：直接复用持久层类型，避免第二套字段口径。 */
export type BackupListResult = BackupListResponse

export type {
  BackupListResponse,
  DataExportScope,
  PurgeConfirmResult,
  PurgePreview,
  SearchResponse,
  SearchSourceRef,
  SnapshotExpiryForecast,
  UnifiedSearchHit,
}
