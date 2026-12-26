
export const CJK_TOKENS_PER_CHAR = 0.8
/** 计量器自身对每个字符的计价（4 字符 / token）。 */
const METER_TOKENS_PER_CHAR = 0.25
const EXTRA_PER_CJK_CHAR = CJK_TOKENS_PER_CHAR - METER_TOKENS_PER_CHAR

/** 汉字、假名、谚文与全角标点。 */
const CJK_PATTERN = /[⺀-鿿가-힯豈-﫿︰-﹏＀-￯]/gu

export function countCjkChars(text: string): number {
  let count = 0
  for (const _ of text.matchAll(CJK_PATTERN)) count += 1
  return count
}

function textOf(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/** 一段内容相对计量器需要补的 token 数（只算中日韩字符）。 */
export function cjkExtraTokens(value: unknown): number {
  return Math.ceil(countCjkChars(textOf(value)) * EXTRA_PER_CJK_CHAR)
}

export interface CjkCorrectableNode {
  readonly seq: number
  readonly tokens: number
  readonly heuristicTokens?: number
}

export interface CjkCorrectableMeasurement<N extends CjkCorrectableNode = CjkCorrectableNode> {
  readonly totalTokens: number
  readonly surfaceTokens?: number
  readonly nodes: readonly N[]
  readonly baseline?: { readonly kind: string; readonly tokens: number }
  readonly surfaceDeltaTokens?: number
}

export interface CjkCorrectableSession {
  eventAt(seq: never): { readonly data?: unknown } | undefined
  requestHeader?(): unknown
}

/** 事件内容不可变：按会话对象缓存每个 seq 的补差，避免每步重复扫描长历史。 */
const extraCache = new WeakMap<object, Map<number, number>>()

function nodeExtra(session: CjkCorrectableSession, seq: number): number {
  let perSession = extraCache.get(session)
  if (perSession === undefined) {
    perSession = new Map()
    extraCache.set(session, perSession)
  }
  const cached = perSession.get(seq)
  if (cached !== undefined) return cached
  const event = (session.eventAt as (seq: number) => { readonly data?: unknown } | undefined)(seq)
  const extra = event === undefined ? 0 : cjkExtraTokens(event.data)
  perSession.set(seq, extra)
  return extra
}

export type CjkCorrectedMeasurement<M extends CjkCorrectableMeasurement> = M & {
  readonly cjkExtraTokens: number
  /** 计量器原始读数，便于排查。 */
  readonly meterTotalTokens: number
}

/**
 * 返回校正后的读数：每个节点的 `tokens` 加上自身补差；`totalTokens` 只对
 * 不在 usage 基线覆盖范围内的节点（以及无基线时的请求头）补差。
 */
export function correctMeasurementForCjk<M extends CjkCorrectableMeasurement>(
  session: CjkCorrectableSession,
  measurement: M,
): CjkCorrectedMeasurement<M> {
  const extras = measurement.nodes.map((node) => nodeExtra(session, Number(node.seq)))
  const nodes = measurement.nodes.map((node, index) => ({ ...node, tokens: node.tokens + extras[index]! }))
  const surfaceExtra = extras.reduce((sum, extra) => sum + extra, 0)

  let totalExtra = 0
  if (measurement.baseline?.kind === 'usage') {
    // usage 已精确覆盖锚点之前的全部内容；锚点之后新增的节点 = 末尾累计到 surfaceDeltaTokens 的那一段。
    const delta = Math.max(0, measurement.surfaceDeltaTokens ?? 0)
    let covered = 0
    for (let index = measurement.nodes.length - 1; index >= 0 && covered < delta; index -= 1) {
      covered += measurement.nodes[index]!.tokens
      totalExtra += extras[index]!
    }
  } else if (measurement.totalTokens > 0) {
    totalExtra = surfaceExtra + cjkExtraTokens(session.requestHeader?.())
  }

  return {
    ...measurement,
    nodes,
    ...(measurement.surfaceTokens === undefined ? {} : { surfaceTokens: measurement.surfaceTokens + surfaceExtra }),
    totalTokens: measurement.totalTokens + totalExtra,
    cjkExtraTokens: totalExtra,
    meterTotalTokens: measurement.totalTokens,
  }
}
