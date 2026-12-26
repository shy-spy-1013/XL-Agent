/**
 * `@personal/assistant-tasks`（阶段 1a）：晓灵后台长任务。
 * 前端只导入 `./contract`（纯类型与纯函数）；存储与队列服务只在 Node 侧使用。
 */
export * from './contract.ts'
export { AssistantTaskStore } from './store.ts'
export type {
  AssistantTaskStoreOptions,
  InsertAssistantTaskInput,
  UpdateAssistantTaskPatch,
} from './store.ts'
export { AssistantTaskError, AssistantTasksService } from './service.ts'
export type {
  AssistantTaskToolResult,
  AssistantTasksServiceOptions,
  BeforeStartGateResult,
  BackgroundTaskWorkerContext,
  BackgroundTaskWorkerResult,
} from './service.ts'
