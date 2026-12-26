import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { CompositionLayer } from './composition.ts'
import type { PiAiProviderRoute } from './model-llm-routes.ts'

export const CHAT_BASE_URL = pathToFileURL(join(import.meta.dirname, '..', 'package.json')).href

/** DeepSeek 官方 provider route 的键名；llm-pi-ai 的 `providers` 字典键即路由名。 */
export const DEEPSEEK_PROVIDER = 'deepseek'
/** 路由声明的凭证引用（环境变量名）；文件未存该引用时由环境层兜底。 */
export const DEEPSEEK_API_KEY_ENV = 'DEEPSEEK_API_KEY'
/** DeepSeek 官方端点（2026-10 核实）。 */
export const DEEPSEEK_BASE_URL = 'https://api.deepseek.com'

export const DEEPSEEK_MODELS = [
  {
    id: 'deepseek-flash',
    name: 'DeepSeek Flash',
    contextWindow: 1_048_576,
    maxTokens: 393_216,
    reasoningEfforts: { off: 'off', low: 'low', high: 'high', max: 'max' },
  },
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro',
    contextWindow: 1_048_576,
    maxTokens: 393_216,
    reasoningEfforts: { off: 'off', low: 'low', high: 'high', max: 'max' },
  },
] as const

/** 默认模型：deepseek-flash（agent-default-model 行的配置）。 */
export const CHAT_DEFAULT_MODEL = 'deepseek-flash'

export const LEGACY_CHAT_PROVIDERS: Readonly<Record<string, PiAiProviderRoute>> = Object.freeze({
  [DEEPSEEK_PROVIDER]: {
    displayName: 'DeepSeek',
    apiKeyEnv: DEEPSEEK_API_KEY_ENV,
    api: 'openai-completions',
    baseURL: DEEPSEEK_BASE_URL,
    models: DEEPSEEK_MODELS.map((model) => ({ ...model })),
  },
})

/** 凭证文件：本工程的引擎私有目录，不借用 dsh 自己的 ~/.dsh。 */
export function defaultCredentialsPath(): string {
  return join(homedir(), '.agent_engine', 'credentials.yaml')
}

/**
 * 启动审计的必需服务：缺任何一个都 fail loud。
 * `authorization` 刻意不在名单里：它是 llm-pi-ai 的可选注入（OAuth 类流程才用），
 * 装上但缺席不影响纯 api-key 对话；它的存在由 V1 的组合投影逐行断言。
 */
export const CHAT_REQUIRED_SERVICES = [
  'sessions',
  'llm',
  'agents',
  'tools',
  'systemPrompt',
  'sessionProjections',
  'credentials',
] as const

export interface ChatLayersOptions {
  /** 凭证文件路径；测试传临时目录，绝不碰用户家目录。 */
  credentialsPath?: string
  /**
   * 凭证文件热重载。默认关闭：单进程 REPL 每轮请求都现取凭证，
   * 常驻 watcher 只会多一个需要收尾的句柄。
   */
  watchCredentials?: boolean
  persistence?: PersistenceLayersOptions
  providerRoutes?: Readonly<Record<string, PiAiProviderRoute>>
}

/**
 * 方案 15 T01 的两个 Bundle 模块（本文件 URL，零构建 ESM）。
 *
 * 为什么用 file URL 而不是新 workspace 包：这些 Bundle 为共享运行时内部
 * 文件（改 workspace 包 / package.json 会扩大契约面）；Cordis 的 loader 对非相对 specifier
 * 直接 `import(name)`，file URL 因此与裸包名等价，且测试 / 生产同一入口。
 */
export const SESSION_INBOX_MODULE = new URL('./session-inbox.ts', import.meta.url).href
export const SESSION_CONTEXT_MODULE = new URL('./session-context.ts', import.meta.url).href
/**
 * 第三阶段 D7：旁问 / undo·redo / 外部编辑器的 Bundle。
 * 与 session-context 同口径：file URL 直挂，不新增 workspace 包 / 依赖。
 */
export const CONVERSATION_COMMANDS_MODULE = new URL('./conversation-commands.ts', import.meta.url).href

/** 引擎私有目录（与凭证文件同一口径，不借用 dsh 自己的 ~/.dsh）。 */
export function engineHome(): string {
  return join(homedir(), '.agent_engine')
}

export function defaultSpillRoot(): string {
  return join(engineHome(), 'spill')
}

export function defaultWatchdogEvidenceRoot(): string {
  return join(engineHome(), 'watchdog')
}

export function defaultMemoryProjectionRoot(): string {
  return join(engineHome(), 'memory', 'projections')
}

export function defaultSkillsRoot(): string {
  return join(engineHome(), 'skills')
}

export function defaultAttachmentHome(): string {
  return engineHome()
}

/** 持久化 11 行的配置面；省略即为插件的默认值（`~/.agent_engine/...`）。 */
export interface PersistenceLayersOptions {
  /** 库文件路径（唯一持久真源）。 */
  dbPath?: string
  /** 压缩原文导出目录。 */
  artifactsDir?: string
  spillRoot?: string
  attachmentHome?: string
  mcp?: McpLayersOptions
  ptc?: PtcLayersOptions
  /**
   * K1：Obsidian 知识库 Bundle 的配置面。
   *
   * 组合行**无条件保留**（chat / web 各 +1 行）：服务存在但未绑定时不读任何笔记，
   * 只是 RPC / 工具就绪。测试注入临时 homeDir（发现候选根绝不指向真实家目录）并
   * 关掉 watcher / 对账以保持确定性。
   */
  vault?: {
    homeDir?: string
    watch?: boolean
    debounceMs?: number
    reconcileIntervalMs?: number
    maxFileBytes?: number
  }
  /**
   * 第三阶段 D7：conversation-commands 配置。
   * `promptEditor` 只有 chat / 桌面受控通道可开；web 入口故意不传（默认 false）。
   */
  conversationCommands?: {
    promptEditor?: boolean
    editorTimeoutMs?: number
    sideQuestionTimeoutMs?: number
    sideQuestionMaxTokens?: number
  }
}

/** MCP 组合行的配置面（测试传临时配置文件；生产不传 = ~/.agent_engine/mcp-servers.json）。 */
export interface McpLayersOptions {
  configPath?: string
  /** 单次 tools/call 的默认超时（毫秒）。 */
  toolCallTimeoutMs?: number
  /** 单 server 启动（连接 + 工具发现）超时；超时按该 server 启动失败 contain（修单 F11）。 */
  startTimeoutMs?: number
}

/** PTC Python 运行时的配置面（省略即上游默认：cpu 60s / 墙钟 600s / 输出 64K·32K）。 */
export interface PtcLayersOptions {
  pythonBin?: string
  /** 默认 cwd + Seatbelt 写边界。 */
  workspaceRoot?: string
  /** 引擎私有目录（spill / terminal-logs 的只读放行根）；默认 `<home>/.agent_engine`。 */
  engineHome?: string
  /**
   * 网络策略：插件配置默认 deny（不随会话自主权档位——`run_code` 不在四档裁决面，
   * 见 STATUS 候选区「PTC 不在决策/审计面」）。
   */
  network?: 'deny' | 'allow'
  cpuSeconds?: number
  maxWallMs?: number
  maxLogBytes?: number
  maxValueBytes?: number
  graceMs?: number
}

export const PERSISTENCE_REQUIRED_SERVICES = [
  'sessionPersistence',
  'tokenMeter',
  'compaction',
  // 方案 15 T01：持久输入队列与上下文服务（缺任一 = 组合 fail loud）。
  'sessionInbox',
  'sessionContext',
  'commands',
  'mcpBridge',
  // 第三阶段 D7：旁问 / undo-redo（缺行 = 网页命令端点不可用，必须启动审计发现）。
  'conversationCommands',
] as const

/** 对话内核的必需服务：默认 7 个；启用持久化时再追加持久化 8 个（审计要能发现缺行）。 */
export function chatRequiredServices(options: { persistence?: boolean } = {}): readonly string[] {
  return options.persistence === true
    ? [...CHAT_REQUIRED_SERVICES, ...PERSISTENCE_REQUIRED_SERVICES]
    : CHAT_REQUIRED_SERVICES
}

export function persistenceLayer(options: PersistenceLayersOptions = {}, workbench = true): CompositionLayer {
  const config: Record<string, string> = {}
  if (options.dbPath !== undefined) config.dbPath = options.dbPath
  if (options.artifactsDir !== undefined) config.artifactsDir = options.artifactsDir
  return {
    label: 'persistence',
    patches: [
      {
        insert: [
          { id: 'persistence', name: '@personal/persistence', config },
          { id: 'token-meter', name: '@deepseek-ai/dsh-token-meter' },
          { id: 'tool-result-pruner', name: '@deepseek-ai/dsh-compaction-tool-result-pruner' },
          /**
           * 方案 15 T01：`compaction` seam 由 `session-context` Bundle 提供——
           * 仍是 dsh-compaction 的服务位与 durable 事务，只把 `summarize()` 钩子换成
           * OpenCode V2 原文提示词；同 Bundle 提供 `sessionContext`（clear / status）。
           */
          { id: 'session-context', name: SESSION_CONTEXT_MODULE },
          /**
           * 第三阶段 D7：旁问 / 纯对话 undo-redo / REPL 外部编辑器。
           * 只提供 `ctx.conversationCommands` 与四个命令注册，不接管任务 / Run 主链。
           */
          {
            id: 'conversation-commands',
            name: CONVERSATION_COMMANDS_MODULE,
            config: {
              promptEditor: options.conversationCommands?.promptEditor === true,
              ...(options.conversationCommands?.editorTimeoutMs === undefined
                ? {}
                : { editorTimeoutMs: options.conversationCommands.editorTimeoutMs }),
              ...(options.conversationCommands?.sideQuestionTimeoutMs === undefined
                ? {}
                : { sideQuestionTimeoutMs: options.conversationCommands.sideQuestionTimeoutMs }),
              ...(options.conversationCommands?.sideQuestionMaxTokens === undefined
                ? {}
                : { sideQuestionMaxTokens: options.conversationCommands.sideQuestionMaxTokens }),
            },
          },
          /**
           * 持久输入队列：先接纳后送达（STEER 安全点 / QUEUE 轮末），不接管编排主链。
           * 放在 commands 之前：`session-context` 依赖它，Cordis 按 inject 等待，不靠数组顺序。
           */
          { id: 'session-inbox', name: SESSION_INBOX_MODULE },
          {
            id: 'spill-local',
            name: '@deepseek-ai/dsh-spill-local',
            config: { root: options.spillRoot ?? defaultSpillRoot() },
          },
          { id: 'spill-policy', name: '@deepseek-ai/dsh-spill-policy', config: { maxInlineTokens: 12_500 } },
          {
            id: 'attachments',
            name: '@deepseek-ai/dsh-attachment-local',
            config: {
              dshHome: options.attachmentHome ?? defaultAttachmentHome(),
              normalizedImageMaxDimension: 2_048,
            },
          },
          { id: 'commands', name: '@deepseek-ai/dsh-commands' },
          { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
          ...(workbench ? [
            {
              id: 'mcp-bridge',
              name: '@personal/mcp-bridge',
              config: {
                ...(options.mcp?.configPath === undefined ? {} : { configPath: options.mcp.configPath }),
                ...(options.mcp?.toolCallTimeoutMs === undefined ? {} : { toolCallTimeoutMs: options.mcp.toolCallTimeoutMs }),
                ...(options.mcp?.startTimeoutMs === undefined ? {} : { startTimeoutMs: options.mcp.startTimeoutMs }),
              },
            },
            {
              id: 'ptc-runtime-python',
              name: '@personal/ptc-runtime-python',
              config: {
                ...(options.ptc?.pythonBin === undefined ? {} : { pythonBin: options.ptc.pythonBin }),
                ...(options.ptc?.workspaceRoot === undefined ? {} : { workspaceRoot: options.ptc.workspaceRoot }),
                ...(options.ptc?.engineHome === undefined ? {} : { engineHome: options.ptc.engineHome }),
                ...(options.ptc?.network === undefined ? {} : { network: options.ptc.network }),
                ...(options.ptc?.cpuSeconds === undefined ? {} : { cpuSeconds: options.ptc.cpuSeconds }),
                ...(options.ptc?.maxWallMs === undefined ? {} : { maxWallMs: options.ptc.maxWallMs }),
                ...(options.ptc?.maxLogBytes === undefined ? {} : { maxLogBytes: options.ptc.maxLogBytes }),
                ...(options.ptc?.maxValueBytes === undefined ? {} : { maxValueBytes: options.ptc.maxValueBytes }),
                ...(options.ptc?.graceMs === undefined ? {} : { graceMs: options.ptc.graceMs }),
              },
            },
            /**
             * K1（第三阶段）：Obsidian 知识库只读接入。
             *
             * 为什么放在持久化层：它 inject `sessionPersistence` 取引擎库连接（绑定元数据是
             * 配置域真源）；无持久化的纯对话组合里没有它 = RPC available:false、工具不注册
             * （任务卡 §5.2 的降级口径）。回滚 = 删这一行。
             */
            {
              id: 'obsidian-vault',
              name: '@personal/bundle-obsidian-vault',
              config: {
                watch: options.vault?.watch ?? true,
                ...(options.vault?.homeDir === undefined ? {} : { homeDir: options.vault.homeDir }),
                ...(options.vault?.debounceMs === undefined ? {} : { debounceMs: options.vault.debounceMs }),
                ...(options.vault?.reconcileIntervalMs === undefined
                  ? {}
                  : { reconcileIntervalMs: options.vault.reconcileIntervalMs }),
                ...(options.vault?.maxFileBytes === undefined ? {} : { maxFileBytes: options.vault.maxFileBytes }),
              },
            },
          ] : []),
        ],
      },
    ],
  }
}

/**
 * 对话内核的单层 patch（沿用 hello-profile 的程序化组合模式）：
 * 一层插入全部插件行，行 id 用服务名语义化，config 只写这一层需要的覆盖值。
 * 顺序按依赖方向排列（llm ← pi-ai ← authorization；sessions ← agent-loop），
 * 真正的激活顺序由 Cordis 的 inject 等待决定，不由数组顺序决定。
 *
 * 启用持久化时在本层之后追加 `persistence` 层（见 {@link persistenceLayer}）。
 */
/** 主人版人设（用户验收要求：哥哥的个人 Agent「晓灵」）。 */
export const OWNER_PERSONA_PREFIX = '你是哥哥的个人 Agent，名叫晓灵。回答简洁、直接，用用户的语言作答。'
export const FRIEND_PERSONA_PREFIX = '你是用户的个人助手，名叫晓灵。回答简洁、直接，用用户的语言作答。'

export function friendChatOverrides(env: NodeJS.ProcessEnv = process.env): { personaPrefix: string; provider: string; model: string } {
  if (env.AGENT_FRIEND_MODE !== '1') return { personaPrefix: OWNER_PERSONA_PREFIX, provider: DEEPSEEK_PROVIDER, model: CHAT_DEFAULT_MODEL }
  const match = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._:-]+)$/u.exec(env.AGENT_FRIEND_DEFAULT_ROUTE?.trim() ?? '')
  return {
    personaPrefix: FRIEND_PERSONA_PREFIX,
    provider: match?.[1] ?? DEEPSEEK_PROVIDER,
    model: match?.[2] ?? CHAT_DEFAULT_MODEL,
  }
}

export function chatLayers(options: ChatLayersOptions = {}, workbench = true): CompositionLayer[] {
  const persona = friendChatOverrides()
  const credentialsPath = options.credentialsPath ?? defaultCredentialsPath()
  const providers = options.providerRoutes ?? LEGACY_CHAT_PROVIDERS
  const layers: CompositionLayer[] = [
    {
      label: 'chat-kernel',
      patches: [
        {
          insert: [
            { id: 'credentials', name: '@deepseek-ai/dsh-credentials-local', config: { path: credentialsPath, watch: options.watchCredentials ?? false } },
            { id: 'authorization', name: '@deepseek-ai/dsh-authorization' },
            { id: 'llm', name: '@deepseek-ai/dsh-llm' },
            {
              id: 'llm-pi-ai',
              name: '@deepseek-ai/dsh-llm-pi-ai',
              config: { providers },
            },
            { id: 'sessions', name: '@deepseek-ai/dsh-session' },
            { id: 'session-projection', name: '@deepseek-ai/dsh-session-projection' },
            { id: 'agents', name: '@deepseek-ai/dsh-agent' },
            { id: 'tools', name: '@deepseek-ai/dsh-tools' },
            {
              id: 'system-prompt',
              name: '@deepseek-ai/dsh-system-prompt',
              config: {
                // 关掉内核身份段（"You are an AI agent powered by DeepSeek Harness."），
                // 身份完全由 personaPrefix 决定（用户验收要求：哥哥的个人 Agent「晓灵」）。
                includeHarnessIdentity: false,
                personaPrefix: persona.personaPrefix,
              },
            },
            { id: 'agent-loop', name: '@deepseek-ai/dsh-agent-loop' },
            {
              id: 'agent-default-model',
              name: '@deepseek-ai/dsh-agent-default-model',
              config: { provider: persona.provider, model: persona.model },
            },
          ],
        },
      ],
    },
  ]
  if (options.persistence !== undefined) layers.push(persistenceLayer(options.persistence, workbench))
  return layers
}
