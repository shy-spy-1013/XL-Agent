import { expect, it } from 'vitest'
import { isUsageMark } from '../../packages/core-services/guardrails/src/budget.ts'
import { ConvergenceGuard } from '../../packages/core-services/guardrails/src/convergence.ts'
import { DEGRADATION_STEP_KINDS, describeDegradationStep } from '../../packages/core-services/guardrails/src/degradation.ts'

it('外部修改只读视图不影响步数预算和继续执行额度', () => {
  const guard = new ConvergenceGuard({ budgets: { chat: 7 }, resumeBonus: { task: 3 } })
  const view = guard.thresholdsView()
  view.budgets.chat = 100
  view.resumeBonus.task = 100
  expect(guard.thresholdsView()).toMatchObject({ budgets: { chat: 7 }, resumeBonus: { task: 3 } })
})

it('用量来源严格区分精确、估计和不可用', () => {
  expect(['exact', 'estimated', 'unavailable'].every(isUsageMark)).toBe(true)
  expect([null, true, 1, {}, 'estimated ', 'unknown'].some(isUsageMark)).toBe(false)
})

it('换模型与重试的记录保留渠道、模型和动作类型', () => {
  for (const kind of DEGRADATION_STEP_KINDS) {
    expect(describeDegradationStep({ kind, provider_id: 'sample', model_id: 'demo' })).toBe(kind + '：sample/demo')
  }
})
