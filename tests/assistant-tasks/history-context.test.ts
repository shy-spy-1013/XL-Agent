import { afterEach, describe, expect, it } from 'vitest'
import { AssistantTasksService } from '../../packages/core-services/assistant-tasks/src/index.ts'

const opened: AssistantTasksService[] = []
afterEach(() => { for (const svc of opened.splice(0)) svc.stop() })
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

function fixture(maxConcurrency = 2) {
  let now = 1_000
  const service = new AssistantTasksService({
    dbPath: ':memory:', now: () => ++now, maxConcurrency,
    runWorker: async ({ title, signal, onProgress }) => {
      if (title.startsWith('等待')) {
        onProgress({ currentStepText: '过程细节', coarsePhase: '正在核对', step: 3 })
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
      }
      return { text: '结果正文' }
    },
  })
  opened.push(service)
  const add = (title: string, sessionId = 'local') => service.dispatch({
    sourceSessionId: sessionId, sourceSessionTitle: '对话', title, goal: '任务正文', sourceTurn: 1,
  })
  return { service, add, active: () => service.buildActiveTasksTailSnapshot('local') }
}

describe('对话末尾的活跃任务与近期历史', () => {
  it.each([9, 10, 11, 30])('较早的运行项仍可见，已结束的 %i 项不占用活跃名额', async count => {
    const { service, add, active } = fixture()
    const first = add('等待核对')
    const newer = Array.from({ length: count }, (_, i) => add('速办-' + i))
    await settle()
    expect(newer.every(t => service.get(t.id).status === 'done')).toBe(true)
    expect(service.get(first.id).status).toBe('running')
    const snapshot = active()
    expect(snapshot).toContain(first.id)
    expect(snapshot).toContain('正在核对')
    expect(snapshot).not.toMatch(/过程细节|任务正文|结果正文|速办-/u)
    expect(service.listBySession('local', 5).map(t => t.id)).toEqual(newer.slice(-5).reverse().map(t => t.id))
    service.cancel(first.id)
    expect(active()).toBe('')
  })

  it('审批未决的任务保持可见，明确收尾后移除', async () => {
    const { service, add, active } = fixture()
    const first = add('等待确认')
    await settle()
    expect(service.pauseForApproval(first.id, '等待确认')?.status).toBe('waiting_approval')
    for (let i = 0; i < 10; i++) add('记录-' + i)
    await settle()
    expect(active()).toContain(first.id)
    await service.completeAfterApprovalExpired(first.id, '已结束')
    expect(active()).toBe('')
  })

  it('已取消任务不会挤走较早的排队项，不拼入其他会话', async () => {
    const { service, add, active } = fixture(1)
    const running = add('等待处理')
    const queued = add('待办')
    for (let i = 0; i < 10; i++) service.cancel(add('取消-' + i).id)
    const other = add('其他对话', 'other')
    await settle()
    expect(service.get(queued.id).status).toBe('queued')
    expect(active()).toContain(running.id)
    expect(active()).toContain(queued.id)
    expect(active()).not.toContain(other.id)
    expect(service.buildActiveTasksTailSnapshot('other')).toContain(other.id)
  })

  it('活跃列表维持十条上限，兼容历史保留五条，空会话不生成内容', () => {
    const { service, add, active } = fixture(1)
    expect(active()).toBe('')
    expect(service.buildRecentTasksPromptSection('local')).toBe('')
    const jobs = Array.from({ length: 12 }, (_, i) => add('任务-' + i))
    const other = add('其他对话', 'other')
    const tail = active()
    const history = service.buildRecentTasksPromptSection('local')
    expect(jobs.filter(j => tail.includes(j.id))).toEqual(jobs.slice(-10))
    expect(jobs.filter(j => history.includes(j.id))).toEqual(jobs.slice(-5))
    expect(history).not.toContain(other.id)
    expect(tail).not.toContain(other.id)
  })
})
