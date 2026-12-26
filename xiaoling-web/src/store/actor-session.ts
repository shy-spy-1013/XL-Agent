import { sessionIdOf } from '@personal/event-bus/envelope'
import { useChatStore } from './chat-store.ts'
import { useSessionStore } from './session-store.ts'


export function currentActorSessionId(): string | null {
  const sessionId = useSessionStore.getState().currentSessionId
  if (typeof sessionId === 'string' && sessionId.trim().length > 0) return sessionId.trim()
  /**
   * 会话列表引导（sessionList）可能比首帧快照晚；当前主题已经指向某个会话时，
   * 主题里的 sessionId 也是真实操作会话。缺省不再返回 null——否则看板 / 深链在
   * 引导窗口里发写命令会丢 actor。两者都没有 = 真的没有当前会话。
   */
  const topic = useChatStore.getState().chat.topic
  const fromTopic = typeof topic === 'string' ? sessionIdOf(topic) : undefined
  return fromTopic === undefined || fromTopic.length === 0 ? null : fromTopic
}

/** `actorSessionId` 形状（后端 claim / schedule / code / policy / watchdog 使用）。 */
export function actorSessionArg(): { actorSessionId: string } | Record<string, never> {
  const actor = currentActorSessionId()
  return actor === null ? {} : { actorSessionId: actor }
}

/**
 * `sessionId` 形状（决策 / 授权 / 验收 / 恢复等既有命令的参数名）。
 *
 * 这些命令在 T01 起把 `sessionId` 解释为 **actor**（目标任务会话由服务端按 taskId
 * 解析）；因此这里绝不传 `item.sessionId`——否则从 B 操作 A 的任务会被审计成 A。
 */
export function sessionActorArg(): { sessionId: string } | Record<string, never> {
  const actor = currentActorSessionId()
  return actor === null ? {} : { sessionId: actor }
}

export function describeTaskWriteFailure(code: string, _message: string): string {
  switch (code) {
    case 'task/actor-session-required':
      return '缺少当前操作会话：请先选中一个会话再操作。'
    case 'task/actor-session-mismatch':
      return '当前会话与请求不一致：已拒绝写入，请切回正确会话再试。'
    case 'task/claim-held':
      return '任务正被其他会话执行：现在只能只读，等对方释放后再操作。'
    case 'task/claim-required':
      return '任务当前没有执行认领：请先认领（普通会话轮首会自动隐式认领）。'
    case 'task/claim-busy':
      return '执行链还没有安全收尾（Run / Turn / ToolCall / delegate / 模型流在途）：等收尾后再试。'
    case 'task/claim-stale':
      // TODO-B：不承诺「已刷新」或「直接重试」——是否可重试由各写面读权威占用后决定。
      return '认领版本已过期：页面上的占用信息不是最新，请按最新状态确认后再操作。'
    case 'task/claim-conflict':
      return '认领状态不允许这个操作：请按最新占用状态确认后再操作。'
    case 'task/claim-not-found':
      return '认领记录不存在（可能已释放或被清理）：刷新后重试。'
    case 'task/session-busy':
      return '当前会话已在执行另一个任务：先等它收尾或释放，再操作这个任务。'
    case 'task/terminal':
      return '任务已是终态（完成 / 取消）：不能重新认领或继续写入。'
    case 'session/archived':
      return '会话已归档（只读）：先恢复会话再操作。'
    case 'bus/runtime-unavailable':
      return '当前组合没有任务运行时：写命令没有送达（读面仍可用）。'
    case 'EXIT_STALE_VERSION':
      return '任务已被其他操作更新：已按最新版本刷新，请确认后再试。'
    case 'EXIT_FORBIDDEN':
      return '没有权限执行这个操作：已拒绝。'
    case 'EXIT_NOT_FOUND':
      return '目标不存在或已被清理：刷新后确认。'
    case 'EXIT_INVALID_COMMAND':
      return '当前状态不允许这个操作：请先查看最新状态再决定。'
    case 'EXIT_RECONCILE_UNMET':
      return '对账未通过：产物核验不满足，不能按「成功」收口。请先补齐产物，或按「失败」对账。'
    case 'EXIT_RECONCILE_UNSETTLED':
      return '对账未完成：执行记录还没收口，先修租约 / 状态后再试（可重入）。'
    case 'task-reconcile/unreachable':
      return '对账请求没有送达：服务没有响应。请先刷新任务查看最新状态，再决定是否重试。'
    default:
      return `操作未成功（${code}），请重试。`
  }
}
