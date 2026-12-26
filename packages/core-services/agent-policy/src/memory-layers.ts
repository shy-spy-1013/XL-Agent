
export const MEMORY_LAYERS = ['WORKING_STATE', 'STRUCTURED_KV', 'MEMORY_ASSETS', 'CORRECTION_CASES'] as const
export type MemoryLayer = (typeof MEMORY_LAYERS)[number]

export interface MemoryLayerBoundary {
  layer: MemoryLayer
  /** 权威真源（表 / 记录集）。 */
  authority: string
  /** 唯一写入口（人可读名；运行时实现见 task-runtime / task-domain）。 */
  write_surface: string
  /** 读面（消费方式）。 */
  read_surface: string
  /** 是否是派生视图（不可作为权威写回）。 */
  derived: boolean
  /** 用户是否可直接写（只有显式入口的层才允许 true）。 */
  user_writable: boolean
  /** 该层明确禁止的写入来源（用于矩阵断言「模型不能自动激活」等）。 */
  forbidden_writers: string[]
}

export const MEMORY_LAYER_MATRIX: readonly MemoryLayerBoundary[] = [
  {
    layer: 'WORKING_STATE',
    authority: 'task_contracts + task_steps + runs + tool_calls + verifier_results + failure_records + user_questions + checkpoints（投影源）',
    write_surface: 'TaskRuntime.projectWorkingState（派生投影；写入 working_state_snapshots 供审计）',
    read_surface: 'ContextBuilder.inject（每轮系统提示块，active 建议才注入）',
    derived: true,
    user_writable: false,
    forbidden_writers: ['MODEL', 'USER', 'MEMORY_ASSET', 'CORRECTION_CASE'],
  },
  {
    layer: 'STRUCTURED_KV',
    authority: 'memories（entity/key 唯一）',
    write_surface: '/remember（用户显式命令 → TaskDomain.setStructuredMemory）',
    read_surface: '/facts（用户显式查询 → TaskDomain.listStructuredMemories）',
    derived: false,
    user_writable: true,
    forbidden_writers: ['MODEL', 'WORKING_STATE_PROJECTION'],
  },
  {
    layer: 'MEMORY_ASSETS',
    authority: 'memory_assets（六态机）+ applicable_rule_sets（实际披露记录）',
    write_surface: 'propose_memory / memory.propose → DRAFT；/memory approve → ACTIVE',
    read_surface: 'TaskDomain.takeApplicableRuleSet（ACTIVE + scope 匹配，渐进披露）',
    derived: false,
    user_writable: true,
    forbidden_writers: ['MODEL_ACTIVATION', 'WORKING_STATE_PROJECTION'],
  },
  {
    layer: 'CORRECTION_CASES',
    authority: 'correction_cases（原始纠偏事实）',
    write_surface: 'correction.record（用户纠正时由运行时写入）',
    read_surface: 'ApplicableRuleSet.case_refs / 复盘时按需展开（默认不进上下文）',
    derived: false,
    user_writable: true,
    forbidden_writers: ['AUTO_GENERALIZATION', 'WORKING_STATE_PROJECTION'],
  },
]

export interface MemorySeparationReport {
  ok: boolean
  violations: string[]
}

/**
 * 矩阵断言：写面互不重叠、读面不冒充写入口、派生层不可被当权威、禁止写者不越界。
 * 纯函数；测试与运行时启动自检都可调用（运行时只在测试里调用，不在热路径）。
 */
export function assertMemoryLayerSeparation(
  matrix: readonly MemoryLayerBoundary[] = MEMORY_LAYER_MATRIX,
): MemorySeparationReport {
  const violations: string[] = []
  const byLayer = new Map<MemoryLayer, MemoryLayerBoundary>()
  for (const entry of matrix) {
    if (byLayer.has(entry.layer)) violations.push(`层 ${entry.layer} 重复定义`)
    byLayer.set(entry.layer, entry)
  }
  for (const layer of MEMORY_LAYERS) {
    if (!byLayer.has(layer)) violations.push(`缺少层 ${layer}`)
  }
  const writeSurfaces = new Map<string, MemoryLayer>()
  for (const entry of matrix) {
    const key = entry.write_surface.trim()
    if (key.length === 0) violations.push(`层 ${entry.layer} 没有写入口`)
    const existing = writeSurfaces.get(key)
    if (existing !== undefined) violations.push(`层 ${existing} 与 ${entry.layer} 共用写入口`)
    writeSurfaces.set(key, entry.layer)
    if (entry.read_surface.trim().length === 0) violations.push(`层 ${entry.layer} 没有读面`)
    if (entry.derived && entry.user_writable) violations.push(`派生层 ${entry.layer} 不应该是用户可写`)
    if (entry.forbidden_writers.length === 0) violations.push(`层 ${entry.layer} 没有声明禁止写者`)
  }
  const working = byLayer.get('WORKING_STATE')
  if (working !== undefined && !working.derived) violations.push('WORKING_STATE 必须是派生层')
  return { ok: violations.length === 0, violations }
}

/** 某层能否被指定来源写入（矩阵的运行时问答面）。 */
export function canWriteMemoryLayer(layer: MemoryLayer, writer: string): boolean {
  const entry = MEMORY_LAYER_MATRIX.find((candidate) => candidate.layer === layer)
  if (entry === undefined) return false
  return !entry.forbidden_writers.includes(writer)
}
