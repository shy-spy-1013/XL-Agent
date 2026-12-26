/**
 * 智能分级审批策略（v0.2 · 吸纳哥哥拍板口径 + 4 路红队审阅 3 道代码硬锁）：
 *
 * 1. 只读查询（仅限内置白名单或明确核准工具）直接放行；未知第三方工具按写入对待；
 * 2. 外发内容（发信/回复/群发）、定时无人值守写操作、批量/复杂改动、不可逆删除（禁止永久删）恒弹卡/拒绝；
 * 3. 单轮硬锁：同一轮最多自动放行 1 次用户明确发起的单步常规写；第 2 次起必须出审批卡；
 * 4. 外部污点锁：本轮一旦读过陌生邮件正文/外部网页/第三方返回，禁止本轮后续自动写入（根除间接提示词注入）。
 */

export type PolicyActionCategory =
  | 'watch_create'
  | 'vetted_read'
  | 'outbound_send'
  | 'permanent_delete'
  | 'batch_write'
  | 'single_write'
  | 'unknown_external'

export interface TurnApprovalGuardState {
  taintedByExternalRead: boolean
  taintedByUserAttachment?: boolean
  taintedByPrivateRead: boolean
  taintedByExternalPrivateRead?: boolean
  searchResultUrls?: Set<string>
  autoWriteCount: number
  writeRequested?: boolean
}

export function createTurnApprovalGuardState(): TurnApprovalGuardState {
  return {
    taintedByExternalRead: false,
    taintedByUserAttachment: false,
    taintedByPrivateRead: false,
    taintedByExternalPrivateRead: false,
    autoWriteCount: 0,
  }
}

export function isTurnTainted(guard: TurnApprovalGuardState): boolean {
  return guard.taintedByExternalRead || guard.taintedByUserAttachment === true
}

export type PolicyDecision =
  | { readonly action: 'allow'; readonly reason: string }
  | { readonly action: 'require_approval'; readonly reason: string; readonly code: string }
  | { readonly action: 'deny'; readonly reason: string; readonly code: string }

export function evaluateConnectorAction(input: {
  readonly category: PolicyActionCategory
  readonly isScheduledRun: boolean
  readonly explicitUserIntent: boolean
  readonly guard: TurnApprovalGuardState
}): PolicyDecision {
  if (input.category === 'watch_create') {
    return { action: 'require_approval', code: 'watch_create', reason: '开启持续查询和模型费用前必须确认。' }
  }
  if (input.category === 'permanent_delete') {
    return {
      action: 'deny',
      code: 'permanent_delete_blocked',
      reason: '默认禁止不可逆永久删除，请改用「移入回收站 / 归档」。',
    }
  }
  if (input.category === 'vetted_read') {
    return { action: 'allow', reason: '内置只读查询直接放行' }
  }
  if (input.isScheduledRun) {
    return {
      action: 'require_approval',
      code: 'scheduled_write_approval',
      reason: '定时任务自动触发的外部改动需要你确认后执行。',
    }
  }
  if (input.category === 'outbound_send') {
    return {
      action: 'require_approval',
      code: 'outbound_content_approval',
      reason: '对外发送内容需要你核对收件人与正文后确认。',
    }
  }
  if (input.category === 'batch_write') {
    return {
      action: 'require_approval',
      code: 'batch_write_approval',
      reason: '批量改动需要先出汇总勾选清单经你确认。',
    }
  }
  // 单步写或未知第三方动作：先过污点锁 + 单轮次数锁 + 用户明确意图
  if (isTurnTainted(input.guard)) {
    return {
      action: 'require_approval',
      code: 'tainted_turn_write_approval',
      reason: '本轮已读取外部内容，为防止隐藏指令诱导，此次写入需要你确认。',
    }
  }
  if (!input.explicitUserIntent) {
    return {
      action: 'require_approval',
      code: 'uninstructed_write_approval',
      reason: '你未明确要求此项改动，需要确认后再执行。',
    }
  }
  if (input.guard.autoWriteCount >= 1) {
    return {
      action: 'require_approval',
      code: 'multi_write_limit_approval',
      reason: '同一轮已有自动写入动作，后续改动合并请你确认。',
    }
  }
  input.guard.autoWriteCount += 1
  return { action: 'allow', reason: '用户本轮明确发起的单步常规操作' }
}
