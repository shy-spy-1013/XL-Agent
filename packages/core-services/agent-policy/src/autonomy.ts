
export const AUTONOMY_LEVELS = ['ASSISTED', 'SUPERVISED', 'AUTONOMOUS', 'FULL_ACCESS'] as const
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number]

export const DEFAULT_AUTONOMY_LEVEL: AutonomyLevel = 'SUPERVISED'

export function isAutonomyLevel(value: string): value is AutonomyLevel {
  return (AUTONOMY_LEVELS as readonly string[]).includes(value)
}

/** 大小写 / 空白归一；未知值返回 null（调用方 fail loud，不静默降级）。 */
export function normalizeAutonomyLevel(value: string): AutonomyLevel | null {
  const normalized = value.trim().toUpperCase()
  return isAutonomyLevel(normalized) ? normalized : null
}

export const AUTONOMY_DESCRIPTIONS: Record<AutonomyLevel, string> = {
  ASSISTED: '以读取和建议为主；写入、删除、联网、执行与秘密读取逐项确认',
  SUPERVISED: '工作区内读取 / 普通写入 / 联网 / 执行默认允许；删除与秘密读取需授权（越界操作由 OS 文件边界兜底，不再逐项询问）',
  AUTONOMOUS: '在用户明确声明的范围与预算内自主；删除放行，秘密读取仍需授权',
  FULL_ACCESS: '⚠️ 完全访问：取消常规授权提示——工作区外读写、删除与秘密读取将不再询问；但仍不伪造 root，灾难命令硬阻断 / 资源限额 / 审计 / 秘密脱敏保留',
}

/** `/autonomy` 的回显文案（四档 + 当前档 + 生效时机）。 */
export function describeAutonomy(level: AutonomyLevel): string {
  return `${level}：${AUTONOMY_DESCRIPTIONS[level]}`
}

export interface AutonomySwitchResult {
  /** 新档位是否对**当前活跃 Run** 保持不变（true = 新 Run 才生效）。 */
  deferredToNextRun: boolean
  note: string
}

export function autonomySwitchResult(hasActiveRun: boolean): AutonomySwitchResult {
  return hasActiveRun
    ? { deferredToNextRun: true, note: '当前有活跃 Run：新档从下一个 Run 开始生效（活跃 Run 保持启动时的快照）' }
    : { deferredToNextRun: false, note: '没有活跃 Run：新档立即对新动作生效' }
}
