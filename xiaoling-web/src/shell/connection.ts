import type { ConnectionStatus } from '../protocol/client.ts'


export type ShellConnectionKind =
  | 'live'
  | 'reconnecting'
  | 'offline-stale'
  | 'auth-failed'
  | 'incompatible'

export interface ConnectionPresentation {
  kind: ShellConnectionKind
  /** 既有状态条的稳定钩子值（零回归）。 */
  legacyState: string
  label: string
  detail: string | null
  dotClass: string
  canRetry: boolean
  stale: boolean
  ageMs: number | null
  ageText: string | null
}

export function describeConnection(
  status: ConnectionStatus,
  lastDataAt: number | null,
  now: number,
): ConnectionPresentation {
  switch (status.kind) {
    case 'live':
      return base('live', 'live', '已连接', 'bg-emerald-500', false)
    case 'connecting':
      return {
        ...base('reconnecting', 'connecting', '连接中…', 'bg-amber-500', true),
        detail: `第 ${status.attempt} 次`,
      }
    case 'reconnecting':
      return {
        ...base('reconnecting', 'reconnecting', '重连中', 'bg-amber-500', true),
        detail: `第 ${status.attempt} 次（${Math.round(status.delayMs / 100) / 10}s 后重试）`,
      }
    case 'offline': {
      const age = dataAge(lastDataAt, now)
      return {
        ...base(
          'offline-stale',
          'offline',
          age.ageText === null ? '离线：尚未收到数据' : `离线：显示 ${age.ageText}前的数据`,
          'bg-slate-400',
          true,
        ),
        stale: true,
        ...age,
      }
    }
    case 'stopped': {
      const age = dataAge(lastDataAt, now)
      return {
        ...base(
          'offline-stale',
          'stopped',
          age.ageText === null ? '已断开' : `已断开：显示 ${age.ageText}前的数据`,
          'bg-slate-400',
          false,
        ),
        stale: true,
        ...age,
      }
    }
    case 'auth-failed':
      return base('auth-failed', 'auth-failed', '鉴权失败：需要重新打开带 token 的 URL', 'bg-rose-500', true)
    case 'incompatible':
      return {
        ...base('incompatible', 'incompatible', '协议不兼容：不会渲染未知数据', 'bg-rose-500', true),
        detail: status.detail,
      }
    case 'idle':
    default:
      return base('reconnecting', 'idle', '准备中…', 'bg-slate-400', false)
  }
}

/** 数据年龄文本（不读时钟，`now` 由调用方给，测试可固定）。 */
export function formatDataAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) return '未知时长'
  if (ageMs < 5_000) return '不到5秒'
  if (ageMs < 60_000) return `${Math.floor(ageMs / 1_000)}秒`
  if (ageMs < 3_600_000) return `${Math.floor(ageMs / 60_000)}分钟`
  if (ageMs < 86_400_000) return `${Math.floor(ageMs / 3_600_000)}小时`
  return `${Math.floor(ageMs / 86_400_000)}天`
}

function dataAge(
  lastDataAt: number | null,
  now: number,
): { ageMs: number | null; ageText: string | null } {
  if (lastDataAt === null) return { ageMs: null, ageText: null }
  const ageMs = Math.max(0, now - lastDataAt)
  return { ageMs, ageText: formatDataAge(ageMs) }
}

function base(
  kind: ShellConnectionKind,
  legacyState: string,
  label: string,
  dotClass: string,
  canRetry: boolean,
): ConnectionPresentation {
  return {
    kind,
    legacyState,
    label,
    detail: null,
    dotClass,
    canRetry,
    stale: false,
    ageMs: null,
    ageText: null,
  }
}
