import type {
  AttachFileInput,
  AttachFileResponse,
  AttachImageInput,
  AttachImageResponse,
  ModelCatalogResponse,
  ModelRouteSetResponse,
  ModelSelectResponse,
  ScenariosResponse,
  SettingsExecutionResponse,
  SettingsOverviewResponse,
} from '@personal/event-bus/board-contract'
import type {
  InboxDelivery,
  InboxListResponse,
  InboxMutationResponse,
  SessionContextStatusResponse,
  SessionRedoResponse,
  SessionSideQuestionResponse,
  SessionUndoResponse,
} from '@personal/event-bus/session-inbox-contract'
import type {
  FsBrowseDirectoriesResponse,
  ProjectRegisterResponse,
} from '@personal/event-bus/workspace-register-contract'
import type { RpcOutcome } from '../protocol/rpc.ts'
import type {
  CloudWorkspaceCreateResponse,
  NodeBrowseDirsResponse,
  NodesListResponse,
  NodeWorkspaceAddResponse,
  NodeWorkspaceRemoveResponse,
  SessionSetNodeResponse,
} from '@personal/event-bus/node-mesh-contract'
import { rpcComposerCommandPort } from '../protocol/composer-fallback.ts'
import type {
  VaultQueryRequest,
  VaultQueryResponse,
  VaultReadRequest,
  VaultReadResponse,
  KnowledgeRef as ComposerKnowledgeRef,
} from '@personal/event-bus/vault-contract'


export interface ComposerAttachmentRefInput {
  attachmentId: string
}

export interface ComposerSubmitInput {
  text: string
  attachments?: ComposerAttachmentRefInput[]
  /** K1：结构化知识库引用（芯片）；只透传，业务校验归后端。 */
  knowledgeRefs?: readonly ComposerKnowledgeRef[]
}

export interface ComposerExecutionInput {
  interactionMode?: string
  autonomy?: string
  /** 目标会话：读（overview）与写（settingsExecution）必须落在同一会话，缺省 = 默认会话。 */
  sessionId?: string
}

/**
 * 工作区绑定回执（`config.bind` 的 wire 子集）。
 *
 * 失败也可能是 HTTP 200 + `{ok:false, code, message}`（领域拒绝），所以调用方必须
 * 同时看 `outcome.ok` 与 `value.ok`，不能把「送达」当「绑定成功」。
 */
export interface ComposerBindingView {
  ok: boolean
  code?: string
  message?: string
  workspaceId?: string | null
  scenarioId?: string | null
  workdir?: string | null
}

/** 普通消息的接纳回执（ADMITTED ≠ 已送达；不带任何「模型已看到」的承诺）。 */
export interface ComposerInboxSubmitResult {
  accepted: boolean
  inputId?: string
  status?: string
  delivery?: InboxDelivery
  deduplicated?: boolean
  merged?: boolean
  code?: string
  message?: string
}

/** clear / compact 的接纳回执（控制命令恒 QUEUE；接纳 ≠ 执行完成）。 */
export interface ComposerControlResult {
  accepted: boolean
  inputId?: string
  controlKind?: 'CLEAR' | 'COMPACT'
  status?: string
  deduplicated?: boolean
  merged?: boolean
  code?: string
  message?: string
}

export interface ComposerCommandPort {
  /** 发一条消息（带附件时走既有 HUMAN_INPUT；附件只带 id）；`accepted=false` 表示没有被受理。 */
  submit(input: ComposerSubmitInput): Promise<{ accepted: boolean }>
  /** 方案 15：普通纯文本消息走 `bus/inboxSubmit`（持久接纳，默认 STEER）。 */
  submitInbox(input: {
    sessionId: string
    text: string
    delivery?: InboxDelivery
    knowledgeRefs?: readonly ComposerKnowledgeRef[]
    /** U1：写入 pin 的稳定幂等键（与消息里的 `[写入请求：…]` 标记同源）。 */
    inputId?: string
    /** U1：用户已确认的结构化写入 pin（服务端做形状门；不可解析 → 普通文本）。 */
    write?: {
      path: string
      content: string
      intent: 'createIfAbsent' | 'replaceIfVersion'
      expectedSha256?: string
    }
  }): Promise<ComposerInboxSubmitResult>
  /** `bus/inboxList`：pending + 最近（队列 UI 的唯一读面）。 */
  inboxList(input: { sessionId: string; limit?: number }): Promise<RpcOutcome<InboxListResponse>>
  /** `bus/inboxCancel`：送达前取消。 */
  inboxCancel(input: { inputId: string; reason?: string }): Promise<RpcOutcome<InboxMutationResponse>>
  /** `bus/inboxReclassify`：STEER ↔ QUEUE。 */
  inboxReclassify(input: { inputId: string; delivery: InboxDelivery }): Promise<RpcOutcome<InboxMutationResponse>>
  /** `bus/sessionContextStatus`：clear 边界 / 压缩检查点 / 崩溃残留。 */
  contextStatus(input: { sessionId: string }): Promise<RpcOutcome<SessionContextStatusResponse>>
  /** `bus/sessionClear`：清空后续模型上下文（历史仍保留）。 */
  sessionClear(input: { sessionId: string }): Promise<ComposerControlResult>
  /** `bus/sessionCompact`：压缩上下文（失败不替换旧上下文）。 */
  sessionCompact(input: { sessionId: string }): Promise<ComposerControlResult>
  /** D7 `bus/sessionSideQuestion`：独立只读旁问（答案不进后续对话）。 */
  sessionSideQuestion?(input: { sessionId: string; question: string }): Promise<RpcOutcome<SessionSideQuestionResponse>>
  /** D7 `bus/sessionUndo`：撤销最近一次纯对话输入；prompt 回输入器。 */
  sessionUndo?(input: { sessionId: string }): Promise<RpcOutcome<SessionUndoResponse>>
  /** D7 `bus/sessionRedo`：恢复最近一次 undo。 */
  sessionRedo?(input: { sessionId: string }): Promise<RpcOutcome<SessionRedoResponse>>
  /** 打断当前一轮（既有 USER_INTERRUPT 语义）。 */
  interrupt(): Promise<{ interrupted: boolean }>
  /** 手动重连（状态条 / 未连接提示上的同一条路径）。 */
  retry(): void
  /** 当前会话执行设置（只读快照）。显式传 sessionId = 读该会话，避免切换时读到旧会话。 */
  overview(input?: { sessionId?: string }): Promise<RpcOutcome<SettingsOverviewResponse>>
  /** `bus/settingsExecution`：与终端 `/mode`、`/autonomy` 同一份会话状态。 */
  applyExecution(input: ComposerExecutionInput): Promise<RpcOutcome<SettingsExecutionResponse>>
  nodesList?(input?: { sessionId?: string }): Promise<RpcOutcome<NodesListResponse>>
  setSessionNode?(input: { nodeId: string; workspaceId?: string | null; sessionId?: string }): Promise<RpcOutcome<SessionSetNodeResponse>>
  cloudWorkspaceCreate?(input: { name: string; sessionId?: string }): Promise<RpcOutcome<CloudWorkspaceCreateResponse>>
  nodeBrowseDirs?(input: { nodeId: string; relativePath?: string }): Promise<RpcOutcome<NodeBrowseDirsResponse>>
  nodeWorkspaceAdd?(input: { nodeId: string; relativePath: string; label?: string }): Promise<RpcOutcome<NodeWorkspaceAddResponse>>
  nodeWorkspaceRemove?(input: { nodeId: string; workspaceId: string }): Promise<RpcOutcome<NodeWorkspaceRemoveResponse>>
  /** `bus/scenarios`：工作区候选（`/use` 与对话内切换的唯一读面）。 */
  workspaces?(): Promise<RpcOutcome<ScenariosResponse>>
  /** `bus/workspaceBind`：把当前会话绑定到工作区（写既有 `session_settings.workspace_binding`）。 */
  bindWorkspace?(input: { workspaceId: string }): Promise<RpcOutcome<ComposerBindingView>>
  /** `bus/fsBrowseDirectories`：工作区选择对话框的只读目录浏览（只回目录名）。 */
  browseDirectories?(input?: { path?: string }): Promise<RpcOutcome<FsBrowseDirectoriesResponse>>
  /** `bus/projectRegister`：未登记的文件夹一步登记为 ACTIVE 工作区（同 workdir 幂等）。 */
  registerWorkspace?(input: { workdir: string; name?: string; scenarioId?: string }): Promise<RpcOutcome<ProjectRegisterResponse>>
  /** `bus/modelCatalog`：模型路由 / 当前会话级选择 / 绑定工作区路由的唯一读面。 */
  modelCatalog?(input?: { sessionId?: string }): Promise<RpcOutcome<ModelCatalogResponse>>
  /** `bus/modelRouteSet`：写工作区路由（显式应用语义由服务端决定）。 */
  setModelRoute?(input: { workspaceId: string; routeId: string }): Promise<RpcOutcome<ModelRouteSetResponse>>
  /** `bus/modelSelect`：指定会话级模型选择（缺省 = 当前活跃会话）。 */
  setModelSelection?(input: { routeId: string; reasoningMode?: string; sessionId?: string }): Promise<RpcOutcome<ModelSelectResponse>>
  /** `bus/attachImage`：上传一张图片，返回附件 id 与展示尺寸。 */
  uploadImage(input: AttachImageInput): Promise<RpcOutcome<AttachImageResponse>>
  /** `bus/attachFile`：上传一份文档 / ZIP / 文本，返回结构化摘要。 */
  uploadFile?(input: AttachFileInput): Promise<RpcOutcome<AttachFileResponse>>
  /** K1 `bus/vaultQuery`：@ 菜单的知识库联想（只读；未绑定 / 不可用时局部降级）。 */
  vaultQuery?(input: VaultQueryRequest): Promise<RpcOutcome<VaultQueryResponse>>
  /** K1 `bus/vaultRead`：发送前校验引用版本 / 引文抽屉回读原文（只读）。 */
  vaultRead?(input: VaultReadRequest): Promise<RpcOutcome<VaultReadResponse>>
}

/**
 * 默认端口：既有通道（`session.ts` 的提交 / 打断 / 重连 + 同源 rpc 的两个 bus 方法）。
 * 语义与 wire 名逐条对应，不做任何本地决策。
 *
 * 实现体在 `protocol/composer-fallback.ts`（协议层）：UI 模块本身不直连 rpc / session，
 * 应用装配始终注入受控桥端口；这里只保留无桥上下文（SSR / 组件单测）的既有行为。
 */
export { rpcComposerCommandPort } from '../protocol/composer-fallback.ts'
const rpcPort: ComposerCommandPort = rpcComposerCommandPort

let port: ComposerCommandPort = rpcPort
let source: 'rpc' | 'host-bridge' = 'rpc'

/** 装配层注入受控桥端口（应用生命周期内只调一次）。 */
export function attachComposerCommandPort(next: ComposerCommandPort): void {
  port = next
  source = 'host-bridge'
}

/** 卸回既有通道（测试隔离 / 模块停用用；生产装配不主动调用）。 */
export function detachComposerCommandPort(): void {
  port = rpcPort
  source = 'rpc'
}

/** 诊断：输入器命令当前走哪条路（`rpc` = 尚未接桥）。 */
export function composerCommandSource(): 'rpc' | 'host-bridge' {
  return source
}

/** 当前端口（组件只通过它发命令）。 */
export function composerCommandPort(): ComposerCommandPort {
  return port
}

/**
 * 当前会话主题（`session:<sessionId>`）；未连接时 undefined。
 *
 * 实现体在协议层兜底文件（保持组件层零直连；装配层仍从本模块取同一函数）。
 */
export { composerSessionTopic } from '../protocol/composer-fallback.ts'

// ── 焦点与文本插入接缝（D1 / D6）：改动批注 / 错误卡需要把内容与焦点送回输入器 ──

let focusHandler: (() => void) | undefined
let insertHandler: ((text: string) => void) | undefined

/** 输入器挂载时登记焦点回调（返回注销函数）。 */
export function registerComposerFocus(handler: (() => void) | undefined): () => void {
  focusHandler = handler
  return () => {
    if (focusHandler === handler) focusHandler = undefined
  }
}

/** 把焦点送回输入框（没有挂载时安全 no-op）。 */
export function focusComposer(): void {
  focusHandler?.()
}

/** 输入器挂载时登记文本插入回调（返回注销函数）。 */
export function registerComposerInsert(handler: ((text: string) => void) | undefined): () => void {
  insertHandler = handler
  return () => {
    if (insertHandler === handler) insertHandler = undefined
  }
}

/** 将文本追加或插入到输入框，并聚焦（没有挂载时安全 no-op）。 */
export function insertComposerText(text: string): void {
  insertHandler?.(text)
  focusComposer()
}

// ── 草稿空/非空探针（TODO-A A1：找回动作只在草稿为空时自动填入，绝不拼接两份输入） ──

let draftEmptyHandler: (() => boolean) | undefined
let draftBusyHandler: (() => boolean) | undefined

/** 输入器挂载时登记「当前草稿是否为空」的只读探针（返回注销函数）。 */
export function registerComposerDraftProbe(handler: (() => boolean) | undefined): () => void {
  draftEmptyHandler = handler
  return () => {
    if (draftEmptyHandler === handler) draftEmptyHandler = undefined
  }
}

/** 输入器挂载时登记「草稿是否有在途工作」的只读探针（上传 / 解析 / 组字）。 */
export function registerComposerDraftBusyProbe(handler: (() => boolean) | undefined): () => void {
  draftBusyHandler = handler
  return () => {
    if (draftBusyHandler === handler) draftBusyHandler = undefined
  }
}

/**
 * 当前草稿是否为空（正文空白 + 无附件 + 无知识库引用，且没有在途工作）。
 *
 * **fail-closed**：输入器没有挂载 / 没登记探针时返回 false——调用方不得自动填入，
 * 避免在不确定的情况下把两份输入拼成一条消息。
 */
export function composerDraftIsEmpty(): boolean {
  return draftEmptyHandler?.() === true
}

/** 当前草稿是否有在途工作（供找回提示区分「已有内容」与「还在准备」）。 */
export function composerDraftHasInFlight(): boolean {
  return draftBusyHandler?.() === true
}
