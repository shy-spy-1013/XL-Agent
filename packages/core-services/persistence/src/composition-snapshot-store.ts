import type { EngineStore } from './engine-store.ts'
import {
  commitCompositionSnapshot,
  getCompositionSnapshotPointer,
  getCompositionSnapshotStored,
  insertCompositionSnapshot,
  listCompositionSnapshotsStored,
  type CompositionSnapshotInput,
  type CompositionSnapshotPointerRecord,
  type CompositionSnapshotRecord,
  type CompositionSnapshotStoredRecord,
} from './task-store.ts'


/** 读面状态：指针推导值 + 候选生命周期值（库内只存后三个）。 */
export const COMPOSITION_SNAPSHOT_STATUSES = [
  'CURRENT',
  'PREVIOUS_GOOD',
  'SUPERSEDED',
  'CANDIDATE',
  'FAILED',
] as const

export type CompositionSnapshotStatus = (typeof COMPOSITION_SNAPSHOT_STATUSES)[number]

/** 一条快照的读面投影：九项事实 + 推导状态 + 动作来源。 */
export interface CompositionSnapshotView extends CompositionSnapshotRecord {
  status: CompositionSnapshotStatus
  /** 产生这次快照的动作：install / remove / restore / run.start / manual。 */
  source: string
}

/** 写一条快照需要的输入（生命周期由本模块按场景决定）。 */
export type CompositionSnapshotDraft = Omit<CompositionSnapshotInput, 'status' | 'source'> & {
  /** 产生这次快照的动作（必填：审计口径，不猜）。 */
  source: string
}

/**
 * 状态推导（单一规则，读面与列表共用）：
 * 指针优先（CURRENT / PREVIOUS_GOOD 是权威），其次候选生命周期，最后 SUPERSEDED。
 * `lifecycle` 只可能是库内的 CANDIDATE / COMMITTED / FAILED。
 */
function statusOf(
  pointer: CompositionSnapshotPointerRecord | undefined,
  row: CompositionSnapshotStoredRecord,
): CompositionSnapshotStatus {
  if (row.id === pointer?.currentId) return 'CURRENT'
  if (row.id === pointer?.previousGoodId) return 'PREVIOUS_GOOD'
  if (row.lifecycle === 'FAILED') return 'FAILED'
  if (row.lifecycle === 'CANDIDATE') return 'CANDIDATE'
  return 'SUPERSEDED'
}

function viewOf(
  pointer: CompositionSnapshotPointerRecord | undefined,
  row: CompositionSnapshotStoredRecord,
): CompositionSnapshotView {
  const facts: CompositionSnapshotRecord = {
    id: row.id,
    profile: row.profile,
    bundles: row.bundles.map((bundle) => ({ ...bundle })),
    lockHash: row.lockHash,
    patchHash: row.patchHash,
    requiredServices: [...row.requiredServices],
    configSchemaVersion: row.configSchemaVersion,
    policyId: row.policyId,
    createdAt: row.createdAt,
  }
  return { ...facts, status: statusOf(pointer, row), source: row.source }
}

export function getCompositionSnapshotView(store: EngineStore, snapshotId: string): CompositionSnapshotView | undefined {
  const row = getCompositionSnapshotStored(store, snapshotId)
  if (row === undefined) return undefined
  return viewOf(getCompositionSnapshotPointer(store, row.profile), row)
}

export function listCompositionSnapshotViews(
  store: EngineStore,
  filter: { profile?: string; limit?: number } = {},
): CompositionSnapshotView[] {
  const rows = listCompositionSnapshotsStored(store, filter)
  const pointers = new Map<string, CompositionSnapshotPointerRecord | undefined>()
  return rows.map((row) => {
    if (!pointers.has(row.profile)) pointers.set(row.profile, getCompositionSnapshotPointer(store, row.profile))
    return viewOf(pointers.get(row.profile), row)
  })
}

/** 当前 / 上一良好指针的读面（各自至多一条；没有就是 null，不猜）。 */
export function compositionSnapshotPointerViews(
  store: EngineStore,
  profile: string,
): { current: CompositionSnapshotView | null; previousGood: CompositionSnapshotView | null } {
  const pointer = getCompositionSnapshotPointer(store, profile)
  const read = (snapshotId: string | null | undefined): CompositionSnapshotView | null => {
    if (snapshotId === null || snapshotId === undefined) return null
    const row = getCompositionSnapshotStored(store, snapshotId)
    return row === undefined ? null : viewOf(pointer, row)
  }
  return {
    current: read(pointer?.currentId),
    previousGood: read(pointer?.previousGoodId),
  }
}

/**
 * 拍一条**候选**快照（激活前自动拍）：只 INSERT，不动指针。
 * 同一时刻可能有多条候选（不同事务）；提交时只提升最新一条（见 task-store 的提交函数）。
 */
export function insertCompositionSnapshotCandidate(
  store: EngineStore,
  draft: CompositionSnapshotDraft,
): CompositionSnapshotView {
  insertCompositionSnapshot(store, { ...draft, status: 'CANDIDATE' })
  const row = getCompositionSnapshotStored(store, draft.id)
  if (row === undefined) {
    throw new Error(`候选组合快照写入后读不回：${draft.id}`)
  }
  return viewOf(getCompositionSnapshotPointer(store, draft.profile), row)
}

/**
 * 提交一条**当前**快照（安装 / 移除 / 恢复的统一提交）：
 * 候选快照优先提升为上一良好（回滚目标），否则旧当前 → 上一良好；快照 + 指针同事务。
 */
export function commitCompositionSnapshotCandidate(
  store: EngineStore,
  draft: CompositionSnapshotDraft,
): CompositionSnapshotView {
  const record = commitCompositionSnapshot(store, { ...draft, status: 'COMMITTED' })
  const row = getCompositionSnapshotStored(store, record.id)
  if (row === undefined) {
    throw new Error(`组合快照提交后读不回：${record.id}`)
  }
  return viewOf(getCompositionSnapshotPointer(store, record.profile), row)
}
