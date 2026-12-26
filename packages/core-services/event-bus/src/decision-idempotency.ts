import { createHash } from 'node:crypto'
import {
  getClientCommandRecord,
  insertClientCommandRecord,
  type EngineStore,
} from '@personal/persistence'


export interface DecisionCommandIdentity {
  /** 客户端稳定幂等键；缺省 = 旧行为（不做回执去重）。 */
  commandId?: string
  /** 命令面（与 `client_commands.type` 同列；用于诊断，不参与去重判定）。 */
  type: string
  /** 载荷（用于 `payload_hash`；必须涵盖所有影响结果的入参）。 */
  payload: unknown
}

export type DecisionReceiptLookup =
  | { kind: 'miss' }
  | { kind: 'hit'; result: Record<string, unknown> }
  | { kind: 'conflict'; reason: string }

/** `{type, payload}` 的稳定哈希（键序由 JSON.stringify 的插入序决定，调用方保持稳定形状）。 */
export function decisionPayloadHash(identity: Pick<DecisionCommandIdentity, 'type' | 'payload'>): string {
  return createHash('sha256').update(JSON.stringify(identity), 'utf8').digest('hex')
}

/** 读回执：命中 / 载荷冲突 / 未命中（旧行无 payload_hash 按冲突处理）。 */
export function recallDecisionReceipt(
  store: EngineStore,
  identity: DecisionCommandIdentity & { commandId: string; payloadHash: string },
): DecisionReceiptLookup {
  const row = getClientCommandRecord(store, identity.commandId)
  if (row === undefined) return { kind: 'miss' }
  if (row.payloadHash === null) {
    return {
      kind: 'conflict',
      reason: `command_id ${identity.commandId} 是升级前的旧回执（无 payload_hash，无法核验载荷）：请换一个新的 command_id`,
    }
  }
  if (row.payloadHash !== identity.payloadHash) {
    return {
      kind: 'conflict',
      reason: `command_id ${identity.commandId} 已用于另一条载荷（payload_hash 不一致）：拒绝静默复用旧回执`,
    }
  }
  const result = parseResult(row.result)
  if (result === null) {
    return {
      kind: 'conflict',
      reason: `command_id ${identity.commandId} 的回执不是合法 JSON：无法安全复用`,
    }
  }
  return { kind: 'hit', result }
}

function parseResult(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

/**
 * 写回执（best-effort：写失败不把已经生效的领域命令报成失败；
 * 进程内仍无内存缓存，重启窗口的重复风险由领域层单次解决兜底）。
 */
export function rememberDecisionReceipt(
  store: EngineStore,
  identity: DecisionCommandIdentity & { commandId: string; payloadHash: string },
  result: Record<string, unknown>,
  now: number,
): void {
  try {
    insertClientCommandRecord(store, {
      commandId: identity.commandId,
      type: identity.type,
      status: 'OK',
      result: JSON.stringify(result),
      payloadHash: identity.payloadHash,
      createdAt: now,
    })
  } catch {
    // 见函数头：回执是增强，不是领域效果的判据。
  }
}

/**
 * 同步决策命令的幂等包装：命中回执 → 原样返回首次结果；否则执行 effect 并记账。
 *
 * 并发窗口：两个同 id 请求同时 miss 时，领域层自身保证只产生一次效果；
 * 后写回执的一方会撞主键，此时读回先写的结果（同载荷）或明确冲突（异载荷）。
 */
export function runDecisionCommand<T extends Record<string, unknown>>(
  store: EngineStore,
  identity: DecisionCommandIdentity,
  effect: () => T,
  now: number = Date.now(),
): { result: T; deduplicated: boolean } {
  if (identity.commandId === undefined) return { result: effect(), deduplicated: false }
  const payloadHash = decisionPayloadHash(identity)
  const keyed = { ...identity, commandId: identity.commandId, payloadHash }
  const recalled = recallDecisionReceipt(store, keyed)
  if (recalled.kind === 'hit') return { result: recalled.result as T, deduplicated: true }
  if (recalled.kind === 'conflict') throw new DecisionCommandConflictError(recalled.reason)

  const result = effect()
  rememberDecisionReceipt(store, keyed, result, now)
  // 并发写入的失败路径：主键已存在时以先写者为准（同载荷）或冲突。
  const after = recallDecisionReceipt(store, keyed)
  if (after.kind === 'conflict') throw new DecisionCommandConflictError(after.reason)
  if (after.kind === 'hit') {
    const same = JSON.stringify(after.result) === JSON.stringify(result)
    if (!same) return { result: after.result as T, deduplicated: true }
  }
  return { result, deduplicated: false }
}

/** 异步决策命令的同语义包装（approveCompletion 的领域序列是 async）。 */
export async function runDecisionCommandAsync<T extends Record<string, unknown>>(
  store: EngineStore,
  identity: DecisionCommandIdentity,
  effect: () => Promise<T>,
  now: () => number = Date.now,
): Promise<{ result: T; deduplicated: boolean }> {
  if (identity.commandId === undefined) return { result: await effect(), deduplicated: false }
  const payloadHash = decisionPayloadHash(identity)
  const keyed = { ...identity, commandId: identity.commandId, payloadHash }
  const recalled = recallDecisionReceipt(store, keyed)
  if (recalled.kind === 'hit') return { result: recalled.result as T, deduplicated: true }
  if (recalled.kind === 'conflict') throw new DecisionCommandConflictError(recalled.reason)

  const result = await effect()
  rememberDecisionReceipt(store, keyed, result, now())
  const after = recallDecisionReceipt(store, keyed)
  if (after.kind === 'conflict') throw new DecisionCommandConflictError(after.reason)
  if (after.kind === 'hit' && JSON.stringify(after.result) !== JSON.stringify(result)) {
    return { result: after.result as T, deduplicated: true }
  }
  return { result, deduplicated: false }
}

/** 同 id 异载荷 / 旧行不可核验：调用方应把它转成明确的命令冲突错误。 */
export class DecisionCommandConflictError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DecisionCommandConflictError'
  }
}
