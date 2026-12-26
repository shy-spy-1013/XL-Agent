import { describe, expect, it } from 'vitest'
import {
  DEFAULT_GUARDRAIL_CONFIG,
  DEFAULT_MAX_CONCURRENT_REQUESTS,
  Semaphore,
  type ReleasePermit,
} from '../../packages/core-services/guardrails/src/index.ts'


const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('Semaphore(3)', () => {
  it('默认限额 3；初始全空', () => {
    const semaphore = new Semaphore()
    expect(semaphore.limit).toBe(DEFAULT_MAX_CONCURRENT_REQUESTS)
    expect(semaphore.limit).toBe(3)
    expect(semaphore.active()).toBe(0)
    expect(semaphore.available()).toBe(3)
    expect(semaphore.waiting()).toBe(0)
  })

  it('5 个并发 acquire：任意时刻活跃 ≤ 3，等待者 FIFO 依序进入', async () => {
    const semaphore = new Semaphore(3)
    const entered: number[] = []
    const pending: Array<Promise<ReleasePermit>> = []
    for (let index = 0; index < 5; index += 1) {
      pending.push(
        semaphore.acquire().then((release) => {
          entered.push(index)
          return release
        }),
      )
    }

    await tick()
    expect(entered).toEqual([0, 1, 2])
    expect(semaphore.active()).toBe(3)
    expect(semaphore.available()).toBe(0)
    expect(semaphore.waiting()).toBe(2)

    const firstThree = await Promise.all(pending.slice(0, 3))
    firstThree[0]?.()
    await tick()
    expect(entered).toEqual([0, 1, 2, 3])
    // 名额是「转交」不是「先减后加」：活跃数始终 ≤ 3。
    expect(semaphore.active()).toBe(3)

    firstThree[1]?.()
    await tick()
    expect(entered).toEqual([0, 1, 2, 3, 4])
    expect(semaphore.active()).toBe(3)

    firstThree[2]?.()
    await tick()
    const lastTwo = await Promise.all(pending.slice(3))
    lastTwo[0]?.()
    lastTwo[1]?.()
    await tick()
    expect(semaphore.active()).toBe(0)
    expect(semaphore.available()).toBe(3)
  })

  it('释放句柄幂等：重复 release 不会多放一个名额', async () => {
    const semaphore = new Semaphore(1)
    const first = await semaphore.acquire()
    const secondPromise = semaphore.acquire()
    expect(semaphore.waiting()).toBe(1)

    first()
    await tick()
    const second = await secondPromise
    expect(semaphore.active()).toBe(1)

    // 旧句柄再调一次：不该把 second 的名额偷走。
    first()
    await tick()
    expect(semaphore.active()).toBe(1)
    second()
    await tick()
    expect(semaphore.active()).toBe(0)
  })

  it('run() 便捷壳：抛错也归还名额', async () => {
    const semaphore = new Semaphore(1)
    await expect(
      semaphore.run(() => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(semaphore.active()).toBe(0)
    await expect(semaphore.run(() => 42)).resolves.toBe(42)
    expect(semaphore.active()).toBe(0)
  })

  it('限额来自配置（max_concurrent_requests），非法限额 fail loud', () => {
    expect(new Semaphore(5).available()).toBe(5)
    // V8：限额就是 config.thresholds.max_concurrent_requests（默认 3 = 铁律 3）。
    expect(new Semaphore(DEFAULT_GUARDRAIL_CONFIG.thresholds.max_concurrent_requests).limit).toBe(3)
    expect(() => new Semaphore(0)).toThrow(/正整数/u)
    expect(() => new Semaphore(1.5)).toThrow(/正整数/u)
  })

  it('setLimit：调高立即放行等待者；调低不打断在跑请求，释放后收敛到新上限', async () => {
    const semaphore = new Semaphore(1)
    const first = await semaphore.acquire()
    const secondPromise = semaphore.acquire()
    const thirdPromise = semaphore.acquire()
    expect(semaphore.waiting()).toBe(2)

    // 调高：两个等待者按 FIFO 立即进入。
    expect(semaphore.setLimit(3)).toEqual({ previous: 1, limit: 3 })
    await tick()
    expect(semaphore.active()).toBe(3)
    expect(semaphore.waiting()).toBe(0)
    const [second, third] = await Promise.all([secondPromise, thirdPromise])

    // 调低到 1：已活跃的 3 个不打断；释放一个后仍高于上限，名额不转交。
    expect(semaphore.setLimit(1)).toEqual({ previous: 3, limit: 1 })
    expect(semaphore.available()).toBe(0)
    const fourthPromise = semaphore.acquire()
    expect(semaphore.waiting()).toBe(1)
    first()
    await tick()
    expect(semaphore.active()).toBe(2)
    expect(semaphore.waiting()).toBe(1)
    second()
    await tick()
    expect(semaphore.active()).toBe(1)
    // 此刻活跃数=1 不大于新上限；再释放才把名额转交给等待者。
    third()
    await tick()
    const fourth = await fourthPromise
    expect(semaphore.active()).toBe(1)
    fourth()
    expect(semaphore.active()).toBe(0)

    expect(() => semaphore.setLimit(0)).toThrow(/正整数/u)
    expect(semaphore.limit).toBe(1)
  })
})
