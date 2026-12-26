/**
 * 对话内核的依赖面再导出。
 *
 * 本工程是零构建 monorepo：测试放在仓库根的 `tests/`，dsh 包由共享运行时声明。测试与入口因此都从
 * 这一个模块取同一套 dsh 符号，既不复制类型，也不给根目录新增依赖。
 */
export {
  LlmAdapter,
  ToolCallId,
  createToolResultMessage,
  createUserMessage,
  markAgentLoopRequest,
} from '@deepseek-ai/dsh-llm'
export type { ContentBlock, GenerateOptions, ImageBlock, LlmFailure, Message, StreamChunk, UserMessage } from '@deepseek-ai/dsh-llm'
export { appendPluginRecord, KNOWN_SESSION_EVENT_TYPES, SessionId } from '@deepseek-ai/dsh-session'
export type { SessionEvent } from '@deepseek-ai/dsh-session'
export type { AgentHandle, AgentOptions } from '@deepseek-ai/dsh-agent'
