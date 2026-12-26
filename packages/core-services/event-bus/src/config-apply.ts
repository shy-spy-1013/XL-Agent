
import { getWorkspaceRecord, type EngineStore } from '@personal/persistence'
import type { ConfigApplyResponse, ConfigApplyResult } from './config-contract.ts'

/** 前置校验 / 组合缺失错误（服务层包成 RemoteError；域层拒绝走回执，不在这里抛）。 */
export class ConfigApplyError extends Error {
  readonly code: 'bus/invalid-args' | 'bus/workspace-not-found' | 'bus/runtime-unavailable'

  constructor(
    code: 'bus/invalid-args' | 'bus/workspace-not-found' | 'bus/runtime-unavailable',
    message: string,
  ) {
    super(message)
    this.name = 'ConfigApplyError'
    this.code = code
  }
}

/**
 * `applyPolicyContinuation` 的结构面（只列本入口用到的签名）。
 *
 * 为什么用结构类型而不是 import `apps/boot`：event-bus 不能反向依赖启动入口；
 * `TaskRuntime` 天然满足这个形状（方法签名一致），集成者直接 `setTaskRuntime` 的实例传入即可。
 */
export interface ConfigApplyContinuationPort {
  applyPolicyContinuation(
    sessionId: string,
    options: { taskId?: string; workspaceId?: string; reason?: string },
  ): {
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
}

export interface ApplyConfigInput {
  store: EngineStore
  /** 任务所属会话（服务层按 topic 解析后传入；运行时的会话状态是唯一事实源）。 */
  sessionId: string
  /** 目标工作区：其当前三层解析结果就是「要应用的新配置」。 */
  workspaceId: string
  /** 任务运行时（web 持久化入口挂载）；缺失 = 组合不支持接续，明确报错。 */
  runtime?: ConfigApplyContinuationPort
  /** 乐观版本门：面板读到的 workspace_version；与库内不一致 → EXIT_STALE_VERSION。 */
  expectedWorkspaceVersion?: number
  /** 可选显式任务（缺省 = 会话当前任务）。 */
  taskId?: string
  reason?: string
}

/**
 * `bus/configApply({workspaceId, expectedWorkspaceVersion?})` 的实现（契约 §4）。
 *
 * 成功/失败都以回执返回；只有「请求本身畸形 / 组合缺运行时 / 工作区不存在」才抛
 * {@link ConfigApplyError}（与服务层既有 `bus/*` 错误口径一致）。
 */
export function applyConfig(input: ApplyConfigInput): ConfigApplyResponse {
  const sessionId = textOf(input.sessionId)
  const workspaceId = textOf(input.workspaceId)
  if (sessionId === '') {
    throw new ConfigApplyError('bus/invalid-args', 'bus/configApply: sessionId 必须是非空字符串')
  }
  if (workspaceId === '') {
    throw new ConfigApplyError('bus/invalid-args', 'bus/configApply: workspaceId 必须是非空字符串')
  }
  const expected = input.expectedWorkspaceVersion
  if (expected !== undefined && (!Number.isInteger(expected) || expected < 0)) {
    throw new ConfigApplyError('bus/invalid-args', 'bus/configApply: expectedWorkspaceVersion 必须是非负整数')
  }
  const workspace = getWorkspaceRecord(input.store, workspaceId)
  if (workspace === undefined) {
    throw new ConfigApplyError('bus/workspace-not-found', `bus/configApply: 工作区不存在 ${workspaceId}`)
  }
  if (expected !== undefined && workspace.workspaceVersion !== expected) {
    // 乐观锁在**动任何 Run 之前**拒绝：面板基于旧版本提交时不产生半截应用。
    return {
      ok: false,
      error: {
        code: 'EXIT_STALE_VERSION',
        message: `工作区版本过期：expectedWorkspaceVersion=${String(expected)}，库内 workspace_version=${String(workspace.workspaceVersion)}；请重读后重提`,
      },
      latestWorkspaceVersion: workspace.workspaceVersion,
    }
  }
  const runtime = input.runtime
  if (runtime === undefined) {
    throw new ConfigApplyError(
      'bus/runtime-unavailable',
      'bus/configApply: 当前组合没有挂任务运行时（web 持久化入口才会挂；无运行时不能做 checkpoint 接续）',
    )
  }
  const taskId = textOf(input.taskId)
  const reason = textOf(input.reason) === '' ? '用户显式应用配置（安全点 checkpoint 接续）' : textOf(input.reason)
  let outcome: ConfigApplyResult
  try {
    const applied = runtime.applyPolicyContinuation(sessionId, {
      ...(taskId === '' ? {} : { taskId }),
      workspaceId,
      reason,
    })
    outcome = { ...applied, workspaceId, workspaceVersion: workspace.workspaceVersion }
  } catch (error) {
    const structured = structuredErrorOf(error)
    if (structured === undefined) throw error
    // 活跃 Run / 多 RUNNING / 人工等待点 / 在途 ToolCall / 接续 Run 创建失败……
    // 一律如实回传：不自动重试，也不把「新快照已落但未接续」说成完整应用。
    return { ok: false, error: structured }
  }
  return { ok: true, result: outcome }
}

/** 运行时/域层拒绝的形状（`TaskRuntimeError` 等）：只认 `EXIT_*` 码，其它错误照常抛出。 */
function structuredErrorOf(error: unknown): { code: string; message: string } | undefined {
  if (typeof error !== 'object' || error === null) return undefined
  const code = (error as { code?: unknown }).code
  if (typeof code !== 'string' || !code.startsWith('EXIT_')) return undefined
  const message = (error as { message?: unknown }).message
  return { code, message: typeof message === 'string' ? message : String(error) }
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
