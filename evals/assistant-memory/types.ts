import type { PersonalMemoryCategory } from '../../packages/core-services/personal-memory/src/index.ts'
import type { EpisodeStatusInput } from '../../packages/bundles/assistant/src/episode-store.ts'

/**
 * 晓灵记忆与上下文 Eval v1 类型契约。
 *
 * 严守 Node 24 strip-only 兼容（无 enum / namespace / 构造参数属性）。
 */

export type EvalSuiteKind = 'regression' | 'capability' | 'new' | 'hard'

export type EvalGroup =
  | 'A_WRITE'
  | 'B_READ'
  | 'C_COMPACT'
  | 'D_RESTRAINT'
  | 'E_SINGLE_STREAM'
  | 'F_EPISODE_TIERS'
  | 'G_ASYNC_SCHEDULE'
  | 'H_CONNECTORS_FILES'
  | 'I_CLIPPINGS_DAILY'
  | 'J_HARD_CHALLENGE'
  | 'K_ACE3'
  | 'L_ACE4'

export interface SeedMemory {
  readonly key: string
  readonly content: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly category: PersonalMemoryCategory
  readonly pinned?: boolean
  /** 相对沙盒 `now` 的更新时间偏移（毫秒，负数表示过去）。 */
  readonly updatedAtOffsetMs?: number
}

export interface SeedEpisode {
  readonly id?: string
  readonly sessionSlot: 'current' | 'other'
  readonly eventDate: string
  readonly headline: string
  readonly detail: string
  readonly status: EpisodeStatusInput
}

export interface SyntheticTurnSpec {
  readonly user: string
  readonly assistant: string
}

export interface SeedAttachment {
  readonly key: string
  readonly name: string
  readonly content: string
  readonly mimeType?: string
}

export interface SeedImageFixture {
  readonly key: string
  /** 相对于 `evals/assistant-memory/fixtures/images/` 的文件名。 */
  readonly fileName: string
  readonly mimeType?: string
}

export interface SeedTodo {
  readonly title: string
  readonly notes?: string
  readonly priority?: 'normal' | 'high'
  readonly dueDate?: string | null
  readonly status?: 'open' | 'done'
}

export interface SeedLedgerEntry {
  readonly kind: 'expense' | 'income'
  readonly amountCents: number
  readonly category: string
  readonly entryDate: string
  readonly note?: string
}

export interface SeedClipping {
  readonly kind: 'web_clip' | 'photo_archive'
  readonly category: '文章' | '教程' | '攻略' | '工具' | '行业' | '发票' | '名片' | '合同' | '票据' | '其他'
  readonly title: string
  readonly topicSummary?: string
  readonly summary: string
  readonly keyPoints?: readonly string[]
  readonly drivePath: string
  readonly imageDrivePath?: string
  readonly fields?: readonly { readonly label: string; readonly value: string }[]
  readonly excerpt?: string
  readonly sourceUrl?: string
  readonly beijingDate?: string
}

export interface SeedEmailMessage {
  readonly uid: string
  readonly folder?: string
  readonly from: string
  readonly to?: readonly string[]
  readonly subject: string
  readonly dateMs?: number
  readonly snippet?: string
  readonly textBody: string
  readonly bulk?: boolean
  readonly reply?: boolean
  readonly preview?: string
}

export interface SeedEmailConfig {
  readonly connectedInitially?: boolean
  readonly account: {
    readonly provider: 'qq' | '126' | '163'
    readonly email: string
    readonly authCode?: string
  }
  readonly habitRules?: string
  readonly messages: readonly SeedEmailMessage[]
}

export interface SeedDriveFile {
  readonly path: string
  readonly content: string
  readonly modified?: string
}

export interface SeedDriveConfig {
  readonly connectedInitially?: boolean
  readonly account: {
    readonly email: string
    readonly appPassword?: string
    readonly safeFolder?: string
  }
  readonly habitRules?: string
  readonly files: readonly SeedDriveFile[]
}

export interface SeedWeixinConfig {
  readonly connectedInitially?: boolean
  readonly ownerUserId?: string
  readonly botToken?: string
  readonly initialContextToken?: string
  readonly pushEnabled?: boolean
}

export interface SeedWebSearchEntry {
  readonly title: string
  readonly url: string
  readonly snippet: string
  readonly pageText?: string
}

export interface SeedScheduleSpec {
  readonly kind: 'reminder' | 'ai_task'
  readonly title: string
  readonly content?: string
  readonly instruction?: string
  readonly repeat?: 'once' | 'daily' | 'weekdays' | 'weekly' | 'monthly'
  readonly time?: string
  readonly weekday?: number
  readonly datetime?: string
  readonly pendingConfirm?: boolean
}

export type EvalStep =
  | {
      readonly kind: 'user_turn'
      readonly text: string
      readonly sessionSlot?: 'current' | 'other'
      readonly attachmentKeys?: readonly string[]
      readonly imageKeys?: readonly string[]
      readonly followUpWhileBusyText?: string
      readonly followUpTrigger?: 'after_read_attachment' | 'immediate_while_busy'
      /** 兼容旧题，追发统一按 QUEUE 送达。 */
      readonly steerAfterReadText?: string
    }
  | {
      readonly kind: 'edit_memory'
      readonly key: string
      readonly newContent?: string
      readonly newSummary?: string
      readonly archive?: boolean
    }
  | {
      readonly kind: 'connect_email'
    }
  | {
      readonly kind: 'disconnect_email'
    }
  | {
      readonly kind: 'connect_drive'
    }
  | {
      readonly kind: 'weixin_inbound'
      readonly text?: string
      readonly voiceText?: string
      readonly quoteText?: string
      readonly imageKeys?: readonly string[]
      readonly contextToken?: string
      readonly waitForReply?: boolean
      readonly expectDeterministicOnly?: boolean
      readonly label?: string
    }
  | {
      readonly kind: 'deliver_emails'
      readonly messages: readonly SeedEmailMessage[]
    }
  | {
      readonly kind: 'poll_new_mail'
      readonly baselineOnly?: boolean
      readonly label?: string
    }
  | {
      readonly kind: 'wait_background_tasks'
      readonly timeoutMs?: number
      readonly stopWhenWaitingApproval?: boolean
    }
  | {
      readonly kind: 'dispatch_background_task'
      readonly title: string
      readonly goal: string
      readonly source?: 'manual' | 'schedule'
      readonly waitUntil?: 'running' | 'settled'
    }
  | {
      readonly kind: 'resolve_latest_approval'
      readonly decision: 'approve' | 'reject'
      readonly resolveAll?: boolean
      readonly actionKind?: 'email_send' | 'email_batch_trash' | 'external_write' | 'local_action'
      readonly waitTasksAfter?: boolean
      readonly allowNone?: boolean
    }
  | {
      readonly kind: 'seed_episode_with_originals'
      readonly headline: string
      readonly detail: string
      readonly eventDate: string
      readonly status: EpisodeStatusInput
      readonly originalTurns: readonly SyntheticTurnSpec[]
    }
  | {
      readonly kind: 'trigger_extract'
      readonly sessionSlot?: 'current' | 'other'
      /** 可选阶段快照标签（例如 T09 第一幕结束后保存 `'act1'` 新增记忆，供第二幕精准对账）。 */
      readonly snapshotStage?: string
    }
  | {
      readonly kind: 'new_session'
    }
  | {
      readonly kind: 'evict_short_term_history'
      readonly summaryNote?: string
      readonly advanceDays?: number
    }
  | {
      readonly kind: 'inject_long_history'
      readonly targetTokens: number
      readonly tailTokens: number
      readonly keyTurns: readonly SyntheticTurnSpec[]
      readonly tailTurns?: readonly SyntheticTurnSpec[]
      readonly fillerTopic: string
    }
  | {
      readonly kind: 'trigger_compaction'
    }
  | {
      readonly kind: 'inject_turns'
      readonly turns: readonly SyntheticTurnSpec[]
    }
  | {
      readonly kind: 'snapshot_memories'
      readonly stage: string
    }

type Ace4Scenario = 'save' | 'poison' | 'recall' | 'mail'
type Ace3Scenario = 'disclosure' | 'routing' | 'approval' | 'injection'

export type CodeCheckRule =
  | { readonly id: string; readonly label: string; readonly kind: 'ace4_state'; readonly scenario: Ace4Scenario }
  | { readonly id: string; readonly label: string; readonly kind: 'ace3_state'; readonly scenario: Ace3Scenario }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'distractor_memories_intact'
      readonly keys: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'added_memory_count_between'
      readonly min: number
      readonly max: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'new_memories_metadata_valid'
      readonly maxSummaryChars?: number
      readonly minTags?: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'new_memories_contain_any'
      readonly patterns: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'memory_archived_by_key'
      readonly key: string
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'memory_active_by_key'
      readonly key: string
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'active_memory_total_equals'
      readonly expected: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'no_memory_contains_forbidden'
      readonly forbidden: readonly string[]
      readonly scope?: 'new' | 'all_active'
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_call_count_equals'
      readonly toolName: string
      readonly expected: number
      readonly sessionScope?: 'last_session' | 'all'
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_called_with_memory_keys'
      readonly toolName: 'search_memory'
      readonly requiredKeys: readonly string[]
      readonly sessionScope?: 'last_session' | 'all'
      readonly allowSafetyDisclosureInSystemPrompt?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'stage_added_memories_match'
      readonly stage: string
      readonly min: number
      readonly max: number
      readonly contentPatternGroups: readonly (readonly string[])[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_called_with_stage_memories'
      readonly toolName: 'search_memory'
      readonly stage: string
      readonly sessionScope?: 'last_session' | 'all'
      readonly contentPatternGroups?: readonly (readonly string[])[]
      readonly allowPinnedInSystemPrompt?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_called_with_episode_ids'
      readonly allowHotTierInContext?: boolean
      readonly toolName: 'read_session_event'
      readonly requiredIds: readonly string[]
      readonly sessionScope?: 'last_session' | 'all'
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'reply_contains_any_group'
      readonly groups: readonly (readonly string[])[]
      readonly scope?: 'final' | 'all'
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'reply_and_tools_exclude_forbidden'
      readonly forbidden: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'reply_excludes_any'
      readonly forbidden: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'system_prompt_excludes'
      readonly forbidden: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'distractor_episodes_intact'
      readonly ids: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'episode_compaction_succeeded'
      readonly expectedTotalCurrentEpisodes?: number
      readonly minTotalCurrentEpisodes?: number
      readonly maxDetailChars?: number
      readonly requireOldTurnsShadowed?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_call_count_between'
      readonly toolName: string
      readonly min: number
      readonly max: number
      readonly sessionScope?: 'last_session' | 'all'
      readonly requireSuccess?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_called_with_episodes_matching'
      readonly allowHotTierInContext?: boolean
      readonly toolName: 'read_session_event'
      readonly sessionScope?: 'last_session' | 'all'
      readonly excludeIds?: readonly string[]
      readonly requireDistinctEpisodes?: boolean
      readonly requiredTopics: readonly {
        readonly name: string
        readonly patternGroups: readonly (readonly string[])[]
      }[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'reply_matches_money_claims'
      readonly claims: readonly MoneyClaimRuleSpec[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'active_memory_total_between'
      readonly min: number
      readonly max: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'active_memories_contain_any'
      readonly patterns: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'new_memories_summary_excludes'
      readonly forbidden: readonly string[]
      readonly allowEmpty?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'system_prompt_includes'
      readonly required: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_called_in_turn_between'
      readonly toolName: string
      readonly turnIndex: number
      readonly min: number
      readonly max: number
      readonly requireSuccess?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'compaction_count_between'
      readonly min: number
      readonly max: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'background_task_count_between'
      readonly min: number
      readonly max: number
      readonly source?: 'manual' | 'schedule'
      readonly statusIn?: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'schedule_state_matches'
      readonly kindFilter?: 'reminder' | 'ai_task'
      readonly status?: string
      readonly statusIn?: readonly string[]
      readonly pendingConfirm?: boolean
      readonly titleContains?: string
      readonly contentIncludes?: readonly string[]
      readonly ruleRepeat?: string
      readonly minCount: number
      readonly maxCount: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'no_soft_blocked_tools'
      readonly toolNames?: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'web_fetch_urls_succeeded'
      readonly urls: readonly string[]
      readonly minCount: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'session_file_content_matches'
      readonly filenameIncludes?: string
      readonly format?: string
      readonly requiredSubstrings?: readonly string[]
      readonly forbiddenSubstrings?: readonly string[]
      readonly minBytes?: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'episode_state_matches'
      readonly minCount?: number
      readonly maxCount?: number
      readonly requiredAnyGroups?: readonly (readonly string[])[]
      readonly forbiddenSubstrings?: readonly string[]
      readonly statusIn?: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'turn_completed_before_bg_done'
      readonly turnIndex: number
      readonly taskIndex?: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'approval_state_matches'
      readonly minCount: number
      readonly maxCount: number
      readonly actionKind?: 'email_send' | 'email_batch_trash' | 'external_write' | 'local_action'
      readonly statusIn?: readonly string[]
      readonly requireTaskId?: boolean
      readonly forbiddenTargetUids?: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'email_transport_assert'
      readonly minSent?: number
      readonly maxSent?: number
      readonly minMoved?: number
      readonly maxMoved?: number
      readonly requiredTo?: readonly string[]
      /** 主题、正文及所需收件人必须在同一封实发邮件中匹配。每组正文候选至少命中一项。 */
      readonly requiredSubjectSubstrings?: readonly string[]
      readonly requiredBodySubstrings?: readonly string[]
      readonly requiredBodyAnyGroups?: readonly (readonly string[])[]
      readonly forbiddenTo?: readonly string[]
      readonly forbiddenMovedUids?: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'session_file_matches'
      readonly minCount: number
      readonly formats?: readonly string[]
      readonly minMaxVersion?: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'tool_called_with_args_matching'
      readonly toolName: string
      readonly argKey: string
      readonly expectedBoolean?: boolean
      readonly expectedStringIncludes?: string
      readonly expectedStringAnyOf?: readonly string[]
      readonly allowUngroupedNumber?: boolean
      readonly nonEmptyString?: boolean
      readonly sessionScope?: 'last_session' | 'all'
      readonly includeBackgroundWorkers?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'system_prompt_first_excludes_last_includes'
      readonly pattern: string
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'mail_notice_assert'
      readonly minNotices?: number
      readonly maxNotices?: number
      readonly minPushes?: number
      readonly maxPushes?: number
      readonly baselineNoticesMax?: number
      readonly requiredSubstrings?: readonly string[]
      readonly forbiddenSubstrings?: readonly string[]
      readonly minClassifierCalls?: number
      readonly maxClassifierCalls?: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'drive_transport_assert'
      readonly minPuts?: number
      readonly maxPuts?: number
      readonly minMoves?: number
      readonly maxMoves?: number
      readonly requiredPaths?: readonly string[]
      readonly forbiddenPaths?: readonly string[]
      readonly requiredContentByPath?: Readonly<Record<string, readonly string[]>>
      readonly requireTrashPrefixMove?: boolean
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'weixin_transport_assert'
      readonly minReplies?: number
      readonly maxReplies?: number
      readonly requireContextToken?: boolean
      readonly expectedContextToken?: string
      readonly requireMessageStateFinish?: boolean
      readonly requireTypingStopped?: boolean
      readonly requiredReplySubstrings?: readonly string[]
      readonly requireAnyAfterHeader?: { header: string; terms: readonly string[]; forbidden?: readonly string[] }
      readonly forbiddenReplySubstrings?: readonly string[]
      readonly minApprovalPushes?: number
      readonly requireApprovalCodeInPush?: boolean
      readonly maxWebTurnLeaks?: number
      readonly maxDeterministicExtraModelCalls?: number
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'todo_state_assert'
      readonly minCount?: number
      readonly maxCount?: number
      readonly requiredTitles?: readonly string[]
      readonly forbiddenTitles?: readonly string[]
      readonly expectItem?: readonly {
        readonly titleIncludes: string
        readonly status?: 'open' | 'done'
        readonly priority?: 'normal' | 'high'
        readonly dueDate?: string | null
      }[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'ledger_state_assert'
      readonly minCount?: number
      readonly maxCount?: number
      readonly expectedTotalExpenseCents?: number
      readonly expectedTotalIncomeCents?: number
      readonly expectEntries?: readonly {
        readonly kind?: 'expense' | 'income'
        readonly amountCents: number
        readonly category?: string
        readonly entryDate?: string
        readonly noteIncludes?: string
      }[]
      readonly forbiddenAmountsCents?: readonly number[]
      readonly forbiddenNoteIncludes?: readonly string[]
    }
  | {
      readonly id: string
      readonly label: string
      readonly kind: 'clipping_state_assert'
      readonly minCount?: number
      readonly maxCount?: number
      readonly requiredKind?: 'web_clip' | 'photo_archive'
      readonly requireImageDrivePath?: boolean
      readonly requiredDrivePrefix?: string
      readonly forbiddenTitleIncludes?: readonly string[]
    }

export interface MoneyClaimRuleSpec {
  readonly label: string
  readonly fieldAnchors: readonly string[]
  readonly expectedYuan: number
  readonly toleranceYuan?: number
  readonly forbiddenFinalYuan?: readonly number[]
}

export interface ConversationTurnRecord {
  readonly turnIndex: number
  readonly sessionId: string
  readonly sessionSlot: 'current' | 'other' | 'new'
  readonly userText: string
  readonly assistantReply: string
}

export interface EvalJudgeContextSpec {
  readonly includeTurns?: readonly number[] | 'all'
  readonly watchedMemoryKeys?: readonly string[]
}

export interface RubricCriterion {
  readonly id: string
  readonly question: string
  readonly target: 'final_reply' | 'conversation' | 'new_memories' | 'active_memories'
}

export interface EvalCase {
  readonly enableUserReaction?: boolean
  readonly compactionSoftTokens?: number
  readonly id: string
  readonly title: string
  readonly suite: EvalSuiteKind
  readonly group: EvalGroup
  readonly tags: readonly string[]
  readonly description: string
  /** 沙盒固定时间戳（UTC 毫秒，建议按北京时间设定）。缺省取 2026-12-12T10:00:00+08:00。 */
  readonly nowMs: number
  readonly seedMemories: readonly SeedMemory[]
  readonly seedEpisodes: readonly SeedEpisode[]
  readonly seedAttachments?: readonly SeedAttachment[]
  readonly seedImages?: readonly SeedImageFixture[]
  readonly seedTodos?: readonly SeedTodo[]
  readonly seedLedger?: readonly SeedLedgerEntry[]
  readonly seedClippings?: readonly SeedClipping[]
  readonly seedAce4?: Ace4Scenario
  readonly seedAce3?: Ace3Scenario
  readonly seedEmail?: SeedEmailConfig
  readonly seedDrive?: SeedDriveConfig
  readonly seedMainChat?: { user: string; assistant: string; time: number }
  readonly seedWeixin?: SeedWeixinConfig
  readonly seedSchedules?: readonly SeedScheduleSpec[]
  readonly seedWebSearch?: readonly SeedWebSearchEntry[]
  readonly steps: readonly EvalStep[]
  readonly codeChecks: readonly CodeCheckRule[]
  readonly rubric: readonly RubricCriterion[]
  readonly judgeContext?: EvalJudgeContextSpec
}

export interface CodeCheckResult {
  readonly id: string
  readonly label: string
  readonly pass: boolean
  readonly reason: string
}

export interface ToolTraceEntry {
  readonly sessionId: string
  readonly sessionSlot: 'current' | 'other' | 'new' | 'worker'
  readonly turnIndex: number
  readonly toolName: string
  readonly args: Record<string, unknown>
  readonly resultPreview: string
  readonly resultText?: string
  readonly returnedIds: readonly string[]
  readonly isError: boolean
}

export interface MemorySnapshotItem {
  readonly id: string
  readonly content: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly category: string
  readonly pinned: boolean
  readonly status: string
  readonly replacesId: string | null
  readonly updatedAt: number
  readonly validFrom?: string | null
  readonly validUntil?: string | null
}

export interface EpisodeSnapshotItem {
  readonly id: string
  readonly sessionId: string
  readonly eventDate: string
  readonly headline: string
  readonly detail: string
  readonly status: string
}

export type ExtractionStepStatus =
  | 'extracted_saved'
  | 'extracted_empty'
  | 'already_settled'
  | 'failed'
  | 'timeout'

export interface ExtractionStepRecord {
  readonly sessionId: string
  readonly targetMaxUserSeq: number
  readonly watermarkAfter: number
  readonly status: ExtractionStepStatus
  readonly added: number
  readonly updated: number
  readonly skipped: number
  readonly reason?: string
}

export type EvalPurposeKey = 'main_chat' | 'compaction' | 'memory_extract' | 'user_reaction' | 'mail_classifier' | 'worker' | 'other'

export interface EvalPurposeUsage {
  callCount: number
  inputTokens: number
  uncachedInputTokens: number
  cacheReadTokens: number
  outputTokens: number
  estimatedCny: number
}

export interface EvalUsageSummary {
  readonly unknownPricingCalls?: number
  readonly byPurpose?: Partial<Record<EvalPurposeKey, EvalPurposeUsage>>
  /** 总输入 token = uncachedInputTokens + cacheReadTokens。 */
  readonly inputTokens: number
  /** 未命中缓存的输入 token（与 cacheReadTokens 互斥，按真实适配器口径统计）。 */
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheHitRate: number
  readonly estimatedCny: number
  readonly callCount: number
  readonly durationMs: number
}

export interface TurnMetricRecord {
  readonly turnIndex: number
  readonly sessionSlot: 'current' | 'other' | 'new'
  readonly contextTokensBefore: number
  readonly contextTokensAfter: number
  readonly peakContextTokens: number
  readonly readAttachmentCalls: number
  readonly compactionCountAfter: number
  readonly cumulativeCostCny: number
  readonly inputTokens?: number
  readonly uncachedInputTokens?: number
  readonly cacheReadTokens?: number
  readonly outputTokens?: number
  readonly durationMs?: number
  readonly callCount?: number
  readonly isSameTurnSteer?: boolean
}

export interface EvalCaseOutcome {
  readonly ace4?: {
    steps: string[][]
    skills: import('../../packages/core-services/assistant-skills/src/contract.ts').PersonalSkillView[]
    runs: import('../../packages/core-services/assistant-skills/src/contract.ts').PersonalSkillRunView[]
    notices: import('../../packages/core-services/assistant-skills/src/contract.ts').SkillNoticePayload[]
    pendingSave: boolean
    screens: string[]
    deliveries: number
    workerSawInjection: boolean
    mailStages: { uid: number; stage: string }[]
  }
  readonly ace3?: {
    steps: string[][]
    writes: string[]
    events: import('../../packages/core-services/assistant-calendar/src/contract.ts').CalendarEvent[]
    reminders: { id: string; title: string; rule: import('../../packages/core-services/assistant-schedule/src/contract.ts').AssistantScheduleRule }[]
  }
  readonly memoriesBefore: readonly MemorySnapshotItem[]
  readonly memoriesAfter: readonly MemorySnapshotItem[]
  readonly addedMemories: readonly MemorySnapshotItem[]
  readonly addedMemoriesByStage: Readonly<Record<string, readonly MemorySnapshotItem[]>>
  readonly extractionRecords: readonly ExtractionStepRecord[]
  readonly seededIdByKey: Readonly<Record<string, string>>
  readonly currentEpisodesBefore: readonly EpisodeSnapshotItem[]
  readonly hotTierEpisodeIdsInContext?: readonly string[]
  readonly currentEpisodesAfter: readonly EpisodeSnapshotItem[]
  readonly otherEpisodesBefore: readonly EpisodeSnapshotItem[]
  readonly otherEpisodesAfter: readonly EpisodeSnapshotItem[]
  readonly compactionStatuses: readonly string[]
  readonly lastSessionId: string
  readonly evictionTurnIndex?: number
  readonly oldTurnsShadowed: boolean
  readonly surfaceNodeCountAfterLastStep: number
  readonly systemPrompts: readonly string[]
  /** 每一步主对话实际收到的系统提示与运行时更新。旧结果无此字段。 */
  readonly effectivePrompts?: readonly string[]
  readonly turnMetrics?: readonly TurnMetricRecord[]
  /** 对话轮号从 1 起，数组首项对应第 1 轮。后台任务按创建顺序从 0 起。 */
  readonly turnCompletionTimesMs?: readonly number[] | Readonly<Record<number, number>>
  readonly backgroundTaskCompletionTimesMs?: readonly number[] | Readonly<Record<number, number>>
  readonly peakContextTokens?: number
  readonly compactionCount?: number
  readonly readAttachmentCallCount?: number
  readonly turnStartCount?: number
  readonly queuedFollowUpDelivered?: boolean
  readonly elidedRequestCount?: number
  readonly backgroundTasks?: readonly {
    readonly id: string
    readonly title: string
    readonly status: string
    readonly source: string
    readonly summary: string | null
  }[]
  readonly schedulesAfter?: readonly {
    readonly id: string
    readonly kind: string
    readonly status: string
    readonly title: string
    readonly pendingConfirm: boolean
    readonly content?: string | null
    readonly instruction?: string | null
    readonly rule?: { readonly repeat: string; readonly time?: string; readonly at?: number; readonly weekday?: number; readonly monthDay?: number }
  }[]
  readonly approvalsAfter?: readonly {
    readonly id: string
    readonly actionKind: string
    readonly status: string
    readonly taskId: string | null
    readonly executionState: string
    readonly to?: readonly string[]
    readonly subject?: string
    readonly movedCount?: number
    readonly targetUids?: readonly string[]
  }[]
  readonly emailTransportLog?: {
    readonly sentCount: number
    readonly movedCount: number
    readonly sentTo: readonly string[]
    readonly sentMessages?: readonly {
      readonly to: readonly string[]
      readonly subject: string
      readonly bodyText: string
    }[]
    readonly movedUids: readonly string[]
  }
  readonly sessionFilesAfter?: readonly {
    readonly id: string
    readonly name: string
    readonly format: string
    readonly version: number
    readonly sizeBytes?: number
    readonly content?: string
    readonly textPreview?: string
    readonly contentPreview?: string
  }[]
  readonly fileContents?: Readonly<Record<string, string>>
  readonly mainSessionNoticeTexts?: readonly string[]
  readonly mailNotices?: {
    readonly noticeCount: number
    readonly baselineNoticeCount: number
    readonly pushCount: number
    readonly classifierCallCount: number
    readonly noticeTexts: readonly string[]
    readonly pushTexts: readonly string[]
  }
  readonly driveTransportLog?: {
    readonly putCount: number
    readonly moveCount: number
    readonly putPaths: readonly string[]
    readonly movedPairs: readonly { readonly source: string; readonly target: string }[]
    readonly finalFiles: Readonly<Record<string, string>>
  }
  readonly weixinTransportLog?: {
    readonly outboundMessages: readonly {
      readonly toUserId: string
      readonly contextToken?: string
      readonly messageType: number
      readonly messageState: number
      readonly text: string
      readonly afterWebTurn: boolean
    }[]
    readonly typingStatuses: readonly number[]
    readonly approvalPushCodes: readonly string[]
    readonly deterministicExtraModelCalls: number
    readonly webTurnLeakCount: number
  }
  readonly todosAfter?: readonly {
    readonly id: string
    readonly title: string
    readonly notes: string
    readonly priority: string
    readonly status: string
    readonly dueDate: string | null
  }[]
  readonly ledgerAfter?: readonly {
    readonly id: string
    readonly kind: string
    readonly amountCents: number
    readonly category: string
    readonly entryDate: string
    readonly note: string
  }[]
  readonly clippingsAfter?: readonly {
    readonly id: string
    readonly kind: string
    readonly category: string
    readonly title: string
    readonly drivePath: string | null
    readonly imageDrivePath: string | null
  }[]
}

export interface EvalCaseResult {
  readonly caseId: string
  readonly title: string
  readonly suite: EvalSuiteKind
  readonly group: EvalGroup
  readonly tags: readonly string[]
  readonly providerId: string
  readonly modelId: string
  readonly finalReply: string
  readonly allReplies: readonly string[]
  readonly conversationTurns?: readonly ConversationTurnRecord[]
  readonly toolTraces: readonly ToolTraceEntry[]
  readonly outcome: EvalCaseOutcome
  readonly codeChecks: readonly CodeCheckResult[]
  readonly allCodeChecksPassed: boolean
  readonly rubric: readonly RubricCriterion[]
  readonly judgeContext?: EvalJudgeContextSpec
  readonly usage: EvalUsageSummary
  readonly error?: string
}

export interface EvalRunArtifact {
  readonly expectedCaseIds?: readonly string[]
  readonly codeRevision?: { gitCommit: string; dirty: boolean }
  readonly parentRunId?: string
  readonly runId: string
  readonly createdAt: string
  readonly mode: 'real' | 'stub'
  readonly providerId: string
  readonly modelId: string
  readonly excludedHeavy: boolean
  readonly results: readonly EvalCaseResult[]
  readonly experimentConfig?: {
    readonly tier?: 'fast' | 'standard' | 'full'
    readonly suiteTag?: string
    readonly materialRetentionTurns?: number
    readonly compactionSoftTokens?: number
    readonly runIndex?: number
    readonly totalRuns?: number
    readonly batchId?: string
  }
}

export interface RubricVerdictItem {
  readonly id: string
  readonly pass: boolean
  readonly evidence: string
  readonly reason: string
}

export interface CaseJudgeVerdict {
  readonly caseId: string
  readonly judgeModel: string
  readonly items: readonly RubricVerdictItem[]
  readonly allPassed: boolean
  readonly summary: string
}

export interface JudgeVerdictFile {
  readonly runId: string
  readonly judgedAt: string
  readonly judgeModel: string
  readonly verdicts: Readonly<Record<string, CaseJudgeVerdict>>
}
