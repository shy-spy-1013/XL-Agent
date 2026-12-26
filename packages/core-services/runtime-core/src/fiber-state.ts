// @deepseek-ai/cordis 的 FiberState 在 .d.ts 里是 `declare const enum`，运行时被擦除、没有值导出，
// 所以这里用数字镜像它（顺序与 cordis 4.0.5 源码一致）。类型侧仍可 `import type { FiberState }`。
export const FIBER_STATE = {
  PENDING: 0,
  LOADING: 1,
  ACTIVE: 2,
  FAILED: 3,
  DISPOSED: 4,
  UNLOADING: 5,
} as const

const NAMES = ['PENDING', 'LOADING', 'ACTIVE', 'FAILED', 'DISPOSED', 'UNLOADING'] as const

export type FiberStateName = (typeof NAMES)[number]

/** `undefined` 表示组合里有这一行、运行时树里没有（例如刚被移除）。 */
export type EntryStateName = FiberStateName | 'ABSENT' | 'UNKNOWN'

/** 把 fiber.state 的数值翻成可读状态；组合树 dump 与启动审计共用一处口径。 */
export function fiberStateName(state: number | undefined): EntryStateName {
  if (state === undefined) return 'ABSENT'
  return NAMES[state] ?? 'UNKNOWN'
}
