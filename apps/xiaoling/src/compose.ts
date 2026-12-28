import { AssistantWatchesService, watchPlan } from '../../../packages/core-services/assistant-watches/src/index.ts'
import { AssistantSttService, resolveSharedSttFallback } from '../../../packages/core-services/assistant-stt/src/index.ts'
import { AssistantSkillsService, ASSISTANT_SKILL_NOTICE_RECORD_TYPE, skillNotice, parseSkillWorkerResult,
  type SkillRecordedWrite, type SkillNoticePayload, type PersonalSkillView, type PersonalSkillInput } from '@personal/assistant-skills'
import { AssistantCalendarService } from '@personal/assistant-calendar'
import { collectBriefingData, emptyMorningGreeting, finishBriefing, isBriefing } from './briefing.ts'
import { ShareCapture } from './capture.ts'
import type { SearchInput } from '../../../packages/core-services/event-bus/src/assistant-search.ts'
import { assistantSearch } from './search.ts'
import { chmodSync, constants, createReadStream, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { SessionInboxSubmitInput } from '@personal/runtime-core/session-inbox'
import { AssistantBrowserService, type AssistantBrowserServiceOptions } from '../../../packages/core-services/assistant-browser/src/index.ts'
import { AssistantDailyService, parseAmountToCents, formatYuanFromCents } from '../../../packages/core-services/assistant-daily/src/index.ts'
import { AssistantClippingsService, type SessionImage } from '../../../packages/core-services/assistant-clippings/src/index.ts'
import { AssistantChannelsService, type WeixinClientOptions } from '../../../packages/core-services/assistant-channels/src/index.ts'
import { sessionFileUrl } from '../../../packages/core-services/session-files/src/contract.ts'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createUserMessage, isAgentLoopRequest, type ImageBlock, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { formatWeixinReplyWithReaction } from '../../../packages/bundles/assistant/src/reaction.ts'
import { appendPluginRecord, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { launchComposition, type CompositionLayer } from '@personal/runtime-core/launch'
import { xiaolingLayers, xiaolingRequiredServices } from '@personal/runtime-core/xiaoling-layers'
import { WEB_BASE_URL, WEB_DEFAULT_SESSION_ID } from '@personal/runtime-core/web-layers'
import { createSharedPersonalMemoryService } from '@personal/runtime-core/personal-memory-wiring'
import { SessionId } from '@personal/runtime-core/chat-contract'
import type { PiAiProviderRoute } from '@personal/runtime-core/model-llm-routes'
import type { AssistantBundleService } from '../../../packages/bundles/assistant/src/index.ts'
import { FRIEND_MODE_ENV } from '../../../packages/core-services/friend-mode/src/contract.ts'
import { ASSISTANT_SCHEDULE_NOTICE_RECORD_TYPE, AssistantScheduleService } from '../../../packages/core-services/assistant-schedule/src/index.ts'
import {
  AssistantNotificationsService,
  buildBgTaskEventKey,
  buildScheduleFireEventKey,
  type PushSender,
} from '../../../packages/core-services/assistant-notifications/src/index.ts'
import {
  ASSISTANT_APPROVAL_RECORD_TYPE, MAIL_NOTICE_RECORD_TYPE, type MailClassifier,
  AssistantConnectorsService, ConnectorSecretVault, assertSafeExternalHost, MAX_DRIVE_BYTES,
  type ApprovalTicketView,
  type CloudDriveTransport, type EmailTransport,
} from '../../../packages/core-services/assistant-connectors/src/index.ts'
import {
  ASSISTANT_TASK_NOTICE_RECORD_TYPE,
  ASSISTANT_TASK_SOURCE_SESSION_SETTING_KEY,
  ASSISTANT_TASK_WORKER_SETTING_KEY,
  AssistantTasksService,
  type AssistantTaskSource,
  type AssistantTasksServiceOptions,
  type BackgroundTaskWorkerContext, type BeforeStartGateResult,
} from '../../../packages/core-services/assistant-tasks/src/index.ts'
import { buildUploadedFilesContextBlock, probeRasterImageHeader, runParseInWorker, type DocumentReaderService } from '../../../packages/core-services/document-reader/src/index.ts'
import { sessionDisplayTitleOf } from '../../../packages/core-services/event-bus/src/session-service.ts'
import { SESSION_SETTING_KEYS } from '../../../packages/core-services/event-bus/src/session-contract.ts'
import {
  getAssistantSchedule,
  listAssistantSchedules,
  setSessionSettingRecord,
  updateAssistantSchedule,
  withAssistantScheduleTransaction,
  type EngineStore,
} from '../../../packages/core-services/persistence/src/index.ts'
import type { PersonalMemoryModelRunner } from '../../../packages/core-services/personal-memory/src/index.ts'
import { SessionFilesService, currentTurnOfEvents, SESSION_FILE_NOTICE_RECORD_TYPE, isSessionFileFormat } from '../../../packages/core-services/session-files/src/index.ts'
import { TaskDomain } from '../../../packages/core-services/task-domain/src/index.ts'
import type { SearchProviderStoreOptions } from '../../../packages/core-services/web-search-provider/src/index.ts'
import { buildWorkerBaggage } from './baggage.ts'
import { XiaolingRuntime, type XiaolingRuntimeOptions } from './runtime.ts'

declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    [MAIL_NOTICE_RECORD_TYPE]: { eventKey: string; text: string }
  }
}

export interface XiaolingComposeOptions {
  watchNow?: () => number
  browser?: AssistantBrowserServiceOptions | false
  /** 晓灵自己的数据目录（会话库、记忆库、附件、生成文件都在这里）。测试一律传临时目录。 */
  home: string
  host?: string
  port?: number
  trustedHosts?: readonly string[]
  providerRoutes?: Readonly<Record<string, PiAiProviderRoute>>
  /** 后台整理记忆用的模型调用（测试可注入；缺省由记忆装配按会话模型取）。 */
  memoryRunModel?: PersonalMemoryModelRunner
  memoryExtractThreshold?: number
  /** 后台记忆库虚拟时钟（评测沙盒用；缺省系统时间）。 */
  memoryNow?: () => number
  /** 后台记忆提炼预算闸门（缺省按 domain 预算裁决）。 */
  memoryBudgetCheck?: () => boolean
  /** 上下文静默压缩预算闸门（缺省按 domain 预算裁决）。 */
  compactionBudgetCheck?: () => boolean
  /** 终端日志根目录（评测/测试隔离目录用）。 */
  terminalLogRoot?: string
  /** spill 根目录（缺省 `join(home, 'spill')`）。 */
  spillRoot?: string
  /** 生成物与压缩产物根目录（缺省 `join(home, 'artifacts')`）。 */
  artifactsDir?: string
  /** 附件根目录（缺省 `home`）。 */
  attachmentHome?: string
  /** 额外的组合层（例如登录层 / 前端静态层），由入口按环境决定。 */
  extraLayers?: readonly CompositionLayer[]
  memoryOnUsage?: Parameters<typeof createSharedPersonalMemoryService>[0]['onUsage']
  /** 部署默认模型（缺省 = agent-default-model 行的当前选择）。 */
  defaultModel?: () => { provider: string; model: string }
  modelProvidersPath?: string
  searchProvider?: Omit<SearchProviderStoreOptions, 'filePath'> & { fetchImpl?: typeof fetch; timeoutMs?: number }
  friendMode?: boolean
  failoverDelayMs?: number
  reserveOwnerFallbackTurn?: () => boolean
  channels?: WeixinClientOptions & {
    publicBaseUrl?: string
    now?: () => number
    deferStart?: boolean
    beforeInput?: (info: { sessionId: string }) => { ok: true; release?: () => void } | { ok: false; message: string }
  }
  reactionClassifier?: XiaolingRuntimeOptions['reactionClassifier']
  visionProxy?: XiaolingRuntimeOptions['visionProxy']
  documentReader?: DocumentReaderService
  /** 组合建好后用附件存储构造文档读取服务（网页入口用；测试可直接传 documentReader）。 */
  documentReaderFactory?: (attachments: NonNullable<ConstructorParameters<typeof DocumentReaderService>[0]>['attachments']) => DocumentReaderService
  /** 定时任务服务的入口回调（新建结果对话、投递 AI 任务、报错）。 */
  schedule?: Omit<ConstructorParameters<typeof AssistantScheduleService>[0], 'store'>
  /** 阶段 1a/2：后台长任务配置（dbPath 缺省 `join(home, 'assistant-tasks.db')`）。 */
  backgroundTasks?: {
    dbPath?: string
    now?: () => number
    researchBudget?: AssistantTasksServiceOptions['researchBudget']
    maxSteps?: number
    maxConcurrency?: number
    timeoutMs?: number
    beforeStart?: (input: { sourceSessionId: string; title: string; source?: AssistantTaskSource }) => BeforeStartGateResult
    onError?: (error: unknown) => void
  }
  /** 步骤 2：前台主对话单步模型响硬超时（毫秒；默认 90_000；传 0 关闭）。 */
  foregroundStepTimeoutMs?: number
  /** 步骤 3：统一确定性通知层与 Web Push 配置（dbPath 缺省 `join(home, 'assistant-notifications.db')`）。 */
  notifications?: {
    dbPath?: string
    vapidPath?: string
    escalationDelayMs?: number
    vapidSubject?: string
    now?: () => number
    pushSender?: PushSender
    onError?: (error: unknown) => void
  }
  /** 外部账户、审批与凭证默认保存在当前进程的独立 home。 */
  connectors?: {
    connectorsDbPath?: string
    approvalsDbPath?: string
    secretsPath?: string
    allowTestHosts?: boolean
    driveTransport?: CloudDriveTransport
    emailTransport?: EmailTransport
    mailPollIntervalMs?: number
    mailClassifier?: MailClassifier
    mailClassifierTimeoutMs?: number
    now?: () => number
    approvalTtlMs?: number
    taskApprovalTtlMs?: number
    expirySweepIntervalMs?: number
    onError?: (error: unknown) => void
  }
  /** 透传给晓灵 Bundle 的其它配置（测试注入 fetch / lookup 等）。 */
  assistantConfig?: Parameters<AssistantBundleService['configure']>[0]
  defaultSessionId?: () => string
}

export interface XiaolingApp {
  readonly ctx: unknown
  readonly store: EngineStore
  readonly domain: TaskDomain
  readonly assistant: AssistantBundleService
  readonly bus: XiaolingBus
  readonly runtime: XiaolingRuntime
  readonly personalMemory: ReturnType<typeof createSharedPersonalMemoryService>
  readonly assistantSkills: AssistantSkillsService
  readonly assistantCalendar: AssistantCalendarService
  readonly assistantSchedule: AssistantScheduleService
  readonly assistantTasks: AssistantTasksService
  readonly assistantNotifications: AssistantNotificationsService
  readonly assistantChannels: AssistantChannelsService
  readonly assistantBrowser?: AssistantBrowserService
  readonly assistantWatches: AssistantWatchesService
  readonly assistantStt: AssistantSttService
  readonly shareCapture: ShareCapture
  readonly assistantDaily: AssistantDailyService
  readonly assistantClippings: AssistantClippingsService
  readonly assistantConnectors: AssistantConnectorsService
  appendApprovalCardToSession(sessionId: string, ticket: ApprovalTicketView): boolean
  readSessionImage(sessionId: string, attachmentId: string): Promise<SessionImage | undefined>
  readonly sessionFiles: SessionFilesService
  dispose(): Promise<void>
}

interface XiaolingBus {
  setTaskRuntime(runtime: unknown): void
  setPersonalMemory?(service: unknown): void
  setDocumentReader?(service: unknown): void
  setSessionArchiveGuards?(guards: { inboxBusy(sessionId: string): boolean; persistenceBusy(sessionId: string): boolean }): void
  ensureLiveSession?(sessionId: string): Promise<boolean>
  publishNotificationChanged?(eventKey: string, state?: 'GENERATED' | 'DELIVERED' | 'FAILED'): void
  sessionCreate(title?: string, options?: { origin?: 'assistant' }): Promise<{ sessionId: string }>
  command(command: Record<string, unknown>): Promise<{ accepted: boolean }>
}

function extractWorkerAssistantText(events: readonly { type: string; data?: unknown }[]): { text: string; turnError: string | null; modelInvoked: boolean } {
  let lastText = ''
  let turnError: string | null = null
  let modelInvoked = false
  for (const event of events) {
    if (event.type === 'assistant/message') {
      modelInvoked = true
      // 工具调用前的进度旁白不能在最后一步为空时冒充交付物。
      lastText = ''
      const content = (event.data as { message?: { content?: unknown } } | null)?.message?.content
      if (Array.isArray(content) && !content.some(block => block?.type === 'tool-call')) {
        const joined = content
          .filter((b): b is { type: 'text'; text: string } => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
          .map((b) => b.text)
          .join('\n')
          .trim()
        if (joined.length > 0) lastText = joined
      }
    } else if (event.type === 'turn/end') {
      const reason = (event.data as { reason?: { kind?: unknown; error?: unknown } } | null)?.reason
      if (reason?.kind === 'error') {
        const err = reason.error
        const code = typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code.trim() : ''
        const msg = err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && typeof (err as { message?: unknown }).message === 'string'
            ? (err as { message: string }).message
            : typeof err === 'string'
              ? err
              : '后台执行出现异常'
        turnError = code.length > 0 && !msg.includes(code) ? `${code} · ${msg}` : msg
      }
    }
  }
  return { text: lastText, turnError, modelInvoked }
}

import { ensureXiaolingMainSession } from './single-stream.ts'
function wrapStreamWithInactivityTimeout(
  source: AsyncIterable<StreamChunk>,
  timeoutMs: number,
): AsyncIterable<StreamChunk> {
  return {
    [Symbol.asyncIterator]: () => {
      const iterator = source[Symbol.asyncIterator]()
      return {
        async next() {
          let timer: NodeJS.Timeout | undefined
          try {
            return await Promise.race([
              iterator.next(),
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                  void iterator.return?.().catch(() => undefined)
                  reject(
                    Object.assign(new Error('模型长时间未响应，已自动释放队列，请稍后重试。'), {
                      code: 'FOREGROUND_STEP_TIMEOUT',
                    }),
                  )
                }, timeoutMs)
                timer.unref?.()
              }),
            ])
          } finally {
            if (timer !== undefined) clearTimeout(timer)
          }
        },
        return(value?: unknown) {
          return iterator.return ? iterator.return(value) : Promise.resolve({ done: true as const, value })
        },
        throw(err?: unknown) {
          return iterator.throw ? iterator.throw(err) : Promise.reject(err)
        },
      }
    },
  }
}

export { ensureXiaolingMainSession } from './single-stream.ts'

export const WORKBENCH_ONLY_ROWS: ReadonlySet<string> = new Set(['node-mesh', 'mcp-bridge', 'ptc-runtime-python'])

export function withoutRows(layers: readonly CompositionLayer[], ids: ReadonlySet<string>): CompositionLayer[] {
  return layers.map((layer) => ({
    ...layer,
    patches: layer.patches.map((patch) => (
      'insert' in patch && Array.isArray(patch.insert)
        ? { ...patch, insert: patch.insert.filter((row: { id?: string }) => row.id === undefined || !ids.has(row.id)) }
        : patch
    )),
  })) as CompositionLayer[]
}

export { xiaolingRequiredServices }

export function accountVaultKey(home: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const dir = lstatSync(home)
  if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error('账号目录异常，拒绝软链')
  if ((dir.mode & 0o777) !== 0o700) chmodSync(home, 0o700)
  if (process.env.XIAOLING_CONNECTOR_VAULT_KEY) return process.env.XIAOLING_CONNECTOR_VAULT_KEY
  const path = join(home, '.vault-master.key')
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    try {
      writeFileSync(path, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600, flush: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 64 || (stat.mode & 0o077)) throw new Error('凭证主密钥文件或权限异常')
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const actual = fstatSync(fd)
    if (actual.ino !== stat.ino || actual.dev !== stat.dev) throw new Error('凭证主密钥文件发生变化')
    const key = readFileSync(fd, 'utf8')
    if (!/^[a-f0-9]{64}$/iu.test(key)) throw new Error('凭证主密钥格式错误')
    return key
  } finally { closeSync(fd) }
}

export async function composeXiaoling(options: XiaolingComposeOptions): Promise<XiaolingApp> {
  const isFriendMode = options.friendMode === true || process.env[FRIEND_MODE_ENV] === '1'
  const home = options.home
  const masterKey = accountVaultKey(home)
  const artifactsDir = options.artifactsDir ?? join(home, 'artifacts')
  const spillRoot = options.spillRoot ?? join(home, 'spill')
  const attachmentHome = options.attachmentHome ?? home
  const layers = [
    ...xiaolingLayers({
      credentialsPath: join(home, 'credentials.yaml'),
      ...(options.host === undefined ? {} : { host: options.host }),
      port: options.port ?? 0,
      ...(options.trustedHosts === undefined ? {} : { trustedHosts: options.trustedHosts }),
      ...(options.providerRoutes === undefined ? {} : { providerRoutes: options.providerRoutes }),
      ...(options.terminalLogRoot === undefined ? {} : { terminalLogRoot: options.terminalLogRoot }),
      persistence: {
        dbPath: join(home, 'engine.db'),
        artifactsDir,
        spillRoot,
        attachmentHome,
      },
    }),
    ...withoutRows(options.extraLayers ?? [], new Set([...WORKBENCH_ONLY_ROWS, 'obsidian-vault'])),
  ]

  const launched = await launchComposition({
    binName: 'xiaoling',
    layers,
    requiredServices: xiaolingRequiredServices(),
    bareModuleBaseUrl: WEB_BASE_URL,
  })
  const ctx = launched.ctx as unknown as {
    sessionPersistence?: { store?: EngineStore }
    assistant?: AssistantBundleService
    eventBus: XiaolingBus
    sessionInbox?: {
      submit(input: SessionInboxSubmitInput & { originDeviceId: string; originChannel: 'weixin' }): unknown
      attachRuntime(runtime: unknown): void
      list?(input: { sessionId: string; limit?: number; pendingOnly?: boolean }): { pending: unknown[] }
    }
    agentDefaultModel?: { currentSelection?: () => { provider: string; model: string } }
    agents?: { get(id: ReturnType<typeof SessionId>): { session?: unknown } | undefined }
  }
  const store = ctx.sessionPersistence?.store
  if (store === undefined) throw new Error('晓灵组合缺少会话持久化（sessionPersistence.store）')
  // 步骤 1：历史多会话启动期收敛为「唯一连续主对话 + 其余老会话只读往期聊天」（不删任何历史数据）。
  const { mainSessionId } = ensureXiaolingMainSession(store)
  const assistant = ctx.assistant
  if (assistant === undefined) throw new Error('晓灵组合缺少晓灵 Bundle（ctx.assistant）')

  // 用量账本与护栏配置沿用同一张表结构（usage_ledger / guardrail_configs），库是晓灵自己的。
  const domain = new TaskDomain(store, { workspaceRoot: join(home, 'workspace') })
  const defaultModelSeam = ctx.agentDefaultModel
  const attachments = (launched.ctx as { attachments?: unknown }).attachments
  const documentReader = options.documentReader
    ?? (options.documentReaderFactory !== undefined && attachments !== undefined
      ? options.documentReaderFactory(attachments as never)
      : undefined)
  const runtime = new XiaolingRuntime({
    ctx: launched.ctx,
    store,
    domain,
    defaultModel: options.defaultModel ?? (() => {
      const current = defaultModelSeam?.currentSelection?.()
      return current === undefined ? { provider: 'deepseek', model: 'deepseek-flash' } : { provider: current.provider, model: current.model }
    }),
    modelProvidersPath: options.modelProvidersPath ?? join(home, 'providers.json'),
    searchProvider: { filePath: join(home, 'search-provider.json'), ...(options.searchProvider ?? {}) },
    reactionClassifier: options.reactionClassifier,
    visionCacheDir: join(attachmentHome, 'attachments', 'v1', 'parsed-cache'),
    friendMode: isFriendMode,
    failoverDelayMs: options.failoverDelayMs,
    reserveOwnerFallbackTurn: options.reserveOwnerFallbackTurn,
    mainSessionId: options.defaultSessionId,
    ...(options.visionProxy === undefined ? {} : { visionProxy: options.visionProxy }),
  })
  runtime.attach()

  const personalMemory = createSharedPersonalMemoryService({
    dbPath: join(home, 'personal-memory.db'),
    budgetCheck: options.memoryBudgetCheck ?? (() => !domain.watchdogBudgetVerdict().exceeded),
    ...(options.memoryNow === undefined ? {} : { now: options.memoryNow }),
    ...(options.memoryRunModel === undefined ? {} : { runModel: options.memoryRunModel }),
    ...(options.memoryExtractThreshold === undefined ? {} : { extractThreshold: options.memoryExtractThreshold }),
    ...(options.memoryOnUsage === undefined ? {} : { onUsage: options.memoryOnUsage }),
    sessionOf: ((sid: string) => ctx.agents?.get(SessionId(sid))?.session) as NonNullable<Parameters<typeof createSharedPersonalMemoryService>[0]['sessionOf']>,
  })

  const bus = ctx.eventBus
  const latestHumanOriginBySession = new Map<string, { deviceId: string; channel: string }>()
  const scheduleOpts = options.schedule ?? {}
  let assistantNotificationsRef: AssistantNotificationsService | undefined
  let assistantConnectorsRef: AssistantConnectorsService | undefined
  let assistantCalendarRef: AssistantCalendarService | undefined
  const assistantSchedule = new AssistantScheduleService({
    store,
    ...scheduleOpts,
    inspectDispatch: inputId => {
      const run = assistantSkills.findByFireId(inputId)
      if (!run) return scheduleOpts.inspectDispatch?.(inputId) ?? { state: 'missing' }
      if (run.status === 'running') return { state: 'unknown' }
      return { state: run.status === 'failed' || run.status === 'skipped' ? run.status : 'completed', taskId: run.id, detail: run.summary }
    },
    deliverAiTask: async input => {
      const skill = input.scheduleId && assistantSkills.findByScheduleId(input.scheduleId)
      if (skill) {
        const run = await assistantSkills.runNow(skill.id,'schedule',input.inputId)
        if (run.status === 'failed') throw new Error(run.summary)
        return { status: run.status === 'skipped' ? 'skipped' : 'completed', detail: run.summary }
      }
      if (!scheduleOpts.deliverAiTask) throw new Error('当前环境不能执行 AI 任务')
      return scheduleOpts.deliverAiTask(input)
    },
    onRemoved: (id) => {
      assistantCalendarRef?.unlinkSchedule(id)
      assistantSkills.unlinkSchedule(id)
      scheduleOpts.onRemoved?.(id)
    },
    onFired: (info) => {
      scheduleOpts.onFired?.(info)
      if (info.schedule.kind === 'reminder' && assistantNotificationsRef !== undefined) {
        void assistantNotificationsRef.emit({
          // 首次通知继续沿用已上线的 schedule-fire 键，稍后提醒按次数独立去重。
          eventKey: info.fire.snoozeCount > 0
            ? `schedule_fire:${info.fire.id}:snooze:${info.fire.snoozeCount}`
            : buildScheduleFireEventKey(info.fire.id),
          pushEnabled: info.schedule.push,
          kind: 'schedule_reminder',
          sourceId: info.fire.id,
          title: info.schedule.title,
          body: info.schedule.body.trim().length > 0 ? info.schedule.body : info.schedule.title,
          targetSessionId: info.schedule.sourceSessionId,
          originDeviceId: null,
          originChannel: null,
        })
      }
    },
  })
  const sessionFiles = new SessionFilesService({ store })

  type WorkerHandle = {
    agent: {
      id: unknown
      session: Session
      cancel(cause: { kind: 'user' }): void
      followup(msg: unknown): void
      steer?(msg: unknown): void
      whenIdle(): Promise<void>
    }
    dispose(): Promise<void>
  }
  const launchedCtxAny = launched.ctx as unknown as {
    on?(event: string, handler: (...args: never[]) => unknown): () => void
    sessions?: { get?(id: string): Session | undefined }
    agents?: {
      get(id: ReturnType<typeof SessionId>): { session?: unknown } | undefined
      create?(input: { sessionId: ReturnType<typeof SessionId>; agentOptions: Record<string, unknown> }): Promise<WorkerHandle>
    }
  }

  // 步骤 2（D2 遵循 B1 + 主对话单步硬超时）：追踪前台在途会话以暂存/冲刷后台完结卡。
  const foregroundBusySessions = new Set<string>()
  const foregroundTimeoutMs = options.foregroundStepTimeoutMs === undefined
    ? 90_000
    : Math.max(0, Math.trunc(options.foregroundStepTimeoutMs))
  const offForegroundTimeout = foregroundTimeoutMs > 0
    ? launchedCtxAny.on?.('llm/stream', ((streamOpts: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => {
        if (!isAgentLoopRequest(streamOpts) || streamOpts.purpose !== undefined) {
          return next()
        }
        const sid = streamOpts.sessionId === undefined ? '' : String(streamOpts.sessionId)
        if (sid.length === 0 || assistant.isBackgroundTaskWorker(sid)) {
          return next()
        }
        return wrapStreamWithInactivityTimeout(next(), foregroundTimeoutMs)
      }) as never)
    : undefined

  // 流程卡复用隔离会话、预算与模型执行，结果由流程卡服务收口，避免产生普通任务的进度卡和重复通知。
  const executeWorker = async (workerCtx: BackgroundTaskWorkerContext, skill?: PersonalSkillView,
    onLocalWrite?: (write: Omit<SkillRecordedWrite, 'writeId'>) => void) => {
    const selection = runtime.currentModelSelection(workerCtx.sourceSessionId)
    const effective = runtime.effectiveSessionModel(workerCtx.sourceSessionId)
    workerCtx.setModelLabel(effective.model)
    const sourceMessages = () => (
      (launchedCtxAny.agents?.get(SessionId(workerCtx.sourceSessionId))?.session as Session | undefined)?.ownEvents()
      ?? store.readMessageEvents(workerCtx.sourceSessionId)
    )
    // read_attachment 只从用户消息提取附件，调用时重读，包含派发之后的新上传。
    const getSourceSessionEvents = () => {
      const messages: { type: string; data?: unknown }[] = []
      for (const event of sourceMessages()) {
        if (event.type === 'user/message') messages.push(event)
      }
      return messages
    }
    const briefing = !skill && workerCtx.source === 'schedule' && isBriefing(workerCtx.goal)
    const now = assistantSchedule.now()
    const briefingData = briefing ? await collectBriefingData({
      assistant, assistantDaily, assistantWatches, assistantCalendar, assistantSchedule, assistantConnectors, store, personalMemory,
    }, workerCtx.sourceSessionId, workerCtx.goal, now, {
      signal: workerCtx.signal, sourceEvents: sourceMessages(),
      classifyMail: isFriendMode ? undefined : connOpts?.mailClassifier ?? ((data, signal) => runtime.classifyMail(data, signal)),
    }) : undefined
    workerCtx.signal.throwIfAborted()
    if (briefingData && !briefingData.hasMaterial) {
      return { text: emptyMorningGreeting(now), modelLabel: effective.model, modelInvoked: false }
    }
    if (launchedCtxAny.agents?.create === undefined) {
      throw new Error('agents.create 不可用，无法启动后台任务')
    }
    setSessionSettingRecord(store, {
      sessionId: workerCtx.workerSessionId,
      key: ASSISTANT_TASK_WORKER_SETTING_KEY,
      value: workerCtx.taskId,
    })
    setSessionSettingRecord(store, {
      sessionId: workerCtx.workerSessionId,
      key: ASSISTANT_TASK_SOURCE_SESSION_SETTING_KEY,
      value: workerCtx.sourceSessionId,
    })
    const episodeList = skill || briefing ? [] : (() => {
      try {
        return assistant.getEpisodeStore().listBySession(workerCtx.sourceSessionId)
      } catch {
        return []
      }
    })()
    const baggageSection = skill || briefing ? '' : buildWorkerBaggage({
      sourceEvents: sourceMessages(),
      episodes: episodeList,
      title: workerCtx.title,
      goal: workerCtx.goal,
      requestedEpisodeId: workerCtx.episodeId,
    })
    const readOnly = workerCtx.readOnlyFinish || briefing
    assistant.registerBackgroundTaskWorker(workerCtx.workerSessionId, {
      ...(skill ? { skillWorker: skill, skillMail: skill.triggerMode === 'mail', allowSkillLocalWrites: true, onLocalWrite } : {}),
      briefing,
      taskId: workerCtx.taskId,
      research: workerCtx.research,
      attempt: workerCtx.attempt,
      readOnlyFinish: readOnly,
      signal: workerCtx.signal,
      sourceSessionId: workerCtx.sourceSessionId,
      getSourceSessionEvents,
      ...(baggageSection.length > 0 ? { baggageSection } : {}),
      goal: briefing ? '今日晨报。只读汇总。' : workerCtx.goal,
      maxSteps: workerCtx.maxSteps,
      onProgress: (info) => workerCtx.onProgress(info),
      onFileCreated: file => {
        // 后台任务的文件也登记在主对话下，不得夹在并发的微信前台回复中。
        activeWeixinTurns.get(workerCtx.sourceSessionId)?.before.add(file.id)
        workerCtx.onFileCreated(file)
      },
    })
    // 登记必须先于会话创建。创建可能失败或比取消、超时更晚返回。
    let acquired: WorkerHandle | undefined
    let offWorkerModel: (() => void) | undefined
    let offAgentError: (() => void) | undefined
    let unregistering: Promise<void> | undefined
    const cleanupError = (error: unknown): void => {
      // 清理和诊断错误不得覆盖任务结果，也不得改变已发生的费用归属。
      try {
        void Promise.resolve(options.backgroundTasks?.onError?.(error)).catch(() => {})
      } catch { /* 诊断回调可能同步抛错 */ }
    }
    const unregister = () => {
      unregistering ??= assistant.unregisterBackgroundTaskWorker(workerCtx.workerSessionId).catch(cleanupError)
      return unregistering
    }
    const onAbort = (): void => {
      if (!acquired) {
        void unregister()
        return
      }
      try {
        acquired.agent.cancel({ kind: 'user' })
      } catch (error) {
        cleanupError(error)
      }
    }
    workerCtx.signal.addEventListener('abort', onAbort, { once: true })

    try {
      workerCtx.signal.throwIfAborted()
      const handle = await launchedCtxAny.agents.create({
        sessionId: SessionId(workerCtx.workerSessionId),
        agentOptions: {
          provider: effective.provider,
          model: effective.model,
          ...(selection?.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
        },
      })
      acquired = handle
      workerCtx.signal.throwIfAborted()
      offWorkerModel = launchedCtxAny.on?.('llm/stream', ((streamOpts: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => {
        if (String(streamOpts?.sessionId ?? '') === workerCtx.workerSessionId) {
          workerCtx.onModelInvoked()
        }
        return next()
      }) as never)
      workerCtx.registerSteer((instruction) => {
        if (typeof handle.agent.steer !== 'function') return false
        try {
          handle.agent.steer(createUserMessage({
            content: [{ type: 'text', text: `【用户运行中方向调整（请保留已查资料并立即按此补充或调整方向）】\n${instruction}` }],
            source: { kind: 'user' },
          }))
          return true
        } catch {
          return false
        }
      })
      let agentError: string | null = null
      offAgentError = launchedCtxAny.on?.('agent/error', ((payload: { agent?: { id: unknown }; failure?: unknown; error?: unknown }) => {
        if (String(payload?.agent?.id) !== workerCtx.workerSessionId) return
        const err = payload.failure ?? payload.error
        const code = typeof (err as { code?: unknown } | null)?.code === 'string' ? (err as { code: string }).code.trim() : ''
        const msg = err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && typeof (err as { message?: unknown }).message === 'string'
            ? (err as { message: string }).message
            : String(err ?? '模型执行失败')
        agentError = code.length > 0 && !msg.includes(code) ? `${code} · ${msg}` : msg
      }) as never)
      workerCtx.signal.throwIfAborted()
      handle.agent.followup(createUserMessage({
        content: [{ type: 'text', text: briefingData?.fenced ?? workerCtx.goal }],
        source: { kind: 'user' },
      }))
      await handle.agent.whenIdle()
      const events = (handle.agent.session as Session).ownEvents() as readonly { type: string; data?: unknown }[]
      const extracted = extractWorkerAssistantText(events)
      if (workerCtx.signal.aborted) {
        throw workerCtx.signal.reason instanceof Error ? workerCtx.signal.reason : new Error('后台任务已中止')
      }
      if (agentError !== null) {
        throw new Error(agentError)
      }
      if (extracted.turnError !== null) {
        throw new Error(extracted.turnError)
      }
      return {
        text: briefingData ? await finishBriefing(briefingData, now, extracted.text, workerCtx.signal,
          input => runtime.writeBriefing(workerCtx.workerSessionId, effective, input, workerCtx.signal)) : extracted.text,
        modelLabel: effective.model,
        modelInvoked: extracted.modelInvoked,
      }
    } finally {
      workerCtx.signal.removeEventListener('abort', onAbort)
      for (const off of [offWorkerModel, offAgentError]) {
        try { off?.() } catch (error) { cleanupError(error) }
      }
      try { await acquired?.dispose() } catch (error) { cleanupError(error) }
      await unregister()
    }
  }

  const bgOpts = options.backgroundTasks
  const notifyOpts = options.notifications
  const assistantTasks: AssistantTasksService = new AssistantTasksService({
    onDispatchOutcome: (key, outcome) => { assistantSchedule.reportDispatchOutcome(key, outcome) },
    dbPath: bgOpts?.dbPath ?? join(home, 'assistant-tasks.db'),
    ...(bgOpts?.now === undefined ? {} : { now: bgOpts.now }),
    researchBudget: bgOpts?.researchBudget,
    ...(bgOpts?.maxSteps === undefined ? {} : { maxSteps: bgOpts.maxSteps }),
    ...(bgOpts?.maxConcurrency === undefined ? {} : { maxConcurrency: bgOpts.maxConcurrency }),
    ...(bgOpts?.timeoutMs === undefined ? {} : { timeoutMs: bgOpts.timeoutMs }),
    ...(bgOpts?.onError === undefined ? {} : { onError: bgOpts.onError }),
    isForegroundBusy: (sid) => foregroundBusySessions.has(sid),
    onMarkedRead: (taskId) => {
      void assistantNotificationsRef?.markRead({ sourceId: taskId })
    },
    hasUncertainAction: id => assistantConnectorsRef?.hasUncertainAction(id) ?? false,
    onTaskSuperseded: (taskId) => {
      assistantConnectorsRef?.supersedeTaskApprovals(taskId)
    },
    onResultNoticeDelivered: (task, payload) => {
      if (assistantNotificationsRef === undefined) return
      const isDone = task.status === 'done'
      const scheduled = task.source === 'schedule'
      const title = scheduled
        ? (isDone ? task.title : `定时任务未完成：${task.title}`)
        : `${isDone ? '后台任务已完成' : '后台任务未完成'}：${task.title}`
      const report = isDone && (scheduled || task.originChannel === 'weixin') ? task.fullReport.trim() : ''
      const body = isDone
        ? (report || payload.summary || '点开查看完整结果与分析。')
        : (payload.errorFriendly ?? '后台执行中断，可点开查看详情或重试。')
      void assistantNotificationsRef.emit({
        eventKey: buildBgTaskEventKey(task.id, task.attempt),
        pushEnabled: scheduled && task.scheduleId !== null
          ? getAssistantSchedule(store, task.scheduleId)?.push
          : undefined,
        kind: scheduled ? 'schedule_ai' : 'bg_task',
        sourceId: task.id,
        title,
        body,
        targetSessionId: task.sourceSessionId,
        originDeviceId: scheduled ? null : task.originDeviceId,
        originChannel: scheduled ? null : task.originChannel,
      })
    },
    beforeStart: (input) => {
      if (domain.watchdogBudgetVerdict().exceeded) {
        return { ok: false, message: '本月预算已经用完，暂时不能新开后台任务，可以在费用页调高预算。', tech: 'WATCHDOG_BUDGET_EXCEEDED' }
      }
      if (bgOpts?.beforeStart !== undefined) return bgOpts.beforeStart(input)
      return { ok: true }
    },
    runWorker: workerCtx => executeWorker(workerCtx),
    onTaskCompleted: (task) => {
      if (task.status !== 'done' || task.summary.length === 0) return
      try {
        const episodeStore = assistant.getEpisodeStore()
        const live = launchedCtxAny.agents?.get(SessionId(task.sourceSessionId))?.session as Session | undefined
        const lastSeq = live?.ownEvents().at(-1)?.seq ?? store.lastEventSeq(task.sourceSessionId) ?? 0
        const eventDate = new Date((task.completedAt ?? Date.now()) + 8 * 3_600_000).toISOString().slice(0, 10)
        const fileNote = task.files.length > 0 ? `（生成文件：${task.files.map((f) => f.name).join('、')}）` : ''
        episodeStore.recordTaskResult(task.sourceSessionId, {
          id: task.id, attempt: task.attempt, title: task.title, episodeId: task.episodeId, scheduleId: task.scheduleId,
          eventDate, lastSeq, summary: task.summary + fileNote,
        })
      } catch {
        // 话题回写失败不影响已交付的后台任务结论卡
      }
    },
    appendSourceNotice: async (sourceSessionId, payload) => {
      let targetSession = (launchedCtxAny.agents?.get(SessionId(sourceSessionId))?.session as Session | undefined)
        ?? launchedCtxAny.sessions?.get?.(sourceSessionId)
      if (targetSession === undefined && store.hasSession(sourceSessionId)) {
        await bus.ensureLiveSession?.(sourceSessionId)
        targetSession = (launchedCtxAny.agents?.get(SessionId(sourceSessionId))?.session as Session | undefined)
          ?? launchedCtxAny.sessions?.get?.(sourceSessionId)
      }
      if (targetSession === undefined) return
      appendPluginRecord(targetSession, ASSISTANT_TASK_NOTICE_RECORD_TYPE, payload)
    },
  })
  let assistantChannels: AssistantChannelsService | undefined
  // 朋友的账户数据始终跟随网关分配的 home，不接受外部路径覆盖。
  const accountPath = (name: string, override?: string) => isFriendMode ? join(home, name) : override ?? join(home, name)
  const assistantNotifications = new AssistantNotificationsService({
    ...(isFriendMode ? { resolvePushHost: assertSafeExternalHost } : {}),
    externalDeliver: async (event, context) =>
      assistantChannels?.deliver(event, context) ?? { delivered: false },
    dbPath: accountPath('assistant-notifications.db', notifyOpts?.dbPath),
    vapidPath: accountPath('vapid-keys.json', notifyOpts?.vapidPath),
    ...(notifyOpts?.escalationDelayMs === undefined ? {} : { escalationDelayMs: notifyOpts.escalationDelayMs }),
    vapidSubject: notifyOpts?.vapidSubject?.trim() || process.env.XIAOLING_VAPID_SUBJECT?.trim() || undefined,
    ...(notifyOpts?.now === undefined ? {} : { now: notifyOpts.now }),
    ...(notifyOpts?.pushSender === undefined ? {} : { pushSender: notifyOpts.pushSender }),
    ...(notifyOpts?.onError === undefined ? {} : { onError: notifyOpts.onError }),
    onChanged: ({ eventKey, state }) => {
      bus.publishNotificationChanged?.(eventKey, state)
    },
    onSyncUnderlyingRead: ({ kind, sourceId }) => {
      if (kind === 'schedule_reminder') {
        try {
          assistantSchedule.markRead(sourceId)
        } catch {
          // 提醒可能已删除，不影响通知账本
        }
      } else if (kind === 'bg_task' || kind === 'schedule_ai') {
        try {
          assistantTasks.markRead(sourceId)
        } catch {
          // 任务可能不存在，不影响通知账本
        }
      }
    },
  })
  assistantNotificationsRef = assistantNotifications
  const connOpts = options.connectors
  const matchesWaiting = (ticket: ApprovalTicketView) => ticket.taskId !== null
    && assistantTasks.canResolveTaskApproval(ticket.taskId, ticket.taskAttempt ?? 1)
  const assistantBrowser = options.browser === false ? undefined : new AssistantBrowserService(options.browser)
  const assistantDaily = new AssistantDailyService({ dbPath: accountPath('assistant-daily.db') })
  const assistantClippings = new AssistantClippingsService({ dbPath: accountPath('assistant-clippings.db') })
  const assistantStt = new AssistantSttService({
    path: accountPath('assistant-stt.key'), masterKey, fallback: resolveSharedSttFallback(process.env),
  })
  const shareCapture = new ShareCapture(home, masterKey, assistantClippings, Date.now, isFriendMode ? process.env.XIAOLING_CAPTURE_ACCOUNT : undefined)
  const assistantWatches = new AssistantWatchesService({
    dbPath: accountPath('assistant-watches.db'), now: options.watchNow,
    check: async (watch, signal, cost) => {
      const sid = ensureXiaolingMainSession(store, { readOnly: true }).mainSessionId
      if (!sid) throw new Error('主对话暂不可用')
      const gate = bgOpts?.beforeStart?.({ sourceSessionId: sid, title: watch.target, source: 'schedule' })
      if (gate && !gate.ok) throw new Error('额度不足')
      return runtime.checkWatch(sid, watch, signal, cost)
    },
    notify: async watch => {
      const sid = ensureXiaolingMainSession(store).mainSessionId ?? (await bus.sessionCreate('晓灵对话', { origin: 'assistant' })).sessionId
      const title = '追踪「' + watch.target + '」' + (watch.status === 'expired' ? '已到期' : watch.status === 'resolved' ? '有结果了' : '已无法达成')
      const body = watch.status === 'expired' ? '已自动停止检查。' : watch.lastSummary || '已停止检查。'
      const eventKey = 'watch:' + watch.id
      try {
        await bus.ensureLiveSession?.(sid)
        const session = (launchedCtxAny.agents?.get(SessionId(sid))?.session as Session | undefined) ?? launchedCtxAny.sessions?.get?.(sid)
        if (session) appendPluginRecord(session, MAIL_NOTICE_RECORD_TYPE, { eventKey, text: title + '\n' + body })
      } finally {
        await assistantNotifications.emit({ eventKey, kind: 'watch', sourceId: watch.id, title, body, targetSessionId: sid })
      }
    },
  })
  type ImageRef = ImageBlock['attachment'] & { originalFile?: { attachmentId: string; name: string; bytes: number } }
  const storage = attachments as (Parameters<NonNullable<typeof options.documentReaderFactory>>[0] & {
    imageHostPath(ref: ImageRef): string | undefined
  }) | undefined
  // 工具发起时另限最近二十轮。已签发的审批允许在后续对话或重启后按原会话复读。
  const readSessionImage = async (sessionId: string, attachmentId: string): Promise<SessionImage | undefined> => {
    if (!storage) return
    const live = launchedCtxAny.agents?.get(SessionId(sessionId))?.session as Session | undefined
    let ref: ImageRef | undefined
    for (const event of live?.ownEvents() ?? store.readMessageEvents(sessionId)) {
      if (event.type !== 'user/message' || (event.data.source?.kind && event.data.source.kind !== 'user')) continue
      for (const block of event.data.content) {
        if (block.type === 'image' && block.attachment.attachmentId === attachmentId) ref = block.attachment
      }
    }
    if (!ref) return
    const source = ref.originalFile ?? ref
    if (!(source.bytes > 0 && source.bytes <= MAX_DRIVE_BYTES)) return
    const path = ref.originalFile ? undefined : storage.imageHostPath(ref)
    const stream = ref.originalFile ? storage.readFileStream(ref.originalFile)
      : path ? createReadStream(path, { end: MAX_DRIVE_BYTES }) : undefined
    if (!stream) return
    const chunks: Uint8Array[] = []
    let size = 0
    for await (const chunk of stream) {
      size += chunk.byteLength
      if (size > source.bytes || size > MAX_DRIVE_BYTES) return
      chunks.push(chunk)
    }
    if (size !== source.bytes) return
    const bytes = Buffer.concat(chunks, size)
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    if (source.attachmentId !== 'sha256:' + sha256) return
    const mediaType = probeRasterImageHeader(bytes)?.mediaType
    if (!mediaType) return
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as const)[mediaType]
    return { bytes, sha256, attachmentId, mediaType, ext }
  }
  const skillStop = new AbortController()
  const mainId = async () => {
    return ensureXiaolingMainSession(store).mainSessionId ?? (await bus.sessionCreate('晓灵对话', { origin: 'assistant' })).sessionId
  }
  async function appendSkillNotice(sid: string, notice: SkillNoticePayload) {
    await bus.ensureLiveSession?.(sid)
    const session = (launchedCtxAny.agents?.get(SessionId(sid))?.session as Session | undefined) ?? launchedCtxAny.sessions?.get?.(sid)
    if (!session) throw new Error('主对话暂时不可用。')
    appendPluginRecord(session, ASSISTANT_SKILL_NOTICE_RECORD_TYPE, notice)
  }
  async function notifySkill(notice: SkillNoticePayload, title: string) {
    const sid = await mainId()
    await appendSkillNotice(sid,notice)
    const linked = notice.skillId && assistantSkills.get(notice.skillId)?.linkedScheduleId
    await assistantNotifications.emit({
      eventKey: 'skill:' + notice.runId, sourceId: notice.runId!, title, body: notice.summary, targetSessionId: sid,
      kind: notice.triggerMode === 'mail' ? 'new_mail' : 'schedule_ai',
      pushEnabled: !linked || assistantSchedule.get(linked).push,
    })
  }
  const runSkillNow = async (skill: PersonalSkillView, data?: string, stop?: AbortSignal) => {
    const sourceSessionId = await mainId()
    const timeoutMs = bgOpts?.timeoutMs ?? 180000
    const signal = AbortSignal.any([skillStop.signal,AbortSignal.timeout(timeoutMs),...(stop ? [stop] : [])])
    signal.throwIfAborted()
    if (domain.watchdogBudgetVerdict().exceeded) throw new Error('本月预算已用完。')
    const source = data || skill.linkedScheduleId ? 'schedule' : 'manual'
    const gate = bgOpts?.beforeStart?.({ sourceSessionId, title: skill.name, source })
    if (gate && !gate.ok) throw new Error('本次执行额度不足。')
    const taskId = 'skill-' + randomUUID()
    const recordedWrites: SkillRecordedWrite[] = []
    let invoked = false
    try {
      const result = await executeWorker({
        taskId,workerSessionId: 'bgt-' + taskId + '-1',sourceSessionId,sourceSessionTitle: sessionDisplayTitleOf(store,sourceSessionId),
        source,scheduleId: skill.linkedScheduleId,episodeId: null,readOnlyFinish: false,attempt: 1,signal,
        research: { startedAt: Date.now(), timeoutMs, now: Date.now },maxSteps: bgOpts?.maxSteps ?? 12,
        title: skill.name, goal: data ?? '请按流程卡执行本次任务。',
        onProgress() {},onFileCreated() {},registerSteer() {},setModelLabel() {},onModelInvoked() { invoked = true },
      },skill,write => recordedWrites.push({ ...write,writeId: randomUUID(),undoState: 'idle' }))
      invoked ||= result.modelInvoked
      const parsed = parseSkillWorkerResult(result.text)
      return { ...parsed, recordedWrites }
    } catch (error) {
      if (!recordedWrites.length) throw error
      // 模型中断也不能丢失已经成功的本地写入及其撤销入口。
      return { action: 'notify' as const,title: skill.name,summary: '流程卡执行中断，已新增本地记录，请核对。',bullets: [],recordedWrites }
    } finally {
      if (!invoked) gate?.release?.()
    }
  }

  const assistantSkills: AssistantSkillsService = new AssistantSkillsService({
    dbPath: accountPath('assistant-skills.db'), isFriendMode, now: connOpts?.now,
    onMailEnabled: () => assistantConnectors.requestSkillBaselines(),
    mailAvailable: () => assistantConnectors.listEmailAccounts().some(a => a.status === 'connected' && a.hasAuthCode),
    onRemoveSchedule: id => { assistantSchedule.remove(id) },
    bindSchedule: async (binding,skill) => {
      if (binding.scheduleId) {
        const row = assistantSchedule.get(binding.scheduleId)
        if (row.kind !== 'ai_task' || row.status === 'pending_confirm') throw new Error('请选择已确认的 AI 定时任务。')
        return row.id
      }
      if (!binding.rule) throw new Error('请设置执行时间。')
      const row = await assistantSchedule.create({ kind: 'ai_task', title: skill.name, body: '执行流程卡「' + skill.name + '」',
        rule: binding.rule, push: binding.push, sourceSessionId: await mainId() })
      return row.id
    },
    runSkill: runSkillNow,
    notify: notifySkill,
    undo: async write => {
      const expected = { version: write.expectedVersion!, snapshot: write.snapshot! }
      if (write.kind === 'todo') return assistantDaily.undoCreateTodo(write.targetId, expected)
      if (write.kind === 'ledger') return assistantDaily.undoCreateLedger(write.targetId, expected)
      return assistantCalendar.undoCreateLocalEvent(write.targetId, expected)
    },
  })
  const assistantConnectors: AssistantConnectorsService = new AssistantConnectorsService({
    hasActiveMailSkills: id => assistantSkills.hasActiveMailSkills(id),
    getSkillMailCursor: account => assistantSkills.getSkillMailCursor(account),
    onMailPolled: ({ account,head,baselineOnly,signal }) => assistantSkills.processNewMails(account,head,{
      baselineOnly,signal,notify: notifySkill,
      screenMail: isFriendMode ? undefined : async ({ skill,data }) => {
        const timeout = AbortSignal.any([signal,AbortSignal.timeout(connOpts?.mailClassifierTimeoutMs ?? 8000)])
        const criterion = skill.mailFilter?.screeningPrompt || skill.summary
        if (connOpts?.mailClassifier) {
          const result = await connOpts.mailClassifier(criterion + '\n' + data,timeout)
          return { match: result.useful,reason: result.summary }
        }
        return runtime.screenSkillMail(criterion,data,timeout)
      },
      runMailSkill: ({ skill,mail,data }) => {
        const current = assistantConnectors.listEmailAccounts().find(a => a.id === account.id)
        if (current?.accountEpoch !== account.accountEpoch || current.status !== 'connected') throw new Error('邮箱设置已变更。')
        const ref = skill.capabilities.includes('mail-steward')
          ? '如需核实，仅用 mail_read 查本封邮件，内部参数不可输出。' + JSON.stringify({ accountId: account.id,uid: String(mail.uid) }) + '\n'
          : ''
        return runSkillNow(skill,ref + data,signal)
      },
    }),
    isFriendMode,
    markTurnTainted: sessionId => assistant.markTurnTainted(sessionId),
    executeCalendar: (data, sessionId): Promise<string> => assistantCalendar.executeApproved(data, sessionId),
    masterKey,
    readSessionImage,
    clippings: assistantClippings,
    driveTransport: connOpts?.driveTransport,
    executeLocalAction: async (plan, sessionId, taskId) => {
      const args = plan.payload
      const invalid = () => { throw new Error('本地确认卡参数无效') }
      if (!store.hasSession(sessionId) || !args || typeof args !== 'object' || Array.isArray(args)) return invalid()
      const optional = (key: string) => {
        const value = args[key]
        if (value === undefined || typeof value === 'string') return value
        return invalid()
      }
      // 只取对应操作的业务字段。会话、工具名、写入来源一律由服务决定。
      switch (plan.actionType) {
        case 'skill_save': {
          const skill = assistantSkills.save(args as unknown as PersonalSkillInput)
          await appendSkillNotice(sessionId,skillNotice(skill,skill.version === 1 ? 'created' : 'updated',null,Date.now()))
          return '已保存流程卡「' + skill.name + '」。'
        }
        case 'watch_create': {
          const watch = assistantWatches.createWatch(watchPlan(args))
          return '已开启追踪「' + watch.target + '」。'
        }
        case 'todo_add': {
          const priority = optional('priority')
          if (args.action !== 'add' || (priority !== undefined && priority !== 'high' && priority !== 'normal')) return invalid()
          const item = assistantDaily.createTodo({ title: optional('title') ?? '', priority, notes: optional('notes'), dueDate: optional('dueDate') })
          return '已添加待办「' + item.title + '」。'
        }
        case 'ledger_add': {
          const kind = optional('kind') ?? 'expense'
          if (args.action !== 'add' || (kind !== 'income' && kind !== 'expense') || typeof args.amountYuan !== 'number') return invalid()
          const entry = assistantDaily.createLedger({ kind, amountCents: parseAmountToCents(args.amountYuan),
            category: optional('category') ?? '其他', note: optional('note'), entryDate: optional('entryDate') })
          return '已记录' + (kind === 'income' ? '收入' : '支出') + formatYuanFromCents(entry.amountCents) + ' 元。'
        }
        case 'reminder_add': {
          if (!optional('content')?.trim()) return invalid()
          if (args.inMinutes !== undefined && (typeof args.inMinutes !== 'number' || args.inMinutes <= 0
            || args.datetime || args.repeat || args.time)) return invalid()
          const reminder: Record<string, unknown> = Object.fromEntries(['content', 'title', 'datetime', 'repeat', 'time'].map(key => [key, optional(key)]))
          for (const key of ['inMinutes', 'weekday', 'monthDay']) {
            if (args[key] === undefined) continue
            if (typeof args[key] !== 'number' || !Number.isFinite(args[key])) return invalid()
            reminder[key] = args[key]
          }
          const result = await assistantSchedule.executeTool('create_reminder', reminder, { sessionId })
          if (result.notice?.kind !== 'created') return invalid()
          try {
            const session = launchedCtxAny.agents?.get(SessionId(sessionId))?.session as Session | undefined
            if (session) appendPluginRecord(session, ASSISTANT_SCHEDULE_NOTICE_RECORD_TYPE, {
              kind: 'created', schedule: result.notice.schedule, turn: currentTurnOfEvents(session.ownEvents()), createdAt: Date.now(),
            })
          } catch { /* 提醒已落库，仍可在定时任务中查看 */ }
          return '已创建提醒「' + result.notice.schedule.title + '」' + result.notice.schedule.ruleText + '。'
        }
        case 'file_create': {
          if (!isSessionFileFormat(args.format) || !optional('filename')?.trim()) return invalid()
          const result = await sessionFiles.executeTool('create_file', {
            format: args.format, filename: args.filename, content: optional('content'), sheets: args.sheets,
            revisesFileId: optional('revisesFileId'),
          }, { sessionId })
          if (!result.file) return invalid()
          activeWeixinTurns.get(sessionId)?.before.add(result.file.id)
          if (taskId) {
            const task = assistantTasks.store.getTask(taskId)
            if (task?.status === 'waiting_approval' && task.sourceSessionId === sessionId) {
              assistantTasks.store.updateTask(taskId, { files: [...task.files, result.file] }, Date.now())
            }
          }
          try {
            const session = launchedCtxAny.agents?.get(SessionId(sessionId))?.session as Session | undefined
            if (session) appendPluginRecord(session, SESSION_FILE_NOTICE_RECORD_TYPE, {
              turn: currentTurnOfEvents(session.ownEvents()), file: result.file, createdAt: Date.now(),
            })
          } catch { /* 文件已落库，仍可从文件列表打开 */ }
          return '已生成《' + result.file.name + '》，可在对话文件列表中查看。'
        }
        default: return invalid()
      }
    },
    parseAttachment: async (name, bytes) => {
      const doc = await runParseInWorker({ attachmentId: 'mail', name, bytes })
      return doc.segments.map(segment => segment.text).join('\n')
    },
    parseDriveDocument: async (name, bytes) => {
      const doc = await runParseInWorker({ attachmentId: 'drive', name, bytes })
      return doc.segments.map(segment => segment.text).join('\n')
    },
    readSessionFile: async (sessionId, fileId) => {
      if (!sessionFiles.list(sessionId).some(file => file.id === fileId && file.available)) return
      const file = sessionFiles.resolveDownload(fileId)
      if (file) return readFile(file.absolutePath)
    },
    connectorsDbPath: accountPath('assistant-connectors.db', connOpts?.connectorsDbPath),
    approvalsDbPath: accountPath('assistant-approvals.db', connOpts?.approvalsDbPath),
    secretsPath: accountPath('connector-secrets.json', connOpts?.secretsPath),
    ...(connOpts?.allowTestHosts === undefined ? {} : { allowTestHosts: connOpts.allowTestHosts }),
    ...(connOpts?.emailTransport === undefined ? {} : { emailTransport: connOpts.emailTransport }),
    ...(connOpts?.now === undefined ? {} : { now: connOpts.now }),
    ...(connOpts?.approvalTtlMs === undefined ? {} : { approvalTtlMs: connOpts.approvalTtlMs }),
    ...(connOpts?.taskApprovalTtlMs === undefined ? {} : { taskApprovalTtlMs: connOpts.taskApprovalTtlMs }),
    ...(connOpts?.expirySweepIntervalMs === undefined ? {} : { expirySweepIntervalMs: connOpts.expirySweepIntervalMs }),
    ...(connOpts?.onError === undefined ? {} : { onError: connOpts.onError }),
    mailPollIntervalMs: connOpts?.mailPollIntervalMs,
    mailClassifierTimeoutMs: connOpts?.mailClassifierTimeoutMs,
    mailClassifier: isFriendMode ? undefined : connOpts?.mailClassifier ?? (connOpts?.emailTransport ? undefined
      : (data, signal) => runtime.classifyMail(data, signal)),
    prepareMailNotice: async () => {
      const sessionId = ensureXiaolingMainSession(store).mainSessionId
        ?? (await bus.sessionCreate('晓灵对话', { origin: 'assistant' })).sessionId
      const live = () => (launchedCtxAny.agents?.get(SessionId(sessionId))?.session as Session | undefined)
        ?? launchedCtxAny.sessions?.get?.(sessionId)
      if (!live()) await bus.ensureLiveSession?.(sessionId)
      const session = live()
      if (!session) throw new Error('主对话暂时不可用。')
      return {
        append: ({ eventKey, text }) => {
          appendPluginRecord(session, MAIL_NOTICE_RECORD_TYPE, { eventKey, text })
        },
        notify: async ({ eventKey, title, pushBody }) => {
          await assistantNotifications.emit({
            eventKey, kind: 'new_mail', sourceId: eventKey, title, body: pushBody, targetSessionId: sessionId,
          })
        },
      }
    },
    taskActionNo: id => assistantTasks.store.taskApproval(id)?.actionNo ?? 1,
    restoreTaskApproval: (id, attempt, title) => assistantTasks.restoreTaskApproval(id, attempt, title),
    canAcceptTaskApproval: (id, attempt) => assistantTasks.canAcceptTaskApproval(id, attempt),
    canResolveTaskApproval: (id, attempt) => assistantTasks.canResolveTaskApproval(id, attempt),
    onApprovalCreated: async (ticket) => {
      const origin = latestHumanOriginBySession.get(ticket.sessionId)
      if (ticket.taskId !== null) {
        assistantTasks.pauseForApproval(ticket.taskId, `等待你确认：${ticket.title}`)
        let session = (launchedCtxAny.agents?.get?.(SessionId(ticket.sessionId))?.session as Session | undefined)
          ?? launchedCtxAny.sessions?.get?.(ticket.sessionId)
        if (session === undefined && store.hasSession(ticket.sessionId)) {
          await bus.ensureLiveSession?.(ticket.sessionId)
          session = (launchedCtxAny.agents?.get?.(SessionId(ticket.sessionId))?.session as Session | undefined)
            ?? launchedCtxAny.sessions?.get?.(ticket.sessionId)
        }
        if (!matchesWaiting(ticket) || assistantConnectorsRef?.listApprovalsByIds([ticket.id])[0]?.status !== 'pending') return
        if (session !== undefined) {
          try {
            appendPluginRecord(session, ASSISTANT_APPROVAL_RECORD_TYPE, ticket)
          } catch {
            // 轻反馈失败不影响审批账本与推送
          }
        }
      }
      await assistantNotifications.emit({
        eventKey: `approval:${ticket.id}`,
        kind: 'approval',
        sourceId: ticket.id,
        title: `待你确认：${ticket.title}`,
        body: ticket.summary,
        targetSessionId: ticket.sessionId,
        originDeviceId: origin?.deviceId ?? null,
        originChannel: origin?.channel ?? null,
      })
    },
    onApprovalResolved: async (ticket, deviceId) => {
      assistantChannels?.resolveCode(ticket.id)
      const dismissed = assistantNotifications.markRead({ sourceId: ticket.id, ...(deviceId ? { deviceId } : {}) })
      if (ticket.taskId && matchesWaiting(ticket)) {
        if (ticket.executionState === 'unknown') assistantTasks.requireApprovalReview(ticket.taskId)
        else if (ticket.status === 'approved' && ticket.executionState === 'succeeded') {
          await assistantTasks.finishSuccessfulApproval(ticket.taskId, ticket.resultSummary ?? '已完成审批操作。')
        } else {
          await assistantTasks.finishWaitingApproval(ticket.taskId, ticket.errorFriendly ?? ticket.resultSummary ?? '本次操作未执行。')
        }
      }
      await dismissed
    },
    onApprovalUndone: async (ticket, deviceId) => {
      await assistantNotifications.markRead({ sourceId: ticket.id, ...(deviceId ? { deviceId } : {}) })
    },
    onApprovalsSuperseded: async (ticketIds) => {
      for (const id of ticketIds) assistantChannels?.resolveCode(id)
      await Promise.all(ticketIds.map(sourceId => assistantNotifications.markRead({ sourceId })))
    },
    onAccountInvalidated: async ticket => {
      if (ticket.taskId && matchesWaiting(ticket)) {
        await assistantTasks.finishWaitingApproval(ticket.taskId, ticket.kind === 'external_write' ? '网盘已变更或断开，确认卡已作废。' : '邮箱已变更或断开，确认卡已作废，未执行操作。')
      }
    },
    onApprovalsExpired: async (tickets) => {
      for (const ticket of tickets) assistantChannels?.resolveCode(ticket.id)
      for (const ticket of tickets) {
        await assistantNotifications.markRead({ sourceId: ticket.id })
        if (ticket.taskId && matchesWaiting(ticket)) {
          await assistantTasks.completeAfterApprovalExpired(
            ticket.taskId,
            `确认卡「${ticket.title}」已超过 12 小时未处理，本次未执行该操作，未改动你的${ticket.kind === 'external_write' ? '网盘' : '邮箱'}。`,
          )
        }
      }
    },
  })
  const assistantCalendar = new AssistantCalendarService({
    dbPath: accountPath('assistant-calendar.db'), schedule: assistantSchedule, approvals: assistantConnectors,
    vault: new ConnectorSecretVault(accountPath('connector-secrets.json', connOpts?.secretsPath), { masterKey }),
  })
  assistantCalendarRef = assistantCalendar
  assistantConnectorsRef = assistantConnectors

  // 队列可能合并多次发送，且微信排队期间网页轮仍可能生成文件。
  // 只认真实 user/message 的 id，在该消息落地时重新划定文件边界。
  type Pending = { sessionId: string; accountId: string; before: Set<string>; signal: AbortSignal }
  const pendingWeixinTurns = new Map<string, Pending>()
  const byMessage = new Map<string, Pending>()
  const activeWeixinTurns = new Map<string, Pending & { text: string; reaction?: Promise<string | null> }>()
  const fileIds = (sid: string) => new Set(sessionFiles.list(sid).map(file => file.id))
  const webOrigins = new Map<string, { deviceId: string; channel: string }>()
  assistantChannels = new AssistantChannelsService({
    publicBaseUrl: process.env.XIAOLING_PUBLIC_BASE_URL, ...options.channels, home, masterKey,
    canTranscribeVoice: () => assistantStt.getConfig().enabled,
    transcribeVoice: (bytes, signal) => assistantStt.transcribeVoice(bytes, signal),
    isQuietHours: now => assistantNotifications.isQuietHours(now),
    hasActiveWeixinProactiveSource: () =>
      assistantWatches.list().some(w => w.status === 'active') || assistantSchedule.list().some(row => row.kind === 'ai_task' && row.status === 'active' && row.push)
      || assistantConnectors.listEmailAccounts().some(row => (row.newMailEnabled || assistantSkills.hasActiveMailSkills(row.id)) && row.status === 'connected' && row.hasAuthCode),
    approvalExpiresAt: id => {
      const ticket = assistantConnectors.listApprovalsByIds([id])[0]
      return ticket?.status === 'pending' ? ticket.expiresAt : undefined
    },
    resolveApproval: async input => {
      const ticket = await assistantConnectors.resolveApproval(input)
      return ticket.errorFriendly || ticket.resultSummary || '此审批已处理或已失效，请到网页查看详情。'
    },
    onExpired: async () => {
      await assistantNotifications.emit({
        kind: 'channel_expired', eventKey: 'weixin-expired:' + randomUUID(), sourceId: 'weixin',
        title: '微信登录已过期', body: '请打开晓灵的「微信助手」重新扫码连接。', originChannel: 'weixin',
      })
    },
    onInput: async ({ accountId, inputId, text, files, signal }) => {
      const inbox = ctx.sessionInbox
      if (!inbox) throw new Error('收件箱不可用')
      const images = []
      const docs = []
      for (const { name, image, bytes } of files) {
        if (image) {
          if (!storage?.saveImage) throw new Error('图片服务不可用')
          const mediaType = probeRasterImageHeader(bytes)?.mediaType
          if (!mediaType) throw new Error('不支持此图片格式')
          const attachment = await storage.saveImage({ data: bytes, mediaType, name })
          // 识图附件可能已被缩放或转码。仅此时另存微信收到的字节，事件只携带引用。
          const unchanged = attachment.attachmentId === 'sha256:' + createHash('sha256').update(bytes).digest('hex')
          const ref = unchanged ? attachment : { ...attachment, originalFile: await storage.saveFile({ data: bytes, name }) }
          images.push({ type: 'image' as const, attachment: ref as unknown as ImageRef })
        } else {
          if (!documentReader) throw new Error('文档服务不可用')
          docs.push(await documentReader.admitAndParseFile({ name, bytes }))
        }
      }
      if (signal.aborted || assistantChannels?.connectedAccountId !== accountId) return
      const sessionId = ensureXiaolingMainSession(store).mainSessionId
        ?? (await bus.sessionCreate('晓灵对话', { origin: 'assistant' })).sessionId
      await bus.ensureLiveSession?.(sessionId)
      if (signal.aborted || assistantChannels?.connectedAccountId !== accountId) return
      const reservation = options.channels?.beforeInput?.({ sessionId })
      if (reservation && !reservation.ok) return { rejectedMessage: reservation.message }
      try {
        pendingWeixinTurns.set(inputId, { signal, sessionId, accountId, before: fileIds(sessionId) })
        inbox.submit({
          sessionId, inputId, text, delivery: 'QUEUE', originChannel: 'weixin', originDeviceId: 'weixin:' + accountId,
          ...(images.length ? { images } : {}),
          ...(docs.length ? { fileContextBlock: buildUploadedFilesContextBlock(docs) } : {}),
        })
      } catch (error) {
        pendingWeixinTurns.delete(inputId)
        reservation?.release?.()
        throw error
      }
    },
  })
  function onAssistantFollowup(sid: string, messageId: string, inputIds: readonly string[]) {
    for (const id of inputIds) {
      const pending = pendingWeixinTurns.get(id)
      pendingWeixinTurns.delete(id)
      if (pending?.sessionId === sid && !pending.signal.aborted) byMessage.set(messageId, pending)
    }
    if (!byMessage.has(messageId)) {
      const origin = webOrigins.get(sid)
      if (origin) latestHumanOriginBySession.set(sid, origin)
      else latestHumanOriginBySession.delete(sid)
    }
  }
  function handleWeixinEvent(sid: string, event: { type?: string; data?: unknown }) {
    if (!assistantChannels) return
    if (event.type === 'turn/start') activeWeixinTurns.delete(sid)
    if (event.type === 'user/message') {
      const id = String((event.data as { id?: unknown })?.id)
      const pending = byMessage.get(id)
      if (!pending || pending.sessionId !== sid) return
      byMessage.delete(id)
      if (pending.signal.aborted) return
      latestHumanOriginBySession.set(sid, { channel: 'weixin', deviceId: 'weixin:' + pending.accountId })
      activeWeixinTurns.set(sid, { ...pending, before: fileIds(sid), text: '' })
    }
    const turn = activeWeixinTurns.get(sid)
    if (!turn) return
    if (event.type === 'assistant/message') turn.text = extractWorkerAssistantText([{ type: event.type, data: event.data }]).text
    if (event.type !== 'turn/end') return
    activeWeixinTurns.delete(sid)
    if (turn.signal.aborted) return
    const base = assistantChannels.publicBaseUrl
    const files = sessionFiles.list(sid).filter(file => file.available && !turn.before.has(file.id)).map(file => ({
      name: file.name, size: file.sizeBytes, url: file.format === 'html' ? base + '/?previewFile=' + encodeURIComponent(file.id) : base + sessionFileUrl(file.id),
      read: async () => {
        const download = sessionFiles.resolveDownload(file.id)
        if (!download) throw new Error('文件已失效')
        return readFile(download.absolutePath)
      },
    }))
    const channels = assistantChannels
    const reply = async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const emoji = turn.reaction && turn.text ? await Promise.race([
          turn.reaction, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 150) }),
        ]) : null
        if (turn.signal.aborted) return
        const text = turn.text || (files.length ? '' : '本轮没有完成，请在网页查看。')
        await channels.reply(turn.accountId, formatWeixinReplyWithReaction(text, emoji), files)
      } finally {
        clearTimeout(timer)
      }
    }
    void reply()
      .catch(() => { /* 断开时不重播旧回复。 */ })
  }
  const offForegroundSession = launchedCtxAny.on?.('session/event', ((session: Session, event: SessionEvent) => {
    const sid = String(session?.id ?? '')
    if (sid.length === 0 || assistant.isBackgroundTaskWorker(sid)) return
    if (event?.type === 'turn/end' && event.data.reason.kind !== 'completed') runtime.cancelReaction(session)
    if (event?.type) handleWeixinEvent(sid, event)
    if (event?.type === 'user/message' && event.data.source?.kind === 'user') {
      const turn = activeWeixinTurns.get(sid)
      const result = runtime.reactToUser(session, event, turn?.signal)
      if (turn) turn.reaction = result
    }
    if (event?.type === 'turn/start') {
      foregroundBusySessions.add(sid)
    } else if (event?.type === 'turn/end') {
      foregroundBusySessions.delete(sid)
      queueMicrotask(() => {
        void assistantTasks.flushDeferredNotices(sid)
      })
    }
  }) as never)
  const offForegroundStatus = launchedCtxAny.on?.('agent/status', ((payload: { agent?: { id?: unknown }; status?: string }) => {
    if (payload?.status !== 'idle') return
    const sid = String(payload?.agent?.id ?? '')
    if (sid.length === 0 || assistant.isBackgroundTaskWorker(sid)) return
    if (foregroundBusySessions.delete(sid)) {
      queueMicrotask(() => {
        void assistantTasks.flushDeferredNotices(sid)
      })
    }
  }) as never)

  function appendApprovalCardToSession(sessionId: string, ticket: ApprovalTicketView): boolean {
    const session = (launchedCtxAny.agents?.get?.(SessionId(sessionId))?.session as Session | undefined)
      ?? launchedCtxAny.sessions?.get?.(sessionId)
    if (session === undefined) return false
    appendPluginRecord(session, ASSISTANT_APPROVAL_RECORD_TYPE, ticket)
    return true
  }

  assistant.configure({
    isFriendMode,
    assistantWatches,
    personalMemory,
    searchProvider: runtime.searchProviderStore,
    assistantDaily,
    assistantCalendar,
    assistantSkills,
    assistantSchedule,
    assistantTasks,
    assistantConnectors,
    appendApprovalCard: async (sessionId, ticket) => {
      if (appendApprovalCardToSession(sessionId, ticket)) return
      await bus.ensureLiveSession?.(sessionId)
      if (!appendApprovalCardToSession(sessionId, ticket)) throw new Error('主对话暂时不可用。')
    },
    assistantClippings,
    readSessionImage,
    getSessionTitle: (sid) => sessionDisplayTitleOf(store, sid),
    getLatestHumanOrigin: (sid) => latestHumanOriginBySession.get(sid),
    sessionFiles,
    ...(documentReader === undefined ? {} : { documentReader }),
    isSessionVisionSupported: (sessionId) => runtime.isSessionVisionSupported(sessionId),
    resolveSessionVisionMode: (sessionId) => runtime.resolveSessionVisionMode(sessionId),
    compactionBudgetCheck: options.compactionBudgetCheck ?? (() => !domain.watchdogBudgetVerdict().exceeded),
    ...(options.assistantConfig ?? {}),
    assistantBrowser,
  })

  bus.setPersonalMemory?.(personalMemory)
  if (documentReader !== undefined) bus.setDocumentReader?.(documentReader)
  const defaultSessionId = options.defaultSessionId ?? (() => WEB_DEFAULT_SESSION_ID)
  const seam = {
    assistantStt, assistantWatches, shareCapture, assistantClippings,
    assistantSearch: (input: SearchInput) => assistantSearch({ assistantSkills, assistantCalendar, assistant, store, personalMemory, assistantDaily, assistantWatches,
      assistantClippings, sessionFiles }, ensureXiaolingMainSession(store, { readOnly: true }).mainSessionId, input),
    assistantDaily,
    assistantCalendar,
    assistantSkills,
    assistantSchedule,
    assistantTasks,
    assistantChannels,
    onAssistantFollowup,
    assistantNotifications,
    assistantConnectors,
    noteHumanInputOrigin: (sessionId: string, origin: { deviceId: string; channel: string }) => {
      webOrigins.set(sessionId, origin)
      if (!activeWeixinTurns.has(sessionId)) latestHumanOriginBySession.set(sessionId, origin)
    },
    sessionFiles,
    ...runtime.busSeam(defaultSessionId),
  }
  bus.setTaskRuntime(seam)
  ctx.sessionInbox?.attachRuntime(seam)
  // 旧专用结果会话不参与主对话选举。仅有旧任务时，在总线就绪后补建主对话。
  const legacySchedules = listAssistantSchedules(store).filter(row =>
    row.kind === 'ai_task' && (row.status === 'active' || row.status === 'paused')
    && row.resultSessionId !== null && row.resultSessionId !== mainSessionId)
  if (legacySchedules.length > 0) {
    const target = mainSessionId ?? (await bus.sessionCreate('晓灵对话', { origin: 'assistant' })).sessionId
    if (mainSessionId === null) ensureXiaolingMainSession(store)
    withAssistantScheduleTransaction(store, () => {
      for (const row of legacySchedules) {
        const old = row.resultSessionId
        if (old === null || old === target) continue
        if (store.hasSession(old)) {
          setSessionSettingRecord(store, { sessionId: old, key: SESSION_SETTING_KEYS.legacyArchive, value: true })
        }
        updateAssistantSchedule(store, row.id, { resultSessionId: target }, assistantSchedule.now())
      }
    })
  }
  assistantTasks.start()
  assistantConnectors.recoverInFlightApprovals()
  await assistantConnectors.sweepExpiredApprovals()
  await assistantConnectors.reconcileWaitingApprovalTasks(assistantTasks.listWaitingApprovalTasks(), {
    finish: (id, note) => assistantTasks.finishWaitingApproval(id, note),
    needsReview: id => assistantTasks.requireApprovalReview(id),
  })
  assistantConnectors.startExpirySweep()
  assistantConnectors.startMailPolling()
  if (!options.channels?.deferStart) assistantChannels.start()
  bus.setSessionArchiveGuards?.({
    inboxBusy: (sessionId: string) => {
      const inbox = ctx.sessionInbox
      if (inbox?.list === undefined) return true
      try {
        return inbox.list({ sessionId, limit: 1, pendingOnly: true }).pending.length > 0
      } catch {
        return true
      }
    },
    persistenceBusy: (sessionId: string) => {
      const persistence = ctx.sessionPersistence as { hasUnsettledWrites?(id: string): boolean } | undefined
      if (persistence?.hasUnsettledWrites === undefined) return true
      try {
        return persistence.hasUnsettledWrites(sessionId)
      } catch {
        return true
      }
    },
  })

  let disposed = false
  return {
    ctx: launched.ctx,
    store,
    domain,
    assistant,
    bus,
    runtime,
    personalMemory,
    assistantBrowser,
    assistantDaily,
    assistantCalendar,
    assistantSkills,
    assistantSchedule,
    assistantTasks,
    assistantNotifications,
    assistantConnectors,
    assistantClippings,
    assistantChannels, assistantWatches, assistantStt, shareCapture,
    readSessionImage,
    appendApprovalCardToSession,
    sessionFiles,
    async dispose() {
      if (disposed) return
      disposed = true
      skillStop.abort()
      assistantSchedule.stop()
      await assistantBrowser?.dispose()
      assistantWatches.close()
      await assistantChannels?.dispose()
      assistantConnectors.stopMailPolling()
      assistantConnectors.stopExpirySweep()
      await assistantConnectors.drainCallbacks()
      await assistantSkills.drain()
      await assistantCalendar.close()
      assistantSkills.close()
      assistantTasks.stop()
      try {
        await assistantConnectors.drainCallbacks()
        assistantConnectors.close()
      } catch {
        // 退出期尽力而为
      }
      try {
        assistantDaily.close()
      } catch { /* 退出期尽力而为 */ }
      try {
        assistantClippings.close()
      } catch { /* 退出期尽力而为 */ }
      try {
        assistantNotifications.close()
      } catch {
        // 退出期尽力而为
      }
      offForegroundSession?.()
      offForegroundStatus?.()
      offForegroundTimeout?.()
      try {
        bus.setTaskRuntime(undefined)
      } catch {
        // 退出期尽力而为
      }
      runtime.dispose()
      await personalMemory.shutdownAndClose()
      await launched.dispose()
    },
  }
}
