
/** 前端语义命令词表（T03 桥命令名；wire 端点是 `bus/<method>`）。 */
export const MCP_ADMIN_BRIDGE_COMMANDS = [
  'mcp.servers',
  'mcp.serverCreate',
  'mcp.serverUpdate',
  'mcp.serverReload',
  'mcp.disclosureGet',
] as const

export type McpAdminBridgeCommand = (typeof MCP_ADMIN_BRIDGE_COMMANDS)[number]

export type McpTransportView = 'stdio' | 'streamable-http'

export type McpServerStatusView = 'connected' | 'connecting' | 'failed' | 'timeout' | 'disabled'

/** `bus/mcpServers` 的逐 server 摘要（控制面；与 mcpHealth 的完整健康表并存）。 */
export interface McpServerSummaryView {
  name: string
  transport: McpTransportView
  enabled: boolean
  status: McpServerStatusView
  toolCount: number
  /** 配置错误 / 启动错误（有才给）。 */
  startupError?: string
}

export interface McpServersResponseView {
  /** `false` = 当前组合没有 MCP 控制面（不是错误，也不冒充「零 server」）。 */
  available: boolean
  servers: McpServerSummaryView[]
}

/** G18：网页 / Agent 工具新建 MCP server（同一写面；不自动重载）。 */
export interface McpServerCreateRequest {
  name: string
  actorSessionId?: string
  commandId?: string
  topic?: string
  enabled?: boolean
  transport?: McpTransportView
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string | null
  url?: string | null
  headers?: Record<string, string> | null
  toolCallTimeoutMs?: number | null
}

export interface McpServerCreateResponseView {
  server: McpServerSummaryView | null
  /** 配置已写但尚未重载（显式 `mcpServerReload` 才生效）。 */
  reloadRequired: boolean
  auditId: string
  deduplicated?: boolean
}

export interface McpServerUpdateRequest {
  name: string
  /** 写命令必须显式给出（服务端校验后写审计）。 */
  actorSessionId?: string
  /** 幂等键（可选）；同一 id + 同一载荷重试返回首次结果。 */
  commandId?: string
  topic?: string
  enabled?: boolean
  transport?: McpTransportView
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string | null
  url?: string | null
  headers?: Record<string, string> | null
  toolCallTimeoutMs?: number | null
}

export interface McpServerUpdateResponseView {
  server: McpServerSummaryView | null
  /** 配置已写但尚未重载（显式 `mcpServerReload` 才生效）。 */
  reloadRequired: boolean
  auditId: string
  deduplicated?: boolean
}

export interface McpServerReloadRequest {
  name: string
  /** 写命令必须显式给出。 */
  actorSessionId?: string
  commandId?: string
  topic?: string
}

export interface McpServerReloadResponseView {
  name: string
  ok: boolean
  status: McpServerStatusView
  toolCount: number
  /** 失败时是否已恢复旧配置（旧 server 仍可用）。 */
  restored: boolean
  error?: string
  auditId: string
  deduplicated?: boolean
}

/** 一条 Run 披露快照（只读；`runs.tools_snapshot_id` 指向它）。 */
export interface DisclosureSnapshotView {
  id: string
  sessionId: string
  toolsHash: string
  tools: string[]
  createdAt: number
}

/** 会话当前披露读面。 */
export interface DisclosureViewView {
  sessionId: string
  /** 当前已披露工具名（含核心常显）。 */
  tools: string[]
  /** `describe_tool` 展开过的工具（披露策略参考）。 */
  understood: string[]
  /** 当前可披露候选（全部已登记全局工具）。 */
  candidates: string[]
}

export interface DisclosureGetRequest {
  sessionId?: string
  snapshotId?: string
}

export interface DisclosureGetResponseView {
  /** `false` = 当前组合没有工具网关运行时。 */
  available: boolean
  view: DisclosureViewView | null
  snapshot: DisclosureSnapshotView | null
}
