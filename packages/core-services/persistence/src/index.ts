import type { Context } from '@deepseek-ai/cordis'
import { PLUGIN_NAME } from './constants.ts'
import { SqliteSessionPersistence, type PersistenceConfig } from './service.ts'

/**
 * `@personal/persistence` 插件入口（组合行形态与 event-bus / hello-bundle 一致）：
 *
 * ```yaml
 * - id: persistence
 *   name: '@personal/persistence'
 *   config: { dbPath?, artifactsDir? }
 * ```
 *
 * 本插件只注册一个 Cordis 服务 `ctx.sessionPersistence`（dsh 的持久化 seam），
 * 没有特权内核路径：其余能力（FTS 对账、压缩回溯、领域表读写）都是这个服务的内部面，
 * 由 CLI / 测试直接消费，不额外占服务名。
 */
export const name = PLUGIN_NAME

/**
 * 不声明 `inject`：本插件是**被依赖的最底层**（agent-loop 通过 `ctx.get('sessionPersistence')`
 * 可选取它）。让它自己等待别的服务会把「没有持久化也能聊天」这条边界弄丢。
 */
export function apply(ctx: Context, config: PersistenceConfig = {}): void {
  new SqliteSessionPersistence(ctx, config)
}

export * from './constants.ts'
export { SqliteSessionPersistence, SqliteSessionHandle, resolvePersistenceConfig } from './service.ts'
export type { PersistenceConfig, ResolvedPersistenceConfig } from './service.ts'
export {
  EngineDatabaseMismatchError,
  EngineDatabaseMigrationBlockedError,
  EnginePreMigrationSnapshotError,
  openEngineDatabase,
  type ArtifactRef,
  type MigrationStep,
  type PreMigrationOptions,
} from './schema.ts'
export {
  DOMAIN_TABLES,
  EngineInstanceLockedError,
  EngineStore,
  getMemory,
  insertTask,
  insertTaskStep,
  sha256Hex,
  upsertMemory,
  type ArtifactFileRecord,
  type ArtifactIndexReport,
  type ArtifactSearchHit,
  type CompactionRecord,
  type DomainTable,
  type EngineStoreOptions,
  type MaintenanceReport,
  type SearchHit,
  type SearchRebuildReport,
  type TaskLogSearchHit,
  type SessionRow,
  type TaskInput,
} from './engine-store.ts'
export {
  EngineDatabaseMissingError,
  formatCompactionRecords,
  formatSearchHits,
  formatTaskLogHits,
  formatTime,
  openReadOnlyStore,
  readCompactionRecords,
  searchEvents,
  searchTaskLogs,
} from './search.ts'
export {
  SEARCH_DEFAULT_LIMIT,
  SEARCH_KINDS,
  SEARCH_MAX_FETCH_PER_KIND,
  SEARCH_MAX_LIMIT,
  SearchQueryError,
  artifactFileExists,
  resolveSearchWorkspace,
  searchUnified,
  sessionTitleOf,
  type SearchKind,
  type SearchQuery,
  type UnifiedSearchHit,
  type SearchResponse,
  type SearchScope,
  type SearchSourceRef,
  type WorkspaceResolution,
} from './search-unified.ts'
export { blocksText, extractSearchableText, oneLine } from './text.ts'
export * from './task-store.ts'
export { notificationIdOf, type NotificationIdInput } from './notification-id.ts'
export * from './skill-workflow-store.ts'
export * from './artifact-version-store.ts'
// U9（schema v30）：大文件覆盖的写前快照（append-only；任务删除链一并清理）。
export * from './write-snapshot-store.ts'
export * from './assistant-schedule-store.ts'
export * from './session-file-store.ts'
// 方案 15 T01（schema v27）：Session 持久输入队列 + append-only 审计（唯一写面）。
export * from './session-input-store.ts'
export * from './code-store.ts'

export * from './composition-snapshot-store.ts'

export * from './data-admin.ts'
export * from './data-scope.ts'
export * from './data-export.ts'
