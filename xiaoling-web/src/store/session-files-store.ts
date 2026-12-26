import type {
  SessionFilePreviewResponse,
  SessionFilesListResponse,
  SessionFileView,
} from '@personal/session-files/contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'


export interface SessionFileUiError {
  message: string
  detail: string
}

type RpcOutcome<T> = Awaited<ReturnType<typeof rpc<T>>>

function errorOf(outcome: RpcOutcome<unknown>, fallback: string): SessionFileUiError {
  const code = outcome.ok ? '' : outcome.error?.code ?? ''
  const message = outcome.ok ? '' : outcome.error?.message ?? ''
  const details = outcome.ok ? undefined : (outcome.error as { details?: unknown } | undefined)?.details
  const reason = typeof details === 'object' && details !== null ? (details as { reason?: unknown }).reason : undefined
  return {
    message: code === 'bus/session-file-failed' && message.length > 0 ? message : fallback,
    detail: `${code} · ${typeof reason === 'string' && reason.length > 0 ? reason : message}`.trim(),
  }
}

export type SessionFilePane =
  | { mode: 'list' }
  | { mode: 'preview'; fileId: string }

interface PreviewState {
  fileId: string
  loading: boolean
  data: SessionFilePreviewResponse | null
  error: SessionFileUiError | null
}

interface SessionFilesState {
  sessionId: string | null
  items: SessionFileView[]
  loaded: boolean
  loading: boolean
  available: boolean
  error: SessionFileUiError | null
  pane: SessionFilePane | null
  preview: PreviewState | null
  loadList: (sessionId: string | null) => Promise<void>
  openList: () => void
  openPreview: (fileId: string) => Promise<void>
  closePane: () => void
}

let listSeq = 0
let previewSeq = 0

export const useSessionFilesStore = create<SessionFilesState>((set, get) => ({
  sessionId: null,
  items: [],
  loaded: false,
  loading: false,
  available: true,
  error: null,
  pane: null,
  preview: null,
  async loadList(sessionId) {
    const seq = ++listSeq
    if (sessionId === null) {
      set({ sessionId: null, items: [], loaded: true, loading: false, error: null, pane: null, preview: null })
      return
    }
    const switched = get().sessionId !== sessionId
    set({
      sessionId,
      loading: true,
      error: null,
      ...(switched ? { items: [], loaded: false, pane: null, preview: null } : {}),
    })
    try {
      const outcome = await rpc<SessionFilesListResponse>('bus/sessionFilesList', { sessionId })
      if (seq !== listSeq) return
      if (!outcome.ok) {
        set({ loading: false, loaded: true, error: errorOf(outcome, '文件列表暂时没读出来') })
        return
      }
      set({ loading: false, loaded: true, available: outcome.value.available, items: outcome.value.items })
    } catch (error) {
      if (seq !== listSeq) return
      set({ loading: false, loaded: true, error: { message: '文件列表暂时没读出来', detail: error instanceof Error ? error.message : String(error) } })
    }
  },
  openList() {
    set({ pane: { mode: 'list' } })
    if (get().sessionId) void get().loadList(get().sessionId)
  },
  async openPreview(fileId) {
    const seq = ++previewSeq
    set({ pane: { mode: 'preview', fileId }, preview: { fileId, loading: true, data: null, error: null } })
    try {
      const outcome = await rpc<SessionFilePreviewResponse>('bus/sessionFilePreview', { fileId })
      if (seq !== previewSeq) return
      set({
        preview: outcome.ok
          ? { fileId, loading: false, data: outcome.value, error: null }
          : { fileId, loading: false, data: null, error: errorOf(outcome, '这个文件暂时打不开') },
      })
    } catch (error) {
      if (seq !== previewSeq) return
      set({ preview: { fileId, loading: false, data: null, error: { message: '这个文件暂时打不开', detail: error instanceof Error ? error.message : String(error) } } })
    }
  },
  closePane() {
    previewSeq += 1
    set({ pane: null, preview: null })
  },
}))

export async function fetchSessionFiles(sessionId: string): Promise<SessionFileView[]> {
  try {
    const outcome = await rpc<SessionFilesListResponse>('bus/sessionFilesList', { sessionId })
    return outcome.ok ? outcome.value.items : []
  } catch {
    return []
  }
}
