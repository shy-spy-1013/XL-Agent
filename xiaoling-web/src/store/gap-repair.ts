import type { PageResponse, ServerEvent } from '@personal/event-bus/envelope'
import type { ChatState } from './apply-frame.ts'


export interface GapRepairDeps {
  /** 当前聊天状态（每轮重新读，补拉期间新帧照常折叠）。 */
  readState(): ChatState
  /** 一页持久事件；失败返回 null（调用方转 forceReconnect）。 */
  fetchPage(afterSeq: number, limit: number): Promise<PageResponse | null>
  /** 同步折叠一批持久事件（不经过 rAF，保证下一轮读到的就是补拉后的状态）。 */
  applyEvents(events: ServerEvent[]): void
  /** 单页上限（服务端最大 1000）。 */
  pageSize?: number
  /** 最大轮数。 */
  maxRounds?: number
}

export async function repairSeqGap(deps: GapRepairDeps): Promise<boolean> {
  const pageSize = deps.pageSize ?? 200
  const maxRounds = deps.maxRounds ?? 3
  for (let round = 0; round < maxRounds; round += 1) {
    const state = deps.readState()
    if (state.gap === null) return true
    let cursor = state.gap.expected - 1
    while (true) {
      const page = await deps.fetchPage(cursor, pageSize)
      if (page === null) return false
      deps.applyEvents(page.events)
      if (!page.hasMore) break
      // 服务端没前进（异常实现）时停止翻页，交给 gap 判定 / 重连兜底。
      if (page.cursor <= cursor) break
      cursor = page.cursor
    }
    if (deps.readState().gap === null) return true
  }
  return deps.readState().gap === null
}
