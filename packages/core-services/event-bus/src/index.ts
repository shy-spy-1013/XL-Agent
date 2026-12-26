/**
 * `@personal/event-bus` 插件入口。
 *
 * 形态与 hello-bundle 一致：模块级 `name` / `inject` / `apply` 即 cordis 插件，
 * 组合层里写 `{ id: 'event-bus', name: '@personal/event-bus', config: {} }`。
 * 服务名 `eventBus`、wire 命名空间 `bus`。
 */
import type { Context } from '@deepseek-ai/cordis'
import { EventBusService, type EventBusConfig } from './service.ts'

export const name = 'event-bus'

/** 服务面依赖：命令要活的 agent，快照要活的 session；终端下载路由要 connection 的 owner 鉴权面。 */
export const inject = ['agents', 'sessions', 'connection']

export function apply(ctx: Context, config: EventBusConfig = {}): void {
  new EventBusService(ctx, config)
}

export { EventBusService, NAMESPACE, SERVICE_NAME, markRemote } from './service.ts'
export type { EventBusConfig, TerminalPublishInput, MemorySynthesisPort, SkillRuntimeSeam, WorkflowRuntimeSeam, PluginAdminSeam, VaultServiceSeam, AssistantScheduleRpcPort, SessionFilesRpcPort } from './service.ts'
export { DEFAULT_TERMINAL_CHUNK_CHARS, DEFAULT_TERMINAL_QUEUE_MAX } from './service.ts'
export { BridgeTopicError, EventBridge, FrameQueue, errorFacts } from './bridge.ts'
export type { EventBridgeOptions } from './bridge.ts'
export * from './envelope.ts'
export * from './board-view.ts'
export * from './board-contract.ts'
export * from './decision-center.ts'
export * from './decision-idempotency.ts'
export * from './business-payloads.ts'
export * from './session-contract.ts'
// 方案 15 T01：持久输入队列 / 上下文操作的 wire 契约（纯类型/常量）。
export * from './session-inbox-contract.ts'
export * from './notification-contract.ts'
export {
  StoreNotificationSourceResolver,
  ensureNotificationDigest,
  notificationTargetReadiness,
  projectNotifications,
  type NotificationProjectionChange,
  type NotificationProjectionOptions,
  type NotificationProjectionReport,
  type NotificationTargetReadiness,
} from './notification-projection.ts'
export * from './watchdog-report.ts'
export * from './schedule-contract.ts'
export * from './schedule-occurrence.ts'
export * from './task-evidence.ts'
export * from './data-contract.ts'
export * from './mcp-contract.ts'
// 「登记项目」数据面：目录浏览 + 工作区登记的 wire 契约（前端 bundle 不碰 Node 实现）。
export * from './workspace-register-contract.ts'
export * from './workspace-git-contract.ts'
export * from './vault-contract.ts'
