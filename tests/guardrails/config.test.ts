import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GUARDRAIL_CONFIG,
  GLOBAL_SUSPEND_STRATEGIES,
  asGuardrailConfig,
  validateGuardrailConfig,
  type GuardrailConfig,
} from '../../packages/core-services/guardrails/src/index.ts'


function clone(): GuardrailConfig {
  return JSON.parse(JSON.stringify(DEFAULT_GUARDRAIL_CONFIG)) as GuardrailConfig
}

describe('护栏配置默认值与校验', () => {
  it('默认值照 配置约定', () => {
    expect(DEFAULT_GUARDRAIL_CONFIG.thresholds).toEqual({
      task_token_max: 500_000,
      global_token_max: null,
      global_cost_max_usd: null,
      rate_per_minute: 60,
      tool_failure_streak: 5,
      single_request_output_max_tokens: 32_768,
      unavailable_usage_assumed_tokens: 1_000,
      global_suspend_strategy: 'offender',
      max_concurrent_requests: 3,
    })
    expect(DEFAULT_GUARDRAIL_CONFIG.prices).toEqual({})
    expect(GLOBAL_SUSPEND_STRATEGIES).toEqual(['offender', 'all_active', 'none'])
  })

  it('默认配置自身合法（错误清单为空）', () => {
    expect(validateGuardrailConfig(DEFAULT_GUARDRAIL_CONFIG)).toEqual([])
    expect(validateGuardrailConfig(asGuardrailConfig(clone()))).toEqual([])
  })

  it('畸形配置：一次列出全部问题（缺字段 / 类型错 / 阈值非正 / 策略枚举外 / 价目形状）', () => {
    const broken = {
      thresholds: {
        task_token_max: 0,
        global_token_max: -1,
        global_cost_max_usd: '10',
        rate_per_minute: 1.5,
        tool_failure_streak: null,
        single_request_output_max_tokens: -3,
        unavailable_usage_assumed_tokens: -1,
        global_suspend_strategy: 'kill_everything',
        max_concurrent_requests: 0,
      },
      prices: {
        'no-slash': { input_per_mtok_usd: 1, output_per_mtok_usd: 1, cached_per_mtok_usd: 1 },
        'p/m': { input_per_mtok_usd: -1, output_per_mtok_usd: 'x', cached_per_mtok_usd: 0 },
      },
    }
    const errors = validateGuardrailConfig(broken)
    expect(errors.length).toBeGreaterThanOrEqual(8)
    const joined = errors.join('\n')
    expect(joined).toContain('task_token_max')
    expect(joined).toContain('global_token_max')
    expect(joined).toContain('global_cost_max_usd')
    expect(joined).toContain('rate_per_minute')
    expect(joined).toContain('tool_failure_streak')
    expect(joined).toContain('single_request_output_max_tokens')
    expect(joined).toContain('unavailable_usage_assumed_tokens')
    expect(joined).toContain('global_suspend_strategy')
    expect(joined).toContain('max_concurrent_requests')
    expect(joined).toContain('价目键必须是 provider/model')
    expect(joined).toContain('input_per_mtok_usd')
    expect(joined).toContain('output_per_mtok_usd')
  })

  it('缺字段与未知字段都报（域外值 fail loud）', () => {
    const config = clone() as unknown as Record<string, unknown>
    delete (config.thresholds as Record<string, unknown>).rate_per_minute
    ;(config.thresholds as Record<string, unknown>).made_up_threshold = 1
    config.extra_section = {}
    const errors = validateGuardrailConfig(config).join('\n')
    expect(errors).toContain('缺少阈值字段：rate_per_minute')
    expect(errors).toContain('未知阈值字段：made_up_threshold')
    expect(errors).toContain('未知配置字段：extra_section')
  })

  it('只有两个全局阈值允许 null', () => {
    const withNullTaskMax = clone() as unknown as { thresholds: Record<string, unknown> }
    withNullTaskMax.thresholds.task_token_max = null
    expect(validateGuardrailConfig(withNullTaskMax).join('\n')).toContain('task_token_max')

    const withGlobalLimits = clone()
    withGlobalLimits.thresholds.global_token_max = 5_000_000
    withGlobalLimits.thresholds.global_cost_max_usd = 12.5
    expect(validateGuardrailConfig(withGlobalLimits)).toEqual([])
  })

  it('非对象直接拒（不当成「空配置」放行）', () => {
    expect(validateGuardrailConfig(null)).toEqual(['配置必须是对象（{ thresholds, prices }）'])
    expect(validateGuardrailConfig([])).toHaveLength(1)
    expect(validateGuardrailConfig('config')).toHaveLength(1)
  })

  it('价目表合法形状通过（含 0 价目，例如自建模型不计费）', () => {
    const config = clone()
    config.prices['local/model'] = { input_per_mtok_usd: 0, output_per_mtok_usd: 0, cached_per_mtok_usd: 0 }
    expect(validateGuardrailConfig(config)).toEqual([])
  })
})
