import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { AgentHandle, CreateAgentOptions, ResumeAgentOptions } from '@deepseek-ai/dsh-agent'
import { resolvePasscodeConfig } from '@personal/web-auth'
import { WEB_DEFAULT_SESSION_ID } from '@personal/event-bus/session-contract'
import { CHAT_BASE_URL, CHAT_REQUIRED_SERVICES, PERSISTENCE_REQUIRED_SERVICES, chatLayers, type PersistenceLayersOptions } from './chat-layers.ts'
import type { CompositionLayer } from './composition.ts'


export const WEB_BASE_URL = CHAT_BASE_URL

/** 监听地址：必须是具体 IP 字面量（webserver 拒绝 0.0.0.0 之类的通配地址）。 */
export const WEB_HOST = '127.0.0.1'
/** 0 = 交给操作系统分配随机端口（测试与默认入口都用它）。 */
export const WEB_DEFAULT_PORT = 0

export { WEB_DEFAULT_SESSION_ID }

/** 入口恢复默认会话所需的最小 agent 面（结构面，不 import dsh 具体 handle 类型）。 */
export type WebAgentOptions = CreateAgentOptions['agentOptions']

export interface WebSessionAgentsSeam {
  create(input: { sessionId: SessionId; agentOptions: WebAgentOptions }): Promise<AgentHandle>
  resume(input: { resumeSessionId: SessionId; agentOptions: WebAgentOptions }): Promise<AgentHandle>
}

export interface WebSessionPersistenceSeam {
  stat(id: SessionId): Promise<{ eventCount?: number } | undefined>
}

/**
 * web-default 迁入的**唯一路径**：库里已有 → resume（不重复建会话）；没有 → 才 create。
 *
 * 抽成纯函数是为了可单测：入口 `main()` 顶层的副作用不该成为「幂等恢复」的唯一证据。
 */
export async function openWebDefaultSession(input: {
  sessionId: string
  agentOptions: WebAgentOptions
  agents: WebSessionAgentsSeam
  persistence?: WebSessionPersistenceSeam
}): Promise<{ handle: AgentHandle; restored: boolean; eventCount: number }> {
  const sessionId = SessionId(input.sessionId)
  const existing = input.persistence === undefined ? undefined : await input.persistence.stat(sessionId)
  const handle = existing === undefined
    ? await input.agents.create({ sessionId, agentOptions: input.agentOptions })
    : await input.agents.resume({ resumeSessionId: sessionId, agentOptions: input.agentOptions })
  return { handle, restored: existing !== undefined, eventCount: existing?.eventCount ?? 0 }
}

/**
 * 启动审计的必需服务：对话内核 7 个 + 传输 6 个。
 * `remoteAccess` 只被 gateway 使用（owner Peer 直接放行），但仍然必须装上——
 * gateway 的 `static inject` 硬依赖它，缺了整行起不来。
 */
export const WEB_REQUIRED_SERVICES = [
  ...CHAT_REQUIRED_SERVICES,
  'webServer',
  'connection',
  'typert',
  'typertGateway',
  'remoteAccess',
  'eventBus',
] as const

export interface WebLayersOptions {
  /** 凭证文件路径；测试传临时目录，绝不碰用户家目录。 */
  credentialsPath?: string
  /** 监听地址，默认 127.0.0.1。 */
  host?: string
  /** 监听端口，默认 0（OS 随机）。 */
  port?: number
  /** 事件总线诊断输出。 */
  verboseBus?: boolean
  terminalQueueMax?: number
  terminalChunkChars?: number
  terminalLogRoot?: string
  persistence?: PersistenceLayersOptions
  trustedHosts?: readonly string[]
  providerRoutes?: Readonly<Record<string, import('./model-llm-routes.ts').PiAiProviderRoute>>
  nodeMesh?: {
    token?: string
    workspaceRoot?: string
    heartbeatIntervalMs?: number
    execTimeoutMs?: number
  }
}

/** web 组合的必需服务：默认 13 个；启用持久化时追加持久化 5 个。 */
export function webRequiredServices(options: { persistence?: boolean } = {}): readonly string[] {
  return options.persistence === true
    ? [...WEB_REQUIRED_SERVICES, ...PERSISTENCE_REQUIRED_SERVICES]
    : WEB_REQUIRED_SERVICES
}

export function webLayers(options: WebLayersOptions = {}, workbench = true): CompositionLayer[] {
  const host = options.host ?? WEB_HOST
  const port = options.port ?? WEB_DEFAULT_PORT
  return [
    ...chatLayers({
      credentialsPath: options.credentialsPath,
      ...(options.persistence === undefined ? {} : { persistence: options.persistence }),
      ...(options.providerRoutes === undefined ? {} : { providerRoutes: options.providerRoutes }),
    }, workbench),
    {
      label: 'web-transport',
      patches: [
        {
          insert: [
            { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', config: { host, port } },
            { id: 'typert', name: '@deepseek-ai/dsh-typert-registry' },
            {
              id: 'connection',
              name: '@deepseek-ai/dsh-client-connection',
              ...(options.trustedHosts === undefined || options.trustedHosts.length === 0
                ? {}
                : { config: { trustedHosts: [...options.trustedHosts] } }),
            },
            { id: 'remote-access', name: '@deepseek-ai/dsh-api-remote-access' },
            { id: 'api-gateway', name: '@deepseek-ai/dsh-api-gateway' },
            ...(workbench ? [
              {
                id: 'node-mesh',
                name: '@personal/bundle-node-mesh',
                config: {
                  ...(options.nodeMesh?.token === undefined ? {} : { token: options.nodeMesh.token }),
                  ...(options.nodeMesh?.workspaceRoot === undefined ? {} : { workspaceRoot: options.nodeMesh.workspaceRoot }),
                  ...(options.nodeMesh?.heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs: options.nodeMesh.heartbeatIntervalMs }),
                  ...(options.nodeMesh?.execTimeoutMs === undefined ? {} : { execTimeoutMs: options.nodeMesh.execTimeoutMs }),
                },
              },
            ] : []),
          ],
        },
      ],
    },
    {
      label: 'event-bus',
      patches: [
        {
          insert: [
            {
              id: 'event-bus',
              name: '@personal/event-bus',
              config: {
                verbose: options.verboseBus ?? false,
                ...(options.terminalQueueMax === undefined ? {} : { terminalQueueMax: options.terminalQueueMax }),
                ...(options.terminalChunkChars === undefined ? {} : { terminalChunkChars: options.terminalChunkChars }),
                ...(options.terminalLogRoot === undefined ? {} : { terminalLogRoot: options.terminalLogRoot }),
              },
            },
          ],
        },
      ],
    },
  ]
}

/**
 * `web/dist/index.html` 的绝对路径。
 *
 * 从**模块位置**推导（往上四层是仓库根），不依赖 cwd：
 * `pnpm web` 可以在任意目录被调起，而 frontend-static 要求 `distIndex` 是绝对路径。
 */
export const WEB_DIST_INDEX = fileURLToPath(new URL('../../../../web/dist/index.html', import.meta.url))

/** 前端产物是否已构建（未构建时入口打印指引，但不阻断启动）。 */
export function webDistBuilt(): boolean {
  return existsSync(WEB_DIST_INDEX)
}

export function frontendStaticLayer(options: { distIndex?: string } = {}): CompositionLayer {
  return {
    label: 'frontend-static',
    patches: [
      {
        insert: [
          {
            id: 'frontend-static',
            name: '@deepseek-ai/dsh-host-frontend-static',
            config: { distIndex: options.distIndex ?? WEB_DIST_INDEX },
          },
        ],
      },
    ],
  }
}

export function assistantLayer(): CompositionLayer {
  return {
    label: 'assistant',
    patches: [
      {
        insert: [
          {
            id: 'assistant',
            name: '@personal/bundle-assistant',
            config: {},
          },
        ],
      },
    ],
  }
}

export function webPasscodeConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolvePasscodeConfig(env) !== undefined
}

export function webAuthLayer(options: {
  distIndex?: string
  trustedHosts?: readonly string[]
  /** 同时进入口令校验的最大请求数（测试可调大以验证并发预占；缺省插件内 4）。 */
  maxConcurrentVerifications?: number
} = {}): CompositionLayer {
  return {
    label: 'web-auth',
    patches: [
      {
        insert: [
          {
            id: 'web-auth',
            name: '@personal/web-auth',
            config: {
              distIndex: options.distIndex ?? WEB_DIST_INDEX,
              ...(options.trustedHosts === undefined || options.trustedHosts.length === 0
                ? {}
                : { trustedHosts: [...options.trustedHosts] }),
              ...(options.maxConcurrentVerifications === undefined
                ? {}
                : { maxConcurrentVerifications: options.maxConcurrentVerifications }),
            },
          },
        ],
      },
    ],
  }
}
