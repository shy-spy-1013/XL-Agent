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
import type { VaultQueryResponse, VaultReadResponse } from '@personal/event-bus/vault-contract'
import type {
  CloudWorkspaceCreateResponse,
  NodeBrowseDirsResponse,
  NodesListResponse,
  NodeWorkspaceAddResponse,
  NodeWorkspaceRemoveResponse,
  SessionSetNodeResponse,
} from '@personal/event-bus/node-mesh-contract'
import type { ComposerBindingView, ComposerCommandPort } from '../ui/ComposerRuntime.ts'
import {
  askSessionSideQuestion,
  cancelInboxInput,
  clearSessionContext,
  compactSessionContext,
  currentSessionTopic,
  interruptRun,
  loadInboxList,
  loadSessionContextStatus,
  reclassifyInboxInput,
  redoSessionConversation,
  retryConnection,
  submitInboxText,
  submitText,
  undoSessionConversation,
} from '../session.ts'
import { rpc } from './rpc.ts'
import { sessionActorArg } from '../store/actor-session.ts'

export const rpcComposerCommandPort: ComposerCommandPort = {
  submit: async ({ text, attachments, knowledgeRefs }) => ({ accepted: await submitText(text, attachments ?? [], knowledgeRefs) }),
  submitInbox: async ({ sessionId, text, delivery, knowledgeRefs, inputId, write }) => {
    const outcome = await submitInboxText(sessionId, text, delivery, knowledgeRefs, {
      ...(inputId === undefined ? {} : { inputId }),
      ...(write === undefined ? {} : { write }),
    })
    return {
      accepted: outcome.accepted,
      ...(outcome.inputId === undefined ? {} : { inputId: outcome.inputId }),
      ...(outcome.status === undefined ? {} : { status: outcome.status }),
      ...(outcome.delivery === undefined ? {} : { delivery: outcome.delivery }),
      ...(outcome.deduplicated === undefined ? {} : { deduplicated: outcome.deduplicated }),
      ...(outcome.merged === undefined ? {} : { merged: outcome.merged }),
      ...(outcome.code === undefined ? {} : { code: outcome.code }),
      ...(outcome.message === undefined ? {} : { message: outcome.message }),
    }
  },
  inboxList: ({ sessionId, limit }) => loadInboxList(sessionId, limit),
  inboxCancel: ({ inputId, reason }) => cancelInboxInput(inputId, reason),
  inboxReclassify: ({ inputId, delivery }) => reclassifyInboxInput(inputId, delivery),
  contextStatus: ({ sessionId }) => loadSessionContextStatus(sessionId),
  sessionClear: async ({ sessionId }) => {
    const outcome = await clearSessionContext(sessionId)
    return {
      accepted: outcome.accepted,
      ...(outcome.inputId === undefined ? {} : { inputId: outcome.inputId }),
      ...(outcome.controlKind === undefined ? {} : { controlKind: outcome.controlKind }),
      ...(outcome.status === undefined ? {} : { status: outcome.status }),
      ...(outcome.deduplicated === undefined ? {} : { deduplicated: outcome.deduplicated }),
      ...(outcome.merged === undefined ? {} : { merged: outcome.merged }),
      ...(outcome.code === undefined ? {} : { code: outcome.code }),
      ...(outcome.message === undefined ? {} : { message: outcome.message }),
    }
  },
  sessionCompact: async ({ sessionId }) => {
    const outcome = await compactSessionContext(sessionId)
    return {
      accepted: outcome.accepted,
      ...(outcome.inputId === undefined ? {} : { inputId: outcome.inputId }),
      ...(outcome.controlKind === undefined ? {} : { controlKind: outcome.controlKind }),
      ...(outcome.status === undefined ? {} : { status: outcome.status }),
      ...(outcome.deduplicated === undefined ? {} : { deduplicated: outcome.deduplicated }),
      ...(outcome.merged === undefined ? {} : { merged: outcome.merged }),
      ...(outcome.code === undefined ? {} : { code: outcome.code }),
      ...(outcome.message === undefined ? {} : { message: outcome.message }),
    }
  },
  sessionSideQuestion: ({ sessionId, question }) => askSessionSideQuestion(sessionId, question),
  sessionUndo: ({ sessionId }) => undoSessionConversation(sessionId),
  sessionRedo: ({ sessionId }) => redoSessionConversation(sessionId),
  interrupt: async () => ({ interrupted: await interruptRun() }),
  retry: () => {
    retryConnection()
  },
  overview: (input) => rpc<SettingsOverviewResponse>('bus/settingsOverview', { ...(input?.sessionId === undefined ? sessionActorArg() : { sessionId: input.sessionId }) }),
  applyExecution: (input) => rpc<SettingsExecutionResponse>('bus/settingsExecution', {
    ...input,
    ...(input.sessionId === undefined ? sessionActorArg() : {}),
  }),
  nodesList: (input) => rpc<NodesListResponse>('bus/nodesList', {
    ...(input?.sessionId === undefined ? sessionActorArg() : { sessionId: input.sessionId }),
  }),
  setSessionNode: ({ nodeId, workspaceId, sessionId }) => rpc<SessionSetNodeResponse>('bus/sessionSetNode', {
    nodeId,
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...(sessionId === undefined ? sessionActorArg() : { sessionId }),
  }),
  cloudWorkspaceCreate: ({ name, sessionId }) => rpc<CloudWorkspaceCreateResponse>('bus/cloudWorkspaceCreate', {
    name,
    ...(sessionId === undefined ? sessionActorArg() : { sessionId }),
  }),
  nodeBrowseDirs: ({ nodeId, relativePath }) => rpc<NodeBrowseDirsResponse>('bus/nodeBrowseDirs', {
    nodeId,
    ...(relativePath === undefined ? {} : { relativePath }),
  }),
  nodeWorkspaceAdd: ({ nodeId, relativePath, label }) => rpc<NodeWorkspaceAddResponse>('bus/nodeWorkspaceAdd', {
    nodeId,
    relativePath,
    ...(label === undefined ? {} : { label }),
  }),
  nodeWorkspaceRemove: ({ nodeId, workspaceId }) => rpc<NodeWorkspaceRemoveResponse>('bus/nodeWorkspaceRemove', {
    nodeId,
    workspaceId,
  }),
  workspaces: () => rpc<ScenariosResponse>('bus/scenarios'),
  bindWorkspace: async ({ workspaceId }) => {
    const outcome = await rpc<unknown>('bus/workspaceBind', { workspaceId })
    if (!outcome.ok) return outcome
    return { ok: true, status: outcome.status, value: bindingViewOf(outcome.value) }
  },
  modelCatalog: (input) => rpc<ModelCatalogResponse>('bus/modelCatalog', { ...(input?.sessionId === undefined ? sessionActorArg() : { sessionId: input.sessionId }) }),
  setModelRoute: ({ workspaceId, routeId }) => rpc<ModelRouteSetResponse>('bus/modelRouteSet', { workspaceId, routeId }),
  setModelSelection: ({ routeId, sessionId }) => rpc<ModelSelectResponse>('bus/modelSelect', {
    routeId,
    ...(sessionId === undefined ? sessionActorArg() : { sessionId }),
  }),
  uploadImage: (input: AttachImageInput) => rpc<AttachImageResponse>('bus/attachImage', { ...input }),
  uploadFile: (input: AttachFileInput) => rpc<AttachFileResponse>('bus/attachFile', { ...input }),
  // K1：无宿主桥的上下文（SSR / 单测）仍按既有 rpc 形状转发；生产走受控桥。
  vaultQuery: (input) => rpc<VaultQueryResponse>('bus/vaultQuery', { request: { ...input } }),
  vaultRead: (input) => rpc<VaultReadResponse>('bus/vaultRead', { request: { ...input } }),
}

/** `bus/workspaceBind` 的回执兼容面（成功 / 领域拒绝都可能是 200）。 */
function bindingViewOf(value: unknown): ComposerBindingView {
  const record = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const binding = typeof record.binding === 'object' && record.binding !== null
    ? record.binding as Record<string, unknown>
    : null
  const error = typeof record.error === 'object' && record.error !== null
    ? record.error as Record<string, unknown>
    : null
  return {
    ok: record.ok === true,
    ...(typeof error?.code === 'string' ? { code: error.code } : {}),
    ...(typeof error?.message === 'string' ? { message: error.message } : {}),
    ...(typeof binding?.workspaceId === 'string' || binding?.workspaceId === null
      ? { workspaceId: binding.workspaceId as string | null }
      : {}),
    ...(typeof binding?.scenarioId === 'string' || binding?.scenarioId === null
      ? { scenarioId: binding.scenarioId as string | null }
      : {}),
    ...(typeof binding?.workdir === 'string' || binding?.workdir === null
      ? { workdir: binding.workdir as string | null }
      : {}),
    ...(typeof record.code === 'string' ? { code: record.code } : {}),
    ...(typeof record.message === 'string' ? { message: record.message } : {}),
  }
}

/** 当前会话主题（`session:<id>`）；未连接时 undefined。 */
export function composerSessionTopic(): string | undefined {
  return currentSessionTopic()
}
