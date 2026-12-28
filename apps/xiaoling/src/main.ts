import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve as resolvePath } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAT_DEFAULT_MODEL, DEEPSEEK_API_KEY_ENV, DEEPSEEK_PROVIDER } from '@personal/runtime-core/chat-layers'
import { startBackupRuntime, type BackupRuntime } from '@personal/runtime-core/backup-runtime'
import { defaultExtraDatabases, SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME, SNAPSHOT_ASSISTANT_CALENDAR_DB_FILENAME } from '../../../packages/core-services/backup/src/index.ts'
import { SessionId } from '@personal/runtime-core/chat-contract'
import { createEngineKeychain, hydrateConfiguredProviderCredentials } from '@personal/runtime-core/credential-chain'
import { createCredentialAdminPort } from '@personal/runtime-core/credential-admin'
import { applyEnvFirstCredentials } from '@personal/runtime-core/credentials-wiring'
import { friendDefaultRouteToSeed, friendReferenceSpentCny, lastAssistantMessageTime, wireFriendMode } from '@personal/runtime-core/friend-mode-wiring'
import { memoryModelStreamFromContext } from '@personal/runtime-core/memory-model'
import { ProviderRegistry } from '@personal/runtime-core/model-providers'
import { createPersonalMemoryModelRunner, recordPersonalMemoryUsageToDomain } from '@personal/runtime-core/personal-memory-wiring'
import {
  buildProviderRoutes,
  providerRouteDiagnosticLines,
  readConfiguredProviders,
  syncProviderRoutes,
} from '@personal/runtime-core/provider-wiring'
import {
  frontendStaticLayer,
  openWebDefaultSession,
  WEB_DEFAULT_PORT,
  WEB_DEFAULT_SESSION_ID,
  webAuthLayer,
  webPasscodeConfigured,
} from '@personal/runtime-core/web-layers'
import type { Context } from '@personal/runtime-core/composition'
import { DocumentReaderService } from '../../../packages/core-services/document-reader/src/index.ts'
import { FRIEND_MODE_ENV, isFriendCustomProviderConfig, validateFriendProviderBaseUrl } from '../../../packages/core-services/friend-mode/src/index.ts'
import { sessionDisplayTitleOf } from '../../../packages/core-services/event-bus/src/session-service.ts'
import { composeXiaoling, ensureXiaolingMainSession, type XiaolingApp } from './compose.ts'
import { seedBriefing } from './briefing.ts'
import { transcribeHandler, type ShareCapture } from './capture.ts'
import { probeRasterImageHeader } from '../../../packages/core-services/document-reader/src/index.ts'
import { registerXiaolingPwaRoutes } from './pwa-static.ts'

const binName = 'xiaoling'
const PASSCODE_ENV_KEYS = ['WEB_ACCESS_PASSCODE', 'WEB_ACCESS_PASSCODE_HASH'] as const
export const XIAOLING_HOME_ENV = 'XIAOLING_HOME'
export const XIAOLING_DIST_INDEX = fileURLToPath(new URL('../../../xiaoling-web/dist/index.html', import.meta.url))

/** 在加载凭证和模型路由之前，清除旧版复制进朋友目录的主人渠道和不安全地址。 */
export function pruneFriendProviders(path: string, allowPrivateBaseUrl: boolean): void {
  try {
    const removed = new ProviderRegistry({ path }).pruneCustom((id, entry) =>
      isFriendCustomProviderConfig(id, entry.apiKeyEnv) &&
      (allowPrivateBaseUrl || validateFriendProviderBaseUrl(entry.baseURL, false) === null))
    if (removed.length > 0) process.stderr.write(`friend-mode: 已清理旧模型渠道 ${removed.join(', ')}\n`)
  } catch {
    // 损坏文件保留原样，交给 readConfiguredProviders 回退内置渠道。
    process.stderr.write('friend-mode: 无法清理旧模型配置，已保留原文件\n')
  }
}

export function reconcileFriendRoutes(app: Pick<XiaolingApp, 'store' | 'runtime'>, defaultSessionId: string, env: NodeJS.ProcessEnv): void {
  if (env[FRIEND_MODE_ENV] !== '1') return
  const { mainSessionId } = ensureXiaolingMainSession(app.store)
  for (const sid of new Set([mainSessionId, defaultSessionId])) {
    if (sid === null) continue
    const route = friendDefaultRouteToSeed(env, app.store, sid, (sel) => app.runtime.isAllowedFriendModelTarget(sel.routeId))
    if (route === null) continue
    try {
      app.runtime.setModelSelection(sid, route)
      process.stderr.write(`friend-mode: 会话 ${sid} 已切换至 ${route}\n`)
    } catch {
      process.stderr.write(`friend-mode: 会话 ${sid} 默认模型设置失败\n`)
    }
  }
}

/** 微信入站可能尚未写入对话。两边独立读取，任一失败仍可使用另一边的时间。 */
export function xiaolingLastActiveAt(app: {
  store: XiaolingApp['store']
  assistantChannels: { bootstrap(): { account: { lastInboundAt: number | null } } }
}): number | null {
  const messageTime = lastAssistantMessageTime(app.store) ?? 0
  let inboundTime = 0
  try {
    inboundTime = app.assistantChannels.bootstrap().account.lastInboundAt ?? 0
  } catch {
    // 微信通道暂不可读，保留对话时间。
  }
  const latest = Math.max(messageTime, Number.isFinite(inboundTime) ? inboundTime : 0)
  return Number.isFinite(latest) && latest > 0 ? Math.floor(latest) : null
}

interface ImageConnection {
  fetch: { register(route: { path: string; methods: ['GET']; requestBody: 'buffered'; fetch: ReturnType<typeof sessionImageHandler> }): () => Promise<void> }
}

export function registerSessionImageRoute(connection: ImageConnection, app: Awaited<ReturnType<typeof composeXiaoling>>) {
  return connection.fetch.register({
    path: '/api/session-image', methods: ['GET'], requestBody: 'buffered', fetch: sessionImageHandler(app),
  })
}

// 与 session-file 同一 connection.fetch 鉴权入口。只允许当前账号的主对话。
export function sessionImageHandler(app: Pick<Awaited<ReturnType<typeof composeXiaoling>>, 'store' | 'readSessionImage'>) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'GET') return new Response(null, { status: 405 })
    const params = new URL(request.url).searchParams
    const session = params.get('sessionId')
    const id = params.get('attachmentId')
    if (!session || !id || !/^sha256:[a-f0-9]{64}$/u.test(id) || !/^[a-zA-Z0-9_:-]{1,160}$/u.test(session)
      || params.getAll('sessionId').length !== 1 || params.getAll('attachmentId').length !== 1) {
      return new Response(null, { status: 400 })
    }
    if (session === ensureXiaolingMainSession(app.store, { readOnly: true }).mainSessionId) {
      const image = await app.readSessionImage(session, id).catch(() => undefined)
      if (image) return new Response(new Uint8Array(image.bytes), { headers: {
        'Content-Type': image.mediaType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600',
      } })
    }
    return new Response(null, { status: 404 })
  }
}

interface CaptureConnection {
  fetch: { register(route: { path: string; methods: ['POST'] | ['GET']; requestBody: 'streaming' | 'buffered'
    fetch: (req: Request) => Promise<Response> }): () => Promise<void> }
}
export function registerCaptureRoutes(ctx: { connection: CaptureConnection; webServer: { register(route: ShareCapture['route']): () => void } },
  app: Pick<Awaited<ReturnType<typeof composeXiaoling>>, 'assistantStt' | 'shareCapture' | 'assistantClippings'>) {
  const audio = ctx.connection.fetch.register({
    path: '/api/assistant/transcribe', methods: ['POST'], requestBody: 'streaming', fetch: transcribeHandler(app.assistantStt),
  })
  const image = ctx.connection.fetch.register({
    path: '/api/assistant/clipping-image', methods: ['GET'], requestBody: 'buffered', fetch: async req => {
      const data = app.assistantClippings.image(new URL(req.url).searchParams.get('id') ?? '')
      const type = data && probeRasterImageHeader(data)?.mediaType
      if (!data || !type) return new Response(null, { status: 404 })
      return new Response(new Uint8Array(data), { headers: { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
    },
  })
  const share = ctx.webServer.register(app.shareCapture.route)
  return async () => { share(); await Promise.all([audio(), image()]) }
}

export function xiaolingBackupOptions(home: string) {
  const dbPath = join(home, 'engine.db')
  return {
    dbPath,
    backupDir: join(home, 'backups'),
    workspaceDir: join(home, 'workspace'),
    extraDatabases: [
      ...defaultExtraDatabases(dbPath),
      ...[SNAPSHOT_ASSISTANT_SKILLS_DB_FILENAME, SNAPSHOT_ASSISTANT_CALENDAR_DB_FILENAME, 'assistant-tasks.db', 'assistant-notifications.db', 'assistant-connectors.db', 'assistant-approvals.db', 'assistant-channels.db', 'assistant-clippings.db', 'assistant-daily.db', 'assistant-watches.db']
        .map(name => ({ name, path: join(home, name) })),
    ],
    extraDirs: [
      { name: 'artifacts', path: join(home, 'artifacts') },
      { name: 'attachments', path: join(home, 'attachments'), skipDirs: ['parsed-cache'] },
    ],
  }
}

export function xiaolingDistBuilt(): boolean {
  return existsSync(XIAOLING_DIST_INDEX)
}

type LaunchEnvironmentSnapshot = ReturnType<typeof loadLayeredEnv>

function envFileDeclaresPasscode(dir: string): boolean {
  let content: string
  try {
    content = readFileSync(resolvePath(dir, '.env'), 'utf8')
  } catch {
    return false
  }
  return content.split(/\r?\n/u).some((line) => {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#')) return false
    return PASSCODE_ENV_KEYS.some((key) => new RegExp(`^(?:export\\s+)?${key}\\s*=`, 'u').test(trimmed))
  })
}

function passcodeDeclaredInEnvFiles(home?: string): boolean {
  const dirs = [process.cwd()]
  if (typeof home === 'string' && home.length > 0) dirs.push(home)
  try {
    dirs.push(resolveDshHome())
  } catch {
    // 只探测项目层
  }
  return dirs.some((dir) => envFileDeclaresPasscode(dir))
}

function loadLaunchEnvironment(): LaunchEnvironmentSnapshot | undefined {
  try {
    return loadLayeredEnv(binName, process.cwd())
  } catch (error) {
    process.stderr.write(`${binName}: warning: .env 分层加载失败，仅使用进程环境：${error instanceof Error ? error.message : String(error)}\n`)
    return undefined
  }
}

async function waitForExitSignal(): Promise<NodeJS.Signals> {
  return new Promise<NodeJS.Signals>((resolve) => {
    const stop = (signal: NodeJS.Signals): void => resolve(signal)
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  })
}

export function parseArgValue(argv: readonly string[], name: string): string | undefined {
  const index = argv.findIndex((arg) => arg === name || arg.startsWith(`${name}=`))
  if (index === -1) return undefined
  return argv[index]?.startsWith(`${name}=`) ? argv[index]?.slice(name.length + 1) : argv[index + 1]
}

function parsePort(argv: readonly string[]): number {
  const raw = parseArgValue(argv, '--port')
  if (raw === undefined) return WEB_DEFAULT_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port 需要 0..65535 的整数，收到 ${JSON.stringify(raw)}`)
  }
  return port
}

export function resolveXiaolingHome(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): string {
  const raw = parseArgValue(argv, '--home') ?? env[XIAOLING_HOME_ENV]
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(`需要指定晓灵数据目录：--home <目录> 或环境变量 ${XIAOLING_HOME_ENV}`)
  }
  return resolvePath(raw.trim())
}

function parseTrustedHosts(raw: string | undefined): string[] {
  if (typeof raw !== 'string') return []
  return raw.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  let port: number
  let home: string
  try {
    port = parsePort(argv)
    home = resolveXiaolingHome(argv)
  } catch (error) {
    process.stderr.write(`${binName}: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }

  const passcodeMayBeEnabled = PASSCODE_ENV_KEYS.some((key) => process.env[key] !== undefined) || passcodeDeclaredInEnvFiles(home)
  const launchEnvironment = passcodeMayBeEnabled ? loadLaunchEnvironment() : undefined
  let passcodeEnabled: boolean
  try {
    passcodeEnabled = webPasscodeConfigured()
  } catch (error) {
    process.stderr.write(`${binName}: 访问口令配置无效，启动已中止：${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
  const trustedHosts = [...new Set(parseTrustedHosts(process.env.WEB_TRUSTED_HOSTS))]

  const friendMode = process.env[FRIEND_MODE_ENV] === '1'
  const allowPrivateBaseUrl = process.env.WP4_STUB_MODE !== undefined
  const providersPath = join(home, 'providers.json')
  if (friendMode) pruneFriendProviders(providersPath, allowPrivateBaseUrl)
  const keychain = createEngineKeychain()
  const configured = readConfiguredProviders({ path: providersPath })
  if (configured.error !== undefined) {
    const detail = friendMode ? '' : `：${configured.error}`
    process.stderr.write(`${binName}: warning: 模型配置读取失败，退回内置 DeepSeek 路由${detail}\n`)
  }
  const hydrated = (await hydrateConfiguredProviderCredentials(configured.refs, { keychain })).hydrated
  const builtRoutes = configured.table === undefined ? undefined : buildProviderRoutes(configured.table)
  for (const line of builtRoutes === undefined ? [] : providerRouteDiagnosticLines(builtRoutes.diagnostics)) {
    process.stderr.write(`${binName}: ${line}\n`)
  }

  let disposeFriendMode: ReturnType<typeof wireFriendMode>
  let startupModel = { provider: DEEPSEEK_PROVIDER, model: CHAT_DEFAULT_MODEL }
  let sharedDeepSeekKey: string | null = null
  // 记忆整理的模型与记账在组合建好后才能接上；先占位，组合后回填。
  let memoryUsageSink: ((usage: unknown, meta?: { sessionId?: string; providerId?: string; modelId?: string }) => void) | undefined
  let memoryRunner: ReturnType<typeof createPersonalMemoryModelRunner>
  let effectiveModelOf: ((sid?: string) => { provider: string; model: string }) | undefined

  const app = await composeXiaoling({
    home,
    port,
    ...(trustedHosts.length === 0 ? {} : { trustedHosts }),
    ...(builtRoutes === undefined ? {} : { providerRoutes: builtRoutes.routes }),
    modelProvidersPath: providersPath,
    searchProvider: {
      fallbackKeyResolver: (provider) => (
        provider === 'deepseek' && sharedDeepSeekKey !== null
          ? { apiKey: sharedDeepSeekKey, source: 'shared' }
          : null
      ),
    },
    friendMode,
    reserveOwnerFallbackTurn: () => disposeFriendMode?.reserveTurn?.().ok === true,
    defaultModel: () => startupModel,
    extraLayers: [
      passcodeEnabled
        ? webAuthLayer({ distIndex: XIAOLING_DIST_INDEX, ...(trustedHosts.length === 0 ? {} : { trustedHosts }) })
        : frontendStaticLayer({ distIndex: XIAOLING_DIST_INDEX }),
    ],
    memoryRunModel: async (input) => {
      if (memoryRunner === undefined) throw new Error('记忆整理模型尚未就绪')
      return memoryRunner(input)
    },
    memoryOnUsage: (usage, meta) => memoryUsageSink?.(usage, meta),
    schedule: {
      unifiedMainSession: true,
      createResultSession: async () => {
        const main = ensureXiaolingMainSession(app.store).mainSessionId
        if (main !== null) return main
        const created = await app.bus.sessionCreate('晓灵对话', { origin: 'assistant' })
        return ensureXiaolingMainSession(app.store).mainSessionId ?? created.sessionId
      },
      inspectDispatch: inputId => {
        const task = app.assistantTasks.findByIdempotencyKey(inputId)
        if (!task) return { state: 'missing' }
        const state = task.status === 'done' ? 'completed'
          : task.status === 'failed' || task.status === 'cancelled' ? 'failed'
          : task.status === 'queued' ? 'enqueued' : 'running'
        return { state, taskId: task.id, detail: task.errorFriendly ?? (task.summary || undefined) }
      },
      deliverAiTask: ({ sessionId, inputId, scheduleId, title, instruction, text }) => {
        const task = app.assistantTasks.dispatch({
          idempotencyKey: inputId,
          source: 'schedule',
          scheduleId: scheduleId ?? null,
          sourceSessionId: sessionId,
          sourceSessionTitle: sessionDisplayTitleOf(app.store, sessionId),
          title: title !== undefined && title.trim().length > 0 ? `定时 · ${title.trim()}` : '定时 AI 任务',
          goal: instruction !== undefined && instruction.trim().length > 0 ? instruction : text,
          sourceTurn: null,
        })
        return { status: 'enqueued', taskId: task.id }
      },
      onError: (error) => {
        process.stderr.write(`${binName}: warning: 定时任务：${error instanceof Error ? error.message : String(error)}\n`)
      },
    },
    channels: {
      // 旧绑定启动即可能收到消息，等朋友额度守卫与默认模型均就绪再恢复收信。
      deferStart: friendMode,
      beforeInput: ({ sessionId }) => disposeFriendMode?.reserveTurn?.(sessionId)
        ?? (friendMode ? { ok: false, message: '晓灵正在启动，请稍后再发一次。' } : { ok: true }),
    },
    backgroundTasks: {
      beforeStart: ({ sourceSessionId }) => {
        const reservation = disposeFriendMode?.reserveTurn?.(sourceSessionId)
        if (reservation !== undefined && !reservation.ok) {
          return { ok: false, message: reservation.message, tech: 'FRIEND_TURN_QUOTA_EXCEEDED' }
        }
        return {
          ok: true,
          ...(reservation?.release === undefined ? {} : { release: reservation.release }),
        }
      },
      onError: (error) => {
        process.stderr.write(`${binName}: warning: 后台任务：${error instanceof Error ? error.message : String(error)}\n`)
      },
    },
    documentReaderFactory: (attachments) => new DocumentReaderService({
      attachments,
      cacheDir: join(home, 'attachments', 'v1', 'parsed-cache'),
    }),
  })
  const ctx = app.ctx as Context & {
    agents: Parameters<typeof openWebDefaultSession>[0]['agents']
    sessionPersistence?: Parameters<typeof openWebDefaultSession>[0]['persistence']
    agentDefaultModel?: { currentSelection(): { provider: string; model: string; reasoningEffort?: string } }
    credentials?: Parameters<typeof createCredentialAdminPort>[0]['seam']
    webServer: { getOrigin(): string; register(route: ShareCapture['route']): () => void }
    connection: CaptureConnection & ImageConnection & { authenticatedUrl(url: string): string }
  }

  let handle: Awaited<ReturnType<typeof openWebDefaultSession>>['handle'] | undefined
  let backup: BackupRuntime | undefined
  let disposeCapture: (() => Promise<void>) | undefined
  let disposeImages: (() => Promise<void>) | undefined
  let disposePwaRoutes: (() => void) | undefined
  try {
    if (!friendMode && process.env.XIAOLING_DISABLE_BACKUP !== '1') {
      backup = startBackupRuntime(xiaolingBackupOptions(home))
    }
    if (launchEnvironment !== undefined) ctx.provide('launchEnvironment', launchEnvironment)

    const credentials = applyEnvFirstCredentials(ctx, {
      keychain,
      ...(Object.keys(hydrated).length === 0 ? {} : { hydrated }),
    })
    if (!credentials.applied) process.stderr.write(`${binName}: warning: ${credentials.reason ?? 'credentials 读面未替换'}\n`)
    const chain = credentials.chain
    const info = await chain.describe(DEEPSEEK_API_KEY_ENV)
    const readSharedDeepSeekKey = async (): Promise<string | null> => {
      try {
        const direct = (await chain.resolve(DEEPSEEK_API_KEY_ENV))?.value?.trim() ?? ''
        if (direct.length > 0) return direct
        const table = app.runtime.modelProviders.table()
        for (const [id, entry] of Object.entries(table)) {
          const isDeepSeekOfficial = id === 'deepseek'
            || (typeof entry.baseURL === 'string' && /(?:^|\/\/|\.)deepseek\.com(?:\/|:|$)/iu.test(entry.baseURL))
          if (!isDeepSeekOfficial || typeof entry.apiKeyEnv !== 'string' || entry.apiKeyEnv.trim().length === 0) continue
          const resolved = (await chain.resolve(entry.apiKeyEnv.trim()))?.value?.trim() ?? ''
          if (resolved.length > 0) return resolved
        }
      } catch {
        return null
      }
      return null
    }
    sharedDeepSeekKey = await readSharedDeepSeekKey()
    if (!info.configured) {
      process.stderr.write(`${binName}: 还没有配置模型凭证：已继续启动；可在网页「设置 → 模型」配置后再发送。\n`)
    }

    const selection = ctx.agentDefaultModel?.currentSelection() ?? { provider: DEEPSEEK_PROVIDER, model: CHAT_DEFAULT_MODEL }
    startupModel = { provider: selection.provider, model: selection.model }

    // 后台整理记忆：按会话的实际模型走（朋友切到自己 API 时不花主人的钱），用量落晓灵账本。
    effectiveModelOf = (sid) => (friendMode && typeof sid === 'string' && sid.length > 0
      ? app.runtime.effectiveSessionModel(sid)
      : startupModel)
    memoryUsageSink = (usage, meta) => {
      const target = meta?.providerId !== undefined && meta?.modelId !== undefined
        ? { provider: meta.providerId, model: meta.modelId }
        : effectiveModelOf!(meta?.sessionId)
      recordPersonalMemoryUsageToDomain({
        domain: app.domain,
        providerId: target.provider,
        modelId: target.model,
        usage,
        ...(meta?.sessionId === undefined ? {} : { sessionId: meta.sessionId }),
      })
    }
    const memoryStream = memoryModelStreamFromContext(ctx)
    memoryRunner = createPersonalMemoryModelRunner({
      ...(memoryStream === undefined ? {} : { stream: memoryStream }),
      provider: startupModel.provider,
      model: startupModel.model,
      resolveTarget: (sid) => effectiveModelOf!(sid),
      onUsage: (usage, meta) => memoryUsageSink?.(usage, meta),
    })

    const opened = await openWebDefaultSession({
      sessionId: WEB_DEFAULT_SESSION_ID,
      agentOptions: {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort as never }),
      },
      agents: ctx.agents,
      ...(ctx.sessionPersistence === undefined ? {} : { persistence: ctx.sessionPersistence }),
    })
    handle = opened.handle

    // 模型增删改与凭证写入：保存后把新路由提交给运行中的模型服务。
    const adminPort = createCredentialAdminPort({
      registry: app.runtime.modelProviders,
      chain,
      keychain,
      seam: ctx.credentials!,
      credentialsPath: join(home, 'credentials.yaml'),
    })
    const resync = async (): Promise<void> => {
      const result = await syncProviderRoutes(ctx, app.runtime.modelProviders.table())
      for (const line of providerRouteDiagnosticLines(result.diagnostics)) process.stderr.write(`${binName}: ${line}\n`)
      if (!result.applied && result.reason !== undefined) process.stderr.write(`${binName}: warning: ${result.reason}\n`)
    }
    ;(app.bus as unknown as { setProviderAdmin(port: unknown): void }).setProviderAdmin({
      ...adminPort,
      writeCredential: async (input: Parameters<typeof adminPort.writeCredential>[0]) => {
        const result = await adminPort.writeCredential(input)
        app.runtime.invalidateModelHealthCache()
        sharedDeepSeekKey = await readSharedDeepSeekKey()
        return result
      },
      createProvider: async (input: Parameters<typeof adminPort.createProvider>[0]) => {
        const result = await adminPort.createProvider(input)
        await resync()
        app.runtime.invalidateModelHealthCache()
        sharedDeepSeekKey = await readSharedDeepSeekKey()
        return result
      },
      updateProvider: async (id: string, input: Parameters<typeof adminPort.createProvider>[0]) => {
        const result = await adminPort.updateProvider(id, input)
        await resync()
        app.runtime.invalidateModelHealthCache()
        sharedDeepSeekKey = await readSharedDeepSeekKey()
        return result
      },
      removeProvider: async (id: string) => {
        await adminPort.removeProvider(id)
        await resync()
        app.runtime.invalidateModelHealthCache()
        sharedDeepSeekKey = await readSharedDeepSeekKey()
      },
    })

    // 朋友模式（网关拉起的朋友引擎）/ 主人「朋友管理」入口。
    disposeFriendMode = wireFriendMode({
      ctx: ctx as unknown as Parameters<typeof wireFriendMode>[0]['ctx'],
      bus: app.bus as unknown as Parameters<typeof wireFriendMode>[0]['bus'],
      store: app.store,
      engineDir: home,
      getSpentCny: () => friendReferenceSpentCny(app.runtime.costMetering, (p) => app.runtime.isFriendCustomProvider(p)),
      getLastActiveAt: () => xiaolingLastActiveAt(app),
      isOwnerModelSession: (sid) => app.runtime.isFriendOwnerPaidProvider(app.runtime.effectiveSessionModel(sid).provider),
      isOwnerModelProvider: (p) => app.runtime.isFriendOwnerPaidProvider(p),
      isAllowedModelTarget: (rawTarget) => app.runtime.isAllowedFriendModelTarget(rawTarget),
      allowPrivateBaseUrl,
      log: (line) => process.stderr.write(line.startsWith('friend-mode:') ? `${line}\n` : `${binName}: ${line}\n`),
    })
    if (friendMode) {
      reconcileFriendRoutes(app, String(handle.agent.id), process.env)
      app.assistantChannels.start()
    }
    await seedBriefing(home, friendMode, app.assistantSchedule)
    app.assistantWatches.start()
    app.assistantSchedule.start()
    disposeCapture = registerCaptureRoutes(ctx, app)
    disposeImages = registerSessionImageRoute(ctx.connection, app)
    disposePwaRoutes = registerXiaolingPwaRoutes(ctx.webServer as unknown as Parameters<typeof registerXiaolingPwaRoutes>[0], XIAOLING_DIST_INDEX)
    const topic = (app.bus as unknown as { expose(id: unknown): string }).expose(handle.agent.id)
    const origin = ctx.webServer.getOrigin()
    const browserUrl = ctx.connection.authenticatedUrl(`${origin}/`)
    const { publishStartupLogin } = await import('@personal/web-auth/startup')
    publishStartupLogin({ name: binName, origin, passcode: passcodeEnabled, browserUrl })
    process.stdout.write(
      `${binName}: 晓灵就绪 · 数据目录 ${home} · ${origin}\n`
      + `${binName}: 会话 ${String(SessionId(String(handle.agent.id)))}（${opened.restored ? `恢复既有会话，库内 ${opened.eventCount} 条事件` : '新建会话'}）· 主题 ${topic} · 模型 ${selection.provider}/${selection.model}（凭证 ${info.source ?? '未配置'}）\n`
      + (passcodeEnabled ? `${binName}: 固定口令登录已启用：请访问 ${origin}/login\n` : '')
      + (xiaolingDistBuilt() ? '' : `${binName}: 还没有前端产物 ${XIAOLING_DIST_INDEX}，先 pnpm --filter @personal/xiaoling-web run build。\n`)
      + `${binName}: Ctrl+C 退出。\n`,
    )

    const signal = await waitForExitSignal()
    process.stdout.write(`${binName}: 收到 ${signal}，正在收尾…\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${binName}: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  } finally {
    await disposeCapture?.()
    await disposeImages?.()
    disposePwaRoutes?.()
    backup?.stop()
    disposeFriendMode?.()
    await handle?.dispose()
    await app.dispose()
  }
}

const entryPath = process.argv[1]
if (entryPath !== undefined && resolvePath(entryPath) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main()
}
