import type { AssistantScheduleConfirmExpected, AssistantSkillsUndoResult } from './board-contract.ts'
import type { AssistantSkillsService, PersonalSkillInput, SkillScheduleBinding } from '@personal/assistant-skills'
import type { AssistantCalendarService, EventFilter, EventInput, SourceInput } from '@personal/assistant-calendar'
import type { ExtensionInput } from '@personal/assistant-connectors/contract'
import { sources as searchSources, type SearchHit, type SearchInput, type ShareTokenPort } from './assistant-search.ts'
import type { AssistantSttService, SttInput } from '../../assistant-stt/src/index.ts'
import type { AssistantWatchesService } from '../../assistant-watches/src/index.ts'
import type { AssistantClippingsService, ClippingSearchOptions } from '../../assistant-clippings/src/index.ts'
import type { AssistantChannelsRpcPort } from '@personal/assistant-channels/contract'
import { pluginRecordOf, SessionSeq, type Session } from '@deepseek-ai/dsh-session'
import { ASSISTANT_TASK_NOTICE_RECORD_TYPE, type AssistantTaskNoticePayload } from '@personal/assistant-tasks/contract'
import { buildReplyQuoteContextBlock, extractReplyQuoteFromContent, taskQuoteText, type HumanInputReplyTo } from './reply-quote.ts'
import type { Context } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { normalize, resolve, sep } from 'node:path'
import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { FriendStatusResponse } from '@personal/friend-mode/contract'
import {
  DEFAULT_WORKSPACE_ROOT,
  TERMINAL_LOGS_DIR,
  getClientCommandRecord,
  getCodeTaskRecord,
  getMemoryAssetRecord,
  getQuestionRecord,
  getScenarioPresetRecord,
  findOccupyingTaskClaimRecord,
  getCorrectionCaseRecord,
  getTaskRecord,
  getWorkspaceRecord,
  insertClientCommandRecord,
  listAuditRecords,
  listCheckpointRecords,
  listCorrectionCaseRecords,
  listDegradationLogRecords,
  listMemoryAssetRecords,
  listMemoryAssetVersionRecords,
  listMemoryMaintenanceRunRecords,
  listQuestionRecords,
  listRecentSessionInputs,
  listRunRecords,
  listScenarioPresetRecords,
  listScheduleTaskRecords,
  listStepRecords,
  listTaskRecords,
  listTaskClaimSessionIds,
  listVerifierResultRecords,
  listWorkspaceRecords,
  latestGuardrailConfigRecord,
  latestContractRecord,
  sha256Hex,
  sumUsageByTaskRecord,
  buildDiagnosticsBundleAsync,
  exportData,
  listBackups,
  resolveDataGovernancePaths,
  resolveExportScope,
  runBackupDrill,
  searchUnified,
  resolveSearchWorkspace,
  BackupAdminError,
  DataExportError,
  SearchQueryError,
  type EngineStore,
  type CorrectionCaseRecord,
  type MemoryAssetRecord,
  type QuestionRecordRow,
  type ScenarioPresetRecord,
  type WorkspaceRecord,
  type CodeReclaimRecord as StoredCodeReclaimRecord,
  type TaskRecord,
} from '@personal/persistence'
import {
  parseSessionControlCommand,
  type InboxControlKind,
  type InboxDelivery,
  type InboxInputView,
  type InboxListResponse,
  type InboxMutationResponse,
  type InboxStatus,
  type InboxSubmitResponse,
  type InboxSubmitWriteInput,
  type SessionContextStatusResponse,
  type SessionControlResponse,
  type SessionRedoResponse,
  type SessionSideQuestionResponse,
  type SessionUndoResponse,
} from './session-inbox-contract.ts'
import {
  BUILTIN_SCENARIO_DEFAULTS,
  ClaimError,
  DomainIntegrityError,
  isClaimError,
  TaskDomain,
  auditSearchCrossRegionRead,
  configHashOf,
  isDomainError,
  loadCodeTask,
  purgeConfirm,
  purgeRequest,
  recordDataExport,
  redactMemoryText,
  artifactVersionChain,
  designArtifactRef,
  listArtifactHeads,
  resolveScenarioConfig,
  ruleScopeMatches,
  ruleTextOf,
  scanMemorySensitiveValue,
  stateEnteredAtOf,
  MEMORY_ASSET_STATES,
  type DataGovernanceOptions,
  type DomainNotificationFact,
  type CommandResult,
  type InjectionPoint,
  type MemoryAssetState,
  type MemoryMaintenanceKind,
  type PurgeConfirmInput,
  type PurgeRequestInput,
  type ResolvedDataGovernanceOptions,
  type ScenarioConfig,
  type ArtifactVersionSummary,
  type DesignArtifactRef,
} from '@personal/task-domain'
import { buildBoard, buildTaskDetail } from './board-view.ts'
import { INSPECT_WORKSPACE_UNAVAILABLE, type BasicWorkInspectResponse, type InspectWorkspaceResolution } from './basic-work-inspect.ts'
import {
  BasicWorkSnapshotError,
  readBasicWorkSnapshot,
  type BasicWorkSnapshotReadResponse,
} from './basic-work-snapshot.ts'
import { inspectPinnedTarget } from '@personal/task-domain'
import { readTaskPage, relatedTaskSessionsOf, resolveOriginSession, type TaskPageResponse } from './task-page.ts'
import {
  addCodeFeedbackAtWire,
  codeErrorToWire,
  errorText,
  latestCodeDiffOf,
  prepareCodeRework,
  readCodeTasksList,
  readCodeWorkbench,
  wireFeedback,
  wireReclaim,
  wireTask,
} from './code-workbench.ts'
import { CODE_TASK_CREATE_COMMAND, createCodeTaskAtWire } from './code-task-create.ts'
import {
  browseDirectories,
  deriveWorkspaceId,
  findWorkspaceByWorkdir,
  validateProjectWorkdir,
} from './workspace-register.ts'
import {
  DEFAULT_PROJECT_SCENARIO_ID,
  type FsBrowseDirectoriesResponse,
  type ProjectRegisterResponse,
} from './workspace-register-contract.ts'
import { inspectWorkspaceGit } from './workspace-git.ts'
import type {
  WorkspaceGitInspectInput,
  WorkspaceGitInspectResponse,
} from './workspace-git-contract.ts'
import type {
  CodeFeedbackAddResponse,
  CodeFeedbackReworkResponse,
  CodeReclaimApplyResponse,
  CodeReclaimGrantResponse,
  CodeTaskCreateResponse,
  CodeTasksListResponse,
  CodeWorkbenchResponse,
} from './code-contract.ts'
import type {
  CompensationRetryAuthorization,
  CompensationRunResponse,
  CompensationRunResultView,
  CompensationViewResponse,
  CompensationViewView,
  McpHealthResponseView,
} from './compensation-contract.ts'
import type {
  DisclosureGetRequest,
  DisclosureGetResponseView,
  McpServerCreateRequest,
  McpServerCreateResponseView,
  McpServerReloadRequest,
  McpServerReloadResponseView,
  McpServerSummaryView,
  McpServerUpdateRequest,
  McpServerUpdateResponseView,
  McpServersResponseView,
} from './mcp-contract.ts'
import {
  TaskFilesError,
  createFileContentHandler,
  createTaskFilesService,
  type FileReadResponse,
  type TaskFilesResponse,
} from './task-files.ts'
import {
  TaskEvidenceError,
  readTaskEvidence,
  type TaskEvidenceView,
} from './task-evidence.ts'
import {
  configureLedger, type LedgerConfigInput, type LedgerBatchInput,
  DailyInputError, isDailyInputError, type AssistantDailyRpcPort, type DailyTodoListResponse, type DailyLedgerListResponse,
  type TodoInput, type TodoFilter, type TodoPatch, type LedgerFilter, type LedgerInput, type LedgerExportInput, type LedgerImportInput,
} from '@personal/assistant-daily/contract'
import type {
  AssistantScheduleCreateInput,
  AssistantScheduleInboxResponse,
  AssistantScheduleListResponse,
  AssistantScheduleUpdatePatch,
  DispatchScheduleView as AssistantScheduleView,
  AssistantFireStatus,
} from '@personal/assistant-schedule/contract'
import type {
  AssistantTasksListResponse,
  AssistantTaskView,
} from '@personal/assistant-tasks/contract'
import type {
  SessionFilePreviewResponse,
  SessionFilesListResponse,
  SessionFileView,
} from '@personal/session-files/contract'
import { createSessionFileHandler } from './session-file-route.ts'
import type {
  CostDashboardPeriod,
  CostDashboardResponse,
  CostDashboardSnapshot,
  CostSettingsPatch,
  CostSettingsSaveResponse,
  SessionContextMeterSnapshot,
  SessionMeterResponse,
} from '@personal/cost-metering/contract'
import {
  DocumentReadError,
  DocumentReaderService,
  MAX_FILE_ATTACHMENT_BYTES,
  resolveModelVisionMode,
  toFileAttachmentSummary,
  type FileAttachmentSummary,
  type ModelVisionMode,
  type ParsedDocument,
  type StoredImageRef,
} from '@personal/document-reader'
import { appendKnowledgeRefFooter, assembleHumanInputBlocksWithReader, assembleKnowledgeRefs, buildHumanInputMessage, webAttachmentRegistry, webFileAttachmentRegistry } from './attach-web.ts'
import { readDecisionCenter, type DecisionMemoryScope } from './decision-center.ts'
import {
  DecisionCommandConflictError,
  decisionPayloadHash,
  recallDecisionReceipt,
  runDecisionCommand,
  runDecisionCommandAsync,
} from './decision-idempotency.ts'
import {
  NotificationService,
  NotificationServiceError,
} from './notification-service.ts'
import {
  NOTIFICATION_CHANGED,
  notificationChangedPayload,
  type NotificationDeliveryState,
  type NotificationListRequest,
  type NotificationListResponse,
  type NotificationMarkReadInput,
  type NotificationMarkReadResponse,
  type NotificationPreferencesSetInput,
  type NotificationPreferencesSetResponse,
  type NotificationPreferencesView,
} from './notification-contract.ts'
import type {
  AssistantNotificationsRpcPort,
  NotificationBootstrapResponse,
  NotificationChannel,
  NotificationDeviceView,
  NotificationSettingsPatch,
  NotificationSettingsView,
  PushSubscriptionInput,
} from '@personal/assistant-notifications/contract'
import {
  redactConnectorText,
  type ApprovalTicketView,
  type AssistantConnectorsRpcPort,
  type ConnectorsBootstrapResponse,
  type EmailAccountView,
  type EmailTestResult,
  type ExternalExtensionView,
  type CloudDriveAccountView, type UpsertCloudDriveAccountInput, type CloudDriveTestResult,
  type UpsertEmailAccountInput,
} from '@personal/assistant-connectors/contract'
import {
  SCHEDULE_OCCURRENCE_CHANGED,
  scheduleOccurrenceChangedPayload,
} from './schedule-occurrence.ts'
import {
  WatchdogReportService,
  WatchdogReportServiceError,
  type WatchdogReportListRequest,
  type WatchdogReportListResponse,
  type WatchdogReportResolveInput,
  type WatchdogReportView,
} from './watchdog-report.ts'
import {
  ScheduleContractError,
  decodeScheduleOccurrenceCursor,
  decodeScheduleTaskListCursor,
  encodeScheduleOccurrenceCursor,
  encodeScheduleTaskListCursor,
  parseScheduleOccurrenceListRequest,
  parseScheduleOccurrenceReconcileRequest,
  parseScheduleOccurrenceResumeRequest,
  parseScheduleTaskCreateRequest,
  parseScheduleTaskGetRequest,
  parseScheduleTaskListRequest,
  parseScheduleTaskSetEnabledRequest,
  parseScheduleTaskDeleteRequest,
  parseScheduleTaskTestRequest,
  parseScheduleTaskUpdateRequest,
  scheduleTaskSummaryOf,
  type ScheduleOccurrenceListResponse,
  type ScheduleOccurrenceReconcileResponse,
  type ScheduleOccurrenceResumeResponse,
  type ScheduleOccurrenceView,
  type ScheduleTaskCreateResponse,
  type ScheduleTaskDeleteResponse,
  type ScheduleTaskGetRequest,
  type ScheduleTaskListResponse,
  type ScheduleTaskMutationData,
  type ScheduleTaskSetEnabledResponse,
  type ScheduleTaskSummary,
  type ScheduleTaskTestResponse,
  type ScheduleTaskUpdateResponse,
} from './schedule-contract.ts'
import {
  createSessionCommands,
  directedSessionIdOf,
  type SessionArchiveGuards,
  type SessionCommands,
} from './session-service.ts'
import type {
  SessionCreateOptions,
  SessionCreateResponse,
  SessionListResponse,
  SessionMutationResponse,
  SessionSearchResponse,
} from './session-contract.ts'
import { WEB_DEFAULT_SESSION_ID } from './session-contract.ts'
import {
  ATTACH_IMAGE_MEDIA_TYPES,
  BOARD_LIST_LIMIT,
  TASK_DETAIL_AUDIT_LIMIT,
  type AnswerQuestionResponse,
  type ApproveCompletionResponse,
  type ApprovePlanResponse,
  type AttachImageResponse,
  type AuthorizationDecisionResponse,
  type BoardResponse,
  type CancelQuestionResponse,
  type DecisionCenterResponse,
  type DecisionContinuationView,
  type DomainErrorView,
  type MemoryAssetView,
  type MemoryAssetDetailResponse,
  type MemoryListResponse,
  type MemoryMutationResponse,
  type MemoryProposeRequest,
  type MemoryProposeResponse,
  type MemoryMaintenanceListResponse,
  type ActiveRunRouteView,
  type CorrectionCaseGetResponse,
  type CorrectionCaseListResponse,
  type CorrectionCaseView,
  type ModelCatalogModelView,
  type ModelCatalogResponse,
  type ModelHealthView,
  type ModelProviderView,
  type ModelRouteSetResponse,
  type ModelRouteView,
  type ModelSelectResponse,
  type PolicyApplyResponse,
  type ResumeTaskResponse,
  type TaskCancelResponse,
  type ScenarioMutationResponse,
  type ScenarioPresetView,
  type ScenariosResponse,
  type SettingsExecutionResponse,
  type SettingsGuardrailResponse,
  type SettingsOverviewResponse,
  type TaskDetailResponse,
  type VerifierHumanResolveRequest,
  type VerifierHumanResolveResponse,
  type WorkspaceView,
  type PersonalMemoryExportResponse,
  type PersonalMemoryItemView,
  type PersonalMemoryListResponse,
  type PersonalMemoryMutationResponse,
  type PersonalMemorySaveRequest,
  type PersonalMemorySettingsRequest,
  type PersonalMemorySettingsResponse,
  type PersonalMemorySettingsView,
  type AttachFileResponse,
  type SearchProviderTestResponse,
  type SearchProviderView,
  type SessionAssistantModeResponse,
} from './board-contract.ts'
import type {
  CloudWorkspaceCreateResponse,
  ExecutionTargetResponse,
  FsListResult,
  FsReadResult,
  NodeBrowseDirsResponse,
  NodeFsTransferResponse,
  NodesListResponse,
  NodeServiceLogsResponse,
  NodeServicesListResponse,
  NodeServiceStopResponse,
  NodeWorkspaceAddResponse,
  NodeWorkspaceRemoveResponse,
  SessionSetNodeResponse,
} from './node-mesh-contract.ts'
import {
  interactionModeChangedPayload,
  memoryAssetStateChangedPayload,
  planApprovedPayload,
  scenarioConfigChangedPayload,
  userQuestionResolvedPayload,
} from './business-payloads.ts'
import type {
  BackupDrillRunInput,
  BackupDrillRunResponse,
  BackupListResult,
  DataExportInput,
  DataExportResponse,
  DataPurgeConfirmInput,
  DataPurgeConfirmResponse,
  DataPurgeRequestInput,
  DataPurgeRequestResponse,
  DiagnosticsBundleInput,
  DiagnosticsBundleResponse,
  DiagnosticsComboSnapshot,
  SearchQueryRequest,
  SearchQueryResponse,
  SearchRebuildInput,
  SearchRebuildResponse,
} from './data-contract.ts'
import { EventBridge, type FrameQueue } from './bridge.ts'
import type { CredentialAdminPort } from './credential-command.ts'
import {
  CredentialAdminError,
  runCredentialDescribe,
  runCredentialWrite,
  runProviderCreate,
  runProviderList,
  runProviderRemove,
  runProviderUpdate,
} from './credential-command.ts'
import type {
  CredentialDescribeResponse,
  CredentialWriteResponse,
  ProviderListResponse,
  ProviderMutationResponse,
  ProviderRemoveResponse,
} from './credential-contract.ts'
import { ConfigApplyError, applyConfig } from './config-apply.ts'
import { ConfigProjectionError, readConfigProjection } from './config-projection.ts'
import type { ConfigApplyResponse, ConfigProjectionResponse } from './config-contract.ts'
import type { ProviderHealthView } from './provider-contract.ts'
import {
  PROTOCOL_COMMANDS,
  SCHEMA_VERSION,
  parseClientCommand,
  parseTopic,
  sessionIdOf,
  topicOf,
  type ClientCommand,
  type CommandReceipt,
  type FollowFrame,
  type PageResponse,
  type ProtocolInfo,
  type SnapshotFrame,
} from './envelope.ts'
import {
  VAULT_STATE_CHANGED,
  type VaultBindResponse,
  type VaultDiscoverResponse,
  type VaultOperationsRequest,
  type VaultOperationsResponse,
  type VaultQueryResponse,
  type VaultReadRequest,
  type VaultReadResponse,
  type VaultSetWritableRequest,
  type VaultSetWritableResponse,
  type VaultStateChangedEvent,
  type VaultStatusResponse,
  type VaultSyncResponse,
  type VaultUnbindResponse,
  type KnowledgeRef,
} from './vault-contract.ts'

/** 本包的服务名与 wire 命名空间。 */
export const SERVICE_NAME = 'eventBus'
export const NAMESPACE = 'bus'

/** 调度运行时拒绝（把域层的 `{ok:false,error}` 转成可映射的异常，不伪造成功）。 */
class ScheduleRuntimeRejection extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'ScheduleRuntimeRejection'
    this.code = code
  }
}

class BusDomainRejection extends Error {
  readonly view: DomainErrorView

  constructor(view: DomainErrorView) {
    super(view.message)
    this.name = 'BusDomainRejection'
    this.view = view
  }
}

function memoryAssetRecordView(asset: MemoryAssetRecord): Record<string, unknown> {
  return {
    assetId: asset.assetId,
    assetKind: asset.assetKind,
    version: asset.version,
    state: asset.state,
    scope: asset.scope,
    content: asset.content,
    sourceRefs: asset.sourceRefs,
    supersedes: asset.supersedes,
    memoryScopeId: asset.memoryScopeId,
    enforcementIds: asset.enforcementIds,
    approvedBy: asset.approvedBy,
    approvedAt: asset.approvedAt,
    createdBy: asset.createdBy,
    createdAt: asset.createdAt,
    updatedAt: asset.updatedAt,
  }
}

function redactDeepValue(value: unknown): unknown {
  if (typeof value === 'string') return redactMemoryText(value)
  if (Array.isArray(value)) return value.map((item) => redactDeepValue(item))
  if (isPlainRecord(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) result[key] = redactDeepValue(entry)
    return result
  }
  return value
}

function caseViewOf(
  record: CorrectionCaseRecord,
  options: { includeContext: boolean },
): CorrectionCaseView {
  const sensitive = scanMemorySensitiveValue(record.context)
    || record.toolCallIds.some((item) => scanMemorySensitiveValue(item))
    || scanMemorySensitiveValue(record.userInstructionRef)
  const context = !options.includeContext
    ? null
    : sensitive ? redactDeepValue(record.context) : record.context
  return {
    correctionId: record.correctionId,
    taskId: record.taskId,
    runId: record.runId,
    stepId: record.stepId,
    turnId: record.turnId,
    toolCallIds: record.toolCallIds,
    context,
    beforeRef: record.beforeRef,
    userInstructionRef: sensitive ? redactMemoryText(record.userInstructionRef) : record.userInstructionRef,
    afterRef: record.afterRef,
    diffRef: record.diffRef,
    verificationRefs: record.verificationRefs,
    createdAt: record.createdAt,
    sensitive,
    redacted: sensitive,
  }
}

function encodeCursor(input: { createdAt: number; id: string }): string {
  return Buffer.from(`${input.createdAt}:${input.id}`, 'utf8').toString('base64url')
}

function decodeCursor(cursor: string | undefined): { createdAt: number; id: string } | null {
  if (typeof cursor !== 'string' || cursor.length === 0) return null
  try {
    const text = Buffer.from(cursor, 'base64url').toString('utf8')
    const separator = text.indexOf(':')
    if (separator <= 0) return null
    const createdAt = Number(text.slice(0, separator))
    if (!Number.isFinite(createdAt)) return null
    return { createdAt, id: text.slice(separator + 1) }
  } catch {
    return null
  }
}

function encodeMaintenanceCursor(input: { scheduledFor: number; version: number; runId: string }): string {
  return Buffer.from(JSON.stringify({ s: input.scheduledFor, v: input.version, id: input.runId }), 'utf8').toString('base64url')
}

function decodeMaintenanceCursor(cursor: string | undefined): { scheduledFor: number; version: number; runId: string } | null {
  if (typeof cursor !== 'string' || cursor.length === 0) return null
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<string, unknown>
    if (typeof parsed.s !== 'number' || typeof parsed.v !== 'number' || typeof parsed.id !== 'string') return null
    return { scheduledFor: parsed.s, version: parsed.v, runId: parsed.id }
  } catch {
    return null
  }
}

function parsedTaskId(input: unknown): string | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined
  const value = (input as Record<string, unknown>).taskId
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 本域声明的远程错误码：挂在 typert 的可扩展错误词表上，别处也能索引。 */
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** topic 写法不合法（不是 `session:<id>`）。 */
    'bus/topic-invalid': { readonly endpoint: string }
    /** topic 合法但本进程没暴露它。 */
    'bus/topic-unknown': { readonly endpoint: string }
    /** 还没暴露任何主题（入口尚未注册会话）。 */
    'bus/topic-unavailable': { readonly endpoint: string }
    /** 看板 / 抽屉 / 决策动作需要持久化真源，但组合里没有（web 旧夹具的 fail loud 路径）。 */
    'bus/store-unavailable': { readonly endpoint: string }
    /** taskDetail / approvePlan 指向的任务不存在。 */
    'bus/task-not-found': { readonly endpoint: string; readonly taskId: string }
    /** K1：组合里没有知识库服务（缺 obsidian-vault 行；不是「没有绑定」）。 */
    'bus/vault-unavailable': { readonly endpoint: string }
    /** K1：领域层既无结构化码也无 RemoteError 的兜底失败。 */
    'bus/vault-failed': { readonly endpoint: string; readonly code?: string }
    /** K1：领域错误码 → wire 码（`vault-contract.ts` 的 14 个码逐个登记）。 */
    'bus/vault-invalid-args': { readonly endpoint: string; readonly code?: string }
    'bus/vault-not-bound': { readonly endpoint: string; readonly code?: string }
    'bus/vault-vault-not-found': { readonly endpoint: string; readonly code?: string }
    'bus/vault-already-bound': { readonly endpoint: string; readonly code?: string }
    'bus/vault-not-a-vault': { readonly endpoint: string; readonly code?: string }
    'bus/vault-path-escape': { readonly endpoint: string; readonly code?: string }
    'bus/vault-not-markdown': { readonly endpoint: string; readonly code?: string }
    'bus/vault-read-too-large': { readonly endpoint: string; readonly code?: string }
    'bus/vault-line-range-invalid': { readonly endpoint: string; readonly code?: string }
    'bus/vault-stale-ref': { readonly endpoint: string; readonly code?: string }
    'bus/vault-index-behind': { readonly endpoint: string; readonly code?: string }
    'bus/vault-io-error': { readonly endpoint: string; readonly code?: string }
    'bus/vault-bind-failed': { readonly endpoint: string; readonly code?: string }
    /** K2：写开关未打开（或执行前被关）/ 版本冲突 / 目标已存在 / 定点匹配 / 章节 / 未知未对账 等（`vault-contract.ts` 的 9 个增量码逐个登记）。 */
    'bus/vault-writable-disabled': { readonly endpoint: string; readonly code?: string }
    'bus/vault-conflict': { readonly endpoint: string; readonly code?: string }
    'bus/vault-target-exists': { readonly endpoint: string; readonly code?: string }
    'bus/vault-target-not-unique': { readonly endpoint: string; readonly code?: string }
    'bus/vault-section-not-found': { readonly endpoint: string; readonly code?: string }
    'bus/vault-unknown-unreconciled': { readonly endpoint: string; readonly code?: string }
    'bus/vault-operation-not-found': { readonly endpoint: string; readonly code?: string }
    'bus/vault-content-too-large': { readonly endpoint: string; readonly code?: string }
    'bus/vault-rules-missing': { readonly endpoint: string; readonly code?: string }
    /** answerQuestion 指向的问题不存在。 */
    'bus/question-not-found': { readonly endpoint: string; readonly questionId: string }
    /** 参数形状不合法（缺 id / 版本不是整数 / base64 或 mimeType 不合格）。 */
    'bus/invalid-args': { readonly endpoint: string }
    'bus/nodes-unavailable': { readonly endpoint: string }
    'bus/node-invalid': { readonly endpoint: string; readonly reason?: string }
    'bus/node-fs-unavailable': { readonly endpoint: string }
    /** 组合里没有附件服务（web 旧夹具 / 未启用持久化的组合）。 */
    'bus/attachment-unavailable': { readonly endpoint: string }
    /** 图片被附件服务拒绝（超限 / 类型与字节不符 / 存储失败）。 */
    'bus/attachment-invalid': { readonly endpoint: string; readonly reason: string }
    /** 场景 / 工作区的库内配置不合法（未知命名空间 / 枚举外 / 引用破损）——不静默降级。 */
    'bus/config-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/workspace-not-found': { readonly endpoint: string; readonly workspaceId: string }
    /** memoryApprove / memoryReject 指向的记忆资产不存在。 */
    'bus/memory-not-found': { readonly endpoint: string; readonly assetId: string }
    'bus/personal-memory-unavailable': { readonly endpoint: string; readonly reason?: string }
    'bus/personal-memory-not-found': { readonly endpoint: string; readonly memoryId: string }
    'bus/session-meter-failed': { readonly endpoint: string }
    'bus/cost-dashboard-failed': { readonly endpoint: string }
    'bus/assistant-daily-failed': { readonly endpoint: string; readonly reason: string }
    'bus/assistant-schedule-failed': { readonly endpoint: string; readonly reason: string }
    /** 阶段 1a：后台长任务操作被拒（参数不合法 / 找不到 / 预算或并发限制），message 是人话原因。 */
    'bus/assistant-task-failed': { readonly endpoint: string; readonly reason: string }
    /** 步骤 3：晓灵通知推送设置或操作被拒，message 是人话原因。 */
    'bus/assistant-notifications-failed': { readonly endpoint: string; readonly reason: string }
    'bus/assistant-channels-failed': { readonly endpoint: string }
    'bus/assistant-connectors-failed': { readonly endpoint: string; readonly reason: string }
    'bus/session-file-failed': { readonly endpoint: string; readonly reason: string }
    'bus/memory-cross-region': { readonly endpoint: string; readonly assetId: string }
    'bus/search-cross-region': { readonly endpoint: string; readonly workspaceId: string }
    'bus/purge-task-not-found': { readonly endpoint: string }
    'bus/purge-token-not-found': { readonly endpoint: string }
    'bus/purge-token-invalid': { readonly endpoint: string }
    'bus/stale-version': { readonly endpoint: string }
    'bus/purge-active-task': { readonly endpoint: string }
    'bus/purge-rejected': { readonly endpoint: string; readonly code?: string }
    'bus/evidence-rejected': { readonly endpoint: string; readonly code: string }
    'bus/export-scope-required': { readonly endpoint: string }
    'bus/export-empty': { readonly endpoint: string }
    'bus/export-rejected': { readonly endpoint: string; readonly code?: string }
    'bus/backup-empty': { readonly endpoint: string }
    'bus/backup-drill-failed': { readonly endpoint: string }
    'bus/case-not-found': { readonly endpoint: string; readonly correctionId: string }
    'bus/case-sensitive-denied': { readonly endpoint: string; readonly correctionId: string }
    'bus/command-conflict': { readonly endpoint: string; readonly commandId: string }
    'bus/runtime-unavailable': { readonly endpoint: string }
    'bus/skill-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/plugin-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/plugin-token-invalid': { readonly endpoint: string; readonly code: string }
    'bus/plugin-command-conflict': { readonly endpoint: string }
    'bus/plugin-rejected': { readonly endpoint: string; readonly code: string }
    'bus/skill-not-found': { readonly endpoint: string; readonly skillId: string }
    'bus/workflow-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/model-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/watchdog-report-invalid': { readonly endpoint: string }
    'bus/watchdog-report-not-found': { readonly endpoint: string }
    'bus/watchdog-report-stale': { readonly endpoint: string; readonly currentVersion: number }
    'bus/watchdog-report-command-conflict': { readonly endpoint: string }
    /** 方案 15：控制命令被误投到 inboxSubmit（必须改走 sessionClear / sessionCompact，不入普通消息队列）。 */
    'bus/control-command': {
      readonly endpoint: string
      readonly controlKind: 'CLEAR' | 'COMPACT'
      readonly useEndpoint: 'bus/sessionClear' | 'bus/sessionCompact'
    }
    'task/actor-session-required': { readonly endpoint: string; readonly actorSessionId?: string }
    'task/actor-session-mismatch': {
      readonly endpoint: string
      readonly actorSessionId: string
      readonly topicSessionId: string
    }
    'task/claim-required': { readonly endpoint: string }
    'task/claim-held': {
      readonly endpoint: string
      readonly claimId?: string
      readonly holderSessionId?: string
      readonly taskId?: string
    }
    'task/claim-not-found': { readonly endpoint: string }
    'task/claim-stale': { readonly endpoint: string }
    'task/claim-conflict': { readonly endpoint: string }
    'task/session-busy': { readonly endpoint: string }
    'task/claim-busy': { readonly endpoint: string }
    'bus/internal-error': { readonly endpoint: string }
    'task/terminal': { readonly endpoint: string }
    /** 归档会话只读。 */
    'session/archived': { readonly endpoint: string; readonly sessionId: string }
    'bus/settings-invalid': { readonly endpoint: string; readonly reason?: string }
    'bus/guardrail-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/guardrail-stale': { readonly endpoint: string; readonly latestVersion: number | null }
    'bus/settings-unavailable': { readonly endpoint: string }
    'code/not-a-code-task': { readonly endpoint: string; readonly taskId: string }
    'code/code-task-not-found': { readonly endpoint: string; readonly taskId: string }
    'code/reclaim-need-auth': {
      readonly endpoint: string
      readonly tool: string
      readonly action: string
      readonly resource: string
      readonly paramDigest: string
    }
    'code/command-rejected': { readonly endpoint: string; readonly code: string; readonly taskId: string }
    'code/reclaim-grant-rejected': { readonly endpoint: string; readonly code: string; readonly taskId: string }
    'code/workspace-unavailable': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    /** 2026-11-06：工作区已归档（只有 ACTIVE 工作区可以创建编码任务）。 */
    'code/workspace-inactive': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    'code/write-scope-invalid': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    'code/not-a-git-repository': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    'code/base-commit-invalid': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    'code/git-failed': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    'code/branch-exists': {
      readonly endpoint: string
      readonly taskId: string
    }
    'code/path-exists': {
      readonly endpoint: string
      readonly taskId: string
    }
    'code/origin-mismatch': {
      readonly endpoint: string
      readonly taskId: string
      readonly workspaceId: string
    }
    'code/task-exists': {
      readonly endpoint: string
      readonly taskId: string
    }
    'code/internal-error': {
      readonly endpoint: string
      readonly workspaceId: string
    }
    'bus/provider-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/credential-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/mcp-health-unavailable': { readonly endpoint: string }
    'bus/mcp-unavailable': { readonly endpoint: string }
    'bus/mcp-config-invalid': { readonly endpoint: string }
    'bus/disclosure-unavailable': { readonly endpoint: string }
    'bus/compensation-view-failed': { readonly endpoint: string }
    'bus/compensation-run-failed': { readonly endpoint: string }
    'bus/schedule-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/schedule-not-found': { readonly endpoint: string; readonly taskId: string }
    'bus/schedule-stale': { readonly endpoint: string; readonly reason: string }
    'bus/schedule-conflict': { readonly endpoint: string; readonly reason: string }
    'bus/schedule-invalid-cursor': { readonly endpoint: string }
    'bus/retry-unjustified': { readonly endpoint: string; readonly reason: string }
    'bus/notification-invalid': { readonly endpoint: string; readonly reason: string }
    'bus/notification-invalid-cursor': { readonly endpoint: string }
    'bus/notification-not-found': { readonly endpoint: string; readonly notificationId: string }
    'bus/notification-stale': { readonly endpoint: string; readonly reason: string }
    'bus/notification-not-delivered': { readonly endpoint: string; readonly notificationId: string }
    'bus/notification-command-conflict': { readonly endpoint: string; readonly commandId: string }
    'bus/notification-integrity': { readonly endpoint: string; readonly reason: string }
  }
}

export interface EventBusConfig {
  /** 诊断输出：每帧一行到 stderr。默认关闭。 */
  verbose?: boolean
  terminalQueueMax?: number
  /** 单条 TERMINAL_STDOUT 的正文上限（字符）。默认 4000。 */
  terminalChunkChars?: number
  /** 终端日志根目录（测试 / 部署可注入）；默认 `~/.agent_engine/terminal-logs`。 */
  terminalLogRoot?: string
}

export type CodeReclaimSeamResult =
  | {
      status: 'APPLIED'
      reclaim: StoredCodeReclaimRecord
      diffVersion: number
      worktreeRemoved: boolean
      worktreeWarning: string | null
    }
  | {
      status: 'CONFLICT'
      reclaim: StoredCodeReclaimRecord
      diffVersion: number
      conflictDetails: string
      conflictedPaths: string[]
    }
  | { status: 'REJECTED'; reclaim: StoredCodeReclaimRecord; diffVersion: number; reason: string }
  | {
      status: 'NEED_AUTH'
      reclaim: StoredCodeReclaimRecord
      reason: string
      tool: string
      action: string
      resource: string
      paramDigest: string
    }

export interface WorkspaceBindingSeamView {
  status: 'BOUND' | 'UNBOUND' | 'UNAVAILABLE'
  workspaceId: string | null
  boundAt: number | null
  scenarioId: string | null
  workdir: string | null
  reason: string | null
}

/** 网页绑定回执（成功 / 拒绝都是数据；拒绝时 `binding` 仍是当前真实状态）。 */
export type WorkspaceBindSeamResult =
  | { ok: true; binding: WorkspaceBindingSeamView }
  | { ok: false; code: string; message: string; binding: WorkspaceBindingSeamView }

export interface PersonalMemorySeam {
  buildProgressivePromptSection?(): {
    coreItems: Array<{ id: string; pinned: boolean }>
    coreIndexItems: Array<{ id: string }>
    coreOmittedCount: number
    coreCharBudget: number
  }
  list(input?: {
    category?: 'preference' | 'profile' | 'project' | 'lesson'
    scope?: string
    query?: string
    includeArchived?: boolean
    limit?: number
  }): Array<{
    id: string
    content: string
    summary?: string
    category: 'preference' | 'profile' | 'project' | 'lesson'
    scope: string
    scopeLabel: string
    pinned: boolean
    pinnedSource?: string | null
    pinPending?: boolean
    saidAt?: number | null
    validFrom?: string | null
    validUntil?: string | null
    timeUncertain?: boolean
    source: 'user' | 'agent' | 'auto'
    status: 'active' | 'archived'
    recallCount: number
    lastRecalledAt: number | null
    createdAt: number
    updatedAt: number
  }>
  save(input: {
    content: string
    category: 'preference' | 'profile' | 'project' | 'lesson'
    scope?: string
    scopeLabel?: string
    pinned?: boolean
    replacesId?: string
    validFrom?: string | null
    validUntil?: string | null
  }): {
    memory: {
      id: string
      content: string
      category: 'preference' | 'profile' | 'project' | 'lesson'
      scope: string
      scopeLabel: string
      pinned: boolean
      source: 'user' | 'agent' | 'auto'
      status: 'active' | 'archived'
      recallCount: number
      lastRecalledAt: number | null
      createdAt: number
      updatedAt: number
    }
    merged: boolean
    replacedId: string | null
  }
  /** 撤销常驻（或手动取消置顶）：记忆保留在长期记忆库，且阻止再次自动晋升。 */
  unpin?(id: string): {
    id: string
    content: string
    category: 'preference' | 'profile' | 'project' | 'lesson'
    scope: string
    scopeLabel: string
    pinned: boolean
    source: 'user' | 'agent' | 'auto'
    status: 'active' | 'archived'
    recallCount: number
    lastRecalledAt: number | null
    createdAt: number
    updatedAt: number
  }
  /** 软删；传 `restoreId` 时同事务恢复被这条「更新」替代掉的旧条。 */
  archive(id: string, restoreId?: string): { id: string }
  purge?(id: string): import('../../personal-memory/src/store.ts').PersonalMemoryRow
  restore(id: string): { memory: { id: string }; pinDropped: boolean; message: string }
  getSettings(): { autoExtractEnabled: boolean }
  setAutoExtractEnabled(enabled: boolean): { autoExtractEnabled: boolean }
  exportMarkdown(): string
  mergedSourceCounts?(): Map<string, number>
  undoMerge?(id: string): Array<{ id: string }>
  releaseExpiredPins?(): number
  todayDate?(): string
}

export interface MemorySynthesisPort {  synthesize(input: {
    purpose: 'WORKFLOW_FROM_TASKS' | 'POST_COMPLETION'
    /** 已经脱敏的任务摘要（标题 / 目标 / 步骤标题；不含原始案例）。 */
    taskBriefs: Array<{
      taskId: string
      title: string
      objective: string | null
      stepTitles: string[]
      contractHash: string
    }>
    /** 用户补充说明（已脱敏）。 */
    notes: string | null
  }): Promise<{
    summary: string
    providerId: string
    modelId: string
    usage: unknown
    costReporting: string
  }>
}

export interface SkillRuntimeSeam {
  skillList(): Record<string, unknown>
  skillEnable(input: { skillId: string; actor: string; commandId?: string }): Record<string, unknown>
  skillDisable(input: { skillId: string; actor: string; commandId?: string }): Record<string, unknown>
  skillReload(input: { actor: string; commandId?: string }): Record<string, unknown>
  /** v26：白名单开关（只豁免 scripts 的逐次执行授权；沙箱红线不变）。 */
  skillWhitelist(input: { skillId: string; actor: string; commandId?: string }): Record<string, unknown>
  skillUnwhitelist(input: { skillId: string; actor: string; commandId?: string }): Record<string, unknown>
}

export interface PluginAdminSeam {
  list(): Promise<Record<string, unknown>>
  installRequest(input: { sourceDir: string; actor: string; commandId?: string }): Record<string, unknown>
  installConfirm(input: { token: string; actor: string; commandId?: string }): Promise<Record<string, unknown>>
  remove(input: { bundle: string; actor: string; commandId?: string }): Record<string, unknown>
  snapshotList(input: { limit?: number }): Record<string, unknown>
  snapshotRestore(input: { snapshotId: string; actor: string; commandId?: string }): Record<string, unknown>
  stagingPreview(input: { txnId: string }): Record<string, unknown>
  smokeTest(input: { txnId: string }): Promise<Record<string, unknown>>
}

export interface WorkflowRuntimeSeam {
  workflowStart(input: {
    sessionId: string
    specAssetId: string
    specVersion?: number
    inputs?: Record<string, unknown>
    taskId?: string
    actor?: string
    commandId?: string
  }): Promise<Record<string, unknown>>
  workflowDryRun(input: {
    sessionId?: string
    specAssetId: string
    specVersion?: number
    inputs?: Record<string, unknown>
  }): Record<string, unknown>
  /** 只读运行列表（集成者补件；缺省 = 该方法报 runtime-unavailable，不影响其它命令）。 */
  workflowList?(input: { taskId?: string; state?: string; limit?: number }): Record<string, unknown>
  /** 只读运行详情 + 步骤明细；不存在 → null。 */
  workflowGet?(input: { workflowRunId: string }): Record<string, unknown> | null
}

/** 只在收件会话查原文。客户端角色、任务编号和预览都不能覆盖日志事实。 */
export function resolveReplyQuote(session: Session, target: HumanInputReplyTo): string | undefined {
  const seq = SessionSeq(target.seq)
  const event = session.eventAt(seq)
  if (!event) {
    if (!target.snippet) return
    return buildReplyQuoteContextBlock({ seq, role: target.role, text: target.snippet, fallback: true })
  }
  const record = pluginRecordOf(event)
  if (record?.type === ASSISTANT_TASK_NOTICE_RECORD_TYPE) {
    const notice = record.data as AssistantTaskNoticePayload
    if (notice?.kind !== 'result' || typeof notice.title !== 'string' || !notice.title
      || typeof notice.taskId !== 'string' || !notice.taskId) return
    const text = taskQuoteText(notice.summary, ...(notice.bullets ?? []), notice.errorFriendly)
    return buildReplyQuoteContextBlock({ seq, role: 'bg-task-result', title: notice.title, taskId: notice.taskId, text })
  }
  const inActiveWindow = session.surface.nodes.includes(seq)
  if (event.type === 'user/message') {
    const data = event.data as { source?: { kind?: string }; content?: unknown }
    if (data.source?.kind !== undefined && data.source.kind !== 'user') return
    const { userText } = extractReplyQuoteFromContent(data.content)
    if (userText) return buildReplyQuoteContextBlock({ seq, role: 'user', text: userText, inActiveWindow })
  }
  if (event.type === 'assistant/message') {
    const { content } = event.data.message
    const text = content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n').trim()
    if (text) return buildReplyQuoteContextBlock({ seq, role: 'assistant', text, inActiveWindow })
  }
  return undefined
}

/**
 * 方案 15 T01：`ctx.sessionInbox` 的结构面（组合行 `session-inbox` 提供）。
 *
 * 总线只做 wire 委托；幂等 / 合并 / 投递 / 审计全在 Bundle 内。缺服务 = 端点如实报
 * `bus/runtime-unavailable`，不回退成「直接发给模型」（那会绕过持久接纳）。
 */
export interface SessionInboxSeam {
  submit(input: {
    sessionId: string
    inputId?: string
    commandId?: string
    kind?: 'USER_MESSAGE' | 'CONTROL'
    controlKind?: InboxControlKind
    delivery?: InboxDelivery
    text?: string
    images?: readonly ImageBlock[]
    fileContextBlock?: string
    replyQuoteBlock?: string
    /** K1：`@` 知识库引用的结构化元数据（≤8；正文由客户端注入）。 */
    knowledgeRefs?: readonly KnowledgeRef[]
  }): {
    inputId: string
    sessionId: string
    status: InboxStatus
    delivery: InboxDelivery
    deduplicated: boolean
    merged: boolean
    mergedInto?: string
  }
  cancel(input: { inputId: string; reason?: string }): { ok: boolean; input: InboxWireRow | null; reason?: string }
  reclassify(input: { inputId: string; delivery: InboxDelivery }): { ok: boolean; input: InboxWireRow | null; reason?: string }
  list(input: { sessionId: string; limit?: number; pendingOnly?: boolean }): { generatedAt: number; pending: InboxWireRow[]; recent: InboxWireRow[] }
  /** 是否已有轮执行器（没有 = 旧直投路径，保持绞杀者兼容）。 */
  hasRuntime(): boolean
  /** 入口接线：QUEUE / 控制命令用同一个 TaskRuntime 逐项推进。 */
  attachRuntime(runtime: {
    runTurn(agent: unknown, text: string, options?: { images?: readonly ImageBlock[]; fileContextBlock?: string }): Promise<unknown>
    claimGuardForSession?(sessionId: string): { ok: boolean; code?: string; message?: string }
  } | undefined): void
}

/** 队列行的后端结构面（字段与 InboxInputView 同源；总线负责裁剪成 wire 形状）。 */
export interface InboxWireRow {
  inputId: string
  sessionId: string
  kind: 'USER_MESSAGE' | 'CONTROL'
  controlKind: InboxControlKind | null
  delivery: InboxDelivery
  status: InboxStatus
  payload: { text?: string }
  createdAt: number
  deliveredAt: number | null
  error: string | null
}

/** 方案 15 T01：`ctx.sessionContext` 的结构面（组合行 `session-context` 提供）。 */
export interface SessionContextSeam {
  clear(input: { sessionId: string; inputId?: string }): {
    inputId: string
    sessionId: string
    controlKind: InboxControlKind
    status: InboxStatus
    deduplicated: boolean
    merged: boolean
    mergedInto?: string
  }
  compact(input: { sessionId: string; inputId?: string }): {
    inputId: string
    sessionId: string
    controlKind: InboxControlKind
    status: InboxStatus
    deduplicated: boolean
    merged: boolean
    mergedInto?: string
  }
  status(input: { sessionId: string }): {
    sessionId: string
    generatedAt: number
    boundary: { seq: number; at: number; clearedEventCount: number } | null
    checkpoint: {
      summarySeq: number
      at: number
      provider: string
      model: string
      shadowedRange: { start: number; end: number }
      shadowedEventCount: number
      usage: Record<string, unknown> | null
      artifactPath: string | null
      artifactSha256: string | null
      compressorVersion: string | null
    } | null
    pendingControls: number
    unmatchedCompactionStart: { seq: number; at: number } | null
  }
}

/** 第三阶段 D7：`ctx.conversationCommands` 的结构面（组合行 `conversation-commands` 提供）。 */
export interface ConversationCommandsSeam {
  sideQuestion(input: { sessionId: string; question: string }): Promise<SessionSideQuestionResponse>
  undo(input: { sessionId: string }): Promise<SessionUndoResponse>
  redo(input: { sessionId: string }): Promise<SessionRedoResponse>
}

export interface AssistantScheduleRpcPort {
  now(): number
  list(): AssistantScheduleView[]
  create(input: AssistantScheduleCreateInput): Promise<AssistantScheduleView>
  update(id: string, patch: AssistantScheduleUpdatePatch): AssistantScheduleView
  setEnabled(id: string, enabled: boolean): AssistantScheduleView
  remove(id: string): AssistantScheduleView
  confirm(id: string, expected?: AssistantScheduleConfirmExpected): Promise<AssistantScheduleView>
  runNow(id: string): Promise<{ schedule: AssistantScheduleView; fireId: string | null }>
  snooze(fireId: string, minutes: number): { dueAt: number }
  inbox(): AssistantScheduleInboxResponse['items']
  markRead(fireId: string): void
}

export interface SessionFilesRpcPort {
  list(sessionId: string): SessionFileView[]
  preview(fileId: string): SessionFilePreviewResponse
  resolveDownload(fileId: string): { absolutePath: string; name: string } | undefined
}

/** 阶段 1a：晓灵后台长任务的总线端口（生产 = `AssistantTasksService`）。 */
export interface AssistantTasksRpcPort {
  now(): number
  list(): AssistantTaskView[]
  get(id: string): AssistantTaskView
  cancel(id: string): AssistantTaskView
  retry(id: string): AssistantTaskView
  markRead(id: string): AssistantTaskView
}

export interface TaskRuntimeSeam {
  runTurn(agent: unknown, text: string, options?: { images?: readonly ImageBlock[]; fileContextBlock?: string; expectedTaskId?: string }): Promise<unknown>
  grantAuthorization(input: {
    sessionId: string
    taskId: string
    tool: string
    action: string
    resource: string
    paramDigest: string
    ttlMs?: number
    commandId?: string
    expectedTaskVersion?: number
  }): { authorizationId: string; alreadyGranted: boolean; alreadyResolved: boolean; resumed: boolean; taskVersion: number }
  denyAuthorization(input: {
    sessionId: string
    taskId: string
    tool: string
    action: string
    resource: string
    paramDigest: string
    reason?: string
    commandId?: string
    expectedTaskVersion?: number
  }): { auditId: string; taskVersion: number; alreadyResolved: boolean }
  approveCompletion(input: {
    sessionId: string
    taskId: string
    approvedBy?: string
    commandId?: string
    expectedTaskVersion?: number
  }): Promise<{
    taskId: string
    stepIds: string[]
    acceptance: string[]
    completed: boolean
    alreadyResolved: boolean
    /** P2-4：只有确实还有未完成步骤需要模型继续推进时才为 true（完成提议被拒 / Run 清理失败 = false）。 */
    hasRemainingSteps?: boolean
    /** P1-1：同一 `commandId` 的重放回执（自动续跑必须跳过）。 */
    deduplicated?: boolean
    reason?: string
  }>
  /** G19：HUMAN 验证器待决的一次性决断（PASS → 步骤 CHECKED / FAIL → 步骤 FAILED）。 */
  verifierHumanResolve?(input: {
    sessionId: string
    taskId: string
    resultId?: string
    stepId?: string
    verifierId?: string
    verdict: 'PASS' | 'FAIL'
    reason?: string
    commandId?: string
    expectedTaskVersion?: number
  }): {
    taskId: string
    resultId: string
    stepId: string
    verdict: 'PASS' | 'FAIL'
    stepStatus: string
    taskStatus: string
    taskVersion: number
    alreadyResolved: boolean
  }
  resumeWaiting(input: {
    sessionId: string
    taskId: string
    commandId?: string
    expectedTaskVersion?: number
    retryBasis?: { category: string; changeNote: string; expectedNewInfo?: string }
  }): { taskId: string; resumed: boolean; alreadyResolved: boolean; taskVersion: number; deduplicated?: boolean }
  /**
   * HMI-2：任务取消（web / REPL 同一条路径；状态机与 Run 收尾全在运行时）。
   * 缺省 = `bus/runtime-unavailable`（不伪造成功）。
   */
  taskCancel?(input: {
    taskId: string
    expectedTaskVersion?: number
    reason?: string
    actorSessionId: string
    source: 'web' | 'repl'
  }): {
    ok: boolean
    taskId: string
    state: string
    taskVersion: number
    from: string
    cancelledRuns: string[]
    cancelledSteps: string[]
    releasedClaimId: string | null
    cancelledQuestions: string[]
    error?: { code: string; message: string }
    latestVersion?: number
  }
  pendingAuthorization(taskId: string): {
    taskId: string
    tool: string
    action: string
    resource: string
    paramDigest: string
    auditId: string | null
    argv: string[]
    taskVersion: number
    prompt: string
  } | null
  scheduleTaskCreate?(input: {
    taskId?: string
    title: string
    objective?: string
    contract: Record<string, unknown>
    scheduleKind: string
    scheduledAt?: number
    pollIntervalMs?: number
    cronExpression?: string
    scheduleTimeZone?: string
    missedSchedulePolicy?: string
    scheduleEnabled?: boolean
    createdSessionId?: string | null
    scheduleSessionId: string | null
    workspaceId?: string
    interactionMode?: string
  }): ScheduleTaskMutationData
  scheduleTaskUpdate?(input: {
    taskId: string
    expectedTaskVersion: number
    scheduleKind?: string
    scheduledAt?: number
    pollIntervalMs?: number
    cronExpression?: string
    scheduleTimeZone?: string
    missedSchedulePolicy?: string
    scheduleEnabled?: boolean
    scheduleSessionId?: string | null
  }): ScheduleTaskMutationData
  scheduleTaskSetEnabled?(input: {
    taskId: string
    enabled: boolean
    expectedTaskVersion: number
  }): ScheduleTaskMutationData
  /** G2：删除定时规则（软删除；在途 occurrence 不中断，历史保留）。 */
  scheduleTaskDelete?(input: {
    taskId: string
    expectedTaskVersion: number
  }): {
    taskId: string
    taskVersion: number
    status: string
    deleted: true
    ruleKind: string
    historyRetained: true
    inFlight: boolean
    activeOccurrenceKey: string | null
    skippedOccurrences: number
  }
  scheduleTestTask?(taskId: string, input: {
    commandId: string
    expectedTaskVersion?: number
    routeSessionId?: string | null
  }): CommandResult
  scheduleOccurrencePage?(taskId: string, options?: {
    cursor?: { scheduledFor: number | null; occurrenceKey: string }
    limit?: number
  }): { items: ScheduleOccurrenceView[]; hasMore: boolean; truncated: boolean }
  scheduleOccurrenceResume?(taskId: string, input: {
    occurrenceKey: string
    expectedOccurrenceVersion: number
    expectedTaskVersion?: number
    note?: string
    retryBasis?: { category: string; changeNote: string; expectedNewInfo?: string }
  }): CommandResult
  scheduleOccurrenceReconcile?(taskId: string, input: {
    occurrenceKey: string
    expectedOccurrenceVersion: number
    decision: string
    evidence: Record<string, unknown>
    expectedTaskVersion?: number
    note?: string
    retryBasis?: { category: string; changeNote: string; expectedNewInfo?: string }
  }): CommandResult
  activeRunRouteOfTask?(taskId: string): {
    runId: string
    routeId: string
    provider: string
    model: string
    reasoningEffort?: string
  } | null
  setCrossProviderFailover?(enabled: boolean, sessionId?: string): Promise<{ ok: boolean; allowCrossProviderSameModel: boolean }>
  setFallbackModel?(routeId: string | null, sessionId?: string): Promise<{ ok: boolean; fallbackRouteId: string | null }>
  modelCatalog?(sessionId?: string): Promise<{
    fallbackRouteId?: string | null
    allowCrossProviderSameModel?: boolean
    available: boolean
    reason?: string
    generatedAt: number
    providers: ModelProviderView[]
    routes: ModelRouteView[]
    models: ModelCatalogModelView[]
    selection?: {
      routeId: string
      provider: string
      model: string
      reasoningMode?: string
      reasoningEffort?: string
    } | null
    boundWorkspace?: {
      workspaceId: string
      scenarioId: string
      routeId: string | null
      reasoningMode: string | null
      workspaceVersion: number
    } | null
    flashVisionAvailable?: boolean
    visionUnsupportedModels?: string[]
  }>
  sessionMeter?(input: {
    sessionId: string
    providerId?: string | null
    modelId?: string | null
    modeOverride?: 'assistant' | 'workbench'
  }): Promise<SessionContextMeterSnapshot>
  costDashboard?(input: {
    period?: CostDashboardPeriod
    nowMs?: number
  }): CostDashboardSnapshot
  costSettingsSave?(patch: CostSettingsPatch, note?: string, expectedVersion?: number): CostSettingsSaveResponse
  assistantSkills?: AssistantSkillsService
  assistantCalendar?: Pick<AssistantCalendarService, 'bootstrap' | 'upsertSource' | 'testSource' | 'removeSource' | 'sync' | 'list' | 'mutate'>
  assistantWatches?: Pick<AssistantWatchesService, 'list' | 'history' | 'update' | 'checkNow'>
  assistantStt?: Pick<AssistantSttService, 'getConfig' | 'saveConfig' | 'testConnection'>
  assistantClippings?: Pick<AssistantClippingsService, 'search' | 'delete'>
  shareCapture?: ShareTokenPort
  assistantSearch?: (input: SearchInput) => Promise<{ hits: SearchHit[] }>
  assistantDaily?: AssistantDailyRpcPort
  assistantSchedule?: AssistantScheduleRpcPort
  /** 阶段 1a：晓灵后台长任务服务（缺席 = 后台任务页显示不可用）。 */
  assistantTasks?: AssistantTasksRpcPort
  /** 步骤 3：晓灵统一确定性通知层（缺席 = 通知设置显示不可用）。 */
  assistantNotifications?: AssistantNotificationsRpcPort
  assistantChannels?: AssistantChannelsRpcPort
  assistantConnectors?: AssistantConnectorsRpcPort
  /** 步骤 3：记录会话最新一次用户消息的发起设备与渠道（仅供后台长任务来源路由）。 */
  noteHumanInputOrigin?: (sessionId: string, origin: { deviceId: string; channel: string }) => void
  sessionFiles?: SessionFilesRpcPort
  modelSelect?(routeId: string, reasoningMode?: string, sessionId?: string): Promise<{
    selection: {
      routeId: string
      provider: string
      model: string
      reasoningMode?: string
      reasoningEffort?: string
    }
    health: ModelHealthView
    changed: boolean
    activeRunUnchanged: boolean
  }>
  modelRouteSet?(workspaceId: string, routeId: string, reasoningMode?: string): ModelRouteSetResponse
  providerHealth?(providerId: string, modelId?: string): Promise<ProviderHealthView>
  settingsOverview?(sessionId?: string): Promise<{
    reason?: string
    generatedAt: number
    session: {
      mode: string
      modeExplicit: boolean
      autonomy: string
      autonomyDescription: string
      activeRun: boolean
    }
    workspace: {
      workspaceId: string
      scenarioId: string
      scenarioVersion: number
      workspaceVersion: number
      /** 云端受管工作区一律 null（不泄漏宿主机真实路径）。 */
      workdir: string | null
      memoryScopeId: string
      configHash: string
    } | null
    questions: {
      open: Array<{
        questionId: string
        taskId: string
        taskTitle: string
        prompt: string
        kind: string
        blocking: boolean
        status: string
        timeoutAction: string
        expiresAt: number | null
        remainingSeconds: number | null
      }>
      blocking: number
      nonBlocking: number
      note: string
    }
    tools: Array<{ name: string; description: string; available: boolean }>
    guardrails: {
      version: number
      thresholds: {
        task_token_max: number
        global_token_max: number | null
        global_cost_max_usd: number | null
        rate_per_minute: number
        tool_failure_streak: number
        single_request_output_max_tokens: number
        unavailable_usage_assumed_tokens: number
        global_suspend_strategy: string
        max_concurrent_requests: number
      }
      acceptance: { defaultPolicy: string; note: string }
    }
  }>
  settingsExecution?(interactionMode?: string, autonomy?: string, sessionId?: string): Promise<SettingsExecutionResponse>
  searchProviderView?(): SearchProviderView
  saveSearchProvider?(input: { provider: 'duckduckgo' | 'deepseek' | 'bocha' | 'tavily'; deepseekApiKey?: string; bochaApiKey?: string; tavilyApiKey?: string }): SearchProviderView
  testSearchProvider?(): Promise<SearchProviderTestResponse>
  readAssistantMode?(sessionId: string): boolean
  setAssistantMode?(sessionId: string, enabled: boolean): boolean
  nodesList?(sessionId: string): NodesListResponse | Promise<NodesListResponse>
  executionTarget?(sessionId: string): ExecutionTargetResponse
  setExecutionNodeId?(sessionId: string, nodeId: string, workspaceId?: string | null): SessionSetNodeResponse
  nodeFsList?(sessionId: string, path: string, expected?: { nodeId?: string; workspaceId?: string }): Promise<FsListResult>
  nodeFsRead?(
    sessionId: string,
    path: string,
    maxBytes?: number,
    expected?: { nodeId?: string; workspaceId?: string },
  ): Promise<FsReadResult>
  nodeService?(sessionId: string, input: {
    action: 'start' | 'stop' | 'list' | 'logs'
    nodeId?: string
    workspaceId?: string
    argv?: readonly string[]
    cwd?: string
    name?: string
    serviceId?: string
    lines?: number
  }): Promise<{
    status: string
    action: string
    message: string
    nodeId?: string
    service?: unknown
    services?: unknown[]
    lines?: string[]
    redactions?: number
    truncated?: boolean
    limit?: number
  }>
  nodeFsTransfer?(sessionId: string, path: string): Promise<{
    ok: true; nodeId: string; path: string; bytes: number; sha256: string; mime: string; dataBase64: string
  } | { ok: false; code: string; message: string }>
  nodeBrowseDirs?(nodeId: string, relativePath?: string): Promise<NodeBrowseDirsResponse>
  nodeWorkspaceAdd?(nodeId: string, relativePath: string, label?: string): Promise<NodeWorkspaceAddResponse>
  nodeWorkspaceRemove?(nodeId: string, workspaceId: string): Promise<NodeWorkspaceRemoveResponse>
  cloudWorkspaceCreate?(sessionId: string, name: string): Promise<CloudWorkspaceCreateResponse>
  cloudWorkspaceDisplayNames?(): Record<string, string>
  settingsGuardrail?(thresholds: Record<string, unknown>, note?: string, expectedVersion?: number): SettingsGuardrailResponse
  applyPolicyContinuation?(sessionId: string, options: {
    taskId?: string
    workspaceId?: string
    reason?: string
  }): {
    taskId: string
    applied: boolean
    fromPolicySnapshotId: string | null
    toPolicySnapshotId: string
    successorRunId: string | null
    oldRunId: string | null
    checkpointId: string | null
    emitAttempted: boolean
    emitted: boolean
    reason: string
  }
  workspaceBinding?(sessionId?: string): WorkspaceBindingSeamView
  /**
   * U1：**目标工作区解析**（只读）。必须与写入（`writePinnedTaskFile`）用同一个
   * `executionScope`，否则「检查说没有、写入却落在别处」。缺省 = 没有运行时。
   */
  inspectWorkspaceRoot?(sessionId: string): InspectWorkspaceResolution
  workspaceBind?(workspaceId: string, sessionId?: string): Promise<WorkspaceBindSeamResult>
  workspaceUnbind?(sessionId?: string): WorkspaceBindingSeamView
  codeReclaimApply?(input: {
    taskId: string
    expectedDiffVersion: number
    appliedBy: string
    /** 网页刚签发的授权 id（可选；给了就只认这张票）。 */
    authorizationId?: string
  }): Promise<CodeReclaimSeamResult>
  codeReclaimGrant?(input: {
    taskId: string
    expectedDiffVersion: number
  }): Promise<{
    authorizationId: string
    alreadyGranted: boolean
    expiresAt: number
    paramDigest: string
  }>
  queueCodeRework?(input: {
    sessionId: string
    taskId: string
    feedbackIds: string[]
    promptText: string
  }): boolean
  refreshMemoryProjection?(): {
    ok: boolean
    root: string
    written: number
    removed: number
    unchanged: number
    errors: string[]
  } | null
  runMemoryMaintenance?(input: {
    at?: number
    date?: string
    timeZone?: string
    kinds?: readonly MemoryMaintenanceKind[]
    triggerId?: string | null
  }): { runs: Array<Record<string, unknown>>; findings: unknown[] }
  runMemorySemanticMaintenance?(input: {
    at?: number
    date?: string
    timeZone?: string
    kind?: MemoryMaintenanceKind
  }): Promise<{
    status: 'COMPLETED' | 'NOT_RUN' | 'BLOCKED'
    runId?: string
    summary?: string
    reason?: string
    usageId?: string
  }>
  mcpHealth?(): McpHealthResponseView
  mcpServers?(): { available: boolean; servers: McpServerSummaryView[] }
  mcpServerCreate?(input: McpServerCreateRequest & { actorSessionId?: string }): {
    server: McpServerSummaryView | null
    reloadRequired: boolean
    auditId: string
  }
  mcpServerUpdate?(input: McpServerUpdateRequest & { actorSessionId?: string }): {
    server: McpServerSummaryView | null
    reloadRequired: boolean
    auditId: string
  }
  mcpServerReload?(input: { name: string; actorSessionId?: string }): Promise<
    McpServerReloadResponseView & { auditId: string }
  >
  disclosureGet?(input: DisclosureGetRequest): {
    view: {
      sessionId: string
      tools: string[]
      understood: string[]
      candidates: string[]
    } | null
    snapshot: {
      id: string
      sessionId: string
      toolsHash: string
      tools: string[]
      createdAt: number
    } | null
  }
  compensationView?(taskId: string, stepId: string): CompensationViewView | null
  compensationRun?(input: {
    sessionId: string
    taskId: string
    stepId: string
    retryUnknown?: CompensationRetryAuthorization
    retryFailed?: CompensationRetryAuthorization
  }): Promise<CompensationRunResultView>
  claimTask?(input: { taskId: string; sessionId: string; expectedTaskVersion?: number }): {
    claim: Record<string, unknown>
    taskVersion: number
  }
  releaseClaim?(input: { claimId: string; sessionId: string; expectedVersion?: number }): Record<string, unknown>
  reconcileClaim?(input: {
    claimId: string
    sessionId: string
    decision: 'RESUME' | 'RELEASE'
    expectedVersion?: number
    evidence?: Record<string, unknown>
  }): Record<string, unknown>
  claimList?(filter?: { taskId?: string; sessionId?: string; status?: string | readonly string[]; limit?: number }): Array<Record<string, unknown>>
  /** USER_INTERRUPT / 旧 Session 写面的 holder 检查。 */
  claimGuardForSession?(sessionId: string): { ok: true } | { ok: false; code: string; message: string }
  executionReconcile?(input: {
    sessionId: string
    targetId: string
    outcome: 'succeeded' | 'failed'
    note?: string
  }): {
    target: 'mcp' | 'delegate'
    targetId: string
    status: 'SUCCEEDED' | 'FAILED'
    auditId: string
    detail: string
    artifacts?: Array<{ path: string; expect: string; met: boolean; reason?: string }>
  }
  isSessionVisionSupported?(sessionId: string): boolean
  resolveSessionVisionMode?(sessionId: string): Promise<ModelVisionMode> | ModelVisionMode
}

/**
 * 终端发布输入：运行时给原始输出，服务负责切块 + 有界广播。
 */
export interface TerminalPublishInput {
  callId: string
  taskId?: string | null
  stdout: string
  stderr: string
  truncated: boolean
  rawLogPath: string | null
  /** 事件时间（毫秒）；默认取现在。 */
  time?: number
}

/** 默认的终端切块 / 队列水位（任务卡 §4 / 默认假设 5）。 */
export const DEFAULT_TERMINAL_CHUNK_CHARS = 4_000
export const DEFAULT_TERMINAL_QUEUE_MAX = 256

interface AttachmentSeam {
  readonly imageLimits: { readonly maxImageBytes: number }
  saveImage(input: {
    data: Uint8Array
    mediaType: string
    name?: string
  }): Promise<{
    attachmentId: string
    width: number
    height: number
    originalDimensions?: { width: number; height: number }
  }>
  saveFile?(input: { data: Uint8Array; name?: string }): Promise<{
    attachmentId: string
    name: string
    bytes: number
  }>
  readFileStream?(
    ref: { attachmentId: string; name: string; bytes: number },
    signal?: AbortSignal,
  ): AsyncIterable<Uint8Array>
}

interface DocumentReaderSeam {
  admitAndParseFile(input: { name: string; bytes: Uint8Array }): Promise<ParsedDocument>
  getParsedDocument(ref: { attachmentId: string; name: string; bytes: number }): Promise<ParsedDocument>
  materializeInlineImages?(
    docs: readonly ParsedDocument[],
    options?: { readonly visionSupported?: boolean },
  ): Promise<StoredImageRef[]>
}

type LooseDecorator = (method: unknown, context: unknown) => void

function invalidArgs(endpoint: string, message: string): RemoteError {
  return new RemoteError('bus/invalid-args', `${endpoint}: ${message}`, { endpoint })
}

function requireNonEmpty(endpoint: string, value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) throw invalidArgs(endpoint, `${field} 必须是非空字符串`)
  return value.trim()
}

function requireCommandId(endpoint: string, value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw invalidArgs(endpoint, 'commandId 必须是非空字符串（写命令的幂等键）')
  }
  return value.trim()
}

function optionalId(endpoint: string, value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim().length === 0) throw invalidArgs(endpoint, 'inputId 必须是非空字符串（可省略）')
  return value.trim()
}

/** 后端队列行 → wire 视图（只暴露可读正文，不泄漏附件对象）。 */
function inboxView(row: InboxWireRow): InboxInputView {
  return {
    inputId: row.inputId,
    sessionId: row.sessionId,
    kind: row.kind,
    controlKind: row.controlKind,
    delivery: row.delivery,
    status: row.status,
    text: row.payload.text ?? '',
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    error: row.error,
  }
}

function controlResponse(result: {
  inputId: string
  sessionId: string
  controlKind: InboxControlKind
  status: InboxStatus
  deduplicated: boolean
  merged: boolean
  mergedInto?: string
}): SessionControlResponse {
  return {
    inputId: result.inputId,
    sessionId: result.sessionId,
    controlKind: result.controlKind,
    status: result.status,
    deduplicated: result.deduplicated,
    merged: result.merged,
    ...(result.mergedInto === undefined ? {} : { mergedInto: result.mergedInto }),
  }
}

/**
 * 把方法登记成 Typert Remote 端点。
 *
 * 为什么不用 `@Remote()` 装饰器字面量：本工程是零构建（node 直跑 .ts），
 * Node 的类型擦除不支持装饰器语法（`@dec` 直接 SyntaxError）。
 * 但 `@Remote` 本身只是「往类原型上打一个 marker」的运行时动作，
 * 装饰器拿到的就是一个含 `name` / `static` / `private` / `addInitializer` 的 context 对象；
 * 于是我们在模块加载时手写一次同样的初始化，效果与装饰器一致
 * （调的是 typert-protocol 公开的装饰器工厂，不是自己伪造 marker 结构）。
 */
export const REMOTE_METHOD_NAMES: string[] = []

export function markRemote(
  klass: { prototype: object },
  method: string,
  options?: { mode: 'stream' },
): void {
  if (klass === (EventBusService as unknown) && !REMOTE_METHOD_NAMES.includes(method)) REMOTE_METHOD_NAMES.push(method)
  const decorate = options === undefined
    ? (Remote as unknown as (name: string) => LooseDecorator)(method)
    : (Remote as unknown as (options: { mode: 'stream' }) => LooseDecorator)(options)
  const initializers: Array<(this: object) => void> = []
  decorate(
    (klass.prototype as Record<string, unknown>)[method],
    {
      kind: 'method',
      name: method,
      static: false,
      private: false,
      metadata: undefined,
      addInitializer: (initializer: (this: object) => void) => {
        initializers.push(initializer)
      },
    },
  )
  // 装饰器的 initializer 在实例化时以 this 运行，marker 打在 this 的原型上。
  const probe: object = Object.create(klass.prototype)
  for (const initializer of initializers) initializer.call(probe)
}

/**
 * 可选 `sessionId` 参数的统一入口校验：省略 = 缺省会话（向后兼容），
 * 传入则必须是非空字符串；返回 trim 后的值给运行时接缝。
 */
function optionalSessionArg(sessionId: string | undefined, endpoint: string): string | undefined {
  if (sessionId === undefined) return undefined
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (id.length === 0) {
    throw new RemoteError('bus/invalid-args', `${endpoint}: sessionId 必须是非空字符串（可省略）`, { endpoint })
  }
  return id
}

/** `vault-contract.ts` 的 14 个领域码对应的 wire 错误码（必须与 `RemoteErrorDetailsMap` 逐字一致）。 */
const VAULT_BUS_ERROR_CODES = [
  'bus/vault-invalid-args',
  'bus/vault-unavailable',
  'bus/vault-not-bound',
  'bus/vault-vault-not-found',
  'bus/vault-already-bound',
  'bus/vault-not-a-vault',
  'bus/vault-path-escape',
  'bus/vault-not-markdown',
  'bus/vault-read-too-large',
  'bus/vault-line-range-invalid',
  'bus/vault-stale-ref',
  'bus/vault-index-behind',
  'bus/vault-io-error',
  'bus/vault-bind-failed',
  // K2（2026-11-12）：安全写入的错误码增量。
  'bus/vault-writable-disabled',
  'bus/vault-conflict',
  'bus/vault-target-exists',
  'bus/vault-target-not-unique',
  'bus/vault-section-not-found',
  'bus/vault-unknown-unreconciled',
  'bus/vault-operation-not-found',
  'bus/vault-content-too-large',
  'bus/vault-rules-missing',
] as const

/**
 * Obsidian 知识库服务 seam（`ctx.obsidianVault` 的结构面）。
 *
 * 只声明 7 个 wire 方法的形状：总线不做领域判断，只做「wire → 方法」的薄委托
 * 与领域错误码 → `bus/vault-<code>` 的映射。
 */
export interface VaultServiceSeam {
  vaultDiscover(): VaultDiscoverResponse
  vaultStatus(): VaultStatusResponse
  vaultBind(request: { rootPath: string; displayName?: string; commandId: string }): VaultBindResponse
  vaultUnbind(request: { vaultId: string; commandId: string }): VaultUnbindResponse
  vaultSync(request: { vaultId?: string; full?: boolean; commandId: string }): VaultSyncResponse
  vaultQuery(request: { vaultId?: string; query: string; folder?: string; tag?: string; limit?: number }): VaultQueryResponse
  vaultRead(request: VaultReadRequest): VaultReadResponse
  /** K2：写开关（绑定元数据写；默认只读，绑定本身不开启写入）。 */
  vaultSetWritable?(request: VaultSetWritableRequest): VaultSetWritableResponse
  /** K2：最近写操作读面（默认 20，上限 100）。 */
  vaultOperations?(request: VaultOperationsRequest): VaultOperationsResponse
}

function validityOfRequest(request: { validFrom?: unknown; validUntil?: unknown }): { validFrom?: string | null; validUntil?: string | null } {
  if (request.validFrom === undefined && request.validUntil === undefined) return {}
  const norm = (value: unknown): string | null => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value.trim()) ? value.trim() : null)
  return { validFrom: norm(request.validFrom), validUntil: norm(request.validUntil) }
}

export class EventBusService extends TypertRemoteService {
  readonly bridge: EventBridge
  private readonly receipts = new Map<string, { accepted: true; deduplicated: boolean; result: Record<string, unknown>; payloadHash: string }>()
  private readonly terminalChunkChars: number
  private readonly terminalLogRoot: string
  private taskRuntime: TaskRuntimeSeam | undefined
  private memorySynthesisPort: MemorySynthesisPort | undefined
  private personalMemory: PersonalMemorySeam | undefined
  private skillRuntime: SkillRuntimeSeam | undefined
  private workflowRuntime: WorkflowRuntimeSeam | undefined
  private pluginAdmin: PluginAdminSeam | undefined
  /** K1：Obsidian 知识库只读服务（可空 seam；缺省 = bus/vault* 如实报不可用 / 空结果）。 */
  private obsidianVault: VaultServiceSeam | undefined  /** Provider CRUD / 凭证写入端口（web 入口按持久化分支挂上；缺省 = 不可用）。 */
  private providerAdmin: CredentialAdminPort | undefined
  private diagnosticsComboProvider: (() => DiagnosticsComboSnapshot | null) | undefined
  private sessionCommandsInstance: SessionCommands | undefined
  /** 5A：归档门禁运行时探针（web 入口挂上内存收件箱 / 写队列 / 活跃任务）。 */
  private sessionArchiveGuards: SessionArchiveGuards | undefined
  private documentReader: DocumentReaderSeam | undefined

  constructor(ctx: Context, config: EventBusConfig = {}) {
    super(ctx, SERVICE_NAME, { namespace: NAMESPACE })
    this.terminalChunkChars = Math.max(1, Math.trunc(config.terminalChunkChars ?? DEFAULT_TERMINAL_CHUNK_CHARS))
    this.terminalLogRoot = resolve(config.terminalLogRoot ?? TERMINAL_LOGS_DIR)
    this.bridge = new EventBridge(ctx, {
      verbose: config.verbose ?? false,
      terminalQueueMax: Math.max(1, Math.trunc(config.terminalQueueMax ?? DEFAULT_TERMINAL_QUEUE_MAX)),
    })
    this.bridge.listen()
    this.registerTerminalLogRoute()
    this.registerFileContentRoute()
    this.registerSessionFileRoute()
    // 幂等播种——否则 web-only 部署的 `bus/scenarios` 永远是空表。失败只 warn 不崩：
    // 配置面缺失不该让对话 / 看板起不来（真正读写配置时会照常报错）。
    this.seedScenariosIfPossible()
  }

  /**
   * 启动播种（幂等）：三张场景表由领域命令写入（单一写者），本服务只是 boot 时调用方。
   * 没有持久化真源的组合（纯传输夹具）直接跳过。
   */
  private seedScenariosIfPossible(): void {
    const store = this.storeOrUndefined()
    if (store === undefined) return
    try {
      const result = new TaskDomain(store).seedScenarios({ workspaceRoot: DEFAULT_WORKSPACE_ROOT })
      if (!result.ok) {
        process.stderr.write(`[event-bus] 内置场景播种被拒绝（${result.error.code}）：${result.error.message}\n`)
      }
    } catch (error) {
      process.stderr.write(`[event-bus] 内置场景播种失败：${error instanceof Error ? error.message : String(error)}\n`)
    }
  }

  /** 入口注册主题：之后该会话的日志与流才会出现在 `session:<id>` 上。 */
  expose(sessionId: string): string {
    return this.bridge.expose(sessionId)
  }

  setTaskRuntime(runtime: TaskRuntimeSeam | undefined): void {
    this.taskRuntime = runtime
    /**
     * 方案 15 T01：队列的轮执行器与网页主链是**同一个 TaskRuntime**。
     * 谁把运行时挂给总线，队列就跟着拿到同一份（入口不必记得二次接线）；
     * 摘除运行时同时也摘队列执行器，避免队列在 runtime.dispose 之后起新轮。
     */
    this.sessionInboxSeam()?.attachRuntime(runtime === undefined
      ? undefined
      : {
          runTurn: (agent, text, options) => runtime.runTurn(agent, text, options),
          ...(runtime.claimGuardForSession === undefined
            ? {}
            : { claimGuardForSession: (sessionId: string) => runtime.claimGuardForSession!(sessionId) }),
        })
  }

  setMemorySynthesisPort(port: MemorySynthesisPort | undefined): void {
    this.memorySynthesisPort = port
  }

  setPersonalMemory(service: PersonalMemorySeam | undefined): void {
    this.personalMemory = service
  }

  setDocumentReader(reader: DocumentReaderSeam | DocumentReaderService | undefined): void {
    this.documentReader = reader
  }

  private documentReaderSeam(): DocumentReaderSeam | undefined {
    if (this.documentReader !== undefined) return this.documentReader
    const get = (this.ctx as unknown as { get?: (name: string) => unknown }).get
    if (typeof get === 'function') {
      const provided = get.call(this.ctx, 'documentReader') as DocumentReaderSeam | undefined
      if (provided !== undefined) return provided
    }
    return undefined
  }

  private async resolveSessionVisionMode(sessionId: string): Promise<ModelVisionMode> {
    if (this.taskRuntime?.resolveSessionVisionMode !== undefined) {
      return await this.taskRuntime.resolveSessionVisionMode(sessionId)
    }
    if (this.taskRuntime?.isSessionVisionSupported !== undefined) {
      return this.taskRuntime.isSessionVisionSupported(sessionId) ? 'try-direct' : 'unavailable'
    }
    const get = (this.ctx as unknown as { get?: (name: string) => unknown }).get
    const agentDefaultModel = typeof get === 'function'
      ? (get.call(this.ctx, 'agentDefaultModel') as {
          currentSelection?: () => { provider?: string; model?: string; name?: string; modalities?: readonly string[] } | undefined
        } | undefined)
      : undefined
    const defaultModel = agentDefaultModel?.currentSelection?.()
    if (defaultModel !== undefined) {
      return resolveModelVisionMode({ model: defaultModel, flashAvailable: false })
    }
    return 'try-direct'
  }

  setSkillRuntime(runtime: SkillRuntimeSeam | undefined): void {
    this.skillRuntime = runtime
  }

  setWorkflowRuntime(runtime: WorkflowRuntimeSeam | undefined): void {
    this.workflowRuntime = runtime
  }

  setPluginAdmin(admin: PluginAdminSeam | undefined): void {
    this.pluginAdmin = admin
  }

  setProviderAdmin(port: CredentialAdminPort | undefined): void {
    this.providerAdmin = port
  }

  /** 当前主题对应的会话 id（授权 / 恢复 / 显式应用用它找到运行时状态）。 */
  private sessionIdForTopic(endpoint: string = 'bus/command'): string {
    const topic = this.resolveTopic(undefined, endpoint)
    const sessionId = sessionIdOf(topic)
    if (sessionId === undefined) {
      throw new RemoteError('bus/topic-invalid', `bus: 主题 ${topic} 不是会话主题`, { endpoint })
    }
    return sessionId
  }

  private resolvedTaskSession(taskId: string): string | null {
    const store = this.storeOrUndefined()
    if (store === undefined) return null
    const holder = findOccupyingTaskClaimRecord(store, taskId)?.sessionId
    if (holder !== undefined) return holder
    return resolveOriginSession(store, taskId, {
      onAmbiguous: (id, candidates) => {
        process.stderr.write(
          `[event-bus] 任务 ${id} 在多个会话有事件归属证据（${candidates.join(', ')}）：按最早事件取 ${candidates[0] ?? '（空）'}\n`,
        )
      },
    })
  }

  /**
   * 决策命令的会话解析（授权 / 验收 / 恢复 / 回答 / 批准计划共用）。
   *
   * - 服务端按 taskId 解析为准：声明值（前端从 `DecisionItem.sessionId` 带来）**只作校验**，
   *   不一致时以服务端为准并留诊断——会话是任务的属性，不因请求方视角改变；
   * - 推不出归属（纯传输夹具 / 没有会话证据的老任务）→ 回退默认主题（web-default 兼容）。
   */
  private decisionSessionOf(taskId: string, declared: string | undefined, endpoint: string): string {
    const store = this.storeOrUndefined()
    const holder = store === undefined ? undefined : findOccupyingTaskClaimRecord(store, taskId)?.sessionId
    if (holder !== undefined) {
      if (declared !== undefined && declared !== holder) {
        process.stderr.write(
          `[event-bus] ${endpoint}: 声明 sessionId=${declared} 与任务 ${taskId} 的 claim holder ${holder} 不一致：路由到 holder\n`,
        )
      }
      return holder
    }
    const resolved = this.resolvedTaskSession(taskId)
    if (resolved !== null) {
      if (declared !== undefined && declared !== resolved) {
        process.stderr.write(
          `[event-bus] ${endpoint}: 声明 sessionId=${declared} 与任务 ${taskId} 的所属会话 ${resolved} 不一致：以服务端为准\n`,
        )
      }
      return resolved
    }
    const fallback = this.sessionIdForTopic()
    if (declared !== undefined && declared !== fallback) {
      process.stderr.write(
        `[event-bus] ${endpoint}: 任务 ${taskId} 没有会话归属记录，回退默认主题 ${fallback}（声明 ${declared}）\n`,
      )
    }
    return fallback
  }

  /** 可选 `sessionId` 参数的形状校验（声明/校验用；空串与非法类型明确拒绝）。 */
  private declaredSessionArg(endpoint: string, value: unknown): string | undefined {
    if (value === undefined) return undefined
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: sessionId 必须是非空字符串（可省略）`, { endpoint })
    }
    return value.trim()
  }

  /**
   * 取目标会话的 agent（必要时按 `sessionList` 同一 resume 语义把它拉活）。
   *
   * 为什么需要：重启后第一次处理旧会话的决策时，目标会话可能还没恢复；自动续轮与
   * 实时帧都依赖活会话。best-effort：归档 / 子代理 / 无默认模型 / resume 失败都返回
   * undefined（只留诊断），绝不把续轮改发到别的会话。
   */
  private async liveAgentOf(sessionId: string, endpoint: string): Promise<unknown | undefined> {
    const topic = this.expose(sessionId)
    const existing = this.bridge.agentOf(topic)
    if (existing !== undefined) return existing
    let resumed: { id: string } | undefined
    try {
      resumed = await this.sessionCommands().ensureLiveAgent(sessionId)
    } catch (error) {
      process.stderr.write(
        `[event-bus] ${endpoint}: 恢复会话 ${sessionId} 失败：${error instanceof Error ? error.message : String(error)}\n`,
      )
      resumed = undefined
    }
    if (resumed === undefined) {
      process.stderr.write(
        `[event-bus] ${endpoint}: 会话 ${sessionId} 不是活会话（归档 / 子代理 / 无默认模型）：续轮与实时帧按 best-effort 处理\n`,
      )
      return undefined
    }
    return this.bridge.agentOf(topic)
  }

  /**
   * 把业务事件发到**任务所属会话**（推不出归属才回退默认主题）。
   *
   * 与 `publishOnDefaultTopic` 的区别：那个只服务没有会话参数的数据面命令（场景 / 记忆）；
   * 任务相关事件必须跟着任务走，否则跨会话操作会把别的任务的帧写进当前会话。
   */
  private publishForTask(taskId: string, type: string, payload: Record<string, unknown>): boolean {
    const sessionId = this.resolvedTaskSession(taskId)
    if (sessionId === null) return this.publishOnDefaultTopic(type, payload)
    try {
      return this.publishBusinessEvent(sessionId, type, payload)
    } catch {
      return false
    }
  }

  /** 会话管理命令（懒建单例：store / expose 都指向本服务当前组合）。 */
  private sessionCommands(): SessionCommands {
    if (this.sessionCommandsInstance === undefined) {
      this.sessionCommandsInstance = createSessionCommands({
        ctx: this.ctx,
        store: () => this.storeOrUndefined(),
        expose: (sessionId) => this.expose(sessionId),
        ...(this.sessionArchiveGuards === undefined ? {} : { archiveGuards: this.sessionArchiveGuards }),
      })
    }
    return this.sessionCommandsInstance
  }

  /**
   * 5A：挂上严格归档门禁的运行时探针（由 `web.ts` 真实装配三步检查）。
   *
   * 门禁本体在 `SessionCommands.sessionArchive`；这里只做接线。传入 undefined 退回
   * 「仅按库内收件箱表 / 任务表判定」的纯库口径（纯传输夹具 / 单测）。
   */
  setSessionArchiveGuards(guards: SessionArchiveGuards | undefined): void {
    this.sessionArchiveGuards = guards
    // 已懒建的实例也要立刻换上新探针（不要求调用方关心创建顺序）。
    this.sessionCommandsInstance = undefined
  }

  /**
   * K23（2026-11-12）· 决策动作后的**跨会话续跑投递**（回答 / 批准计划共用的唯一机制）。
   *
   * 顺序（每一步都不猜测）：
   * 1. 按 `taskId` 解析任务所属会话（`resolvedTaskSession`，与授权 / 验收 / 事件路由同一口径）；
   * 2. 任务已终态 → 只报事实（决策按既有幂等落账），不起轮；
   * 3. 目标会话 = 当前操作会话 → 交回页面就地补投（D5 既有路径），服务端**不投**（否则双投）；
   * 4. 目标会话已归档 → 不写只读会话，报 `session/archived` + 显式出路；
   * 5. 已有 pending / 已送达的同决策投递 → 返回既有事实（同决策重复操作不双投）；
   * 6. 否则把续跑文本投进目标会话的**持久输入队列**（`sessionInbox.submit`，先接纳后送达）。
   *
   * 续跑文本由**调用方从决策事实重建**（服务端内部口径）：本方法不接受客户端自由文本，
   * 因此没有第二条「往别的会话注入消息」的入口。
   *
   * 幂等（任务卡 §3.1 双层）：
   * - 第一层是领域幂等（回答 / 批准已落账时域层返回 alreadyResolved，不产生第二次领域效果）；
   * - 第二层是**队列身份键**：`inputId = decision-resume:<decisionKey>`，同决策永远命中同一行；
   *   只有在既有行为终态失败 / 取消时才追加 `#n` 重试行（失败行从未送达，重投不是双投）。
   */
  private decisionContinuationOf(input: {
    endpoint: string
    taskId: string
    /** 决策身份（幂等键）：`question:<questionId>` / `plan:<taskId>:v<approvedPlanVersion>`。 */
    decisionKey: string
    /** 续跑文本（由调用方从决策事实重建）。 */
    text: string
    actorSessionId: string
  }): DecisionContinuationView {
    const { endpoint, taskId } = input
    const base = { taskId, sessionId: null, sessionTitle: null } as const
    const store = this.storeOrUndefined()
    if (store === undefined) {
      return {
        ...base,
        status: 'unavailable',
        code: 'bus/store-unavailable',
        message: `${endpoint}: 组合里没有持久化真源，无法投递续跑（决策已记录）`,
      }
    }
    const taskSessionId = this.resolvedTaskSession(taskId)
    if (taskSessionId === null) {
      /**
       * 老任务兼容（与 `decisionSessionOf` / `publishForTask` 同一口径）：推断不出归属时，
       * 既有行为是回退**默认主题**。续跑只在「回退会话就是当前操作会话」时保持这条兼容
       * （返回 `current-session`，由页面就地补投；服务端不投，绝不往默认会话塞消息）；
       * 其它情况一律结构化「解析不到」，不猜测。
       */
      const fallback = ((): string | null => {
        try {
          return this.sessionIdForTopic()
        } catch {
          return null
        }
      })()
      if (fallback !== null && fallback === input.actorSessionId) {
        return {
          ...base,
          sessionId: fallback,
          sessionTitle: this.sessionCommands().titleOf(fallback),
          status: 'current-session',
          code: 'decision/current-session',
          message: '当前会话：按页面就地补投续跑（既有路径；该任务没有可解析的归属记录）',
        }
      }
      return {
        ...base,
        status: 'session-unresolved',
        code: 'decision/session-unresolved',
        message: '任务的会话归属解析不到（不猜测）：决策已记录，但没有可续跑的原会话',
      }
    }
    const sessionTitle = this.sessionCommands().titleOf(taskSessionId)
    const target = {
      taskId,
      sessionId: taskSessionId,
      sessionTitle,
    }
    const label = sessionTitle === null ? '原会话' : `原会话「${sessionTitle}」`
    // 目标会话就是当前操作会话：沿用页面就地补投（D5），服务端不投——绝不双投。
    if (taskSessionId === input.actorSessionId) {
      return {
        ...target,
        status: 'current-session',
        code: 'decision/current-session',
        message: '当前会话：按页面就地补投续跑（既有路径）',
      }
    }
    const task = getTaskRecord(store, taskId)
    if (task !== undefined && (task.status === 'COMPLETED' || task.status === 'FAILED' || task.status === 'CANCELLED')) {
      return {
        ...target,
        status: 'task-terminal',
        code: 'decision/task-terminal',
        message: `${endpoint}: 任务已终态（${task.status}），不续跑：决策已按既有幂等落账`,
      }
    }
    if (this.sessionCommands().isArchived(taskSessionId)) {
      return {
        ...target,
        status: 'archived',
        code: 'session/archived',
        message: `${label}已归档（只读）：决策已记录，但没有写入归档会话；用「解除归档并续跑」显式恢复后再续跑`,
      }
    }
    if (input.text.trim().length === 0) {
      return {
        ...target,
        status: 'unavailable',
        code: 'decision/empty-continuation',
        message: '没有可投递的续跑文本（决策已按既有幂等落账，模型不会被唤醒）',
      }
    }
    const inbox = this.sessionInboxSeam()
    if (inbox === undefined || inbox.hasRuntime() !== true) {
      return {
        ...target,
        status: 'unavailable',
        code: 'bus/runtime-unavailable',
        message: `${endpoint}: 组合里没有可用的轮执行器（输入队列未接入运行时），无法续跑（决策已记录）`,
      }
    }
    // 队列身份键：同决策永远同一前缀；已终态失败 / 取消的行才允许追加重试行。
    const baseInputId = `decision-resume:${input.decisionKey}`
    const rows = listRecentSessionInputs(store, taskSessionId, { limit: 200 })
      .filter((row) => row.inputId === baseInputId || row.inputId.startsWith(`${baseInputId}#`))
    const pendingRow = rows.find((row) => row.status === 'ADMITTED')
    if (pendingRow !== undefined) {
      return {
        ...target,
        status: 'queued',
        code: 'decision/continuation-queued',
        inputId: pendingRow.inputId,
        delivery: pendingRow.delivery,
        deduplicated: true,
        busy: this.agentRunningOf(taskSessionId),
        message: `${label}的队列里已有这条续跑输入（等待送达，不重复投递）`,
      }
    }
    const deliveredRow = rows.find((row) => row.status === 'DELIVERED')
    if (deliveredRow !== undefined) {
      return {
        ...target,
        status: 'delivered',
        code: 'decision/continuation-delivered',
        inputId: deliveredRow.inputId,
        delivery: deliveredRow.delivery,
        deduplicated: true,
        message: `${label}的这条续跑输入已经送达（不重复投递）`,
      }
    }
    const inputId = rows.length === 0 ? baseInputId : `${baseInputId}#${String(rows.length + 1)}`
    try {
      const submitted = inbox.submit({ sessionId: taskSessionId, inputId, text: input.text, delivery: 'STEER' })
      const busy = this.agentRunningOf(taskSessionId)
      return {
        ...target,
        status: 'queued',
        code: 'decision/continuation-queued',
        inputId: submitted.inputId,
        delivery: submitted.delivery,
        deduplicated: submitted.deduplicated,
        busy,
        message: busy
          ? `已进入${label}队列（原会话正忙：当前轮收尾后继续）`
          : `已在${label}续跑（回答 / 批准已进入它的输入队列）`,
      }
    } catch (error) {
      return {
        ...target,
        status: 'failed',
        code: 'inbox/submit-failed',
        message: `续跑输入没有被接纳（${error instanceof Error ? error.message : String(error)}）：决策已记录，可重试`,
      }
    }
  }

  /** 目标会话当前是否有一轮在跑（只用于把「已进入队列（忙碌）」说清楚；不参与判定）。 */
  private agentRunningOf(sessionId: string): boolean {
    try {
      const agent = this.bridge.agentOf(this.expose(sessionId)) as { status?: unknown } | undefined
      return agent !== undefined && agent.status === 'running'
    } catch {
      return false
    }
  }

  /**
   * `bus/command` 的主题解析：显式 sessionId 定向；缺省走既有默认主题。
   * 定向失败返回结构化回执（**不抛**，也不回退到默认会话）。
   */
  private commandTopicOf(directed: string | undefined): string | CommandReceipt {
    if (directed === undefined) return this.resolveTopic(undefined, 'bus/command')
    const parsed = parseTopic(topicOf(directed))
    if (!parsed.ok) {
      return { accepted: false, error: { code: 'bus/topic-invalid', message: `bus/command: ${parsed.error.message}` } }
    }
    if (!this.bridge.has(parsed.value)) {
      return {
        accepted: false,
        error: {
          code: 'bus/topic-unknown',
          message: `bus/command: 会话 ${directed} 的主题未暴露（会话不存在，或入口尚未登记它）`,
        },
      }
    }
    return parsed.value
  }


  /** `bus/sessionList({includeArchived?})`：会话元数据列表（含 web-default）。 */
  sessionList(includeArchived?: boolean): Promise<SessionListResponse> {
    return this.sessionCommands().sessionList(includeArchived)
  }

  /** `bus/sessionCreate({title?, options?})`：真正新建会话并立即暴露主题。 */
  sessionCreate(title?: string, options?: SessionCreateOptions): Promise<SessionCreateResponse> {
    return this.sessionCommands().sessionCreate(title, options)
  }

  /** `bus/sessionRename({sessionId, title})`。 */
  sessionRename(sessionId?: string, title?: string): SessionMutationResponse {
    return this.sessionCommands().sessionRename(sessionId, title)
  }

  /** `bus/sessionPin({sessionId, pinned})`。 */
  sessionPin(sessionId?: string, pinned?: boolean): SessionMutationResponse {
    return this.sessionCommands().sessionPin(sessionId, pinned)
  }

  /** `bus/sessionArchive({sessionId, archived})`：只改标记，不删记录。 */
  sessionArchive(sessionId?: string, archived?: boolean): Promise<SessionMutationResponse> {
    return this.sessionCommands().sessionArchive(sessionId, archived)
  }

  /** `bus/sessionSearch({query})`：复用 persistence FTS5。 */
  sessionSearch(query?: string): SessionSearchResponse {
    return this.sessionCommands().sessionSearch(query)
  }

  /**
   * `bus/inboxSubmit({sessionId, text, inputId?, delivery?})`：持久接纳一条普通消息。
   *
   * **回执只表示已接纳**（ADMITTED），不表示已送达模型；送达结果走队列读面 / 事件流。
   * 普通消息默认 STEER（下一个模型安全点注入）；显式 QUEUE = 本轮收尾后逐项推进。
   *
   * fail-closed：`/clear` `/compact` 是控制命令，**不得**作为普通消息入队（否则会发给模型）。
   * 直接调 API 的客户端收到结构化错误，提示改走 `bus/sessionClear` / `bus/sessionCompact`；
   * 网页正常路径已在前端拦截，这里是绕过前端时的兜底。
   */
  inboxSubmit(
    sessionId?: string,
    text?: string,
    inputId?: string,
    delivery?: InboxDelivery,
    knowledgeRefs?: readonly KnowledgeRef[],
    write?: InboxSubmitWriteInput
  ): InboxSubmitResponse {
    const endpoint = 'bus/inboxSubmit'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    const resolvedText = typeof text === 'string' ? text : ''
    if (resolvedText.trim().length === 0) throw invalidArgs(endpoint, 'text 必须是非空字符串')
    const control = parseSessionControlCommand(resolvedText)
    if (control !== undefined) {
      const useEndpoint = control === 'CLEAR' ? 'bus/sessionClear' : 'bus/sessionCompact'
      throw new RemoteError(
        'bus/control-command',
        `${endpoint}: ${resolvedText.trim()} 是控制命令，不会作为普通消息发给模型；请改用 ${useEndpoint}`,
        { endpoint, controlKind: control, useEndpoint },
      )
    }
    if (delivery !== undefined && delivery !== 'STEER' && delivery !== 'QUEUE') {
      throw invalidArgs(endpoint, 'delivery 必须是 STEER / QUEUE（可省略，默认 STEER）')
    }
    const resolvedInputId = optionalId(endpoint, inputId)
    const assembledRefs = knowledgeRefs === undefined ? { ok: true as const, refs: [] as KnowledgeRef[] } : assembleKnowledgeRefs(knowledgeRefs)
    if (!assembledRefs.ok) throw invalidArgs(endpoint, assembledRefs.error.message)
    const result = this.requireSessionInbox(endpoint).submit({
      sessionId: resolvedSession,
      inputId: resolvedInputId ?? `web-${randomUUID()}`,
      text: resolvedText,
      ...(delivery === undefined ? {} : { delivery }),
      ...(assembledRefs.refs.length === 0 ? {} : { knowledgeRefs: assembledRefs.refs }),
      ...(write === undefined ? {} : { write }),
    })
    return {
      inputId: result.inputId,
      sessionId: result.sessionId,
      status: result.status,
      delivery: result.delivery,
      deduplicated: result.deduplicated,
      merged: result.merged,
      ...(result.mergedInto === undefined ? {} : { mergedInto: result.mergedInto }),
    }
  }

  /** `bus/inboxCancel({inputId, reason?})`：只取消 ADMITTED；已送达 / 终态如实拒绝。 */
  inboxCancel(inputId?: string, reason?: string): InboxMutationResponse {
    const endpoint = 'bus/inboxCancel'
    const resolvedId = requireNonEmpty(endpoint, inputId, 'inputId')
    const resolvedReason = typeof reason === 'string' && reason.trim().length > 0 ? reason.trim() : undefined
    const result = this.requireSessionInbox(endpoint).cancel({ inputId: resolvedId, ...(resolvedReason === undefined ? {} : { reason: resolvedReason }) })
    return { ok: result.ok, input: result.input === null ? null : inboxView(result.input), ...(result.reason === undefined ? {} : { reason: result.reason }) }
  }

  /** `bus/inboxReclassify({inputId, delivery})`：STEER ↔ QUEUE（仅 ADMITTED 普通消息）。 */
  inboxReclassify(inputId?: string, delivery?: InboxDelivery): InboxMutationResponse {
    const endpoint = 'bus/inboxReclassify'
    const resolvedId = requireNonEmpty(endpoint, inputId, 'inputId')
    if (delivery !== 'STEER' && delivery !== 'QUEUE') throw invalidArgs(endpoint, 'delivery 必须是 STEER / QUEUE')
    const result = this.requireSessionInbox(endpoint).reclassify({ inputId: resolvedId, delivery })
    return { ok: result.ok, input: result.input === null ? null : inboxView(result.input), ...(result.reason === undefined ? {} : { reason: result.reason }) }
  }

  /** `bus/inboxList({sessionId, limit?, pendingOnly?})`：pending + 最近（新在前）。 */
  inboxList(sessionId?: string, limit?: number, pendingOnly?: boolean): InboxListResponse {
    const endpoint = 'bus/inboxList'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit <= 0)) {
      throw invalidArgs(endpoint, 'limit 必须是正整数（可省略）')
    }
    if (pendingOnly !== undefined && typeof pendingOnly !== 'boolean') {
      throw invalidArgs(endpoint, 'pendingOnly 必须是布尔值（可省略）')
    }
    const result = this.requireSessionInbox(endpoint).list({
      sessionId: resolvedSession,
      ...(limit === undefined ? {} : { limit }),
      ...(pendingOnly === undefined ? {} : { pendingOnly }),
    })
    return {
      generatedAt: result.generatedAt,
      pending: result.pending.map(inboxView),
      recent: result.recent.map(inboxView),
    }
  }

  /** `bus/sessionClear({sessionId, inputId?})`：接纳 clear（默认 QUEUE；历史保留）。 */
  sessionClear(sessionId?: string, inputId?: string): SessionControlResponse {
    const endpoint = 'bus/sessionClear'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    const resolvedId = optionalId(endpoint, inputId)
    const result = this.requireSessionContext(endpoint).clear({ sessionId: resolvedSession, ...(resolvedId === undefined ? {} : { inputId: resolvedId }) })
    return controlResponse(result)
  }

  /** `bus/sessionCompact({sessionId, inputId?})`：接纳 compact（默认 QUEUE；重复 pending 合并）。 */
  sessionCompact(sessionId?: string, inputId?: string): SessionControlResponse {
    const endpoint = 'bus/sessionCompact'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    const resolvedId = optionalId(endpoint, inputId)
    const result = this.requireSessionContext(endpoint).compact({ sessionId: resolvedSession, ...(resolvedId === undefined ? {} : { inputId: resolvedId }) })
    return controlResponse(result)
  }

  /**
   * `bus/sessionSideQuestion({sessionId, question})`：独立只读旁问。
   *
   * 不写会话历史 / Task / Run / claim；用量由服务写既有 `usage_ledger`（task_id=NULL、
   * extras.source='BTW'）。失败与拒绝都返回结构化 `{ok:false, code, message}`，不抛半截答案。
   */
  async sessionSideQuestion(sessionId?: string, question?: string): Promise<SessionSideQuestionResponse> {
    const endpoint = 'bus/sessionSideQuestion'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    const resolvedQuestion = requireNonEmpty(endpoint, question, 'question')
    return this.requireConversationCommands(endpoint).sideQuestion({ sessionId: resolvedSession, question: resolvedQuestion })
  }

  /** `bus/sessionUndo({sessionId})`：撤销最近一次纯对话输入；prompt 回输入器。 */
  async sessionUndo(sessionId?: string): Promise<SessionUndoResponse> {
    const endpoint = 'bus/sessionUndo'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    return this.requireConversationCommands(endpoint).undo({ sessionId: resolvedSession })
  }

  /** `bus/sessionRedo({sessionId})`：恢复最近一次 undo（发送新输入后失效）。 */
  async sessionRedo(sessionId?: string): Promise<SessionRedoResponse> {
    const endpoint = 'bus/sessionRedo'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    return this.requireConversationCommands(endpoint).redo({ sessionId: resolvedSession })
  }

  /** `bus/sessionContextStatus({sessionId})`：clear 边界 / 压缩检查点 / 崩溃残留读面。 */
  sessionContextStatus(sessionId?: string): SessionContextStatusResponse {
    const endpoint = 'bus/sessionContextStatus'
    const resolvedSession = requireNonEmpty(endpoint, sessionId, 'sessionId')
    const result = this.requireSessionContext(endpoint).status({ sessionId: resolvedSession })
    const store = this.storeOrUndefined()
    const record = result.checkpoint === null
      ? undefined
      : store?.listCompactionRecords(resolvedSession)
          .find((candidate) => candidate.summarySeq === result.checkpoint?.summarySeq)
    const failedCompact = store === undefined
      ? undefined
      : listRecentSessionInputs(store, resolvedSession, { limit: 20 }).find((row) => (
          row.kind === 'CONTROL' && row.controlKind === 'COMPACT' && row.status === 'FAILED'
        ))
    return {
      sessionId: result.sessionId,
      generatedAt: result.generatedAt,
      boundary: result.boundary,
      checkpoint: result.checkpoint === null
        ? null
        : {
            ...result.checkpoint,
            triggerSource: record?.triggerSource ?? null,
            inputHash: record?.inputHash ?? null,
            exportStatus: record?.status ?? null,
            exportError: record?.error ?? null,
          },
      pendingControls: result.pendingControls,
      unmatchedCompactionStart: result.unmatchedCompactionStart,
      lastFailure: failedCompact === undefined
        ? null
        : {
            inputId: failedCompact.inputId,
            at: failedCompact.deliveredAt ?? failedCompact.createdAt,
            error: failedCompact.error ?? '未知失败原因',
          },
    }
  }

  /** `bus/decisionCenter({sessionId?})`：七类决策的单一事实源（只读聚合）。 */
  decisionCenter(sessionId?: string): DecisionCenterResponse {
    const endpoint = 'bus/decisionCenter'
    const store = this.requireStore(endpoint)
    if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: sessionId 必须是非空字符串（可省略）`, { endpoint })
    }
    const declared = sessionId === undefined ? undefined : sessionId.trim()
    const memoryScope = this.decisionMemoryScope(declared, endpoint)
    return readDecisionCenter(store, {
      ...(declared === undefined ? {} : { sessionId: declared }),
      ...(memoryScope === undefined ? {} : { memoryScope }),
    })
  }

  /** `bus/protocol`：客户端开订阅前先问版本、默认主题与命令词表。 */
  protocol(): ProtocolInfo {
    const topics = this.bridge.list()
    return {
      schemaVersion: SCHEMA_VERSION,
      defaultTopic: topics[0] ?? '',
      topics: [...topics],
      retention: 'none',
      commands: [...PROTOCOL_COMMANDS],
    }
  }

  /** `bus/snapshot({topic})`：一元全量，不订阅。 */
  async snapshot(topic?: string): Promise<SnapshotFrame> {
    const resolved = this.resolveTopic(topic, 'bus/snapshot')
    await this.settle(sessionIdOf(resolved))
    return this.bridge.snapshot(resolved)
  }

  async *follow(topic?: string, signal?: AbortSignal): AsyncGenerator<FollowFrame> {
    const resolved = this.resolveTopic(topic, 'bus/follow')
    if (signal?.aborted) return
    const queue: FrameQueue = this.bridge.open(resolved)
    let stopped = false
    let stopWaiting: (() => void) | undefined
    const stop = (): void => {
      if (stopped) return
      stopped = true
      this.bridge.close(resolved, queue)
      stopWaiting?.()
    }
    try {
      signal?.addEventListener('abort', stop, { once: true })
      // 若同时被快照包含，客户端按 seq <= lastSeq 去重（apply-frame 的既有纪律）。
      const sessionId = sessionIdOf(resolved)
      if (sessionId !== undefined) {
        if (signal === undefined) await this.settle(sessionId)
        else {
          // 只结束这次订阅的等待。持久化仍独立完成，迟到的拒绝也有接收方。
          const cancelled = new Promise<void>(resolve => { stopWaiting = resolve })
          await Promise.race([this.settle(sessionId), cancelled])
          stopWaiting = undefined
        }
      }
      if (stopped) return
      yield this.bridge.snapshot(resolved)
      if (stopped) return
      for await (const frame of queue) {
        if (stopped) return
        yield frame
      }
    } finally {
      signal?.removeEventListener('abort', stop)
      // 取消时立即解除订阅，正常退出和异常路径也执行同一份清理。
      stop()
    }
  }

  async command(command?: ClientCommand): Promise<CommandReceipt> {
    const parsed = parseClientCommand(command)
    if (!parsed.ok) return { accepted: false, error: parsed.error }

    const key = parsed.value.command_id
    const payloadHash = sha256Hex(JSON.stringify({ type: parsed.value.type, payload: parsed.value.payload }))
    const conflict = (): CommandReceipt => ({
      accepted: false,
      error: {
        code: 'bus/command-conflict',
        message: `command_id ${key} 已用于另一条载荷（payload_hash 不一致）：拒绝静默复用旧回执；请换一个新的 command_id`,
      },
    })
    const prior = this.receipts.get(key)
    if (prior !== undefined) {
      if (prior.payloadHash !== payloadHash) return conflict()
      return { accepted: true, deduplicated: true, result: prior.result }
    }
    const receiptOf = (deduplicated: boolean, result: Record<string, unknown>): CommandReceipt => ({
      accepted: true,
      deduplicated,
      result,
    })

    // 重启后的第二道防线：库里有回执就直接返回（不解析命令语义、不投递）。
    const store = this.storeOrUndefined()
    if (store !== undefined) {
      const row = getClientCommandRecord(store, key)
      if (row !== undefined) {
        if (row.payloadHash === null) {
          // 旧行没有载荷哈希：无法核验「是不是同一条命令」。fail-closed，要求换新 id。
          return {
            accepted: false,
            error: {
              code: 'bus/command-conflict',
              message: `command_id ${key} 是升级前的旧回执（无 payload_hash，无法核验载荷）：拒绝复用；请换一个新的 command_id`,
            },
          }
        }
        if (row.payloadHash !== payloadHash) return conflict()
        const receipt = {
          accepted: true as const,
          deduplicated: true,
          result: parseStoredResult(row.result, key),
          payloadHash,
        }
        this.receipts.set(key, receipt)
        return receiptOf(true, receipt.result)
      }
    }

    const directed = directedSessionIdOf(parsed.value)
    const topic = this.commandTopicOf(directed)
    if (typeof topic !== 'string') return topic
    const sessionId = sessionIdOf(topic)
    /**
     * 归档会话只读（契约 §2.2 / §6）：可 follow 历史，但不接受新的**消息写入**。
     * 放在投递 / agent 查找之前：归档会话通常没有活 agent，先报「归档只读」比
     * `session-unavailable` 更能说明真实原因；打断（USER_INTERRUPT）不是写入，放行。
     */
    if (parsed.value.type === 'HUMAN_INPUT' && sessionId !== undefined) {
      if (this.sessionCommands().isLegacyArchive(sessionId)) {
        return {
          accepted: false,
          error: {
            code: 'session/archived',
            message: '该往期对话为只读历史记录，不能继续发送消息；请回到主对话继续聊',
          },
        }
      }
      if (this.sessionCommands().isArchived(sessionId)) {
        return {
          accepted: false,
          error: {
            code: 'session/archived',
            message: `会话 ${sessionId} 已归档：只读，先恢复会话再发送`,
          },
        }
      }
    }
    const agent = this.bridge.agentOf(topic)
    if (agent === undefined) {
      return { accepted: false, error: { code: 'bus/session-unavailable', message: `no live agent for ${topic}` } }
    }

    const isAssistant = sessionId !== undefined && this.sessionCommands().isAssistantOrigin(sessionId)

    // 安全点语义复用内核既有的 cancel（`/Ctrl+C` 同一条路径）：工具收到 abort signal 后
    // 收尾，turn/end 的 reason=aborted，runtime 在轮末补检查点。
    if (parsed.value.type === 'USER_INTERRUPT') {
      const running = agent.status === 'running'
      // 日常助手独立轻量通道不进任务系统，无 task claim。
      const claimGuard = isAssistant ? undefined : this.taskRuntime?.claimGuardForSession?.(sessionId ?? '')
      if (claimGuard !== undefined && claimGuard.ok === false) {
        return {
          accepted: false,
          error: { code: claimGuard.code, message: claimGuard.message },
        }
      }
      let result: Record<string, unknown>
      if (!running) {
        // 幂等回执：没有可打断的轮不是失败。
        result = {
          interrupted: false,
          reason: 'no-active-run',
          message: '当前没有运行中的任务（无活跃轮可打断）',
        }
      } else {
        try {
          // P2-5：保留已排队的消息给下一轮（打断的是「正在跑的」，不是「用户已经发出的」）。
          agent.cancel({ kind: 'user' }, { keepInbox: true })
        } catch (error) {
          return {
            accepted: false,
            error: { code: 'bus/interrupt-failed', message: error instanceof Error ? error.message : String(error) },
          }
        }
        result = { interrupted: true, reason: 'user', message: '已请求中断当前一轮：会在安全点收尾并保存断点' }
      }
      const receipt = { accepted: true as const, deduplicated: false, result, payloadHash }
      this.receipts.set(key, receipt)
      this.persistCommandReceipt(store, { key, type: parsed.value.type, result, payloadHash })
      return receiptOf(false, result)
    }

    /**
     * 方案 15 §15.4：`/clear` `/compact` 是**正式控制命令**，绝不作为普通提示词发给模型。
     * 即使前端漏了拦截，后端也在这里兜底（网页斜杠 → 同一 Session 服务；REPL 由
     * commands 注册表处理，语义相同）。
     */
    const control = parseSessionControlCommand(parsed.value.payload.text)
    if (control !== undefined) {
      if (parsed.value.payload.attachments !== undefined && parsed.value.payload.attachments.length > 0) {
        return {
          accepted: false,
          error: { code: 'bus/invalid-args', message: `${control === 'CLEAR' ? '/clear' : '/compact'} 不接受附件；请先移除附件再发送` },
        }
      }
      const contextSeam = this.sessionContextSeam()
      if (contextSeam === undefined) {
        return { accepted: false, error: { code: 'bus/runtime-unavailable', message: '组合里没有 sessionContext（缺少 session-context 行）' } }
      }
      const target = sessionId ?? String(agent.id)
      const result = control === 'CLEAR'
        ? contextSeam.clear({ sessionId: target, inputId: key })
        : contextSeam.compact({ sessionId: target, inputId: key })
      const reply = {
        accepted: true,
        inputId: result.inputId,
        sessionId: result.sessionId,
        controlKind: result.controlKind,
        status: result.status,
        deduplicated: result.deduplicated,
        merged: result.merged,
        ...(result.mergedInto === undefined ? {} : { mergedInto: result.mergedInto }),
        message: '已接纳：当前轮收尾后执行（空闲时立即执行）；历史仍保留',
      }
      const receipt = { accepted: true as const, deduplicated: result.deduplicated, result: reply, payloadHash }
      this.receipts.set(key, receipt)
      this.persistCommandReceipt(store, { key, type: parsed.value.type, result: reply, payloadHash })
      return receiptOf(result.deduplicated, reply)
    }

    const effectiveSessionId = sessionId ?? String(agent.id)
    const visionMode = await this.resolveSessionVisionMode(effectiveSessionId)
    const assembled = await assembleHumanInputBlocksWithReader(parsed.value.payload.attachments, {
      documentReader: this.documentReaderSeam(),
      visionMode,
    })
    if (!assembled.ok) return { accepted: false, error: assembled.error }
    const concurrentPrior = this.receipts.get(key)
    if (concurrentPrior !== undefined) {
      if (concurrentPrior.payloadHash !== payloadHash) return conflict()
      return receiptOf(true, concurrentPrior.result)
    }
    const target = parsed.value.payload.replyTo
    const replyQuoteBlock = target && resolveReplyQuote(agent.session, target)
    if (target && (!replyQuoteBlock || (!isAssistant && this.taskRuntime !== undefined))) {
      return { accepted: false, error: { code: 'bus/invalid-args', message: '无法引用这条消息，请取消引用后重试' } }
    }
    const fileContextBlock = (assembled.fileContextBlock?.length ?? 0) > 0 ? assembled.fileContextBlock : undefined
    /**
     * K1：`@` 知识库引用。形状已在 envelope 解析时校验过（≤8）；这里只透传给队列 / 直达路径，
     * 并在命令回执里留痕（重启后仍可回答「这条消息引用了哪几段」）。
     */
    const knowledgeRefs = parsed.value.payload.knowledgeRefs
    const targetHumanSessionId = sessionId ?? String(agent.id)
    if (parsed.value.payload.originDeviceId !== undefined) {
      this.taskRuntime?.noteHumanInputOrigin?.(targetHumanSessionId, {
        deviceId: parsed.value.payload.originDeviceId,
        channel: parsed.value.payload.originChannel ?? 'web',
      })
    }

    /**
     * 方案 15 §15.3：普通消息走**持久接纳 → 投递**（STEER 安全点 / QUEUE 轮末）。
     * 旧路径（直接 runTurn / followup）保留给没有 inbox 的组合（绞杀者）。
     */
    const inboxSeam = this.sessionInboxSeam()
    if (inboxSeam !== undefined && inboxSeam.hasRuntime() === true) {
      try {
        const submitted = inboxSeam.submit({
          sessionId: sessionId ?? String(agent.id),
          inputId: key,
          commandId: key,
          ...(isAssistant ? { delivery: 'QUEUE' as const } : {}),
          text: parsed.value.payload.text,
          ...(assembled.blocks.length === 0 ? {} : { images: assembled.blocks }),
          ...(fileContextBlock === undefined ? {} : { fileContextBlock }),
          ...(replyQuoteBlock === undefined ? {} : { replyQuoteBlock }),
          ...(knowledgeRefs === undefined || knowledgeRefs.length === 0 ? {} : { knowledgeRefs }),
        })
        const reply = {
          accepted: true,
          inputId: submitted.inputId,
          sessionId: submitted.sessionId,
          status: submitted.status,
          delivery: submitted.delivery,
          deduplicated: submitted.deduplicated,
          merged: submitted.merged,
          ...(submitted.mergedInto === undefined ? {} : { mergedInto: submitted.mergedInto }),
          ...(knowledgeRefs === undefined || knowledgeRefs.length === 0 ? {} : { knowledgeRefs: knowledgeRefs.length }),
        }
        const receipt = { accepted: true as const, deduplicated: submitted.deduplicated, result: reply, payloadHash }
        this.receipts.set(key, receipt)
        this.persistCommandReceipt(store, { key, type: parsed.value.type, result: reply, payloadHash })
        return receiptOf(submitted.deduplicated, reply)
      } catch (error) {
        // 接纳失败不写回执：客户端可换新 command_id 重试；绝不静默退回直发模型。
        return {
          accepted: false,
          error: { code: 'bus/submit-failed', message: error instanceof Error ? error.message : String(error) },
        }
      }
    }

    try {
      // 先登记因果再投递：user/message 落日志时据此填 causation_id。
      this.bridge.expectCause(topic, key)
      const legacyText = appendKnowledgeRefFooter(parsed.value.payload.text, knowledgeRefs)
      if (this.taskRuntime !== undefined && !isAssistant) {
        const turnOptions = assembled.blocks.length > 0 || fileContextBlock !== undefined
          ? {
              ...(assembled.blocks.length === 0 ? {} : { images: assembled.blocks }),
              ...(fileContextBlock === undefined ? {} : { fileContextBlock }),
            }
          : undefined
        void this.taskRuntime.runTurn(
          agent,
          legacyText,
          turnOptions,
        ).then(
          () => {
            /**
             * #15：正常返回也要撤回未消费的 cause。若 `user/message` 已发出，对应 cause
             * 已被 bridge 消费，这里就是安全空操作；若 `runTurn` 在发消息前提前返回
             * `blocked` / `skipped`，则精准撤回旧登记，下一条消息不会背它的 causation_id。
             */
            this.bridge.forgetCause(topic, key)
          },
          (error: unknown) => {
            /**
             * #15：异步 runTurn 在消息真正入日志前失败时，`expectCause` 登记的 command_id
             * 还没被 `user/message` 消费。只打 stderr 会让下一条无关消息错认因果；
             * 按 commandId 精确撤回本次登记（bridge 只删第一个匹配项，不影响其他已入队 / 新登记）。
             */
            this.bridge.forgetCause(topic, key)
            process.stderr.write(`[event-bus] 任务轮失败：${error instanceof Error ? error.message : String(error)}\n`)
          },
        )
      } else {
        agent.followup(buildHumanInputMessage(legacyText, assembled.blocks, fileContextBlock, replyQuoteBlock))
      }
    } catch (error) {
      // 投递失败：撤回脏因果 id，命令可重试（不写回执）。
      this.bridge.forgetCause(topic, key)
      return {
        accepted: false,
        error: { code: 'bus/submit-failed', message: error instanceof Error ? error.message : String(error) },
      }
    }
    const receipt = {
      accepted: true as const,
      deduplicated: false,
      result: { accepted: true, deduplicated: false },
      payloadHash,
    }
    this.receipts.set(key, receipt)
    this.persistCommandReceipt(store, { key, type: parsed.value.type, result: receipt.result, payloadHash })
    return receiptOf(false, receipt.result)
  }

  /**
   * 命令回执落库（重启后的第二道幂等防线）。
   *
   * 事务边界：client_commands 是独立表（不属于 task-domain 事务），成功受理后同步直写。
   * 写失败**不把已受理的命令报成失败**（可用性优先）：进程内 receipts 仍挡重试，
   * 但重启窗口内同 id 可能重复投递——如实报告该窗口，不在此处伪造成功。
   */
  private persistCommandReceipt(
    store: EngineStore | undefined,
    input: { key: string; type: ClientCommand['type']; result: Record<string, unknown>; payloadHash: string },
  ): void {
    if (store === undefined) return
    try {
      insertClientCommandRecord(store, {
        commandId: input.key,
        type: input.type,
        status: 'OK',
        result: JSON.stringify(input.result),
        payloadHash: input.payloadHash,
        createdAt: Date.now(),
      })
    } catch {
      // fail-soft：见上。具体原因可通过 verbose 诊断观察（表写失败通常是磁盘问题）。
    }
  }

  async page(topic?: string, afterSeq?: number, limit?: number): Promise<PageResponse> {
    const resolved = this.resolveTopic(topic, 'bus/page')
    if (afterSeq !== undefined && (!Number.isInteger(afterSeq) || afterSeq < -1)) {
      throw new RemoteError('bus/invalid-args', 'bus/page: afterSeq 必须是 ≥ -1 的整数（-1 = 从第一条之前读）', {
        endpoint: 'bus/page',
      })
    }
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw new RemoteError('bus/invalid-args', 'bus/page: limit 必须是正整数', { endpoint: 'bus/page' })
    }
    const store = this.requireStore('bus/page')
    const sessionId = sessionIdOf(resolved)
    if (sessionId === undefined) {
      throw new RemoteError('bus/topic-invalid', `bus/page: topic ${JSON.stringify(resolved)} 不是会话主题`, {
        endpoint: 'bus/page',
      })
    }
    const from = afterSeq ?? -1
    const size = Math.min(limit ?? 200, 1000)
    await this.settle(sessionId)
    const events = store.readEvents(sessionId, from + 1, size).map((event) => this.bridge.envelopeOf(resolved, event))
    return {
      events,
      cursor: events.at(-1)?.event_seq ?? Math.max(from, 0),
      hasMore: events.length === size,
    }
  }


  /**
   * 终端实时帧：按 `terminalChunkChars` 切 stdout / stderr 两流（各自 chunk_seq 从 1 起），
   * 交给桥接层的有界队列 best-effort 广播。没有 follower / 没有 event-bus 组合时静默跳过。
   */
  publishTerminal(sessionId: string, input: TerminalPublishInput): void {
    const topic = topicOf(sessionId)
    if (!this.bridge.hasFollowers(topic)) return
    const frames: Array<{
      callId: string
      taskId: string | null
      stream: 'stdout' | 'stderr'
      chunkSeq: number
      text: string
      truncated: boolean
      rawLogPath: string | null
      time?: number
    }> = []
    for (const [stream, text] of [['stdout', input.stdout], ['stderr', input.stderr]] as const) {
      let seq = 0
      for (let offset = 0; offset < text.length; offset += this.terminalChunkChars) {
        seq += 1
        frames.push({
          callId: input.callId,
          taskId: input.taskId ?? null,
          stream,
          chunkSeq: seq,
          text: text.slice(offset, offset + this.terminalChunkChars),
          truncated: input.truncated,
          rawLogPath: input.rawLogPath,
          ...(input.time === undefined ? {} : { time: input.time }),
        })
      }
    }
    this.bridge.enqueueTerminal(topic, frames)
  }

  publishTaskState(
    sessionId: string,
    payload: { task_id: string; from: string; to: string; reason: string; task_version: number },
  ): void {
    this.bridge.publishTaskState(topicOf(sessionId), payload)
  }

  publishBusinessEvent(sessionId: string, type: string, payload: Record<string, unknown>): boolean {
    return this.bridge.publishBusiness(topicOf(sessionId), type, payload)
  }

  /**
   * P1-1：没有会话参数的数据面命令（场景 / 记忆）把业务事件发到**默认主题**。
   *
   * 单用户本地部署只有一条会话主题；没有主题（纯传输夹具）时静默跳过——事件是旁路，
   * 不影响命令本身的回执（域层事实已经落库）。
   */
  private publishOnDefaultTopic(type: string, payload: Record<string, unknown>): boolean {
    const topic = this.bridge.defaultTopic()
    if (topic === undefined) return false
    return this.bridge.publishBusiness(topic, type, payload)
  }

  /** 熔断标记：下一次 TURN_DONE 的 finish_reason 记为 circuit_break。 */
  noteCircuitBreak(sessionId: string): void {
    this.bridge.noteCircuitBreak(topicOf(sessionId))
  }

  /** 业务事件广播计数（诊断 / 测试断言）。 */
  businessStats(): Readonly<{ published: number; invalidPayload: number; noSession: number; appendFailed: number }> {
    return this.bridge.businessStats()
  }

  /** 会话 id → 主题（入口与测试都走这一个换算）。 */
  topicOfSession(sessionId: string): string {
    return topicOf(sessionId)
  }


  board(limit?: number): BoardResponse {
    const store = this.requireStore('bus/board')
    const listLimit = limit === undefined || !Number.isInteger(limit) || limit <= 0 || limit > 500
      ? BOARD_LIST_LIMIT
      : limit
    const tasks = listTaskRecords(store, listLimit)
    const questions = listQuestionRecords(store, { status: 'OPEN', limit: 500 })
    const usageByTask = new Map(tasks.map((task) => [task.id, sumUsageByTaskRecord(store, task.id)]))
    // F1：任务列表可能被截断；OPEN 问题关联的旧任务只读补查，保证问题卡带真实 taskVersion。
    const listedTaskIds = new Set(tasks.map((task) => task.id))
    const relatedTasks = [...new Set(questions.map((question) => question.taskId))]
      .filter((taskId) => !listedTaskIds.has(taskId))
      .map((taskId) => getTaskRecord(store, taskId))
      .filter((task) => task !== undefined)
    const memoryScope = this.decisionMemoryScope(undefined, 'bus/board')
    return buildBoard({
      tasks,
      relatedTasks,
      questions,
      usageByTask,
      now: Date.now(),
      listLimit,
      decisionCenter: readDecisionCenter(store, {
        ...(memoryScope === undefined ? {} : { memoryScope }),
      }),
    })
  }

  /** `bus/taskDetail(taskId)`：抽屉全量证据（任务不存在 → 结构化错误）。 */
  taskDetail(taskId?: string): TaskDetailResponse {
    const store = this.requireStore('bus/taskDetail')
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', 'bus/taskDetail: taskId 必须是非空字符串', { endpoint: 'bus/taskDetail' })
    }
    const task = getTaskRecord(store, taskId)
    if (task === undefined) {
      throw new RemoteError('bus/task-not-found', `bus/taskDetail: 任务不存在 ${taskId}`, {
        endpoint: 'bus/taskDetail',
        taskId,
      })
    }
    const detail = buildTaskDetail({
      task,
      steps: listStepRecords(store, taskId),
      runs: listRunRecords(store, { taskId }),
      verifierResults: listVerifierResultRecords(store, { taskId }),
      degradations: listDegradationLogRecords(store, { taskId }),
      usageTotals: sumUsageByTaskRecord(store, taskId),
      // 排障要「最新优先」：先按 started_at 倒序取最新 200 行，再 reverse 回时间正序
      // （展示仍是时间线，但窗口保证包含最新执行；否则长任务抽屉会看不到刚跑的命令）。
      audits: listAuditRecords(store, { taskId, limit: TASK_DETAIL_AUDIT_LIMIT, order: 'desc' }).reverse(),
      questions: listQuestionRecords(store, { taskId }),
      checkpoints: listCheckpointRecords(store, { taskId }),
      now: Date.now(),
    })
    const activeRunRoute = this.activeRunRouteOfTask(taskId)
    return activeRunRoute === undefined ? detail : { ...detail, activeRunRoute }
  }

  private activeRunRouteOfTask(taskId: string): ActiveRunRouteView | undefined {
    const runtime = this.taskRuntime
    if (runtime?.activeRunRouteOfTask === undefined) return undefined
    try {
      return runtime.activeRunRouteOfTask(taskId) ?? undefined
    } catch {
      return undefined
    }
  }

  taskPage(taskId?: string): TaskPageResponse {
    const store = this.requireStore('bus/taskPage')
    const result = readTaskPage({ store, ...(taskId === undefined ? {} : { taskId }) })
    if (result.ok) {
      const activeRunRoute = this.activeRunRouteOfTask(result.page.taskId)
      return activeRunRoute === undefined ? result.page : { ...result.page, activeRunRoute }
    }
    if (result.code === 'bus/task-not-found') {
      throw new RemoteError('bus/task-not-found', result.message, {
        endpoint: 'bus/taskPage',
        taskId: result.taskId ?? String(taskId ?? ''),
      })
    }
    throw new RemoteError('bus/invalid-args', result.message, { endpoint: 'bus/taskPage' })
  }

  /**
   * `bus/taskClaim(taskId, actorSessionId, commandId?, expectedTaskVersion?)`：
   * 跨 Session 显式认领一个空闲任务（MANUAL）。后续该 Session 的 runTurn 建带 claim 的新 Run。
   */
  taskClaim(taskId?: string, actorSessionId?: string, commandId?: string, expectedTaskVersion?: number, topic?: string): Record<string, unknown> {
    const endpoint = 'bus/taskClaim'
    const store = this.requireStore(endpoint)
    const id = typeof taskId === 'string' ? taskId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    if (expectedTaskVersion !== undefined && (!Number.isInteger(expectedTaskVersion) || expectedTaskVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数`, { endpoint })
    }
    const runtime = this.runtimeOf(endpoint)
    if (runtime.claimTask === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持认领`, { endpoint })
    }
    const receipt = this.decisionCommandReceipt(endpoint, commandId, { taskId: id, actorSessionId: actor, expectedTaskVersion }, () => {
      try {
        const result = runtime.claimTask!({
          taskId: id,
          sessionId: actor,
          ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
        })
        return { ok: true, ...result }
      } catch (error) {
        throw this.claimRemoteError(endpoint, error, id)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /** `bus/taskRelease(claimId, actorSessionId, expectedClaimVersion?, commandId?)`：只有 holder / INTERNAL 可释放。 */
  taskRelease(claimId?: string, actorSessionId?: string, expectedClaimVersion?: number, commandId?: string, topic?: string): Record<string, unknown> {
    const endpoint = 'bus/taskRelease'
    const id = typeof claimId === 'string' ? claimId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: claimId 必须是非空字符串`, { endpoint })
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    if (!Number.isInteger(expectedClaimVersion) || (expectedClaimVersion as number) < 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedClaimVersion 必须是非负整数`, { endpoint })
    }
    const runtime = this.runtimeOf(endpoint)
    if (runtime.releaseClaim === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持释放`, { endpoint })
    }
    const receipt = this.decisionCommandReceipt(endpoint, commandId, { claimId: id, actorSessionId: actor, expectedClaimVersion }, () => {
      try {
        return { ok: true, claim: runtime.releaseClaim!({ claimId: id, sessionId: actor, expectedVersion: expectedClaimVersion }) }
      } catch (error) {
        throw this.claimRemoteError(endpoint, error, undefined)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /** `bus/taskReconcile(claimId, actorSessionId, decision, evidence, expectedClaimVersion?, commandId?)`。 */
  taskReconcile(
    claimId?: string,
    actorSessionId?: string,
    decision?: string,
    evidence?: Record<string, unknown>,
    expectedClaimVersion?: number,
    commandId?: string,
    topic?: string
  ): Record<string, unknown> {
    const endpoint = 'bus/taskReconcile'
    const id = typeof claimId === 'string' ? claimId.trim() : ''
    const normalized = decision === 'RESUME' || decision === 'RELEASE' ? decision : undefined
    if (id.length === 0 || normalized === undefined) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 需要 claimId 与 decision=RESUME|RELEASE`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    if (!Number.isInteger(expectedClaimVersion) || (expectedClaimVersion as number) < 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedClaimVersion 必须是非负整数`, { endpoint })
    }
    if (evidence !== undefined && (typeof evidence !== 'object' || evidence === null || Array.isArray(evidence))) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: evidence 必须是对象`, { endpoint })
    }
    const runtime = this.runtimeOf(endpoint)
    if (runtime.reconcileClaim === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持对账`, { endpoint })
    }
    const receipt = this.decisionCommandReceipt(endpoint, commandId, { claimId: id, actorSessionId: actor, decision: normalized, evidence, expectedClaimVersion }, () => {
      try {
        return {
          ok: true,
          claim: runtime.reconcileClaim!({
            claimId: id,
            sessionId: actor,
            decision: normalized,
            ...(evidence === undefined ? {} : { evidence }),
            ...(expectedClaimVersion === undefined ? {} : { expectedVersion: expectedClaimVersion }),
          }),
        }
      } catch (error) {
        throw this.claimRemoteError(endpoint, error, undefined)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  taskExecutionReconcile(input?: {
    targetId?: string
    outcome?: string
    note?: string
    actorSessionId?: string
    topic?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/taskExecutionReconcile'
    if (!isPlainRecord(input)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const targetId = typeof input.targetId === 'string' ? input.targetId.trim() : ''
    if (targetId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: targetId 必须是非空字符串`, { endpoint })
    }
    if (input.outcome !== 'succeeded' && input.outcome !== 'failed') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: outcome 只能是 succeeded | failed`, { endpoint })
    }
    const note = typeof input.note === 'string' ? input.note.trim() : ''
    const actor = this.requireActorSession(endpoint, input.actorSessionId)
    this.assertActorTopic(endpoint, actor, input.topic)
    const runtime = this.runtimeOf(endpoint)
    if (runtime.executionReconcile === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持执行记录对账`, { endpoint })
    }
    try {
      const result = runtime.executionReconcile({
        sessionId: actor,
        targetId,
        outcome: input.outcome,
        ...(note.length === 0 ? {} : { note }),
      })
      return { ok: true, ...result }
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === 'string'
        ? String((error as { code: string }).code)
        : 'bus/reconcile-failed'
      return {
        ok: false,
        error: { code, message: error instanceof Error ? error.message : String(error) },
      }
    }
  }

  /** `bus/taskClaimList(filter?)`：全局只读 occupancy / 历史（不做 Session 写权限检查）。 */
  taskClaimList(filter?: { taskId?: string; sessionId?: string; status?: string | readonly string[]; limit?: number }): { claims: Array<Record<string, unknown>> } {
    const endpoint = 'bus/taskClaimList'
    const runtime = this.runtimeOf(endpoint)
    if (runtime.claimList === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持认领列表`, { endpoint })
    }
    const limit = filter?.limit
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0 || limit > 200)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: limit 必须是 1..200 的整数`, { endpoint })
    }
    return { claims: runtime.claimList(filter ?? {}) }
  }

  private assertTaskWriteActor(
    endpoint: string,
    taskId: string,
    actorSessionId: string | undefined,
    options: { allowUnclaimed?: boolean; topic?: string } = {},
  ): string {
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, options.topic)
    const store = this.requireStore(endpoint)
    try {
      new TaskDomain(store).authorizeClaim({
        taskId,
        actorSessionId: actor,
        intent: 'write',
        ...(options.allowUnclaimed === true ? { allowUnclaimed: true } : {}),
      })
    } catch (error) {
      if (isClaimError(error)) {
        throw new RemoteError(error.code, `${endpoint}: ${error.message}`, { endpoint, ...error.details })
      }
      throw error
    }
    return actor
  }

  /** WS server topic ↔ body actor 一致性；一次性 RPC 不传 topic（无 WS 主题可校验）。 */
  private assertActorTopic(endpoint: string, actorSessionId: string, topic: string | undefined): void {
    if (topic === undefined || topic.trim().length === 0) return
    const parsed = parseTopic(topic)
    if (!parsed.ok) {
      throw new RemoteError('bus/topic-invalid', `${endpoint}: ${parsed.error.message}`, { endpoint })
    }
    if (!this.bridge.has(parsed.value)) {
      throw new RemoteError('bus/topic-unknown', `${endpoint}: topic ${topic} 未暴露`, { endpoint })
    }
    const topicSession = sessionIdOf(parsed.value)
    if (topicSession === undefined || topicSession !== actorSessionId) {
      throw new RemoteError(
        'task/actor-session-mismatch',
        `${endpoint}: WS topic 指向 Session ${topicSession ?? '（非会话主题）'}，与 body actorSessionId=${actorSessionId} 不一致：拒绝写入`,
        { endpoint, actorSessionId, topicSessionId: topicSession ?? '' },
      )
    }
  }

  private requireActorSession(endpoint: string, actorSessionId: string | undefined): string {
    const actor = typeof actorSessionId === 'string' ? actorSessionId.trim() : ''
    if (actor.length === 0 || actor.length > 256) {
      throw new RemoteError('task/actor-session-required', `${endpoint}: 必须显式声明 actorSessionId`, { endpoint })
    }
    const store = this.storeOrUndefined()
    if (store === undefined) {
      throw new RemoteError('task/actor-session-required', `${endpoint}: 当前组合没有持久化真源，无法验证 actorSessionId`, {
        endpoint,
        actorSessionId: actor,
      })
    }
    if (!store.hasSession(actor) || store.isInternalSession(actor)) {
      throw new RemoteError('task/actor-session-required', `${endpoint}: actorSessionId ${actor} 不是已存在的 Session`, {
        endpoint,
        actorSessionId: actor,
      })
    }
    if (this.sessionCommands().isArchived(actor)) {
      throw new RemoteError('session/archived', `${endpoint}: 会话 ${actor} 已归档`, { endpoint, sessionId: actor })
    }
    return actor
  }

  private claimRemoteError(endpoint: string, error: unknown, taskId: string | undefined): RemoteError {
    if (error instanceof RemoteError) return error
    if (isClaimError(error)) {
      return new RemoteError(error.code, `${endpoint}: ${error.message}`, {
        endpoint,
        ...(taskId === undefined ? {} : { taskId }),
        ...error.details,
      })
    }
    const code = typeof (error as { code?: unknown }).code === 'string'
      ? (String((error as { code: string }).code) as never)
      : ('bus/internal-error' as const)
    return new RemoteError(code, error instanceof Error ? error.message : String(error), {
      endpoint,
      ...(taskId === undefined ? {} : { taskId }),
    })
  }

  taskFiles(taskId?: string, cursor?: string, limit?: number): TaskFilesResponse {
    const store = this.requireStore('bus/taskFiles')
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', 'bus/taskFiles: taskId 必须是非空字符串', { endpoint: 'bus/taskFiles' })
    }
    const service = createTaskFilesService({ store })
    try {
      return service.taskFiles({
        taskId,
        ...(cursor === undefined ? {} : { cursor }),
        ...(limit === undefined ? {} : { limit }),
      })
    } catch (error) {
      if (error instanceof TaskFilesError) {
        if (error.code === 'bus/task-not-found') {
          throw new RemoteError('bus/task-not-found', error.message, {
            endpoint: 'bus/taskFiles',
            taskId,
          })
        }
        throw new RemoteError('bus/invalid-args', error.message, { endpoint: 'bus/taskFiles' })
      }
      throw error
    }
  }

  /**
   * `bus/fileRead(taskId, path, maxBytes?)`：任务工作区内的只读文本/图片/二进制预读。
   *
   * 路径双边界与敏感文件拒绝在 `readWorkspaceFile` 里；越界/敏感/不存在都是
   * **结构化 `{kind:'error'}`**（不是远程异常），前端据此显示「不可预览」。
   */
  fileRead(taskId?: string, path?: string, maxBytes?: number): FileReadResponse {
    const store = this.requireStore('bus/fileRead')
    const service = createTaskFilesService({ store })
    return service.fileRead({
      taskId: taskId ?? '',
      path: path ?? '',
      ...(maxBytes === undefined ? {} : { maxBytes }),
    })
  }

  /**
   * `bus/basicWorkInspect({sessionId, path})`：表单提交前的**真实存在性 / 可读性检查**（U1）。
   *
   * 只读：不建任务、不落审计、不写文件；工作区解析复用运行时的 `executionScope`
   * （与写入同一实现）。路径 / 工作区问题返回 `unresolvable`（人话原因），前端据此
   * 阻止提交并说明下一步，而不再拿「当前任务文件列表为空」冒充「文件不存在」。
   */
  basicWorkInspect(sessionId?: string, path?: string): BasicWorkInspectResponse {
    const endpoint = 'bus/basicWorkInspect'
    const resolvedPath = typeof path === 'string' ? path.trim() : ''
    if (resolvedPath.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: path 必须是非空字符串`, { endpoint })
    }
    const explicitSession = typeof sessionId === 'string' && sessionId.trim().length > 0
      ? sessionId.trim()
      : undefined
    const resolvedSession = explicitSession ?? this.sessionIdForTopic(endpoint)
    const runtime = this.taskRuntime
    if (runtime?.inspectWorkspaceRoot === undefined) return INSPECT_WORKSPACE_UNAVAILABLE
    let resolved: InspectWorkspaceResolution
    try {
      resolved = runtime.inspectWorkspaceRoot(resolvedSession)
    } catch (error) {
      return {
        kind: 'unresolvable',
        code: 'workspace-unavailable',
        message: `目标工作区解析失败：${errorText(error)}`,
      }
    }
    if (!resolved.ok) return { kind: 'unresolvable', code: resolved.code, message: resolved.message }
    return inspectPinnedTarget(resolved.root, resolvedPath)
  }

  /**
   * `bus/basicWorkSnapshotRead({taskId, writeInputId?, path?})`：**大文件覆盖的写前快照**只读读取（U9）。
   *
   * 写入面在 `write_task_file` 覆盖分支（版本校验通过后）把 >12k 的旧文存成任务侧证据，
   * 工具结果只留指针（`before_snapshot`）；这里按需读回全文给前端做行级对照。
   *
   * 鉴权：作为 `bus/*` 远程方法注册，继承 connection 的 owner cookie fence（`/api/bus/*`
   * 同一围栏，与 `bus/fileRead` 同模式）；**归属校验**在 SQL 谓词（`task_id` + `input_id` /
   * `path`）——跨任务读别人的快照直接查不到（结构化 `not_found`）。
   *
   * 上限口径：快照采集上限 = 写入层旧文读取上限 64KB（超出部分从未进入证据，
   * `truncated=true` 如实返回），因此这里不分页；内容不变量 = 被覆盖那一版文件的 sha。
   */
  basicWorkSnapshotRead(input?: {
    taskId?: string
    writeInputId?: string
    path?: string
  }): BasicWorkSnapshotReadResponse {
    const endpoint = 'bus/basicWorkSnapshotRead'
    const store = this.requireStore(endpoint)
    if (!isPlainRecord(input)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    try {
      return readBasicWorkSnapshot(store, {
        taskId: String(input.taskId ?? ''),
        ...(input.writeInputId === undefined ? {} : { writeInputId: String(input.writeInputId) }),
        ...(input.path === undefined ? {} : { path: String(input.path) }),
      })
    } catch (error) {
      if (error instanceof BasicWorkSnapshotError) {
        throw new RemoteError(error.code, `${endpoint}: ${error.message}`, { endpoint })
      }
      throw error
    }
  }

  taskEvidenceGet(input?: {
    ref?: string
    taskId?: string
    cursor?: string
    limit?: number
  }): TaskEvidenceView {
    const endpoint = 'bus/taskEvidenceGet'
    const store = this.requireStore(endpoint)
    if (!isPlainRecord(input)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    try {
      return readTaskEvidence({
        store,
        ref: String(input.ref ?? ''),
        ...(input.taskId === undefined ? {} : { taskId: input.taskId }),
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
      })
    } catch (error) {
      if (error instanceof TaskEvidenceError) {
        throw new RemoteError('bus/invalid-args', `${endpoint}: ${error.message}`, { endpoint })
      }
      throw error
    }
  }


  /**
   * `bus/evidenceConflictCreate({request: {taskId, claim, sourceRefs, differences, decisionImpact,
   * recommendedAction?, runId?, expectedTaskVersion?, commandId?, sessionId?}})`：写。
   *
   * 走**既有领域命令** `evidence.conflict.create`（不新增权限面）：actor 必填、命令幂等
   * 由 `commandId`（`client_commands` 回执）保证；冲突只落事实，状态恒 OPEN——不自动选边。
   */
  evidenceConflictCreate(request?: {
    taskId?: string
    claim?: string
    sourceRefs?: string[]
    differences?: string[]
    decisionImpact?: string
    recommendedAction?: string
    runId?: string
    expectedTaskVersion?: number
    commandId?: string
    sessionId?: string
  }): { conflictId: string; taskId: string; status: string; reused: boolean; createdAt: number } {
    const endpoint = 'bus/evidenceConflictCreate'
    const store = this.requireStore(endpoint)
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const taskId = typeof request.taskId === 'string' ? request.taskId.trim() : ''
    if (taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request.sessionId)
    this.assertTaskWriteActor(endpoint, taskId, actor, { allowUnclaimed: true })
    const claim = typeof request.claim === 'string' ? request.claim.trim() : ''
    const decisionImpact = typeof request.decisionImpact === 'string' ? request.decisionImpact.trim() : ''
    const sourceRefs = Array.isArray(request.sourceRefs) ? request.sourceRefs.map(String) : []
    const differences = Array.isArray(request.differences) ? request.differences.map(String) : []
    if (claim.length === 0 || decisionImpact.length === 0 || sourceRefs.length === 0) {
      throw new RemoteError(
        'bus/invalid-args',
        `${endpoint}: claim / decisionImpact / 至少一个 sourceRefs 必填`,
        { endpoint },
      )
    }
    const run = (): { conflictId: string; taskId: string; status: string; reused: boolean; createdAt: number } => {
      const result = this.domainOf(store).createEvidenceConflict({
        taskId,
        expectedTaskVersion: request.expectedTaskVersion ?? 0,
        ...(typeof request.runId === 'string' && request.runId.length > 0 ? { runId: request.runId } : {}),
        claim,
        sourceRefs,
        differences,
        decisionImpact,
        ...(typeof request.recommendedAction === 'string' && request.recommendedAction.trim().length > 0
          ? { recommendedAction: request.recommendedAction.trim() }
          : {}),
        reuseOpen: true,
      })
      if (!result.ok) {
        throw new RemoteError('bus/evidence-rejected', `${endpoint}: ${result.error.message}`, {
          endpoint,
          code: result.error.code,
        })
      }
      return {
        conflictId: String(result.result.conflictId),
        taskId,
        status: String(result.result.status),
        reused: result.result.reused === true,
        createdAt: Number(result.result.createdAt),
      }
    }
    return this.decisionCommand(endpoint, request.commandId, { taskId, claim, sourceRefs, differences, decisionImpact }, run)
  }

  /**
   * `bus/evidenceConflictResolve({request: {taskId, conflictId, status, resolutionRef, commandId?, sessionId?}})`：写。
   *
   * 单次解决语义：只允许 OPEN → RESOLVED / UNRESOLVED，`resolutionRef` 必填；
   * 已解决再解决由领域层拒绝（不改写历史）。
   */
  evidenceConflictResolve(request?: {
    taskId?: string
    conflictId?: string
    status?: string
    resolutionRef?: string
    commandId?: string
    sessionId?: string
  }): { conflictId: string; taskId: string; status: string; resolutionRef: string; resolvedAt: number } {
    const endpoint = 'bus/evidenceConflictResolve'
    const store = this.requireStore(endpoint)
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const taskId = typeof request.taskId === 'string' ? request.taskId.trim() : ''
    const conflictId = typeof request.conflictId === 'string' ? request.conflictId.trim() : ''
    const status = typeof request.status === 'string' ? request.status.trim().toUpperCase() : ''
    const resolutionRef = typeof request.resolutionRef === 'string' ? request.resolutionRef.trim() : ''
    if (taskId.length === 0 || conflictId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId / conflictId 必须是非空字符串`, { endpoint })
    }
    if (status !== 'RESOLVED' && status !== 'UNRESOLVED') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: status 只允许 RESOLVED / UNRESOLVED`, { endpoint })
    }
    if (resolutionRef.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: resolutionRef 必填（不自动选边）`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request.sessionId)
    this.assertTaskWriteActor(endpoint, taskId, actor, { allowUnclaimed: true })
    const run = (): { conflictId: string; taskId: string; status: string; resolutionRef: string; resolvedAt: number } => {
      const result = this.domainOf(store).resolveEvidenceConflict({
        taskId,
        conflictId,
        status,
        resolutionRef,
      })
      if (!result.ok) {
        throw new RemoteError('bus/evidence-rejected', `${endpoint}: ${result.error.message}`, {
          endpoint,
          code: result.error.code,
        })
      }
      return {
        conflictId: String(result.result.conflictId),
        taskId,
        status: String(result.result.status),
        resolutionRef: String(result.result.resolutionRef),
        resolvedAt: Number(result.result.resolvedAt),
      }
    }
    return this.decisionCommand(endpoint, request.commandId, { taskId, conflictId, status, resolutionRef }, run)
  }

  /**
   * `bus/artifactVersions({taskId, path?})`：读。
   *
   * - 给 `path`：该路径从旧到新的完整版本链 + 当前 head（重做历史可复盘）；
   * - 不给 `path`：任务内每个路径的当前版本（产物清单；不含历史）。
   * 只读、不要求 actor；任务不存在是结构化远程错误，不返回空清单冒充「没有产物」。
   */
  artifactVersions(taskId?: string, path?: string): {
    taskId: string
    path: string | null
    versions: ArtifactVersionSummary[]
    latest: ArtifactVersionSummary | null
    heads: ArtifactVersionSummary[]
  } {
    const endpoint = 'bus/artifactVersions'
    const store = this.requireStore(endpoint)
    const id = typeof taskId === 'string' ? taskId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    if (getTaskRecord(store, id) === undefined) {
      throw new RemoteError('bus/task-not-found', `${endpoint}: 任务不存在 ${id}`, { endpoint, taskId: id })
    }
    const relativePath = typeof path === 'string' && path.trim().length > 0 ? path.trim() : undefined
    if (relativePath === undefined) {
      return { taskId: id, path: null, versions: [], latest: null, heads: listArtifactHeads(store, id) }
    }
    const chain = artifactVersionChain(store, { taskId: id, path: relativePath })
    return { taskId: id, path: relativePath, versions: chain.versions, latest: chain.latest, heads: [] }
  }

  designArtifactRef(taskId?: string, runId?: string): DesignArtifactRef {
    const endpoint = 'bus/designArtifactRef'
    const store = this.requireStore(endpoint)
    const id = typeof taskId === 'string' ? taskId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    try {
      return designArtifactRef(store, {
        taskId: id,
        ...(typeof runId === 'string' && runId.trim().length > 0 ? { runId: runId.trim() } : {}),
      })
    } catch (error) {
      if (isDomainError(error) && error.code === 'EXIT_NOT_FOUND') {
        throw new RemoteError('bus/task-not-found', `${endpoint}: ${error.message}`, { endpoint, taskId: id })
      }
      throw error
    }
  }


  /**
   * 生产默认的数据治理路径（跟着库文件走：测试库 → 临时目录，永不写用户家目录）。
   */
  private dataGovernanceOptions(endpoint: string): ResolvedDataGovernanceOptions {
    const store = this.requireStore(endpoint)
    const paths = resolveDataGovernancePaths(store.dbPath)
    return {
      terminalLogRoot: paths.terminalLogRoot,
      spillRoot: paths.spillRoot,
      attachmentHome: paths.attachmentHome,
      backupDir: paths.backupDir,
      // 与 backup 包默认值同口径（30 份 / 10 分钟节流）；说明文案由 backupList 给出。
      retention: 30,
      throttleMs: 10 * 60 * 1000,
      now: Date.now,
    }
  }

  /** 当前会话绑定的工作区（无运行时 / 未绑定 → null）。 */
  private boundWorkspaceOf(sessionId: string | undefined): { workspaceId: string; workdir: string | null } | null {
    if (sessionId === undefined) return null
    const binding = this.taskRuntime?.workspaceBinding?.(sessionId)
    if (binding === undefined || binding.status !== 'BOUND' || binding.workspaceId === null) return null
    const store = this.storeOrUndefined()
    const workspace = store === undefined ? undefined : getWorkspaceRecord(store, binding.workspaceId)
    return {
      workspaceId: binding.workspaceId,
      // 绑定时刻的运行目录优先（工作区行是模板；绑定可以在外部目录）。
      workdir: binding.workdir ?? workspace?.workdir ?? null,
    }
  }

  /**
   * `bus/searchQuery(request)`：四类联合检索（会话 / 任务 / 日志 / 产物），只读。
   *
   * 工作区语义（契约 §1）：
   * - 缺省 → 当前会话绑定工作区可见集（无绑定 = 单用户本地库全量）；
   * - 显式 `workspaceId` 且与当前绑定不同 → 必须 `includeCrossScope:true`，
   *   同时写 `search.scope.cross_region_read` 审计（与记忆读面同一条纪律）。
   */
  searchQuery(request?: SearchQueryRequest): SearchQueryResponse {
    const endpoint = 'bus/searchQuery'
    const store = this.requireStore(endpoint)
    if (request !== undefined && !isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const actor =
      typeof request?.actorSessionId === 'string' && request.actorSessionId.trim().length > 0
        ? request.actorSessionId.trim()
        : undefined
    const current = this.boundWorkspaceOf(actor ?? this.trySessionIdForTopic(endpoint) ?? undefined)
    const explicit = typeof request?.workspaceId === 'string' ? request.workspaceId.trim() : ''
    const target = explicit.length > 0 ? explicit : current?.workspaceId ?? null
    const crossScope = explicit.length > 0 && current !== null && current.workspaceId !== explicit
    if (crossScope && request?.includeCrossScope !== true) {
      throw new RemoteError(
        'bus/search-cross-region',
        `${endpoint}: 工作区 ${explicit} 与当前绑定 ${current.workspaceId} 不同；跨区检索需要显式 includeCrossScope`,
        { endpoint, workspaceId: explicit },
      )
    }
    const resolved = target === null ? { workspaceId: null, workdir: null } : resolveSearchWorkspace(store, target)
    const workspace = {
      workspaceId: resolved.workspaceId,
      // 运行时绑定比库里的 workdir 更权威（绑定就是「当前会话用哪个目录」的事实）。
      workdir: target === current?.workspaceId ? (current.workdir ?? resolved.workdir) : resolved.workdir,
    }
    let response
    try {
      response = searchUnified(
        store,
        {
          q: typeof request?.q === 'string' ? request.q : '',
          ...(request?.kinds === undefined ? {} : { kinds: request.kinds }),
          ...(request?.from === undefined ? {} : { from: request.from }),
          ...(request?.to === undefined ? {} : { to: request.to }),
          ...(request?.sessionId === undefined ? {} : { sessionId: request.sessionId }),
          ...(request?.taskId === undefined ? {} : { taskId: request.taskId }),
          ...(request?.workspaceId === undefined ? {} : { workspaceId: request.workspaceId }),
          ...(request?.limit === undefined ? {} : { limit: request.limit }),
          ...(request?.cursor === undefined ? {} : { cursor: request.cursor }),
        },
        { workspace },
      )
    } catch (error) {
      if (error instanceof SearchQueryError) {
        throw new RemoteError('bus/invalid-args', `${endpoint}: ${error.message}`, { endpoint })
      }
      throw error
    }
    if (crossScope && request?.includeCrossScope === true) {
      auditSearchCrossRegionRead(store, {
        actor: actor ?? 'USER',
        workspaceId: explicit,
        query: response.query.q,
        kinds: response.query.kinds,
      })
    }
    const scoped = { ...response.scope, crossScope }
    return { ...response, scope: scoped, crossScope }
  }

  /**
   * `bus/dataPurgeRequest(request)`：删除两步确认的第一步（只产 token，15 分钟）。
   * 写命令：必须显式 actor；提供 commandId 时重放返回首次 token（不重复建 token）。
   */
  dataPurgeRequest(request?: DataPurgeRequestInput): DataPurgeRequestResponse {
    const endpoint = 'bus/dataPurgeRequest'
    const store = this.requireStore(endpoint)
    if (request !== undefined && !isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request?.actorSessionId)
    this.assertActorTopic(endpoint, actor, request?.topic)
    const payload: PurgeRequestInput = {
      ...(request?.taskIds === undefined ? {} : { taskIds: request.taskIds }),
      ...(request?.timeRange === undefined ? {} : { timeRange: request.timeRange }),
      ...(request?.kinds === undefined ? {} : { kinds: request.kinds }),
      actor,
    }
    const receipt = this.dataCommandReceipt(endpoint, request?.commandId, payload, () => {
      try {
        return purgeRequest(store, payload, this.dataGovernanceOptions(endpoint))
      } catch (error) {
        throw this.mapDataCommandError(endpoint, error)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /**
   * `bus/dataPurgeConfirm({purgeToken, actorSessionId, commandId})`：真正执行删除。
   *
   * `commandId` **必填**：不可逆操作没有幂等键时，一次重试就会变成第二次执行
   * （第二次会因为 token 已消费而失败，但攻击面 / 误操作面不该靠这个兜底）。
   */
  dataPurgeConfirm(request?: DataPurgeConfirmInput): DataPurgeConfirmResponse {
    const endpoint = 'bus/dataPurgeConfirm'
    const store = this.requireStore(endpoint)
    if (!isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const token = typeof request.purgeToken === 'string' ? request.purgeToken.trim() : ''
    if (token.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: purgeToken 必须是非空字符串`, { endpoint })
    }
    if (typeof request.commandId !== 'string' || request.commandId.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 删除确认必须提供 commandId（不可逆操作需要幂等键）`, {
        endpoint,
      })
    }
    const actor = this.requireActorSession(endpoint, request.actorSessionId)
    this.assertActorTopic(endpoint, actor, request.topic)
    const payload: PurgeConfirmInput = { purgeToken: token, actor, commandId: request.commandId }
    const receipt = this.dataCommandReceipt(endpoint, request.commandId, payload, () => {
      try {
        return purgeConfirm(store, payload, this.dataGovernanceOptions(endpoint))
      } catch (error) {
        throw this.mapDataCommandError(endpoint, error, 'confirm')
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /** `bus/dataExport(request)`：按任务 / 时间范围导出 tar.gz + manifest 哈希清单（写命令）。 */
  async dataExport(request?: DataExportInput): Promise<DataExportResponse> {
    const endpoint = 'bus/dataExport'
    const store = this.requireStore(endpoint)
    if (!isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request.actorSessionId)
    this.assertActorTopic(endpoint, actor, request.topic)
    if (typeof request.commandId !== 'string' || request.commandId.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 导出必须提供 commandId（写文件操作需要幂等键）`, { endpoint })
    }
    const payload: DataExportInput = {
      ...(request.taskIds === undefined ? {} : { taskIds: request.taskIds }),
      ...(request.timeRange === undefined ? {} : { timeRange: request.timeRange }),
      ...(request.kinds === undefined ? {} : { kinds: request.kinds }),
    }
    const receipt = await this.dataCommandReceiptAsync(endpoint, request.commandId, payload, async () => {
      let scope
      try {
        scope = resolveExportScope(store, payload)
      } catch (error) {
        if (error instanceof DataExportError) {
          throw this.mapExportError(endpoint, error)
        }
        throw error
      }
      const result = await exportData(store, payload, {
        workspaceRoot: resolveDataGovernancePaths(store.dbPath).workspaceDir,
      })
      recordDataExport(store, {
        actor,
        scope,
        exportId: result.exportId,
        archiveSha256: result.archiveSha256,
        archiveBytes: result.archiveBytes,
        fileCount: result.files.length,
        excludedCount: result.excluded.length,
      })
      return result
    })
    const result = receipt.result
    return {
      exportId: result.exportId,
      dir: result.dir,
      archivePath: result.archivePath,
      archiveSha256: result.archiveSha256,
      archiveBytes: result.archiveBytes,
      manifestPath: result.manifestPath,
      scope: result.scope,
      fileCount: result.files.length,
      excluded: result.excluded,
      warnings: result.warnings,
      deduplicated: receipt.deduplicated,
    }
  }

  /**
   * `bus/searchRebuild()`：三索引整表重建（幂等、可重入）。
   *
   * 进度事件：开始 / 会话索引完成 / 产物索引完成 / 完成——重建是同步事务，
   * 期间其它连接仍读到旧一致快照（WAL），不会被阻塞。
   */
  searchRebuild(request?: SearchRebuildInput): SearchRebuildResponse {
    const endpoint = 'bus/searchRebuild'
    const store = this.requireStore(endpoint)
    const actor = this.requireActorSession(endpoint, request?.actorSessionId)
    this.assertActorTopic(endpoint, actor, request?.topic)
    const receipt = this.dataCommandReceipt<SearchRebuildResponse>(endpoint, request?.commandId, { actor }, () => {
      this.publishOnDefaultTopic('SEARCH_REBUILD_STARTED', { actor, started_at: Date.now() })
      const report = store.rebuildSearchIndexes((phase, partial) => {
        this.publishOnDefaultTopic('SEARCH_REBUILD_PROGRESS', {
          actor,
          phase,
          ...(partial.indexedEvents === undefined ? {} : { indexed_events: partial.indexedEvents }),
          ...(partial.indexedTaskLogRows === undefined ? {} : { indexed_task_log_rows: partial.indexedTaskLogRows }),
          ...(partial.indexedArtifactFiles === undefined ? {} : { indexed_artifact_files: partial.indexedArtifactFiles }),
          ...(partial.registeredArtifactFiles === undefined ? {} : { registered_artifact_files: partial.registeredArtifactFiles }),
        })
      })
      this.publishOnDefaultTopic('SEARCH_REBUILD_COMPLETED', {
        actor,
        indexed_events: report.indexedEvents,
        indexed_task_log_rows: report.indexedTaskLogRows,
        indexed_artifact_files: report.indexedArtifactFiles,
        registered_artifact_files: report.registeredArtifactFiles,
        dropped: report.dropped.length,
        duration_ms: report.durationMs,
      })
      return { ...report, deduplicated: false }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /** `bus/backupList()`：manifest 汇总 + 保留策略说明（只读）。 */
  backupList(): BackupListResult {
    const endpoint = 'bus/backupList'
    const store = this.requireStore(endpoint)
    const paths = resolveDataGovernancePaths(store.dbPath)
    return listBackups(store, {
      dbPath: store.dbPath,
      backupDir: paths.backupDir,
      retention: 30,
      throttleMs: 10 * 60 * 1000,
    })
  }

  /** `bus/backupDrillRun({snapshotId?, kind?})`：独立目录恢复演练 + `drill-log.jsonl`。 */
  backupDrillRun(request?: BackupDrillRunInput): BackupDrillRunResponse {
    const endpoint = 'bus/backupDrillRun'
    const store = this.requireStore(endpoint)
    const actor = this.requireActorSession(endpoint, request?.actorSessionId)
    this.assertActorTopic(endpoint, actor, request?.topic)
    const kind = request?.kind ?? 'manual'
    if (kind !== 'manual' && kind !== 'monthly' && kind !== 'post-migration') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: kind 只接受 monthly / post-migration / manual`, { endpoint })
    }
    const payload = {
      ...(request?.snapshotId === undefined ? {} : { snapshotId: request.snapshotId }),
      kind,
      ...(request?.keepTemp === undefined ? {} : { keepTemp: request.keepTemp }),
    }
    const receipt = this.dataCommandReceipt(endpoint, request?.commandId, payload, () => {
      const paths = resolveDataGovernancePaths(store.dbPath)
      try {
        return runBackupDrill({
          store,
          backupDir: paths.backupDir,
          dbPath: store.dbPath,
          kind,
          ...(request?.snapshotId === undefined ? {} : { snapshotId: request.snapshotId }),
          ...(request?.keepTemp === undefined ? {} : { keepTemp: request.keepTemp }),
        })
      } catch (error) {
        if (error instanceof BackupAdminError) {
          throw new RemoteError(
            error.code === 'backup/no-snapshot' ? 'bus/backup-empty' : 'bus/backup-drill-failed',
            `${endpoint}: ${error.message}`,
            { endpoint },
          )
        }
        throw error
      }
    })
    const result = receipt.result
    return {
      drillId: result.drillId,
      kind: result.kind,
      outcome: result.result.outcome,
      snapshotId: result.result.snapshot_id,
      startedAt: result.result.started_at,
      durationMs: result.result.duration_ms,
      problems: result.result.problems,
      missing: result.result.missing,
      integrity: result.result.integrity,
      foreignKeyViolations: result.result.foreign_key_violations,
      schema: result.result.schema,
      pendingRunCount: result.result.pending_run_count,
      restoredDir: result.result.restored_dir,
      logPath: result.logPath,
      deduplicated: receipt.deduplicated,
    }
  }

  /**
   * `bus/diagnosticsBundle({logs?})`：诊断包（组合快照 + manifest 汇总 + schema 状态 + 最近演练
   * + 逐文件脱敏日志）。默认去敏，落包前逐文件扫描。
   */
  async diagnosticsBundle(request?: DiagnosticsBundleInput): Promise<DiagnosticsBundleResponse> {
    const endpoint = 'bus/diagnosticsBundle'
    const store = this.requireStore(endpoint)
    const actor = this.requireActorSession(endpoint, request?.actorSessionId)
    this.assertActorTopic(endpoint, actor, request?.topic)
    const logs = (request?.logs ?? [])
      .filter((entry): entry is { name?: string; path: string } =>
        typeof entry === 'object' && entry !== null && typeof entry.path === 'string' && entry.path.length > 0)
      .map((entry, index) => ({ name: entry.name ?? `log-${String(index + 1)}`, path: entry.path }))
    const receipt = await this.dataCommandReceiptAsync(endpoint, request?.commandId, { logs }, async () => {
      const paths = resolveDataGovernancePaths(store.dbPath)
      return buildDiagnosticsBundleAsync({
        store,
        outRoot: paths.diagnosticsRoot,
        backupDir: paths.backupDir,
        logs,
        combo: this.diagnosticsComboProvider?.(),
      })
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  setDiagnosticsComboProvider(provider: (() => DiagnosticsComboSnapshot | null) | undefined): void {
    this.diagnosticsComboProvider = provider
  }


  /**
   * `bus/codeWorkbenchGet(taskId?)`：编码任务的完整投影（四表同一次读 + 读时任务水位）。
   *
   * 错误码（前端据此分流）：
   * - 任务不存在 → `bus/task-not-found`；
   * - 任务存在但**没有编码上下文** → `code/not-a-code-task`（普通任务页显示中性空态，不报红）；
   * - 领域层拒绝（坏数据 / 终态等）→ `code/command-rejected`（带原始 code）。
   */
  codeWorkbenchGet(taskId?: string): CodeWorkbenchResponse {
    const endpoint = 'bus/codeWorkbenchGet'
    const store = this.requireStore(endpoint)
    const result = readCodeWorkbench({ store, taskId: typeof taskId === 'string' ? taskId : '' })
    if (result.ok) return result.value
    if (result.code === 'bus/task-not-found') {
      throw new RemoteError('bus/task-not-found', result.message, { endpoint, taskId: result.taskId ?? '' })
    }
    if (result.code === 'code/not-a-code-task') {
      throw new RemoteError('code/not-a-code-task', result.message, { endpoint, taskId: result.taskId ?? '' })
    }
    if (result.code === 'bus/invalid-args') {
      throw new RemoteError('bus/invalid-args', result.message, { endpoint })
    }
    throw new RemoteError('code/command-rejected', result.message, {
      endpoint,
      code: result.code,
      taskId: result.taskId ?? (typeof taskId === 'string' ? taskId : ''),
    })
  }

  /** `bus/codeTasksList(limit?)`：并行编码任务列表（各自 worktree / 分支 / diff 版本 / 状态）。 */
  codeTasksList(limit?: number): CodeTasksListResponse {
    const endpoint = 'bus/codeTasksList'
    const store = this.requireStore(endpoint)
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: limit 必须是正整数`, { endpoint })
    }
    try {
      return readCodeTasksList({ store, ...(limit === undefined ? {} : { limit }) })
    } catch (error) {
      throw new RemoteError('code/command-rejected', errorText(error), {
        endpoint,
        code: codeErrorToWire(error),
        taskId: '',
      })
    }
  }

  codeTaskCreate(
    workspaceId?: string,
    baseCommit?: string,
    objective?: string,
    writeScope?: string[]
  ): CodeTaskCreateResponse {
    const endpoint = 'bus/codeTaskCreate'
    const store = this.requireStore(endpoint)
    // 会话解析与授权 / 恢复 / 显式应用同一入口口径（不固定 web-default）。
    const sessionId = this.sessionIdForTopic(endpoint)
    const taskId = this.sessionTaskSlotId(store, sessionId)
    if (getTaskRecord(store, taskId) !== undefined) {
      this.assertTaskWriteActor(endpoint, taskId, sessionId, { allowUnclaimed: true })
    }
    // 一个任务一个编码上下文：先给「已有编码任务」的明确错误，而不是让它掉进建树预检
    // 报成 branch-exists（分支冲突是另一件事，用户要改的是任务 / 会话，不是 base）。
    if (getCodeTaskRecord(store, taskId) !== undefined) {
      throw new RemoteError(
        'code/task-exists',
        `${CODE_TASK_CREATE_COMMAND}: 任务 ${taskId} 已有编码上下文（一个任务一个 code_tasks 行）：到该任务的编码工作台继续，或换一个会话再创建`,
        { endpoint, taskId },
      )
    }
    const result = createCodeTaskAtWire({
      store,
      workspaceId: workspaceId ?? '',
      objective: objective ?? '',
      ...(baseCommit === undefined ? {} : { baseCommit }),
      ...(writeScope === undefined ? {} : { writeScope }),
      taskId,
    })
    if (result.ok) return result.value

    const workspace = typeof workspaceId === 'string' ? workspaceId : ''
    const target = result.taskId ?? taskId
    const message = result.message
    switch (result.code) {
      case 'bus/invalid-args':
        throw new RemoteError('bus/invalid-args', message, { endpoint })
      case 'bus/workspace-not-found':
        throw new RemoteError('bus/workspace-not-found', message, { endpoint, workspaceId: workspace })
      case 'code/workspace-unavailable':
        throw new RemoteError('code/workspace-unavailable', message, { endpoint, workspaceId: workspace })
      case 'code/workspace-inactive':
        throw new RemoteError('code/workspace-inactive', message, { endpoint, workspaceId: workspace })
      case 'code/write-scope-invalid':
        throw new RemoteError('code/write-scope-invalid', message, { endpoint, workspaceId: workspace })
      case 'code/not-a-git-repository':
        throw new RemoteError('code/not-a-git-repository', message, { endpoint, workspaceId: workspace })
      case 'code/base-commit-invalid':
        throw new RemoteError('code/base-commit-invalid', message, { endpoint, workspaceId: workspace })
      case 'code/git-failed':
        throw new RemoteError('code/git-failed', message, { endpoint, workspaceId: workspace })
      case 'code/branch-exists':
        throw new RemoteError('code/branch-exists', message, { endpoint, taskId: target })
      case 'code/path-exists':
        throw new RemoteError('code/path-exists', message, { endpoint, taskId: target })
      case 'code/origin-mismatch':
        throw new RemoteError('code/origin-mismatch', message, { endpoint, taskId: target, workspaceId: workspace })
      case 'code/task-exists':
        throw new RemoteError('code/task-exists', message, { endpoint, taskId: target })
      case 'code/command-rejected':
        throw new RemoteError('code/command-rejected', message, { endpoint, code: result.code, taskId: target })
      default:
        throw new RemoteError('code/internal-error', message, { endpoint, workspaceId: workspace })
    }
  }

  /**
   * 会话任务槽（与运行时 `sessionTaskSlot` 同一规则）：`task-<sessionId>`；已终态则 `-2`/`-3`…
   *
   * 只读探测（不改任何行）。运行时按同一规则探测库内任务，所以建单与后续派活看到同一个槽。
   */
  private sessionTaskSlotId(store: EngineStore, sessionId: string): string {
    const base = `task-${sessionId}`
    for (let round = 0; ; round += 1) {
      const candidate = round === 0 ? base : `${base}-${round + 1}`
      const existing = getTaskRecord(store, candidate)
      if (existing === undefined) return candidate
      if (existing.status !== 'COMPLETED' && existing.status !== 'CANCELLED') return candidate
    }
  }

  /**
   * `bus/codeFeedbackAdd(taskId, file, lineStart, lineEnd, diffVersion, comment)`：
   * 新增行级反馈（OPEN），绑定**提交时看到的** diff 版本；版本 / 文件 / 行范围由领域层复核。
   */
  codeFeedbackAdd(
    taskId?: string,
    file?: string,
    lineStart?: number,
    lineEnd?: number,
    diffVersion?: number,
    comment?: string,
    actorSessionId?: string,
    topic?: string
  ): CodeFeedbackAddResponse {
    const endpoint = 'bus/codeFeedbackAdd'
    const store = this.requireStore(endpoint)
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    this.assertActorTopic(endpoint, this.requireActorSession(endpoint, actorSessionId), topic)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    if (typeof file !== 'string' || file.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: file 必须是非空字符串`, { endpoint })
    }
    if (typeof comment !== 'string' || comment.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: comment 不能为空`, { endpoint })
    }
    if (!Number.isInteger(lineStart) || !Number.isInteger(lineEnd) || !Number.isInteger(diffVersion)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: lineStart / lineEnd / diffVersion 必须是整数`, { endpoint })
    }
    if (getCodeTaskRecord(store, taskId) === undefined) {
      throw new RemoteError('code/code-task-not-found', `任务 ${taskId} 没有编码上下文，不能写行级反馈`, { endpoint, taskId })
    }
    try {
      const record = addCodeFeedbackAtWire({
        store,
        taskId,
        file,
        lineStart: lineStart as number,
        lineEnd: lineEnd as number,
        diffVersion: diffVersion as number,
        comment,
      })
      return { feedback: wireFeedback(record) }
    } catch (error) {
      throw new RemoteError('code/command-rejected', errorText(error), {
        endpoint,
        code: codeErrorToWire(error),
        taskId,
      })
    }
  }

  /**
   * `bus/codeFeedbackRework(taskId, diffVersion, feedbackIds?)`：把**当前 diff 版本**的 OPEN
   * 反馈排入下一轮返工上下文（旧版本 / 非 OPEN 一律拒绝，不静默套用）。
   *
   * 真正注入需要任务运行时（会话状态）；没有运行时 → `bus/runtime-unavailable`，
   * 不返回一个「已注入」的假回执。
   */
  codeFeedbackRework(
    taskId?: string,
    diffVersion?: number,
    feedbackIds?: string[],
    actorSessionId?: string,
    topic?: string
  ): CodeFeedbackReworkResponse {
    const endpoint = 'bus/codeFeedbackRework'
    const store = this.requireStore(endpoint)
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    this.assertActorTopic(endpoint, this.requireActorSession(endpoint, actorSessionId), topic)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    if (!Number.isInteger(diffVersion)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: diffVersion 必须是整数`, { endpoint })
    }
    if (feedbackIds !== undefined && (!Array.isArray(feedbackIds) || feedbackIds.some((id) => typeof id !== 'string'))) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: feedbackIds 必须是字符串数组`, { endpoint })
    }
    if (getCodeTaskRecord(store, taskId) === undefined) {
      throw new RemoteError('code/code-task-not-found', `任务 ${taskId} 没有编码上下文，不能提交返工`, { endpoint, taskId })
    }
    let selection: ReturnType<typeof prepareCodeRework>
    try {
      selection = prepareCodeRework({
        store,
        taskId,
        diffVersion: diffVersion as number,
        ...(feedbackIds === undefined ? {} : { feedbackIds }),
      })
    } catch (error) {
      throw new RemoteError('code/command-rejected', errorText(error), {
        endpoint,
        code: codeErrorToWire(error),
        taskId,
      })
    }
    let injected = 0
    if (selection.injected > 0) {
      const queue = this.taskRuntime?.queueCodeRework
      if (queue === undefined) {
        throw new RemoteError(
          'bus/runtime-unavailable',
          `${endpoint}: 组合里没有任务运行时，无法把反馈排入下一轮返工上下文`,
          { endpoint },
        )
      }
      const sessionId = resolveOriginSession(store, taskId)
      if (sessionId === null) {
        throw new RemoteError('code/command-rejected', `任务 ${taskId} 没有可归属的会话，反馈无法注入下一轮`, {
          endpoint,
          code: 'code/session-unavailable',
          taskId,
        })
      }
      const queued = queue({
        sessionId,
        taskId,
        feedbackIds: selection.selected.map((item) => item.id),
        promptText: selection.promptText,
      })
      if (!queued) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 运行时没有接收返工请求（未注入）`, { endpoint })
      }
      injected = selection.injected
    }
    const record = loadCodeTask(store, taskId)
    const task = getTaskRecord(store, taskId)
    return {
      injected,
      feedback: selection.feedback.map(wireFeedback),
      task: wireTask(record, task?.title),
      diff: latestCodeDiffOf(store, taskId, record),
    }
  }

  /**
   * `bus/codeReclaimGrant(taskId, expectedDiffVersion)`：网页「我已审阅并授权本次回收」
   * 的**真实授权来源**——按 `codeReclaimAuthorization` 的唯一构造口径签发一次性授权。
   *
   * 不是新的授权通道：记录仍落 `authorization_records`，由 `code.reclaim.apply` 在写
   * 之前原子消费；缺 / 过期 / 已用 / 参数不符仍按既有 `matchesAuthorization` 拒绝。
   * 幂等：同参数未用 / 未过期 → `alreadyGranted:true` + 同一条 id。
   */
  async codeReclaimGrant(
    taskId?: string,
    expectedDiffVersion?: number,
    actorSessionId?: string,
    topic?: string
  ): Promise<CodeReclaimGrantResponse> {
    const endpoint = 'bus/codeReclaimGrant'
    const store = this.requireStore(endpoint)
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    this.assertActorTopic(endpoint, this.requireActorSession(endpoint, actorSessionId), topic)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    if (!Number.isInteger(expectedDiffVersion) || (expectedDiffVersion as number) < 1) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedDiffVersion 必须是正整数`, { endpoint })
    }
    if (getCodeTaskRecord(store, taskId) === undefined) {
      throw new RemoteError('code/code-task-not-found', `任务 ${taskId} 没有编码上下文，不能签发回收授权`, { endpoint, taskId })
    }
    const seam = this.taskRuntime?.codeReclaimGrant
    if (seam === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 组合里没有任务运行时，无法签发一次性回收授权`, {
        endpoint,
      })
    }
    try {
      const granted = await seam({
        taskId,
        expectedDiffVersion: expectedDiffVersion as number,
      })
      return {
        authorizationId: granted.authorizationId,
        alreadyGranted: granted.alreadyGranted,
        expiresAt: granted.expiresAt,
        paramDigest: granted.paramDigest,
      }
    } catch (error) {
      throw new RemoteError('code/reclaim-grant-rejected', errorText(error), {
        endpoint,
        code: codeErrorToWire(error),
        taskId,
      })
    }
  }

  /**
   * `bus/codeReclaimApply(taskId, expectedDiffVersion, appliedBy, authorizationId?)`：
   * **真实项目写**的回收命令。
   *
   * 顺序与授权语义全在 {@link applyCodeReclaim}（服务层不重排）：授权缺失 / 过期 / 已用 →
   * `code/reclaim-need-auth`（不回任何成功形状，也不写 origin）；版本过期 / base 前进 /
   * 冲突 → 成功响应里的 `reclaim.result = REJECTED | CONFLICT`（审计行已落库）。
   *
   * `authorizationId` 可选：网页刚 grant 的票号，给了运行时只认这张票（四条件匹配
   * 之外再加一层「来源可追溯」）；不给 = 既有按参数找票的行为，兼容旧调用方。
   */
  async codeReclaimApply(
    taskId?: string,
    expectedDiffVersion?: number,
    appliedBy?: string,
    authorizationId?: string,
    actorSessionId?: string,
    topic?: string
  ): Promise<CodeReclaimApplyResponse> {
    const endpoint = 'bus/codeReclaimApply'
    const store = this.requireStore(endpoint)
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    this.assertActorTopic(endpoint, this.requireActorSession(endpoint, actorSessionId), topic)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    if (!Number.isInteger(expectedDiffVersion) || (expectedDiffVersion as number) < 1) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedDiffVersion 必须是正整数`, { endpoint })
    }
    if (typeof appliedBy !== 'string' || appliedBy.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: appliedBy 不能为空`, { endpoint })
    }
    if (authorizationId !== undefined && (typeof authorizationId !== 'string' || authorizationId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: authorizationId 必须是非空字符串（缺省 = 按参数找票）`, { endpoint })
    }
    if (getCodeTaskRecord(store, taskId) === undefined) {
      throw new RemoteError('code/code-task-not-found', `任务 ${taskId} 没有编码上下文，不能回收`, { endpoint, taskId })
    }
    const seam = this.taskRuntime?.codeReclaimApply
    if (seam === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 组合里没有任务运行时，无法查询一次性授权并回收`, {
        endpoint,
      })
    }
    const result = await seam({
      taskId,
      expectedDiffVersion: expectedDiffVersion as number,
      appliedBy: appliedBy.trim(),
      ...(authorizationId === undefined ? {} : { authorizationId: authorizationId.trim() }),
    })
    if (result.status === 'NEED_AUTH') {
      throw new RemoteError('code/reclaim-need-auth', result.reason, {
        endpoint,
        tool: result.tool,
        action: result.action,
        resource: result.resource,
        paramDigest: result.paramDigest,
      })
    }
    const record = loadCodeTask(store, taskId)
    const task = getTaskRecord(store, taskId)
    return {
      reclaim: wireReclaim(result.reclaim),
      task: wireTask(record, task?.title),
      diff: latestCodeDiffOf(store, taskId, record),
    }
  }

  answerQuestion(
    questionId?: string,
    optionIds?: string[],
    customAnswer?: string,
    expectedTaskVersion?: number,
    commandId?: string,
    sessionId?: string,
    topic?: string
  ): AnswerQuestionResponse {
    const store = this.requireStore('bus/answerQuestion')
    if (typeof questionId !== 'string' || questionId.length === 0) {
      throw new RemoteError('bus/invalid-args', 'bus/answerQuestion: questionId 必须是非空字符串', {
        endpoint: 'bus/answerQuestion',
      })
    }
    if (optionIds !== undefined && (!Array.isArray(optionIds) || optionIds.some((id) => typeof id !== 'string'))) {
      throw new RemoteError('bus/invalid-args', 'bus/answerQuestion: optionIds 必须是字符串数组', {
        endpoint: 'bus/answerQuestion',
      })
    }
    if (customAnswer !== undefined && typeof customAnswer !== 'string') {
      throw new RemoteError('bus/invalid-args', 'bus/answerQuestion: customAnswer 必须是字符串', {
        endpoint: 'bus/answerQuestion',
      })
    }
    const declaredSessionId = this.declaredSessionArg('bus/answerQuestion', sessionId)
    const actorSessionId = this.requireActorSession('bus/answerQuestion', declaredSessionId)
    this.assertActorTopic('bus/answerQuestion', actorSessionId, topic)
    const run = (): AnswerQuestionResponse => {
      const question = getQuestionRecord(store, questionId)
      if (question === undefined) {
        throw new RemoteError('bus/question-not-found', `bus/answerQuestion: 问题不存在 ${questionId}`, {
          endpoint: 'bus/answerQuestion',
          questionId,
        })
      }
      const task = getTaskRecord(store, question.taskId)
      if (task === undefined) {
        throw new RemoteError('bus/task-not-found', `bus/answerQuestion: 问题归属任务不存在 ${question.taskId}`, {
          endpoint: 'bus/answerQuestion',
          taskId: question.taskId,
        })
      }
      this.assertTaskWriteActor('bus/answerQuestion', task.id, actorSessionId, { allowUnclaimed: true })
      const expected = expectedTaskVersion ?? task.taskVersion
      if (!Number.isInteger(expected) || expected < 0) {
        throw new RemoteError('bus/invalid-args', 'bus/answerQuestion: expectedTaskVersion 必须是非负整数', {
          endpoint: 'bus/answerQuestion',
        })
      }
      const result = this.domainOf(store).answerQuestion(task.id, {
        questionId,
        expectedTaskVersion: expected,
        ...(optionIds === undefined ? {} : { optionIds }),
        ...(customAnswer === undefined ? {} : { customAnswer }),
        answeredBy: 'web',
      })
      if (!result.ok) {
        const latest = getTaskRecord(store, task.id)
        return {
          ok: false,
          error: result.error satisfies DomainErrorView,
          ...(latest === undefined ? {} : { latestTaskVersion: latest.taskVersion }),
        }
      }
      // P1-1 · USER_QUESTION_RESOLVED（web 回答路径）：按解决后的记录投影；发到任务所属会话。
      try {
        const fresh = getQuestionRecord(store, questionId) ?? question
        const taskSessionId = this.resolvedTaskSession(fresh.taskId)
        if (declaredSessionId !== undefined && taskSessionId !== null && declaredSessionId !== taskSessionId) {
          process.stderr.write(
            `[event-bus] bus/answerQuestion: 声明 sessionId=${declaredSessionId} 与任务 ${fresh.taskId} 的所属会话 ${taskSessionId} 不一致：以服务端为准\n`,
          )
        }
        this.publishForTask(fresh.taskId, 'USER_QUESTION_RESOLVED', userQuestionResolvedPayload({
          questionId: fresh.questionId,
          taskId: fresh.taskId,
          status: fresh.status,
          resolutionSource: fresh.resolutionSource,
          selectedOptionIds: fresh.resolvedOptionIds,
          customAnswer: fresh.customAnswer,
          answerRef: fresh.answerRef,
          resolvedAt: fresh.resolvedAt,
          resolvedBy: fresh.resolvedBy,
          recommendationReason: fresh.recommendationReason,
          expiresAt: fresh.expiresAt,
          usedRecommendation: (fresh.resolutionSource ?? '') === 'TIMEOUT_RECOMMENDED',
        }))
      } catch {
        // best-effort：回答已经落库。
      }
      return {
        ok: true,
        alreadyResolved: result.result.alreadyResolved === true,
        ...(isRecord(result.result.resolution) ? { resolution: result.result.resolution } : {}),
        ...(isRecord(result.result.task) ? { task: result.result.task } : {}),
        // K23：跨会话续跑（回答已落账 → 投进任务所属会话的输入队列；当前会话仍走页面补投）。
        continuation: this.decisionContinuationOf({
          endpoint: 'bus/answerQuestion',
          taskId: task.id,
          decisionKey: `question:${questionId}`,
          text: answerContinuationTextOf(getQuestionRecord(store, questionId) ?? question) ?? '',
          actorSessionId,
        }),
      }
    }
    return this.decisionCommand('bus/answerQuestion', commandId, {
      questionId,
      optionIds: optionIds ?? null,
      customAnswer: customAnswer ?? null,
      expectedTaskVersion: expectedTaskVersion ?? null,
    }, run)
  }

  questionCancel(
    questionId?: string,
    expectedTaskVersion?: number,
    commandId?: string,
    sessionId?: string,
    topic?: string
  ): CancelQuestionResponse {
    const store = this.requireStore('bus/questionCancel')
    if (typeof questionId !== 'string' || questionId.length === 0) {
      throw new RemoteError('bus/invalid-args', 'bus/questionCancel: questionId 必须是非空字符串', {
        endpoint: 'bus/questionCancel',
      })
    }
    const declaredSessionId = this.declaredSessionArg('bus/questionCancel', sessionId)
    const actorSessionId = this.requireActorSession('bus/questionCancel', declaredSessionId)
    this.assertActorTopic('bus/questionCancel', actorSessionId, topic)
    const run = (): CancelQuestionResponse => {
      const question = getQuestionRecord(store, questionId)
      if (question === undefined) {
        throw new RemoteError('bus/question-not-found', `bus/questionCancel: 问题不存在 ${questionId}`, {
          endpoint: 'bus/questionCancel',
          questionId,
        })
      }
      const task = getTaskRecord(store, question.taskId)
      if (task === undefined) {
        throw new RemoteError('bus/task-not-found', `bus/questionCancel: 问题归属任务不存在 ${question.taskId}`, {
          endpoint: 'bus/questionCancel',
          taskId: question.taskId,
        })
      }
      this.assertTaskWriteActor('bus/questionCancel', task.id, actorSessionId, { allowUnclaimed: true })
      const expected = expectedTaskVersion ?? task.taskVersion
      if (!Number.isInteger(expected) || expected < 0) {
        throw new RemoteError('bus/invalid-args', 'bus/questionCancel: expectedTaskVersion 必须是非负整数', {
          endpoint: 'bus/questionCancel',
        })
      }
      const result = this.domainOf(store).cancelQuestion(task.id, {
        questionId,
        expectedTaskVersion: expected,
        cancelledBy: 'web',
      })
      if (!result.ok) {
        const latest = getTaskRecord(store, task.id)
        return {
          ok: false,
          error: result.error satisfies DomainErrorView,
          ...(latest === undefined ? {} : { latestTaskVersion: latest.taskVersion }),
        }
      }
      // P1-1 · USER_QUESTION_RESOLVED（web 取消路径）：按取消后的记录投影；发到任务所属会话。
      try {
        const fresh = getQuestionRecord(store, questionId) ?? question
        const taskSessionId = this.resolvedTaskSession(fresh.taskId)
        if (declaredSessionId !== undefined && taskSessionId !== null && declaredSessionId !== taskSessionId) {
          process.stderr.write(
            `[event-bus] bus/questionCancel: 声明 sessionId=${declaredSessionId} 与任务 ${fresh.taskId} 的所属会话 ${taskSessionId} 不一致：以服务端为准\n`,
          )
        }
        this.publishForTask(fresh.taskId, 'USER_QUESTION_RESOLVED', userQuestionResolvedPayload({
          questionId: fresh.questionId,
          taskId: fresh.taskId,
          status: fresh.status,
          resolutionSource: fresh.resolutionSource,
          selectedOptionIds: fresh.resolvedOptionIds,
          customAnswer: fresh.customAnswer,
          answerRef: fresh.answerRef,
          resolvedAt: fresh.resolvedAt,
          resolvedBy: fresh.resolvedBy,
          recommendationReason: fresh.recommendationReason,
          expiresAt: fresh.expiresAt,
          usedRecommendation: (fresh.resolutionSource ?? '') === 'TIMEOUT_RECOMMENDED',
        }))
      } catch {
        // best-effort：取消已经落库。
      }
      return {
        ok: true,
        alreadyResolved: result.result.alreadyResolved === true,
        ...(isRecord(result.result.resolution) ? { resolution: result.result.resolution } : {}),
        ...(isRecord(result.result.task) ? { task: result.result.task } : {}),
      }
    }
    return this.decisionCommand('bus/questionCancel', commandId, {
      questionId,
      expectedTaskVersion: expectedTaskVersion ?? null,
    }, run)
  }

  approvePlan(taskId?: string, commandId?: string, expectedTaskVersion?: number, sessionId?: string, topic?: string): ApprovePlanResponse {
    const store = this.requireStore('bus/approvePlan')
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', 'bus/approvePlan: taskId 必须是非空字符串', { endpoint: 'bus/approvePlan' })
    }
    const declaredSessionId = this.declaredSessionArg('bus/approvePlan', sessionId)
    const actorSessionId = this.requireActorSession('bus/approvePlan', declaredSessionId)
    this.assertActorTopic('bus/approvePlan', actorSessionId, topic)
    const run = (): ApprovePlanResponse => {
      const task = getTaskRecord(store, taskId)
      if (task === undefined) {
        throw new RemoteError('bus/task-not-found', `bus/approvePlan: 任务不存在 ${taskId}`, {
          endpoint: 'bus/approvePlan',
          taskId,
        })
      }
      this.assertTaskWriteActor('bus/approvePlan', task.id, actorSessionId, { allowUnclaimed: true })
      const expected = expectedTaskVersion ?? task.taskVersion
      if (!Number.isInteger(expected) || expected < 0) {
        throw new RemoteError('bus/invalid-args', 'bus/approvePlan: expectedTaskVersion 必须是非负整数', {
          endpoint: 'bus/approvePlan',
        })
      }
      const result = this.domainOf(store).approvePlan(task.id, expected, { approvedBy: 'web' })
      if (!result.ok) {
        const latest = getTaskRecord(store, task.id)
        return {
          ok: false,
          error: result.error satisfies DomainErrorView,
          ...(latest === undefined ? {} : { latestTaskVersion: latest.taskVersion }),
        }
      }
      // P3：批准隐式切 EXECUTE，同步模式事件（web 路径；发到任务所属会话）。
      const taskSessionId = this.resolvedTaskSession(task.id)
      if (declaredSessionId !== undefined && taskSessionId !== null && declaredSessionId !== taskSessionId) {
        process.stderr.write(
          `[event-bus] bus/approvePlan: 声明 sessionId=${declaredSessionId} 与任务 ${task.id} 的所属会话 ${taskSessionId} 不一致：以服务端为准\n`,
        )
      }
      if (task.interactionMode !== 'EXECUTE') {
        this.publishForTask(task.id, 'INTERACTION_MODE_CHANGED', interactionModeChangedPayload({
          taskId: task.id,
          fromMode: task.interactionMode,
          toMode: 'EXECUTE',
          reason: '计划已批准，执行门打开',
        }))
      }
      // P1-1 · PLAN_APPROVED（web 批准路径；发到任务所属会话）。
      try {
        this.publishForTask(task.id, 'PLAN_APPROVED', planApprovedPayload({
          taskId: task.id,
          approvedPlanVersion: Number(result.result.approvedPlanVersion),
          approvedContractVersion: Number(result.result.approvedContractVersion),
          approvedBy: 'web',
          approvedAt: Number(result.result.approvedAt),
        }))
      } catch {
        // best-effort。
      }
      return {
        ok: true,
        alreadyResolved: result.result.alreadyResolved === true,
        result: result.result,
        // K23：跨会话起轮（批准已落账 → 投进任务所属会话的输入队列；当前会话仍走页面补投）。
        continuation: this.decisionContinuationOf({
          endpoint: 'bus/approvePlan',
          taskId: task.id,
          decisionKey: `plan:${task.id}:v${String(result.result.approvedPlanVersion ?? '?')}`,
          text: planApprovedContinuationTextOf(result.result.approvedPlanVersion),
          actorSessionId,
        }),
      }
    }
    return this.decisionCommand('bus/approvePlan', commandId, {
      taskId,
      expectedTaskVersion: expectedTaskVersion ?? null,
    }, run)
  }

  private runtimeOf(endpoint: string): TaskRuntimeSeam {
    if (this.taskRuntime === undefined) {
      throw new RemoteError(
        'bus/runtime-unavailable',
        `${endpoint}: 当前组合没有挂任务运行时（web 持久化入口才会挂）`,
        { endpoint },
      )
    }
    return this.taskRuntime
  }

  private decisionCommand<T>(
    endpoint: string,
    commandId: string | undefined,
    payload: unknown,
    run: () => T,
  ): T {
    if (commandId === undefined) return run()
    if (typeof commandId !== 'string' || commandId.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    try {
      return runDecisionCommand<Record<string, unknown>>(
        store,
        { commandId, type: endpoint, payload },
        () => run() as unknown as Record<string, unknown>,
      ).result as unknown as T
    } catch (error) {
      if (error instanceof DecisionCommandConflictError) {
        throw new RemoteError('bus/command-conflict', `${endpoint}: ${error.message}`, { endpoint, commandId })
      }
      throw error
    }
  }

  async authorizationDecision(
    taskId?: string,
    decision?: string,
    tool?: string,
    action?: string,
    resource?: string,
    paramDigest?: string,
    reason?: string,
    commandId?: string,
    expectedTaskVersion?: number,
    sessionId?: string,
    topic?: string
  ): Promise<AuthorizationDecisionResponse> {
    const endpoint = 'bus/authorizationDecision'
    const taskIdText = typeof taskId === 'string' ? taskId : ''
    const toolText = typeof tool === 'string' ? tool : ''
    const actionText = typeof action === 'string' ? action : ''
    const resourceText = typeof resource === 'string' ? resource : ''
    const digestText = typeof paramDigest === 'string' ? paramDigest : ''
    if (taskIdText.length === 0 || (decision !== 'approve' && decision !== 'deny')
      || toolText.length === 0 || actionText.length === 0 || resourceText.length === 0 || digestText.length === 0) {
      throw new RemoteError(
        'bus/invalid-args',
        `${endpoint}: 需要 taskId、decision=approve|deny、tool、action、resource、paramDigest`,
        { endpoint },
      )
    }
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    if (expectedTaskVersion !== undefined && (!Number.isInteger(expectedTaskVersion) || expectedTaskVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const declaredSessionId = this.declaredSessionArg(endpoint, sessionId)
    const actorSessionId = this.requireActorSession(endpoint, declaredSessionId)
    this.assertActorTopic(endpoint, actorSessionId, topic)
    const taskSessionId = this.decisionSessionOf(taskIdText, declaredSessionId, endpoint)
    this.assertTaskWriteActor(endpoint, taskIdText, actorSessionId, { allowUnclaimed: true })
    const runtime = this.runtimeOf(endpoint)
    // 先尽量把目标会话拉活：恢复帧与自动续轮都落在它的主题上（best-effort，不改变授权事实）。
    const liveAgent = await this.liveAgentOf(taskSessionId, endpoint)
    try {
      if (decision === 'deny') {
        const denied = runtime.denyAuthorization({
          sessionId: taskSessionId,
          taskId: taskIdText,
          tool: toolText,
          action: actionText,
          resource: resourceText,
          paramDigest: digestText,
          ...(typeof reason === 'string' ? { reason } : {}),
          ...(commandId === undefined ? {} : { commandId }),
          ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
        })
        return {
          ok: true,
          decision,
          taskId: taskIdText,
          sessionId: taskSessionId,
          taskVersion: denied.taskVersion,
          auditId: denied.auditId,
          alreadyResolved: denied.alreadyResolved,
        }
      }
      const granted = runtime.grantAuthorization({
        sessionId: taskSessionId,
        taskId: taskIdText,
        tool: toolText,
        action: actionText,
        resource: resourceText,
        paramDigest: digestText,
        ...(commandId === undefined ? {} : { commandId }),
        ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
      })
      /**
       * 「批准 → 任务续跑」：授权到账 + 任务恢复后，自动起一轮让模型继续（固定提示语，
       * 不是伪造用户原话）。**必须跑在任务所属会话的 agent 上**——它决定了这一轮的
       * user/message、tool/call、assistant/message 落进哪份会话日志。拿不到活 agent
       * （归档 / resume 失败）就不续跑：绝不退回默认会话。失败只记日志：授权已经生效，
       * 续跑由用户再发消息兜底。
       */
      if (granted.resumed && liveAgent !== undefined) {
        void runtime.runTurn(liveAgent, '（网页授权已批准，继续刚才的操作）').catch((error: unknown) => {
          process.stderr.write(`[event-bus] 授权后续跑失败：${error instanceof Error ? error.message : String(error)}\n`)
        })
      }
      return {
        ok: true,
        decision,
        taskId: taskIdText,
        sessionId: taskSessionId,
        authorizationId: granted.authorizationId,
        alreadyGranted: granted.alreadyGranted,
        alreadyResolved: granted.alreadyResolved,
        resumed: granted.resumed,
        taskVersion: granted.taskVersion,
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return {
        ok: false,
        decision,
        taskId: taskIdText,
        taskVersion: Number(getTaskRecord(this.requireStore(endpoint), taskIdText)?.taskVersion ?? 0),
        error: {
          code: typeof code === 'string' ? code : 'bus/authorization-failed',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }

  async approveCompletion(
    taskId?: string,
    approvedBy?: string,
    commandId?: string,
    expectedTaskVersion?: number,
    sessionId?: string,
    topic?: string
  ): Promise<ApproveCompletionResponse> {
    const endpoint = 'bus/approveCompletion'
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    if (expectedTaskVersion !== undefined && (!Number.isInteger(expectedTaskVersion) || expectedTaskVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const declaredSessionId = this.declaredSessionArg(endpoint, sessionId)
    const actorSessionId = this.requireActorSession(endpoint, declaredSessionId)
    this.assertActorTopic(endpoint, actorSessionId, topic)
    const taskSessionId = this.decisionSessionOf(taskId, declaredSessionId, endpoint)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    const runtime = this.runtimeOf(endpoint)
    const liveAgent = await this.liveAgentOf(taskSessionId, endpoint)
    try {
      const confirmed = await runtime.approveCompletion({
        sessionId: taskSessionId,
        taskId,
        ...(typeof approvedBy === 'string' && approvedBy.length > 0 ? { approvedBy } : { approvedBy: 'web' }),
        ...(commandId === undefined ? {} : { commandId }),
        ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
      })
      /**
       * 决定 B：「确认验收」之后按领域结果分流——
       * - 任务已收口为终态 `COMPLETED`（`completed:true` / 幂等重放）→ **不唤醒模型**；
       * - 验收后仍有后续步骤（`completed:false` 且 `hasRemainingSteps:true`）→ 自动续跑一轮，
       *   与授权批准 / 人工核验同口径（固定提示语，不伪造用户原话）。
       *
       * P1-1 / P2-4：同一 commandId 的重放（`deduplicated:true`）或收口失败（无剩余步骤）都不唤醒。
       */
      const stillRunning = (getTaskRecord(this.requireStore(endpoint), taskId)?.status ?? '').toUpperCase() === 'RUNNING'
      if (
        confirmed.deduplicated !== true
        && !confirmed.completed
        && confirmed.hasRemainingSteps === true
        && !confirmed.alreadyResolved
        && stillRunning
        && liveAgent !== undefined
      ) {
        void runtime.runTurn(liveAgent, '（人工验收已确认，请接着完成剩下的步骤）', { expectedTaskId: taskId }).catch((error: unknown) => {
          process.stderr.write(`[event-bus] 验收后续跑失败：${error instanceof Error ? error.message : String(error)}\n`)
        })
      }
      return {
        ok: true,
        taskId: confirmed.taskId,
        sessionId: taskSessionId,
        stepIds: confirmed.stepIds,
        acceptance: confirmed.acceptance,
        completed: confirmed.completed,
        alreadyResolved: confirmed.alreadyResolved,
        ...(confirmed.hasRemainingSteps === undefined ? {} : { hasRemainingSteps: confirmed.hasRemainingSteps }),
        ...(confirmed.deduplicated === undefined ? {} : { deduplicated: confirmed.deduplicated }),
        ...(confirmed.reason === undefined ? {} : { reason: confirmed.reason }),
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return {
        ok: false,
        taskId,
        error: {
          code: typeof code === 'string' ? code : 'bus/approve-completion-failed',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }

  /**
   * `bus/verifierHumanResolve(request)`（G19）：HUMAN 验证器待决的人工决断入口。
   *
   * 薄壳：真正写库是领域命令 `verifier.human_resolve`；运行时负责找 PENDING_HUMAN 记录、
   * 版本门、步骤 CHECKED / FAILED 与任务恢复。批准 / 拒绝后自动续跑一轮（与授权批准同口径）。
   */
  async verifierHumanResolve(request?: VerifierHumanResolveRequest): Promise<VerifierHumanResolveResponse> {
    const endpoint = 'bus/verifierHumanResolve'
    if (!isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const taskId = typeof request.taskId === 'string' ? request.taskId.trim() : ''
    if (taskId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    const verdict = typeof request.verdict === 'string' ? request.verdict.toUpperCase() : ''
    if (verdict !== 'PASS' && verdict !== 'FAIL') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: verdict 必须是 PASS / FAIL`, { endpoint })
    }
    const reason = typeof request.reason === 'string' ? request.reason.trim() : ''
    if (verdict === 'FAIL' && reason.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: FAIL 必须给非空理由`, { endpoint })
    }
    const resultId = typeof request.resultId === 'string' && request.resultId.trim().length > 0 ? request.resultId.trim() : undefined
    const stepId = typeof request.stepId === 'string' && request.stepId.trim().length > 0 ? request.stepId.trim() : undefined
    const verifierId = typeof request.verifierId === 'string' && request.verifierId.trim().length > 0 ? request.verifierId.trim() : undefined
    if (resultId === undefined && stepId === undefined && verifierId === undefined) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: resultId / stepId / verifierId 至少给一个`, { endpoint })
    }
    if (request.commandId !== undefined && (typeof request.commandId !== 'string' || request.commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    if (request.expectedTaskVersion !== undefined
      && (!Number.isInteger(request.expectedTaskVersion) || request.expectedTaskVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const declaredSessionId = this.declaredSessionArg(endpoint, request.actorSessionId)
    const actorSessionId = this.requireActorSession(endpoint, declaredSessionId)
    this.assertActorTopic(endpoint, actorSessionId, request.topic)
    const taskSessionId = this.decisionSessionOf(taskId, declaredSessionId, endpoint)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    const runtime = this.runtimeOf(endpoint)
    if (runtime.verifierHumanResolve === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持人工核验决断`, { endpoint })
    }
    const liveAgent = await this.liveAgentOf(taskSessionId, endpoint)
    try {
      const resolved = runtime.verifierHumanResolve!({
        sessionId: taskSessionId,
        taskId,
        ...(resultId === undefined ? {} : { resultId }),
        ...(stepId === undefined ? {} : { stepId }),
        ...(verifierId === undefined ? {} : { verifierId }),
        verdict,
        ...(reason.length === 0 ? {} : { reason }),
        ...(request.commandId === undefined ? {} : { commandId: request.commandId }),
        ...(request.expectedTaskVersion === undefined ? {} : { expectedTaskVersion: request.expectedTaskVersion }),
      })
      /**
       * 决断后自动续跑一轮（只有确实离开 WAITING_HUMAN 且不是幂等重放时）：
       * PASS / FAIL 都让模型继续（FAIL 是「返修后重新验证」的合法路径）。
       */
      if (resolved.taskStatus === 'RUNNING' && !resolved.alreadyResolved && liveAgent !== undefined) {
        const text = verdict === 'PASS'
          ? '（人工核验 PASS，继续任务）'
          : `（人工核验 FAIL：${reason}。请返修后重新验证）`
        void runtime.runTurn(liveAgent, text).catch((error: unknown) => {
          process.stderr.write(`[event-bus] 人工核验后续跑失败：${error instanceof Error ? error.message : String(error)}\n`)
        })
      }
      return {
        ok: true,
        taskId: resolved.taskId,
        resultId: resolved.resultId,
        stepId: resolved.stepId,
        verdict: resolved.verdict,
        stepStatus: resolved.stepStatus,
        taskStatus: resolved.taskStatus,
        taskVersion: resolved.taskVersion,
        alreadyResolved: resolved.alreadyResolved,
      }
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code?: unknown }).code) : 'bus/verifier-human-failed'
      return {
        ok: false,
        taskId,
        ...(resultId === undefined ? {} : { resultId }),
        ...(stepId === undefined ? {} : { stepId }),
        verdict: verdict as 'PASS' | 'FAIL',
        taskVersion: Number(getTaskRecord(this.requireStore(endpoint), taskId)?.taskVersion ?? 0),
        alreadyResolved: false,
        error: { code, message: error instanceof Error ? error.message : String(error) },
      }
    }
  }

  async resumeTask(
    taskId?: string,
    commandId?: string,
    expectedTaskVersion?: number,
    sessionId?: string,
    topic?: string,
    retryBasis?: unknown
  ): Promise<ResumeTaskResponse> {
    const endpoint = 'bus/resumeTask'
    if (typeof taskId !== 'string' || taskId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    if (expectedTaskVersion !== undefined && (!Number.isInteger(expectedTaskVersion) || expectedTaskVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const basis = this.retryBasisArgOf(retryBasis, endpoint)
    const declaredSessionId = this.declaredSessionArg(endpoint, sessionId)
    const actorSessionId = this.requireActorSession(endpoint, declaredSessionId)
    this.assertActorTopic(endpoint, actorSessionId, topic)
    const taskSessionId = this.decisionSessionOf(taskId, declaredSessionId, endpoint)
    this.assertTaskWriteActor(endpoint, taskId, actorSessionId, { allowUnclaimed: true })
    const runtime = this.runtimeOf(endpoint)
    /**
     * 决定 B：「继续任务」成功后自动唤醒所属会话续跑一轮（与授权批准 / 人工核验同口径）。
     * 先尽量拉活目标会话：拿不到活 agent（归档 / resume 失败）就不续跑，绝不退回默认会话。
     */
    const liveAgent = await this.liveAgentOf(taskSessionId, endpoint)
    try {
      const resumed = runtime.resumeWaiting({
        sessionId: taskSessionId,
        taskId,
        ...(commandId === undefined ? {} : { commandId }),
        ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
        ...(basis === undefined ? {} : { retryBasis: basis }),
      })
      /** 只有确实从 WAITING_HUMAN 迁回 RUNNING 且不是幂等重放时才起轮（P1-1：同 commandId 重放不重复唤醒）。 */
      if (resumed.resumed && !resumed.alreadyResolved && resumed.deduplicated !== true && liveAgent !== undefined) {
        void runtime.runTurn(liveAgent, '（已点「继续任务」，请接着完成剩下的工作）', { expectedTaskId: taskId }).catch((error: unknown) => {
          process.stderr.write(`[event-bus] 继续任务后续跑失败：${error instanceof Error ? error.message : String(error)}\n`)
        })
      }
      return {
        ok: true,
        taskId: resumed.taskId,
        sessionId: taskSessionId,
        resumed: resumed.resumed,
        alreadyResolved: resumed.alreadyResolved,
        taskVersion: resumed.taskVersion,
        ...(resumed.deduplicated === undefined ? {} : { deduplicated: resumed.deduplicated }),
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return {
        ok: false,
        taskId,
        error: {
          code: typeof code === 'string' ? code : 'bus/resume-failed',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
  }

  /**
   * `bus/taskCancel(taskId, expectedTaskVersion?, reason?, commandId?, actorSessionId?, topic?)`（HMI-2）：
   * 用户侧任务取消的**唯一**写入口（网页「取消任务」与 REPL `/cancel` 共用同一条运行时路径）。
   *
   * 三条口径：
   * 1. **薄壳**：状态机（→ CANCELLING → CANCELLED）、活跃 Run 强杀、租约释放、claim 收口、
   *    步骤收口、问题取消、审计全在 `TaskRuntime.cancelTask`；这里只做 wire 校验、actor /
   *    claim authority 门与幂等回执。
   * 2. **结构化拒绝**：不在可取消状态 → `ok:false + task/undoable-state + state`；版本冲突 →
   *    `ok:false + EXIT_STALE_VERSION + latestVersion`。两者都不写任何行、不抛业务错误。
   * 3. **幂等**：`commandId` 命中 `client_commands` 直接回首次回执；CANCELLING 的重复取消由
   *    运行时返回当前状态（不排队第二次）。
   */
  async taskCancel(
    taskId?: string,
    expectedTaskVersion?: number,
    reason?: string,
    commandId?: string,
    actorSessionId?: string,
    topic?: string
  ): Promise<TaskCancelResponse> {
    const endpoint = 'bus/taskCancel'
    const id = typeof taskId === 'string' ? taskId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    if (expectedTaskVersion !== undefined && (!Number.isInteger(expectedTaskVersion) || expectedTaskVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数（可省略）`, { endpoint })
    }
    if (reason !== undefined && typeof reason !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: reason 必须是字符串（可省略）`, { endpoint })
    }
    if (reason !== undefined && reason.trim().length > 500) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: reason 最长 500 字符`, { endpoint })
    }
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    this.assertTaskWriteActor(endpoint, id, actor, { allowUnclaimed: true })
    const runtime = this.runtimeOf(endpoint)
    if (runtime.taskCancel === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持取消任务`, { endpoint })
    }
    const receipt = this.decisionCommandReceipt(endpoint, commandId, {
      taskId: id,
      expectedTaskVersion: expectedTaskVersion ?? null,
      reason: reason ?? null,
      actorSessionId: actor,
    }, () => {
      const result = runtime.taskCancel!({
        taskId: id,
        ...(expectedTaskVersion === undefined ? {} : { expectedTaskVersion }),
        ...(reason === undefined ? {} : { reason }),
        actorSessionId: actor,
        source: 'web',
      })
      return {
        ok: result.ok,
        taskId: result.taskId,
        state: result.state,
        taskVersion: result.taskVersion,
        cancelledRuns: [...result.cancelledRuns],
        releasedClaimId: result.releasedClaimId,
        ...(result.error === undefined ? {} : { error: result.error }),
        ...(result.latestVersion === undefined ? {} : { latestVersion: result.latestVersion }),
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  async attachImage(name?: string, dataBase64?: string, mimeType?: string): Promise<AttachImageResponse> {
    const endpoint = 'bus/attachImage'
    const seam = this.attachmentSeam()
    if (seam === undefined) {
      throw new RemoteError(
        'bus/attachment-unavailable',
        `${endpoint}: 组合里没有附件服务（需要带持久化的组合：attachment-local 行）`,
        { endpoint },
      )
    }
    const declaredType = typeof mimeType === 'string' ? mimeType : ''
    if (!(ATTACH_IMAGE_MEDIA_TYPES as readonly string[]).includes(declaredType)) {
      throw new RemoteError(
        'bus/invalid-args',
        `${endpoint}: mimeType 必须是 ${ATTACH_IMAGE_MEDIA_TYPES.join(' / ')}（收到 ${JSON.stringify(mimeType)}）`,
        { endpoint },
      )
    }
    const encoded = typeof dataBase64 === 'string' ? dataBase64 : ''
    if (!isCanonicalBase64(encoded)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: dataBase64 不是合法 base64`, { endpoint })
    }
    const bytes = Buffer.from(encoded, 'base64')
    if (bytes.byteLength === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 图片字节为空`, { endpoint })
    }
    if (bytes.byteLength > seam.imageLimits.maxImageBytes) {
      throw new RemoteError(
        'bus/attachment-invalid',
        `${endpoint}: 图片 ${bytes.byteLength} 字节超过上限 ${seam.imageLimits.maxImageBytes}`,
        { endpoint, reason: 'IMAGE_TOO_LARGE' },
      )
    }
    try {
      const ref = await seam.saveImage({
        data: bytes,
        mediaType: declaredType,
        ...(typeof name === 'string' && name.length > 0 ? { name } : {}),
      })
      webAttachmentRegistry.remember(ref)
      return {
        attachmentId: ref.attachmentId,
        width: ref.width,
        height: ref.height,
        scaled: ref.originalDimensions !== undefined,
      }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      const reason = typeof code === 'string' ? code : 'ATTACHMENT_WRITE_FAILED'
      throw new RemoteError(
        'bus/attachment-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason },
      )
    }
  }

  registeredFileSummary(attachmentId: string): FileAttachmentSummary | undefined {
    return webFileAttachmentRegistry.resolve(attachmentId)
  }

  async attachFile(name?: string, dataBase64?: string, mimeType?: string): Promise<AttachFileResponse> {
    void mimeType // 不信任浏览器声明的 MIME；由后端「后缀 + 文件头」双重判定。
    const endpoint = 'bus/attachFile'
    const seam = this.attachmentSeam()
    const reader = this.documentReaderSeam()
    if (seam === undefined || reader === undefined) {
      throw new RemoteError(
        'bus/attachment-unavailable',
        `${endpoint}: 文件读取或附件服务未挂载`,
        { endpoint },
      )
    }
    const trimmedName = typeof name === 'string' ? name.trim() : ''
    if (trimmedName.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 缺少文件名 name`, { endpoint })
    }
    const encoded = typeof dataBase64 === 'string' ? dataBase64 : ''
    const bytes = encoded.length === 0
      ? new Uint8Array(0)
      : (() => {
          if (!isCanonicalBase64(encoded)) {
            throw new RemoteError('bus/invalid-args', `${endpoint}: dataBase64 不是合法 base64`, { endpoint })
          }
          return Buffer.from(encoded, 'base64')
        })()
    if (bytes.byteLength > MAX_FILE_ATTACHMENT_BYTES) {
      throw new RemoteError(
        'bus/attachment-invalid',
        `文件太大（当前 ${Math.round(bytes.byteLength / (1024 * 1024))} MB），单个文件不能超过 ${Math.round(MAX_FILE_ATTACHMENT_BYTES / (1024 * 1024))} MB`,
        { endpoint, reason: 'FILE_TOO_LARGE' },
      )
    }
    try {
      const doc = await reader.admitAndParseFile({ name: trimmedName, bytes })
      webFileAttachmentRegistry.remember(toFileAttachmentSummary(doc))
      return {
        attachmentId: doc.attachmentId,
        name: doc.name,
        bytes: doc.bytes,
        kind: doc.kind,
        unitCount: doc.unitCount,
        unitLabel: doc.unitLabel,
        ...(doc.readableCount === undefined ? {} : { readableCount: doc.readableCount }),
        noticeKind: doc.noticeKind,
        ...(doc.scannedPageCount !== undefined && doc.scannedPageCount > 0
          ? { scannedPageCount: doc.scannedPageCount }
          : {}),
        ...(doc.embeddedImageCount !== undefined && doc.embeddedImageCount > 0
          ? { embeddedImageCount: doc.embeddedImageCount }
          : {}),
        truncated: doc.truncated,
      }
    } catch (error) {
      if (error instanceof DocumentReadError) {
        throw new RemoteError(
          'bus/attachment-invalid',
          error.userMessage,
          {
            endpoint,
            reason: error.code,
            ...(error.technicalDetail === undefined ? {} : { detail: error.technicalDetail }),
          },
        )
      }
      const code = (error as { code?: unknown }).code
      const reason = typeof code === 'string' ? code : 'ATTACHMENT_WRITE_FAILED'
      throw new RemoteError(
        'bus/attachment-invalid',
        error instanceof Error ? error.message : String(error),
        { endpoint, reason },
      )
    }
  }


  /**
   * `bus/scenarios()`：场景模板 + 工作区 + 每工作区当前有效配置的**只读预览**。
   *
   * 为什么只读：配置的唯一写入路径是领域命令（`scenario.*` / `workspace.*`），
   * 面板只能投影它们；库内配置不合法时 fail loud（`bus/config-invalid`），不静默降级。
   * 真正生效的配置永远以任务 PolicySnapshot 为准，这里的 `resolved` 只是「下次建任务会用哪份」。
   */
  scenarios(): ScenariosResponse {
    const endpoint = 'bus/scenarios'
    const store = this.requireStore(endpoint)
    const presets = listScenarioPresetRecords(store)
    const byId = new Map(presets.map((preset) => [preset.scenarioId, preset]))
    const workspaces = listWorkspaceRecords(store)
    const displayNames = this.taskRuntime?.cloudWorkspaceDisplayNames?.() ?? {}
    return {
      generatedAt: Date.now(),
      presets: presets.map(presetView),
      workspaces: workspaces.map((workspace) => workspaceView(workspace, displayNames[workspace.workspaceId])),
      resolved: workspaces.map((workspace) => {
        const resolved = this.resolveWorkspaceConfigOf(store, workspace, byId, endpoint)
        return {
          workspaceId: workspace.workspaceId,
          scenarioId: workspace.scenarioId,
          scenarioVersion: resolved.preset.version,
          workspaceVersion: workspace.workspaceVersion,
          config: resolved.config,
          configHash: resolved.configHash,
        }
      }),
    }
  }

  /**
   * `bus/scenarioCreate({scenarioId, name, config?})`：纯配置创建场景（默认同建 1:1 工作区）。
   *
   * 授权口径（任务卡定案）：配置命令是**单用户本地部署**的 owner-only 通道，
   * 不加额外授权门（与看板批准 / 回答同一层）；真正的权限边界仍在沙箱与工具授权面。
   */
  scenarioCreate(
    scenarioId?: string,
    name?: string,
    config?: Record<string, unknown>
  ): ScenarioMutationResponse {
    const endpoint = 'bus/scenarioCreate'
    const store = this.requireStore(endpoint)
    const id = typeof scenarioId === 'string' ? scenarioId.trim() : ''
    const label = typeof name === 'string' ? name.trim() : ''
    if (id.length === 0 || label.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: scenarioId / name 必须是非空字符串`, { endpoint })
    }
    if (config !== undefined && (typeof config !== 'object' || config === null || Array.isArray(config))) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: config 必须是对象（可省略）`, { endpoint })
    }
    const result = this.domainOf(store).createScenario({
      scenarioId: id,
      name: label,
      workspaceRoot: DEFAULT_WORKSPACE_ROOT,
      ...(config === undefined ? {} : { config }),
    })
    if (!result.ok) {
      const latest = getScenarioPresetRecord(store, id)
      return {
        ok: false,
        error: result.error satisfies DomainErrorView,
        ...(latest === undefined ? {} : { latestVersion: latest.version }),
      }
    }
    // P1-1 · SCENARIO_CONFIG_CHANGED（web 创建场景路径）。
    try {
      this.publishOnDefaultTopic('SCENARIO_CONFIG_CHANGED', scenarioConfigChangedPayload({
        scenarioId: id,
        scenarioVersion: Number(result.result.version ?? 1),
        workspaceId: typeof result.result.workspaceId === 'string' ? result.result.workspaceId : id,
        workspaceVersion: 1,
        actor: 'USER',
        reason: 'scenario.create',
      }))
    } catch {
      // best-effort。
    }
    return { ok: true, result: result.result }
  }

  /** `bus/workspaceCreate({workspaceId, scenarioId, overrides?, workdir?})`：同场景多工作区的显式路径。 */
  workspaceCreate(
    workspaceId?: string,
    scenarioId?: string,
    overrides?: Record<string, unknown>,
    workdir?: string
  ): ScenarioMutationResponse {
    const endpoint = 'bus/workspaceCreate'
    const store = this.requireStore(endpoint)
    const id = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    const scenario = typeof scenarioId === 'string' ? scenarioId.trim() : ''
    if (id.length === 0 || scenario.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId / scenarioId 必须是非空字符串`, { endpoint })
    }
    if (overrides !== undefined && (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides))) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: overrides 必须是对象（可省略）`, { endpoint })
    }
    const result = this.domainOf(store).createWorkspace({
      workspaceId: id,
      scenarioId: scenario,
      workspaceRoot: DEFAULT_WORKSPACE_ROOT,
      ...(overrides === undefined ? {} : { overrides }),
      ...(typeof workdir === 'string' && workdir.trim().length > 0 ? { workdir: workdir.trim() } : {}),
    })
    if (!result.ok) {
      const latest = getWorkspaceRecord(store, id)
      return {
        ok: false,
        error: result.error satisfies DomainErrorView,
        ...(latest === undefined ? {} : { latestVersion: latest.workspaceVersion }),
      }
    }
    // P1-1 · SCENARIO_CONFIG_CHANGED（web 创建工作区路径）。
    try {
      this.publishOnDefaultTopic('SCENARIO_CONFIG_CHANGED', scenarioConfigChangedPayload({
        scenarioId: scenario,
        scenarioVersion: Number(getScenarioPresetRecord(store, scenario)?.version ?? 1),
        workspaceId: id,
        workspaceVersion: Number(result.result.workspaceVersion ?? 1),
        actor: 'USER',
        reason: 'workspace.create',
      }))
    } catch {
      // best-effort。
    }
    return { ok: true, result: result.result }
  }

  /**
   * `bus/scenarioUpdate({scenarioId, expectedVersion?, patch})`：= 领域 `scenario.update` 薄壳。
   *
   * 为什么是薄壳：网页要改「名称 / 状态 / 四个已接线配置键」，而领域命令早就在库里
   * （乐观锁 + 版本 +1 + `scenario.config.changed` 事件全由领域层负责）。这里不新增语义，
   * 只把 wire 参数翻成命令载荷、把领域拒绝原样回传。
   *
   * 三条口径：
   * 1. **`patch.config` 是整块替换**（不是合并）——调用方必须先读当前值、把改动 merge
   *    进去再整块提交，否则未展示的键（例如 `parameters.model.context_window_tokens`）
   *    会被静默清空；
   * 2. 版本过期 / 未知配置键 / 非法枚举 → `ok:false` + `error{code,message}` +
   *    `latestVersion`（前端可直接提示「已刷新到 vN」），**不写入**；
   * 3. `expectedVersion` 省略 = 以当前库内版本为期望（等价于「改我刚读到的那版」）；
   *    参数形状错误才抛 `bus/invalid-args`（不把形状错误混进领域拒绝）。
   */
  scenarioUpdate(
    scenarioId?: string,
    expectedVersion?: number,
    patch?: { name?: string; state?: 'ACTIVE' | 'DISABLED'; config?: Record<string, unknown> }
  ): ScenarioMutationResponse {
    const endpoint = 'bus/scenarioUpdate'
    const store = this.requireStore(endpoint)
    const id = typeof scenarioId === 'string' ? scenarioId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: scenarioId 必须是非空字符串`, { endpoint })
    }
    if (patch !== undefined && (typeof patch !== 'object' || patch === null || Array.isArray(patch))) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch 必须是对象（可省略）`, { endpoint })
    }
    const name = patch?.name
    const state = patch?.state
    const config = patch?.config
    if (name !== undefined && typeof name !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch.name 必须是字符串（可省略）`, { endpoint })
    }
    if (state !== undefined && state !== 'ACTIVE' && state !== 'DISABLED') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch.state 必须是 ACTIVE / DISABLED（可省略）`, { endpoint })
    }
    if (config !== undefined && (typeof config !== 'object' || config === null || Array.isArray(config))) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch.config 必须是对象（可省略；整块替换）`, { endpoint })
    }
    if (name === undefined && state === undefined && config === undefined) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch 至少需要 name / state / config 之一`, { endpoint })
    }
    if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const current = getScenarioPresetRecord(store, id)
    const expected = expectedVersion ?? current?.version ?? 0
    const result = this.domainOf(store).updateScenario(id, expected, {
      ...(name === undefined ? {} : { name }),
      ...(state === undefined ? {} : { state }),
      ...(config === undefined ? {} : { config }),
    })
    if (!result.ok) {
      const latest = getScenarioPresetRecord(store, id)
      return {
        ok: false,
        error: result.error satisfies DomainErrorView,
        ...(latest === undefined ? {} : { latestVersion: latest.version }),
      }
    }
    // 同值更新（changed:false）不是「配置变更」：领域层没写事件，这里也不广播假事实。
    if (result.result?.changed !== false) {
      const latest = getScenarioPresetRecord(store, id)
      try {
        this.publishOnDefaultTopic('SCENARIO_CONFIG_CHANGED', scenarioConfigChangedPayload({
          scenarioId: id,
          scenarioVersion: Number(latest?.version ?? result.result?.version ?? expected),
          actor: 'USER',
          reason: 'scenario.update',
        }))
      } catch {
        // best-effort。
      }
    }
    return { ok: true, result: result.result }
  }

  /**
   * `bus/workspaceUpdateConfig({workspaceId, expectedVersion?, overrides})`：
   * = 领域 `workspace.update_config` 薄壳（**整块替换** `overrides`）。
   *
   * 与 `scenarioUpdate` 同一套口径：未知键 / 非法枚举 / 版本过期走 `ok:false` +
   * `latestVersion`；`overrides` 必须是对象（清空全部覆盖传 `{}`，不是省略）。
   * 未展示的键（尤其 `parameters`）必须由调用方读回原值后原样带上。
   */
  workspaceUpdateConfig(
    workspaceId?: string,
    expectedVersion?: number,
    overrides?: Record<string, unknown>
  ): ScenarioMutationResponse {
    const endpoint = 'bus/workspaceUpdateConfig'
    const store = this.requireStore(endpoint)
    const id = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId 必须是非空字符串`, { endpoint })
    }
    if (overrides === undefined || typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
      throw new RemoteError(
        'bus/invalid-args',
        `${endpoint}: overrides 必须是对象（整块替换；清空全部覆盖传 {}，不能省略）`,
        { endpoint },
      )
    }
    if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const current = getWorkspaceRecord(store, id)
    const expected = expectedVersion ?? current?.workspaceVersion ?? 0
    const result = this.domainOf(store).updateWorkspaceConfig(id, expected, overrides)
    if (!result.ok) {
      const latest = getWorkspaceRecord(store, id)
      return {
        ok: false,
        error: result.error satisfies DomainErrorView,
        ...(latest === undefined ? {} : { latestVersion: latest.workspaceVersion }),
      }
    }
    if (result.result?.changed !== false) {
      const latest = getWorkspaceRecord(store, id)
      try {
        this.publishOnDefaultTopic('SCENARIO_CONFIG_CHANGED', scenarioConfigChangedPayload({
          scenarioId: latest?.scenarioId ?? current?.scenarioId ?? '',
          scenarioVersion: Number(getScenarioPresetRecord(store, latest?.scenarioId ?? '')?.version ?? 0),
          workspaceId: id,
          workspaceVersion: Number(latest?.workspaceVersion ?? result.result?.workspaceVersion ?? expected),
          actor: 'USER',
          reason: 'workspace.update_config',
        }))
      } catch {
        // best-effort。
      }
    }
    return { ok: true, result: result.result }
  }

  /**
   * `bus/fsBrowseDirectories({path?})`：**owner-only 本地目录浏览**（只读目录名）。
   *
   * 为什么需要：网页登记真实项目必须先把「选哪个文件夹」变成结构化事实，而不是让用户
   * 盲打绝对路径。本方法只列**一层子目录名**，不列文件、不读内容、不跟随符号链接；
   * 系统目录 / 家目录私有目录 / 密钥目录由 `workspace-register.ts` 硬拒绝。
   *
   * 鉴权：作为 `bus/*` 远程方法注册，继承 connection 的 owner cookie fence
   * （`/api/bus/*` 同一围栏）；只有本机 owner 能调用，没有新增授权路径。
   * `path` 省略 = 返回起点锚定集合（家目录 / Desktop / Documents / Downloads）。
   */
  fsBrowseDirectories(path?: string): FsBrowseDirectoriesResponse {
    const endpoint = 'bus/fsBrowseDirectories'
    if (path !== undefined && typeof path !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: path 必须是字符串（可省略）`, { endpoint })
    }
    return browseDirectories(path)
  }

  /**
   * `bus/projectRegister({workdir, name?, scenarioId?})`：**登记真实项目为 ACTIVE 工作区**。
   *
   * 组合选择（为什么不直接让网页调 `workspaceCreate`）：
   * - `workspace.create` 需要一个**已存在的 ACTIVE 场景**；网页让用户选场景只会增加一步
   *   无关决策。默认挂内置 `ws_code`（代码工坊），需要别的场景时仍可显式传 `scenarioId`；
   * - 网页不知道工作区 id 该叫什么，也不该为「同一目录重复点登记」造重复行。本方法负责
   *   派生 id、realpath 校验、同 workdir 幂等（返回既有工作区且 `created:false`）；
   * - 真正的写入仍是既有领域命令 `workspace.create`（`this.workspaceCreate`），事件广播
   *   也复用同一条 `SCENARIO_CONFIG_CHANGED` 路径——没有第二条写通道。
   *
   * 失败语义：参数形状错误 → `bus/invalid-args`（抛）；路径 / 场景 / 域层拒绝 →
   * `ok:false` + `workspace-register/*` 结构化错误（网页原样展示）。
   */
  projectRegister(workdir?: string, name?: string, scenarioId?: string): ProjectRegisterResponse {
    const endpoint = 'bus/projectRegister'
    const store = this.requireStore(endpoint)
    if (workdir !== undefined && typeof workdir !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workdir 必须是字符串`, { endpoint })
    }
    if (typeof workdir !== 'string' || workdir.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workdir 必须是非空绝对路径`, { endpoint })
    }
    if (name !== undefined && typeof name !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: name 必须是字符串（可省略）`, { endpoint })
    }
    if (scenarioId !== undefined && typeof scenarioId !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: scenarioId 必须是字符串（可省略）`, { endpoint })
    }
    const checked = validateProjectWorkdir(workdir)
    if (!checked.ok) return { ok: false, error: checked.error }

    const scenario = typeof scenarioId === 'string' && scenarioId.trim().length > 0
      ? scenarioId.trim()
      : DEFAULT_PROJECT_SCENARIO_ID
    const preset = getScenarioPresetRecord(store, scenario)
    if (preset === undefined) {
      return {
        ok: false,
        error: {
          code: 'workspace-register/scenario-not-found',
          message: `场景 ${scenario} 不存在：登记新项目默认挂内置 ws_code；请先确认场景存在`,
        },
      }
    }
    if (preset.state !== 'ACTIVE') {
      return {
        ok: false,
        error: {
          code: 'workspace-register/scenario-inactive',
          message: `场景 ${scenario} 当前状态是 ${preset.state}：停用场景下不能登记新工作区`,
        },
      }
    }

    const existing = findWorkspaceByWorkdir(store, checked.workdir)
    if (existing !== undefined) {
      if (existing.state !== 'ACTIVE') {
        return {
          ok: false,
          error: {
            code: 'workspace-register/archived',
            message: `该目录已登记为工作区 ${existing.workspaceId}，但当前状态是 ${existing.state}：先恢复 ACTIVE 再建编码任务`,
          },
        }
      }
      return {
        ok: true,
        result: {
          workspaceId: existing.workspaceId,
          scenarioId: existing.scenarioId,
          workdir: existing.workdir,
          state: existing.state,
          created: false,
          alreadyRegistered: true,
        },
      }
    }

    const id = deriveWorkspaceId(typeof name === 'string' ? name : '', checked.workdir, (candidate) =>
      getWorkspaceRecord(store, candidate) !== undefined)
    const created = this.workspaceCreate(id, scenario, undefined, checked.workdir)
    if (!created.ok) {
      return {
        ok: false,
        error: {
          code: 'workspace-register/rejected',
          message: created.error?.message ?? `工作区 ${id} 登记被领域层拒绝`,
        },
      }
    }
    return {
      ok: true,
      result: {
        workspaceId: id,
        scenarioId: scenario,
        workdir: checked.workdir,
        state: 'ACTIVE',
        created: true,
        alreadyRegistered: false,
      },
    }
  }

  /**
   * `bus/cloudWorkspaceCreate({name, sessionId?})`：云端托管**免路径**工作区。
   *
   * 用户只给一个友好名称；云端在内部受管目录 `<engineHome>/workspaces/<slug>-<hash>`
   * 建好隔离文件夹（`0700`，realpath 严格围栏在受管根内），复用既有 `projectRegister`
   * （同一条 `workspace.create` 领域写路径）登记进 `workspaces` 表（SQLite 零升版），
   * 并立即把当前会话绑定过去。
   *
   * 返回结构不含宿主机绝对路径（前端只展示名称）。
   */
  async cloudWorkspaceCreate(name?: string, sessionId?: string): Promise<CloudWorkspaceCreateResponse> {
    const endpoint = 'bus/cloudWorkspaceCreate'
    const session = optionalSessionArg(sessionId, endpoint)
    const display = typeof name === 'string' ? name.trim() : ''
    if (display.length === 0) {
      return { ok: false, code: 'bus/cloud-workspace-invalid-name', message: '请填写工作区名称（不能为空）' }
    }
    if ([...display].length > 64) {
      return { ok: false, code: 'bus/cloud-workspace-invalid-name', message: '工作区名称最多 64 个字符' }
    }
    if (/[\u0000-\u001f\u007f]/u.test(display)) {
      return { ok: false, code: 'bus/cloud-workspace-invalid-name', message: '工作区名称不能包含控制字符' }
    }
    if (display.includes('/') || display.includes('\\') || display.includes('..')) {
      return { ok: false, code: 'bus/cloud-workspace-invalid-name', message: '工作区名称不能包含路径分隔符（/、\\）或「..」' }
    }
    const runtime = this.taskRuntime
    if (runtime?.cloudWorkspaceCreate === undefined) {
      return { ok: false, code: 'bus/runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      return await runtime.cloudWorkspaceCreate(session ?? WEB_DEFAULT_SESSION_ID, display)
    } catch {
      /**
       * 外层兜底：系统异常（`EACCES` / `ENOENT` / `realpath` 失败等）的 `message`
       * 常常带宿主机绝对路径（`/home/ubuntu/...` / `~/...`），原样透传等于把
       * 服务器目录结构发给浏览器。这里只回脱敏后的通用中文原因。
       */
      return {
        ok: false,
        code: 'bus/cloud-workspace-create-failed',
        message: '创建托管工作区失败（云端内部错误）：请稍后重试，或检查引擎目录权限',
      }
    }
  }

  /**
   * `bus/workspaceGitInspect({workdir?, workspaceId?, targetCommit?, compareCommit?})`：
   * 工作区真实 Git 状态、未提交差异与提交历史审阅。
   */
  workspaceGitInspect(input?: WorkspaceGitInspectInput): WorkspaceGitInspectResponse {
    const endpoint = 'bus/workspaceGitInspect'
    const store = this.requireStore(endpoint)
    return inspectWorkspaceGit({
      store,
      workspaceId: input?.workspaceId,
      workdir: input?.workdir,
      targetCommit: input?.targetCommit,
      compareCommit: input?.compareCommit,
    })
  }

  /**
   * `bus/policyApply({taskId, workspaceId?, expectedTaskVersion?})`：= 领域 `policy.take` 薄壳。
   *
   * 「显式应用」在本包与 take 合一（任务卡定案 3）：解析 → 固化不可变快照 → 移任务指针。
   * 有活跃 Run → 域层 `EXIT_PROTECTED_NODE`（不在这里抢跑或伪造成功）。
   */
  policyApply(taskId?: string, workspaceId?: string, expectedTaskVersion?: number, actorSessionId?: string, topic?: string): PolicyApplyResponse {
    const endpoint = 'bus/policyApply'
    const store = this.requireStore(endpoint)
    const id = typeof taskId === 'string' ? taskId.trim() : ''
    const workspace = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    if (id.length === 0 || workspace.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId / workspaceId 必须是非空字符串`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    const task = getTaskRecord(store, id)
    if (task === undefined) {
      throw new RemoteError('bus/task-not-found', `${endpoint}: 任务不存在 ${id}`, { endpoint, taskId: id })
    }
    this.assertTaskWriteActor(endpoint, task.id, actor, { allowUnclaimed: true })
    const expected = expectedTaskVersion ?? task.taskVersion
    if (!Number.isInteger(expected) || expected < 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedTaskVersion 必须是非负整数`, { endpoint })
    }
    /**
     * 修单 G3：库内引用破损（工作区指向不存在的场景 / 配置非法）是 `DomainIntegrityError`——
     * 它是「库需要人看」而不是「命令被拒」，但**不能露出 gateway/internal**：面板要拿到
     * 结构化原因才知道该修什么。域层拒绝（EXIT_*）照旧走 result 回执，不在这里翻译。
     */
    let result: ReturnType<TaskDomain['takePolicy']>
    try {
      result = this.domainOf(store).takePolicy(task.id, expected, { workspaceId: workspace })
    } catch (error) {
      if (error instanceof DomainIntegrityError) {
        throw new RemoteError('bus/config-invalid', `${endpoint}: ${error.message}`, {
          endpoint,
          reason: 'INTEGRITY',
        })
      }
      throw error
    }
    if (!result.ok) {
      const latest = getTaskRecord(store, task.id)
      return {
        ok: false,
        error: result.error satisfies DomainErrorView,
        ...(latest === undefined ? {} : { latestTaskVersion: latest.taskVersion }),
      }
    }
    return { ok: true, result: result.result }
  }


  /**
   * `bus/configProjection({workspaceId?, taskId?})`：六类配置的完整读投影（契约 §3）。
   *
   * 实现唯一在 `config-projection.ts`；这里只做 wire 参数校验 + 结构化错误映射。
   * 空态（未绑定 / 工作区不存在）是**数据**（`scope.state`），不是错误；
   * 库内配置非法才 fail loud（`bus/config-invalid`），不静默降级成「没配置」。
   */
  configProjection(workspaceId?: string, taskId?: string): ConfigProjectionResponse {
    const endpoint = 'bus/configProjection'
    const store = this.requireStore(endpoint)
    if (workspaceId !== undefined && (typeof workspaceId !== 'string' || workspaceId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId 必须是非空字符串（可省略）`, { endpoint })
    }
    if (taskId !== undefined && (typeof taskId !== 'string' || taskId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串（可省略）`, { endpoint })
    }
    const workspace = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    const task = typeof taskId === 'string' ? taskId.trim() : ''
    try {
      return readConfigProjection({
        store,
        ...(workspace === '' ? {} : { workspaceId: workspace }),
        ...(task === '' ? {} : { taskId: task }),
      })
    } catch (error) {
      if (!(error instanceof ConfigProjectionError)) throw error
      const message = `${endpoint}: ${error.message}`
      if (error.code === 'bus/task-not-found') {
        throw new RemoteError('bus/task-not-found', message, { endpoint, taskId: task })
      }
      if (error.code === 'bus/config-invalid') {
        const reason = typeof error.detail?.['reason'] === 'string' ? error.detail['reason'] : 'CONFIG_INVALID'
        throw new RemoteError('bus/config-invalid', message, { endpoint, reason })
      }
      throw new RemoteError('bus/invalid-args', message, { endpoint })
    }
  }

  /**
   * `bus/configApply({workspaceId, expectedWorkspaceVersion?})`：显式应用（契约 §4）。
   *
   * 接 `applyPolicyContinuation` 的 checkpoint 安全点编排，**不是** `bus/policyApply` 的薄壳：
   * 活跃 Run / 多 RUNNING / 人工等待点 / 在途 ToolCall → 返回 `ok:false` + 结构化原因
   * （不自动重试、不伪报已完整应用）。会话按当前 topic 解析（与授权 / 恢复同一入口口径），
   * 任务由运行时当前存活任务决定（`applyPolicyContinuation` 的既定语义）。
   */
  configApply(workspaceId?: string, expectedWorkspaceVersion?: number): ConfigApplyResponse {
    const endpoint = 'bus/configApply'
    const store = this.requireStore(endpoint)
    const workspace = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    if (workspace.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId 必须是非空字符串`, { endpoint })
    }
    if (expectedWorkspaceVersion !== undefined
      && (!Number.isInteger(expectedWorkspaceVersion) || expectedWorkspaceVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedWorkspaceVersion 必须是非负整数（可省略）`, { endpoint })
    }
    // 组合能力先判：没有运行时 = 不能做 checkpoint 接续（比 topic 错误更能说明真实原因）。
    const seam = this.taskRuntime
    if (seam?.applyPolicyContinuation === undefined) {
      throw new RemoteError(
        'bus/runtime-unavailable',
        `${endpoint}: 当前组合没有挂任务运行时（显式应用需要 checkpoint 接续）`,
        { endpoint },
      )
    }
    const sessionId = this.sessionIdForTopic(endpoint)
    const continuation = {
      applyPolicyContinuation: (targetSession: string, options: { taskId?: string; workspaceId?: string; reason?: string }) =>
        seam.applyPolicyContinuation!(targetSession, options),
    }
    try {
      return applyConfig({
        store,
        sessionId,
        workspaceId: workspace,
        ...(expectedWorkspaceVersion === undefined ? {} : { expectedWorkspaceVersion }),
        runtime: continuation,
      })
    } catch (error) {
      if (!(error instanceof ConfigApplyError)) throw error
      if (error.code === 'bus/workspace-not-found') {
        throw new RemoteError('bus/workspace-not-found', `${endpoint}: ${error.message}`, {
          endpoint,
          workspaceId: workspace,
        })
      }
      throw new RemoteError(error.code, `${endpoint}: ${error.message}`, { endpoint })
    }
  }

  /**
   * `bus/workspaceBinding()`：会话工作区绑定视图（`BOUND` / `UNBOUND` / `UNAVAILABLE`）。
   * 写面与 `/use` 同源（`session_settings.workspace_binding`），读面不伪造可用的工作区。
   */
  workspaceBinding(): WorkspaceBindingSeamView {
    const endpoint = 'bus/workspaceBinding'
    const runtime = this.requireWorkspaceBinding(endpoint, 'workspaceBinding')
    // 绑定是**会话属性**：按当前 topic 解析，和授权 / 显式应用同一入口口径（不固定 web-default）。
    return runtime.workspaceBinding!(this.sessionIdForTopic(endpoint))
  }

  /** `bus/workspaceBind({workspaceId})`：与 `/use <id>` 同一写面；拒绝返回结构化原因。 */
  async workspaceBind(workspaceId?: string): Promise<WorkspaceBindSeamResult> {
    const endpoint = 'bus/workspaceBind'
    const id = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId 必须是非空字符串`, { endpoint })
    }
    const runtime = this.requireWorkspaceBinding(endpoint, 'workspaceBind')
    return await runtime.workspaceBind!(id, this.sessionIdForTopic(endpoint))
  }

  /** `bus/workspaceUnbind()`：与 `/use off` 同一写面（删持久键 + 清内存态；重复解绑幂等）。 */
  workspaceUnbind(): WorkspaceBindingSeamView {
    const endpoint = 'bus/workspaceUnbind'
    const runtime = this.requireWorkspaceBinding(endpoint, 'workspaceUnbind')
    return runtime.workspaceUnbind!(this.sessionIdForTopic(endpoint))
  }

  /** 绑定 seam 解析：没有运行时 / 老组合没挂这三个方法都如实拒绝，不伪造空绑定。 */
  private requireWorkspaceBinding(
    endpoint: string,
    method: 'workspaceBinding' | 'workspaceBind' | 'workspaceUnbind',
  ): TaskRuntimeSeam {
    const runtime = this.runtimeOf(endpoint)
    if (runtime[method] === undefined) {
      throw new RemoteError(
        'bus/runtime-unavailable',
        `${endpoint}: 当前组合的任务运行时没有挂工作区绑定写面（${method}）`,
        { endpoint },
      )
    }
    return runtime
  }


  async setCrossProviderFailover(enabled: boolean, sessionId?: string) {
    const endpoint = 'bus/setCrossProviderFailover'
    const session = optionalSessionArg(sessionId, endpoint)
    if (typeof enabled !== 'boolean') throw new RemoteError('bus/invalid-args', '请明确开启或关闭跨服务商切换', { endpoint })
    const runtime = this.taskRuntime
    if (!runtime?.setCrossProviderFailover) throw new RemoteError('bus/runtime-unavailable', '当前无法设置跨服务商切换', { endpoint })
    try {
      return await runtime.setCrossProviderFailover(enabled, session)
    } catch (error) {
      throw new RemoteError('bus/model-invalid', error instanceof Error ? error.message : '跨服务商切换设置失败', { endpoint, reason: 'CROSS_PROVIDER_FAILOVER_REJECTED' })
    }
  }

  async setFallbackModel(routeId: string | null, sessionId?: string): Promise<{ ok: boolean; fallbackRouteId: string | null }> {
    const endpoint = 'bus/setFallbackModel'
    const session = optionalSessionArg(sessionId, endpoint)
    if (routeId !== null && (typeof routeId !== 'string' || !routeId.trim())) {
      throw new RemoteError('bus/invalid-args', '请指定备用模型，或选择关闭', { endpoint })
    }
    const runtime = this.taskRuntime
    if (!runtime?.setFallbackModel) throw new RemoteError('bus/runtime-unavailable', '当前未启用备用模型设置', { endpoint })
    try {
      return await runtime.setFallbackModel(routeId === null ? null : routeId.trim(), session)
    } catch (error) {
      throw new RemoteError('bus/model-invalid', error instanceof Error ? error.message : '备用模型设置失败', { endpoint, reason: 'FALLBACK_MODEL_REJECTED' })
    }
  }

  /**
   * `bus/modelCatalog()`：网页模型选择入口的**只读**数据面（provider / 路由 / 模型 / 健康灯）。
   *
   * 为什么走运行时接缝而不是另建一套：模型清单与健康探测需要适配器注册表与凭证服务，
   * 只有 `TaskRuntime` 同时握着两者；事件总线不复制这份目录（不建第二事实源）。
   * 老组合没挂运行时 → `available:false` 如实返回（不冒充「没有可用模型」）。
   */
  async modelCatalog(sessionId?: string): Promise<ModelCatalogResponse> {
    const endpoint = 'bus/modelCatalog'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.modelCatalog === undefined) {
      return {
        available: false,
        reason: `${endpoint}: 当前组合没有挂任务运行时（模型目录不可用）`,
        generatedAt: Date.now(),
        providers: [],
        routes: [],
        models: [],
      }
    }
    try {
      return session === undefined ? await runtime.modelCatalog() : await runtime.modelCatalog(session)
    } catch (error) {
      // provider / 模型配置损坏属于「库或配置文件需要人看」，给结构化原因而不是 gateway 内部错误。
      throw new RemoteError(
        'bus/config-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'MODEL_CONFIG_INVALID' },
      )
    }
  }

  async sessionMeter(sessionId?: string, providerId?: string, modelId?: string, mode?: string): Promise<SessionMeterResponse> {
    const endpoint = 'bus/sessionMeter'
    const rawSid = typeof sessionId === 'string' ? sessionId.trim() : ''
    const session = rawSid.length > 0 ? rawSid : ''
    const runtime = this.taskRuntime
    if (runtime?.sessionMeter === undefined) {
      return {
        available: false,
        reason: `${endpoint}: 当前组合未启用费用与上下文计量服务`,
        snapshot: null,
      }
    }
    const cleanProvider = typeof providerId === 'string' && providerId.trim().length > 0 ? providerId.trim() : null
    const cleanModel = typeof modelId === 'string' && modelId.trim().length > 0 ? modelId.trim() : null
    const modeOverride = mode === 'assistant' || mode === 'workbench' ? mode : undefined
    try {
      const snapshot = await runtime.sessionMeter({
        sessionId: session,
        ...(cleanProvider === null ? {} : { providerId: cleanProvider }),
        ...(cleanModel === null ? {} : { modelId: cleanModel }),
        ...(modeOverride === undefined ? {} : { modeOverride }),
      })
      return { available: true, snapshot }
    } catch (error) {
      throw new RemoteError(
        'bus/session-meter-failed',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  costDashboard(period?: string, nowMs?: number): CostDashboardResponse {
    const endpoint = 'bus/costDashboard'
    const resolvedPeriod: CostDashboardPeriod =
      period === 'today' || period === '7d' || period === 'month' || period === 'last_month'
        ? period
        : period === undefined || period === ''
          ? 'month'
          : (() => {
              throw new RemoteError('bus/invalid-args', `${endpoint}: period 必须是 today / 7d / month / last_month`, { endpoint })
            })()
    if (nowMs !== undefined && (typeof nowMs !== 'number' || !Number.isFinite(nowMs) || nowMs <= 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: nowMs 必须是正时间戳（可省略）`, { endpoint })
    }
    const runtime = this.taskRuntime
    if (runtime?.costDashboard === undefined) {
      return {
        available: false,
        reason: `${endpoint}: 当前组合未启用费用统计服务`,
        snapshot: null,
      }
    }
    try {
      const snapshot = runtime.costDashboard({
        period: resolvedPeriod,
        ...(nowMs === undefined ? {} : { nowMs }),
      })
      return { available: true, snapshot }
    } catch (error) {
      throw new RemoteError(
        'bus/cost-dashboard-failed',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  costSettingsSave(patch?: Record<string, unknown>, note?: string, expectedVersion?: number): CostSettingsSaveResponse {
    const endpoint = 'bus/costSettingsSave'
    if (patch === undefined || typeof patch !== 'object' || patch === null || Array.isArray(patch)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch 必须是对象`, { endpoint })
    }
    if (note !== undefined && (typeof note !== 'string' || note.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: note 必须是非空字符串（可省略）`, { endpoint })
    }
    if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const runtime = this.taskRuntime
    if (runtime?.costSettingsSave === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    try {
      return runtime.costSettingsSave(patch as CostSettingsPatch, note, expectedVersion)
    } catch (error) {
      if ((error as { code?: unknown }).code === 'EXIT_STALE_VERSION') {
        const store = this.requireStore(endpoint)
        const latest = latestGuardrailConfigRecord(store)
        throw new RemoteError(
          'bus/guardrail-stale',
          `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
          { endpoint, latestVersion: latest?.version ?? null },
        )
      }
      throw new RemoteError(
        'bus/guardrail-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'COST_SETTINGS_REJECTED' },
      )
    }
  }

  private dailyCall<T>(endpoint: string, run: (port: AssistantDailyRpcPort) => T): T {
    try {
      const port = this.taskRuntime?.assistantDaily
      if (!port) throw new DailyInputError('当前未启用待办与记账。')
      return run(port)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const message = isDailyInputError(error) ? reason : '暂时无法操作待办与记账，请稍后重试。'
      throw new RemoteError('bus/assistant-daily-failed', message, { endpoint, reason })
    }
  }

  private assistantPort<K extends 'assistantSkills' | 'assistantCalendar' | 'assistantWatches' | 'assistantStt' | 'shareCapture' | 'assistantClippings' | 'assistantSearch'>(name: K) {
    const port = this.taskRuntime?.[name]
    if (!port) throw new Error('此功能仅在晓灵开放')
    return port
  }

  assistantSttGetConfig() { return this.assistantPort('assistantStt').getConfig() }
  assistantSttSaveConfig(input: SttInput) { return this.assistantPort('assistantStt').saveConfig(input) }
  assistantSttTest() { return this.assistantPort('assistantStt').testConnection() }
  assistantShareTokenGet() { return this.assistantPort('shareCapture').get() }
  assistantShareTokenRotate() { return this.assistantPort('shareCapture').rotate() }
  assistantShareTokenRevoke() { return this.assistantPort('shareCapture').revoke() }
  assistantSkillsBootstrap() {
    return this.assistantPort('assistantSkills').bootstrap()
  }
  assistantSkillsSave(input: PersonalSkillInput) {
    return this.assistantPort('assistantSkills').save(input)
  }
  assistantSkillsToggle(id: string, enabled: boolean) {
    return this.assistantPort('assistantSkills').toggle(id, enabled)
  }
  assistantSkillsRemove(id: string) {
    return this.assistantPort('assistantSkills').remove(id)
  }
  assistantSkillsImportMarkdown(markdown: string) {
    return this.assistantPort('assistantSkills').importMarkdown(markdown)
  }
  assistantSkillsExportMarkdown(id: string) {
    return this.assistantPort('assistantSkills').exportMarkdown(id)
  }
  assistantSkillsListRuns(skillId?: string, limit?: number) {
    return this.assistantPort('assistantSkills').listRuns(skillId, limit)
  }
  assistantSkillsRunNow(id: string) {
    return this.assistantPort('assistantSkills').runNow(id)
  }
  assistantSkillsBindSchedule(input: SkillScheduleBinding) {
    return this.assistantPort('assistantSkills').bindSchedule(input)
  }
  assistantSkillsUnbindSchedule(skillId: string) {
    return this.assistantPort('assistantSkills').unbindSchedule(skillId)
  }
  assistantSkillsUndoWrite(writeId: string): Promise<AssistantSkillsUndoResult> {
    return this.assistantPort('assistantSkills').undoWrite(writeId)
  }
  assistantCalendarBootstrap() {
    return this.assistantPort('assistantCalendar').bootstrap()
  }
  assistantCalendarUpsertSource(input: SourceInput) {
    return this.assistantPort('assistantCalendar').upsertSource(input)
  }
  assistantCalendarTestSource(input: SourceInput) {
    return this.assistantPort('assistantCalendar').testSource(input)
  }
  assistantCalendarRemoveSource(id: string) {
    return this.assistantPort('assistantCalendar').removeSource(id)
  }
  assistantCalendarSync(id: string) {
    return this.assistantPort('assistantCalendar').sync(id)
  }
  assistantCalendarList(input?: EventFilter) {
    return this.assistantPort('assistantCalendar').list(input)
  }
  assistantCalendarCreate(input: EventInput & { sessionId?: string }) {
    return this.assistantPort('assistantCalendar').mutate({ action: 'create', event: input }, input.sessionId || WEB_DEFAULT_SESSION_ID)
  }
  assistantCalendarUpdate(input: { id: string; patch: Partial<EventInput>; sessionId?: string }) {
    return this.assistantPort('assistantCalendar').mutate({ action: 'update', id: input.id, patch: input.patch }, input.sessionId || WEB_DEFAULT_SESSION_ID)
  }
  assistantCalendarCancel(input: { id: string; sessionId?: string }) {
    return this.assistantPort('assistantCalendar').mutate({ action: 'cancel', id: input.id }, input.sessionId || WEB_DEFAULT_SESSION_ID)
  }
  assistantWatchList(input?: { id?: string }) {
    const port = this.assistantPort('assistantWatches')
    return { items: port.list(), ...(input?.id ? { checks: port.history(input.id) } : {}) }
  }
  assistantWatchUpdate(input: { id: string; action: 'pause' | 'resume' | 'cancel' | 'delete' }) {
    return this.assistantPort('assistantWatches').update(input.id, input.action)
  }
  assistantWatchCheckNow(input: { id: string }) { return this.assistantPort('assistantWatches').checkNow(input.id) }
  assistantSearch(input: SearchInput) {
    const scopes = input.scopes ?? searchSources.filter(source =>
      (source !== 'calendar' || input.includeCalendar) && (source !== 'skills' || input.includeSkills))
    return this.assistantPort('assistantSearch')({ ...input, scopes })
  }
  assistantClippingsList(input?: ClippingSearchOptions & { query?: string }) {
    return { items: this.assistantPort('assistantClippings').search(input?.query, input) }
  }
  assistantClippingsDelete(input: { id: string }) { return this.assistantPort('assistantClippings').delete(input.id) }

  assistantDailyTodoList(input?: TodoFilter): DailyTodoListResponse {
    return this.dailyCall('bus/assistantDailyTodoList', port => ({ todos: port.listTodos(input) }))
  }

  assistantDailyTodoCreate(input: TodoInput) {
    return this.dailyCall('bus/assistantDailyTodoCreate', port => port.createTodo(input))
  }

  assistantDailyTodoUpdate(id: string, patch: TodoPatch) {
    return this.dailyCall('bus/assistantDailyTodoUpdate', port => port.updateTodo(id, patch))
  }

  assistantDailyTodoDelete(id: string) {
    return this.dailyCall('bus/assistantDailyTodoDelete', port => port.deleteTodo(id))
  }

  assistantDailyLedgerList(input?: LedgerFilter): DailyLedgerListResponse {
    return this.dailyCall('bus/assistantDailyLedgerList', port => {
      const entries = port.listLedger(input)
      const analytics = port.analyzeLedger(input, entries)
      const { month, totalExpenseCents, totalIncomeCents, balanceCents, expenseCount, incomeCount } = analytics
      const summary = { month, totalExpenseCents, totalIncomeCents, balanceCents, expenseCount, incomeCount,
        byCategory: analytics.byCategory.map(({ deltaCents, ...item }) => item) }
      return { entries, summary, analytics, categories: port.listCategories(), rules: port.listRules(),
        budgets: analytics.budgets ?? port.listBudgets(month ?? undefined) }
    })
  }

  private async dailyAsync<T>(endpoint: string, run: (port: AssistantDailyRpcPort) => Promise<T>) {
    try { return await this.dailyCall(endpoint, run) }
    catch (error) {
      if (error instanceof RemoteError) throw error
      const reason = error instanceof Error ? error.message : String(error)
      throw new RemoteError('bus/assistant-daily-failed', isDailyInputError(error) ? reason : '账单处理失败，请重试。', { endpoint, reason })
    }
  }

  assistantDailyLedgerConfig(input: LedgerConfigInput) {
    return this.dailyCall('bus/assistantDailyLedgerConfig', port => configureLedger(port, input))
  }

  assistantDailyLedgerBatchUpdate(input: LedgerBatchInput) {
    return this.dailyCall('bus/assistantDailyLedgerBatchUpdate', port => port.batchUpdateLedger(input))
  }

  assistantDailyLedgerExport(input: LedgerExportInput) {
    return this.dailyAsync('bus/assistantDailyLedgerExport', port => port.exportLedger(input))
  }

  assistantDailyLedgerImportPreview(input: LedgerImportInput) {
    return this.dailyAsync('bus/assistantDailyLedgerImportPreview', port => port.previewImport(input))
  }

  assistantDailyLedgerImportCommit(input: LedgerImportInput) {
    return this.dailyAsync('bus/assistantDailyLedgerImportCommit', port => port.commitImport(input))
  }

  assistantDailyLedgerCreate(input: LedgerInput) {
    return this.dailyCall('bus/assistantDailyLedgerCreate', port => port.createLedger(input))
  }

  assistantDailyLedgerUpdate(id: string, patch: Partial<LedgerInput>) {
    return this.dailyCall('bus/assistantDailyLedgerUpdate', port => port.updateLedger(id, patch))
  }

  assistantDailyLedgerDelete(id: string) {
    return this.dailyCall('bus/assistantDailyLedgerDelete', port => port.deleteLedger(id))
  }


  private assistantSchedulePort(endpoint: string): AssistantScheduleRpcPort {
    const port = this.taskRuntime?.assistantSchedule
    if (port === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合未启用定时任务服务`, { endpoint })
    }
    return port
  }

  private async assistantScheduleCall<T>(endpoint: string, run: (port: AssistantScheduleRpcPort) => T | Promise<T>): Promise<T> {
    const port = this.assistantSchedulePort(endpoint)
    try {
      return await run(port)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const raw = error instanceof Error ? error.message : String(error)
      // 只有定时任务服务自己的业务错误（已是人话）直接给用户看；其余（SQLite / 投递异常等）用固定人话，原文进技术细节。
      const message = error instanceof Error && error.name === 'AssistantScheduleError'
        ? raw
        : '定时任务操作没有成功，请稍后再试'
      throw new RemoteError('bus/assistant-schedule-failed', message, { endpoint, reason: raw })
    }
  }

  private static requireScheduleId(endpoint: string, value: unknown, field = 'id'): string {
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: ${field} 必须是非空字符串`, { endpoint })
    }
    return value
  }

  /** `bus/assistantScheduleList()`：全部未删除的提醒与 AI 定时任务。 */
  assistantScheduleList(): AssistantScheduleListResponse<AssistantFireStatus> {
    const port = this.taskRuntime?.assistantSchedule
    if (port === undefined) {
      return { available: false, reason: '当前组合未启用定时任务服务', now: Date.now(), items: [] }
    }
    try {
      return { available: true, now: port.now(), items: port.list() }
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      throw new RemoteError('bus/assistant-schedule-failed', '定时任务列表暂时没读出来', { endpoint: 'bus/assistantScheduleList', reason: raw })
    }
  }

  /** `bus/assistantScheduleCreate({input})`：定时任务页新建（AI 任务立即启用并建结果对话）。 */
  assistantScheduleCreate(input?: Record<string, unknown>): Promise<AssistantScheduleView> {
    const endpoint = 'bus/assistantScheduleCreate'
    if (input === undefined || input === null || typeof input !== 'object' || Array.isArray(input)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: input 必须是对象`, { endpoint })
    }
    return this.assistantScheduleCall(endpoint, (port) => port.create(input as unknown as AssistantScheduleCreateInput))
  }

  /** `bus/assistantScheduleUpdate({id, patch})`。 */
  assistantScheduleUpdate(id?: string, patch?: Record<string, unknown>): Promise<AssistantScheduleView> {
    const endpoint = 'bus/assistantScheduleUpdate'
    const scheduleId = EventBusService.requireScheduleId(endpoint, id)
    if (patch === undefined || patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: patch 必须是对象`, { endpoint })
    }
    return this.assistantScheduleCall(endpoint, (port) => port.update(scheduleId, patch as AssistantScheduleUpdatePatch))
  }

  /** `bus/assistantScheduleSetEnabled({id, enabled})`：暂停 / 恢复。 */
  assistantScheduleSetEnabled(id?: string, enabled?: boolean): Promise<AssistantScheduleView> {
    const endpoint = 'bus/assistantScheduleSetEnabled'
    const scheduleId = EventBusService.requireScheduleId(endpoint, id)
    if (typeof enabled !== 'boolean') throw new RemoteError('bus/invalid-args', `${endpoint}: enabled 必须是布尔值`, { endpoint })
    return this.assistantScheduleCall(endpoint, (port) => port.setEnabled(scheduleId, enabled))
  }

  /** `bus/assistantScheduleDelete({id})`：软删（历史到点记录保留）。 */
  assistantScheduleDelete(id?: string): Promise<AssistantScheduleView> {
    const endpoint = 'bus/assistantScheduleDelete'
    const scheduleId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantScheduleCall(endpoint, (port) => port.remove(scheduleId))
  }

  /** `bus/assistantScheduleConfirm({id})`：确认晓灵代建的 AI 任务。 */
  assistantScheduleConfirm(id?: string, expected?: AssistantScheduleConfirmExpected): Promise<AssistantScheduleView> {
    const endpoint = 'bus/assistantScheduleConfirm'
    const scheduleId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantScheduleCall(endpoint, (port) => port.confirm(scheduleId, expected))
  }

  /** `bus/assistantScheduleRunNow({id})`：现在执行一次（不影响下一次时间）。 */
  assistantScheduleRunNow(id?: string): Promise<{ schedule: AssistantScheduleView; fireId: string | null }> {
    const endpoint = 'bus/assistantScheduleRunNow'
    const scheduleId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantScheduleCall(endpoint, (port) => port.runNow(scheduleId))
  }

  /** `bus/assistantScheduleSnooze({fireId, minutes})`：稍后再提醒。 */
  assistantScheduleSnooze(fireId?: string, minutes?: number): Promise<{ dueAt: number }> {
    const endpoint = 'bus/assistantScheduleSnooze'
    const id = EventBusService.requireScheduleId(endpoint, fireId, 'fireId')
    if (typeof minutes !== 'number' || !Number.isFinite(minutes)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: minutes 必须是数字`, { endpoint })
    }
    return this.assistantScheduleCall(endpoint, (port) => port.snooze(id, minutes))
  }

  /** `bus/assistantScheduleInbox()`：网页轮询的到点提醒收件箱（只返回未读、已到时间的）。 */
  assistantScheduleInbox(): AssistantScheduleInboxResponse {
    const port = this.taskRuntime?.assistantSchedule
    if (port === undefined) return { available: false, now: Date.now(), items: [] }
    return { available: true, now: port.now(), items: port.inbox() }
  }

  /** `bus/assistantScheduleMarkRead({fireId})`：「知道了」。 */
  assistantScheduleMarkRead(fireId?: string): Promise<{ ok: true }> {
    const endpoint = 'bus/assistantScheduleMarkRead'
    const id = EventBusService.requireScheduleId(endpoint, fireId, 'fireId')
    return this.assistantScheduleCall(endpoint, async (port) => {
      port.markRead(id)
      const notifyPort = this.taskRuntime?.assistantNotifications
      if (notifyPort !== undefined) {
        await notifyPort.markRead({ sourceId: id })
      } else {
        this.publishNotificationChanged(`schedule-fire:${id}`, 'DELIVERED')
      }
      return { ok: true as const }
    })
  }

  // ───────────────────── 阶段 1a：晓灵后台长任务 ─────────────────────

  private async assistantTasksCall<T>(
    endpoint: string,
    run: (port: AssistantTasksRpcPort) => T | Promise<T>,
  ): Promise<T> {
    const port = this.taskRuntime?.assistantTasks
    if (port === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合未启用后台长任务服务`, { endpoint })
    }
    try {
      return await run(port)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const raw = error instanceof Error ? error.message : String(error)
      const message = error instanceof Error && error.name === 'AssistantTaskError'
        ? raw
        : '后台任务操作没有成功，请稍后再试'
      throw new RemoteError('bus/assistant-task-failed', message, { endpoint, reason: raw })
    }
  }

  /** 宿主机内部使用：若会话尚未挂入内存，尽量按会话配置恢复（不暴露为远程 RPC）。 */
  async ensureLiveSession(sessionId: string): Promise<boolean> {
    return (await this.sessionCommands().ensureLiveAgent(sessionId)) !== undefined
  }

  /** `bus/assistantTasksList()`：全部后台长任务（最新在前）。 */
  assistantTasksList(): AssistantTasksListResponse {
    const port = this.taskRuntime?.assistantTasks
    if (port === undefined) return { available: false, now: Date.now(), items: [] }
    try {
      return { available: true, now: port.now(), items: port.list() }
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      throw new RemoteError('bus/assistant-task-failed', '后台任务列表暂时没读出来', { endpoint: 'bus/assistantTasksList', reason: raw })
    }
  }

  /** `bus/assistantTasksGet({id})`：单条后台长任务完整详情。 */
  assistantTasksGet(id?: string): Promise<AssistantTaskView> {
    const endpoint = 'bus/assistantTasksGet'
    const taskId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantTasksCall(endpoint, (port) => port.get(taskId))
  }

  /** `bus/assistantTasksCancel({id})`：取消正在排队或运行中的后台长任务。 */
  assistantTasksCancel(id?: string): Promise<AssistantTaskView> {
    const endpoint = 'bus/assistantTasksCancel'
    const taskId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantTasksCall(endpoint, (port) => port.cancel(taskId))
  }

  /** `bus/assistantTasksRetry({id})`：重试未完成或已取消的后台长任务。 */
  assistantTasksRetry(id?: string): Promise<AssistantTaskView> {
    const endpoint = 'bus/assistantTasksRetry'
    const taskId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantTasksCall(endpoint, (port) => port.retry(taskId))
  }

  /** `bus/assistantTasksMarkRead({id})`：将完成的弹出通知标记为已读。 */
  assistantTasksMarkRead(id?: string): Promise<AssistantTaskView> {
    const endpoint = 'bus/assistantTasksMarkRead'
    const taskId = EventBusService.requireScheduleId(endpoint, id)
    return this.assistantTasksCall(endpoint, (port) => {
      const view = port.markRead(taskId)
      this.publishNotificationChanged(taskId, 'DELIVERED')
      return view
    })
  }

  // ───────────────────── 步骤 3：晓灵统一确定性通知层 & PWA 推送 ─────────────────────

  /** 宿主机内部使用：向所有在线 follower 广播 NOTIFICATION_CHANGED 重同步提示。 */
  publishNotificationChanged(eventKey: string, state: NotificationDeliveryState = 'DELIVERED'): void {
    const safeId = eventKey.trim().length > 0 ? eventKey.trim().slice(0, 160) : 'notification'
    this.bridge.publishTransientToAll(
      NOTIFICATION_CHANGED,
      notificationChangedPayload({
        notificationId: safeId,
        version: Math.max(1, Math.trunc(Date.now())),
        deliveryState: state,
      }) as unknown as Record<string, unknown>,
    )
  }

  private async assistantNotificationsCall<T>(
    endpoint: string,
    run: (port: AssistantNotificationsRpcPort) => T | Promise<T>,
  ): Promise<T> {
    const port = this.taskRuntime?.assistantNotifications
    if (port === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合未启用通知推送服务`, { endpoint })
    }
    try {
      return await run(port)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const raw = error instanceof Error ? error.message : String(error)
      const message = error instanceof Error && error.name === 'AssistantNotificationError'
        ? raw
        : '通知设置操作没有成功，请稍后再试'
      throw new RemoteError('bus/assistant-notifications-failed', message, { endpoint, reason: raw })
    }
  }

  assistantNotificationsBootstrap(deviceId?: string): NotificationBootstrapResponse {
    const port = this.taskRuntime?.assistantNotifications
    if (port === undefined) {
      return {
        available: false,
        now: Date.now(),
        vapidPublicKey: '',
        settings: {
          dndEnabled: true,
          dndStart: '23:00',
          dndEnd: '07:30',
          allowReminderDuringDnd: true,
          updatedAt: Date.now(),
        },
        devices: [],
        unread: [],
      }
    }
    return port.bootstrap(typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : undefined)
  }

  assistantNotificationsRegisterDevice(input?: {
    deviceId?: string
    channel?: NotificationChannel
    label?: string
    userAgentShort?: string
  }): Promise<NotificationDeviceView> {
    const endpoint = 'bus/assistantNotificationsRegisterDevice'
    if (input === undefined || typeof input.deviceId !== 'string' || input.deviceId.trim().length === 0) {
      throw new RemoteError('bus/assistant-notifications-failed', '缺少设备编号，请刷新页面后重试', { endpoint, reason: 'missing deviceId' })
    }
    const channel: NotificationChannel = input.channel === 'pwa' || input.channel === 'feishu' || input.channel === 'wecom' || input.channel === 'weixin'
      ? input.channel
      : 'web'
    const label = typeof input.label === 'string' && input.label.trim().length > 0 ? input.label.trim() : '晓灵设备'
    return this.assistantNotificationsCall(endpoint, (port) => port.registerDevice({
      deviceId: input.deviceId!.trim(),
      channel,
      label,
      ...(typeof input.userAgentShort === 'string' ? { userAgentShort: input.userAgentShort } : {}),
    }))
  }

  assistantNotificationsSubscribePush(input?: {
    deviceId?: string
    channel?: NotificationChannel
    label?: string
    userAgentShort?: string
    subscription?: PushSubscriptionInput
  }): Promise<NotificationDeviceView> {
    const endpoint = 'bus/assistantNotificationsSubscribePush'
    if (input === undefined || typeof input.deviceId !== 'string' || input.deviceId.trim().length === 0 || input.subscription === undefined) {
      throw new RemoteError('bus/assistant-notifications-failed', '缺少设备编号或推送订阅信息', { endpoint, reason: 'missing deviceId or subscription' })
    }
    return this.assistantNotificationsCall(endpoint, (port) => port.subscribePush({
      deviceId: input.deviceId!.trim(),
      ...(input.channel === undefined ? {} : { channel: input.channel }),
      ...(input.label === undefined ? {} : { label: input.label }),
      ...(input.userAgentShort === undefined ? {} : { userAgentShort: input.userAgentShort }),
      subscription: input.subscription!,
    }))
  }

  assistantNotificationsUnsubscribePush(deviceId?: string): Promise<NotificationDeviceView> {
    const endpoint = 'bus/assistantNotificationsUnsubscribePush'
    if (typeof deviceId !== 'string' || deviceId.trim().length === 0) {
      throw new RemoteError('bus/assistant-notifications-failed', '缺少设备编号，请刷新页面后重试', { endpoint, reason: 'missing deviceId' })
    }
    return this.assistantNotificationsCall(endpoint, (port) => port.unsubscribePush(deviceId.trim()))
  }

  assistantNotificationsRemoveDevice(deviceId?: string): Promise<{ ok: true }> {
    const endpoint = 'bus/assistantNotificationsRemoveDevice'
    if (typeof deviceId !== 'string' || deviceId.trim().length === 0) {
      throw new RemoteError('bus/assistant-notifications-failed', '缺少设备编号，请刷新页面后重试', { endpoint, reason: 'missing deviceId' })
    }
    return this.assistantNotificationsCall(endpoint, (port) => port.removeDevice(deviceId.trim()))
  }

  assistantNotificationsUpdateSettings(patch?: NotificationSettingsPatch): Promise<NotificationSettingsView> {
    const endpoint = 'bus/assistantNotificationsUpdateSettings'
    return this.assistantNotificationsCall(endpoint, (port) => port.updateSettings(patch ?? {}))
  }

  assistantNotificationsMarkRead(input?: {
    eventKey?: string
    sourceId?: string
    deviceId?: string
  }): Promise<{ ok: true; updated: number; eventKeys: readonly string[] }> {
    const endpoint = 'bus/assistantNotificationsMarkRead'
    return this.assistantNotificationsCall(endpoint, (port) => port.markRead({
      ...(typeof input?.eventKey === 'string' ? { eventKey: input.eventKey } : {}),
      ...(typeof input?.sourceId === 'string' ? { sourceId: input.sourceId } : {}),
      ...(typeof input?.deviceId === 'string' ? { deviceId: input.deviceId } : {}),
    }))
  }

  assistantNotificationsSendTest(deviceId?: string): Promise<{ ok: true; sent: boolean }> {
    const endpoint = 'bus/assistantNotificationsSendTest'
    if (typeof deviceId !== 'string' || deviceId.trim().length === 0) {
      throw new RemoteError('bus/assistant-notifications-failed', '缺少设备编号，请刷新页面后重试', { endpoint, reason: 'missing deviceId' })
    }
    return this.assistantNotificationsCall(endpoint, (port) => port.sendTest(deviceId.trim()))
  }

  // ───────────────────── 外部账户连接器第 1 拍（主人独占，绝不入朋友白名单） ─────────────────────

  private async assistantChannelsCall<T>(endpoint: string, run: (port: AssistantChannelsRpcPort) => T | Promise<T>): Promise<T> {
    const port = this.taskRuntime?.assistantChannels
    if (!port) throw new RemoteError('bus/runtime-unavailable', '当前账号未开放微信助手', { endpoint })
    try {
      return await run(port)
    } catch {
      throw new RemoteError('bus/assistant-channels-failed', '微信助手操作未完成，请稍后重试', { endpoint })
    }
  }

  assistantChannelsBootstrap() {
    return this.assistantChannelsCall('bus/assistantChannelsBootstrap', port => port.bootstrap())
  }

  assistantChannelsStartWeixinQr() {
    return this.assistantChannelsCall('bus/assistantChannelsStartWeixinQr', port => port.startWeixinQr())
  }

  assistantChannelsPollWeixinQr(qrSessionId: string) {
    return this.assistantChannelsCall('bus/assistantChannelsPollWeixinQr', port => port.pollWeixinQr(qrSessionId))
  }

  assistantChannelsSubmitWeixinVerifyCode(qrSessionId: string, code: string) {
    return this.assistantChannelsCall('bus/assistantChannelsSubmitWeixinVerifyCode', port => port.submitWeixinVerifyCode(qrSessionId, code))
  }

  assistantChannelsCancelWeixinQr(qrSessionId: string) {
    return this.assistantChannelsCall('bus/assistantChannelsCancelWeixinQr', port => port.cancelWeixinQr(qrSessionId))
  }

  assistantChannelsSetWeixinPush(enabled: boolean) {
    return this.assistantChannelsCall('bus/assistantChannelsSetWeixinPush', port => port.setWeixinPush(enabled))
  }

  assistantChannelsSendWeixinTest() {
    return this.assistantChannelsCall('bus/assistantChannelsSendWeixinTest', port => port.sendWeixinTest())
  }

  assistantChannelsDisconnectWeixin() {
    return this.assistantChannelsCall('bus/assistantChannelsDisconnectWeixin', port => port.disconnectWeixin())
  }

  private async assistantConnectorsCall<T>(
    endpoint: string,
    run: (port: AssistantConnectorsRpcPort) => T | Promise<T>,
  ): Promise<T> {
    const port = this.taskRuntime?.assistantConnectors
    if (port === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前账号未启用外部账户连接服务`, { endpoint })
    }
    try {
      return await run(port)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const raw = error instanceof Error ? error.message : String(error)
      const isFriendly = error instanceof Error && (error.name === 'AssistantConnectorError' || error.name === 'ConnectorSsrfError')
      const message = isFriendly ? raw : '连接器操作暂时没成功，请稍后再试'
      throw new RemoteError('bus/assistant-connectors-failed', message, { endpoint, reason: redactConnectorText(raw) })
    }
  }

  assistantConnectorsBootstrap(): ConnectorsBootstrapResponse {
    const port = this.taskRuntime?.assistantConnectors
    if (port === undefined) {
      return {
        available: false,
        now: Date.now(),
        driveAccounts: [],
        emailAccounts: [],
        extensions: [],
        habits: {},
        vaultMode: 'protected_file',
        pendingApprovals: [],
        recentApprovals: [],
      }
    }
    return port.bootstrap()
  }

  assistantConnectorsUpsertDrive(input?: UpsertCloudDriveAccountInput): Promise<CloudDriveAccountView> {
    const endpoint = 'bus/assistantConnectorsUpsertDrive'
    if (typeof input?.email !== 'string' || typeof input.appPassword !== 'string') {
      throw new RemoteError('bus/assistant-connectors-failed', '请填写邮箱和应用密码。', { endpoint, reason: 'missing input' })
    }
    return this.assistantConnectorsCall(endpoint, port => port.upsertDriveAccount(input))
  }

  assistantConnectorsTestDrive(input?: { id?: string; draft?: UpsertCloudDriveAccountInput }): Promise<CloudDriveTestResult> {
    return this.assistantConnectorsCall('bus/assistantConnectorsTestDrive', port => port.testDriveAccount(input ?? {}))
  }

  assistantConnectorsRemoveDrive(id?: string): Promise<{ ok: true }> {
    return this.assistantConnectorsCall('bus/assistantConnectorsRemoveDrive', port => port.removeDriveAccount(id ?? ''))
  }

  assistantConnectorsUpsertEmail(input?: UpsertEmailAccountInput): Promise<EmailAccountView> {
    const endpoint = 'bus/assistantConnectorsUpsertEmail'
    if (input === undefined || typeof input.email !== 'string') {
      throw new RemoteError('bus/assistant-connectors-failed', '请填写邮箱地址', { endpoint, reason: 'missing input' })
    }
    return this.assistantConnectorsCall(endpoint, (port) => port.upsertEmailAccount(input))
  }

  assistantConnectorsSetNewMail(input?: { id: string; enabled: boolean }): Promise<EmailAccountView> {
    const endpoint = 'bus/assistantConnectorsSetNewMail'
    if (typeof input?.id !== 'string' || typeof input.enabled !== 'boolean') {
      throw new RemoteError('bus/assistant-connectors-failed', '请重新选择邮箱和提醒设置。', { endpoint, reason: 'invalid mail setting' })
    }
    return this.assistantConnectorsCall(endpoint, port => port.setNewMailEnabled(input.id, input.enabled))
  }

  assistantConnectorsTestEmail(input?: { id?: string; draft?: UpsertEmailAccountInput }): Promise<EmailTestResult> {
    const endpoint = 'bus/assistantConnectorsTestEmail'
    return this.assistantConnectorsCall(endpoint, (port) => port.testEmailAccount(input ?? {}))
  }

  assistantConnectorsRemoveEmail(id?: string): Promise<{ ok: true }> {
    const endpoint = 'bus/assistantConnectorsRemoveEmail'
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new RemoteError('bus/assistant-connectors-failed', '缺少邮箱编号', { endpoint, reason: 'missing id' })
    }
    return this.assistantConnectorsCall(endpoint, (port) => port.removeEmailAccount(id.trim()))
  }

  assistantConnectorsSaveHabit(input?: { skillId?: string; rules?: string }): Promise<{ ok: true; skillId: string; rules: string }> {
    const endpoint = 'bus/assistantConnectorsSaveHabit'
    return this.assistantConnectorsCall(endpoint, (port) => port.saveHabit(input?.skillId ?? 'mail-steward', input?.rules ?? ''))
  }

  assistantConnectorsTestExtension(input: { id?: string; draft?: ExtensionInput }) {
    return this.assistantConnectorsCall('bus/assistantConnectorsTestExtension', port => port.testExtension(input))
  }

  assistantConnectorsUpsertExtension(input?: { transport?: 'streamable-http'; id?: string; presetId?: string; name?: string; description?: string; url?: string; secret?: string; enabled?: boolean }): Promise<ExternalExtensionView> {
    const endpoint = 'bus/assistantConnectorsUpsertExtension'
    if (input === undefined || typeof input.url !== 'string' || typeof input.name !== 'string') {
      throw new RemoteError('bus/assistant-connectors-failed', '请填写扩展名称与 https 地址', { endpoint, reason: 'missing name or url' })
    }
    return this.assistantConnectorsCall(endpoint, (port) => port.upsertExtension({
      ...(input.id === undefined ? {} : { id: input.id }),
      ...(input.presetId === undefined ? {} : { presetId: input.presetId }),
      name: input.name!,
      transport: input.transport,
      ...(input.description === undefined ? {} : { description: input.description }),
      url: input.url!,
      ...(input.secret === undefined ? {} : { secret: input.secret }),
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    }))
  }

  assistantConnectorsRemoveExtension(id?: string): Promise<{ ok: true }> {
    const endpoint = 'bus/assistantConnectorsRemoveExtension'
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new RemoteError('bus/assistant-connectors-failed', '缺少扩展编号', { endpoint, reason: 'missing id' })
    }
    return this.assistantConnectorsCall(endpoint, (port) => port.removeExtension(id.trim()))
  }

  assistantConnectorsListApprovals(sessionId?: string): Promise<readonly ApprovalTicketView[]> {
    const port = this.taskRuntime?.assistantConnectors
    if (port === undefined) return Promise.resolve([])
    return this.assistantConnectorsCall('bus/assistantConnectorsListApprovals', (p) => p.listApprovals(sessionId))
  }

  assistantConnectorsGetApprovals(input?: { ids?: readonly string[] }): Promise<readonly ApprovalTicketView[]> {
    const endpoint = 'bus/assistantConnectorsGetApprovals'
    const ids = input?.ids
    if (!Array.isArray(ids) || ids.length > 100 || ids.some(id => typeof id !== 'string' || id.length > 128)) {
      throw new RemoteError('bus/assistant-connectors-failed', '确认卡编号无效', { endpoint, reason: 'invalid ids' })
    }
    return this.assistantConnectorsCall(endpoint, port => port.listApprovalsByIds(ids))
  }

  assistantConnectorsReconcileApproval(input?: { ticketId?: string; outcome?: 'succeeded' | 'failed'; deviceId?: string }): Promise<ApprovalTicketView> {
    const endpoint = 'bus/assistantConnectorsReconcileApproval'
    const { ticketId, outcome, deviceId } = input ?? {}
    if (typeof ticketId !== 'string' || !ticketId.trim() || (outcome !== 'succeeded' && outcome !== 'failed')) {
      throw new RemoteError('bus/assistant-connectors-failed', '请选择核对结果', { endpoint, reason: 'invalid outcome' })
    }
    return this.assistantConnectorsCall(endpoint, port => port.reconcileApproval({ ticketId, outcome, deviceId }))
  }

  assistantConnectorsResolveApproval(input?: { ticketId?: string; decision?: 'approve' | 'reject'; selectedGroupIds?: readonly string[]; selectedUids?: readonly string[]; deviceId?: string }): Promise<ApprovalTicketView> {
    const endpoint = 'bus/assistantConnectorsResolveApproval'
    if (input === undefined || typeof input.ticketId !== 'string' || (input.decision !== 'approve' && input.decision !== 'reject')) {
      throw new RemoteError('bus/assistant-connectors-failed', '审批参数不完整，请刷新重试', { endpoint, reason: 'invalid resolve input' })
    }
    return this.assistantConnectorsCall(endpoint, (port) => port.resolveApproval({
      ticketId: input.ticketId!,
      decision: input.decision!,
      ...(input.selectedGroupIds === undefined ? {} : { selectedGroupIds: input.selectedGroupIds }),
      ...(input.selectedUids === undefined ? {} : { selectedUids: input.selectedUids }),
      ...(input.deviceId === undefined ? {} : { deviceId: input.deviceId }),
    }))
  }

  assistantConnectorsUndoApproval(input?: { ticketId?: string; deviceId?: string }): Promise<ApprovalTicketView> {
    const endpoint = 'bus/assistantConnectorsUndoApproval'
    if (input === undefined || typeof input.ticketId !== 'string' || input.ticketId.trim().length === 0) {
      throw new RemoteError('bus/assistant-connectors-failed', '缺少审批编号', { endpoint, reason: 'missing ticketId' })
    }
    return this.assistantConnectorsCall(endpoint, (port) => port.undoApproval({
      ticketId: input.ticketId!.trim(),
      ...(input.deviceId === undefined ? {} : { deviceId: input.deviceId }),
    }))
  }


  private async sessionFileCall<T>(endpoint: string, run: (port: SessionFilesRpcPort) => T | Promise<T>): Promise<T> {
    const port = this.taskRuntime?.sessionFiles
    if (port === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合未启用生成文件服务`, { endpoint })
    }
    try {
      return await run(port)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const raw = error instanceof Error ? error.message : String(error)
      // 只有文件服务自己的业务错误（已是人话）直接给用户看；其余用固定人话，原文进技术细节。
      const message = error instanceof Error && error.name === 'SessionFileError' ? raw : '文件暂时没读出来，请稍后再试'
      throw new RemoteError('bus/session-file-failed', message, { endpoint, reason: raw })
    }
  }

  private friendStatusProvider: (() => FriendStatusResponse) | undefined

  setFriendStatusProvider(provider: (() => FriendStatusResponse) | undefined): void {
    this.friendStatusProvider = provider
  }

  /** `bus/friendStatus()`：朋友引擎返回名字与本月额度；主人引擎返回朋友管理入口（未配置为 null）。 */
  friendStatus(): FriendStatusResponse {
    return this.friendStatusProvider?.() ?? { friendMode: false, displayName: null, quota: null, adminUrl: null }
  }

  /** `bus/sessionFilesList({sessionId})`：本对话生成的全部文件（每个版本一行，最新在前）。 */
  sessionFilesList(sessionId?: string): Promise<SessionFilesListResponse> {
    const endpoint = 'bus/sessionFilesList'
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: sessionId 必须是非空字符串`, { endpoint })
    }
    if (this.taskRuntime?.sessionFiles === undefined) return Promise.resolve({ available: false, items: [] })
    return this.sessionFileCall(endpoint, (port) => ({ available: true, items: port.list(sessionId) }))
  }

  /** `bus/sessionFilePreview({fileId})`：预览数据 + 同组版本。 */
  sessionFilePreview(fileId?: string): Promise<SessionFilePreviewResponse> {
    const endpoint = 'bus/sessionFilePreview'
    if (typeof fileId !== 'string' || fileId.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: fileId 必须是非空字符串`, { endpoint })
    }
    return this.sessionFileCall(endpoint, (port) => port.preview(fileId))
  }

  /** `bus/modelSelect({routeId, reasoningMode?, sessionId?})`：切换指定会话的模型（只影响之后启动的 Run）。 */
  async modelSelect(routeId?: string, reasoningMode?: string, sessionId?: string): Promise<ModelSelectResponse> {
    const endpoint = 'bus/modelSelect'
    const id = typeof routeId === 'string' ? routeId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: routeId 必须是非空字符串`, { endpoint })
    if (reasoningMode !== undefined && (typeof reasoningMode !== 'string' || reasoningMode.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: reasoningMode 必须是非空字符串（可省略）`, { endpoint })
    }
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.modelSelect === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    try {
      return session === undefined
        ? await runtime.modelSelect(id, reasoningMode)
        : await runtime.modelSelect(id, reasoningMode, session)
    } catch (error) {
      throw new RemoteError(
        'bus/model-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'MODEL_SELECT_REJECTED' },
      )
    }
  }

  modelRouteSet(workspaceId?: string, routeId?: string, reasoningMode?: string): ModelRouteSetResponse {
    const endpoint = 'bus/modelRouteSet'
    const workspace = typeof workspaceId === 'string' ? workspaceId.trim() : ''
    const route = typeof routeId === 'string' ? routeId.trim() : ''
    if (workspace.length === 0 || route.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId / routeId 必须是非空字符串`, { endpoint })
    }
    if (reasoningMode !== undefined && (typeof reasoningMode !== 'string' || reasoningMode.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: reasoningMode 必须是非空字符串（可省略）`, { endpoint })
    }
    const runtime = this.taskRuntime
    if (runtime?.modelRouteSet === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    try {
      return runtime.modelRouteSet(workspace, route, reasoningMode)
    } catch (error) {
      throw new RemoteError(
        'bus/model-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'MODEL_ROUTE_REJECTED' },
      )
    }
  }


  /**
   * 端口解析：没有挂 Provider 管理端口的组合（纯传输夹具 / `--inspect`）→ 结构化拒绝。
   * 不伪造空列表：`providers: []` 会被页面当成「一个 Provider 都没有」。
   */
  private requireProviderAdmin(endpoint: string): CredentialAdminPort {
    const port = this.providerAdmin
    if (port === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Provider 管理端口`, { endpoint })
    }
    return port
  }

  /** `bus/providerList()`：Provider 目录（能力字段 + 凭证状态；秘密只给掩码）。 */
  async providerList(): Promise<ProviderListResponse> {
    const endpoint = 'bus/providerList'
    const port = this.requireProviderAdmin(endpoint)
    try {
      return await runProviderList(port)
    } catch (error) {
      // 配置文件损坏 / 目录不可读是「人要看文件」，给结构化原因而不是 gateway 内部错误。
      throw new RemoteError(
        'bus/provider-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'PROVIDER_CONFIG_INVALID' },
      )
    }
  }

  /** `bus/providerCreate({input})`：新增自定义 Provider（内置 id / 重复 id fail loud）。 */
  async providerCreate(input?: unknown): Promise<ProviderMutationResponse> {
    return await runProviderCreate(this.requireProviderAdmin('bus/providerCreate'), input)
  }

  /** `bus/providerUpdate({id, input})`：完整条目更新（内置 Provider 只读）。 */
  async providerUpdate(id?: string, input?: unknown): Promise<ProviderMutationResponse> {
    const endpoint = 'bus/providerUpdate'
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: id 必须是非空字符串`, { endpoint })
    }
    return await runProviderUpdate(this.requireProviderAdmin(endpoint), id.trim(), input)
  }

  /** `bus/providerRemove({id})`：删除自定义 Provider（内置只读；只影响之后的 Run）。 */
  async providerRemove(id?: string): Promise<ProviderRemoveResponse> {
    const endpoint = 'bus/providerRemove'
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: id 必须是非空字符串`, { endpoint })
    }
    return await runProviderRemove(this.requireProviderAdmin(endpoint), id.trim())
  }

  /** `bus/credentialDescribe({ref})`：只给 configured / source / masked（不回读明文）。 */
  async credentialDescribe(ref?: string): Promise<CredentialDescribeResponse> {
    const endpoint = 'bus/credentialDescribe'
    const value = typeof ref === 'string' ? ref : ''
    if (value.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: ref 必须是非空字符串`, { endpoint })
    }
    try {
      return await runCredentialDescribe(this.requireProviderAdmin(endpoint), value)
    } catch (error) {
      if (error instanceof CredentialAdminError) {
        throw new RemoteError('bus/credential-invalid', `${endpoint}: ${error.message}`, { endpoint, reason: error.code })
      }
      throw error
    }
  }

  /**
   * `bus/credentialWrite({input: {ref, secret, target}})`：专用秘密写入。
   * 明文只作为本次调用入参存在；回执只有掩码 / 来源，且错误文本会先抹掉本次秘密。
   */
  async credentialWrite(input?: unknown): Promise<CredentialWriteResponse> {
    return await runCredentialWrite(this.requireProviderAdmin('bus/credentialWrite'), input)
  }

  /**
   * `bus/providerHealth({providerId, modelId?})`：T01 的**真实健康事实**
   * （握手 + 小真实请求；带 checkedAt，不冒充新鲜）。
   */
  async providerHealth(providerId?: string, modelId?: string): Promise<ProviderHealthView> {
    const endpoint = 'bus/providerHealth'
    const id = typeof providerId === 'string' ? providerId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: providerId 必须是非空字符串`, { endpoint })
    }
    if (modelId !== undefined && (typeof modelId !== 'string' || modelId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: modelId 必须是非空字符串（可省略）`, { endpoint })
    }
    const runtime = this.taskRuntime
    if (runtime?.providerHealth === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    try {
      return await runtime.providerHealth(id, modelId?.trim())
    } catch (error) {
      throw new RemoteError(
        'bus/provider-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'PROVIDER_HEALTH_REJECTED' },
      )
    }
  }


  /**
   * `bus/settingsOverview()`：六组设置页的只读聚合。
   *
   * 没有挂运行时 → `available:false`（如实说明），不伪造空配置。
   */
  async settingsOverview(sessionId?: string): Promise<SettingsOverviewResponse> {
    const endpoint = 'bus/settingsOverview'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.settingsOverview === undefined) {
      return {
        available: false,
        reason: `${endpoint}: 当前组合没有挂任务运行时（设置页不可用）`,
        generatedAt: Date.now(),
        session: {
          mode: 'EXECUTE',
          modeExplicit: false,
          autonomy: 'SUPERVISED',
          autonomyDescription: '当前组合没有任务运行时，无法确定自主权档',
          activeRun: false,
        },
        workspace: null,
        task: null,
        questions: { open: [], blocking: 0, nonBlocking: 0, note: '没有任务运行时，无法读取问题状态' },
        tools: [],
        guardrails: {
          version: 0,
          thresholds: {
            task_token_max: 0,
            global_token_max: null,
            global_cost_max_usd: null,
            rate_per_minute: 0,
            tool_failure_streak: 0,
            single_request_output_max_tokens: 0,
            unavailable_usage_assumed_tokens: 0,
            global_suspend_strategy: 'offender',
            max_concurrent_requests: null,
          },
          acceptance: { defaultPolicy: '不可用', note: '没有任务运行时，无法读取验收默认值' },
        },
      }
    }
    try {
      const overview = session === undefined
        ? await runtime.settingsOverview()
        : await runtime.settingsOverview(session)
      return { available: true, ...overview }
    } catch (error) {
      throw new RemoteError(
        'bus/settings-unavailable',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  /**
   * `bus/settingsExecution({interactionMode?, autonomy?, sessionId?})`：`/mode` + `/autonomy` 的薄壳。
   * 可选 `sessionId`：设置页读的是**当前会话**，写也必须落到同一会话（缺省 = 默认会话，向后兼容）。
   */
  async settingsExecution(interactionMode?: string, autonomy?: string, sessionId?: string): Promise<SettingsExecutionResponse> {
    const endpoint = 'bus/settingsExecution'
    const mode = typeof interactionMode === 'string' ? interactionMode.trim() : undefined
    const level = typeof autonomy === 'string' ? autonomy.trim() : undefined
    if ((mode === undefined || mode.length === 0) && (level === undefined || level.length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: interactionMode / autonomy 至少给一项`, { endpoint })
    }
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.settingsExecution === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    try {
      return await runtime.settingsExecution(
        mode === undefined || mode.length === 0 ? undefined : mode,
        level === undefined || level.length === 0 ? undefined : level,
        session,
      )
    } catch (error) {
      throw new RemoteError(
        'bus/settings-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'EXECUTION_SETTINGS_REJECTED' },
      )
    }
  }


  /**
   * `bus/searchProviderGet()`：搜索源安全只读视图（绝不含明文 Key）。
   *
   * 只做 wire → 运行时薄委托；没有任务运行时如实拒绝（不伪造「已配置」）。
   */
  async searchProviderGet(): Promise<SearchProviderView> {
    const endpoint = 'bus/searchProviderGet'
    const runtime = this.runtimeOf(endpoint)
    if (runtime.searchProviderView === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持搜索源配置`, { endpoint })
    }
    return runtime.searchProviderView()
  }

  /** `bus/searchProviderSave({provider, deepseekApiKey?, bochaApiKey?, tavilyApiKey?})`：保存配置（空串 = 保持原 Key）。 */
  async searchProviderSave(input?: unknown): Promise<SearchProviderView> {
    const endpoint = 'bus/searchProviderSave'
    const record = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {}
    const provider = record.provider
    if (provider !== 'duckduckgo' && provider !== 'deepseek' && provider !== 'bocha' && provider !== 'tavily') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: provider 只能是 duckduckgo / deepseek / bocha / tavily`, { endpoint })
    }
    const runtime = this.runtimeOf(endpoint)
    if (runtime.saveSearchProvider === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持搜索源配置`, { endpoint })
    }
    try {
      return runtime.saveSearchProvider({
        provider,
        ...(typeof record.deepseekApiKey === 'string' ? { deepseekApiKey: record.deepseekApiKey } : {}),
        ...(typeof record.bochaApiKey === 'string' ? { bochaApiKey: record.bochaApiKey } : {}),
        ...(typeof record.tavilyApiKey === 'string' ? { tavilyApiKey: record.tavilyApiKey } : {}),
      })
    } catch (error) {
      throw new RemoteError(
        'bus/invalid-args',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  /** `bus/searchProviderTest()`：仅在用户显式点击「测试连接」时发真实网络探测。 */
  async searchProviderTest(): Promise<SearchProviderTestResponse> {
    const endpoint = 'bus/searchProviderTest'
    const runtime = this.runtimeOf(endpoint)
    if (runtime.testSearchProvider === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持搜索连接测试`, { endpoint })
    }
    return await runtime.testSearchProvider()
  }

  /**
   * `bus/sessionAssistantMode({sessionId?, enabled?})`：
   * - 只传 sessionId / 都不传 → 读取该会话模式（缺省按当前 topic 解析）；
   * - 传 enabled → 设置并返回最新值。
   *
   * 权限面 = owner 登录态（与其它 bus 方法同一围栏）；**不进 AI 工具目录**。
   */
  async sessionAssistantMode(sessionId?: string, enabled?: boolean): Promise<SessionAssistantModeResponse> {
    const endpoint = 'bus/sessionAssistantMode'
    const runtime = this.runtimeOf(endpoint)
    const explicit = typeof sessionId === 'string' && sessionId.trim().length > 0 ? sessionId.trim() : undefined
    const resolved = explicit ?? optionalSessionArg(undefined, endpoint) ?? this.sessionIdForTopic(endpoint)
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: enabled 必须是布尔值（可省略 = 只读取）`, { endpoint })
    }
    if (enabled !== undefined) {
      if (runtime.setAssistantMode === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持助手模式`, { endpoint })
      }
      return { sessionId: resolved, assistantMode: runtime.setAssistantMode(resolved, enabled) }
    }
    if (runtime.readAssistantMode === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持助手模式`, { endpoint })
    }
    return { sessionId: resolved, assistantMode: runtime.readAssistantMode(resolved) }
  }

  async nodesList(sessionId?: string): Promise<NodesListResponse> {
    const endpoint = 'bus/nodesList'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.nodesList === undefined) {
      return {
        available: false,
        reason: `${endpoint}: 当前组合没有挂任务运行时（执行终端列表不可用）`,
        generatedAt: Date.now(),
        nodes: [],
        selectedNodeId: 'cloud',
        selectedWorkspaceId: null,
      }
    }
    try {
      return await runtime.nodesList(session ?? WEB_DEFAULT_SESSION_ID)
    } catch (error) {
      throw new RemoteError(
        'bus/nodes-unavailable',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  /**
   * `bus/sessionSetNode({nodeId, workspaceId?, sessionId?})`：切换当前会话的执行终端 / 目录。
   *
   * 写 `session_settings.execution.node_id` 与 `execution.node_workspace_id`（零升版）；
   * 未知节点 / 空值 / 未登记目录结构化拒绝。
   */
  sessionSetNode(nodeId?: string, workspaceId?: string | null, sessionId?: string): SessionSetNodeResponse {
    const endpoint = 'bus/sessionSetNode'
    const id = typeof nodeId === 'string' ? nodeId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: nodeId 必须是非空字符串`, { endpoint })
    if (workspaceId !== undefined && workspaceId !== null && typeof workspaceId !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workspaceId 必须是字符串或 null（可省略）`, { endpoint })
    }
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.nodesList === undefined || runtime.setExecutionNodeId === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    const workspace = workspaceId === null
      ? null
      : typeof workspaceId === 'string' && workspaceId.trim().length > 0
        ? workspaceId.trim()
        : undefined
    try {
      return runtime.setExecutionNodeId(session ?? WEB_DEFAULT_SESSION_ID, id, workspace)
    } catch (error) {
      throw new RemoteError(
        'bus/node-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'EXECUTION_NODE_REJECTED' },
      )
    }
  }

  /**
   * `bus/executionTarget({sessionId?})`：服务端权威执行目标（前端文件浏览路由用）。
   *
   * 只读 SQLite `session_settings.execution.node_id` / `execution.node_workspace_id`；
   * 读失败 / 值不合法 → 结构化 `ok:false`（前端 fail-closed，绝不回落云端同名文件）。
   */
  executionTarget(sessionId?: string): ExecutionTargetResponse {
    const endpoint = 'bus/executionTarget'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.executionTarget === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      return runtime.executionTarget(session ?? WEB_DEFAULT_SESSION_ID)
    } catch (error) {
      return {
        ok: false,
        code: 'workspace-unknown',
        message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      }
    }
  }

  async nodeFsList(
    sessionId?: string,
    path?: string,
    nodeId?: string,
    workspaceId?: string
  ): Promise<FsListResult> {
    const endpoint = 'bus/nodeFsList'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.nodeFsList === undefined) {
      return { ok: false, error: { code: 'node-unknown', message: `${endpoint}: 当前组合没有挂任务运行时` } }
    }
    if (typeof path === 'string' && path.includes('\u0000')) {
      return { ok: false, error: { code: 'invalid-path', message: 'path 含 NUL 字符' } }
    }
    const expected = nodeId === undefined && workspaceId === undefined
      ? undefined
      : {
          ...(typeof nodeId === 'string' && nodeId.length > 0 ? { nodeId } : {}),
          ...(typeof workspaceId === 'string' && workspaceId.length > 0 ? { workspaceId } : {}),
        }
    try {
      return await runtime.nodeFsList(session ?? WEB_DEFAULT_SESSION_ID, path ?? '', expected)
    } catch (error) {
      throw new RemoteError('bus/node-fs-unavailable', `${endpoint}: ${error instanceof Error ? error.message : String(error)}`, { endpoint })
    }
  }

  async nodeFsRead(
    sessionId?: string,
    path?: string,
    maxBytes?: number,
    nodeId?: string,
    workspaceId?: string
  ): Promise<FsReadResult> {
    const endpoint = 'bus/nodeFsRead'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.nodeFsRead === undefined) {
      return { ok: false, error: { code: 'node-unknown', message: `${endpoint}: 当前组合没有挂任务运行时` } }
    }
    if (typeof path !== 'string' || path.trim().length === 0) {
      return { ok: false, error: { code: 'invalid-path', message: 'path 必须是非空字符串' } }
    }
    if (maxBytes !== undefined && (!Number.isFinite(maxBytes) || maxBytes <= 0)) {
      return { ok: false, error: { code: 'invalid-path', message: 'maxBytes 必须是正数（可省略）' } }
    }
    const expected = nodeId === undefined && workspaceId === undefined
      ? undefined
      : {
          ...(typeof nodeId === 'string' && nodeId.length > 0 ? { nodeId } : {}),
          ...(typeof workspaceId === 'string' && workspaceId.length > 0 ? { workspaceId } : {}),
        }
    try {
      return await runtime.nodeFsRead(session ?? WEB_DEFAULT_SESSION_ID, path, maxBytes, expected)
    } catch (error) {
      throw new RemoteError('bus/node-fs-unavailable', `${endpoint}: ${error instanceof Error ? error.message : String(error)}`, { endpoint })
    }
  }

  /**
   * `bus/nodeBrowseDirs({nodeId, relativePath?, sessionId?})`：浏览所选远端电脑的主目录。
   *
   * 只列子目录、不读文件内容；返回结构不含宿主机绝对路径。离线 / 未登记 / 能力缺失 /
   * 敏感目录一律结构化失败（中文原因），**绝不回落到云端或当前设备目录**。
   */
  async nodeBrowseDirs(nodeId?: string, relativePath?: string, sessionId?: string): Promise<NodeBrowseDirsResponse> {
    const endpoint = 'bus/nodeBrowseDirs'
    optionalSessionArg(sessionId, endpoint)
    const id = typeof nodeId === 'string' ? nodeId.trim().toLowerCase() : ''
    if (id.length === 0) return { ok: false, code: 'invalid-args', message: `${endpoint}: nodeId 必须是非空字符串` }
    if (relativePath !== undefined && typeof relativePath !== 'string') {
      return { ok: false, code: 'invalid-args', message: `${endpoint}: relativePath 必须是字符串（可省略）` }
    }
    const runtime = this.taskRuntime
    if (runtime?.nodeBrowseDirs === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      return await runtime.nodeBrowseDirs(id, relativePath)
    } catch (error) {
      return { ok: false, code: 'node-browse-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/nodeWorkspaceAdd({nodeId, relativePath, label?, sessionId?})`：动态登记远端文件夹。 */
  async nodeWorkspaceAdd(nodeId?: string, relativePath?: string, label?: string, sessionId?: string): Promise<NodeWorkspaceAddResponse> {
    const endpoint = 'bus/nodeWorkspaceAdd'
    optionalSessionArg(sessionId, endpoint)
    const id = typeof nodeId === 'string' ? nodeId.trim().toLowerCase() : ''
    if (id.length === 0) return { ok: false, code: 'invalid-args', message: `${endpoint}: nodeId 必须是非空字符串` }
    if (typeof relativePath !== 'string' || relativePath.trim().length === 0) {
      return { ok: false, code: 'invalid-args', message: `${endpoint}: relativePath 必须是非空字符串` }
    }
    if (label !== undefined && typeof label !== 'string') {
      return { ok: false, code: 'invalid-args', message: `${endpoint}: label 必须是字符串（可省略）` }
    }
    const runtime = this.taskRuntime
    if (runtime?.nodeWorkspaceAdd === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      return await runtime.nodeWorkspaceAdd(id, relativePath, label)
    } catch (error) {
      return { ok: false, code: 'node-browse-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/nodeWorkspaceRemove({nodeId, workspaceId, sessionId?})`：移出远端文件夹。 */
  async nodeWorkspaceRemove(nodeId?: string, workspaceId?: string, sessionId?: string): Promise<NodeWorkspaceRemoveResponse> {
    const endpoint = 'bus/nodeWorkspaceRemove'
    optionalSessionArg(sessionId, endpoint)
    const id = typeof nodeId === 'string' ? nodeId.trim().toLowerCase() : ''
    const workspace = typeof workspaceId === 'string' ? workspaceId.trim().toLowerCase() : ''
    if (id.length === 0 || workspace.length === 0) {
      return { ok: false, code: 'invalid-args', message: `${endpoint}: nodeId / workspaceId 必须是非空字符串` }
    }
    const runtime = this.taskRuntime
    if (runtime?.nodeWorkspaceRemove === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      return await runtime.nodeWorkspaceRemove(id, workspace)
    } catch (error) {
      return { ok: false, code: 'node-browse-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/nodeServicesList({sessionId?, nodeId?})`：远端托管常驻服务列表（v3-A）。 */
  async nodeServicesList(sessionId?: string, nodeId?: string): Promise<NodeServicesListResponse> {
    const endpoint = 'bus/nodeServicesList'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.nodeService === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      const result = await runtime.nodeService(session ?? WEB_DEFAULT_SESSION_ID, {
        action: 'list',
        ...(typeof nodeId === 'string' && nodeId.trim().length > 0 ? { nodeId: nodeId.trim() } : {}),
      })
      if (result.status !== 'OK' || !Array.isArray(result.services)) {
        return { ok: false, code: result.status.toLowerCase(), message: result.message }
      }
      return {
        ok: true,
        nodeId: result.nodeId ?? '',
        services: result.services as NodeServicesListResponse extends { ok: true; services: infer S } ? S : never,
        limit: result.limit ?? 4,
      }
    } catch (error) {
      return { ok: false, code: 'node-service-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/nodeServiceStop({sessionId?, nodeId?, serviceId})`：显式停止托管服务（杀整棵进程树）。 */
  async nodeServiceStop(sessionId?: string, serviceId?: string, nodeId?: string): Promise<NodeServiceStopResponse> {
    const endpoint = 'bus/nodeServiceStop'
    const session = optionalSessionArg(sessionId, endpoint)
    const id = typeof serviceId === 'string' ? serviceId.trim() : ''
    if (id.length === 0) return { ok: false, code: 'invalid-args', message: `${endpoint}: serviceId 必须是非空字符串` }
    const runtime = this.taskRuntime
    if (runtime?.nodeService === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      const result = await runtime.nodeService(session ?? WEB_DEFAULT_SESSION_ID, {
        action: 'stop',
        serviceId: id,
        ...(typeof nodeId === 'string' && nodeId.trim().length > 0 ? { nodeId: nodeId.trim() } : {}),
      })
      if (result.status !== 'OK' || result.service === undefined) {
        return { ok: false, code: result.status.toLowerCase(), message: result.message }
      }
      return { ok: true, nodeId: result.nodeId ?? '', service: result.service as NodeServiceStopResponse extends { ok: true; service: infer S } ? S : never }
    } catch (error) {
      return { ok: false, code: 'node-service-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/nodeServiceLogs({sessionId?, nodeId?, serviceId, lines?})`：脱敏日志（环形缓冲）。 */
  async nodeServiceLogs(sessionId?: string, serviceId?: string, lines?: number, nodeId?: string): Promise<NodeServiceLogsResponse> {
    const endpoint = 'bus/nodeServiceLogs'
    const session = optionalSessionArg(sessionId, endpoint)
    const id = typeof serviceId === 'string' ? serviceId.trim() : ''
    if (id.length === 0) return { ok: false, code: 'invalid-args', message: `${endpoint}: serviceId 必须是非空字符串` }
    const runtime = this.taskRuntime
    if (runtime?.nodeService === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    try {
      const result = await runtime.nodeService(session ?? WEB_DEFAULT_SESSION_ID, {
        action: 'logs',
        serviceId: id,
        ...(typeof lines === 'number' && Number.isFinite(lines) ? { lines } : {}),
        ...(typeof nodeId === 'string' && nodeId.trim().length > 0 ? { nodeId: nodeId.trim() } : {}),
      })
      if (result.status !== 'OK' || !Array.isArray(result.lines)) {
        return { ok: false, code: result.status.toLowerCase(), message: result.message }
      }
      return {
        ok: true,
        nodeId: result.nodeId ?? '',
        serviceId: id,
        lines: result.lines,
        truncated: result.truncated === true,
        redactions: result.redactions ?? 0,
      }
    } catch (error) {
      return { ok: false, code: 'node-service-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/nodeFsTransfer({sessionId?, path})`：远端小文件（≤ 10 MiB）base64 传输（v3-A）。 */
  async nodeFsTransfer(sessionId?: string, path?: string): Promise<NodeFsTransferResponse> {
    const endpoint = 'bus/nodeFsTransfer'
    const session = optionalSessionArg(sessionId, endpoint)
    const runtime = this.taskRuntime
    if (runtime?.nodeFsTransfer === undefined) {
      return { ok: false, code: 'runtime-unavailable', message: `${endpoint}: 当前组合没有挂任务运行时` }
    }
    if (typeof path !== 'string' || path.trim().length === 0) {
      return { ok: false, code: 'invalid-path', message: `${endpoint}: path 必须是非空字符串` }
    }
    try {
      return await runtime.nodeFsTransfer(session ?? WEB_DEFAULT_SESSION_ID, path.trim())
    } catch (error) {
      return { ok: false, code: 'node-transfer-unavailable', message: `${endpoint}: ${error instanceof Error ? error.message : String(error)}` }
    }
  }

  /** `bus/settingsGuardrail({thresholds, note?, expectedVersion?})`：`guardrail.config.revise` 的薄壳。 */
  settingsGuardrail(thresholds?: Record<string, unknown>, note?: string, expectedVersion?: number): SettingsGuardrailResponse {
    const endpoint = 'bus/settingsGuardrail'
    if (thresholds === undefined || typeof thresholds !== 'object' || thresholds === null || Array.isArray(thresholds)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: thresholds 必须是对象`, { endpoint })
    }
    if (note !== undefined && (typeof note !== 'string' || note.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: note 必须是非空字符串（可省略）`, { endpoint })
    }
    if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedVersion 必须是非负整数（可省略）`, { endpoint })
    }
    const runtime = this.taskRuntime
    if (runtime?.settingsGuardrail === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    try {
      return runtime.settingsGuardrail(thresholds, note, expectedVersion)
    } catch (error) {
      if ((error as { code?: unknown }).code === 'EXIT_STALE_VERSION') {
        const store = this.requireStore(endpoint)
        const latest = latestGuardrailConfigRecord(store)
        throw new RemoteError(
          'bus/guardrail-stale',
          `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
          { endpoint, latestVersion: latest?.version ?? null },
        )
      }
      throw new RemoteError(
        'bus/guardrail-invalid',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'GUARDRAIL_SETTINGS_REJECTED' },
      )
    }
  }


  /**
   * `bus/mcpHealth()`：MCP 配置有效性 / 连接状态 / 失败原因 / 工具清单（**只读**）。
   *
   * 没有挂运行时 → `available:false`（不是错误）；有运行时而组合没有 MCP 桥，
   * 运行时的 `mcpHealth()` 同样返回 `available:false`。两种情况都不伪造「零 server」。
   * 本端点**没有控制面**：不能从这里启停 / 重连 / 改配置（契约 §5）。
   */
  mcpHealth(): McpHealthResponseView {
    const runtime = this.taskRuntime
    if (runtime?.mcpHealth === undefined) {
      return { available: false, servers: [] }
    }
    try {
      return runtime.mcpHealth()
    } catch (error) {
      throw new RemoteError(
        'bus/mcp-health-unavailable',
        `bus/mcpHealth: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint: 'bus/mcpHealth' },
      )
    }
  }

  /**
   * `bus/mcpServers()`：MCP 控制面清单（名称 / transport / 启用 / 状态 / 工具数 / 启动错误）。
   *
   * 只读：没有运行时 / 没有控制面时 `available:false`（不是错误，也不冒充「零 server」）。
   */
  mcpServers(): McpServersResponseView {
    const runtime = this.taskRuntime
    if (runtime?.mcpServers === undefined) return { available: false, servers: [] }
    try {
      const result = runtime.mcpServers()
      return { available: result.available, servers: result.servers }
    } catch (error) {
      throw new RemoteError(
        'bus/mcp-unavailable',
        `bus/mcpServers: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint: 'bus/mcpServers' },
      )
    }
  }

  /**
   * `bus/mcpServerCreate(request)`（G18）：新建 `mcp-servers.json` 单条（写命令）。
   *
   * 必须显式 actor；commandId 幂等；重名 / 非法名 / 非法 URL / 非法 command 由运行时
   * （同一 `createMcpServerEntry` 写面）拒绝并映射为 `bus/mcp-config-invalid`。
   * 只写配置，不自动重载（生效仍走显式 `bus/mcpServerReload`）。
   */
  mcpServerCreate(request?: McpServerCreateRequest): McpServerCreateResponseView {
    const endpoint = 'bus/mcpServerCreate'
    if (!isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const name = typeof request.name === 'string' ? request.name.trim() : ''
    if (name.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: name 必须是非空字符串`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request.actorSessionId)
    this.assertActorTopic(endpoint, actor, request.topic)
    const runtime = this.taskRuntime
    if (runtime?.mcpServerCreate === undefined) {
      throw new RemoteError('bus/mcp-unavailable', `${endpoint}: 当前组合没有 MCP 控制面`, { endpoint })
    }
    const payload = {
      name,
      actor,
      ...(request.enabled === undefined ? {} : { enabled: request.enabled }),
      ...(request.transport === undefined ? {} : { transport: request.transport }),
      ...(request.command === undefined ? {} : { command: request.command }),
      ...(request.args === undefined ? {} : { args: request.args }),
      ...(request.env === undefined ? {} : { env: request.env }),
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
      ...(request.url === undefined ? {} : { url: request.url }),
      ...(request.headers === undefined ? {} : { headers: request.headers }),
      ...(request.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: request.toolCallTimeoutMs }),
    }
    const receipt = this.dataCommandReceipt(endpoint, request.commandId, payload, () => {
      try {
        return runtime.mcpServerCreate!({
          ...payload,
          actorSessionId: actor,
        }) as McpServerCreateResponseView
      } catch (error) {
        throw this.mapMcpCommandError(endpoint, error)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /**
   * `bus/mcpServerUpdate(request)`：编辑 `mcp-servers.json` 单条（写命令）。
   *
   * 必须显式 actor；`commandId` 可选（同一 id + 同载荷重试返回首次结果，不重复写文件）。
   * 写文件 + 0600 + 审计在运行时内完成；本层只做门禁 / 幂等与 wire 形状。
   */
  mcpServerUpdate(request?: McpServerUpdateRequest): McpServerUpdateResponseView {
    const endpoint = 'bus/mcpServerUpdate'
    if (!isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const name = typeof request.name === 'string' ? request.name.trim() : ''
    if (name.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: name 必须是非空字符串`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request.actorSessionId)
    this.assertActorTopic(endpoint, actor, request.topic)
    const runtime = this.taskRuntime
    if (runtime?.mcpServerUpdate === undefined) {
      throw new RemoteError('bus/mcp-unavailable', `${endpoint}: 当前组合没有 MCP 控制面`, { endpoint })
    }
    const payload = {
      name,
      actor,
      ...(request.enabled === undefined ? {} : { enabled: request.enabled }),
      ...(request.transport === undefined ? {} : { transport: request.transport }),
      ...(request.command === undefined ? {} : { command: request.command }),
      ...(request.args === undefined ? {} : { args: request.args }),
      ...(request.env === undefined ? {} : { env: request.env }),
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
      ...(request.url === undefined ? {} : { url: request.url }),
      ...(request.headers === undefined ? {} : { headers: request.headers }),
      ...(request.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: request.toolCallTimeoutMs }),
    }
    const receipt = this.dataCommandReceipt(endpoint, request.commandId, payload, () => {
      try {
        return runtime.mcpServerUpdate?.({
          ...payload,
          actorSessionId: actor,
        }) as McpServerUpdateResponseView
      } catch (error) {
        throw this.mapMcpCommandError(endpoint, error)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /**
   * `bus/mcpServerReload(request)`：单 server 撤旧 Fiber → apply 新配置（写命令）。
   *
   * 必须显式 actor；`commandId` 可选。失败 contain（旧配置恢复）由运行时保证，
   * 本层把结构化结果原样回传（ok / restored / error）。
   */
  async mcpServerReload(request?: McpServerReloadRequest): Promise<McpServerReloadResponseView> {
    const endpoint = 'bus/mcpServerReload'
    if (!isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const name = typeof request.name === 'string' ? request.name.trim() : ''
    if (name.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: name 必须是非空字符串`, { endpoint })
    }
    const actor = this.requireActorSession(endpoint, request.actorSessionId)
    this.assertActorTopic(endpoint, actor, request.topic)
    const runtime = this.taskRuntime
    if (runtime?.mcpServerReload === undefined) {
      throw new RemoteError('bus/mcp-unavailable', `${endpoint}: 当前组合没有 MCP 控制面`, { endpoint })
    }
    const payload = { name, actor }
    const receipt = await this.dataCommandReceiptAsync(endpoint, request.commandId, payload, async () => {
      try {
        return await runtime.mcpServerReload?.({ name, actorSessionId: actor }) as McpServerReloadResponseView
      } catch (error) {
        throw this.mapMcpCommandError(endpoint, error)
      }
    })
    return { ...receipt.result, deduplicated: receipt.deduplicated }
  }

  /**
   * `bus/disclosureGet({sessionId?, snapshotId?})`：工具披露读面（只读）。
   *
   * - `snapshotId` → 某次 Run 的披露快照；
   * - `sessionId` → 当前披露集 / 已了解工具 / 可披露候选 + 最近快照；
   * - 两者都缺省 → `available:true` 但 view/snapshot 为 null（不猜会话）。
   */
  disclosureGet(request?: DisclosureGetRequest): DisclosureGetResponseView {
    const endpoint = 'bus/disclosureGet'
    const runtime = this.taskRuntime
    if (runtime?.disclosureGet === undefined) {
      return { available: false, view: null, snapshot: null }
    }
    if (request !== undefined && !isPlainObjectValue(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const sessionId = typeof request?.sessionId === 'string' ? request.sessionId.trim() : undefined
    const snapshotId = typeof request?.snapshotId === 'string' ? request.snapshotId.trim() : undefined
    try {
      const result = runtime.disclosureGet({
        ...(sessionId === undefined || sessionId.length === 0 ? {} : { sessionId }),
        ...(snapshotId === undefined || snapshotId.length === 0 ? {} : { snapshotId }),
      })
      return { available: true, view: result.view, snapshot: result.snapshot }
    } catch (error) {
      throw new RemoteError(
        'bus/disclosure-unavailable',
        `bus/disclosureGet: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  /** MCP 写命令的运行时拒绝 → wire 错误码（非法配置 / 不可用分流）。 */
  private mapMcpCommandError(endpoint: string, error: unknown): never {
    if (error instanceof RemoteError) throw error
    const code = (error as { code?: unknown }).code
    if (code === 'EXIT_UNAVAILABLE') {
      throw new RemoteError('bus/mcp-unavailable', `${endpoint}: ${error instanceof Error ? error.message : String(error)}`, { endpoint })
    }
    throw new RemoteError(
      'bus/mcp-config-invalid',
      `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      { endpoint },
    )
  }

  /**
   * `bus/compensationView({taskId, stepId})`：补偿声明 + 证据边 + 当前状态的只读投影。
   *
   * `available:false` = 组合没有挂任务运行时（不是「任务没有补偿」）；
   * `view:null` = 任务 / 步骤不存在。
   */
  compensationView(taskId?: string, stepId?: string): CompensationViewResponse {
    const endpoint = 'bus/compensationView'
    const task = typeof taskId === 'string' ? taskId.trim() : ''
    const step = typeof stepId === 'string' ? stepId.trim() : ''
    if (task.length === 0 || step.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId / stepId 必须是非空字符串`, { endpoint })
    }
    const runtime = this.taskRuntime
    if (runtime?.compensationView === undefined) {
      return { available: false, reason: `${endpoint}: 当前组合没有挂任务运行时`, view: null }
    }
    try {
      return { available: true, view: runtime.compensationView(task, step) }
    } catch (error) {
      throw new RemoteError(
        'bus/compensation-view-failed',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }

  /**
   * `bus/compensationRun({taskId, stepId, retryUnknown?, retryFailed?})`：补偿的真实执行命令。
   *
   * 写命令：没有运行时 → `bus/runtime-unavailable`（不假装已执行）。会话身份按请求 topic 解析
   * （补偿暂停 / 策略裁决用会话状态）。`retryUnknown` / `retryFailed` 必须同时给
   * `approvedBy` 与 `note`（人工决定要可审计），否则参数非法。
   */
  async compensationRun(taskId?: string, stepId?: string, retryUnknown?: CompensationRetryAuthorization, retryFailed?: CompensationRetryAuthorization, actorSessionId?: string, topic?: string): Promise<CompensationRunResponse> {
    const endpoint = 'bus/compensationRun'
    const task = typeof taskId === 'string' ? taskId.trim() : ''
    const step = typeof stepId === 'string' ? stepId.trim() : ''
    if (task.length === 0 || step.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId / stepId 必须是非空字符串`, { endpoint })
    }
    this.assertActorTopic(endpoint, this.requireActorSession(endpoint, actorSessionId), topic)
    this.assertTaskWriteActor(endpoint, task, actorSessionId, { allowUnclaimed: true })
    const normalizeRetry = (
      key: 'retryUnknown' | 'retryFailed',
      value: CompensationRetryAuthorization | undefined,
    ): CompensationRetryAuthorization | undefined => {
      if (value === undefined) return undefined
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new RemoteError('bus/invalid-args', `${endpoint}: ${key} 必须是对象（approvedBy / note）`, { endpoint })
      }
      const approvedBy = typeof value.approvedBy === 'string' ? value.approvedBy.trim() : ''
      const note = typeof value.note === 'string' ? value.note.trim() : ''
      if (approvedBy.length === 0 || note.length === 0) {
        throw new RemoteError('bus/invalid-args', `${endpoint}: ${key}.approvedBy / note 必须是非空字符串`, { endpoint })
      }
      return { approvedBy, note }
    }
    const approvedRetryUnknown = normalizeRetry('retryUnknown', retryUnknown)
    const approvedRetryFailed = normalizeRetry('retryFailed', retryFailed)
    const runtime = this.taskRuntime
    if (runtime?.compensationRun === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    const sessionId = this.sessionIdForTopic(endpoint)
    try {
      const result = await runtime.compensationRun({
        sessionId,
        taskId: task,
        stepId: step,
        ...(approvedRetryUnknown === undefined ? {} : { retryUnknown: approvedRetryUnknown }),
        ...(approvedRetryFailed === undefined ? {} : { retryFailed: approvedRetryFailed }),
      })
      return { result }
    } catch (error) {
      throw new RemoteError(
        'bus/compensation-run-failed',
        `${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
        { endpoint },
      )
    }
  }



  private requirePersonalMemory(endpoint: string): PersonalMemorySeam {
    if (this.personalMemory === undefined) {
      throw new RemoteError(
        'bus/personal-memory-unavailable',
        `${endpoint}: 当前组合没有个人记忆服务（需要持久化运行时就绪后再试）`,
        { endpoint, reason: 'runtime-unavailable' },
      )
    }
    return this.personalMemory
  }

  /** `bus/personalMemoryList(filters?)`：个人记忆列表 + 置顶计数 + 自动整理开关。 */
  personalMemoryList(filters?: {
    category?: string
    scope?: string
    query?: string
    includeArchived?: boolean
    limit?: number
  }): PersonalMemoryListResponse {
    const endpoint = 'bus/personalMemoryList'
    if (this.personalMemory === undefined) {
      return { available: false, reason: '当前组合没有个人记忆服务', items: [], pinnedCount: 0, pinnedLimit: 20, settings: { autoExtractEnabled: false } }
    }
    const category = typeof filters?.category === 'string' && filters.category.trim().length > 0
      ? filters.category.trim()
      : undefined
    if (category !== undefined && !['preference', 'profile', 'project', 'lesson'].includes(category)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: category 只能是 preference / profile / project / lesson`, { endpoint })
    }
    try {
      this.personalMemory.releaseExpiredPins?.()
    } catch {
      // 释放失败不影响列表。
    }
    const today = this.personalMemory.todayDate?.() ?? new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
    const rows = this.personalMemory.list({
      ...(category === undefined ? {} : { category: category as 'preference' | 'profile' | 'project' | 'lesson' }),
      ...(typeof filters?.scope === 'string' && filters.scope.trim().length > 0 ? { scope: filters.scope.trim() } : {}),
      ...(typeof filters?.query === 'string' && filters.query.trim().length > 0 ? { query: filters.query.trim() } : {}),
      includeArchived: filters?.includeArchived === true,
      ...(typeof filters?.limit === 'number' ? { limit: filters.limit } : {}),
    })
    const memory = this.personalMemory.buildProgressivePromptSection?.()
    const full = new Set(memory?.coreItems.filter(item => item.pinned).map(item => item.id))
    const index = new Set(memory?.coreIndexItems.map(item => item.id))
    const mergedCounts = this.personalMemory.mergedSourceCounts?.() ?? new Map<string, number>()
    const items = rows.map((row) => {
      const item = this.personalMemoryItemView(row, mergedCounts.get(row.id), today)
      if (memory && item.status === 'active' && item.pinned) {
        item.carryMode = full.has(item.id) ? 'full' : index.has(item.id) ? 'index' : 'omitted'
      }
      return item
    })
    return {
      available: true,
      items,
      pinnedFullCount: full.size,
      pinnedIndexCount: index.size,
      pinnedOmittedCount: memory?.coreOmittedCount ?? 0,
      coreCharBudget: memory?.coreCharBudget ?? 2400,
      pinnedCount: items.filter((item) => item.status === 'active' && item.pinned).length,
      pinnedLimit: 20,
      settings: this.personalMemory.getSettings(),
    }
  }

  /** `bus/personalMemorySave(request)`：直接生效（免审批；敏感凭证在库层强制脱敏）。 */
  personalMemorySave(request: PersonalMemorySaveRequest): PersonalMemoryMutationResponse {
    const endpoint = 'bus/personalMemorySave'
    const service = this.requirePersonalMemory(endpoint)
    const content = typeof request?.content === 'string' ? request.content.trim() : ''
    if (content.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: content 不能为空`, { endpoint })
    const category = typeof request?.category === 'string' ? request.category.trim() : ''
    if (!['preference', 'profile', 'project', 'lesson'].includes(category)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: category 只能是 preference / profile / project / lesson`, { endpoint })
    }
    try {
      const result = service.save({
        content,
        category: category as 'preference' | 'profile' | 'project' | 'lesson',
        ...(typeof request.scope === 'string' && request.scope.trim().length > 0 ? { scope: request.scope.trim() } : {}),
        ...(typeof request.scopeLabel === 'string' && request.scopeLabel.trim().length > 0 ? { scopeLabel: request.scopeLabel.trim() } : {}),
        ...(request.pinned === true ? { pinned: true } : {}),
        ...(typeof request.replacesId === 'string' && request.replacesId.trim().length > 0 ? { replacesId: request.replacesId.trim() } : {}),
        ...validityOfRequest(request),
      })
      return {
        ok: true,
        item: this.personalMemoryItemView(result.memory),
        message: result.merged ? '已合并到已有的个人记忆' : result.replacedId === null ? '已记住' : '已更新',
        merged: result.merged,
        replacedId: result.replacedId,
      }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : '保存个人记忆失败' }
    }
  }

  /** `bus/personalMemoryArchive(id, restoreId?)`：软删（保留行，网页可 1 秒内撤销）。 */
  personalMemoryArchive(memoryId?: string, restoreId?: string): PersonalMemoryMutationResponse {
    const endpoint = 'bus/personalMemoryArchive'
    const service = this.requirePersonalMemory(endpoint)
    const id = typeof memoryId === 'string' ? memoryId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: memoryId 不能为空`, { endpoint })
    const restore = typeof restoreId === 'string' ? restoreId.trim() : ''
    try {
      if (restore.length > 0) {
        service.archive(id, restore)
        const rows = service.list({ includeArchived: true, limit: 500 })
        const row = rows.find((entry) => entry.id === id)
        return {
          ok: true,
          ...(row === undefined ? {} : { item: this.personalMemoryItemView(row) }),
          restoredId: restore,
          message: '已撤销这次更新，旧版本已恢复',
        }
      }
      service.archive(id)
      const row = service.list({ includeArchived: true, limit: 500 }).find((entry) => entry.id === id)
      return {
        ok: true,
        ...(row === undefined ? {} : { item: this.personalMemoryItemView(row) }),
        message: '已删除，可撤销',
      }
    } catch (error) {
      throw new RemoteError(
        'bus/personal-memory-not-found',
        `${endpoint}: ${error instanceof Error ? error.message : '个人记忆不存在'}`,
        { endpoint, memoryId: id },
      )
    }
  }

  personalMemoryPurge(memoryId?: string): PersonalMemoryMutationResponse {
    const endpoint = 'bus/personalMemoryPurge'
    const id = typeof memoryId === 'string' ? memoryId.trim() : ''
    if (!id) throw new RemoteError('bus/invalid-args', 'memoryId 不能为空', { endpoint })
    const service = this.requirePersonalMemory(endpoint)
    if (!service.purge) throw new RemoteError('bus/personal-memory-unavailable', '当前无法彻底清除记忆', { endpoint })
    try {
      service.purge(id)
      return { ok: true, message: '已彻底清除，无法撤销' }
    } catch (error) {
      throw new RemoteError('bus/personal-memory-not-found', error instanceof Error ? error.message : '个人记忆不存在',
        { endpoint, memoryId: id })
    }
  }

  /** `bus/personalMemoryRestore(id)`：恢复软删；置顶已满时自动降级为不置顶。 */
  personalMemoryRestore(memoryId?: string): PersonalMemoryMutationResponse {
    const endpoint = 'bus/personalMemoryRestore'
    const service = this.requirePersonalMemory(endpoint)
    const id = typeof memoryId === 'string' ? memoryId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: memoryId 不能为空`, { endpoint })
    try {
      const result = service.restore(id)
      const row = service.list({ includeArchived: true, limit: 500 }).find((entry) => entry.id === id)
      return {
        ok: true,
        ...(row === undefined ? {} : { item: this.personalMemoryItemView(row) }),
        message: result.message,
        pinDropped: result.pinDropped,
      }
    } catch (error) {
      throw new RemoteError(
        'bus/personal-memory-not-found',
        `${endpoint}: ${error instanceof Error ? error.message : '个人记忆不存在'}`,
        { endpoint, memoryId: id },
      )
    }
  }

  /** `bus/personalMemoryUnpin(id)`：撤销自动晋升或取消常驻置顶（保留记忆本身，并阻止之后再自动晋升）。 */
  personalMemoryUnpin(memoryId?: string): PersonalMemoryMutationResponse {
    const endpoint = 'bus/personalMemoryUnpin'
    const service = this.requirePersonalMemory(endpoint)
    const id = typeof memoryId === 'string' ? memoryId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: memoryId 不能为空`, { endpoint })
    try {
      if (typeof service.unpin === 'function') {
        const row = service.unpin(id)
        return {
          ok: true,
          item: this.personalMemoryItemView(row),
          message: '已取消常驻，之后不会再自动设为常驻',
        }
      }
      const existing = service.list({ includeArchived: true, limit: 500 }).find((entry) => entry.id === id)
      if (existing === undefined) throw new Error('要取消常驻的个人记忆不存在')
      if (existing.status !== 'active') throw new Error('已删除的个人记忆不能取消常驻')
      const result = service.save({
        content: existing.content,
        category: existing.category,
        scope: existing.scope,
        scopeLabel: existing.scopeLabel,
        pinned: false,
        replacesId: existing.id,
      })
      return {
        ok: true,
        item: this.personalMemoryItemView(result.memory),
        message: '已取消常驻，之后不会再自动设为常驻',
      }
    } catch (error) {
      throw new RemoteError(
        'bus/personal-memory-not-found',
        `${endpoint}: ${error instanceof Error ? error.message : '个人记忆不存在'}`,
        { endpoint, memoryId: id },
      )
    }
  }

  personalMemoryUndoMerge(memoryId?: string): PersonalMemoryMutationResponse {
    const endpoint = 'bus/personalMemoryUndoMerge'
    const service = this.requirePersonalMemory(endpoint)
    const id = typeof memoryId === 'string' ? memoryId.trim() : ''
    if (id.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: memoryId 不能为空`, { endpoint })
    if (typeof service.undoMerge !== 'function') {
      throw new RemoteError('bus/personal-memory-unavailable', `${endpoint}: 当前记忆服务不支持撤销合并`, { endpoint })
    }
    try {
      const restored = service.undoMerge(id)
      return { ok: true, message: `已撤销合并，原来的 ${restored.length} 条已放回普通记忆` }
    } catch (error) {
      throw new RemoteError(
        'bus/personal-memory-not-found',
        `${endpoint}: ${error instanceof Error ? error.message : '合并记忆不存在'}`,
        { endpoint, memoryId: id },
      )
    }
  }

  /** `bus/personalMemorySettings({ autoExtractEnabled? })`：读 / 切换「对话后自动整理」。 */
  personalMemorySettings(request?: PersonalMemorySettingsRequest): PersonalMemorySettingsResponse {
    if (this.personalMemory === undefined) {
      return { available: false, reason: '当前组合没有个人记忆服务', settings: { autoExtractEnabled: false } }
    }
    if (typeof request?.autoExtractEnabled === 'boolean') {
      return { available: true, settings: this.personalMemory.setAutoExtractEnabled(request.autoExtractEnabled) }
    }
    return { available: true, settings: this.personalMemory.getSettings() }
  }

  /** `bus/personalMemoryExport()`：Markdown 备份（只返回字符串，绝不落盘 / 不碰 Obsidian）。 */
  personalMemoryExport(): PersonalMemoryExportResponse {
    if (this.personalMemory === undefined) {
      return { available: false, reason: '当前组合没有个人记忆服务', markdown: '' }
    }
    return { available: true, markdown: this.personalMemory.exportMarkdown() }
  }

  private personalMemoryItemView(row: {
    id: string
    content: string
    summary?: string
    category: PersonalMemoryItemView['category']
    scope: string
    scopeLabel: string
    pinned: boolean
    pinnedSource?: string | null
    pinPending?: boolean
    saidAt?: number | null
    validFrom?: string | null
    validUntil?: string | null
    timeUncertain?: boolean
    source: PersonalMemoryItemView['source']
    status: PersonalMemoryItemView['status']
    recallCount: number
    lastRecalledAt: number | null
    createdAt: number
    updatedAt: number
  }, mergedFrom?: number, today?: string): PersonalMemoryItemView {
    const validFrom = typeof row.validFrom === 'string' ? row.validFrom : null
    const validUntil = typeof row.validUntil === 'string' ? row.validUntil : null
    const day = today ?? new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
    const timeState: PersonalMemoryItemView['timeState'] = validUntil !== null && validUntil < day
      ? 'expired'
      : validFrom !== null && validFrom > day
        ? 'future'
        : validFrom !== null || validUntil !== null
          ? 'current'
          : row.timeUncertain === true
            ? 'uncertain'
            : 'none'
    const pinnedReason = !row.pinned
      ? undefined
      : row.pinnedSource === 'critical'
        ? 'critical' as const
        : row.pinnedSource === 'auto'
          ? 'frequent' as const
          : 'user' as const
    return {
      id: row.id,
      content: row.content,
      ...(row.summary === undefined ? {} : { summary: row.summary }),
      ...(pinnedReason === undefined ? {} : { pinnedReason }),
      ...(row.pinPending === true ? { pinPending: true } : {}),
      ...(mergedFrom === undefined || mergedFrom < 2 ? {} : { mergedFrom }),
      category: row.category,
      scope: row.scope,
      scopeLabel: row.scopeLabel,
      pinned: row.pinned,
      source: row.source,
      status: row.status,
      recallCount: row.recallCount,
      lastRecalledAt: row.lastRecalledAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      saidAt: typeof row.saidAt === 'number' ? row.saidAt : row.createdAt,
      ...(validFrom === null ? {} : { validFrom }),
      ...(validUntil === null ? {} : { validUntil }),
      timeState,
    }
  }

  /**
   * `bus/memoryList()`：DRAFT 待批 + ACTIVE 生效中（SUSPECT 单列留证）。
   *
   * 只读：激活的唯一通道是 `memory.approve`（/memory 或 bus/memoryApprove），
   * 数据面不做任何「顺手激活」。`requirement` 只带一句精简要求——原始案例不进默认清单。
   */
  memoryList(states?: readonly string[]): MemoryListResponse {
    const endpoint = 'bus/memoryList'
    const store = this.requireStore(endpoint)
    const requested: MemoryAssetState[] = states === undefined
      ? ['DRAFT', 'ACTIVE', 'SUSPECT']
      : (() => {
          if (!Array.isArray(states) || states.length === 0) {
            throw new RemoteError('bus/invalid-args', `${endpoint}: states 必须是非空状态数组（可省略）`, { endpoint })
          }
          const normalized: MemoryAssetState[] = []
          for (const value of states) {
            const upper = typeof value === 'string' ? value.trim().toUpperCase() : ''
            if (!(MEMORY_ASSET_STATES as readonly string[]).includes(upper)) {
              throw new RemoteError(
                'bus/invalid-args',
                `${endpoint}: states 含非法状态 ${JSON.stringify(value)}；允许 ${MEMORY_ASSET_STATES.join(' / ')}`,
                { endpoint },
              )
            }
            if (!normalized.includes(upper as MemoryAssetState)) normalized.push(upper as MemoryAssetState)
          }
          return normalized
        })()
    const allAssets = listMemoryAssetRecords(store, { limit: 10_000 })
    const assets = requested
      .flatMap((state) => listMemoryAssetRecords(store, { state, limit: 10_000 }))
      .sort((left, right) => left.createdAt - right.createdAt || left.assetId.localeCompare(right.assetId))
    const counts: Record<string, number> = {}
    for (const asset of allAssets) {
      const state = asset.state.toUpperCase()
      counts[state] = (counts[state] ?? 0) + 1
    }
    const view = (asset: MemoryAssetRecord): MemoryAssetView => ({
      assetId: asset.assetId,
      assetKind: asset.assetKind,
      version: asset.version,
      state: asset.state,
      scope: asset.scope,
      memoryScopeId: asset.memoryScopeId,
      requirement: ruleTextOf(asset.assetKind, asset.content) ?? '',
      enforcementIds: asset.enforcementIds,
      approvedBy: asset.approvedBy,
      approvedAt: asset.approvedAt,
      createdBy: asset.createdBy,
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    })
    const all = assets.map(view)
    return {
      generatedAt: Date.now(),
      all,
      draft: all.filter((asset) => asset.state.toUpperCase() === 'DRAFT'),
      active: all.filter((asset) => asset.state.toUpperCase() === 'ACTIVE'),
      suspect: all.filter((asset) => asset.state.toUpperCase() === 'SUSPECT'),
      counts,
    }
  }

  /**
   * `bus/memoryApprove(assetId, approvedScope?)`：= 领域 `memory.approve` 薄壳。
   * 省略 scope = 沿用资产当前作用域（面板上看到的那一行就是批准值；域层仍要求显式 scope）。
   */
  memoryApprove(assetId?: string, approvedScope?: string, commandId?: string, expectedAssetVersion?: number, recoveryReviewRefsJson?: string, actorSessionId?: string, topic?: string): MemoryMutationResponse {
    const endpoint = 'bus/memoryApprove'
    const store = this.requireStore(endpoint)
    const id = typeof assetId === 'string' ? assetId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    }
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    this.requireMemoryWriteActor(endpoint, actorSessionId, topic)
    const asset = getMemoryAssetRecord(store, id)
    if (asset === undefined) {
      throw new RemoteError('bus/memory-not-found', `${endpoint}: 记忆资产不存在 ${id}`, { endpoint, assetId: id })
    }
    const scope = typeof approvedScope === 'string' && approvedScope.trim().length > 0
      ? approvedScope.trim()
      : asset.scope
    const expected = expectedAssetVersion ?? asset.version
    const recoveryReviewRefs = parseRecoveryReviewRefs(recoveryReviewRefsJson)
    const run = (): Record<string, unknown> => {
      const result = this.domainOf(store).approveMemory(asset.assetId, expected, {
        approvedScope: scope,
        approvedBy: 'USER',
        ...(recoveryReviewRefs === undefined ? {} : { recoveryReviewRefs }),
      })
      return result.ok ? result.result : { __memoryError: result.error }
    }
    const receipt = this.decisionCommandReceipt(
      endpoint,
      commandId,
      { assetId: id, approvedScope: scope, expected, recoveryReviewRefs },
      run,
    )
    const result = receipt.result
    if (result.__memoryError !== undefined) {
      const latest = getMemoryAssetRecord(store, asset.assetId)
      return {
        ok: false,
        error: result.__memoryError as DomainErrorView,
        ...(latest === undefined ? {} : { latestAssetVersion: latest.version }),
      }
    }
    // P1-1 · MEMORY_ASSET_STATE_CHANGED（web 批准路径）；回执命中的重试不伪造第二次迁移。
    if (!receipt.deduplicated) {
      try {
        this.publishOnDefaultTopic('MEMORY_ASSET_STATE_CHANGED', memoryAssetStateChangedPayload({
          assetKind: asset.assetKind,
          assetId: asset.assetId,
          version: Number(result.version ?? asset.version + 1),
          fromState: String(result.previousState ?? asset.state),
          toState: String(result.state ?? 'ACTIVE'),
          actor: 'USER',
          reason: 'approved from bus',
        }))
      } catch {
        // best-effort。
      }
    }
    return { ok: true, result, projection: this.taskRuntime?.refreshMemoryProjection?.() ?? null }
  }

  memoryPreview(taskId?: string, injectionPoint?: string, workspaceId?: string, memoryScopeId?: string, taskType?: string): Record<string, unknown> {
    const endpoint = 'bus/memoryPreview'
    const store = this.requireStore(endpoint)
    const id = typeof taskId === 'string' ? taskId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串`, { endpoint })
    }
    const point = (typeof injectionPoint === 'string' && injectionPoint.trim().length > 0
      ? injectionPoint.trim().toUpperCase()
      : 'STEP_EXECUTION') as InjectionPoint
    const explicitWorkspace = typeof workspaceId === 'string' && workspaceId.trim().length > 0 ? workspaceId.trim() : undefined
    const explicitScope = typeof memoryScopeId === 'string' && memoryScopeId.trim().length > 0 ? memoryScopeId.trim() : undefined
    const explicitTaskType = typeof taskType === 'string' && taskType.trim().length > 0 ? taskType.trim() : undefined
    // 未显式给上下文时按当前会话绑定解析（与 T01 runtime memoryPreview 同一来源）。
    const derived = explicitWorkspace === undefined || explicitScope === undefined || explicitTaskType === undefined
      ? (() => {
          const session = this.trySessionIdForTopic(endpoint)
          return session === null ? null : this.memoryScopeContextOf(session, endpoint)
        })()
      : null
    try {
      const preview = this.domainOf(store).memoryPreview(id, point, {
        workspaceId: explicitWorkspace ?? derived?.workspaceId ?? null,
        memoryScopeId: explicitScope ?? derived?.memoryScopeId ?? null,
        taskType: explicitTaskType ?? derived?.taskType ?? null,
      })
      return { ok: true, taskId: preview.taskId, injectionPoint: preview.injectionPoint, preview: preview.preview }
    } catch (error) {
      const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code?: string }).code) : ''
      if (code === 'EXIT_NOT_FOUND') {
        throw new RemoteError('bus/task-not-found', `${endpoint}: 任务不存在 ${id}`, { endpoint, taskId: id })
      }
      throw error
    }
  }

  /**
   * `bus/memoryGet(request)`：资产详情（完整内容、版本历史、enforcement、案例、实际生效快照）。
   * 默认只允许 global + 当前会话工作区相关 scope；跨区必须显式 includeCrossScope 并留审计。
   */
  memoryGet(request?: {
    assetId?: string
    actorSessionId?: string
    includeCrossScope?: boolean
  }): MemoryAssetDetailResponse {
    const endpoint = 'bus/memoryGet'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    const assetId = typeof request?.assetId === 'string' ? request.assetId.trim() : ''
    if (assetId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    }
    const asset = getMemoryAssetRecord(store, assetId)
    if (asset === undefined) {
      throw new RemoteError('bus/memory-not-found', `${endpoint}: 记忆资产不存在 ${assetId}`, { endpoint, assetId })
    }
    const context = this.memoryScopeContextOf(request?.actorSessionId, endpoint)
    const crossScope = !ruleScopeMatches(asset.scope, context.memoryScopeId, {
      workspaceId: context.workspaceId,
      taskId: context.taskId,
    })
    if (crossScope && request?.includeCrossScope !== true) {
      throw new RemoteError(
        'bus/memory-cross-region',
        `${endpoint}: 资产 ${assetId} 属于 ${asset.scope}，与当前工作区无关；请显式选择跨区读取`,
        { endpoint, assetId },
      )
    }
    if (crossScope && request?.includeCrossScope === true) {
      this.domainOf(store).auditMemoryCrossRegionRead({
        actor: context.actor,
        assetIds: [assetId],
        memoryScopeId: context.memoryScopeId,
        workspaceId: context.workspaceId,
      })
    }
    const versions = listMemoryAssetVersionRecords(store, assetId)
    const enforcements = this.domainOf(store).listMemoryEnforcements(assetId)
    const caseIds = new Set<string>()
    for (const ref of asset.sourceRefs) {
      if (ref.startsWith('case:')) caseIds.add(ref.slice('case:'.length))
    }
    const content = asset.content
    if (isPlainRecord(content) && Array.isArray(content.source_case_ids)) {
      for (const item of content.source_case_ids) {
        if (typeof item === 'string') caseIds.add(item)
      }
    }
    const cases = [...caseIds].sort().flatMap((caseId) => {
      const record = getCorrectionCaseRecord(store, caseId)
      if (record === undefined) return []
      return [caseViewOf(record, { includeContext: false })]
    })
    const ruleSnapshots = this.domainOf(store).listApplicableRuleSetsForAsset(assetId, 20)
      .map((set) => {
        const item = set.items.find((candidate) => candidate.assetId === assetId)
        return {
          applicableRuleSetId: set.applicableRuleSetId,
          taskId: set.taskId,
          runId: set.runId,
          stepId: set.stepId,
          ruleSnapshotId: set.ruleSnapshotId,
          assetVersion: item?.version ?? null,
          injectionPoint: item?.injectionPoint ?? null,
          createdAt: set.createdAt,
        }
      })
    return {
      ok: true,
      asset: {
        ...memoryAssetRecordView(asset),
        stateEnteredAt: stateEnteredAtOf(versions.map((row) => ({
          version: row.version,
          state: row.state,
          createdAt: row.createdAt,
        })), asset.createdAt),
      },
      versions: versions.map((row) => ({
        versionId: row.versionId,
        version: row.version,
        state: row.state,
        scope: row.scope,
        content: row.content,
        sourceRefs: row.sourceRefs,
        enforcement: row.enforcement,
        suspectEvidenceRefs: row.suspectEvidenceRefs,
        recoveryReviewRefs: row.recoveryReviewRefs,
        reason: row.reason,
        approvedBy: row.approvedBy,
        approvedAt: row.approvedAt,
        createdAt: row.createdAt,
      })),
      enforcements: enforcements.map((row) => ({
        enforcementId: row.enforcementId,
        version: row.version,
        kind: row.kind,
        validatorRef: row.validatorRef,
        workflowStepId: row.workflowStepId,
        onFailure: row.onFailure,
      })),
      cases,
      ruleSnapshots,
      stateEnteredAt: stateEnteredAtOf(versions.map((row) => ({
        version: row.version,
        state: row.state,
        createdAt: row.createdAt,
      })), asset.createdAt),
      crossScope,
    }
  }

  /**
   * `bus/memoryPropose(request)`：三入口统一（全部只产 DRAFT）。
   *
   * - MANUAL：手动草案；
   * - CORRECTION：必须指向真实纠偏案例，案例引用进 source_refs / source_case_ids；
   * - POST_COMPLETION：只接受已完成任务；`decline:true` 只留拒绝痕迹，不产资产；
   * - SOURCE_TASKS：用户指定 A/B/C → 完整 WorkflowSpec DRAFT；
   * - `useModel:true` 才调用语义端口（预算门 + 脱敏 + memory_check 用量归因），缺省零 LLM。
   */
  async memoryPropose(request?: MemoryProposeRequest): Promise<MemoryProposeResponse> {
    const endpoint = 'bus/memoryPropose'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const req = (request ?? {}) as MemoryProposeRequest
    const store = this.requireStore(endpoint)
    const domain = this.domainOf(store)
    const actor = this.requireActorSession(endpoint, req.actorSessionId)
    const entry = typeof req.entry === 'string' && req.entry.trim().length > 0
      ? req.entry.trim().toUpperCase()
      : 'MANUAL'
    if (!['MANUAL', 'CORRECTION', 'POST_COMPLETION', 'SOURCE_TASKS'].includes(entry)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: entry 必须是 MANUAL / CORRECTION / POST_COMPLETION / SOURCE_TASKS`, { endpoint })
    }
    if (req.commandId !== undefined && (typeof req.commandId !== 'string' || req.commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    // 回执命中早返回：**不再调用模型**（同一 commandId 重试不重复花钱 / 不重复升版）。
    if (typeof req.commandId === 'string') {
      try {
        const identity = { commandId: req.commandId, type: 'memory.propose', payload: { entry, request: req } }
        const recalled = recallDecisionReceipt(store, {
          ...identity,
          payloadHash: decisionPayloadHash(identity),
        })
        if (recalled.kind === 'conflict') throw new DecisionCommandConflictError(recalled.reason)
        if (recalled.kind === 'hit') {
          return { ok: true, entry, result: { ...recalled.result, deduplicated: true } }
        }
      } catch (error) {
        this.mapMemoryCommandConflict(endpoint, req.commandId, error)
      }
    }
    const notes = typeof req.notes === 'string' ? redactMemoryText(req.notes.trim()) : ''
    const needsContent = entry !== 'SOURCE_TASKS' && !(entry === 'POST_COMPLETION' && req.decline === true)
    if (needsContent && (req.assetKind === undefined || req.content === undefined)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: ${entry} 需要 assetKind 与 content`, { endpoint })
    }
    const wantsModel = req.useModel === true
      && (entry === 'SOURCE_TASKS' || entry === 'POST_COMPLETION')
      && !(entry === 'POST_COMPLETION' && req.decline === true)
    const modelOutcome: MemoryProposeResponse['model'] = wantsModel
      ? await this.synthesizeMemoryDraft({
          purpose: entry === 'SOURCE_TASKS' ? 'WORKFLOW_FROM_TASKS' : 'POST_COMPLETION',
          taskIds: entry === 'SOURCE_TASKS'
            ? (Array.isArray(req.sourceTaskIds) ? req.sourceTaskIds.filter((item): item is string => typeof item === 'string') : [])
            : (typeof req.taskId === 'string' ? [req.taskId] : []),
          notes,
        })
      : req.useModel === true
        ? { status: 'NOT_RUN', reason: 'useModel 只支持 SOURCE_TASKS / POST_COMPLETION（其余入口保持确定性）' }
        : undefined

    if (entry === 'POST_COMPLETION' && req.decline === true) {
      const taskId = typeof req.taskId === 'string' ? req.taskId.trim() : ''
      if (taskId.length === 0) {
        throw new RemoteError('bus/invalid-args', `${endpoint}: 拒绝「固化经验」必须给出任务 id`, { endpoint })
      }
      const reason = typeof req.reason === 'string' && req.reason.trim().length > 0
        ? redactMemoryText(req.reason.trim())
        : 'user_declined'
      const effect = (): Record<string, unknown> => {
        const result = domain.recordExperienceDecision({ taskId, declined: true, reason })
        if (!result.ok) throw new BusDomainRejection(result.error)
        return { declined: true, taskId, reason }
      }
      const receipt = req.commandId === undefined
        ? { result: effect(), deduplicated: false }
        : runDecisionCommand(store, {
            commandId: req.commandId,
            type: 'memory.experience.decline',
            payload: { taskId, reason },
          }, effect)
      return {
        ok: true,
        entry,
        declined: true,
        result: { ...receipt.result, deduplicated: receipt.deduplicated },
        ...(modelOutcome === undefined ? {} : { model: modelOutcome }),
      }
    }

    const effect = async (): Promise<Record<string, unknown>> => {
      let command: CommandResult
      if (entry === 'SOURCE_TASKS') {
        const sourceTaskIds = Array.isArray(req.sourceTaskIds)
          ? req.sourceTaskIds.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          : []
        if (sourceTaskIds.length === 0) {
          throw new RemoteError('bus/invalid-args', `${endpoint}: SOURCE_TASKS 至少需要一个来源任务`, { endpoint })
        }
        command = domain.proposeWorkflowFromTasks({
          sourceTaskIds,
          ...(req.idempotencyKey === undefined ? {} : { idempotencyKey: req.idempotencyKey }),
          ...(req.scope === undefined ? {} : { scope: req.scope }),
          createdBy: 'USER',
          ...(notes.length === 0 ? {} : { notes }),
          ...(modelOutcome?.status === 'COMPLETED' && typeof modelOutcome.summary === 'string'
            ? { modelSummary: modelOutcome.summary }
            : {}),
        })
      } else {
        if (req.assetKind === undefined || req.content === undefined) {
          throw new RemoteError('bus/invalid-args', `${endpoint}: ${entry} 需要 assetKind 与 content`, { endpoint })
        }
        let content = req.content
        const mergedNotes = notes.length > 0 && isPlainRecord(content)
          ? { ...content, notes }
          : content
        if (isPlainRecord(mergedNotes) && modelOutcome?.status === 'COMPLETED' && typeof modelOutcome.summary === 'string') {
          content = { ...mergedNotes, model_summary: modelOutcome.summary }
        } else {
          content = mergedNotes
        }
        command = domain.proposeMemory({
          assetKind: req.assetKind,
          content,
          idempotencyKey: req.idempotencyKey ?? `bus:${sha256Hex(JSON.stringify({ entry, content, scope: req.scope ?? null })).slice(0, 20)}`,
          ...(req.scope === undefined ? {} : { scope: req.scope }),
          ...(typeof req.correctionId === 'string' ? { correctionId: req.correctionId } : {}),
          ...(typeof req.taskId === 'string' ? { taskId: req.taskId } : {}),
          ...(Array.isArray(req.sourceTaskIds) ? { sourceTaskIds: req.sourceTaskIds } : {}),
          createdBy: 'USER',
        })
      }
      if (!command.ok) throw new BusDomainRejection(command.error)
      return command.result
    }
    try {
      let receipt: { result: Record<string, unknown>; deduplicated: boolean }
      try {
        receipt = req.commandId === undefined
          ? { result: await effect(), deduplicated: false }
          : await runDecisionCommandAsync(store, {
              commandId: req.commandId,
              type: 'memory.propose',
              payload: { entry, request },
            }, effect)
      } catch (error) {
        this.mapMemoryCommandConflict(endpoint, req.commandId, error)
      }
      if (!receipt.deduplicated) {
        const assetId = typeof receipt.result.assetId === 'string' ? receipt.result.assetId : ''
        if (assetId.length > 0) {
          try {
            this.publishOnDefaultTopic('MEMORY_ASSET_STATE_CHANGED', memoryAssetStateChangedPayload({
              assetKind: String(receipt.result.assetKind ?? req.assetKind ?? 'PREFERENCE'),
              assetId,
              version: Number(receipt.result.version ?? 1),
              fromState: null,
              toState: String(receipt.result.state ?? 'DRAFT'),
              actor: 'USER',
              reason: 'proposed from bus',
            }))
          } catch {
            // best-effort。
          }
        }
      }
      const projection = this.taskRuntime?.refreshMemoryProjection?.() ?? null
      return {
        ok: true,
        entry,
        result: { ...receipt.result, deduplicated: receipt.deduplicated },
        ...(modelOutcome === undefined ? {} : { model: modelOutcome }),
        projection,
      }
    } catch (error) {
      if (error instanceof BusDomainRejection) {
        return { ok: false, entry, error: error.view, ...(modelOutcome === undefined ? {} : { model: modelOutcome }) }
      }
      throw error
    }
  }

  /** 记忆命令的异载荷同 commandId：结构化 `bus/command-conflict`，不冒成 gateway/internal。 */
  private mapMemoryCommandConflict(endpoint: string, commandId: string | undefined, error: unknown): never {
    if (error instanceof DecisionCommandConflictError) {
      throw new RemoteError('bus/command-conflict', `${endpoint}: ${error.message}`, {
        endpoint,
        commandId: commandId ?? '',
      })
    }
    throw error
  }

  /**
   * `bus/memoryRollback(request)`：以旧 asset/version 新建 DRAFT（不改旧资产 / 当前指针），
   * 激活仍需 memory.approve。版本 + commandId 提供跨端幂等。
   */
  memoryRollback(request?: {
    assetId?: string
    version?: number
    scope?: string
    commandId?: string
    actorSessionId?: string
  }): MemoryMutationResponse {
    const endpoint = 'bus/memoryRollback'
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    const assetId = typeof request.assetId === 'string' ? request.assetId.trim() : ''
    if (assetId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    }
    this.requireActorSession(endpoint, request.actorSessionId)
    const effect = (): Record<string, unknown> => {
      const result = this.domainOf(store).rollbackMemory(assetId, request.version, {
        ...(request.scope === undefined ? {} : { scope: request.scope }),
        createdBy: 'USER',
      })
      if (!result.ok) throw new BusDomainRejection(result.error)
      return result.result
    }
    try {
      const receipt = this.decisionCommandReceipt(
        endpoint,
        request.commandId,
        { assetId, version: request.version ?? null, scope: request.scope ?? null },
        effect,
      )
      const projection = this.taskRuntime?.refreshMemoryProjection?.() ?? null
      return { ok: true, result: { ...receipt.result, deduplicated: receipt.deduplicated }, projection }
    } catch (error) {
      if (error instanceof BusDomainRejection) return { ok: false, error: error.view }
      throw error
    }
  }

  /**
   * `bus/correctionRecord(request)`：入口一的事实保存（before/after/user_instruction/refs +
   * 脱敏标记）；**不产资产、不激活**——随后只能 memory.propose 生成 DRAFT。
   */
  correctionRecord(request?: {
    correctionId?: string
    taskId?: string
    runId?: string
    stepId?: string
    turnId?: string
    toolCallIds?: string[]
    context?: unknown
    sourceRefs?: string[]
    beforeRef?: string
    userInstructionRef?: string
    afterRef?: string
    diffRef?: string
    verificationRefs?: string[]
    redaction?: { applied: boolean; policy?: string }
    commandId?: string
    actorSessionId?: string
  }): { ok: boolean; correctionId: string; draftRequired: true; redaction: { applied: boolean; policy: string } } {
    const endpoint = 'bus/correctionRecord'
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    this.requireActorSession(endpoint, request.actorSessionId)
    const userInstructionRef = typeof request.userInstructionRef === 'string' ? request.userInstructionRef.trim() : ''
    if (userInstructionRef.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: userInstructionRef 必须是非空字符串`, { endpoint })
    }
    const redaction = {
      applied: request.redaction?.applied === true,
      policy: typeof request.redaction?.policy === 'string' && request.redaction.policy.trim().length > 0
        ? request.redaction.policy.trim()
        : 'local-only',
    }
    const context = {
      ...(isPlainRecord(request.context) ? request.context : {}),
      ...(Array.isArray(request.sourceRefs) ? { source_refs: request.sourceRefs.filter((item) => typeof item === 'string') } : {}),
      redaction,
    }
    const result = (() => {
      const effect = (): Record<string, unknown> => {
        const recorded = this.domainOf(store).recordCorrection({
          ...(request.correctionId === undefined ? {} : { correctionId: request.correctionId }),
          ...(request.taskId === undefined ? {} : { taskId: request.taskId }),
          ...(request.runId === undefined ? {} : { runId: request.runId }),
          ...(request.stepId === undefined ? {} : { stepId: request.stepId }),
          ...(request.turnId === undefined ? {} : { turnId: request.turnId }),
          ...(request.toolCallIds === undefined ? {} : { toolCallIds: request.toolCallIds }),
          context,
          ...(request.beforeRef === undefined ? {} : { beforeRef: request.beforeRef }),
          userInstructionRef,
          ...(request.afterRef === undefined ? {} : { afterRef: request.afterRef }),
          ...(request.diffRef === undefined ? {} : { diffRef: request.diffRef }),
          ...(request.verificationRefs === undefined ? {} : { verificationRefs: request.verificationRefs }),
        })
        if (!recorded.ok) {
          throw new RemoteError('bus/invalid-args', `${endpoint}: ${recorded.error.code} — ${recorded.error.message}`, { endpoint })
        }
        return recorded.result
      }
      return request.commandId === undefined
        ? effect()
        : runDecisionCommand(store, {
            commandId: request.commandId,
            type: 'correction.record',
            payload: {
              correctionId: request.correctionId ?? null,
              taskId: request.taskId ?? null,
              userInstructionRef,
              beforeRef: request.beforeRef ?? null,
              afterRef: request.afterRef ?? null,
              diffRef: request.diffRef ?? null,
            },
          }, effect).result
    })()
    return {
      ok: true,
      correctionId: String(result.correctionId),
      draftRequired: true,
      redaction,
    }
  }

  /** `bus/correctionCaseGet(request)`：案例读面（默认脱敏；原文命中敏感 → 明确拒绝）。 */
  correctionCaseGet(request?: {
    correctionId?: string
    includeRawSensitive?: boolean
    actorSessionId?: string
  }): CorrectionCaseGetResponse {
    const endpoint = 'bus/correctionCaseGet'
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    if (request.actorSessionId !== undefined) this.requireActorSession(endpoint, request.actorSessionId)
    const correctionId = typeof request.correctionId === 'string' ? request.correctionId.trim() : ''
    if (correctionId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: correctionId 必须是非空字符串`, { endpoint })
    }
    const record = getCorrectionCaseRecord(store, correctionId)
    if (record === undefined) {
      throw new RemoteError('bus/case-not-found', `${endpoint}: 纠偏案例不存在 ${correctionId}`, { endpoint, correctionId })
    }
    const sensitive = scanMemorySensitiveValue(record.context)
      || record.toolCallIds.some((item) => scanMemorySensitiveValue(item))
    if (sensitive && request.includeRawSensitive === true) {
      throw new RemoteError(
        'bus/case-sensitive-denied',
        `${endpoint}: 案例包含疑似凭证 / 密钥内容，拒绝通过总线返回原文；请使用本地核查入口`,
        { endpoint, correctionId },
      )
    }
    return { ok: true, case: caseViewOf(record, { includeContext: true }) }
  }

  /** `bus/correctionCaseList(request)`：案例分页（默认脱敏，按创建时间倒序）。 */
  correctionCaseList(request?: {
    taskId?: string
    limit?: number
    cursor?: string
    actorSessionId?: string
  }): CorrectionCaseListResponse {
    const endpoint = 'bus/correctionCaseList'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    if (request?.actorSessionId !== undefined) this.requireActorSession(endpoint, request.actorSessionId)
    const limit = Math.min(100, Math.max(1, Math.trunc(request?.limit ?? 20)))
    const taskId = typeof request?.taskId === 'string' && request.taskId.trim().length > 0 ? request.taskId.trim() : undefined
    const records = listCorrectionCaseRecords(store, {
      ...(taskId === undefined ? {} : { taskId }),
      limit: 5_000,
    }).slice().sort((left, right) => right.createdAt - left.createdAt || right.correctionId.localeCompare(left.correctionId))
    const after = decodeCursor(request?.cursor)
    const filtered = after === null
      ? records
      : records.filter((record) => record.createdAt < after.createdAt
        || (record.createdAt === after.createdAt && record.correctionId < after.id))
    const page = filtered.slice(0, limit)
    const last = page.at(-1)
    const nextCursor = filtered.length > limit && last !== undefined
      ? encodeCursor({ createdAt: last.createdAt, id: last.correctionId })
      : null
    return { ok: true, cases: page.map((record) => caseViewOf(record, { includeContext: false })), nextCursor }
  }

  /** `bus/memoryMaintenanceList(request)`：整理运行读面（FAILED / PARTIAL 不隐藏，按周期倒序）。 */
  memoryMaintenanceList(request?: {
    kind?: string
    limit?: number
    cursor?: string
    actorSessionId?: string
  }): MemoryMaintenanceListResponse {
    const endpoint = 'bus/memoryMaintenanceList'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    if (request?.actorSessionId !== undefined) this.requireActorSession(endpoint, request.actorSessionId)
    const limit = Math.min(200, Math.max(1, Math.trunc(request?.limit ?? 50)))
    const kind = typeof request?.kind === 'string' && request.kind.trim().length > 0
      ? request.kind.trim().toUpperCase()
      : undefined
    const records = listMemoryMaintenanceRunRecords(store, {
      ...(kind === undefined ? {} : { kind }),
      limit: 10_000,
    }).slice().sort((left, right) => right.scheduledFor - left.scheduledFor
      || right.version - left.version
      || right.createdAt - left.createdAt)
    const after = decodeMaintenanceCursor(request?.cursor)
    const filtered = after === null
      ? records
      : records.filter((record) => record.scheduledFor < after.scheduledFor
        || (record.scheduledFor === after.scheduledFor && record.version < after.version)
        || (record.scheduledFor === after.scheduledFor && record.version === after.version && record.runId < after.runId))
    const page = filtered.slice(0, limit)
    const last = page.at(-1)
    const nextCursor = filtered.length > limit && last !== undefined
      ? encodeMaintenanceCursor({ scheduledFor: last.scheduledFor, version: last.version, runId: last.runId })
      : null
    const byKind: Record<string, number> = {}
    const byStatus: Record<string, number> = {}
    for (const record of records) {
      byKind[record.kind] = (byKind[record.kind] ?? 0) + 1
      byStatus[record.status] = (byStatus[record.status] ?? 0) + 1
    }
    return {
      ok: true,
      runs: page.map((record) => ({
        runId: record.runId,
        kind: record.kind,
        scheduledFor: record.scheduledFor,
        report: record.report,
        gcActions: record.gcActions,
        status: record.status,
        version: record.version,
        triggerId: record.triggerId,
        createdAt: record.createdAt,
      })),
      nextCursor,
      counts: { byKind, byStatus },
    }
  }

  /** `bus/memoryMaintenanceRun(request)`：显式触发整理（semantic=true 才可能调用模型）。 */
  async memoryMaintenanceRun(request?: {
    kind?: MemoryMaintenanceKind
    semantic?: boolean
    date?: string
    actorSessionId?: string
  }): Promise<Record<string, unknown>> {
    const endpoint = 'bus/memoryMaintenanceRun'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    this.requireActorSession(endpoint, request?.actorSessionId)
    const runtime = this.taskRuntime
    if (runtime?.runMemoryMaintenance === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂任务运行时`, { endpoint })
    }
    const deterministic = runtime.runMemoryMaintenance({
      ...(request?.date === undefined ? {} : { date: request.date }),
      ...(request?.kind === undefined ? {} : { kinds: [request.kind] }),
    })
    const semantic = request?.semantic === true && runtime.runMemorySemanticMaintenance !== undefined
      ? await runtime.runMemorySemanticMaintenance({
          ...(request?.date === undefined ? {} : { date: request.date }),
          ...(request?.kind === undefined ? {} : { kind: request.kind }),
        })
      : undefined
    return {
      ok: true,
      runs: deterministic.runs,
      findings: deterministic.findings,
      ...(semantic === undefined ? {} : { semantic }),
    }
  }

  /** `bus/memoryProjectionRebuild()`：显式重建 Markdown 投影（失败不改规则）。 */
  memoryProjectionRebuild(request?: { actorSessionId?: string }): Record<string, unknown> {
    const endpoint = 'bus/memoryProjectionRebuild'
    this.requireActorSession(endpoint, request?.actorSessionId)
    const projection = this.taskRuntime?.refreshMemoryProjection?.()
    if (projection === undefined || projection === null) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有配置投影根`, { endpoint })
    }
    return { ok: projection.ok, projection }
  }

  /** `bus/memoryReject(assetId)`：= 领域 `memory.reject` 薄壳（只能拒绝 DRAFT）。 */
  memoryReject(assetId?: string, commandId?: string, expectedAssetVersion?: number, actorSessionId?: string, topic?: string): MemoryMutationResponse {
    const endpoint = 'bus/memoryReject'
    const store = this.requireStore(endpoint)
    const id = typeof assetId === 'string' ? assetId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    }
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    this.requireMemoryWriteActor(endpoint, actorSessionId, topic)
    const asset = getMemoryAssetRecord(store, id)
    if (asset === undefined) {
      throw new RemoteError('bus/memory-not-found', `${endpoint}: 记忆资产不存在 ${id}`, { endpoint, assetId: id })
    }
    const expected = expectedAssetVersion ?? asset.version
    const run = (): Record<string, unknown> => {
      const rejected = this.domainOf(store).rejectMemory(asset.assetId, expected, { reason: 'rejected from bus' })
      return rejected.ok ? rejected.result : { __memoryError: rejected.error }
    }
    const receipt = this.decisionCommandReceipt(
      endpoint,
      commandId,
      { assetId: id, expected },
      run,
    )
    const result = receipt.result
    if (result.__memoryError !== undefined) {
      const latest = getMemoryAssetRecord(store, asset.assetId)
      return {
        ok: false,
        error: result.__memoryError as DomainErrorView,
        ...(latest === undefined ? {} : { latestAssetVersion: latest.version }),
      }
    }
    // P1-1 · MEMORY_ASSET_STATE_CHANGED（web 拒绝路径）；回执命中的重试不伪造第二次迁移。
    if (!receipt.deduplicated) {
      try {
        this.publishOnDefaultTopic('MEMORY_ASSET_STATE_CHANGED', memoryAssetStateChangedPayload({
          assetKind: asset.assetKind,
          assetId: asset.assetId,
          version: Number(result.version ?? asset.version + 1),
          fromState: String(result.previousState ?? asset.state),
          toState: String(result.state ?? 'REJECTED'),
          actor: 'USER',
          reason: 'rejected from bus',
        }))
      } catch {
        // best-effort。
      }
    }
    return { ok: true, result, projection: this.taskRuntime?.refreshMemoryProjection?.() ?? null }
  }

  /**
   * `bus/memorySuspect(request)`：反例 → SUSPECT（reason + evidence refs 必填）。
   * 写命令：expected version + commandId + actor（资产跨任务，不做 task claim 门）。
   */
  memorySuspect(request?: {
    assetId?: string
    expectedAssetVersion?: number
    reason?: string
    evidenceRefs?: string[]
    commandId?: string
    actorSessionId?: string
  }, topic?: string): MemoryMutationResponse {
    const endpoint = 'bus/memorySuspect'
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const assetId = typeof request.assetId === 'string' ? request.assetId.trim() : ''
    if (assetId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    const expected = request.expectedAssetVersion
    if (!Number.isInteger(expected) || (expected as number) < 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedAssetVersion 必须是非负整数`, { endpoint })
    }
    const reason = typeof request.reason === 'string' ? request.reason.trim() : ''
    if (reason.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: reason 必须是非空字符串`, { endpoint })
    const evidenceRefs = Array.isArray(request.evidenceRefs)
      ? request.evidenceRefs.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : []
    if (evidenceRefs.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: evidenceRefs 至少需要一条证据 ref`, { endpoint })
    }
    this.requireMemoryWriteActor(endpoint, request.actorSessionId, topic)
    return this.memoryLifecycleResponse(endpoint, assetId, expected as number, request.commandId, {
      assetId,
      expectedAssetVersion: expected,
      reason,
      evidenceRefs,
    }, (domain, asset) => domain.suspectMemory(asset.assetId, expected as number, { reason, evidenceRefs }), 'SUSPECT', 'suspected from bus')
  }

  /** `bus/memoryDisable(request)`：显式停用（不注入；历史保留）。 */
  memoryDisable(request?: {
    assetId?: string
    expectedAssetVersion?: number
    reason?: string
    commandId?: string
    actorSessionId?: string
  }, topic?: string): MemoryMutationResponse {
    const endpoint = 'bus/memoryDisable'
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const assetId = typeof request.assetId === 'string' ? request.assetId.trim() : ''
    if (assetId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    const expected = request.expectedAssetVersion
    if (!Number.isInteger(expected) || (expected as number) < 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedAssetVersion 必须是非负整数`, { endpoint })
    }
    const reason = typeof request.reason === 'string' && request.reason.trim().length > 0 ? request.reason.trim() : undefined
    this.requireMemoryWriteActor(endpoint, request.actorSessionId, topic)
    return this.memoryLifecycleResponse(endpoint, assetId, expected as number, request.commandId, {
      assetId,
      expectedAssetVersion: expected,
      ...(reason === undefined ? {} : { reason }),
    }, (domain, asset) => domain.disableMemory(asset.assetId, expected as number, reason === undefined ? {} : { reason }), 'DISABLED', reason ?? 'disabled from bus')
  }

  /** `bus/memoryRetire(request)`：显式退役（历史保留，不物理删除）。 */
  memoryRetire(request?: {
    assetId?: string
    expectedAssetVersion?: number
    reason?: string
    commandId?: string
    actorSessionId?: string
  }, topic?: string): MemoryMutationResponse {
    const endpoint = 'bus/memoryRetire'
    if (!isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const assetId = typeof request.assetId === 'string' ? request.assetId.trim() : ''
    if (assetId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: assetId 必须是非空字符串`, { endpoint })
    const expected = request.expectedAssetVersion
    if (!Number.isInteger(expected) || (expected as number) < 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: expectedAssetVersion 必须是非负整数`, { endpoint })
    }
    const reason = typeof request.reason === 'string' && request.reason.trim().length > 0 ? request.reason.trim() : undefined
    this.requireMemoryWriteActor(endpoint, request.actorSessionId, topic)
    return this.memoryLifecycleResponse(endpoint, assetId, expected as number, request.commandId, {
      assetId,
      expectedAssetVersion: expected,
      ...(reason === undefined ? {} : { reason }),
    }, (domain, asset) => domain.retireMemory(asset.assetId, expected as number, reason === undefined ? {} : { reason }), 'RETIRED', reason ?? 'retired from bus')
  }

  /** 生命周期写命令的共同回执：幂等、异载荷冲突映射、失败可见、状态事件恰一次。 */
  private memoryLifecycleResponse(
    endpoint: string,
    assetId: string,
    expectedAssetVersion: number,
    commandId: string | undefined,
    payload: Record<string, unknown>,
    run: (domain: TaskDomain, asset: MemoryAssetRecord) => CommandResult,
    fallbackState: string,
    eventReason: string,
  ): MemoryMutationResponse {
    if (commandId !== undefined && (typeof commandId !== 'string' || commandId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    const asset = getMemoryAssetRecord(store, assetId)
    if (asset === undefined) {
      throw new RemoteError('bus/memory-not-found', `${endpoint}: 记忆资产不存在 ${assetId}`, { endpoint, assetId })
    }
    const execute = (): Record<string, unknown> => {
      const result = run(this.domainOf(store), asset)
      return result.ok ? result.result : { __memoryError: result.error }
    }
    const receipt = this.decisionCommandReceipt(endpoint, commandId, { ...payload, expectedAssetVersion }, execute)
    const result = receipt.result
    if (result.__memoryError !== undefined) {
      const latest = getMemoryAssetRecord(store, asset.assetId)
      return {
        ok: false,
        error: result.__memoryError as DomainErrorView,
        ...(latest === undefined ? {} : { latestAssetVersion: latest.version }),
      }
    }
    if (!receipt.deduplicated) {
      try {
        this.publishOnDefaultTopic('MEMORY_ASSET_STATE_CHANGED', memoryAssetStateChangedPayload({
          assetKind: asset.assetKind,
          assetId: asset.assetId,
          version: Number(result.version ?? asset.version + 1),
          fromState: String(result.previousState ?? asset.state),
          toState: String(result.state ?? fallbackState),
          actor: 'USER',
          reason: eventReason,
        }))
      } catch {
        // best-effort。
      }
    }
    return { ok: true, result, projection: this.taskRuntime?.refreshMemoryProjection?.() ?? null }
  }

  /**
   * 管理读面的作用域上下文：显式 actor（给了就校验）+ 当前会话绑定工作区。
   * 没有运行时 / 未绑定 → 只看 global（不猜一个工作区，避免默认跨区泄露）。
   */
  private memoryScopeContextOf(actorSessionId: string | undefined, endpoint: string): {
    actor: string
    memoryScopeId: string | null
    workspaceId: string | null
    taskType: string | null
    taskId: string | null
  } {
    const actor = actorSessionId === undefined ? 'USER' : this.requireActorSession(endpoint, actorSessionId)
    const store = this.requireStore(endpoint)
    const binding = actorSessionId === undefined ? undefined : this.taskRuntime?.workspaceBinding?.(actorSessionId)
    if (binding === undefined || binding.status !== 'BOUND' || binding.workspaceId === null) {
      return { actor, memoryScopeId: null, workspaceId: null, taskType: null, taskId: null }
    }
    const workspace = getWorkspaceRecord(store, binding.workspaceId)
    return {
      actor,
      memoryScopeId: workspace?.memoryScopeId ?? null,
      workspaceId: binding.workspaceId,
      taskType: workspace?.scenarioId ?? binding.scenarioId ?? null,
      taskId: null,
    }
  }

  /** 决策 / 看板读面的记忆 scope 上下文：按当前会话绑定解析；无会话 / 无运行时只留 global。 */
  private decisionMemoryScope(sessionId: string | undefined, endpoint: string): DecisionMemoryScope | undefined {
    const session = typeof sessionId === 'string' && sessionId.trim().length > 0
      ? sessionId.trim()
      : this.trySessionIdForTopic(endpoint)
    if (session === null) return undefined
    try {
      const context = this.memoryScopeContextOf(session, endpoint)
      return {
        memoryScopeId: context.memoryScopeId,
        workspaceId: context.workspaceId,
        taskType: context.taskType,
        taskId: context.taskId,
      }
    } catch {
      // 读面降级：会话失效 / 无运行时绑定 → 只看 global，不把看板与决策中心打成 500。
      return undefined
    }
  }

  /**
   * 记忆资产生命周期的写 actor：资产是**跨任务**的，没有 taskId 可做 claim 门，因此不能套用
   * `assertTaskWriteActor`（它要求任务行 + 执行占用）。这里至少强制 actor 存在、未归档，并在
   * WS 请求带 topic 时校验 body actor 与 topic 会话一致——不允许缺 actor 静默成功。
   */
  private requireMemoryWriteActor(endpoint: string, actorSessionId: string | undefined, topic?: string): string {
    const actor = this.requireActorSession(endpoint, actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    return actor
  }

  /**
   * 显式 `useModel:true` 的草稿归纳：预算门 → 脱敏摘要 → 窄端口 → memory_check 用量归因。
   * 只有 COMPLETED 才把摘要交给调用方；NOT_RUN / BLOCKED 仍保留确定性 DRAFT。
   */
  private async synthesizeMemoryDraft(input: {
    purpose: 'WORKFLOW_FROM_TASKS' | 'POST_COMPLETION'
    taskIds: readonly string[]
    notes: string
  }): Promise<NonNullable<MemoryProposeResponse['model']>> {
    if (this.memorySynthesisPort === undefined) {
      return { status: 'NOT_RUN', reason: '未配置语义端口：默认不调用模型' }
    }
    if (input.taskIds.length === 0) {
      return { status: 'NOT_RUN', reason: '没有可归纳的来源任务' }
    }
    const store = this.requireStore('bus/memoryPropose')
    const domain = this.domainOf(store)
    let budgetExceeded = false
    try {
      budgetExceeded = domain.watchdogBudgetVerdict().exceeded
    } catch {
      return { status: 'BLOCKED', reason: '预算状态不可读：语义归纳未运行（确定性 DRAFT 仍保留）' }
    }
    if (budgetExceeded) {
      return { status: 'BLOCKED', reason: 'global_budget_exceeded：确定性草案仍已生成' }
    }
    const briefs = input.taskIds.flatMap((taskId) => {
      const task = getTaskRecord(store, taskId)
      if (task === undefined) return []
      const steps = listStepRecords(store, taskId).slice().sort((left, right) => left.ordinal - right.ordinal)
      return [{
        taskId: task.id,
        title: redactMemoryText(task.title).slice(0, 200),
        objective: task.objective === null ? null : redactMemoryText(task.objective).slice(0, 500),
        stepTitles: steps.map((step) => redactMemoryText(step.title).slice(0, 200)),
        contractHash: sha256Hex(JSON.stringify(latestContractRecord(store, taskId)?.content ?? null)).slice(0, 16),
      }]
    })
    const memoryCheckId = `mcheck:proposal:${input.purpose}:${sha256Hex(`${input.taskIds.join('|')}:${Date.now()}`).slice(0, 16)}`
    try {
      const output = await this.memorySynthesisPort.synthesize({
        purpose: input.purpose,
        taskBriefs: briefs,
        notes: input.notes.length === 0 ? null : input.notes.slice(0, 1_000),
      })
      const usage = domain.recordMemoryCheckUsage({
        memoryCheckId,
        providerId: output.providerId,
        modelId: output.modelId,
        usage: output.usage,
        costReporting: output.costReporting,
      })
      if (!usage.ok) {
        return { status: 'BLOCKED', reason: `用量记录被拒绝：${usage.error.code}`, memoryCheckId }
      }
      return {
        status: 'COMPLETED',
        summary: redactMemoryText(output.summary).slice(0, 2_000),
        usageId: String(usage.result.usageId ?? ''),
        memoryCheckId,
      }
    } catch (error) {
      return {
        status: 'BLOCKED',
        reason: redactMemoryText(error instanceof Error ? error.message : String(error)).slice(0, 500),
        memoryCheckId,
      }
    }
  }

  /** 工作区 → 场景 → 三层解析（只读；库内配置不合法 → `bus/config-invalid`）。 */
  private resolveWorkspaceConfigOf(
    store: EngineStore,
    workspace: WorkspaceRecord,
    presets: Map<string, ScenarioPresetRecord>,
    endpoint: string,
  ): { preset: ScenarioPresetRecord; config: ScenarioConfig; configHash: string } {
    const preset = presets.get(workspace.scenarioId)
    if (preset === undefined) {
      throw new RemoteError(
        'bus/config-invalid',
        `${endpoint}: 工作区 ${workspace.workspaceId} 指向的场景不存在（${workspace.scenarioId}）`,
        { endpoint, reason: 'SCENARIO_MISSING' },
      )
    }
    try {
      const config = resolveScenarioConfig({
        builtinDefaults: BUILTIN_SCENARIO_DEFAULTS as ScenarioConfig,
        preset: preset.config,
        workspace: workspace.overrides,
      })
      return { preset, config, configHash: configHashOf(config) }
    } catch (error) {
      throw new RemoteError(
        'bus/config-invalid',
        `${endpoint}: 工作区 ${workspace.workspaceId} 的配置不合法：${error instanceof Error ? error.message : String(error)}`,
        { endpoint, reason: 'CONFIG_INVALID' },
      )
    }
  }

  /** 附件服务懒取：旧组合（无持久化）没有这一行，返回 undefined 而不是抛错。 */
  private attachmentSeam(): AttachmentSeam | undefined {
    const get = (this.ctx as unknown as { get?: (name: string) => unknown }).get
    const seam = typeof get === 'function' ? get.call(this.ctx, 'attachments') : undefined
    return seam as AttachmentSeam | undefined
  }

  /** 持久化真源：懒取 `sessionPersistence.store`（照 task-runtime storeOf seam），取不到 fail loud。 */
  /** 方案 15：输入队列服务（组合行 `session-inbox`）；缺席 = 端点不可用（不回退成直发模型）。 */
  private requireSessionInbox(endpoint: string): SessionInboxSeam {
    const seam = this.sessionInboxSeam()
    if (seam === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 组合里没有 sessionInbox（缺少 session-inbox 行）`, { endpoint })
    }
    return seam
  }

  private sessionInboxSeam(): SessionInboxSeam | undefined {
    const get = (this.ctx as unknown as { get?: (name: string) => unknown }).get
    if (typeof get !== 'function') return undefined
    try {
      return get.call(this.ctx, 'sessionInbox') as SessionInboxSeam | undefined
    } catch {
      return undefined
    }
  }

  /** 方案 15：上下文服务（组合行 `session-context`）；缺席 = 端点不可用。 */
  private requireSessionContext(endpoint: string): SessionContextSeam {
    const seam = this.sessionContextSeam()
    if (seam === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 组合里没有 sessionContext（缺少 session-context 行）`, { endpoint })
    }
    return seam
  }

  private sessionContextSeam(): SessionContextSeam | undefined {
    const get = (this.ctx as unknown as { get?: (name: string) => unknown }).get
    if (typeof get !== 'function') return undefined
    try {
      return get.call(this.ctx, 'sessionContext') as SessionContextSeam | undefined
    } catch {
      return undefined
    }
  }

  /** D7：旁问 / 撤销重做服务（组合行 `conversation-commands`）；缺席 = 端点不可用。 */
  private requireConversationCommands(endpoint: string): ConversationCommandsSeam {
    const get = (this.ctx as unknown as { get?: (name: string) => unknown }).get
    let seam: ConversationCommandsSeam | undefined
    if (typeof get === 'function') {
      try {
        seam = get.call(this.ctx, 'conversationCommands') as ConversationCommandsSeam | undefined
      } catch {
        seam = undefined
      }
    }
    if (seam === undefined) {
      throw new RemoteError(
        'bus/runtime-unavailable',
        `${endpoint}: 组合里没有 conversationCommands（缺少 conversation-commands 行）`,
        { endpoint },
      )
    }
    return seam
  }

  private requireStore(endpoint: string): EngineStore {
    const seam = this.persistenceOf()
    if (seam?.store === undefined) {
      throw new RemoteError(
        'bus/store-unavailable',
        `${endpoint}: 组合里没有持久化真源（sessionPersistence.store）`,
        { endpoint },
      )
    }
    return seam.store
  }

  /** 可选取持久化（命令幂等的降级路径用）：没有就不报错。 */
  private storeOrUndefined(): EngineStore | undefined {
    return this.persistenceOf()?.store
  }

  /**
   * 持久化服务 seam：`store`（同步读写面）+ `pending`（排干异步写队列）。
   * 为什么用 `ctx.get`：本插件的 inject 只有 agents / sessions / connection，
   * 属性访问会被 Cordis 以「without inject」拒绝；`get` 是显式可选取服务的官方路径。
   */
  private persistenceOf(): { store?: EngineStore; pending?(sessionId?: string): Promise<void> } | undefined {
    const context = this.ctx as unknown as {
      get(name: string): { store?: EngineStore; pending?(sessionId?: string): Promise<void> } | undefined
    }
    return context.get('sessionPersistence')
  }

  /** 排干某会话的持久化写队列（快照 / 分页读之前的 freshness 屏障）。 */
  private async settle(sessionId: string | undefined): Promise<void> {
    if (sessionId === undefined) return
    const pending = this.persistenceOf()?.pending
    if (pending === undefined) return
    await pending.call(this.persistenceOf(), sessionId)
  }

  private registerTerminalLogRoute(): void {
    const connection = (this.ctx as unknown as {
      connection?: {
        fetch?: {
          register(route: {
            path: string
            methods: readonly ('GET' | 'HEAD' | 'POST')[]
            requestBody: 'buffered' | 'streaming'
            fetch(request: Request): Promise<Response>
          }): () => Promise<void>
        }
      }
    }).connection
    if (connection?.fetch === undefined) return
    connection.fetch.register({
      path: '/api/terminal-log',
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: (request) => this.serveTerminalLog(request),
    })
  }

  private registerSessionFileRoute(): void {
    const connection = (this.ctx as unknown as {
      connection?: {
        fetch?: {
          register(route: {
            path: string
            methods: readonly ('GET' | 'HEAD' | 'POST')[]
            requestBody: 'buffered' | 'streaming'
            fetch(request: Request): Promise<Response>
          }): () => Promise<void>
        }
      }
    }).connection
    if (connection?.fetch === undefined) return
    connection.fetch.register({
      path: '/api/session-file',
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: createSessionFileHandler(() => this.taskRuntime?.sessionFiles),
    })
  }

  private registerFileContentRoute(): void {
    const connection = (this.ctx as unknown as {
      connection?: {
        fetch?: {
          register(route: {
            path: string
            methods: readonly ('GET' | 'HEAD' | 'POST')[]
            requestBody: 'buffered' | 'streaming'
            fetch(request: Request): Promise<Response>
          }): () => Promise<void>
        }
      }
    }).connection
    if (connection?.fetch === undefined) return
    const handler = createFileContentHandler({
      resolveTaskWorkspace: (taskId) => {
        try {
          return createTaskFilesService({ store: this.requireStore('bus/file-content') }).resolveTaskWorkspace(taskId)
        } catch {
          // 组合没有持久化（纯传输夹具）：按「任务不存在」处理，不把 500 泄漏给浏览器。
          return undefined
        }
      },
    })
    connection.fetch.register({
      path: '/api/file-content',
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: handler,
    })
  }

  private serveTerminalLog(request: Request): Promise<Response> {
    const url = new URL(request.url)
    const rawPath = url.searchParams.get('path')
    if (rawPath === null || rawPath.length === 0) {
      return Promise.resolve(new Response('path is required', { status: 400 }))
    }
    const lexicalRoot = resolve(this.terminalLogRoot)
    const root = realpathOrUndefined(lexicalRoot)
    if (root === undefined) return Promise.resolve(new Response('not found', { status: 404 }))
    const candidate = resolve(normalize(rawPath))
    // 先做词法白名单（防 `../` / 绝对路径），再做 realpath 白名单（防符号链接逃逸）。
    // 词法比较用**未 realpath 的根**：macOS 的 /var → /private/var 会让同一文件出现两种前缀。
    if (candidate !== lexicalRoot && !candidate.startsWith(lexicalRoot + sep)) {
      return Promise.resolve(new Response('forbidden', { status: 403 }))
    }
    const target = realpathOrUndefined(candidate)
    if (target === undefined) return Promise.resolve(new Response('not found', { status: 404 }))
    if (target !== root && !target.startsWith(root + sep)) {
      return Promise.resolve(new Response('forbidden', { status: 403 }))
    }
    let total: number
    try {
      const stat = statSync(target)
      if (!stat.isFile()) return Promise.resolve(new Response('forbidden', { status: 403 }))
      total = stat.size
    } catch {
      return Promise.resolve(new Response('not found', { status: 404 }))
    }
    const range = parseRange(request.headers.get('range'), total)
    if (range === 'invalid') {
      return Promise.resolve(new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${String(total)}`, 'accept-ranges': 'bytes' },
      }))
    }
    const start = range?.start ?? 0
    const end = range?.end ?? total - 1
    const length = total === 0 ? 0 : end - start + 1
    let body: Uint8Array | null = null
    if (request.method !== 'HEAD' && length > 0) {
      const bytes = readFileSync(target)
      body = bytes.subarray(start, end + 1)
    }
    const headers: Record<string, string> = {
      'content-type': 'text/plain; charset=utf-8',
      'accept-ranges': 'bytes',
      'content-length': String(length),
      ...(range === undefined ? {} : { 'content-range': `bytes ${String(start)}-${String(end)}/${String(total)}` }),
    }
    return Promise.resolve(new Response(body as unknown as BodyInit, { status: range === undefined ? 200 : 206, headers }))
  }


  /** 通知服务实例（懒建；store 由组合的持久化 seam 提供）。 */
  private notificationServiceInstance: NotificationService | undefined

  private notificationService(): NotificationService {
    this.notificationServiceInstance ??= new NotificationService({ store: () => this.storeOrUndefined() })
    return this.notificationServiceInstance
  }

  private watchdogReportServiceInstance: WatchdogReportService | undefined

  private watchdogReportService(): WatchdogReportService {
    this.watchdogReportServiceInstance ??= new WatchdogReportService({ store: () => this.storeOrUndefined() })
    return this.watchdogReportServiceInstance
  }

  /**
   * 来源事务内 enqueue（由 TaskDomain outbox 适配器调用）。
   * `store` 必须是**当前事务的 store**，否则来源事实与通知会被拆到两个事务。
   */
  enqueueNotification(fact: DomainNotificationFact, store?: EngineStore): ReturnType<NotificationService['enqueue']> {
    return this.notificationService().enqueue({
      notificationKind: fact.notificationKind,
      sourceKind: fact.sourceKind,
      sourceId: fact.sourceId,
      recipientSessionId: fact.recipientSessionId,
      taskId: fact.taskId,
      occurrenceKey: fact.occurrenceKey,
      ...(fact.severity === undefined ? {} : { severity: fact.severity }),
      targetKind: fact.targetKind,
      targetId: fact.targetId,
      summary: fact.summary,
    }, store)
  }

  /**
   * 提交后的投影 drain：按 notification_id 幂等推进 GENERATED → DELIVERED / FAILED，
   * 并对每一次可见状态变化广播瞬态 `NOTIFICATION_CHANGED`（正文不进 session 日志）。
   *
   * **没有 follower 也照常投递**：IN_APP 的 DELIVERED 只依赖库内提交与 `notificationList`
   * 可读，Websocket 只是提示。
   */
  drainNotifications(): ReturnType<NotificationService['project']> {
    const changes: Array<{ notificationId: string; version: number; deliveryState: NotificationDeliveryState }> = []
    const report = this.notificationService().project({
      onChanged: (change) => {
        changes.push({
          notificationId: change.notificationId,
          version: change.version,
          deliveryState: change.deliveryState,
        })
      },
    })
    for (const change of changes) {
      try {
        this.bridge.publishTransientToAll(
          NOTIFICATION_CHANGED,
          notificationChangedPayload(change) as unknown as Record<string, unknown>,
        )
      } catch {
        // 事件是提示；通知行已经提交，前端重连后仍能经 notificationList 看到。
      }
    }
    return report
  }

  /** 通知全局列表（五态 / unread / pending / failed / 游标分页）。 */
  notificationList(request?: NotificationListRequest): NotificationListResponse {
    const endpoint = 'bus/notificationList'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/notification-invalid', `${endpoint}: 入参必须是对象（可省略）`, {
        endpoint,
        reason: '入参必须是对象',
      })
    }
    try {
      return this.notificationService().notificationList(request ?? {})
    } catch (error) {
      this.mapNotificationError(endpoint, error)
    }
  }

  /** 标记已读（notification version + command_id 幂等；只写 read_at）。 */
  notificationMarkRead(input: NotificationMarkReadInput): NotificationMarkReadResponse {
    const endpoint = 'bus/notificationMarkRead'
    if (!isPlainRecord(input)) {
      throw new RemoteError('bus/notification-invalid', `${endpoint}: 入参必须是对象`, {
        endpoint,
        reason: '入参必须是对象',
      })
    }
    try {
      return this.notificationService().notificationMarkRead(input)
    } catch (error) {
      this.mapNotificationError(endpoint, error)
    }
  }

  /** per-session quiet 读面（复用既有 `session_settings` 键）。 */
  notificationPreferencesGet(input: { sessionId: string }): NotificationPreferencesView {
    const endpoint = 'bus/notificationPreferencesGet'
    const sessionId = isPlainRecord(input) && typeof input.sessionId === 'string' ? input.sessionId : ''
    if (sessionId.length === 0) {
      throw new RemoteError('bus/notification-invalid', `${endpoint}: 需要 sessionId 非空字符串`, {
        endpoint,
        reason: 'sessionId 缺失',
      })
    }
    try {
      return this.notificationService().notificationPreferencesGet(sessionId)
    } catch (error) {
      this.mapNotificationError(endpoint, error)
    }
  }

  /** per-session quiet 写面（只降低普通即时提示；HIGH / FAILED / 全局列表不受影响）。 */
  notificationPreferencesSet(input: NotificationPreferencesSetInput): NotificationPreferencesSetResponse {
    const endpoint = 'bus/notificationPreferencesSet'
    if (!isPlainRecord(input)) {
      throw new RemoteError('bus/notification-invalid', `${endpoint}: 入参必须是对象`, {
        endpoint,
        reason: '入参必须是对象',
      })
    }
    try {
      return this.notificationService().notificationPreferencesSet(input)
    } catch (error) {
      this.mapNotificationError(endpoint, error)
    }
  }


  /** `bus/watchdogReportList(filter?)`：全局只读（报告是独立事实，不按 recipient 收窄）。 */
  watchdogReportList(request?: WatchdogReportListRequest): WatchdogReportListResponse {
    const endpoint = 'bus/watchdogReportList'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/watchdog-report-invalid', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    try {
      return this.watchdogReportService().list(request ?? {})
    } catch (error) {
      this.mapWatchdogReportError(endpoint, error)
    }
  }

  /** `bus/watchdogReportGet(reportId)`：报告 + findings / 模型调用 / 修复核查。 */
  watchdogReportGet(reportId?: string): WatchdogReportView {
    const endpoint = 'bus/watchdogReportGet'
    const id = typeof reportId === 'string' ? reportId.trim() : ''
    if (id.length === 0) {
      throw new RemoteError('bus/watchdog-report-invalid', `${endpoint}: 需要 reportId 非空字符串`, { endpoint })
    }
    try {
      return this.watchdogReportService().get(id)
    } catch (error) {
      this.mapWatchdogReportError(endpoint, error)
    }
  }

  /**
   * `bus/watchdogReportResolve(input)`：expected report version + commandId + actorSessionId。
   * READ 不解决报告；WS 请求还校验 body actor 与 topic Session 一致。
   *
   * wire 签名必须保持「同一种记录型方法形态」（`input?: unknown` + 运行时校验）：
   * typert 网关用 `Function.prototype.toString` 解析参数名，参数列表里不能有注释 /
   * 解构 / 默认值；`Partial<...>` 具名对象参数也曾在网关侧触发 signature-invalid。
   */
  watchdogReportResolve(input?: unknown, topic?: string): { report: WatchdogReportView; deduplicated: boolean; alreadyResolved: boolean } {
    const endpoint = 'bus/watchdogReportResolve'
    if (!isPlainRecord(input)) {
      throw new RemoteError('bus/watchdog-report-invalid', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const record = input as Partial<WatchdogReportResolveInput>
    const actor = this.requireActorSession(endpoint, record.actorSessionId)
    this.assertActorTopic(endpoint, actor, topic)
    try {
      const result = this.watchdogReportService().resolve({
        reportId: String(record.reportId ?? ''),
        actorSessionId: actor,
        expectedVersion: Number(record.expectedVersion),
        commandId: String(record.commandId ?? ''),
        ...(record.decision === undefined ? {} : { decision: record.decision }),
      })
      if (!result.alreadyResolved) {
        this.publishWatchdogReportChanged({
          reportId: result.report.reportId,
          status: result.report.status,
          requiresAction: result.report.requiresAction,
          version: result.report.version,
        })
      }
      return result
    } catch (error) {
      this.mapWatchdogReportError(endpoint, error)
    }
  }

  private mapWatchdogReportError(endpoint: string, error: unknown): never {
    if (error instanceof WatchdogReportServiceError) {
      switch (error.code) {
        case 'WATCHDOG_REPORT_INVALID_INPUT':
          throw new RemoteError('bus/watchdog-report-invalid', `${endpoint}: ${error.message}`, { endpoint })
        case 'WATCHDOG_REPORT_NOT_FOUND':
          throw new RemoteError('bus/watchdog-report-not-found', `${endpoint}: ${error.message}`, { endpoint })
        case 'WATCHDOG_REPORT_VERSION_CONFLICT':
          throw new RemoteError('bus/watchdog-report-stale', `${endpoint}: ${error.message}`, {
            endpoint,
            currentVersion: Number(error.details.currentVersion ?? 0),
          })
        case 'WATCHDOG_REPORT_ACTOR_REQUIRED':
          throw new RemoteError('task/actor-session-required', `${endpoint}: ${error.message}`, { endpoint })
        case 'WATCHDOG_REPORT_COMMAND_CONFLICT':
          throw new RemoteError('bus/watchdog-report-command-conflict', `${endpoint}: ${error.message}`, { endpoint })
        default:
          break
      }
    }
    throw error
  }

  private mapNotificationError(endpoint: string, error: unknown): never {
    if (error instanceof NotificationServiceError) {
      switch (error.code) {
        case 'NOTIFICATION_STORE_UNAVAILABLE':
          throw new RemoteError('bus/store-unavailable', `${endpoint}: ${error.message}`, { endpoint })
        case 'NOTIFICATION_INVALID_INPUT':
          throw new RemoteError('bus/notification-invalid', `${endpoint}: ${error.message}`, {
            endpoint,
            reason: error.message,
          })
        case 'NOTIFICATION_INVALID_CURSOR':
          throw new RemoteError('bus/notification-invalid-cursor', `${endpoint}: ${error.message}`, { endpoint })
        case 'NOTIFICATION_NOT_FOUND':
          throw new RemoteError('bus/notification-not-found', `${endpoint}: ${error.message}`, {
            endpoint,
            notificationId: String(error.details.notificationId ?? ''),
          })
        case 'NOTIFICATION_VERSION_CONFLICT':
          throw new RemoteError('bus/notification-stale', `${endpoint}: ${error.message}`, {
            endpoint,
            reason: error.message,
          })
        case 'NOTIFICATION_NOT_DELIVERED':
          throw new RemoteError('bus/notification-not-delivered', `${endpoint}: ${error.message}`, {
            endpoint,
            notificationId: String(error.details.notificationId ?? ''),
          })
        case 'NOTIFICATION_COMMAND_CONFLICT':
          throw new RemoteError('bus/notification-command-conflict', `${endpoint}: ${error.message}`, {
            endpoint,
            commandId: String(error.details.commandId ?? ''),
          })
        case 'NOTIFICATION_INTEGRITY':
          throw new RemoteError('bus/notification-integrity', `${endpoint}: ${error.message}`, {
            endpoint,
            reason: error.message,
          })
        default:
          break
      }
    }
    throw error
  }

  /** occurrence 瞬态事件：路由会话优先，其次创建来源；找不到主题就丢弃（表是重连真源）。 */
  publishScheduleOccurrenceChanged(change: {
    occurrenceKey: string
    taskId: string
    status: string
    version: number
  }): void {
    try {
      const store = this.storeOrUndefined()
      const task = store === undefined ? undefined : getTaskRecord(store, change.taskId)
      const sessionId = task?.scheduleSessionId ?? task?.createdSessionId ?? null
      const topic = sessionId === null ? this.bridge.defaultTopic() : topicOf(sessionId)
      if (topic === undefined) return
      this.bridge.publishTransientEvent(
        topic,
        SCHEDULE_OCCURRENCE_CHANGED,
        scheduleOccurrenceChangedPayload({
          occurrenceKey: change.occurrenceKey,
          status: change.status,
          version: change.version,
        }) as unknown as Record<string, unknown>,
      )
    } catch {
      // 事件只是提示；重连以 schedule_occurrences / scheduleOccurrenceList 为准。
    }
  }

  publishTaskClaimChanged(taskId: string, payload: Record<string, unknown>): void {
    try {
      const store = this.storeOrUndefined()
      if (store === undefined) return
      const sessions = relatedTaskSessionsOf(store, taskId)
      if (sessions.length === 0) {
        const fallback = this.bridge.defaultTopic()
        if (fallback !== undefined) this.bridge.publishTransientEvent(fallback, 'TASK_CLAIM_CHANGED', payload)
        return
      }
      for (const sessionId of sessions) {
        this.bridge.publishTransientEvent(topicOf(sessionId), 'TASK_CLAIM_CHANGED', payload)
      }
    } catch {
      // 瞬态事件失败不影响已提交的 claim 事实。
    }
  }

  publishWatchdogTriggered(fact: {
    triggerId: string
    kind: string
    status: string
    reportId: string | null
    version: number
  }): void {
    try {
      this.bridge.publishTransientToAll('WATCHDOG_TRIGGERED', {
        trigger_id: fact.triggerId,
        kind: fact.kind,
        status: fact.status,
        report_id: fact.reportId,
        version: fact.version,
      })
    } catch {
      // 瞬态事件失败不影响已提交的触发行。
    }
  }

  publishWatchdogReportChanged(fact: {
    reportId: string
    status: string
    requiresAction: boolean
    version: number
  }): void {
    try {
      this.bridge.publishTransientToAll('WATCHDOG_REPORT_CHANGED', {
        report_id: fact.reportId,
        status: fact.status,
        requires_action: fact.requiresAction,
        version: fact.version,
      })
    } catch {
      // 表是重同步真源。
    }
  }

  /** 调度相关任务列表（稳定游标；只读，不依赖运行时）。 */
  scheduleTaskList(input?: unknown): ScheduleTaskListResponse {    const endpoint = 'bus/scheduleTaskList'
    try {
      const parsed = parseScheduleTaskListRequest(input)
      let cursor: { updatedAt: number; taskId: string } | undefined
      if (parsed.cursor !== undefined && parsed.cursor !== null) {
        const decoded = decodeScheduleTaskListCursor(parsed.cursor)
        if (decoded === null) {
          throw new RemoteError('bus/schedule-invalid-cursor', `${endpoint}: 调度任务游标非法或已损坏`, { endpoint })
        }
        cursor = decoded
      }
      const limit = parsed.limit ?? 50
      const store = this.requireStore(endpoint)
      const rows = listScheduleTaskRecords(store, {
        includeTerminal: parsed.includeTerminal === true,
        ...(cursor === undefined ? {} : { after: { updatedAt: cursor.updatedAt, taskId: cursor.taskId } }),
        limit: limit + 1,
      })
      const hasMore = rows.length > limit
      const rawPage = hasMore ? rows.slice(0, limit) : rows
      const page = parsed.includeDeletedRules === true
        ? rawPage
        : this.withoutDeletedScheduleRules(store, rawPage)
      const last = rawPage.at(-1)
      return {
        items: page.map(scheduleTaskSummaryOf),
        nextCursor: hasMore && last !== undefined
          ? encodeScheduleTaskListCursor({ updatedAt: last.updatedAt, taskId: last.id })
          : null,
        hasMore,
      }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  /** 单个调度任务读面（任务不存在 → `bus/schedule-not-found`）。 */
  scheduleTaskGet(input?: unknown): ScheduleTaskSummary {
    const endpoint = 'bus/scheduleTaskGet'
    try {
      const parsed: ScheduleTaskGetRequest = parseScheduleTaskGetRequest(input)
      const store = this.requireStore(endpoint)
      const task = getTaskRecord(store, parsed.taskId)
      if (task === undefined) {
        throw new RemoteError('bus/schedule-not-found', `${endpoint}: 任务不存在 ${parsed.taskId}`, {
          endpoint,
          taskId: parsed.taskId,
        })
      }
      return scheduleTaskSummaryOf(task)
    } catch (error) {
      this.mapScheduleError(endpoint, error, parsedTaskId(input))
    }
  }

  /** 调度任务创建：policy 快照在运行时的同一外层事务里固化（不建第二配置写者）。 */
  scheduleTaskCreate(input?: unknown): ScheduleTaskCreateResponse {
    const endpoint = 'bus/scheduleTaskCreate'
    try {
      const parsed = parseScheduleTaskCreateRequest(input)
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleTaskCreate === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持调度写命令`, { endpoint })
      }
      const createdSessionId = parsed.createdSessionId === undefined
        ? this.trySessionIdForTopic(endpoint)
        : parsed.createdSessionId
      const scheduleSessionId = parsed.scheduleSessionId === undefined ? createdSessionId : parsed.scheduleSessionId
      // 任务 id 由 command_id 确定性派生：即使回执写入在崩溃窗口丢失，也不会建出第二条任务。
      const taskId = `sched-${sha256Hex(`schedule:${parsed.commandId}`).slice(0, 32)}`
      const existed = getTaskRecord(this.requireStore(endpoint), taskId) !== undefined
      const receipt = this.decisionCommandReceipt(endpoint, parsed.commandId, parsed, () => runtime.scheduleTaskCreate!({
        taskId,
        title: parsed.title,
        ...(parsed.objective === undefined ? {} : { objective: parsed.objective }),
        contract: parsed.contract,
        scheduleKind: String(parsed.scheduleKind),
        ...(parsed.scheduledAt === undefined ? {} : { scheduledAt: parsed.scheduledAt }),
        ...(parsed.pollIntervalMs === undefined ? {} : { pollIntervalMs: parsed.pollIntervalMs }),
        ...(parsed.cronExpression === undefined ? {} : { cronExpression: parsed.cronExpression }),
        ...(parsed.scheduleTimeZone === undefined ? {} : { scheduleTimeZone: parsed.scheduleTimeZone }),
        ...(parsed.missedSchedulePolicy === undefined ? {} : { missedSchedulePolicy: parsed.missedSchedulePolicy }),
        ...(parsed.scheduleEnabled === undefined ? {} : { scheduleEnabled: parsed.scheduleEnabled }),
        createdSessionId,
        scheduleSessionId,
        ...(parsed.workspaceId === undefined ? {} : { workspaceId: parsed.workspaceId }),
        ...(parsed.interactionMode === undefined ? {} : { interactionMode: parsed.interactionMode }),
      }))
      return { ...receipt.result, deduplicated: receipt.deduplicated || existed }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  scheduleTaskUpdate(input?: unknown): ScheduleTaskUpdateResponse {
    const endpoint = 'bus/scheduleTaskUpdate'
    try {
      const parsed = parseScheduleTaskUpdateRequest(input)
      this.assertActorTopic(endpoint, this.requireActorSession(endpoint, parsed.actorSessionId), parsed.topic)
      this.assertTaskWriteActor(endpoint, parsed.taskId, parsed.actorSessionId, { allowUnclaimed: true })
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleTaskUpdate === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持调度写命令`, { endpoint })
      }
      const receipt = this.decisionCommandReceipt(endpoint, parsed.commandId, parsed, () => runtime.scheduleTaskUpdate!({
        taskId: parsed.taskId,
        expectedTaskVersion: parsed.expectedTaskVersion,
        ...(parsed.scheduleKind === undefined ? {} : { scheduleKind: String(parsed.scheduleKind) }),
        ...(parsed.scheduledAt === undefined ? {} : { scheduledAt: parsed.scheduledAt }),
        ...(parsed.pollIntervalMs === undefined ? {} : { pollIntervalMs: parsed.pollIntervalMs }),
        ...(parsed.cronExpression === undefined ? {} : { cronExpression: parsed.cronExpression }),
        ...(parsed.scheduleTimeZone === undefined ? {} : { scheduleTimeZone: parsed.scheduleTimeZone }),
        ...(parsed.missedSchedulePolicy === undefined ? {} : { missedSchedulePolicy: parsed.missedSchedulePolicy }),
        ...(parsed.scheduleEnabled === undefined ? {} : { scheduleEnabled: parsed.scheduleEnabled }),
        ...(parsed.scheduleSessionId === undefined ? {} : { scheduleSessionId: parsed.scheduleSessionId }),
      }))
      return { ...receipt.result, deduplicated: receipt.deduplicated }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  scheduleTaskSetEnabled(input?: unknown): ScheduleTaskSetEnabledResponse {
    const endpoint = 'bus/scheduleTaskSetEnabled'
    try {
      const parsed = parseScheduleTaskSetEnabledRequest(input)
      this.assertActorTopic(endpoint, this.requireActorSession(endpoint, parsed.actorSessionId), parsed.topic)
      this.assertTaskWriteActor(endpoint, parsed.taskId, parsed.actorSessionId, { allowUnclaimed: true })
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleTaskSetEnabled === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持调度写命令`, { endpoint })
      }
      const receipt = this.decisionCommandReceipt(endpoint, parsed.commandId, parsed, () => runtime.scheduleTaskSetEnabled!({
        taskId: parsed.taskId,
        enabled: parsed.enabled,
        expectedTaskVersion: parsed.expectedTaskVersion,
      }))
      return { ...receipt.result, deduplicated: receipt.deduplicated }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  /**
   * `bus/scheduleTaskDelete`（G2）：删除定时规则（软删除）。
   *
   * 写命令：显式 actor + 版本乐观锁 + commandId 幂等。
   * 返回 `historyRetained:true` 与 `inFlight`（在途 occurrence 不中断，仅不再有新 occurrence）。
   */
  scheduleTaskDelete(input?: unknown): ScheduleTaskDeleteResponse {
    const endpoint = 'bus/scheduleTaskDelete'
    try {
      const parsed = parseScheduleTaskDeleteRequest(input)
      this.assertActorTopic(endpoint, this.requireActorSession(endpoint, parsed.actorSessionId), parsed.topic)
      this.assertTaskWriteActor(endpoint, parsed.taskId, parsed.actorSessionId, { allowUnclaimed: true })
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleTaskDelete === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持删除定时规则`, { endpoint })
      }
      const receipt = this.decisionCommandReceipt(endpoint, parsed.commandId, parsed, () => runtime.scheduleTaskDelete!({
        taskId: parsed.taskId,
        expectedTaskVersion: parsed.expectedTaskVersion,
      }))
      return { ...receipt.result, deduplicated: receipt.deduplicated }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  scheduleTaskTest(input?: unknown): ScheduleTaskTestResponse {
    const endpoint = 'bus/scheduleTaskTest'
    try {
      const parsed = parseScheduleTaskTestRequest(input)
      this.assertActorTopic(endpoint, this.requireActorSession(endpoint, parsed.actorSessionId), parsed.topic)
      this.assertTaskWriteActor(endpoint, parsed.taskId, parsed.actorSessionId, { allowUnclaimed: true })
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleTestTask === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持试运行`, { endpoint })
      }
      const receipt = this.decisionCommandReceipt(endpoint, parsed.commandId, parsed, () => {
        const tested = runtime.scheduleTestTask!(parsed.taskId, {
          commandId: parsed.commandId,
          ...(parsed.expectedTaskVersion === undefined ? {} : { expectedTaskVersion: parsed.expectedTaskVersion }),
          ...(parsed.routeSessionId === undefined ? {} : { routeSessionId: parsed.routeSessionId }),
          ...(parsed.actorSessionId === undefined ? {} : { actorSessionId: parsed.actorSessionId }),
          ...(parsed.rebindHolder === undefined ? {} : { rebindHolder: parsed.rebindHolder }),
        })
        if (!tested.ok) throw new ScheduleRuntimeRejection(tested.error?.code ?? 'EXIT_INVALID_COMMAND', tested.error?.message ?? '试运行被拒绝')
        const result = tested.result ?? {}
        return {
          taskId: parsed.taskId,
          occurrenceKey: String(result.occurrenceKey ?? ''),
          status: String(result.status ?? ''),
          version: Number(result.version ?? 0),
          deduplicated: result.deduplicated === true,
        }
      })
      return {
        ...receipt.result,
        deduplicated: receipt.deduplicated || receipt.result.deduplicated,
      }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  scheduleOccurrenceList(input?: unknown): ScheduleOccurrenceListResponse {
    const endpoint = 'bus/scheduleOccurrenceList'
    try {
      const parsed = parseScheduleOccurrenceListRequest(input)
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleOccurrencePage === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持 occurrence 历史`, { endpoint })
      }
      let cursor: { scheduledFor: number | null; occurrenceKey: string } | undefined
      if (parsed.cursor !== undefined && parsed.cursor !== null) {
        const decoded = decodeScheduleOccurrenceCursor(parsed.cursor)
        if (decoded === null) {
          throw new RemoteError('bus/schedule-invalid-cursor', `${endpoint}: occurrence 游标非法或已损坏`, { endpoint })
        }
        cursor = decoded
      }
      const page = runtime.scheduleOccurrencePage(parsed.taskId, {
        ...(cursor === undefined ? {} : { cursor }),
        ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      })
      const last = page.items.at(-1)
      const nextCursor = page.hasMore && last !== undefined
        ? encodeScheduleOccurrenceCursor({ scheduledFor: last.scheduledFor, occurrenceKey: last.occurrenceKey })
        : null
      return {
        taskId: parsed.taskId,
        items: page.items,
        nextCursor,
        hasMore: page.hasMore,
        truncated: page.truncated,
      }
    } catch (error) {
      this.mapScheduleError(endpoint, error, undefined)
    }
  }

  scheduleOccurrenceResume(input?: unknown): ScheduleOccurrenceResumeResponse {
    const endpoint = 'bus/scheduleOccurrenceResume'
    try {
      const parsed = parseScheduleOccurrenceResumeRequest(input)
      const retryBasis = this.optionalRetryBasisOf(input, endpoint)
      this.assertActorTopic(endpoint, this.requireActorSession(endpoint, parsed.actorSessionId), parsed.topic)
      this.assertTaskWriteActor(endpoint, parsed.taskId, parsed.actorSessionId, { allowUnclaimed: true })
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleOccurrenceResume === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持 occurrence 恢复`, { endpoint })
      }
      // 幂等键必须覆盖 retryBasis：同一 commandId 换依据是冲突，不是同一命令。
      const receipt = this.decisionCommandReceipt(
        endpoint,
        parsed.commandId,
        retryBasis === undefined ? parsed : { ...parsed, retryBasis },
        () => {
          const resumed = runtime.scheduleOccurrenceResume!(parsed.taskId, {
            occurrenceKey: parsed.occurrenceKey,
            expectedOccurrenceVersion: parsed.expectedOccurrenceVersion,
            ...(parsed.expectedTaskVersion === undefined ? {} : { expectedTaskVersion: parsed.expectedTaskVersion }),
            ...(parsed.actorSessionId === undefined ? {} : { actorSessionId: parsed.actorSessionId }),
            ...(parsed.rebindHolder === undefined ? {} : { rebindHolder: parsed.rebindHolder }),
            ...(retryBasis === undefined ? {} : { retryBasis }),
          })
          if (!resumed.ok) throw new ScheduleRuntimeRejection(resumed.error?.code ?? 'EXIT_INVALID_COMMAND', resumed.error?.message ?? 'occurrence 恢复被拒绝')
          const result = resumed.result ?? {}
          return {
            taskId: parsed.taskId,
            occurrenceKey: parsed.occurrenceKey,
            status: String(result.status ?? 'ACCEPTED'),
            version: Number(result.version ?? 0),
            taskVersion: Number(result.taskVersion ?? 0),
            deduplicated: false,
          }
        },
      )
      return { ...receipt.result, deduplicated: receipt.deduplicated }
    } catch (error) {
      this.mapScheduleError(endpoint, error, parsedTaskId(input))
    }
  }

  scheduleOccurrenceReconcile(input?: unknown): ScheduleOccurrenceReconcileResponse {
    const endpoint = 'bus/scheduleOccurrenceReconcile'
    try {
      const parsed = parseScheduleOccurrenceReconcileRequest(input)
      const retryBasis = this.optionalRetryBasisOf(input, endpoint)
      this.assertActorTopic(endpoint, this.requireActorSession(endpoint, parsed.actorSessionId), parsed.topic)
      this.assertTaskWriteActor(endpoint, parsed.taskId, parsed.actorSessionId, { allowUnclaimed: true })
      const runtime = this.runtimeOf(endpoint)
      if (runtime.scheduleOccurrenceReconcile === undefined) {
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前任务运行时不支持 occurrence 对账`, { endpoint })
      }
      // 幂等键覆盖 retryBasis（同 commandId 换依据 = 冲突，不是同一条命令）。
      const receipt = this.decisionCommandReceipt(
        endpoint,
        parsed.commandId,
        retryBasis === undefined ? parsed : { ...parsed, retryBasis },
        () => {
          const reconciled = runtime.scheduleOccurrenceReconcile!(parsed.taskId, {
            occurrenceKey: parsed.occurrenceKey,
            expectedOccurrenceVersion: parsed.expectedOccurrenceVersion,
            decision: parsed.decision,
            evidence: parsed.evidence,
            ...(parsed.expectedTaskVersion === undefined ? {} : { expectedTaskVersion: parsed.expectedTaskVersion }),
            ...(retryBasis === undefined ? {} : { retryBasis }),
          })
          if (!reconciled.ok) throw new ScheduleRuntimeRejection(reconciled.error?.code ?? 'EXIT_INVALID_COMMAND', reconciled.error?.message ?? 'occurrence 对账被拒绝')
          const result = reconciled.result ?? {}
          return {
            taskId: parsed.taskId,
            occurrenceKey: parsed.occurrenceKey,
            status: String(result.status ?? ''),
            version: Number(result.version ?? 0),
            taskVersion: Number(result.taskVersion ?? 0),
            deduplicated: false,
            taskStatus: String(result.taskStatus ?? ''),
          }
        },
      )
      return { ...receipt.result, deduplicated: receipt.deduplicated }
    } catch (error) {
      this.mapScheduleError(endpoint, error, parsedTaskId(input))
    }
  }

  private trySessionIdForTopic(endpoint: string): string | null {
    try {
      return this.sessionIdForTopic(endpoint)
    } catch {
      return null
    }
  }

  /** 同 `decisionCommand`，但把「是否命中首次回执」一并返回（调度读回执要如实标记）。 */
  private decisionCommandReceipt<T>(
    endpoint: string,
    commandId: string | undefined,
    payload: unknown,
    run: () => T,
  ): { result: T; deduplicated: boolean } {
    if (commandId === undefined) return { result: run(), deduplicated: false }
    if (typeof commandId !== 'string' || commandId.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    const store = this.requireStore(endpoint)
    try {
      return runDecisionCommand<Record<string, unknown>>(
        store,
        { commandId, type: endpoint, payload },
        () => run() as unknown as Record<string, unknown>,
      ) as { result: T; deduplicated: boolean }
    } catch (error) {
      if (error instanceof DecisionCommandConflictError) {
        throw new RemoteError('bus/command-conflict', `${endpoint}: ${error.message}`, { endpoint, commandId })
      }
      throw error
    }
  }

  private dataCommandReceipt<T extends object>(
    endpoint: string,
    commandId: string | undefined,
    payload: unknown,
    run: () => T,
  ): { result: T; deduplicated: boolean } {
    if (commandId === undefined) return { result: run(), deduplicated: false }
    const store = this.requireStore(endpoint)
    try {
      return runDecisionCommand<Record<string, unknown>>(
        store,
        { commandId, type: endpoint, payload },
        () => run() as unknown as Record<string, unknown>,
      ) as { result: T; deduplicated: boolean }
    } catch (error) {
      if (error instanceof DecisionCommandConflictError) {
        throw new RemoteError('bus/command-conflict', `${endpoint}: ${error.message}`, { endpoint, commandId })
      }
      throw error
    }
  }

  private async dataCommandReceiptAsync<T extends object>(
    endpoint: string,
    commandId: string | undefined,
    payload: unknown,
    run: () => Promise<T>,
  ): Promise<{ result: T; deduplicated: boolean }> {
    if (commandId === undefined) return { result: await run(), deduplicated: false }
    const store = this.requireStore(endpoint)
    try {
      return await runDecisionCommandAsync<Record<string, unknown>>(
        store,
        { commandId, type: endpoint, payload },
        async () => await run() as unknown as Record<string, unknown>,
      ) as { result: T; deduplicated: boolean }
    } catch (error) {
      if (error instanceof DecisionCommandConflictError) {
        throw new RemoteError('bus/command-conflict', `${endpoint}: ${error.message}`, { endpoint, commandId })
      }
      throw error
    }
  }

  /** 删除链领域拒绝码 → wire 错误码（前端据此分流：改范围 / 重新确认 / 先取消任务）。 */
  private mapDataCommandError(endpoint: string, error: unknown, context: 'request' | 'confirm' = 'request'): never {
    if (error instanceof RemoteError) throw error
    if (isDomainError(error)) {
      switch (error.code) {
        case 'EXIT_NOT_FOUND':
          throw new RemoteError(
            context === 'confirm' ? 'bus/purge-token-not-found' : 'bus/purge-task-not-found',
            `${endpoint}: ${error.message}`,
            { endpoint },
          )
        case 'EXIT_INVALID_COMMAND':
          throw new RemoteError('bus/purge-token-invalid', `${endpoint}: ${error.message}`, { endpoint })
        case 'EXIT_STALE_VERSION':
          throw new RemoteError('bus/stale-version', `${endpoint}: ${error.message}`, { endpoint })
        case 'EXIT_PROTECTED_NODE':
          throw new RemoteError('bus/purge-active-task', `${endpoint}: ${error.message}`, { endpoint })
        default:
          throw new RemoteError('bus/purge-rejected', `${endpoint}: ${error.message}`, { endpoint, code: error.code })
      }
    }
    throw error
  }

  private mapExportError(endpoint: string, error: DataExportError): never {
    switch (error.code) {
      case 'export/invalid-args':
        throw new RemoteError('bus/invalid-args', `${endpoint}: ${error.message}`, { endpoint })
      case 'export/scope-required':
        throw new RemoteError('bus/export-scope-required', `${endpoint}: ${error.message}`, { endpoint })
      case 'export/task-not-found':
        throw new RemoteError('bus/purge-task-not-found', `${endpoint}: ${error.message}`, { endpoint })
      case 'export/empty-scope':
        throw new RemoteError('bus/export-empty', `${endpoint}: ${error.message}`, { endpoint })
      default:
        throw new RemoteError('bus/export-rejected', `${endpoint}: ${error.message}`, { endpoint, code: error.code })
    }
  }

  /**
   * G2：定时规则删除是软删除（任务行保留），调度列表默认不再显示这些「已删除规则」行。
   * 唯一事实源是 `schedule.rule.deleted` 事件；不靠 schedule_kind=NULL 猜（取消态也可能为空）。
   */
  private withoutDeletedScheduleRules(store: EngineStore, rows: readonly TaskRecord[]): TaskRecord[] {
    if (rows.length === 0) return []
    const ids = rows.map((row) => row.id)
    const placeholders = ids.map(() => '?').join(', ')
    const deleted = new Set(
      (store.db
        .prepare(
          `SELECT DISTINCT task_id AS id FROM task_domain_events WHERE type = 'schedule.rule.deleted' AND task_id IN (${placeholders})`,
        )
        .all(...ids) as Array<{ id: string }>).map((row) => row.id),
    )
    return rows.filter((row) => !deleted.has(row.id))
  }

  private mapScheduleError(endpoint: string, error: unknown, taskId: string | undefined): never {
    if (error instanceof RemoteError) throw error
    if (error instanceof ScheduleRuntimeRejection) {
      this.mapScheduleDomainCode(endpoint, error.code, error.message, taskId)
    }
    if (error instanceof ScheduleContractError) {
      throw new RemoteError('bus/schedule-invalid', `${endpoint}: ${error.message}`, { endpoint, reason: error.message })
    }
    const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code?: string }).code) : ''
    const message = error instanceof Error ? error.message : String(error)
    if (code.length > 0) this.mapScheduleDomainCode(endpoint, code, message, taskId)
    throw error
  }

  private mapScheduleDomainCode(endpoint: string, code: string, message: string, taskId: string | undefined): never {
    if (code === 'EXIT_RETRY_UNJUSTIFIED') {
      throw new RemoteError('bus/retry-unjustified', `${endpoint}: ${message}`, { endpoint, reason: message })
    }
    if (code === 'EXIT_NOT_FOUND') {
      throw new RemoteError('bus/schedule-not-found', `${endpoint}: ${message}`, { endpoint, taskId: taskId ?? '' })
    }
    if (code === 'EXIT_STALE_VERSION') {
      throw new RemoteError('bus/schedule-stale', `${endpoint}: ${message}`, { endpoint, reason: message })
    }
    if (code === 'EXIT_ILLEGAL_TRANSITION' || code === 'EXIT_CONFLICT' || code === 'EXIT_TERMINAL') {
      throw new RemoteError('bus/schedule-conflict', `${endpoint}: ${message}`, { endpoint, reason: message })
    }
    throw new RemoteError('bus/schedule-invalid', `${endpoint}: ${message}`, { endpoint, reason: message })
  }

  private retryBasisArgOf(
    value: unknown,
    endpoint: string,
  ): { category: string; changeNote: string; expectedNewInfo?: string } | undefined {
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: retryBasis 必须是对象（可省略）`, { endpoint })
    }
    const record = value as Record<string, unknown>
    if (typeof record.category !== 'string' || typeof record.changeNote !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: retryBasis.category / changeNote 必须是字符串`, { endpoint })
    }
    if (record.expectedNewInfo !== undefined && typeof record.expectedNewInfo !== 'string') {
      throw new RemoteError('bus/invalid-args', `${endpoint}: retryBasis.expectedNewInfo 必须是字符串（可省略）`, { endpoint })
    }
    return {
      category: record.category,
      changeNote: record.changeNote,
      ...(record.expectedNewInfo === undefined ? {} : { expectedNewInfo: record.expectedNewInfo }),
    }
  }

  private optionalRetryBasisOf(input: unknown, endpoint: string): { category: string; changeNote: string; expectedNewInfo?: string } | undefined {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) return undefined
    return this.retryBasisArgOf((input as Record<string, unknown>).retryBasis, endpoint)
  }

  /** 领域命令面：每次懒构造（无状态、只持有 store 引用）。 */
  private domainOf(store: EngineStore): TaskDomain {
    return new TaskDomain(store)
  }

  /** 主题 → 会话 id（诊断用）。 */
  sessionIdOfTopic(topic: string): string | undefined {
    return sessionIdOf(topic)
  }


  /** `bus/skillList()`：索引 + 扫描事实（预览 / 管理页读面）。 */
  skillList(): Record<string, unknown> {
    const endpoint = 'bus/skillList'
    if (this.skillRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Skill 运行时`, { endpoint })
    }
    return this.skillRuntime.skillList()
  }

  /** `bus/skillEnable(request)`：写命令（actor 必填；commandId 幂等；审计在运行时）。 */
  skillEnable(request?: {
    skillId?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/skillEnable'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const skillId = typeof request?.skillId === 'string' ? request.skillId.trim() : ''
    if (skillId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: skillId 必须是非空字符串`, { endpoint })
    const actor = this.skillActorOf(endpoint, request?.actor, request?.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request?.commandId)
    if (this.skillRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Skill 运行时`, { endpoint })
    }
    return this.mapSkillCall(endpoint, skillId, () => this.skillRuntime!.skillEnable({
      skillId,
      actor,
      ...(commandId === undefined ? {} : { commandId }),
    }))
  }

  /** `bus/skillDisable(request)`：停用后注入消失，目录文件不动。 */
  skillDisable(request?: {
    skillId?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/skillDisable'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const skillId = typeof request?.skillId === 'string' ? request.skillId.trim() : ''
    if (skillId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: skillId 必须是非空字符串`, { endpoint })
    const actor = this.skillActorOf(endpoint, request?.actor, request?.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request?.commandId)
    if (this.skillRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Skill 运行时`, { endpoint })
    }
    return this.mapSkillCall(endpoint, skillId, () => this.skillRuntime!.skillDisable({
      skillId,
      actor,
      ...(commandId === undefined ? {} : { commandId }),
    }))
  }

  /**
   * `bus/skillWhitelist(request)`（schema v26）：人工加入白名单。
   *
   * 只改白名单四列（actor + commandId 幂等 + 审计 + 事件）；执行豁免判定与
   * digest 失效都在运行时，服务层不复制业务规则。
   */
  skillWhitelist(request?: {
    skillId?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/skillWhitelist'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const skillId = typeof request?.skillId === 'string' ? request.skillId.trim() : ''
    if (skillId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: skillId 必须是非空字符串`, { endpoint })
    const actor = this.skillActorOf(endpoint, request?.actor, request?.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request?.commandId)
    if (this.skillRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Skill 运行时`, { endpoint })
    }
    return this.mapSkillCall(endpoint, skillId, () => this.skillRuntime!.skillWhitelist({
      skillId,
      actor,
      ...(commandId === undefined ? {} : { commandId }),
    }))
  }

  /** `bus/skillUnwhitelist(request)`：人工移出白名单（启用状态不动）。 */
  skillUnwhitelist(request?: {
    skillId?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/skillUnwhitelist'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const skillId = typeof request?.skillId === 'string' ? request.skillId.trim() : ''
    if (skillId.length === 0) throw new RemoteError('bus/invalid-args', `${endpoint}: skillId 必须是非空字符串`, { endpoint })
    const actor = this.skillActorOf(endpoint, request?.actor, request?.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request?.commandId)
    if (this.skillRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Skill 运行时`, { endpoint })
    }
    return this.mapSkillCall(endpoint, skillId, () => this.skillRuntime!.skillUnwhitelist({
      skillId,
      actor,
      ...(commandId === undefined ? {} : { commandId }),
    }))
  }

  /** `bus/skillReload(request)`：显式重扫（digest 变化为准）。 */
  skillReload(request?: {
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/skillReload'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    const actor = this.skillActorOf(endpoint, request?.actor, request?.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request?.commandId)
    if (this.skillRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂 Skill 运行时`, { endpoint })
    }
    return this.mapSkillCall(endpoint, undefined, () => this.skillRuntime!.skillReload({
      actor,
      ...(commandId === undefined ? {} : { commandId }),
    }))
  }

  /** `bus/workflowStart(request)`：从 ACTIVE WorkflowSpec 启动真实 Task + 运行（输入缺失 → 提问）。 */
  async workflowStart(request?: {
    specAssetId?: string
    specVersion?: number
    inputs?: Record<string, unknown>
    taskId?: string
    actor?: string
    commandId?: string
  }): Promise<Record<string, unknown>> {
    const endpoint = 'bus/workflowStart'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const specAssetId = typeof request.specAssetId === 'string' ? request.specAssetId.trim() : ''
    if (specAssetId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: specAssetId 必须是非空字符串`, { endpoint })
    }
    if (request.specVersion !== undefined && (!Number.isInteger(request.specVersion) || (request.specVersion as number) <= 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: specVersion 必须是正整数（可省略）`, { endpoint })
    }
    if (request.inputs !== undefined && !isPlainRecord(request.inputs)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: inputs 必须是对象（可省略）`, { endpoint })
    }
    if (request.taskId !== undefined && (typeof request.taskId !== 'string' || request.taskId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串（可省略）`, { endpoint })
    }
    const commandId = this.optionalCommandId(endpoint, request.commandId)
    if (this.workflowRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂工作流引擎`, { endpoint })
    }
    const sessionId = this.sessionIdForTopic(endpoint)
    try {
      return await this.workflowRuntime.workflowStart({
        sessionId,
        specAssetId,
        ...(request.specVersion === undefined ? {} : { specVersion: request.specVersion }),
        ...(request.inputs === undefined ? {} : { inputs: request.inputs }),
        ...(typeof request.taskId === 'string' ? { taskId: request.taskId.trim() } : {}),
        ...(typeof request.actor === 'string' && request.actor.trim().length > 0 ? { actor: request.actor.trim() } : {}),
        ...(commandId === undefined ? {} : { commandId }),
      })
    } catch (error) {
      this.mapWorkflowError(endpoint, error)
    }
  }

  /** `bus/workflowDryRun(request)`：plan 预览（零副作用：不建 Task / 不建 Run / 不写审计）。 */
  workflowDryRun(request?: {
    specAssetId?: string
    specVersion?: number
    inputs?: Record<string, unknown>
  }): Record<string, unknown> {
    const endpoint = 'bus/workflowDryRun'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const specAssetId = typeof request.specAssetId === 'string' ? request.specAssetId.trim() : ''
    if (specAssetId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: specAssetId 必须是非空字符串`, { endpoint })
    }
    if (request.inputs !== undefined && !isPlainRecord(request.inputs)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: inputs 必须是对象（可省略）`, { endpoint })
    }
    if (this.workflowRuntime === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂工作流引擎`, { endpoint })
    }
    const sessionId = this.trySessionIdForTopic(endpoint)
    try {
      return this.workflowRuntime.workflowDryRun({
        ...(sessionId === null ? {} : { sessionId }),
        specAssetId,
        ...(request.specVersion === undefined ? {} : { specVersion: request.specVersion }),
        ...(request.inputs === undefined ? {} : { inputs: request.inputs }),
      })
    } catch (error) {
      this.mapWorkflowError(endpoint, error)
    }
  }


  /** `bus/pluginList()`：组合树（行 / 来源层 / Fiber 状态 / ABSENT / 最近错误 / 受影响 Run）+ 快照指针。 */
  async pluginList(): Promise<Record<string, unknown>> {
    const endpoint = 'bus/pluginList'
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return await admin.list()
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginInstallRequest(request)`：七步事务的第 1-5 步（预检 / 风险 / staging / 预览 / 候选快照），不激活。 */
  pluginInstallRequest(request?: {
    sourceDir?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/pluginInstallRequest'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const sourceDir = typeof request.sourceDir === 'string' ? request.sourceDir.trim() : ''
    if (sourceDir.length === 0) {
      throw new RemoteError('bus/plugin-invalid', `${endpoint}: sourceDir 必须是非空字符串（v1 只收本地目录）`, { endpoint, reason: 'sourceDir' })
    }
    const actor = this.skillActorOf(endpoint, request.actor, request.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request.commandId)
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return admin.installRequest({ sourceDir, actor, ...(commandId === undefined ? {} : { commandId }) })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginInstallConfirm(request)`：二次确认 + 隔离冒烟 PASS 才激活；失败回滚到上一良好。 */
  async pluginInstallConfirm(request?: {
    token?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Promise<Record<string, unknown>> {
    const endpoint = 'bus/pluginInstallConfirm'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const token = typeof request.token === 'string' ? request.token.trim() : ''
    if (token.length === 0) {
      throw new RemoteError('bus/plugin-invalid', `${endpoint}: token 必须是非空字符串`, { endpoint, reason: 'token' })
    }
    const actor = this.skillActorOf(endpoint, request.actor, request.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request.commandId)
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return await admin.installConfirm({ token, actor, ...(commandId === undefined ? {} : { commandId }) })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginRemove(request)`：移除 Profile 的 bundle 层（先拍候选快照；node_modules 不在事务内）。 */
  pluginRemove(request?: {
    bundle?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/pluginRemove'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const bundle = typeof request.bundle === 'string' ? request.bundle.trim() : ''
    if (bundle.length === 0) {
      throw new RemoteError('bus/plugin-invalid', `${endpoint}: bundle 必须是非空字符串`, { endpoint, reason: 'bundle' })
    }
    const actor = this.skillActorOf(endpoint, request.actor, request.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request.commandId)
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return admin.remove({ bundle, actor, ...(commandId === undefined ? {} : { commandId }) })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginSnapshotList(request?)`：组合快照读面（当前 / 上一良好指针 + 最近 N 份）。 */
  pluginSnapshotList(request?: { limit?: number }): Record<string, unknown> {
    const endpoint = 'bus/pluginSnapshotList'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    if (request?.limit !== undefined && (!Number.isInteger(request.limit) || request.limit <= 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: limit 必须是正整数（可省略）`, { endpoint })
    }
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return admin.snapshotList(request?.limit === undefined ? {} : { limit: request.limit })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginSnapshotRestore(request)`：按快照还原 Profile 的 bundle 有序清单（先拍候选快照）。 */
  pluginSnapshotRestore(request?: {
    snapshotId?: string
    actor?: string
    actorSessionId?: string
    commandId?: string
  }): Record<string, unknown> {
    const endpoint = 'bus/pluginSnapshotRestore'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const snapshotId = typeof request.snapshotId === 'string' ? request.snapshotId.trim() : ''
    if (snapshotId.length === 0) {
      throw new RemoteError('bus/plugin-invalid', `${endpoint}: snapshotId 必须是非空字符串`, { endpoint, reason: 'snapshotId' })
    }
    const actor = this.skillActorOf(endpoint, request.actor, request.actorSessionId)
    const commandId = this.optionalCommandId(endpoint, request.commandId)
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return admin.snapshotRestore({ snapshotId, actor, ...(commandId === undefined ? {} : { commandId }) })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginStagingPreview(request)`：staging 组合预览（只读；token 已过期也能看已 staging 的事实）。 */
  pluginStagingPreview(request?: { txnId?: string }): Record<string, unknown> {
    const endpoint = 'bus/pluginStagingPreview'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const txnId = typeof request.txnId === 'string' ? request.txnId.trim() : ''
    if (txnId.length === 0) {
      throw new RemoteError('bus/plugin-invalid', `${endpoint}: txnId 必须是非空字符串`, { endpoint, reason: 'txnId' })
    }
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return admin.stagingPreview({ txnId })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /** `bus/pluginSmokeTest(request)`：在隔离 Profile + 隔离库跑冒烟（不激活、不改 manifest）。 */
  async pluginSmokeTest(request?: { txnId?: string }): Promise<Record<string, unknown>> {
    const endpoint = 'bus/pluginSmokeTest'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const txnId = typeof request.txnId === 'string' ? request.txnId.trim() : ''
    if (txnId.length === 0) {
      throw new RemoteError('bus/plugin-invalid', `${endpoint}: txnId 必须是非空字符串`, { endpoint, reason: 'txnId' })
    }
    const admin = this.requirePluginAdmin(endpoint)
    try {
      return await admin.smokeTest({ txnId })
    } catch (error) {
      this.mapPluginError(endpoint, error)
    }
  }

  /**
   * `bus/workflowList(request?)`：工作流运行列表（只读；集成者补件，T02 交接项 5）。
   *
   * 形状以运行时为准：`{ ok, runs: [{...run, currentStepTitle, stepCount, stepsDone}] }`。
   * 只做 wire → 运行时的薄委托，不新增派生表 / 不写审计。
   */
  workflowList(request?: { taskId?: string; state?: string; limit?: number }): Record<string, unknown> {
    const endpoint = 'bus/workflowList'
    if (request !== undefined && !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象（可省略）`, { endpoint })
    }
    if (request?.taskId !== undefined && (typeof request.taskId !== 'string' || request.taskId.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: taskId 必须是非空字符串（可省略）`, { endpoint })
    }
    if (request?.state !== undefined && (typeof request.state !== 'string' || request.state.trim().length === 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: state 必须是非空字符串（可省略）`, { endpoint })
    }
    if (request?.limit !== undefined && (!Number.isInteger(request.limit) || request.limit <= 0)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: limit 必须是正整数（可省略）`, { endpoint })
    }
    const runtime = this.workflowRuntime
    if (runtime?.workflowList === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂工作流只读面`, { endpoint })
    }
    try {
      return runtime.workflowList({
        ...(request?.taskId === undefined ? {} : { taskId: request.taskId.trim() }),
        ...(request?.state === undefined ? {} : { state: request.state.trim() }),
        ...(request?.limit === undefined ? {} : { limit: request.limit }),
      })
    } catch (error) {
      this.mapWorkflowError(endpoint, error)
    }
  }

  /**
   * `bus/workflowGet({workflowRunId})`：单个运行 + 步骤明细（只读）。
   *
   * 不存在 → 返回 null 而不是空成功：调用方必须区分「没有这个运行」与「运行没有步骤」。
   */
  workflowGet(request?: { workflowRunId?: string }): Record<string, unknown> | null {
    const endpoint = 'bus/workflowGet'
    if (request === undefined || !isPlainRecord(request)) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 入参必须是对象`, { endpoint })
    }
    const workflowRunId = typeof request.workflowRunId === 'string' ? request.workflowRunId.trim() : ''
    if (workflowRunId.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: workflowRunId 必须是非空字符串`, { endpoint })
    }
    const runtime = this.workflowRuntime
    if (runtime?.workflowGet === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂工作流只读面`, { endpoint })
    }
    try {
      return runtime.workflowGet({ workflowRunId })
    } catch (error) {
      this.mapWorkflowError(endpoint, error)
    }
  }

  private skillActorOf(endpoint: string, actor: string | undefined, actorSessionId: string | undefined): string {
    const explicit = typeof actor === 'string' ? actor.trim() : ''
    const declaredSession = typeof actorSessionId === 'string' ? actorSessionId.trim() : ''
    const resolved = explicit.length > 0 ? explicit : declaredSession
    if (resolved.length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: 写命令必须带 actor（或 actorSessionId）`, { endpoint })
    }
    return resolved
  }

  private optionalCommandId(endpoint: string, value: unknown): string | undefined {
    if (value === undefined) return undefined
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new RemoteError('bus/invalid-args', `${endpoint}: commandId 必须是非空字符串（可省略）`, { endpoint })
    }
    return value.trim()
  }

  private mapSkillCall<T>(endpoint: string, skillId: string | undefined, run: () => T): T {
    try {
      return run()
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const message = error instanceof Error ? error.message : String(error)
      if (skillId !== undefined && message.includes('不存在')) {
        throw new RemoteError('bus/skill-not-found', `${endpoint}: ${message}`, { endpoint, skillId })
      }
      throw new RemoteError('bus/skill-invalid', `${endpoint}: ${message}`, { endpoint, reason: message })
    }
  }

  private mapWorkflowError(endpoint: string, error: unknown): never {
    if (error instanceof RemoteError) throw error
    const message = error instanceof Error ? error.message : String(error)
    throw new RemoteError('bus/workflow-invalid', `${endpoint}: ${message}`, { endpoint, reason: message })
  }

  private requirePluginAdmin(endpoint: string): PluginAdminSeam {
    if (this.pluginAdmin === undefined) {
      throw new RemoteError('bus/runtime-unavailable', `${endpoint}: 当前组合没有挂插件管理器`, { endpoint })
    }
    return this.pluginAdmin
  }

  // ───────────────────── K1：Obsidian 知识库只读接入（bus/vault*） ─────────────────────

  /**
   * 挂上 Obsidian 知识库服务（`ctx.obsidianVault`，可空 seam；同 `setTaskRuntime` 模式）。
   *
   * 为什么是晚绑定 seam 而不是组合依赖：知识库是**能力面**——没有它普通对话 / 任务 /
   * 工作区照常可用；总线只做 wire → 领域方法的薄委托，组合行零变化。
   */
  setObsidianVault(seam: VaultServiceSeam | undefined): void {
    this.obsidianVault = seam
  }

  /**
   * `bus/vaultDiscover()`：候选库发现（只检查 `.obsidian/`，不读任何正文）。
   *
   * 鉴权：作为 `bus/*` 远程方法注册，继承 connection 的 owner cookie fence（`/api/bus/*`
   * 同一围栏）；只有本机 owner 能调用，没有新增授权路径（同 `fsBrowseDirectories` 口径）。
   */
  vaultDiscover(): VaultDiscoverResponse {
    const endpoint = 'bus/vaultDiscover'
    const seam = this.obsidianVault
    if (seam === undefined) return { available: false, candidates: [], scannedRoots: [] }
    try {
      return seam.vaultDiscover()
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /** `bus/vaultStatus()`：绑定 + 派生计数 + 最近错误 + 本进程是否正在扫描（表为准）。 */
  vaultStatus(): VaultStatusResponse {
    const endpoint = 'bus/vaultStatus'
    const seam = this.obsidianVault
    if (seam === undefined) return { available: false, vaults: [] }
    try {
      return seam.vaultStatus()
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /**
   * `bus/vaultBind({rootPath, displayName?, commandId})`：显式绑定（**配置域写**）。
   *
   * 不是笔记写：只写绑定元数据；同 rootPath 重复绑定幂等（返回既有绑定）。
   */
  vaultBind(rootPath?: string, displayName?: string, commandId?: string): VaultBindResponse {
    const endpoint = 'bus/vaultBind'
    const seam = this.requireObsidianVault(endpoint)
    const path = typeof rootPath === 'string' ? rootPath.trim() : ''
    if (path.length === 0) throw invalidArgs(endpoint, 'rootPath 必须是非空路径')
    if (displayName !== undefined && typeof displayName !== 'string') {
      throw invalidArgs(endpoint, 'displayName 必须是字符串（可省略）')
    }
    const resolvedCommandId = requireCommandId(endpoint, commandId)
    void resolvedCommandId
    try {
      return seam.vaultBind({
        rootPath: path,
        ...(displayName === undefined || displayName.trim().length === 0 ? {} : { displayName: displayName.trim() }),
        commandId: resolvedCommandId,
      })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /** `bus/vaultUnbind({vaultId, commandId})`：删绑定 + 派生行；笔记磁盘零接触。 */
  vaultUnbind(vaultId?: string, commandId?: string): VaultUnbindResponse {
    const endpoint = 'bus/vaultUnbind'
    const seam = this.requireObsidianVault(endpoint)
    const id = typeof vaultId === 'string' ? vaultId.trim() : ''
    if (id.length === 0) throw invalidArgs(endpoint, 'vaultId 必须是非空字符串')
    const resolvedCommandId = requireCommandId(endpoint, commandId)
    try {
      return seam.vaultUnbind({ vaultId: id, commandId: resolvedCommandId })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /**
   * `bus/vaultSetWritable({vaultId, writable, commandId})`（K2）：写开关（**配置域写**）。
   *
   * 不是笔记写：只写绑定元数据 `writable`；默认只读，重复切换幂等（同命令同结果）。
   * 关闭写入后四个写工具立即不可执行（工具层执行前再查一次 `writable-disabled`）。
   */
  vaultSetWritable(vaultId?: string, writable?: boolean, commandId?: string): VaultSetWritableResponse {
    const endpoint = 'bus/vaultSetWritable'
    const seam = this.requireObsidianVault(endpoint)
    if (typeof seam.vaultSetWritable !== 'function') {
      throw new RemoteError('bus/vault-unavailable', `${endpoint}: 知识库服务没有提供写开关（组合版本过旧）`, { endpoint })
    }
    const id = typeof vaultId === 'string' ? vaultId.trim() : ''
    if (id.length === 0) throw invalidArgs(endpoint, 'vaultId 必须是非空字符串')
    if (typeof writable !== 'boolean') throw invalidArgs(endpoint, 'writable 必须是布尔值')
    const resolvedCommandId = requireCommandId(endpoint, commandId)
    try {
      return seam.vaultSetWritable({ vaultId: id, writable, commandId: resolvedCommandId })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /** `bus/vaultOperations({vaultId?, limit?})`（K2 只读）：最近写操作（默认 20，上限 100）。 */
  vaultOperations(vaultId?: string, limit?: number): VaultOperationsResponse {
    const endpoint = 'bus/vaultOperations'
    const seam = this.obsidianVault
    if (seam === undefined || typeof seam.vaultOperations !== 'function') {
      return { available: false, operations: [] }
    }
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) {
      throw invalidArgs(endpoint, 'limit 必须是正整数（可省略）')
    }
    if (vaultId !== undefined && typeof vaultId !== 'string') throw invalidArgs(endpoint, 'vaultId 必须是字符串（可省略）')
    try {
      return seam.vaultOperations({
        ...(typeof vaultId === 'string' && vaultId.trim().length > 0 ? { vaultId: vaultId.trim() } : {}),
        ...(limit === undefined ? {} : { limit }),
      })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /** `bus/vaultSync({vaultId?, full?, commandId})`：本次运行的真实计数报告（失败如实抛错）。 */
  vaultSync(vaultId?: string, full?: boolean, commandId?: string): VaultSyncResponse {
    const endpoint = 'bus/vaultSync'
    const seam = this.requireObsidianVault(endpoint)
    if (full !== undefined && typeof full !== 'boolean') throw invalidArgs(endpoint, 'full 必须是布尔值（可省略）')
    const resolvedCommandId = requireCommandId(endpoint, commandId)
    try {
      return seam.vaultSync({
        ...(typeof vaultId === 'string' && vaultId.trim().length > 0 ? { vaultId: vaultId.trim() } : {}),
        ...(full === undefined ? {} : { full }),
        commandId: resolvedCommandId,
      })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /** `bus/vaultQuery({vaultId?, query, folder?, tag?, limit?})`：FTS5 trigram + BM25 检索。 */
  vaultQuery(vaultId?: string, query?: string, folder?: string, tag?: string, limit?: number): VaultQueryResponse {
    const endpoint = 'bus/vaultQuery'
    const seam = this.requireObsidianVault(endpoint)
    const q = typeof query === 'string' ? query.trim() : ''
    if (q.length === 0) throw invalidArgs(endpoint, 'query 必须是非空字符串')
    if (limit !== undefined && (!Number.isInteger(limit) || limit <= 0)) throw invalidArgs(endpoint, 'limit 必须是正整数（可省略）')
    if (folder !== undefined && typeof folder !== 'string') throw invalidArgs(endpoint, 'folder 必须是字符串（可省略）')
    if (tag !== undefined && typeof tag !== 'string') throw invalidArgs(endpoint, 'tag 必须是字符串（可省略）')
    try {
      return seam.vaultQuery({
        ...(typeof vaultId === 'string' && vaultId.trim().length > 0 ? { vaultId: vaultId.trim() } : {}),
        query: q,
        ...(typeof folder === 'string' && folder.length > 0 ? { folder } : {}),
        ...(typeof tag === 'string' && tag.length > 0 ? { tag } : {}),
        ...(limit === undefined ? {} : { limit }),
      })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /**
   * `bus/vaultRead({sourceRef?|path?, section?, lineStart?, lineEnd?, vaultId?})`：原文 + 版本校验。
   *
   * `stale:true` 表示请求里的 sha256 与当前文件不一致（原文已变化）；前端据此显示双栏，
   * 而不是把旧引文当当前原文。
   */
  vaultRead(
    sourceRef?: VaultReadRequest['sourceRef'],
    path?: string,
    section?: string,
    lineStart?: number,
    lineEnd?: number,
    vaultId?: string
  ): VaultReadResponse {
    const endpoint = 'bus/vaultRead'
    const seam = this.requireObsidianVault(endpoint)
    if (sourceRef !== undefined && (!isPlainRecord(sourceRef) || typeof sourceRef.relPath !== 'string')) {
      throw invalidArgs(endpoint, 'sourceRef 必须是 {relPath, sha256, …} 形状的对象（可省略）')
    }
    if (path !== undefined && typeof path !== 'string') throw invalidArgs(endpoint, 'path 必须是字符串（可省略）')
    if (section !== undefined && typeof section !== 'string') throw invalidArgs(endpoint, 'section 必须是字符串（可省略）')
    for (const value of [lineStart, lineEnd]) {
      if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
        throw invalidArgs(endpoint, 'lineStart / lineEnd 必须是正整数（可省略）')
      }
    }
    if (sourceRef === undefined && (path === undefined || path.trim().length === 0)) {
      throw invalidArgs(endpoint, 'sourceRef 与 path 至少提供一个')
    }
    try {
      return seam.vaultRead({
        ...(sourceRef === undefined ? {} : { sourceRef }),
        ...(path === undefined ? {} : { path }),
        ...(section === undefined || section.trim().length === 0 ? {} : { section: section.trim() }),
        ...(lineStart === undefined ? {} : { lineStart }),
        ...(lineEnd === undefined ? {} : { lineEnd }),
        ...(typeof vaultId === 'string' && vaultId.trim().length > 0 ? { vaultId: vaultId.trim() } : {}),
      })
    } catch (error) {
      this.mapVaultError(endpoint, error)
    }
  }

  /**
   * 瞬态 `VAULT_STATE_CHANGED`（不占 seq）：前端只当「重查 vaultStatus」的信号，表才是事实源。
   *
   * 与 `publishWatchdogReportChanged` 同口径：广播到所有已暴露主题；失败不影响已提交事实。
   */
  publishVaultStateChanged(event: VaultStateChangedEvent): void {
    try {
      this.bridge.publishTransientToAll(VAULT_STATE_CHANGED, {
        actor: event.actor,
        reason: event.reason,
        ...(event.vaultId === undefined ? {} : { vault_id: event.vaultId }),
      })
    } catch {
      // 表是重同步真源。
    }
  }

  private requireObsidianVault(endpoint: string): VaultServiceSeam {
    if (this.obsidianVault === undefined) {
      throw new RemoteError(
        'bus/vault-unavailable',
        `${endpoint}: 当前组合没有挂知识库服务（缺少 obsidian-vault 行）`,
        { endpoint },
      )
    }
    return this.obsidianVault
  }

  /** 领域错误码 → `bus/vault-<code>`（结构化，不靠消息文本猜）。 */
  private mapVaultError(endpoint: string, error: unknown): never {
    if (error instanceof RemoteError) throw error
    const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code?: string }).code) : ''
    const message = error instanceof Error ? error.message : String(error)
    const wire = VAULT_BUS_ERROR_CODES.find((candidate) => candidate === `bus/vault-${code}`) ?? 'bus/vault-failed'
    throw new RemoteError(wire, `${endpoint}: ${message}`, {
      endpoint,
      ...(code.length === 0 ? {} : { code }),
    })
  }

  private mapPluginError(endpoint: string, error: unknown): never {
    if (error instanceof RemoteError) throw error
    const code = typeof (error as { code?: unknown }).code === 'string' ? String((error as { code?: string }).code) : ''
    const message = error instanceof Error ? error.message : String(error)
    switch (code) {
      case 'PLUGIN_TOKEN_NOT_FOUND':
      case 'PLUGIN_TOKEN_INVALID':
      case 'PLUGIN_TOKEN_EXPIRED':
        throw new RemoteError('bus/plugin-token-invalid', `${endpoint}: ${message}`, { endpoint, code })
      case 'PLUGIN_COMMAND_CONFLICT':
        throw new RemoteError('bus/plugin-command-conflict', `${endpoint}: ${message}`, { endpoint })
      case 'PLUGIN_STORE_UNAVAILABLE':
        throw new RemoteError('bus/runtime-unavailable', `${endpoint}: ${message}`, { endpoint })
      default:
        throw new RemoteError('bus/plugin-rejected', `${endpoint}: ${message}`, { endpoint, code: code.length === 0 ? 'PLUGIN_REJECTED' : code })
    }
  }

  /** 主题解析：缺省取默认主题；非法 / 未暴露都转成结构化远程错误。 */
  private resolveTopic(topic: string | undefined, endpoint: string): string {
    if (topic === undefined) {
      const fallback = this.bridge.defaultTopic()
      if (fallback === undefined) {
        throw new RemoteError('bus/topic-unavailable', `${endpoint}: no session topic is exposed yet`, { endpoint })
      }
      return fallback
    }
    const parsed = parseTopic(topic)
    if (!parsed.ok) {
      throw new RemoteError('bus/topic-invalid', `${endpoint}: ${parsed.error.message}`, { endpoint })
    }
    if (!this.bridge.has(parsed.value)) {
      throw new RemoteError(
        'bus/topic-unknown',
        `${endpoint}: topic ${JSON.stringify(parsed.value)} is not exposed by this event bus`,
        { endpoint },
      )
    }
    return parsed.value
  }
}

// 远程端点：除 `follow` 是流（mode: stream）外，其余都是一元（one-shot）。
markRemote(EventBusService, 'protocol')
markRemote(EventBusService, 'snapshot')
markRemote(EventBusService, 'follow', { mode: 'stream' })
markRemote(EventBusService, 'command')
markRemote(EventBusService, 'page')
markRemote(EventBusService, 'board')
markRemote(EventBusService, 'taskDetail')
markRemote(EventBusService, 'taskPage')
markRemote(EventBusService, 'taskClaim')
markRemote(EventBusService, 'taskRelease')
markRemote(EventBusService, 'taskReconcile')
markRemote(EventBusService, 'taskExecutionReconcile')
markRemote(EventBusService, 'taskClaimList')
markRemote(EventBusService, 'taskFiles')
markRemote(EventBusService, 'fileRead')
markRemote(EventBusService, 'basicWorkInspect')
// U9：大文件覆盖的写前快照只读读取（任务侧证据；bus 156 → 157）。
markRemote(EventBusService, 'basicWorkSnapshotRead')
markRemote(EventBusService, 'taskEvidenceGet')
markRemote(EventBusService, 'evidenceConflictCreate')
markRemote(EventBusService, 'evidenceConflictResolve')
markRemote(EventBusService, 'artifactVersions')
markRemote(EventBusService, 'designArtifactRef')
markRemote(EventBusService, 'codeWorkbenchGet')
markRemote(EventBusService, 'codeTasksList')
markRemote(EventBusService, 'codeTaskCreate')
markRemote(EventBusService, 'codeFeedbackAdd')
markRemote(EventBusService, 'codeFeedbackRework')
markRemote(EventBusService, 'codeReclaimGrant')
markRemote(EventBusService, 'codeReclaimApply')
markRemote(EventBusService, 'decisionCenter')
markRemote(EventBusService, 'answerQuestion')
markRemote(EventBusService, 'questionCancel')
markRemote(EventBusService, 'approvePlan')
markRemote(EventBusService, 'authorizationDecision')
markRemote(EventBusService, 'verifierHumanResolve')
markRemote(EventBusService, 'approveCompletion')
markRemote(EventBusService, 'resumeTask')
// HMI-2：任务取消（web 唯一写入口；REPL 走同一运行时方法）。
markRemote(EventBusService, 'taskCancel')
markRemote(EventBusService, 'attachImage')
markRemote(EventBusService, 'attachFile')
markRemote(EventBusService, 'scenarios')
markRemote(EventBusService, 'scenarioCreate')
markRemote(EventBusService, 'scenarioUpdate')
markRemote(EventBusService, 'workspaceCreate')
markRemote(EventBusService, 'workspaceUpdateConfig')
// 「登记项目」：本地目录浏览（只读目录名）与工作区登记薄壳（复用 workspace.create）。
markRemote(EventBusService, 'fsBrowseDirectories')
markRemote(EventBusService, 'projectRegister')
markRemote(EventBusService, 'cloudWorkspaceCreate')
markRemote(EventBusService, 'nodeBrowseDirs')
markRemote(EventBusService, 'nodeWorkspaceAdd')
markRemote(EventBusService, 'nodeWorkspaceRemove')
markRemote(EventBusService, 'workspaceGitInspect')
markRemote(EventBusService, 'policyApply')
markRemote(EventBusService, 'configProjection')
markRemote(EventBusService, 'configApply')
markRemote(EventBusService, 'workspaceBinding')
markRemote(EventBusService, 'workspaceBind')
markRemote(EventBusService, 'workspaceUnbind')
markRemote(EventBusService, 'modelCatalog')
markRemote(EventBusService, 'setFallbackModel')
markRemote(EventBusService, 'setCrossProviderFailover')
markRemote(EventBusService, 'sessionMeter')
markRemote(EventBusService, 'costDashboard')
markRemote(EventBusService, 'costSettingsSave')
markRemote(EventBusService, 'assistantSttGetConfig')
markRemote(EventBusService, 'assistantSttSaveConfig')
markRemote(EventBusService, 'assistantSttTest')
markRemote(EventBusService, 'assistantShareTokenGet')
markRemote(EventBusService, 'assistantShareTokenRotate')
markRemote(EventBusService, 'assistantShareTokenRevoke')
markRemote(EventBusService, 'assistantWatchList')
markRemote(EventBusService, 'assistantWatchUpdate')
markRemote(EventBusService, 'assistantWatchCheckNow')
markRemote(EventBusService, 'assistantSearch')
markRemote(EventBusService, 'assistantClippingsList')
markRemote(EventBusService, 'assistantClippingsDelete')
markRemote(EventBusService, 'assistantDailyTodoList')
markRemote(EventBusService, 'assistantDailyTodoCreate')
markRemote(EventBusService, 'assistantDailyTodoUpdate')
markRemote(EventBusService, 'assistantDailyTodoDelete')
markRemote(EventBusService, 'assistantDailyLedgerList')
markRemote(EventBusService, 'assistantDailyLedgerConfig')
markRemote(EventBusService, 'assistantDailyLedgerBatchUpdate')
markRemote(EventBusService, 'assistantDailyLedgerExport')
markRemote(EventBusService, 'assistantDailyLedgerImportPreview')
markRemote(EventBusService, 'assistantDailyLedgerImportCommit')
markRemote(EventBusService, 'assistantDailyLedgerCreate')
markRemote(EventBusService, 'assistantDailyLedgerUpdate')
markRemote(EventBusService, 'assistantDailyLedgerDelete')
markRemote(EventBusService, 'assistantScheduleList')
markRemote(EventBusService, 'assistantScheduleCreate')
markRemote(EventBusService, 'assistantScheduleUpdate')
markRemote(EventBusService, 'assistantScheduleSetEnabled')
markRemote(EventBusService, 'assistantScheduleDelete')
markRemote(EventBusService, 'assistantScheduleConfirm')
markRemote(EventBusService, 'assistantScheduleRunNow')
markRemote(EventBusService, 'assistantScheduleSnooze')
markRemote(EventBusService, 'assistantScheduleInbox')
markRemote(EventBusService, 'assistantScheduleMarkRead')
markRemote(EventBusService, 'assistantTasksList')
markRemote(EventBusService, 'assistantTasksGet')
markRemote(EventBusService, 'assistantTasksCancel')
markRemote(EventBusService, 'assistantTasksRetry')
markRemote(EventBusService, 'assistantTasksMarkRead')
markRemote(EventBusService, 'friendStatus')
markRemote(EventBusService, 'sessionFilesList')
markRemote(EventBusService, 'sessionFilePreview')
markRemote(EventBusService, 'modelSelect')
markRemote(EventBusService, 'modelRouteSet')
markRemote(EventBusService, 'providerList')
markRemote(EventBusService, 'providerCreate')
markRemote(EventBusService, 'providerUpdate')
markRemote(EventBusService, 'providerRemove')
markRemote(EventBusService, 'credentialDescribe')
markRemote(EventBusService, 'credentialWrite')
markRemote(EventBusService, 'providerHealth')
markRemote(EventBusService, 'settingsOverview')
markRemote(EventBusService, 'settingsExecution')
markRemote(EventBusService, 'searchProviderGet')
markRemote(EventBusService, 'searchProviderSave')
markRemote(EventBusService, 'searchProviderTest')
markRemote(EventBusService, 'sessionAssistantMode')
markRemote(EventBusService, 'nodesList')
markRemote(EventBusService, 'executionTarget')
markRemote(EventBusService, 'sessionSetNode')
markRemote(EventBusService, 'nodeFsList')
markRemote(EventBusService, 'nodeFsRead')
markRemote(EventBusService, 'nodeServicesList')
markRemote(EventBusService, 'nodeServiceStop')
markRemote(EventBusService, 'nodeServiceLogs')
markRemote(EventBusService, 'nodeFsTransfer')
markRemote(EventBusService, 'settingsGuardrail')
markRemote(EventBusService, 'memoryList')
// 口径说明：网关无法按单个方法区分「浏览器会话」与「持有本机启动令牌的 API 客户端」
// （两者都是 owner Peer，见 service.ts 的 PersonalMemorySeam 注释），故不虚标「仅限浏览器」。
markRemote(EventBusService, 'personalMemoryList')
markRemote(EventBusService, 'personalMemorySave')
markRemote(EventBusService, 'personalMemoryArchive')
markRemote(EventBusService, 'personalMemoryPurge')
markRemote(EventBusService, 'personalMemoryRestore')
markRemote(EventBusService, 'personalMemoryUnpin')
markRemote(EventBusService, 'personalMemoryUndoMerge')
markRemote(EventBusService, 'personalMemorySettings')
markRemote(EventBusService, 'personalMemoryExport')
markRemote(EventBusService, 'memoryApprove')
markRemote(EventBusService, 'memoryReject')
markRemote(EventBusService, 'memorySuspect')
markRemote(EventBusService, 'memoryDisable')
markRemote(EventBusService, 'memoryRetire')
markRemote(EventBusService, 'memoryPreview')
markRemote(EventBusService, 'memoryGet')
markRemote(EventBusService, 'memoryPropose')
markRemote(EventBusService, 'memoryRollback')
markRemote(EventBusService, 'correctionRecord')
markRemote(EventBusService, 'correctionCaseGet')
markRemote(EventBusService, 'correctionCaseList')
markRemote(EventBusService, 'memoryMaintenanceList')
markRemote(EventBusService, 'memoryMaintenanceRun')
markRemote(EventBusService, 'memoryProjectionRebuild')
markRemote(EventBusService, 'searchQuery')
markRemote(EventBusService, 'dataPurgeRequest')
markRemote(EventBusService, 'dataPurgeConfirm')
markRemote(EventBusService, 'dataExport')
markRemote(EventBusService, 'searchRebuild')
markRemote(EventBusService, 'backupList')
markRemote(EventBusService, 'backupDrillRun')
markRemote(EventBusService, 'diagnosticsBundle')
markRemote(EventBusService, 'mcpHealth')
markRemote(EventBusService, 'mcpServers')
markRemote(EventBusService, 'mcpServerCreate')
markRemote(EventBusService, 'mcpServerUpdate')
markRemote(EventBusService, 'mcpServerReload')
markRemote(EventBusService, 'disclosureGet')
markRemote(EventBusService, 'compensationView')
markRemote(EventBusService, 'compensationRun')
markRemote(EventBusService, 'skillList')
markRemote(EventBusService, 'skillEnable')
markRemote(EventBusService, 'skillDisable')
markRemote(EventBusService, 'skillReload')
markRemote(EventBusService, 'skillWhitelist')
markRemote(EventBusService, 'skillUnwhitelist')
markRemote(EventBusService, 'workflowStart')
markRemote(EventBusService, 'workflowDryRun')
markRemote(EventBusService, 'workflowList')
markRemote(EventBusService, 'workflowGet')
markRemote(EventBusService, 'pluginList')
markRemote(EventBusService, 'pluginInstallRequest')
markRemote(EventBusService, 'pluginInstallConfirm')
markRemote(EventBusService, 'pluginRemove')
markRemote(EventBusService, 'pluginSnapshotList')
markRemote(EventBusService, 'pluginSnapshotRestore')
markRemote(EventBusService, 'pluginStagingPreview')
markRemote(EventBusService, 'pluginSmokeTest')
markRemote(EventBusService, 'sessionList')
markRemote(EventBusService, 'sessionCreate')
markRemote(EventBusService, 'sessionRename')
markRemote(EventBusService, 'sessionPin')
markRemote(EventBusService, 'sessionArchive')
markRemote(EventBusService, 'sessionSearch')
// 方案 15 T01：Session 持久输入队列与上下文操作（薄委托到 sessionInbox / sessionContext）。
markRemote(EventBusService, 'inboxSubmit')
markRemote(EventBusService, 'inboxCancel')
markRemote(EventBusService, 'inboxReclassify')
markRemote(EventBusService, 'inboxList')
markRemote(EventBusService, 'sessionClear')
markRemote(EventBusService, 'sessionCompact')
// 第三阶段 D7：旁问与纯对话撤销 / 重做（薄委托到 conversation-commands Bundle）。
markRemote(EventBusService, 'sessionSideQuestion')
markRemote(EventBusService, 'sessionUndo')
markRemote(EventBusService, 'sessionRedo')
markRemote(EventBusService, 'sessionContextStatus')
markRemote(EventBusService, 'scheduleTaskList')
markRemote(EventBusService, 'scheduleTaskGet')
markRemote(EventBusService, 'scheduleTaskCreate')
markRemote(EventBusService, 'scheduleTaskUpdate')
markRemote(EventBusService, 'scheduleTaskSetEnabled')
markRemote(EventBusService, 'scheduleTaskDelete')
markRemote(EventBusService, 'scheduleTaskTest')
markRemote(EventBusService, 'scheduleOccurrenceList')
markRemote(EventBusService, 'scheduleOccurrenceResume')
markRemote(EventBusService, 'scheduleOccurrenceReconcile')
markRemote(EventBusService, 'notificationList')
markRemote(EventBusService, 'notificationMarkRead')
markRemote(EventBusService, 'notificationPreferencesGet')
markRemote(EventBusService, 'notificationPreferencesSet')
markRemote(EventBusService, 'watchdogReportList')
markRemote(EventBusService, 'watchdogReportGet')
markRemote(EventBusService, 'watchdogReportResolve')
// K1（第三阶段）：Obsidian 知识库只读接入（绑定元数据是配置域写，笔记内容零写通道）。
markRemote(EventBusService, 'vaultDiscover')
markRemote(EventBusService, 'vaultStatus')
markRemote(EventBusService, 'vaultBind')
markRemote(EventBusService, 'vaultUnbind')
markRemote(EventBusService, 'vaultSync')
markRemote(EventBusService, 'vaultQuery')
markRemote(EventBusService, 'vaultRead')
// K2（2026-11-12）：写开关（绑定元数据写）+ 最近写操作读面（bus 152→154）。
markRemote(EventBusService, 'vaultSetWritable')
markRemote(EventBusService, 'vaultOperations')
// 步骤 3：晓灵统一确定性通知层 & PWA 推送。
markRemote(EventBusService, 'assistantNotificationsBootstrap')
markRemote(EventBusService, 'assistantNotificationsRegisterDevice')
markRemote(EventBusService, 'assistantNotificationsSubscribePush')
markRemote(EventBusService, 'assistantNotificationsUnsubscribePush')
markRemote(EventBusService, 'assistantNotificationsRemoveDevice')
markRemote(EventBusService, 'assistantNotificationsUpdateSettings')
markRemote(EventBusService, 'assistantNotificationsMarkRead')
markRemote(EventBusService, 'assistantNotificationsSendTest')
markRemote(EventBusService, 'assistantChannelsBootstrap')
markRemote(EventBusService, 'assistantChannelsStartWeixinQr')
markRemote(EventBusService, 'assistantChannelsPollWeixinQr')
markRemote(EventBusService, 'assistantChannelsSubmitWeixinVerifyCode')
markRemote(EventBusService, 'assistantChannelsCancelWeixinQr')
markRemote(EventBusService, 'assistantChannelsSetWeixinPush')
markRemote(EventBusService, 'assistantChannelsSendWeixinTest')
markRemote(EventBusService, 'assistantChannelsDisconnectWeixin')
markRemote(EventBusService, 'assistantConnectorsBootstrap')
markRemote(EventBusService, 'assistantConnectorsUpsertDrive')
markRemote(EventBusService, 'assistantConnectorsTestDrive')
markRemote(EventBusService, 'assistantConnectorsRemoveDrive')
markRemote(EventBusService, 'assistantConnectorsUpsertEmail')
markRemote(EventBusService, 'assistantConnectorsSetNewMail')
markRemote(EventBusService, 'assistantConnectorsTestEmail')
markRemote(EventBusService, 'assistantConnectorsRemoveEmail')
markRemote(EventBusService, 'assistantConnectorsSaveHabit')
markRemote(EventBusService, 'assistantSkillsBootstrap')
markRemote(EventBusService, 'assistantSkillsSave')
markRemote(EventBusService, 'assistantSkillsToggle')
markRemote(EventBusService, 'assistantSkillsRemove')
markRemote(EventBusService, 'assistantSkillsImportMarkdown')
markRemote(EventBusService, 'assistantSkillsExportMarkdown')
markRemote(EventBusService, 'assistantSkillsListRuns')
markRemote(EventBusService, 'assistantSkillsRunNow')
markRemote(EventBusService, 'assistantSkillsBindSchedule')
markRemote(EventBusService, 'assistantSkillsUnbindSchedule')
markRemote(EventBusService, 'assistantSkillsUndoWrite')
markRemote(EventBusService, 'assistantCalendarBootstrap')
markRemote(EventBusService, 'assistantCalendarUpsertSource')
markRemote(EventBusService, 'assistantCalendarTestSource')
markRemote(EventBusService, 'assistantCalendarRemoveSource')
markRemote(EventBusService, 'assistantCalendarSync')
markRemote(EventBusService, 'assistantCalendarList')
markRemote(EventBusService, 'assistantCalendarCreate')
markRemote(EventBusService, 'assistantCalendarUpdate')
markRemote(EventBusService, 'assistantCalendarCancel')
markRemote(EventBusService, 'assistantConnectorsTestExtension')
markRemote(EventBusService, 'assistantConnectorsUpsertExtension')
markRemote(EventBusService, 'assistantConnectorsRemoveExtension')
markRemote(EventBusService, 'assistantConnectorsListApprovals')
markRemote(EventBusService, 'assistantConnectorsGetApprovals')
markRemote(EventBusService, 'assistantConnectorsReconcileApproval')
markRemote(EventBusService, 'assistantConnectorsResolveApproval')
markRemote(EventBusService, 'assistantConnectorsUndoApproval')

declare module '@deepseek-ai/cordis' {
  interface Context {
    eventBus?: EventBusService
  }
}

/** 结构化返回里的 JSON 对象判定（域层 result 是 `Record<string, unknown>` 的混合体）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * K23：回答的**续跑文本**（沿用 D5 / 终端 `/answer` 的既有格式，不发明第二种）。
 *
 * 格式与 `web/src/store/decision-store.ts` 的 `【问题回答】<id>：<选项标签>；补充：<自由文本>`
 * 逐字对齐（同一句用户消息，不因「谁来投递」而变）；内容取**已落账的解决事实**
 * （`resolvedOptionIds` / `customAnswer`），不取请求参数（幂等重放也不会投错）。
 * 没有任何答案内容时返回 null（调用方明确说明「没有可投递的答案」，不伪造文本）。
 */
function answerContinuationTextOf(question: QuestionRecordRow): string | null {
  const labels = (question.resolvedOptionIds ?? []).map(
    (optionId) => question.options.find((option) => option.option_id === optionId)?.label ?? optionId,
  )
  const custom = (question.customAnswer ?? '').trim()
  const parts = [...labels, ...(custom.length === 0 ? [] : [`补充：${custom}`])]
  if (parts.length === 0) return null
  return `【问题回答】${question.questionId}：${parts.join('；')}`
}

/**
 * K23：批准计划后的**起轮文本**（终端 `/approve` 没有续跑消息，因此沿用服务端既有的
 * 续跑提示口径「（…，继续…）」；把批准版本写进去，模型拿到的是可审计的同一事实）。
 */
function planApprovedContinuationTextOf(approvedPlanVersion: unknown): string {
  const version = typeof approvedPlanVersion === 'number' && Number.isInteger(approvedPlanVersion)
    ? String(approvedPlanVersion)
    : '?'
  return `（计划已批准 v${version}，继续执行计划的步骤）`
}

/** 场景行 → wire 视图（只做字段搬运，不解释配置语义）。 */
function presetView(preset: ScenarioPresetRecord): ScenarioPresetView {
  return {
    scenarioId: preset.scenarioId,
    version: preset.version,
    name: preset.name,
    state: preset.state,
    builtin: preset.builtin,
    config: preset.config,
    createdBy: preset.createdBy,
    createdAt: preset.createdAt,
    updatedAt: preset.updatedAt,
  }
}

/** 工作区行 → wire 视图。 */
function workspaceView(workspace: WorkspaceRecord, displayName?: string): WorkspaceView {
  return {
    workspaceId: workspace.workspaceId,
    scenarioId: workspace.scenarioId,
    workspaceVersion: workspace.workspaceVersion,
    state: workspace.state,
    overrides: displayName === undefined
      ? workspace.overrides
      : { ...(isPlainRecord(workspace.overrides) ? workspace.overrides : {}), displayName },
    memoryScopeId: workspace.memoryScopeId,
    // 云端受管工作区（有友好名称）对外屏蔽真实宿主机 workdir：浏览器只需要名称。
    workdir: displayName === undefined ? workspace.workdir : '',
    createdAt: workspace.createdAt,
  }
}

/**
 * 标准 base64 形状（含正确的 `=` 填充，拒绝空白与 data: 前缀）。
 * 只做形状校验；真实字节由附件服务按媒体类型解码校验。
 */
function isCanonicalBase64(text: string): boolean {
  return text.length > 0 && text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(text)
}

/** 回执列（JSON 文本）→ 对象；库内数据不可信，坏了按空结果处理（不把读库错误伪装成命令失败）。 */
/**
 * 入参对象判定（**保留声明类型**的类型守卫）。
 *
 * 不用 `isPlainRecord`：它把入参收窄成 `Record<string, unknown>`，后续属性访问全会变成 `{}`，
 * 于是每个字段都要再断言一次——类型守卫应该只回答「是不是对象」，不该改写已知类型。
 */
function isPlainObjectValue<T>(value: T | undefined): value is T {
  return value !== undefined && typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseStoredResult(text: string, commandId: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : {}
  } catch {
    process.stderr.write(`[event-bus] client_commands.result 不是合法 JSON（${commandId}）：按空结果返回\n`)
    return {}
  }
}

function realpathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

/** `bytes=start-end` / `bytes=start-` / `bytes=-suffix`；非法或无 Range → undefined（全量）。 */
function parseRange(header: string | null, total: number): { start: number; end: number } | 'invalid' | undefined {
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
    return { start: Math.max(0, total - suffix), end: Math.max(0, total - 1) }
  }
  const start = Number(startText)
  if (!Number.isInteger(start) || start < 0 || start >= Math.max(total, 1)) return 'invalid'
  const end = endText.length === 0 ? Math.max(0, total - 1) : Number(endText)
  if (!Number.isInteger(end) || end < start) return 'invalid'
  return { start, end: Math.min(end, Math.max(0, total - 1)) }
}

/** `bus/memoryApprove` 的 recovery refs 以 JSON 字符串过 gateway（数组不是 typert 标识参数）。 */
function parseRecoveryReviewRefs(text: string | undefined): string[] | undefined {
  if (text === undefined || text.trim().length === 0) return undefined
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new RemoteError('bus/invalid-args', 'bus/memoryApprove: recoveryReviewRefsJson 必须是字符串数组的 JSON', {
      endpoint: 'bus/memoryApprove',
    })
  }
  return parsed as string[]
}
