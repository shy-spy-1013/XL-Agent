import { describe, expect, it } from 'vitest'
import {
  PROVIDER_HEALTH_ERROR_KINDS,
  PROVIDER_HEALTH_STATUSES,
  describeProviderHealth,
  healthLightOfStatus,
  normalizeProviderErrorKind,
  probeHealthFact,
  type ProviderHealthFact,
} from '../../packages/core-services/guardrails/src/index.ts'


const at = 1_700_000_000_000
const base = { providerId: 'deepseek', modelId: 'deepseek-flash', checkedAt: at }

describe('健康事实词表（契约 §4 的稳定值域）', () => {
  it('状态与失败类别是闭集，灯映射确定（unknown 保守标黄）', () => {
    expect(PROVIDER_HEALTH_STATUSES).toEqual(['ok', 'degraded', 'down', 'unknown'])
    expect(PROVIDER_HEALTH_ERROR_KINDS).toEqual(['auth', 'quota', 'rate_limit', 'network', 'other'])
    expect(healthLightOfStatus('ok')).toBe('GREEN')
    expect(healthLightOfStatus('degraded')).toBe('YELLOW')
    expect(healthLightOfStatus('down')).toBe('RED')
    expect(healthLightOfStatus('unknown')).toBe('YELLOW')
  })

  it('pi-ai / SDK 错误码方言归一（QUOTA_EXCEEDED / RATE_LIMIT / AUTH / TIMEOUT / TRANSPORT / SERVER）', () => {
    expect(normalizeProviderErrorKind('QUOTA_EXCEEDED')).toBe('quota')
    expect(normalizeProviderErrorKind('insufficient_quota')).toBe('quota')
    expect(normalizeProviderErrorKind('RATE_LIMIT')).toBe('rate_limit')
    expect(normalizeProviderErrorKind('RATE_LIMITED')).toBe('rate_limit')
    expect(normalizeProviderErrorKind('AUTH')).toBe('auth')
    expect(normalizeProviderErrorKind('401')).toBe('auth')
    expect(normalizeProviderErrorKind('TIMEOUT')).toBe('network')
    expect(normalizeProviderErrorKind('TRANSPORT')).toBe('network')
    expect(normalizeProviderErrorKind('ECONNREFUSED')).toBe('network')
    expect(normalizeProviderErrorKind('SERVER')).toBe('other')
    expect(normalizeProviderErrorKind('MODEL_NOT_FOUND')).toBe('other')
    expect(normalizeProviderErrorKind('SOMETHING_NEW')).toBe('other')
    expect(normalizeProviderErrorKind(undefined)).toBeUndefined()
    expect(normalizeProviderErrorKind('   ')).toBeUndefined()
  })
})

describe('探测事实归一化（红 / 黄 / 绿 + 429 二分）', () => {
  it('2xx → ok（带延迟）；401/403 → down/auth', () => {
    expect(probeHealthFact({ ...base, status: 200, latencyMs: 87.6 })).toEqual({
      ...base,
      status: 'ok',
      latencyMs: 88,
    })
    expect(probeHealthFact({ ...base, status: 401 })).toEqual({ ...base, status: 'down', errorKind: 'auth' })
    expect(probeHealthFact({ ...base, status: 403 })).toEqual({ ...base, status: 'down', errorKind: 'auth' })
  })

  it('429 二分：额度信号 → down/quota（不可重试）；无线索 → degraded/rate_limit（可退避）', () => {
    expect(probeHealthFact({ ...base, status: 429 })).toEqual({ ...base, status: 'degraded', errorKind: 'rate_limit' })
    expect(probeHealthFact({ ...base, status: 429, errorCode: 'insufficient_quota' })).toEqual({
      ...base,
      status: 'down',
      errorKind: 'quota',
    })
    expect(probeHealthFact({ ...base, status: 429, body: { error: { message: '本月额度已用尽' } } })).toEqual({
      ...base,
      status: 'down',
      errorKind: 'quota',
    })
    expect(probeHealthFact({ ...base, status: 429, body: 'rate limit exceeded' })).toEqual({
      ...base,
      status: 'degraded',
      errorKind: 'rate_limit',
    })
  })

  it('402 账单拒绝 → down/quota；5xx → degraded/other（契约：5xx 黄、可重试）', () => {
    expect(probeHealthFact({ ...base, status: 402 })).toEqual({ ...base, status: 'down', errorKind: 'quota' })
    expect(probeHealthFact({ ...base, status: 500 })).toEqual({ ...base, status: 'degraded', errorKind: 'other' })
    expect(probeHealthFact({ ...base, status: 503 })).toEqual({ ...base, status: 'degraded', errorKind: 'other' })
  })

  it('404 / 其它 4xx → down/other（配置错需要人看一眼，不糊成黄）', () => {
    expect(probeHealthFact({ ...base, status: 404 })).toEqual({ ...base, status: 'down', errorKind: 'other' })
    expect(probeHealthFact({ ...base, status: 400 })).toEqual({ ...base, status: 'down', errorKind: 'other' })
    expect(probeHealthFact({ ...base, status: 422 })).toEqual({ ...base, status: 'down', errorKind: 'other' })
  })

  it('超时 → degraded/network（仍可达）；网络失败 → down/network', () => {
    expect(probeHealthFact({ ...base, timeout: true })).toEqual({ ...base, status: 'degraded', errorKind: 'network' })
    expect(probeHealthFact({ ...base, networkError: true })).toEqual({ ...base, status: 'down', errorKind: 'network' })
  })

  it('无 HTTP 状态时按 code / 文案判（pi-ai 方言不依赖 status）', () => {
    expect(probeHealthFact({ ...base, errorCode: 'QUOTA_EXCEEDED' })).toEqual({ ...base, status: 'down', errorKind: 'quota' })
    expect(probeHealthFact({ ...base, errorCode: 'RATE_LIMIT' })).toEqual({ ...base, status: 'degraded', errorKind: 'rate_limit' })
    expect(probeHealthFact({ ...base, errorCode: 'AUTH' })).toEqual({ ...base, status: 'down', errorKind: 'auth' })
    expect(probeHealthFact({ ...base, errorCode: 'TIMEOUT' })).toEqual({ ...base, status: 'degraded', errorKind: 'network' })
    expect(probeHealthFact({ ...base, errorCode: 'TRANSPORT' })).toEqual({ ...base, status: 'degraded', errorKind: 'network' })
    expect(probeHealthFact({ ...base, errorCode: 'SERVER' })).toEqual({ ...base, status: 'degraded', errorKind: 'other' })
    expect(probeHealthFact({ ...base, body: 'ECONNREFUSED 127.0.0.1:11434' })).toEqual({
      ...base,
      status: 'down',
      errorKind: 'network',
    })
    expect(probeHealthFact({ ...base, errorCode: 'MODEL_NOT_FOUND' })).toEqual({
      ...base,
      status: 'down',
      errorKind: 'other',
    })
  })

  it('什么都没给 → unknown（证据不足保守黄；不冒充健康）', () => {
    const fact = probeHealthFact({ ...base })
    expect(fact).toEqual({ ...base, status: 'unknown' })
    expect(healthLightOfStatus(fact.status)).toBe('YELLOW')
  })

  it('事实只有契约字段（秘密 / 请求头不进结构）', () => {
    const fact = probeHealthFact({
      ...base,
      status: 401,
      body: { error: 'invalid api key sk-secret-abc' },
      latencyMs: 12,
    })
    expect(Object.keys(fact).sort()).toEqual(['checkedAt', 'errorKind', 'latencyMs', 'modelId', 'providerId', 'status'])
    expect(JSON.stringify(fact)).not.toContain('sk-secret-abc')
  })
})

describe('健康事实渲染（灯 + 人话）', () => {
  it('每种状态都有稳定的灯与文案（unknown / degraded / down 分得开）', () => {
    const fact = (status: ProviderHealthFact['status'], extra: Partial<ProviderHealthFact> = {}): ProviderHealthFact => ({
      ...base,
      status,
      ...extra,
    })
    expect(describeProviderHealth(fact('ok', { latencyMs: 42 }))).toEqual({
      light: 'GREEN',
      reason: '真实调用正常（42ms）',
    })
    expect(describeProviderHealth(fact('down', { errorKind: 'auth' })).reason).toContain('凭证或权限错误')
    expect(describeProviderHealth(fact('down', { errorKind: 'quota' })).reason).toContain('额度耗尽')
    expect(describeProviderHealth(fact('down', { errorKind: 'network' })).reason).toContain('网络不可达')
    expect(describeProviderHealth(fact('down', { errorKind: 'other' })).reason).toContain('端点或模型不存在')
    expect(describeProviderHealth(fact('degraded', { errorKind: 'rate_limit' })).light).toBe('YELLOW')
    expect(describeProviderHealth(fact('degraded', { errorKind: 'rate_limit' })).reason).toContain('临时限流')
    expect(describeProviderHealth(fact('degraded', { errorKind: 'network' })).reason).toContain('超时')
    expect(describeProviderHealth(fact('degraded', { errorKind: 'other' })).reason).toContain('5xx')
    expect(describeProviderHealth(fact('unknown')).light).toBe('YELLOW')
    expect(describeProviderHealth(fact('unknown')).reason).toContain('证据不足')
  })
})
