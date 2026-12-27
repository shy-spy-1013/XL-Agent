import type {
  PersonalMemoryItemView,
  PersonalMemoryListResponse,
  PersonalMemoryMutationResponse,
  PersonalMemorySaveRequest,
  PersonalMemorySettingsResponse,
} from '@personal/event-bus/board-contract'
import { create } from 'zustand'
import { rpc } from '../protocol/rpc.ts'


export const PERSONAL_MEMORY_COMMANDS = [
  'bus/personalMemoryList',
  'bus/personalMemorySave',
  'bus/personalMemoryArchive',
  'bus/personalMemoryPurge',
  'bus/personalMemoryRestore',
  'bus/personalMemoryUnpin',
  'bus/personalMemoryUndoMerge',
  'bus/personalMemorySettings',
  'bus/personalMemoryExport',
] as const

export type PersonalMemoryCategoryFilter = 'all' | 'preference' | 'profile' | 'project' | 'lesson'

export interface PersonalMemoryNotice {
  kind: 'ok' | 'error'
  text: string
  /** 删除成功后的 1 键撤销目标。 */
  undoId?: string
  /** 操作进行中（防重复提交）。 */
  busy?: boolean
}

export interface PersonalMemoryEditorDraft {
  /** null = 新建；有值 = 编辑这一条（保存时用 replacesId 覆盖）。 */
  item: PersonalMemoryItemView | null
  content: string
  category: 'preference' | 'profile' | 'project' | 'lesson'
  scope: string
  pinned: boolean
  validFrom: string
  validUntil: string
}

interface PersonalMemoryState {
  items: PersonalMemoryItemView[]
  pinnedCount: number
  pinnedLimit: number
  pinnedFullCount: number | null
  pinnedIndexCount: number
  pinnedOmittedCount: number
  coreCharBudget: number | null
  autoExtractEnabled: boolean
  loading: boolean
  error: string | null
  notice: PersonalMemoryNotice | null
  busy: string | null
  category: PersonalMemoryCategoryFilter
  query: string
  editor: PersonalMemoryEditorDraft | null
  exportPreview: string | null
  load(query?: string): Promise<void>
  save(input: PersonalMemorySaveRequest): Promise<boolean>
  /** 软删；传 `restoreId` = 撤销「更新」（同事务恢复被替代的旧条）。 */
  archive(id: string, restoreId?: string | null): Promise<boolean>
  purge(id: string): Promise<boolean>
  restore(id: string): Promise<boolean>
  unpin(id: string): Promise<boolean>
  undoMerge(id: string): Promise<boolean>
  undoArchive(): Promise<void>
  togglePinned(item: PersonalMemoryItemView): Promise<boolean>
  setAutoExtract(enabled: boolean): Promise<void>
  exportBackup(): Promise<void>
  setCategory(category: PersonalMemoryCategoryFilter): void
  setQuery(query: string): void
  openEditor(item?: PersonalMemoryItemView | null): void
  closeEditor(): void
  clearNotice(): void
  setExportPreview(markdown: string | null): void
}

/** 网络层异常的人话提示（`rpc()` 在断网时直接 throw `RpcTransportError`）。 */
function errorTextOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return `${fallback}（${error.message.trim()}）`
  }
  return fallback
}

export const usePersonalMemoryStore = create<PersonalMemoryState>((set, get) => ({
  items: [],
  pinnedCount: 0,
  pinnedLimit: 20,
  pinnedFullCount: null,
  pinnedIndexCount: 0,
  pinnedOmittedCount: 0,
  coreCharBudget: null,
  autoExtractEnabled: true,
  loading: false,
  error: null,
  notice: null,
  busy: null,
  category: 'all',
  query: '',
  editor: null,
  exportPreview: null,

  async load(query) {
    set({ loading: true, error: null })
    try {
      const result = await rpc<PersonalMemoryListResponse>('bus/personalMemoryList', {})
      if (!result.ok) {
        set({ error: result.error?.message ?? '个人记忆读取失败，请稍后重试' })
        return
      }
      const value = result.value
      if (query && value.available) {
        const matches = await rpc<PersonalMemoryListResponse>('bus/personalMemoryList', { filters: { query, limit: 50 } })
        if (matches.ok && matches.value.available) {
          const ids = new Set(value.items.map(item => item.id))
          value.items.push(...matches.value.items.filter(item => !ids.has(item.id)))
        }
      }
      if (!value.available) {
        set({ error: value.reason ?? '当前没有可用的个人记忆服务' })
        return
      }
      set({
        items: value.items,
        pinnedCount: value.pinnedCount,
        pinnedLimit: value.pinnedLimit,
        pinnedFullCount: value.pinnedFullCount ?? null,
        pinnedIndexCount: value.pinnedIndexCount ?? 0,
        pinnedOmittedCount: value.pinnedOmittedCount ?? 0,
        coreCharBudget: value.coreCharBudget ?? null,
        autoExtractEnabled: value.settings.autoExtractEnabled,
        error: null,
      })
    } catch (error) {
      set({ error: errorTextOf(error, '网络断开，个人记忆暂时读不到') })
    } finally {
      // 无论成功 / 失败 / 断网，loading 都必须落回 false（否则界面永远停在骨架屏）。
      set({ loading: false })
    }
  },

  async save(input) {
    set({ busy: 'save', notice: null })
    try {
      const result = await rpc<PersonalMemoryMutationResponse>('bus/personalMemorySave', { request: { ...input } })
      if (!result.ok) {
        set({ notice: { kind: 'error', text: result.error?.message ?? '保存失败，请检查内容后重试' } })
        return false
      }
      const value = result.value
      if (!value.ok) {
        set({ notice: { kind: 'error', text: value.message || '保存失败，请检查内容后重试' } })
        return false
      }
      await get().load()
      set({
        editor: null,
        notice: {
          kind: 'ok',
          text: value.message === '已更新' ? '已更新这条记忆' : value.message === '已合并到已有的个人记忆' ? '已合并到已有的记忆' : '已记住并立即生效',
        },
      })
      return true
    } catch (error) {
      // 断网 / 异常：保留编辑器草稿（不清 editor），只给红框提示。
      set({ notice: { kind: 'error', text: errorTextOf(error, '保存没有发出去，请检查网络后重试（草稿已保留）') } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async archive(id, restoreId) {
    set({ busy: `archive:${id}`, notice: null })
    try {
      const result = await rpc<PersonalMemoryMutationResponse>('bus/personalMemoryArchive', {
        memoryId: id,
        ...(restoreId === undefined || restoreId === null || restoreId.length === 0 ? {} : { restoreId }),
      })
      if (!result.ok || !result.value.ok) {
        set({ notice: { kind: 'error', text: result.ok ? result.value.message : result.error?.message ?? '删除失败' } })
        return false
      }
      await get().load()
      set({
        notice: {
          kind: 'ok',
          text: restoreId === undefined || restoreId === null || restoreId.length === 0 ? '已移出记忆，可撤销' : '已撤销更新，旧版本已恢复',
          undoId: id,
        },
      })
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: errorTextOf(error, '删除没有发出去，请检查网络后重试') } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async purge(id) {
    set({ busy: `purge:${id}`, notice: null })
    try {
      const result = await rpc<PersonalMemoryMutationResponse>('bus/personalMemoryPurge', { memoryId: id })
      if (!result.ok || !result.value.ok) {
        set({ notice: { kind: 'error', text: result.ok ? result.value.message : result.error?.message ?? '彻底清除失败' } })
        return false
      }
      await get().load()
      set({ notice: { kind: 'ok', text: result.value.message || '已彻底清除，无法撤销' } })
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: errorTextOf(error, '彻底清除没有发出去，请检查网络后重试') } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async restore(id) {
    set({ busy: `restore:${id}`, notice: null })
    try {
      const result = await rpc<PersonalMemoryMutationResponse>('bus/personalMemoryRestore', { memoryId: id })
      if (!result.ok || !result.value.ok) {
        set({ notice: { kind: 'error', text: result.ok ? result.value.message : result.error?.message ?? '恢复失败' } })
        return false
      }
      await get().load()
      set({ notice: { kind: 'ok', text: result.value.message || '已恢复' } })
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: errorTextOf(error, '恢复没有发出去，请检查网络后重试') } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async unpin(id) {
    set({ busy: `unpin:${id}`, notice: null })
    try {
      const result = await rpc<PersonalMemoryMutationResponse>('bus/personalMemoryUnpin', { memoryId: id })
      if (!result.ok || !result.value.ok) {
        set({ notice: { kind: 'error', text: result.ok ? result.value.message : result.error?.message ?? '取消常驻失败' } })
        return false
      }
      await get().load()
      set({ notice: { kind: 'ok', text: result.value.message || '已取消常驻，之后不会再自动设为常驻' } })
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: errorTextOf(error, '取消常驻没有发出去，请检查网络后重试') } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async undoMerge(id) {
    set({ busy: `undo-merge:${id}`, notice: null })
    try {
      const result = await rpc<PersonalMemoryMutationResponse>('bus/personalMemoryUndoMerge', { memoryId: id })
      if (!result.ok || !result.value.ok) {
        set({ notice: { kind: 'error', text: result.ok ? result.value.message : result.error?.message ?? '撤销合并失败' } })
        return false
      }
      await get().load()
      set({ notice: { kind: 'ok', text: result.value.message || '已撤销合并' } })
      return true
    } catch (error) {
      set({ notice: { kind: 'error', text: errorTextOf(error, '撤销合并没有发出去，请检查网络后重试') } })
      return false
    } finally {
      set({ busy: null })
    }
  },

  async undoArchive() {
    const notice = get().notice
    if (notice?.undoId === undefined) return
    await get().restore(notice.undoId)
  },

  async togglePinned(item) {
    if (item.pinned) {
      return get().unpin(item.id)
    }
    return get().save({
      content: item.content,
      category: item.category,
      scope: item.scope,
      pinned: true,
      replacesId: item.id,
    })
  },

  async setAutoExtract(enabled) {
    const previous = get().autoExtractEnabled
    set({ autoExtractEnabled: enabled })
    try {
      const result = await rpc<PersonalMemorySettingsResponse>('bus/personalMemorySettings', { request: { autoExtractEnabled: enabled } })
      if (!result.ok || !result.value.available) {
        set({
          autoExtractEnabled: previous,
          notice: { kind: 'error', text: result.ok ? result.value.reason ?? '开关保存失败' : result.error?.message ?? '开关保存失败' },
        })
        return
      }
      set({ autoExtractEnabled: result.value.settings.autoExtractEnabled, notice: { kind: 'ok', text: enabled ? '已开启：对话后自动整理' : '已关闭：对话后不再自动整理' } })
    } catch (error) {
      set({ autoExtractEnabled: previous, notice: { kind: 'error', text: errorTextOf(error, '开关没有保存成功，请检查网络后重试') } })
    }
  },

  async exportBackup() {
    set({ busy: 'export' })
    try {
      const result = await rpc<{ available: boolean; reason?: string; markdown: string }>('bus/personalMemoryExport', {})
      if (!result.ok || !result.value.available) {
        set({ notice: { kind: 'error', text: result.ok ? result.value.reason ?? '导出失败' : result.error?.message ?? '导出失败' } })
        return
      }
      set({ exportPreview: result.value.markdown })
    } catch (error) {
      set({ notice: { kind: 'error', text: errorTextOf(error, '导出没有发出去，请检查网络后重试') } })
    } finally {
      set({ busy: null })
    }
  },

  setCategory(category) {
    set({ category })
  },

  setQuery(query) {
    set({ query })
  },

  openEditor(item = null) {
    set({
      editor: item === null
        ? { item: null, content: '', category: 'preference', scope: 'global', pinned: false, validFrom: '', validUntil: '' }
        : {
            item,
            content: item.content,
            category: item.category,
            scope: item.scope,
            pinned: item.pinned,
            validFrom: item.validFrom ?? '',
            validUntil: item.validUntil ?? '',
          },
      notice: null,
    })
  },

  closeEditor() {
    set({ editor: null })
  },

  clearNotice() {
    set({ notice: null })
  },

  setExportPreview(markdown) {
    set({ exportPreview: markdown })
  },
}))

/** 过滤后的列表（纯函数；单测可直接覆盖）。 */
export function filteredPersonalMemories(
  items: readonly PersonalMemoryItemView[],
  input: { category: PersonalMemoryCategoryFilter; query: string },
): PersonalMemoryItemView[] {
  const needle = input.query.trim().toLowerCase()
  return items.filter((item) => {
    if (input.category !== 'all' && item.category !== input.category) return false
    if (needle.length === 0) return true
    return item.content.toLowerCase().includes(needle) || item.scopeLabel.toLowerCase().includes(needle)
  })
}

export const PERSONAL_MEMORY_CATEGORY_OPTIONS: ReadonlyArray<{
  id: PersonalMemoryCategoryFilter
  label: string
  testId: string
}> = [
  { id: 'all', label: '全部', testId: 'personal-memory-category-all' },
  { id: 'preference', label: '习惯偏好', testId: 'personal-memory-category-preference' },
  { id: 'profile', label: '个人背景', testId: 'personal-memory-category-profile' },
  { id: 'project', label: '项目与事', testId: 'personal-memory-category-project' },
  { id: 'lesson', label: '经验踩坑', testId: 'personal-memory-category-lesson' },
]

export const PERSONAL_MEMORY_CATEGORY_LABELS: Record<PersonalMemoryItemView['category'], string> = {
  preference: '习惯偏好',
  profile: '个人背景',
  project: '项目与事',
  lesson: '经验踩坑',
}
