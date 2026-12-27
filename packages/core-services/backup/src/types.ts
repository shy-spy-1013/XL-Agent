
/** 快照触发类型：实质写入 / 手动 / 迁移前 / 每日锚点。 */
export type BackupTrigger = 'write' | 'manual' | 'pre-migration' | 'daily'

/** 伴生数据库声明（与 engine.db 同级，各自独立 VACUUM INTO + integrity_check）。 */
export interface ExtraDatabaseSpec {
  name: string
  path: string
}

/** 伴生数据库在 manifest 里的完整性与表数量摘要。 */
export interface ExtraDbManifestSummary {
  integrity: 'ok'
  tables: number
}

/** 两档保留规则：最近 24 小时全留 + 更早按自然日每天保留最新 1 份共 N 天。 */
export interface RetentionPolicy {
  recentWindowMs: number
  dailyDays: number
}

/** manifest 里的一个文件条目：路径相对快照目录，sha256 为十六进制小写。 */
export interface ManifestFile {
  path: string
  sha256: string
  bytes: number
}

/**
 * 配置清单摘要：只回答「当时配置有几行、版本号到哪」，**不导出配置内容**。
 *
 * `version_column` 为 null 表示该表没有单调版本列（`policy_snapshots` 是
 * 「一次解析一条」的不可变追加表，版本信息在行内的三个版本字段里）；
 * 这类表改报 `latest_at`（max(created_at)），不让「没有版本号」被伪造成 0。
 */
export interface ConfigDigest {
  rows: number
  version_column: string | null
  max_version: number | null
  latest_at: number | null
}

/** 快照集清单（`manifest.json`）。 */
export interface SnapshotManifest {
  snapshot_id: string
  created_at: number
  schema_version: number
  trigger: BackupTrigger
  throttle_ms: number
  files: ManifestFile[]
  missing: string[]
  excluded: string[]
  db: { integrity: 'ok'; tables: number }
  /** 伴生库完整性摘要（如 personal-memory.db / assistant-episodes.db；缺席或不存在时不入此映射）。 */
  extra_dbs?: Record<string, ExtraDbManifestSummary>
  config: Record<string, ConfigDigest | 'missing'>
  watermark: string | null
  source: { db_path: string; workspace_dir: string | null }
  combo: ComboSnapshot | null
}

/**
 * 组合 / Profile 快照。**纯库不 import boot**：由入口从 inspect seam 注入 provider。
 *
 * `hash` 必须等于 `dump` 文本的 sha256——`createSnapshot` 会复算核对，
 * 不信任调用方（错的哈希会写出一份「自带谎言」的清单）。
 */
export interface ComboSnapshot {
  /** Profile 名（入口标识：`chat` / `web`）。 */
  profile: string
  /** 组合行数（与 `--inspect`/组合审计的 entries 数一致）。 */
  rows: number
  /** `dump` 的 sha256（十六进制小写）。 */
  hash: string
  /** 组合投影文本（与 `--inspect` 同一 `formatComposition` 输出）。 */
  dump: string
  composition_snapshot_id?: string
}

/** `list()` / `status()` 用的快照摘要（读 manifest，读不到就给 error）。 */
export interface SnapshotSummary {
  snapshot_id: string
  dir: string
  created_at: number
  schema_version: number
  trigger: BackupTrigger
  file_count: number
  bytes: number
  watermark: string | null
  error?: string
}

/** 失败标记（`failure.json`）：成功快照后清除，代表「当前未解决的失败」。 */
export interface BackupFailure {
  at: number
  trigger: BackupTrigger | 'drill' | 'scheduler'
  phase: string
  message: string
}

/** 备份目录状态（`pnpm backup status` 的数据面）。 */
export interface BackupStatus {
  backup_dir: string
  db_path: string
  workspace_dir: string | null
  retention: number
  retention_policy?: { recent_window_ms: number; daily_days: number }
  daily_anchor_hour?: number
  throttle_ms: number
  count: number
  total_bytes: number
  newest: SnapshotSummary | undefined
  oldest: SnapshotSummary | undefined
  snapshots: SnapshotSummary[]
  failure: BackupFailure | undefined
  last_event: BackupEvent | undefined
  last_drill: DrillLogEntry | undefined
  paths: { snapshots: string; failure: string; events: string; drill_log: string }
}

/** 备份事件日志（`events.jsonl`）一行：快照 / 轮换 / 失败都留痕。 */
export interface BackupEvent {
  at: number
  type: 'snapshot' | 'failure' | 'prune' | 'drill'
  snapshot_id?: string
  trigger?: BackupTrigger | 'drill'
  message?: string
  removed?: string[]
}

/** 一次快照的结果（失败也返回结果，由调用方决定退出码——但报警三通道一定已写）。 */
export interface SnapshotResult {
  ok: boolean
  snapshot_id: string | null
  dir: string | null
  manifest: SnapshotManifest | null
  pruned: string[]
  error: string | null
  phase: string | null
  duration_ms: number
}

/** 水位判定的结论词表。 */
export type MaybeReason = 'created' | 'no-change' | 'throttled' | 'no-database' | 'failed'

export interface MaybeSnapshotResult {
  created: boolean
  reason: MaybeReason
  snapshot: SnapshotResult | null
  watermark: string | null
}

export interface PruneResult {
  removed: string[]
  kept: number
}

/** 校验失败的一条指认：path 一定指到具体文件，不带「大致」措辞。 */
export interface VerifyMismatch {
  path: string
  kind: 'missing' | 'hash' | 'unlisted' | 'integrity'
  expected?: string
  actual?: string
}

export interface VerifyReport {
  ok: boolean
  snapshot_id: string | null
  dir: string
  checked: number
  mismatches: VerifyMismatch[]
  manifest: SnapshotManifest | null
  db_integrity?: Record<string, string>
}

export type DrillOutcome = 'PASS' | 'FAIL'

/**
 * schema 版本断言结果。
 *
 * - `match`：备份库版本 = 当前引擎版本；
 * - `older-requires-migration`：备份比引擎旧（**明确报告、不静默**：打开时由迁移链升级）；
 * - `newer-than-engine`：备份来自更新的引擎（当前引擎看不懂 → 演练 FAIL）；
 * - `inconsistent`：manifest 声称的版本与库内 user_version 不符（清单被改 / 拷错文件 → FAIL）。
 */
export interface DrillSchemaCheck {
  manifest: number
  database: number
  engine: number
  status: 'match' | 'older-requires-migration' | 'newer-than-engine' | 'inconsistent'
  message: string | null
}

/** 活跃 Run（只读演练的「待协调」报告，不写库、不改状态）。 */
export interface PendingRun {
  id: string
  task_id: string
  status: string
  started_at: number
}

export interface DrillResult {
  outcome: DrillOutcome
  ok: boolean
  snapshot_id: string
  created_at: number
  started_at: number
  duration_ms: number
  /** 保留的恢复目录；未保留（默认清理）时为 null。 */
  restored_dir: string | null
  verify: VerifyReport
  integrity: string
  extra_dbs?: Record<string, string>
  foreign_key_violations: number
  schema: DrillSchemaCheck | null
  pending_runs: PendingRun[]
  pending_run_count: number
  missing: string[]
  problems: string[]
}

/** `drill-log.jsonl` 一行（追加式，永不覆盖历史演练）。 */
export interface DrillLogEntry {
  at: number
  snapshot_id: string
  outcome: DrillOutcome
  duration_ms: number
  restored: boolean
  problems: string[]
  missing: string[]
  schema: DrillSchemaCheck | null
  integrity: string
  foreign_key_violations: number
  pending_run_count: number
}

export interface ExportResult {
  snapshot_id: string
  path: string
  bytes: number
  sha256: string
  files: number
}

/**
 * restore 的 schema 复检结果（WP-A1）。
 *
 * 与 drill 的 `DrillSchemaCheck` 同口径，差别只有一处：`engine` 可为 `null`
 * （调用方没有注入当前引擎版本时无法做「备份是否比引擎新」的断言，如实标 `unverified`，
 * 不拿库内版本冒充引擎版本）。
 */
export interface RestoreSchemaCheck {
  manifest: number
  database: number
  engine: number | null
  status: 'match' | 'older-requires-migration' | 'newer-than-engine' | 'inconsistent' | 'unverified'
  message: string | null
}

export interface RestoreResult {
  memory_restore_note?: string
  snapshot_id: string
  to: string
  files: number
  bytes: number
  verify: VerifyReport
  /** WP-A1：恢复后的内联复检——不再只有哈希校验。 */
  integrity: string
  extra_dbs?: Record<string, string>
  foreign_key_violations: number
  schema: RestoreSchemaCheck
}

/** 迁移前快照的结论（`recent-snapshot` = 距上次快照未超过阈值，跳过）。 */
export interface PreMigrationSnapshotResult {
  created: boolean
  reason: 'created' | 'recent-snapshot' | 'failed'
  /** 是否复用了已有快照（`reason==='recent-snapshot'` 时为 true）。 */
  reused: boolean
  snapshot: SnapshotResult | null
  error: string | null
}

/** 报警载荷：stderr / failure 标记 / 事件日志三通道共用同一份内容。 */
export interface BackupAlert {
  at: number
  source: 'snapshot' | 'drill' | 'prune' | 'scheduler'
  trigger: BackupTrigger | 'drill' | 'scheduler'
  phase: string
  message: string
}

/** 本包的错误都带稳定 code，CLI 与测试据此断言，不靠匹配中文串。 */
export class BackupError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'BackupError'
    this.code = code
  }
}

export function backupError(code: string, message: string): BackupError {
  return new BackupError(code, message)
}
