import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GUARDRAIL_CONFIG,
  RateWindow,
  ToolFailureStreak,
  type RateWindow as RateWindowType,
} from '../../packages/core-services/guardrails/src/index.ts'


/** 可拨动时钟（与 tests/task-domain/helpers.ts 的 FakeClock 同口径，独立一份避免跨目录耦合）。 */
function fakeClock(start = 1_700_000_000_000): { now: () => number; advance: (ms: number) => number } {
  let current = start
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
      return current
    },
  }
}

describe('速率滑动窗', () => {
  it('60 秒滑动窗：窗口外的请求滑出，窗口内的计数保留', () => {
    const clock = fakeClock()
    const window = new RateWindow({ now: clock.now })

    window.tap()
    clock.advance(10_000)
    window.tap()
    clock.advance(10_000)
    window.tap()
    expect(window.count()).toBe(3)

    // 再走 40s：第一条落在 cutoff（at-60000）上 → 恰好滑出窗口。
    clock.advance(40_000)
    expect(window.count()).toBe(2)

    clock.advance(19_000)
    expect(window.count()).toBe(1)

    clock.advance(1_000)
    expect(window.count()).toBe(0)
  })

  it('exceeded 在达到 T_rate 即成立（>=）；tap 也支持显式时间戳（不依赖注入时钟）', () => {
    const window = new RateWindow({ now: () => 0 })
    const config = { ...DEFAULT_GUARDRAIL_CONFIG, thresholds: { ...DEFAULT_GUARDRAIL_CONFIG.thresholds, rate_per_minute: 2 } }

    expect(window.tap(1_000)).toBe(1)
    expect(window.exceeded(config, 1_000)).toBe(false)
    // 第 2 条用完最后一个名额：此后运行时准入必须拦下，不能再放行第 3 条。
    expect(window.tap(2_000)).toBe(2)
    expect(window.exceeded(config, 2_000)).toBe(true)

    // 窗口滑过后自动回落。
    expect(window.count(70_000)).toBe(0)
    expect(window.exceeded(config, 70_000)).toBe(false)
  })

  it('wouldExceed 只读预判：重复调用不 tap、不消耗名额，判定口径与 exceeded 一致', () => {
    const window = new RateWindow({ now: () => 0 })
    const config = { ...DEFAULT_GUARDRAIL_CONFIG, thresholds: { ...DEFAULT_GUARDRAIL_CONFIG.thresholds, rate_per_minute: 2 } }

    // 未满时反复预判：一次都不许把计数推高（预判不是请求）。
    for (let index = 0; index < 5; index += 1) expect(window.wouldExceed(config, 1_000)).toBe(false)
    expect(window.count(1_000)).toBe(0)
    expect(window.exceeded(config, 1_000)).toBe(false)

    window.tap(1_000)
    expect(window.wouldExceed(config, 1_000)).toBe(false)
    window.tap(1_000)
    // 第 2 条用满名额：只读预判必须与 exceeded 同步变成 true，且不额外增加计数。
    expect(window.wouldExceed(config, 1_000)).toBe(true)
    expect(window.exceeded(config, 1_000)).toBe(true)
    expect(window.count(1_000)).toBe(2)
    expect(window.tap(1_000)).toBe(3)
  })

  it('reset 清空；非法 windowMs fail loud', () => {
    const window: RateWindowType = new RateWindow({ now: () => 5 })
    window.tap()
    expect(window.count()).toBe(1)
    window.reset()
    expect(window.count()).toBe(0)
    expect(() => new RateWindow({ windowMs: 0 })).toThrow(/windowMs/u)
  })
})

describe('工具连败计数', () => {
  it('连续失败达到 N 触发（>= 而非 >）；成功一次即清零', () => {
    const streak = new ToolFailureStreak()
    const config = { ...DEFAULT_GUARDRAIL_CONFIG, thresholds: { ...DEFAULT_GUARDRAIL_CONFIG.thresholds, tool_failure_streak: 5 } }

    for (let index = 1; index <= 4; index += 1) {
      expect(streak.recordFailure('shell.exec')).toBe(index)
      expect(streak.exceeded(config)).toBe(false)
    }
    expect(streak.recordFailure('shell.exec')).toBe(5)
    expect(streak.exceeded(config)).toBe(true)
    expect(streak.tool()).toBe('shell.exec')

    // 成功即重置：「时好时坏」不该被算成死循环。
    expect(streak.recordSuccess()).toBe(0)
    expect(streak.exceeded(config)).toBe(false)
    expect(streak.tool()).toBeNull()
    expect(streak.streak()).toBe(0)
  })

  it('阈值可配（2 次即触发），成功后再失败重新计数', () => {
    const streak = new ToolFailureStreak()
    const config = { ...DEFAULT_GUARDRAIL_CONFIG, thresholds: { ...DEFAULT_GUARDRAIL_CONFIG.thresholds, tool_failure_streak: 2 } }
    streak.recordFailure()
    streak.recordSuccess()
    streak.recordFailure()
    expect(streak.exceeded(config)).toBe(false)
    streak.recordFailure()
    expect(streak.exceeded(config)).toBe(true)
  })
})
