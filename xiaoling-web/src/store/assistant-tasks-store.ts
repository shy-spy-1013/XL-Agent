import type { AssistantTasksListResponse, AssistantTaskView } from '@personal/assistant-tasks/contract'
import { useEffect } from 'react'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'

/**
 * 阶段 1a · 晓灵后台长任务前端状态（独立账本投影）。
 *
 * - 列表：`load()` 读 `bus/assistantTasksList`；所有取消 / 重试 / 标已读就地替换该条；
 * - 自适应轮询：有排队或运行中任务时每 2.5 秒刷新进度，空闲时每 30 秒核对一次，仅在页面可见时运行。
 */

export interface AssistantTaskUiError {
  readonly message: string
  readonly detail: string
}

type RpcOutcome<T> = Awaited<ReturnType<typeof rpc<T>>>

function reasonOf(outcome: RpcOutcome<unknown>): string | undefined {
  if (outcome.ok) return undefined
  const details = (outcome.error as { details?: unknown } | undefined)?.details
  const reason = typeof details === 'object' && details !== null ? (details as { reason?: unknown }).reason : undefined
  return typeof reason === 'string' && reason.length > 0 ? reason : undefined
}

function errorOf(outcome: RpcOutcome<unknown>, fallback: string): AssistantTaskUiError {
  const code = outcome.ok ? '' : outcome.error?.code ?? ''
  const message = outcome.ok ? '' : outcome.error?.message ?? ''
  return {
    message: code === 'bus/assistant-task-failed' && message.length > 0 ? message : fallback,
    detail: `${code} · ${reasonOf(outcome) ?? message}`.trim(),
  }
}

function thrown(error: unknown, fallback: string): AssistantTaskUiError {
  return { message: fallback, detail: error instanceof Error ? error.message : String(error) }
}

export const ACTIVE_TASK_POLL_MS = 2_500
export const IDLE_TASK_POLL_MS = 30_000

interface AssistantTasksState {
  items: AssistantTaskView[]
  loaded: boolean
  loading: boolean
  available: boolean
  error: AssistantTaskUiError | null
  now: number
  busyId: string | null
  detailTaskId: string | null
  load: () => Promise<void>
  cancel: (id: string) => Promise<AssistantTaskUiError | null>
  retry: (id: string) => Promise<AssistantTaskUiError | null>
  markRead: (id: string) => Promise<AssistantTaskUiError | null>
  openDetail: (id: string) => void
  closeDetail: () => void
}

let loadSeq = 0

export const useAssistantTasksStore = create<AssistantTasksState>((set, get) => {
  const replace = (view: AssistantTaskView): void => {
    const items = get().items
    const index = items.findIndex((item) => item.id === view.id)
    set({ items: index === -1 ? [view, ...items] : items.map((item) => (item.id === view.id ? view : item)) })
  }

  const mutate = async (
    id: string,
    method: string,
    args: Record<string, unknown>,
    fallback: string,
    setBusy = true,
  ): Promise<AssistantTaskUiError | null> => {
    if (setBusy) set({ busyId: id })
    try {
      const outcome = await rpc<AssistantTaskView>(method, args)
      if (!outcome.ok) return errorOf(outcome, fallback)
      replace(outcome.value)
      return null
    } catch (error) {
      return thrown(error, fallback)
    } finally {
      if (setBusy) set({ busyId: null })
    }
  }

  return {
    items: [],
    loaded: false,
    loading: false,
    available: true,
    error: null,
    now: Date.now(),
    busyId: null,
    detailTaskId: null,

    load: async () => {
      const seq = ++loadSeq
      set({ loading: true, error: null })
      try {
        const outcome = await rpc<AssistantTasksListResponse>('bus/assistantTasksList', {})
        if (seq !== loadSeq) return
        if (!outcome.ok) {
          set({ loading: false, error: errorOf(outcome, '后台任务暂时没读出来，你的聊天不受影响。') })
          return
        }
        set({
          loading: false,
          loaded: true,
          available: outcome.value.available,
          items: [...outcome.value.items],
          now: outcome.value.now,
          error: null,
        })
      } catch (error) {
        if (seq !== loadSeq) return
        set({ loading: false, error: thrown(error, '后台任务暂时没读出来，你的聊天不受影响。') })
      }
    },

    cancel: (id) => mutate(id, 'bus/assistantTasksCancel', { id }, '没能取消，请稍后再试。'),
    retry: (id) => mutate(id, 'bus/assistantTasksRetry', { id }, '没能重新开始，请稍后再试。'),
    markRead: (id) => mutate(id, 'bus/assistantTasksMarkRead', { id }, '没能标记已读，请稍后再试。', false),

    openDetail: (id) => {
      set({ detailTaskId: id })
      void useAssistantTasksStore.getState().load()
    },
    closeDetail: () => set({ detailTaskId: null }),
  }
})

export function useAssistantTasksPolling(enabled = true): void {
  const hasRunning = useAssistantTasksStore((state) =>
    state.items.some((item) => item.status === 'queued' || item.status === 'running'),
  )
  useEffect(() => {
    if (!enabled) return
    const poll = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void useAssistantTasksStore.getState().load()
    }
    poll()
    const timer = setInterval(poll, hasRunning ? ACTIVE_TASK_POLL_MS : IDLE_TASK_POLL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') poll()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enabled, hasRunning])
}
