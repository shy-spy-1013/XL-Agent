/**
 * U1 · `bus/basicWorkInspect({sessionId, path})` 的 wire 契约与纯实现。
 *
 * 为什么要有这个方法：表单的「新建 / 覆盖」判定过去只看**当前任务的文件列表**
 * （新会话恒为空列表），于是「工作区里已有同名文件」根本看不见。这里给网页一个
 * 只读、真实（stat + sha256）、与写入**同一工作区解析**的存在性检查：
 *
 * - 解析目标工作区的函数由运行时提供（`TaskRuntime.inspectWorkspaceRoot` →
 *   `executionScope` 同一实现），bus 不自己拼路径，杜绝「检查一套、写入另一套」；
 * - 只读：不建任务、不落审计、不写文件；
 * - `absent` 与 `existing` 都是正常事实；路径 / 工作区问题一律 `unresolvable`（人话原因），
 *   前端据此阻止提交并给出下一步，而不是拿空列表猜「没有」。
 */
import type { PinnedFileInspect } from '@personal/task-domain'

export interface BasicWorkInspectRequest {
  /** 会话 id（决定任务 / 绑定工作区）；省略时取当前连接主题的会话。 */
  sessionId?: string
  /** 工作区相对路径（与表单、`bus/fileRead` 同一口径）。 */
  path: string
}

export type BasicWorkInspectResponse = PinnedFileInspect

/** 运行时侧的工作区解析结果（与写入共用 `executionScope`）。 */
export type InspectWorkspaceResolution =
  | { ok: true; root: string; source: 'task' | 'workspace' | 'engine' }
  | { ok: false; code: string; message: string }

/** 没有运行时 / 运行时没实现该缝时的如实回答（不假装「文件不存在」）。 */
export const INSPECT_WORKSPACE_UNAVAILABLE: BasicWorkInspectResponse = {
  kind: 'unresolvable',
  code: 'workspace-unavailable',
  message: '当前组合没有可用的任务运行时：无法确定目标工作区。请在网页入口（带任务运行时）里操作。',
}
