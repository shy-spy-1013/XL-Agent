import type {
  AssistantScheduleCreateInput,
  AssistantScheduleInboxItem,
  AssistantScheduleInboxResponse,
  AssistantScheduleListResponse,
  AssistantScheduleUpdatePatch,
  DispatchScheduleView as AssistantScheduleView,
  AssistantFireStatus,
} from '@personal/assistant-schedule/contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'


export interface ScheduleUiError {
  /** 给人看的一句话。 */
  message: string
  /** 原始错误码 / 详情（界面收进默认折叠的「技术细节」）。 */
  detail: string
}

type RpcOutcome<T> = Awaited<ReturnType<typeof rpc<T>>>

function reasonOf(outcome: RpcOutcome<unknown>): string | undefined {
  if (outcome.ok) return undefined
  const details = (outcome.error as { details?: unknown } | undefined)?.details
  const reason = typeof details === 'object' && details !== null ? (details as { reason?: unknown }).reason : undefined
  return typeof reason === 'string' && reason.length > 0 ? reason : undefined
}

function errorOf(outcome: RpcOutcome<unknown>, fallback: string): ScheduleUiError {
  const code = outcome.ok ? '' : outcome.error?.code ?? ''
  const message = outcome.ok ? '' : outcome.error?.message ?? ''
  return {
    // 定时任务服务的拒绝原因本身就是人话（如「这个时间已经过去了」），直接展示；其它错误给通用文案。
    message: code === 'bus/assistant-schedule-failed' && message.length > 0 ? message : fallback,
    // 技术细节优先放服务端原始原因（通用文案时真正的错误在 details.reason 里）。
    detail: `${code} · ${reasonOf(outcome) ?? message}`.trim(),
  }
}

function thrown(error: unknown, fallback: string): ScheduleUiError {
  return { message: fallback, detail: error instanceof Error ? error.message : String(error) }
}

export const INBOX_POLL_MS = 30_000

interface AssistantScheduleState {
  items: AssistantScheduleView[]
  /** 已删除 / 撤销的 id（对话卡片据此显示「已撤销」）。 */
  removedIds: Record<string, true>
  loaded: boolean
  loading: boolean
  available: boolean
  error: ScheduleUiError | null
  now: number
  busyId: string | null
  inbox: AssistantScheduleInboxItem[]
  load: () => Promise<void>
  create: (input: AssistantScheduleCreateInput) => Promise<{ ok: true; view: AssistantScheduleView } | { ok: false; error: ScheduleUiError }>
  update: (id: string, patch: AssistantScheduleUpdatePatch) => Promise<{ ok: true; view: AssistantScheduleView } | { ok: false; error: ScheduleUiError }>
  setEnabled: (id: string, enabled: boolean) => Promise<ScheduleUiError | null>
  remove: (id: string) => Promise<ScheduleUiError | null>
  confirm: (view: AssistantScheduleView) => Promise<ScheduleUiError | null>
  runNow: (id: string) => Promise<ScheduleUiError | null>
  pollInbox: () => Promise<void>
  snooze: (fireId: string, minutes: number) => Promise<ScheduleUiError | null>
  markRead: (fireId: string) => Promise<ScheduleUiError | null>
}

let loadSeq = 0

export const useAssistantScheduleStore = create<AssistantScheduleState>((set, get) => {
  const replace = (view: AssistantScheduleView): void => {
    const items = get().items
    const index = items.findIndex((item) => item.id === view.id)
    if (view.status === 'deleted') {
      set({ items: items.filter((item) => item.id !== view.id), removedIds: { ...get().removedIds, [view.id]: true } })
      return
    }
    set({ items: index === -1 ? [view, ...items] : items.map((item) => (item.id === view.id ? view : item)) })
  }

  const mutate = async (
    id: string,
    method: string,
    args: Record<string, unknown>,
    fallback: string,
  ): Promise<ScheduleUiError | null> => {
    set({ busyId: id })
    try {
      const outcome = await rpc<AssistantScheduleView | { schedule: AssistantScheduleView }>(method, args)
      if (!outcome.ok) return errorOf(outcome, fallback)
      const value = outcome.value
      replace('schedule' in value ? value.schedule : value)
      return null
    } catch (error) {
      return thrown(error, fallback)
    } finally {
      set({ busyId: null })
    }
  }

  return {
    items: [],
    removedIds: {},
    loaded: false,
    loading: false,
    available: true,
    error: null,
    now: Date.now(),
    busyId: null,
    inbox: [],

    load: async () => {
      const seq = ++loadSeq
      set({ loading: true, error: null })
      try {
        const outcome = await rpc<AssistantScheduleListResponse<AssistantFireStatus>>('bus/assistantScheduleList', {})
        if (seq !== loadSeq) return
        if (!outcome.ok) {
          set({ loading: false, error: errorOf(outcome, '定时任务暂时没读出来，你的聊天不受影响。') })
          return
        }
        set({
          loading: false,
          loaded: true,
          available: outcome.value.available,
          items: outcome.value.items,
          now: outcome.value.now,
          error: null,
        })
      } catch (error) {
        if (seq !== loadSeq) return
        set({ loading: false, error: thrown(error, '定时任务暂时没读出来，你的聊天不受影响。') })
      }
    },

    create: async (input) => {
      try {
        const outcome = await rpc<AssistantScheduleView>('bus/assistantScheduleCreate', { input })
        if (!outcome.ok) return { ok: false, error: errorOf(outcome, '没建成功，请检查后再试。') }
        replace(outcome.value)
        return { ok: true, view: outcome.value }
      } catch (error) {
        return { ok: false, error: thrown(error, '没建成功，请稍后再试。') }
      }
    },

    update: async (id, patch) => {
      try {
        const outcome = await rpc<AssistantScheduleView>('bus/assistantScheduleUpdate', { id, patch })
        if (!outcome.ok) return { ok: false, error: errorOf(outcome, '没改成功，请检查后再试。') }
        replace(outcome.value)
        return { ok: true, view: outcome.value }
      } catch (error) {
        return { ok: false, error: thrown(error, '没改成功，请稍后再试。') }
      }
    },

    setEnabled: (id, enabled) => mutate(id, 'bus/assistantScheduleSetEnabled', { id, enabled }, enabled ? '没能开启，请稍后再试。' : '没能暂停，请稍后再试。'),
    remove: (id) => mutate(id, 'bus/assistantScheduleDelete', { id }, '没删掉，请稍后再试。'),
    confirm: async view => {
      const expected = { expectedVersion: view.version, expectedDigest: view.confirmDigest }
      const error = await mutate(view.id, 'bus/assistantScheduleConfirm', { id: view.id, expected }, '没确认成功，请稍后再试。')
      if (error) {
        await get().load()
        if (error.message.includes('状态已变更') && !get().error) error.message = '任务已更改或删除，已刷新，请核对后再确认。'
      }
      return error
    },
    runNow: (id) => mutate(id, 'bus/assistantScheduleRunNow', { id }, '没执行成功，请稍后再试。'),

    pollInbox: async () => {
      try {
        const outcome = await rpc<AssistantScheduleInboxResponse>('bus/assistantScheduleInbox', {})
        if (!outcome.ok || !outcome.value.available) return
        set({ inbox: outcome.value.items, now: outcome.value.now })
      } catch {
        // 下一拍再查；提醒记录不会丢。
      }
    },

    snooze: async (fireId, minutes) => {
      try {
        const outcome = await rpc<{ dueAt: number }>('bus/assistantScheduleSnooze', { fireId, minutes })
        if (!outcome.ok) return errorOf(outcome, '没设置成功，请稍后再试。')
        set({ inbox: get().inbox.filter((item) => item.fireId !== fireId) })
        return null
      } catch (error) {
        return thrown(error, '没设置成功，请稍后再试。')
      }
    },

    markRead: async (fireId) => {
      set({ inbox: get().inbox.filter((item) => item.fireId !== fireId) })
      try {
        const outcome = await rpc<{ ok: true }>('bus/assistantScheduleMarkRead', { fireId })
        return outcome.ok ? null : errorOf(outcome, '操作没成功，请稍后再试。')
      } catch (error) {
        return thrown(error, '操作没成功，请稍后再试。')
      }
    },
  }
})
