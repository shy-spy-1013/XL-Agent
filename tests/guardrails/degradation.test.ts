import { describe, expect, it } from 'vitest'
import {
  DEGRADATION_REASONS,
  DEGRADATION_STEP_KINDS,
  planDegradation,
  type DegradationCatalogEntry,
  type ProviderCapability,
} from '../../packages/core-services/guardrails/src/index.ts'


function capability(patch: Partial<ProviderCapability> = {}): ProviderCapability {
  return {
    streaming: true,
    tool_calling: true,
    reasoning_summary: 'supported',
    vision_input: ['base64'],
    usage_fields: ['input', 'output'],
    cost_reporting: 'exact',
    cancellation: 'cooperative',
    context_window: 128_000,
    adapter_contract_version: '1',
    ...patch,
  }
}

function entry(
  providerId: string,
  modelId: string,
  patch: Partial<DegradationCatalogEntry> = {},
): DegradationCatalogEntry {
  return { provider_id: providerId, model_id: modelId, capability: capability(), health: 'GREEN', ...patch }
}

describe('降级链严格序', () => {
  it('三段按序排列（主重试 → 跨厂商同模型 → 同厂商备选），段内保持目录顺序', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [
        entry('p1', 'm1'),
        entry('p2', 'm1'),
        entry('p3', 'm1'),
        entry('p1', 'm2'),
        entry('p1', 'm3'),
      ],
    })
    expect(plan.halt).toBe(false)
    expect(plan.steps).toEqual([
      { kind: 'RETRY_MAIN', provider_id: 'p1', model_id: 'm1' },
      { kind: 'CROSS_PROVIDER_SAME_MODEL', provider_id: 'p2', model_id: 'm1' },
      { kind: 'CROSS_PROVIDER_SAME_MODEL', provider_id: 'p3', model_id: 'm1' },
      { kind: 'SAME_PROVIDER_ALTERNATE', provider_id: 'p1', model_id: 'm2' },
      { kind: 'SAME_PROVIDER_ALTERNATE', provider_id: 'p1', model_id: 'm3' },
    ])
    expect(plan.skipped).toEqual([])
  })

  it('健康红跳过并留理由（主模型红 → 从跨厂商开始；主模型不再重试）', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [
        entry('p1', 'm1', { health: 'RED' }),
        entry('p2', 'm1', { health: 'RED' }),
        entry('p1', 'm2', { health: 'YELLOW' }),
      ],
    })
    expect(plan.steps).toEqual([{ kind: 'SAME_PROVIDER_ALTERNATE', provider_id: 'p1', model_id: 'm2' }])
    expect(plan.skipped.map((skip) => `${skip.provider_id}/${skip.model_id}`)).toEqual(['p1/m1', 'p2/m1'])
    expect(plan.skipped[0]?.reason).toContain('健康红')
  })

  it('能力不兼容跳过（跨渠道缺快照 = 能力未知 → 保守跳过；声明不支持工具调用 → 跳过）', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [
        entry('p1', 'm1'),
        entry('p2', 'm1', { capability: null }),
        entry('p3', 'm1', { capability: capability({ tool_calling: false }) }),
        entry('p1', 'm2'),
      ],
      requirements: { tool_calling: true },
    })
    expect(plan.steps.map((step) => `${step.kind}:${step.provider_id}/${step.model_id}`)).toEqual([
      'RETRY_MAIN:p1/m1',
      'SAME_PROVIDER_ALTERNATE:p1/m2',
    ])
    const reasons = plan.skipped.map((skip) => `${skip.provider_id}:${skip.reason}`).join('\n')
    expect(reasons).toContain('p2:能力快照未知')
    expect(reasons).toContain('p3:能力不兼容')
    expect(reasons).toContain('tool_calling')
  })

  it('主模型不在目录里也允许重试（它正在跑 = 已知能跑，§2.5 第一步不能被快照缺失跳过）', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [entry('p2', 'm1')],
    })
    expect(plan.steps[0]).toEqual({ kind: 'RETRY_MAIN', provider_id: 'p1', model_id: 'm1' })
  })

  it('主模型在目录里但能力未知 → 保守跳过（快照缺失是「未知」，不是「支持」）', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [entry('p1', 'm1', { capability: null }), entry('p1', 'm2')],
      requirements: { tool_calling: true },
    })
    expect(plan.steps).toEqual([{ kind: 'SAME_PROVIDER_ALTERNATE', provider_id: 'p1', model_id: 'm2' }])
    expect(plan.skipped[0]?.reason).toContain('能力快照未知')
  })

  it('全空 → halt=true（FAILED_HALT 如实报败，不假装成功）', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [
        entry('p1', 'm1', { health: 'RED' }),
        entry('p2', 'm1', { health: 'RED' }),
        entry('p1', 'm2', { capability: capability({ tool_calling: false }) }),
      ],
      requirements: { tool_calling: true },
    })
    expect(plan.steps).toEqual([])
    expect(plan.halt).toBe(true)
    expect(plan.skipped).toHaveLength(3)
  })

  it('去重：目录里重复的候选只出现一次；候选不越段（跨厂商与同厂商互不串）', () => {
    const plan = planDegradation({
      binding: { provider_id: 'p1', model_id: 'm1' },
      catalog: [entry('p1', 'm1'), entry('p2', 'm1'), entry('p2', 'm1'), entry('p1', 'm1')],
    })
    expect(plan.steps).toEqual([
      { kind: 'RETRY_MAIN', provider_id: 'p1', model_id: 'm1' },
      { kind: 'CROSS_PROVIDER_SAME_MODEL', provider_id: 'p2', model_id: 'm1' },
    ])
  })

  it('原因词表与步骤种类是稳定契约（model.degrade 的 reason_code 直接取它）', () => {
    expect(DEGRADATION_REASONS).toEqual([
      'RATE_LIMITED',
      'QUOTA_EXHAUSTED',
      'SERVER_ERROR',
      'TIMEOUT_STREAK',
      'AUTH_INVALID',
      'OTHER',
    ])
    expect(DEGRADATION_STEP_KINDS).toEqual(['RETRY_MAIN', 'CROSS_PROVIDER_SAME_MODEL', 'SAME_PROVIDER_ALTERNATE'])
  })
})
