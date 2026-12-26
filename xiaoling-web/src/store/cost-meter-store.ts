import type { SessionContextMeterSnapshot, SessionMeterResponse } from '@personal/cost-metering/contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'


export const SHOW_REPLY_COST_STORAGE_KEY = 'personal.chat.showReplyCost'

export function readShowReplyCostPreference(): boolean {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return true
    const raw = window.localStorage.getItem(SHOW_REPLY_COST_STORAGE_KEY)
    return raw === 'false' ? false : true
  } catch {
    return true
  }
}

export function writeShowReplyCostPreference(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || window.localStorage === undefined) return
    window.localStorage.setItem(SHOW_REPLY_COST_STORAGE_KEY, enabled ? 'true' : 'false')
  } catch {
    // 隐私模式或存储不可用时保持当前会话内存切换有效。
  }
}

export interface CostMeterError {
  readonly message: string
  readonly code: string
}

export interface CostMeterStore {
  /** 是否在每条 AI 回复「复制」旁显示金额（默认开启；设置页可关）。 */
  showReplyCost: boolean
  /** 最近一次按需拉取的上下文与费用快照（与 chat.sessionMeter 取更新者）。 */
  fetched: SessionContextMeterSnapshot | null
  /** 该快照对应的会话键（含空会话 '__pending__' 映射为 ''）。 */
  fetchedKey: string | null
  loading: boolean
  error: CostMeterError | null
  setShowReplyCost(enabled: boolean): void
  refreshSessionMeter(input: {
    sessionId: string | null
    providerId?: string | null
    modelId?: string | null
    mode: 'assistant' | 'workbench'
  }): Promise<void>
  clearError(): void
}

let requestSeq = 0

export const useCostMeterStore = create<CostMeterStore>((set) => ({
  showReplyCost: readShowReplyCostPreference(),
  fetched: null,
  fetchedKey: null,
  loading: false,
  error: null,
  setShowReplyCost: (enabled) => {
    writeShowReplyCostPreference(enabled)
    set({ showReplyCost: enabled })
  },
  clearError: () => set({ error: null }),
  refreshSessionMeter: async (input) => {
    const seq = ++requestSeq
    const sid = input.sessionId ?? ''
    set((state) => ({
      loading: true,
      // 仅在切换到了不同会话时清旧错误，绝不把当前快照清成 0
      error: state.fetchedKey === sid ? state.error : null,
    }))
    try {
      const outcome = await rpc<SessionMeterResponse>('bus/sessionMeter', {
        ...(sid.length > 0 ? { sessionId: sid } : {}),
        ...(input.providerId ? { providerId: input.providerId } : {}),
        ...(input.modelId ? { modelId: input.modelId } : {}),
        mode: input.mode,
      })
      if (seq !== requestSeq) return
      if (!outcome.ok) {
        set({
          loading: false,
          error: {
            message: '暂时算不出',
            code: outcome.error?.code ?? outcome.error?.message ?? 'SESSION_METER_FAILED',
          },
        })
        return
      }
      if (!outcome.value.available || outcome.value.snapshot === null) {
        set({
          loading: false,
          error: {
            message: '暂时算不出',
            code: outcome.value.reason ?? 'SESSION_METER_UNAVAILABLE',
          },
        })
        return
      }
      set({
        loading: false,
        fetched: outcome.value.snapshot,
        fetchedKey: sid,
        error: null,
      })
    } catch (error) {
      if (seq !== requestSeq) return
      set({
        loading: false,
        error: {
          message: '暂时算不出',
          code: error instanceof Error ? error.message : String(error),
        },
      })
    }
  },
}))

/**
 * 合并会话实时推送（`chat.sessionMeter`）与按需拉取（`store.fetched`），取当前会话最新的一份。
 * 生成期间若新会话尚未收到快照，绝不把正在展示的旧值清成 0。
 */
export function selectEffectiveSessionMeter(
  pushed: SessionContextMeterSnapshot | null,
  fetched: SessionContextMeterSnapshot | null,
  activeSessionId: string | null,
): SessionContextMeterSnapshot | null {
  const sid = activeSessionId ?? ''
  const pushedMatch = pushed !== null && sid !== '' && pushed.sessionId === sid ? pushed : null
  const fetchedMatch = fetched !== null && (sid === '' ? fetched.sessionId === '' : fetched.sessionId === sid) ? fetched : null
  if (pushedMatch !== null && fetchedMatch !== null) {
    if (pushedMatch.updatedAt >= fetchedMatch.updatedAt) {
      // 超长对话增量推送（repliesPartial=true）只带最后一条回复；合并保留全量历史轮次明细。
      if (pushedMatch.repliesPartial === true) {
        return {
          ...pushedMatch,
          repliesByTurn: {
            ...fetchedMatch.repliesByTurn,
            ...pushedMatch.repliesByTurn,
          },
        }
      }
      return pushedMatch
    }
    return fetchedMatch
  }
  return pushedMatch ?? fetchedMatch
}
