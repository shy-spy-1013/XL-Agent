import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { FRIEND_QUOTA_FILE, FRIEND_TURNS_FILE, type FriendQuotaTier, type FriendQuotaView } from './contract.ts'

/** 北京时间（UTC+8，无夏令时）下一个自然月 1 日：`YYYY-MM-01`。 */
export function nextBeijingMonthStart(nowMs: number): string {
  const shifted = new Date(nowMs + 8 * 3600_000)
  let year = shifted.getUTCFullYear()
  let month = shifted.getUTCMonth() + 2
  if (month > 12) {
    month = 1
    year += 1
  }
  return `${String(year)}-${String(month).padStart(2, '0')}-01`
}

/** 额度档位：未设 = unlimited；花费 ≥ 额度 = over；剩余 < 10% = low。 */
export function quotaTier(spentCny: number, capCny: number | null): FriendQuotaTier {
  if (capCny === null) return 'unlimited'
  if (spentCny >= capCny) return 'over'
  if (capCny - spentCny < capCny * 0.1) return 'low'
  return 'ok'
}

/** 北京时间当月：`YYYY-MM`。 */
export function beijingMonth(nowMs: number): string {
  const shifted = new Date(nowMs + 8 * 3600_000)
  return `${String(shifted.getUTCFullYear())}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`
}

const TIER_RANK: Record<FriendQuotaTier, number> = { unlimited: 0, ok: 1, low: 2, over: 3 }

/** 金额与轮数两个档位取更紧的那个（任一用完 = 用完）。 */
export function combinedTier(spentCny: number, capCny: number | null, usedTurns: number, capTurns: number | null): FriendQuotaTier {
  const money = quotaTier(spentCny, capCny)
  const turns = quotaTier(usedTurns, capTurns)
  return TIER_RANK[money] >= TIER_RANK[turns] ? money : turns
}

export interface FriendLimits {
  capCny: number | null
  capTurns: number | null
}

export function buildQuotaView(spentCny: number, limits: FriendLimits, usedTurns: number, nowMs: number): FriendQuotaView {
  const spent = Number.isFinite(spentCny) && spentCny > 0 ? Math.round(spentCny * 1_000_000) / 1_000_000 : 0
  const used = Number.isFinite(usedTurns) && usedTurns > 0 ? Math.floor(usedTurns) : 0
  return {
    capCny: limits.capCny,
    spentCny: spent,
    tier: combinedTier(spent, limits.capCny, used, limits.capTurns),
    resetsOn: nextBeijingMonthStart(nowMs),
    capTurns: limits.capTurns,
    usedTurns: used,
  }
}

function capValue(value: unknown): number | null | undefined {
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  return undefined
}

/**
 * 读网关写的额度文件（`{ "capCny": 20 | null, "capTurns": 100 | null }`；null = 该项不限）。
 * 文件缺失 / 损坏 → 金额与轮数都按 0（fail-closed：拿不到额度宁可暂停也不花主人的钱）。
 * 旧文件只有 `capCny` → 轮数不限。
 */
export function readFriendLimits(engineDir: string): FriendLimits {
  try {
    const parsed = JSON.parse(readFileSync(join(engineDir, FRIEND_QUOTA_FILE), 'utf8')) as { capCny?: unknown; capTurns?: unknown }
    const capCny = capValue(parsed.capCny)
    const capTurns = parsed.capTurns === undefined ? null : capValue(parsed.capTurns)
    if (capCny === undefined || capTurns === undefined) return { capCny: 0, capTurns: 0 }
    return { capCny, capTurns }
  } catch {
    return { capCny: 0, capTurns: 0 }
  }
}

/** 兼容旧调用：只要金额上限（缺失 / 损坏 / 不限按各自语义）。 */
export function readFriendQuotaCap(engineDir: string): number {
  return readFriendLimits(engineDir).capCny ?? Number.POSITIVE_INFINITY
}

/** 本月已用轮数（跨月自动归零）。 */
export function readFriendTurns(engineDir: string, nowMs: number): number {
  try {
    const parsed = JSON.parse(readFileSync(join(engineDir, FRIEND_TURNS_FILE), 'utf8')) as { month?: unknown; used?: unknown }
    if (parsed.month !== beijingMonth(nowMs)) return 0
    return typeof parsed.used === 'number' && Number.isFinite(parsed.used) && parsed.used > 0 ? Math.floor(parsed.used) : 0
  } catch {
    return 0
  }
}

/** 本月已用轮数加 delta（原子替换写入；同一引擎进程内同步执行，不会交错）。返回改后的值。 */
export function adjustFriendTurns(engineDir: string, nowMs: number, delta: number): number {
  const used = Math.max(0, readFriendTurns(engineDir, nowMs) + delta)
  const path = join(engineDir, FRIEND_TURNS_FILE)
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify({ month: beijingMonth(nowMs), used }), { mode: 0o600 })
  renameSync(temp, path)
  return used
}

/** 记一轮。返回记完后的本月已用轮数。 */
export function recordFriendTurn(engineDir: string, nowMs: number): number {
  return adjustFriendTurns(engineDir, nowMs, 1)
}
