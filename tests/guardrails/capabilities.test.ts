import { describe, expect, it } from 'vitest'
import {
  compatCheck,
  validateCapability,
  type ProviderCapability,
} from '../../packages/core-services/guardrails/src/index.ts'


function capability(patch: Partial<ProviderCapability> = {}): ProviderCapability {
  return {
    streaming: true,
    tool_calling: true,
    reasoning_summary: 'supported',
    vision_input: ['file_upload', 'remote_url', 'base64'],
    usage_fields: ['input', 'output', 'cached', 'reasoning'],
    cost_reporting: 'exact',
    cancellation: 'cooperative',
    context_window: 128_000,
    adapter_contract_version: '1',
    ...patch,
  }
}

describe('能力快照校验（九字段）', () => {
  it('完整合规能力通过；「unknown」是合法声明（比缺字段诚实）', () => {
    expect(validateCapability(capability())).toEqual([])
    expect(
      validateCapability(
        capability({
          streaming: 'unknown',
          tool_calling: 'unknown',
          reasoning_summary: 'unknown',
          vision_input: 'unknown',
          usage_fields: 'unknown',
          cost_reporting: 'unknown',
          cancellation: 'unknown',
          context_window: 'unknown',
        }),
      ),
    ).toEqual([])
  })

  it('缺字段一次列全（九字段逐个点名），未知字段 fail loud', () => {
    const errors = validateCapability({ streaming: true }).join('\n')
    for (const field of [
      'tool_calling',
      'reasoning_summary',
      'vision_input',
      'usage_fields',
      'cost_reporting',
      'cancellation',
      'context_window',
      'adapter_contract_version',
    ]) {
      expect(errors).toContain(field)
    }

    const withExtra = validateCapability({ ...capability(), supports_everything: true }).join('\n')
    expect(withExtra).toContain('未知能力字段：supports_everything')
  })

  it('类型错逐项报（tri-state / 枚举 / 数组 / 上下文窗口 / 版本号）', () => {
    const errors = validateCapability({
      streaming: 'yes',
      tool_calling: 1,
      reasoning_summary: 'sometimes',
      vision_input: [1],
      usage_fields: { input: true },
      cost_reporting: 'maybe',
      cancellation: 'best_effort',
      context_window: 0,
      adapter_contract_version: '',
    }).join('\n')
    expect(errors).toContain('streaming 必须是 boolean 或')
    expect(errors).toContain('tool_calling 必须是 boolean 或')
    expect(errors).toContain('reasoning_summary 必须是')
    expect(errors).toContain('vision_input[0] 必须是非空字符串')
    expect(errors).toContain('usage_fields 必须是字符串数组或')
    expect(errors).toContain('cost_reporting 必须是')
    expect(errors).toContain('cancellation 必须是')
    expect(errors).toContain('context_window 必须是正整数或')
    expect(errors).toContain('adapter_contract_version 必须是非空字符串')
  })

  it('非对象直接拒', () => {
    expect(validateCapability(null)).toEqual(['能力快照必须是对象（§2.7 九字段）'])
  })
})

describe('兼容检查（unknown 保守）', () => {
  it('要求工具调用：声明支持通过；声明不支持拒绝；未知拒绝且理由是「保守判定」', () => {
    expect(compatCheck({ tool_calling: true }, capability())).toEqual({ ok: true, reasons: [] })

    const unsupported = compatCheck({ tool_calling: true }, capability({ tool_calling: false }))
    expect(unsupported.ok).toBe(false)
    expect(unsupported.reasons.join('')).toContain('声明不支持')

    const unknown = compatCheck({ tool_calling: true }, capability({ tool_calling: 'unknown' }))
    expect(unknown.ok).toBe(false)
    expect(unknown.reasons.join('')).toContain('保守')
  })

  it('视觉形态必须在声明列表里；未知视觉能力保守拒绝', () => {
    expect(compatCheck({ vision: 'base64' }, capability()).ok).toBe(true)
    expect(compatCheck({ vision: 'video' }, capability()).ok).toBe(false)
    expect(compatCheck({ vision: 'base64' }, capability({ vision_input: 'unknown' })).ok).toBe(false)
  })

  it('上下文窗口：不足拒绝；未知拒绝（不当成 0，也不当成够用）', () => {
    expect(compatCheck({ context_window_min: 128_000 }, capability()).ok).toBe(true)
    expect(compatCheck({ context_window_min: 200_000 }, capability()).ok).toBe(false)
    const unknown = compatCheck({ context_window_min: 1_000 }, capability({ context_window: 'unknown' }))
    expect(unknown.ok).toBe(false)
    expect(unknown.reasons.join('')).toContain('上下文窗口未知')
  })

  it('多项要求一次给全理由（降级链的 skipped 直接可用）', () => {
    const verdict = compatCheck(
      { tool_calling: true, streaming: true, vision: 'base64', context_window_min: 200_000, reasoning_summary: true },
      capability({
        tool_calling: false,
        streaming: 'unknown',
        vision_input: 'unknown',
        context_window: 32_000,
        reasoning_summary: 'unavailable',
      }),
    )
    expect(verdict.ok).toBe(false)
    expect(verdict.reasons).toHaveLength(5)
  })
})
