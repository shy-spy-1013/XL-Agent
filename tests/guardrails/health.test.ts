import { describe, expect, it } from 'vitest'
import {
  RETRY_BACKOFF_MS,
  RETRY_GIVE_UP_AFTER,
  RETRY_POLICY,
  classifyProbeHandshake,
  classifyProviderError,
  retryPlan,
} from '../../packages/core-services/guardrails/src/index.ts'


describe('错误分类（429 二分 / 401 / 5xx / 超时）', () => {
  it('429 + 额度信号 → 红 + QUOTA_EXHAUSTED + skip-provider', () => {
    expect(classifyProviderError({ status: 429, errorCode: 'insufficient_quota' })).toEqual({
      light: 'RED',
      kind: 'QUOTA_EXHAUSTED',
      retryable: false,
      retryStrategy: 'skip-provider',
    })
    expect(classifyProviderError({ status: 429, body: { error: { message: 'Exceeded your current quota' } } }).kind).toBe(
      'QUOTA_EXHAUSTED',
    )
    expect(classifyProviderError({ status: 429, body: '本月额度已用尽' })).toMatchObject({
      light: 'RED',
      kind: 'QUOTA_EXHAUSTED',
    })
  })

  it('429 无额度信号 → 黄 + RATE_LIMITED + backoff（临时限流不误判为永久失效）', () => {
    expect(classifyProviderError({ status: 429, body: { error: 'rate limit exceeded' } })).toEqual({
      light: 'YELLOW',
      kind: 'RATE_LIMITED',
      retryable: true,
      retryStrategy: 'backoff',
    })
  })

  it('401 / 403 → 红 + AUTH_INVALID + skip-provider（凭证问题换模型也救不了）', () => {
    for (const status of [401, 403]) {
      expect(classifyProviderError({ status })).toEqual({
        light: 'RED',
        kind: 'AUTH_INVALID',
        retryable: false,
        retryStrategy: 'skip-provider',
      })
    }
    expect(classifyProviderError({ errorCode: 'invalid_api_key' }).kind).toBe('AUTH_INVALID')
  })

  it('5xx → 红（渠道此刻不健康）但可再试：纳入退避计数，穷尽 3 次才降级', () => {
    for (const status of [500, 502, 503, 529]) {
      expect(classifyProviderError({ status })).toEqual({
        light: 'RED',
        kind: 'SERVER_ERROR',
        retryable: true,
        retryStrategy: 'backoff',
      })
    }
  })

  it('超时 → 黄 + TIMEOUT_STREAK + backoff；400 / 404 → 红 + OTHER + skip-provider（重试救不了）', () => {
    expect(classifyProviderError({ errorCode: 'ETIMEDOUT' })).toEqual({
      light: 'YELLOW',
      kind: 'TIMEOUT_STREAK',
      retryable: true,
      retryStrategy: 'backoff',
    })
    expect(classifyProviderError({ status: 404 })).toMatchObject({
      light: 'RED',
      kind: 'OTHER',
      retryStrategy: 'skip-provider',
    })
  })

  it('完全未知的错误：黄 + OTHER + 退避一次（不确定就先退避，不立刻换模型）', () => {
    expect(classifyProviderError({})).toEqual({
      light: 'YELLOW',
      kind: 'OTHER',
      retryable: true,
      retryStrategy: 'backoff',
    })
  })
})

describe('探测握手红黄绿', () => {
  it('绿 < 1000ms；黄 ≥ 1000ms（含 > 3000ms 仍可达）', () => {
    expect(classifyProbeHandshake({ latencyMs: 120, status: 200 }).light).toBe('GREEN')
    expect(classifyProbeHandshake({ latencyMs: 999 })).toMatchObject({ light: 'GREEN' })
    expect(classifyProbeHandshake({ latencyMs: 1_000 })).toMatchObject({ light: 'YELLOW' })
    expect(classifyProbeHandshake({ latencyMs: 4_500 })).toMatchObject({ light: 'YELLOW' })
  })

  it('偶发超时 / 5xx 仍可达 → 黄（不标红）', () => {
    expect(classifyProbeHandshake({ errorKind: 'timeout' })).toMatchObject({ light: 'YELLOW' })
    expect(classifyProbeHandshake({ status: 503 })).toMatchObject({ light: 'YELLOW' })
  })

  it('红：401/403、额度耗尽、网络不可达', () => {
    expect(classifyProbeHandshake({ status: 401 })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ status: 403 })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ status: 429, errorKind: 'quota_exhausted' })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ errorKind: 'unreachable' })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ errorKind: 'dns' })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ status: 404 })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ errorKind: 'model_not_found' })).toMatchObject({ light: 'RED' })
    expect(classifyProbeHandshake({ errorKind: 'UNKNOWN_MODEL' })).toMatchObject({ light: 'RED' })
  })

  it('429 临时限流 → 黄；信息不足 → 黄（不知道就不敢说健康）', () => {
    expect(classifyProbeHandshake({ status: 429, errorKind: 'rate_limited' })).toMatchObject({ light: 'YELLOW' })
    expect(classifyProbeHandshake({})).toMatchObject({ light: 'YELLOW' })
  })
})

describe('请求级退避（1s → 2s → 4s，3 次穷尽）', () => {
  it('退避表与穷尽阈值是稳定契约', () => {
    expect(RETRY_BACKOFF_MS).toEqual([1_000, 2_000, 4_000])
    expect(RETRY_GIVE_UP_AFTER).toBe(3)
    expect(RETRY_POLICY).toEqual({ backoffMs: [1_000, 2_000, 4_000], giveUpAfter: 3 })
  })

  it('第 1/2 次退避；第 3 次起 giveUp（交给降级链，不原地无限重试）', () => {
    expect(retryPlan(0)).toEqual({ waitMs: 0, giveUp: false })
    expect(retryPlan(1)).toEqual({ waitMs: 1_000, giveUp: false })
    expect(retryPlan(2)).toEqual({ waitMs: 2_000, giveUp: false })
    expect(retryPlan(3)).toEqual({ waitMs: 4_000, giveUp: true })
    expect(retryPlan(99)).toEqual({ waitMs: 4_000, giveUp: true })
  })
})
