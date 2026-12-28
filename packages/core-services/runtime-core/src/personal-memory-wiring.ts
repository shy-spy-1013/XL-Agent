import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, type Session } from '@deepseek-ai/dsh-session'
import type { TaskDomain } from '@personal/task-domain'
import type { GenerateOptions, StreamChunk } from './chat-contract.ts'
import { ledgerUsageOf } from './memory-model.ts'
import {
  buildPersonalMemoryNoticePayload,
  extractUserTurnsFromEvents,
  PERSONAL_MEMORY_NOTICE_RECORD_TYPE,
  PersonalMemoryExtractor,
  PersonalMemoryService,
  type ExtractorTurn,
  type PersonalMemoryModelRunner,
  type PersonalMemoryNoticeItem,
  type PersonalMemoryNoticeKind,
  type PersonalMemoryTurnSource,
} from '@personal/personal-memory'


export function personalMemoryDbPathFromContext(ctx: unknown): string {
  const persistence = (ctx as { sessionPersistence?: { store?: { dbPath?: unknown } } }).sessionPersistence
  const dbPath = persistence?.store?.dbPath
  if (typeof dbPath === 'string' && dbPath.length > 0 && dbPath !== ':memory:') {
    return join(dirname(dbPath), 'personal-memory.db')
  }
  return ':memory:'
}

export function searchProviderPathFromContext(ctx: unknown): string | null {
  const persistence = (ctx as { sessionPersistence?: { store?: { dbPath?: unknown } } }).sessionPersistence
  const dbPath = persistence?.store?.dbPath
  if (typeof dbPath === 'string' && dbPath.length > 0 && dbPath !== ':memory:') {
    return join(dirname(dbPath), 'search-provider.json')
  }
  return null
}

export function recordPersonalMemoryUsageToDomain(options: {
  domain: Pick<TaskDomain, 'recordMemoryCheckUsage'> | undefined
  providerId: string
  modelId: string
  usage: unknown
  sessionId?: string
}): void {
  try {
    options.domain?.recordMemoryCheckUsage({
      memoryCheckId: `mcheck:personal:${new Date().toISOString().slice(0, 10)}:${randomUUID()}`,
      ...(options.sessionId !== undefined && options.sessionId.length > 0 ? { sessionId: options.sessionId } : {}),
      providerId: options.providerId,
      modelId: options.modelId,
      usage: ledgerUsageOf(options.usage as Parameters<typeof ledgerUsageOf>[0]),
      costReporting: 'estimated',
      extras: { purpose: 'memory_extract', background: true },
    })
  } catch {
    // 用量入账失败不影响提炼结果；后台任务本身可丢失。
  }
}

/**
 * 把 dsh 的 `llm.stream` seam 收窄成提炼器需要的 `runModel({ system, user, maxTokens, timeoutMs })`。
 *
 * 只读取 text-delta 与 usage；`finish:error` 抛错（由提炼器静默吞掉，不影响主对话）。
 * `usage` 原样回传，由提炼器经 `onUsage` 交给入口记入全局预算（`recordMemoryCheckUsage`）。
 */
export function createPersonalMemoryModelRunner(options: {
  stream?: (input: GenerateOptions) => AsyncIterable<StreamChunk>
  provider: string
  model: string
  resolveTarget?: (sessionId?: string) => { provider: string; model: string }
  /**
   * 异常收尾时的用量兜底：模型流已经发过 `usage`、随后却 `finish(error)` / 抛错时，
   * 这条调用**确实发生了**，账不能丢。成功路径不在这里记账（由提炼器的 `onUsage` 统一入账，
   * 避免同一次调用被记两遍）。
   */
  onUsage?: (usage: unknown, meta?: { readonly sessionId?: string; readonly providerId?: string; readonly modelId?: string }) => void
}): PersonalMemoryModelRunner | undefined {
  const stream = options.stream
  if (stream === undefined) return undefined
  return async ({ system, user, maxTokens, timeoutMs, signal, sessionId }) => {
    signal.throwIfAborted()
    const target = options.resolveTarget?.(sessionId) ?? { provider: options.provider, model: options.model }
    // The target resolver is supplied by the host and can synchronously cancel the request.
    signal.throwIfAborted()
    const controller = new AbortController()
    const abort = (): void => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    let completed = false
    let usage: unknown
    try {
      let text = ''
      const iterator = stream({
        provider: target.provider,
        model: target.model,
        messages: [createUserMessage({ content: [{ type: 'text', text: user }], source: { kind: 'user' } })],
        system,
        maxTokens,
        signal: controller.signal,
      })
      for await (const chunk of iterator) {
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'usage') usage = chunk.usage
        else if (chunk.type === 'finish' && chunk.reason.kind === 'error') {
          throw new Error(String(chunk.reason.failure.message ?? 'model_error'))
        }
      }
      completed = true
      return usage === undefined ? text : { text, usage }
    } finally {
      /**
       * 异常收尾（finish error / 上游抛错 / 中止）：已收到的 usage 在 finally 里兜底回传，
       * 绝不因为「这次调用失败了」就把已经烧掉的 token 从账本里抹掉。
       */
      if (!completed && usage !== undefined) {
        try {
          options.onUsage?.(usage, {
            ...(sessionId === undefined ? {} : { sessionId }),
            providerId: target.provider,
            modelId: target.model,
          })
        } catch {
          // 记账失败不影响主链；后台提炼本身可丢失。
        }
      }
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
    }
  }
}

export function emitPersonalMemoryNoticeToSession(
  session: Session | undefined,
  kind: PersonalMemoryNoticeKind,
  items: readonly PersonalMemoryNoticeItem[],
  turnSource: PersonalMemoryTurnSource = 'current',
  now: number = Date.now(),
): void {
  if (session === undefined || items.length === 0) return
  try {
    appendPluginRecord(
      session,
      PERSONAL_MEMORY_NOTICE_RECORD_TYPE,
      buildPersonalMemoryNoticePayload({
        events: session.ownEvents(),
        kind,
        items,
        turnSource,
        now,
      }),
    )
  } catch {
    // 轻反馈写失败不影响主对话（召回 / 保存事实已生效）。
  }
}

/** 从会话日志抽取最近直接用户发言（后台记忆提炼共用）。 */
export function extractUserTurnsFromSession(session: Session | undefined): ExtractorTurn[] {
  if (session === undefined) return []
  return extractUserTurnsFromEvents(session.ownEvents())
}

export function createSharedPersonalMemoryService(options: {
  dbPath: string
  runModel?: PersonalMemoryModelRunner
  budgetCheck?: () => boolean
  extractThreshold?: number
  onUsage?: (usage: unknown, meta?: { readonly sessionId?: string }) => void
  sessionOf?: (sessionId: string) => Session | undefined
  now?: () => number
}): PersonalMemoryService {
  const now = options.now ?? (() => Date.now())
  const service = new PersonalMemoryService({ dbPath: options.dbPath, now })
  const extractor = new PersonalMemoryExtractor(service.store, {
    ...(options.runModel === undefined ? {} : { runModel: options.runModel }),
    ...(options.budgetCheck === undefined ? {} : { budgetCheck: options.budgetCheck }),
    ...(options.extractThreshold === undefined ? {} : { threshold: options.extractThreshold }),
    ...(options.onUsage === undefined ? {} : { onUsage: options.onUsage }),
    now,
    onAutoSaved: (items) => {
      const sessionId = items[0]?.memory.sourceSessionId
      if (typeof sessionId !== 'string' || sessionId.length === 0) return
      const session = options.sessionOf?.(sessionId)
      if (session === undefined) return
      for (const kind of ['added', 'updated'] as const) {
        const group = items.filter((entry) => entry.kind === kind)
        if (group.length === 0) continue
        emitPersonalMemoryNoticeToSession(
          session,
          kind === 'updated' ? 'updated' : 'saved',
          group.map((entry) => ({ ...entry.item, replacesId: entry.memory.replacesId })),
          { userSeq: group[0]?.memory.sourceTurn ?? null },
          now(),
        )
      }
    },
  })
  service.attachExtractor(extractor)
  return service
}
