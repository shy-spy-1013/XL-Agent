import { createHash } from 'node:crypto'


export const AUTONOMY_POLICIES = ['ASSISTED', 'SUPERVISED', 'AUTONOMOUS', 'FULL_ACCESS'] as const
export type AutonomyPolicyId = (typeof AUTONOMY_POLICIES)[number]

export const ACTION_KINDS = [
  'read',
  'write',
  'delete',
  'network',
  'network_read',
  'network_write',
  'network_download',
  'secret',
  'execute',
  'escalate',
] as const
export type ActionKind = (typeof ACTION_KINDS)[number]

/** 联网子动作（`network` 是兼容总档，不算子动作）。 */
const NETWORK_SUBACTIONS = ['network_read', 'network_write', 'network_download'] as const

/** 判断动作是否属于联网面（含兼容总档）——消费方据此决定资源是 URL/host 还是本地路径。 */
export function isNetworkActionKind(action: ActionKind): boolean {
  return action === 'network' || (NETWORK_SUBACTIONS as readonly string[]).includes(action)
}

/** 授权范围（默认 SINGLE_ACTION；STEP / RUN 仅用户显式选择）。 */
export const AUTHORIZATION_SCOPES = ['SINGLE_ACTION', 'STEP', 'RUN'] as const
export type AuthorizationScope = (typeof AUTHORIZATION_SCOPES)[number]

export type AuthzDecision =
  | { kind: 'ALLOW' }
  | { kind: 'NEED_AUTH'; reason: string }
  | { kind: 'DENY'; reason: string }

/** 授权记录（`authorization_records` 表的领域投影，字段名与 schema v6 + v19 对应）。 */
export interface AuthorizationRecord {
  id: string
  task_id: string | null
  run_id: string | null
  tool: string
  action: ActionKind
  resource: string
  param_digest: string
  scope: AuthorizationScope
  granted_at: number
  expires_at: number
  used_at: number | null
  revoked_at: number | null
  note?: string
  /**
   * v19：STEP 范围的步骤归属（RUN 用 `run_id`；SINGLE_ACTION 两列皆可空）。
   *
   * 可选是为了让 v18 及以前的投影（没有该列的记录 / 外部构造）继续编译；
   * 匹配器把 `undefined` 一律当 `null` 处理——**缺 step_id 的 STEP 记录永远不匹配**（fail-closed）。
   */
  step_id?: string | null
  /** v19：STEP / RUN 范围的消费计数（SINGLE_ACTION 在 `used_at` 成功后也如实 +1，仅作留痕）。 */
  uses_count?: number
}

/** 一次「这个动作能不能做」的请求（匹配授权记录时的输入）。 */
export interface AuthorizationRequest {
  tool: string
  action: ActionKind
  resource: string
  paramDigest: string
  /** 判定时刻（毫秒）；过期 / 未过期由调用方提供时钟，纯函数不读系统时间。 */
  now: number
  /**
   * 当前步骤（STEP 范围记录的归属判定用；缺省 = 没有 step 上下文）。
   * 缺省时 STEP 记录一律不匹配——「不知道在哪个步骤里」不能当成任意步骤。
   */
  stepId?: string | null
  /**
   * 当前 Run（RUN 范围记录的归属判定用；缺省 = 没有 Run 上下文）。
   * 缺省时 RUN 记录一律不匹配（同上，fail-closed）。
   */
  runId?: string | null
}

type Cell = 'ALLOW' | 'CONFIRM' | 'NEED_AUTH' | 'DENY'

/** 更严者在后的格序（总档 = 两者更严者；网络格用不到 DENY，保留给旧表口径）。 */
const CELL_SEVERITY: Record<Cell, number> = { ALLOW: 0, CONFIRM: 1, NEED_AUTH: 2, DENY: 3 }

function stricterCell(a: Cell, b: Cell): Cell {
  return CELL_SEVERITY[a] >= CELL_SEVERITY[b] ? a : b
}

/** 除总档 `network` 外的逐格原值（总档由它派生，避免两处漂移）。 */
const BASE_TABLE: Record<AutonomyPolicyId, Record<Exclude<ActionKind, 'network'>, Cell>> = {
  ASSISTED: {
    read: 'ALLOW',
    write: 'NEED_AUTH',
    delete: 'NEED_AUTH',
    network_read: 'NEED_AUTH',
    network_write: 'NEED_AUTH',
    network_download: 'NEED_AUTH',
    secret: 'NEED_AUTH',
    execute: 'NEED_AUTH',
    escalate: 'DENY',
  },
  SUPERVISED: {
    read: 'ALLOW',
    write: 'ALLOW',
    delete: 'NEED_AUTH',
    // 查资料 / 读 API 顺畅（read 放行）；发布 / 远端写要点头（write 授权）。
    network_read: 'ALLOW',
    network_write: 'NEED_AUTH',
    network_download: 'NEED_AUTH',
    secret: 'NEED_AUTH',
    execute: 'ALLOW',
    escalate: 'DENY',
  },
  AUTONOMOUS: {
    read: 'ALLOW',
    write: 'ALLOW',
    delete: 'ALLOW',
    // write 走确认门（与黑名单 CONFIRM 同一条一次性授权通路，见 decideAction）。
    network_read: 'ALLOW',
    network_write: 'CONFIRM',
    network_download: 'CONFIRM',
    secret: 'NEED_AUTH',
    execute: 'ALLOW',
    escalate: 'DENY',
  },
  FULL_ACCESS: {
    read: 'ALLOW',
    write: 'ALLOW',
    delete: 'ALLOW',
    network_read: 'ALLOW',
    network_write: 'ALLOW',
    network_download: 'ALLOW',
    secret: 'ALLOW',
    execute: 'ALLOW',
    escalate: 'DENY',
  },
}

export const POLICY_TABLE: Record<AutonomyPolicyId, Record<ActionKind, Cell>> = Object.fromEntries(
  AUTONOMY_POLICIES.map((policy) => {
    const base = BASE_TABLE[policy]
    return [policy, {
      ...base,
      network: stricterCell(stricterCell(base.network_read, base.network_write), base.network_download),
    }]
  }),
) as Record<AutonomyPolicyId, Record<ActionKind, Cell>>

/**
 * 某档 × 某动作的**原值**（`ALLOW` / `CONFIRM` / `NEED_AUTH` / `DENY`）。
 *
 * 与 {@link decideAction} 的分工：这里保真（CONFIRM 不被折叠），供矩阵断言与
 * 文档核对；真正给执行器用的裁决走 decideAction。
 */
export function policyCell(policy: AutonomyPolicyId, action: ActionKind): Cell {
  return POLICY_TABLE[policy][action]
}

const ACTION_LABELS: Record<ActionKind, string> = {
  read: '读取',
  write: '写入',
  delete: '删除',
  network: '联网',
  network_read: '联网读取（查询 / 拉取）',
  network_write: '联网写入（发布 / 远端写）',
  network_download: '依赖下载（包管理器安装 / 下载动作）',
  secret: '读取秘密',
  execute: '执行命令',
  escalate: '提权',
}

export function decideAction(policy: AutonomyPolicyId, action: ActionKind, target?: string): AuthzDecision {
  const cell = POLICY_TABLE[policy][action]
  const suffix = target === undefined ? '' : `（${target}）`
  if (cell === 'ALLOW') return { kind: 'ALLOW' }
  if (cell === 'CONFIRM') {
    return { kind: 'NEED_AUTH', reason: `${policy} 预设下${ACTION_LABELS[action]}需要用户确认后放行（确认门）${suffix}` }
  }
  if (cell === 'NEED_AUTH') {
    return { kind: 'NEED_AUTH', reason: `${policy} 预设下${ACTION_LABELS[action]}需要用户授权${suffix}` }
  }
  return { kind: 'DENY', reason: `${policy} 预设下${ACTION_LABELS[action]}永远被拒绝${suffix}：引擎不伪造 root / 管理员权限` }
}

/**
 * 资源前缀匹配：记录绑定的是目录 / 前缀时，其下资源都算同一授权面。
 * 用 `/` 边界而不是裸 `startsWith`——否则 `/workspace-a` 会误匹配 `/workspace-ab`。
 */
function resourceMatches(recordResource: string, requested: string): boolean {
  if (recordResource === requested) return true
  const prefix = recordResource.endsWith('/') ? recordResource : `${recordResource}/`
  return requested.startsWith(prefix)
}

export function matchesAuthorization(record: AuthorizationRecord, request: AuthorizationRequest): boolean {
  if (record.revoked_at !== null) return false
  if (record.expires_at <= request.now) return false
  if (record.tool !== request.tool) return false
  if (record.action !== request.action) return false
  if (record.param_digest !== request.paramDigest) return false
  if (!resourceMatches(record.resource, request.resource)) return false

  switch (record.scope) {
    case 'SINGLE_ACTION':
      return record.used_at === null
    case 'STEP': {
      const currentStepId = request.stepId
      if (typeof currentStepId !== 'string' || currentStepId.length === 0) return false
      return record.step_id === currentStepId
    }
    case 'RUN': {
      const currentRunId = request.runId
      if (typeof currentRunId !== 'string' || currentRunId.length === 0) return false
      return record.run_id === currentRunId
    }
    default:
      // 库被绕过领域层写进未知 scope：fail-closed（不猜成一次性 / 不限次）。
      return false
  }
}

/** 参数摘要：把 argv 变成稳定指纹（授权绑定「这一次」的具体命令，换参数即失效）。 */
export function authorizationParamDigest(argv: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(argv), 'utf8').digest('hex')
}

export function normalizeNetworkResource(target: string, defaultScheme?: string): string | null {
  const raw = target.trim()
  if (raw.length === 0) return null
  let candidate = raw
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) {
    if (defaultScheme === undefined || !/^[a-z][a-z0-9+.-]*$/iu.test(defaultScheme)) return null
    candidate = `${defaultScheme}://${raw}`
  }
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return null
  }
  const host = url.host.toLowerCase()
  if (host.length === 0) return null
  return `${url.protocol.toLowerCase()}//${host}`
}

export const MCP_WRITE_TOOL_KEYWORDS = [
  'add',
  'archive',
  'assign',
  'close',
  'comment',
  'create',
  'delete',
  'edit',
  'insert',
  'invite',
  'label',
  'merge',
  'move',
  'patch',
  'post',
  'publish',
  'push',
  'put',
  'remove',
  'rename',
  'reopen',
  'reply',
  'replace',
  'revoke',
  'send',
  'set',
  'submit',
  'transfer',
  'update',
  'upload',
  'write',
  '发布',
  '提交',
  '创建',
  '新建',
  '更新',
  '修改',
  '删除',
  '移除',
  '发送',
  '写入',
  '上传',
  '回复',
  '评论',
  '合并',
  '关闭',
  '重开',
  '移动',
  '重命名',
  '归档',
  '分配',
  '邀请',
  '设置',
  '撤回',
] as const

/** MCP 工具的查询 / 读取关键词（只有命中这些且**没有**写关键词时才判 read）。 */
export const MCP_READ_TOOL_KEYWORDS = [
  'browse',
  'describe',
  'download',
  'fetch',
  'find',
  'get',
  'info',
  'inspect',
  'list',
  'lookup',
  'query',
  'read',
  'retrieve',
  'search',
  'show',
  'status',
  'view',
  '下载',
  '查询',
  '读取',
  '获取',
  '列出',
  '列表',
  '搜索',
  '查看',
  '详情',
  '状态',
  '检索',
  '浏览',
] as const

/** 英文词按「标识符边界」切（`create_issue` / `createIssue` / `issues.create` 都切得开）。 */
function mcpKeywordTokens(toolName: string, description: string | null): string[] {
  const text = `${toolName} ${description ?? ''}`
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .toLowerCase()
  return text.split(/[^a-z0-9]+/u).filter((token) => token.length > 0)
}

/**
 * 去掉 MCP 桥的公开名前缀 `mcp__<server>__`，只留工具名本体。
 *
 * 为什么必须去：关键词只看工具名时，**server 名会污染分类**——server 叫 `fetch` 时
 * `mcp__fetch__wipe` 会命中读关键词（fetch），把写工具判成查询（fail-open）。
 * 只有≥3 段（`mcp__server__tool`）才剥；普通工具名原样返回。
 *
 * 与 `@personal/mcp-bridge` 健康读面的 `toolBodyOf` 同一口径（读面按本体推断，
 * 执行门只看全名就会两处不一致）。
 */
function mcpToolBody(toolName: string): string {
  const parts = toolName.split('__')
  return toolName.startsWith('mcp__') && parts.length >= 3 ? parts.slice(2).join('__') : toolName
}

export function classifyMcpToolAction(
  toolName: string,
  description?: string | null,
): 'network_read' | 'network_write' {
  const name = mcpToolBody(toolName).toLowerCase()
  const descriptionText = (description ?? '').toLowerCase()
  const haystack = `${name}\n${descriptionText}`
  const tokens = mcpKeywordTokens(mcpToolBody(toolName), description ?? null)
  const hasWrite = MCP_WRITE_TOOL_KEYWORDS.some((keyword) =>
    /^[a-z0-9]+$/u.test(keyword) ? tokens.includes(keyword) : haystack.includes(keyword))
  if (hasWrite) return 'network_write'
  const hasRead = MCP_READ_TOOL_KEYWORDS.some((keyword) =>
    /^[a-z0-9]+$/u.test(keyword) ? tokens.includes(keyword) : haystack.includes(keyword))
  return hasRead ? 'network_read' : 'network_write'
}

/** 判断任意字符串是否是合法动作类别（领域命令 payload 校验用）。 */
export function isActionKind(value: unknown): value is ActionKind {
  return typeof value === 'string' && (ACTION_KINDS as readonly string[]).includes(value)
}

/** 判断任意字符串是否是合法授权范围（领域命令 payload 校验用）。 */
export function isAuthorizationScope(value: unknown): value is AuthorizationScope {
  return typeof value === 'string' && (AUTHORIZATION_SCOPES as readonly string[]).includes(value)
}
