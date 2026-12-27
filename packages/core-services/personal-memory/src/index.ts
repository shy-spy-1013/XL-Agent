import {
  buildProgressivePromptSection,
  recallForPrompt,
  recordKeywordRecallsOnly,
  type KeywordRecallCountResult,
  type ProgressivePromptInput,
  type ProgressivePromptResult,
  type RecallInput,
  type RecallResult,
} from './recall.ts'
import { PersonalMemoryExtractor } from './extractor.ts'
import {
  PersonalMemoryStore,
  type ListMemoryInput,
  type PersonalMemoryRow,
  type PersonalMemorySettings,
  type SaveMemoryInput,
  type SaveMemoryResult,
  type UpdateMemoryPatch,
  type RestoreMemoryResult,
} from './store.ts'
import {
  createPersonalMemoryToolHandlers,
  type MemoryToolCallbacks,
  type PersonalMemoryToolHandlers,
} from './tools.ts'


export interface PersonalMemoryServiceOptions {
  dbPath: string
  now?: () => number
  toolCallbacks?: MemoryToolCallbacks
  extractor?: PersonalMemoryExtractor
}

export class PersonalMemoryService {
  readonly store: PersonalMemoryStore
  readonly tools: PersonalMemoryToolHandlers
  private sharedExtractor: PersonalMemoryExtractor | undefined

  constructor(options: PersonalMemoryServiceOptions) {
    this.store = new PersonalMemoryStore({
      dbPath: options.dbPath,
      ...(options.now === undefined ? {} : { now: options.now }),
    })
    this.tools = createPersonalMemoryToolHandlers(this.store, options.toolCallbacks)
    this.sharedExtractor = options.extractor
  }

  get extractor(): PersonalMemoryExtractor | undefined {
    return this.sharedExtractor
  }

  attachExtractor(extractor: PersonalMemoryExtractor): PersonalMemoryExtractor {
    this.sharedExtractor = extractor
    return extractor
  }

  getMutationRevision(): number {
    return this.store.getMutationRevision()
  }

  save(input: SaveMemoryInput): SaveMemoryResult {
    return this.store.save(input)
  }

  update(id: string, patch: UpdateMemoryPatch): PersonalMemoryRow {
    return this.store.update(id, patch)
  }

  unpin(id: string): PersonalMemoryRow {
    return this.store.unpin(id)
  }

  purge(id: string): PersonalMemoryRow {
    return this.store.purge(id)
  }

  archive(id: string, restoreId?: string): PersonalMemoryRow {
    if (restoreId !== undefined && restoreId.trim().length > 0) {
      return this.store.archiveWithRestore(id, restoreId.trim()).archived
    }
    return this.store.archive(id)
  }

  /** 撤销「更新」：归档新条 + 同事务恢复被替代的旧条。 */
  archiveWithRestore(id: string, restoreId: string): { archived: PersonalMemoryRow; restored: RestoreMemoryResult } {
    return this.store.archiveWithRestore(id, restoreId)
  }

  restore(id: string): RestoreMemoryResult {
    return this.store.restore(id)
  }

  get(id: string): PersonalMemoryRow | undefined {
    return this.store.get(id)
  }

  list(input: ListMemoryInput = {}): PersonalMemoryRow[] {
    return this.store.list(input)
  }

  recallForPrompt(input: RecallInput): RecallResult {
    return recallForPrompt(this.store, input)
  }

  buildProgressivePromptSection(input: ProgressivePromptInput = {}): ProgressivePromptResult {
    return buildProgressivePromptSection(this.store, input)
  }

  recordKeywordRecallsOnly(input: {
    query: string
    workspaceId?: string | null
    sessionId?: string | null
    topicLimit?: number
    topicCharBudget?: number
  }): KeywordRecallCountResult {
    return recordKeywordRecallsOnly(this.store, input)
  }

  getSettings(): PersonalMemorySettings {
    return this.store.getSettings()
  }

  setAutoExtractEnabled(enabled: boolean): PersonalMemorySettings {
    return this.store.setAutoExtractEnabled(enabled)
  }

  mergedSourceCounts(): Map<string, number> {
    return this.store.mergedSourceCounts()
  }

  undoMerge(id: string): PersonalMemoryRow[] {
    return this.store.undoMerge(id)
  }

  listPendingPins(): PersonalMemoryRow[] {
    return this.store.listPendingPins()
  }

  releaseExpiredPins(): number {
    return this.store.releaseExpiredPins()
  }

  todayDate(): string {
    return this.store.todayDate()
  }

  exportMarkdown(): string {
    return this.store.exportMarkdown()
  }

  rebuildFts(): void {
    this.store.rebuildFts()
  }

  close(): void {
    this.store.close()
  }

  async shutdownAndClose(): Promise<void> {
    await this.sharedExtractor?.shutdown().catch(() => undefined)
    this.store.close()
  }
}

export * from './store.ts'
export * from './recall.ts'
export * from './tools.ts'
export * from './extractor.ts'
export * from './notice.ts'
export * from './calendar.ts'
export * from './safety.ts'
