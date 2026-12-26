import type { FollowFrame, ServerEvent } from '@personal/event-bus/envelope'


export type ClientFrame =
  | { type: 'open'; streamId: string; endpoint: string; payload?: unknown }
  | { type: 'item'; streamId: string; value?: unknown }
  | { type: 'end'; streamId: string }
  | { type: 'cancel'; streamId: string }

export interface MuxError {
  code: string
  message: string
  details?: unknown
}

export type ServerFrame =
  | { type: 'item'; streamId: string; value?: FollowFrame }
  | { type: 'error'; streamId: string; error: MuxError }
  | { type: 'end'; streamId: string }

export function encodeClientFrame(frame: ClientFrame): string {
  return JSON.stringify(frame)
}

/** 解码下行帧；不认识的一律丢弃（返回 null），绝不把畸形数据灌进状态机。 */
export function decodeServerFrame(raw: string): ServerFrame | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const frame = parsed as Record<string, unknown>
  if (typeof frame.streamId !== 'string') return null
  if (frame.type === 'item') {
    if (frame.value === undefined) return { type: 'item', streamId: frame.streamId }
    const follow = parseFollowFrame(frame.value)
    return follow === null ? null : { type: 'item', streamId: frame.streamId, value: follow }
  }
  if (frame.type === 'error') {
    const error = frame.error as Record<string, unknown> | undefined
    if (typeof error?.code !== 'string' || typeof error.message !== 'string') return null
    return {
      type: 'error',
      streamId: frame.streamId,
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
    }
  }
  if (frame.type === 'end') return { type: 'end', streamId: frame.streamId }
  return null
}

/** 只做「形状能当地帧用」的最小校验，字段语义留给 apply-frame（纯函数，单独可测）。 */
function parseFollowFrame(value: unknown): FollowFrame | null {
  if (typeof value !== 'object' || value === null) return null
  const frame = value as Record<string, unknown>
  if (frame.kind === 'snapshot') {
    if (typeof frame.topic !== 'string' || !Array.isArray(frame.events)) return null
    const snapshot: FollowFrame = {
      kind: 'snapshot',
      topic: frame.topic,
      schemaVersion: typeof frame.schemaVersion === 'string' ? frame.schemaVersion : '1',
      cursor: typeof frame.cursor === 'number' ? frame.cursor : 0,
      events: frame.events as ServerEvent[],
    }
    const inFlight = frame.inFlight as { turn?: unknown; text?: unknown } | undefined
    if (inFlight !== undefined && typeof inFlight.turn === 'number' && typeof inFlight.text === 'string') {
      return { ...snapshot, inFlight: { turn: inFlight.turn, text: inFlight.text } }
    }
    return snapshot
  }
  if (frame.kind === 'event' || frame.kind === 'delta') {
    const candidate = frame.envelope as { type?: unknown; event_seq?: unknown } | undefined
    if (candidate === undefined || typeof candidate.type !== 'string' || typeof candidate.event_seq !== 'number') {
      return null
    }
    // 「认识新类型」由 apply-frame 的事件分支负责，mux 只保证形状能当地帧用
    // （未来加事件类型不必同时改三处，未知类型由状态机按「不消费但推进 seq」处理）。
    const envelope = frame.envelope as ServerEvent
    return frame.kind === 'event' ? { kind: 'event', envelope } : { kind: 'delta', envelope }
  }
  return null
}
