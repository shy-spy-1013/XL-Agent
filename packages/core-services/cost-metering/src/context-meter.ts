import {
  CONTEXT_PART_LABELS,
  type ContextBreakdownPart,
  type ContextPartKey,
  type ContextThresholdInfo,
  type ContextTier,
} from './contract.ts'


export interface TokenMeterNodeLike {
  readonly seq: number
  readonly tokens: number
  readonly heuristicTokens: number
}

export interface TokenMeterMeasurementLike {
  readonly totalTokens: number
  readonly surfaceTokens: number
  readonly nodes: readonly TokenMeterNodeLike[]
}

export interface SessionEventLike {
  readonly seq: number
  readonly type: string
  readonly surfaceOp?: unknown
  readonly data?: unknown
}

export interface SessionForContextMeter {
  readonly id?: unknown
  eventAt(seq: number): SessionEventLike | undefined
}

export interface AssistantWatermarksLike {
  readonly softThresholdTokens: number
  readonly hardThresholdTokens: number
  readonly retainTokens: number
}

export interface WorkbenchCompactionPolicyLike {
  readonly thresholdRatio: number
  readonly headroomTokens: number
  readonly retainRatio: number
  readonly retainTokens?: number
}

const DEFAULT_ASSISTANT_SOFT_RATIO = 0.3
const DEFAULT_ASSISTANT_SOFT_CAP = 100_000
const DEFAULT_ASSISTANT_HARD_RATIO = 0.7
const DEFAULT_ASSISTANT_MAX_OUTPUT = 65_536
const DEFAULT_ASSISTANT_HEADROOM = 65_536
const DEFAULT_ASSISTANT_RETAIN = 20_000

const DEFAULT_WORKBENCH_THRESHOLD_RATIO = 0.8
const DEFAULT_WORKBENCH_HEADROOM = 65_536
const DEFAULT_WORKBENCH_RETAIN_RATIO = 0.16

function fallbackAssistantWatermarks(
  contextWindow: number,
  reservedCompletionTokens: number,
  headroomTokens: number,
): AssistantWatermarksLike {
  const win = Math.max(256, Math.trunc(contextWindow))
  const softThresholdTokens = Math.max(1, Math.floor(Math.min(win * DEFAULT_ASSISTANT_SOFT_RATIO, DEFAULT_ASSISTANT_SOFT_CAP)))
  const effectiveReserved = Math.min(Math.max(0, Math.trunc(reservedCompletionTokens)), DEFAULT_ASSISTANT_MAX_OUTPUT, Math.floor(win * 0.2))
  const effectiveHeadroom = Math.min(Math.max(0, Math.trunc(headroomTokens)), Math.floor(win * 0.1))
  const pressureBudget = Math.max(1, win - effectiveReserved - effectiveHeadroom)
  const hardThresholdTokens = Math.max(
    softThresholdTokens + 1,
    Math.floor(Math.min(win * DEFAULT_ASSISTANT_HARD_RATIO, pressureBudget)),
  )
  const retainTokens = Math.min(DEFAULT_ASSISTANT_RETAIN, Math.max(0, Math.floor(softThresholdTokens * 0.5)))
  return { softThresholdTokens, hardThresholdTokens, retainTokens }
}

export function resolveEffectiveThresholds(input: {
  mode: 'assistant' | 'workbench'
  contextWindow: number | null
  reservedCompletionTokens?: number
  headroomTokens?: number
  assistantWatermarks?: AssistantWatermarksLike
  workbenchPolicy?: Partial<WorkbenchCompactionPolicyLike>
}): ContextThresholdInfo | null {
  if (input.contextWindow === null || !Number.isFinite(input.contextWindow) || input.contextWindow <= 0) {
    return null
  }
  const win = Math.trunc(input.contextWindow)
  if (input.mode === 'assistant') {
    const wm = input.assistantWatermarks ?? fallbackAssistantWatermarks(
      win,
      input.reservedCompletionTokens ?? DEFAULT_ASSISTANT_MAX_OUTPUT,
      input.headroomTokens ?? DEFAULT_ASSISTANT_HEADROOM,
    )
    const softPercent = Math.max(1, Math.min(99, Math.round((wm.softThresholdTokens / win) * 100)))
    const hardPercent = Math.max(softPercent + 1, Math.min(100, Math.round((wm.hardThresholdTokens / win) * 100)))
    return {
      mode: 'assistant',
      softPercent,
      softTokens: wm.softThresholdTokens,
      softLabel: `${softPercent}% 后台整理`,
      hardPercent,
      hardTokens: wm.hardThresholdTokens,
      hardLabel: `${hardPercent}% 强制整理`,
      retainTokens: wm.retainTokens,
    }
  }

  const thresholdRatio = input.workbenchPolicy?.thresholdRatio ?? DEFAULT_WORKBENCH_THRESHOLD_RATIO
  const headroom = input.workbenchPolicy?.headroomTokens ?? input.headroomTokens ?? DEFAULT_WORKBENCH_HEADROOM
  const reserved = Math.max(0, Math.trunc(input.reservedCompletionTokens ?? 0))
  const messageBudget = Math.max(1, win - Math.min(reserved, Math.floor(win * 0.5)))
  const pressureBudget = Math.max(1, messageBudget - Math.min(headroom, Math.floor(messageBudget * 0.4)))
  const hardTokens = Math.max(1, Math.floor(Math.min(win * thresholdRatio, pressureBudget)))
  const hardPercent = Math.max(1, Math.min(100, Math.round((hardTokens / win) * 100)))
  const retainRatio = input.workbenchPolicy?.retainRatio ?? DEFAULT_WORKBENCH_RETAIN_RATIO
  const retainTokens = input.workbenchPolicy?.retainTokens !== undefined
    ? Math.min(input.workbenchPolicy.retainTokens, Math.max(0, hardTokens - 1))
    : Math.floor(messageBudget * retainRatio)

  return {
    mode: 'workbench',
    softPercent: null,
    softTokens: null,
    softLabel: null,
    hardPercent,
    hardTokens,
    hardLabel: `${hardPercent}% 自动整理`,
    retainTokens,
  }
}

/** 按实际生效水位计算三档状态。 */
export function resolveContextTier(usedTokens: number, thresholds: ContextThresholdInfo | null): ContextTier {
  if (thresholds === null || usedTokens <= 0) return 'ok'
  if (usedTokens >= thresholds.hardTokens) return 'hi'
  if (thresholds.softTokens !== null) {
    return usedTokens >= thresholds.softTokens ? 'mid' : 'ok'
  }
  const warnTokens = Math.max(1, Math.floor(thresholds.hardTokens * 0.65))
  return usedTokens >= warnTokens ? 'mid' : 'ok'
}

const MEMORY_MARKERS = [
  '<personal_memory',
  '【个人记忆】',
  '## 个人记忆',
  '<memory_context',
  '已记住的个人偏好',
  '已记住的用户信息',
]

const FILE_MARKERS = [
  '<uploaded_files_context',
  '<image_transcription',
  '<attached_file',
]

const COMPACTION_MARKERS = [
  '<assistant_episode_data>',
  '## Goal',
  '[会话压缩摘要',
  '较早对话事件目录',
]

function extractEventText(data: unknown): {
  text: string
  hasImageOrFileBlock: boolean
  imageOrFileChars: number
  totalChars: number
  sourceKind: string
  toolName: string
} {
  if (typeof data !== 'object' || data === null) {
    return { text: '', hasImageOrFileBlock: false, imageOrFileChars: 0, totalChars: 0, sourceKind: '', toolName: '' }
  }
  const rec = data as Record<string, unknown>
  const source = typeof rec.source === 'object' && rec.source !== null ? (rec.source as Record<string, unknown>) : null
  const sourceKind = typeof source?.kind === 'string' ? source.kind : ''
  const toolName = typeof rec.name === 'string' ? rec.name : (typeof rec.toolName === 'string' ? rec.toolName : '')

  if (typeof rec.text === 'string') {
    return {
      text: rec.text,
      hasImageOrFileBlock: false,
      imageOrFileChars: 0,
      totalChars: rec.text.length,
      sourceKind,
      toolName,
    }
  }
  const content = rec.content
  if (typeof content === 'string') {
    return {
      text: content,
      hasImageOrFileBlock: false,
      imageOrFileChars: 0,
      totalChars: content.length,
      sourceKind,
      toolName,
    }
  }
  if (!Array.isArray(content)) {
    return { text: '', hasImageOrFileBlock: false, imageOrFileChars: 0, totalChars: 0, sourceKind, toolName }
  }
  const parts: string[] = []
  let hasImageOrFileBlock = false
  let imageOrFileChars = 0
  let totalChars = 0
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue
    const b = block as Record<string, unknown>
    if (b.type === 'image' || b.type === 'file') {
      hasImageOrFileBlock = true
      // 给图片/文件块赋予固定权重便于与同消息文字按比例切分
      imageOrFileChars += 1200
      totalChars += 1200
    } else if (typeof b.text === 'string') {
      const blockText = b.text
      parts.push(blockText)
      totalChars += blockText.length
      if (FILE_MARKERS.some((marker) => blockText.includes(marker))) {
        imageOrFileChars += blockText.length
      }
    }
  }
  return {
    text: parts.join('\n'),
    hasImageOrFileBlock,
    imageOrFileChars,
    totalChars,
    sourceKind,
    toolName,
  }
}

function splitSystemMemoryTokens(text: string, tokens: number): { systemTokens: number; memoryTokens: number } {
  // 查找系统提示词里注入的个人记忆段落，按字符占比切分到「记忆」与「系统设定与工具」
  const fenceStart = text.indexOf('<personal_memory')
  const fenceEnd = fenceStart >= 0 ? text.indexOf('</personal_memory>', fenceStart) : -1
  if (fenceStart >= 0 && fenceEnd > fenceStart && text.length > 0) {
    const memLen = fenceEnd + '</personal_memory>'.length - fenceStart
    const memTokens = Math.min(tokens, Math.max(1, Math.round((tokens * memLen) / text.length)))
    return { systemTokens: tokens - memTokens, memoryTokens: memTokens }
  }
  const headingIdx = MEMORY_MARKERS.map((m) => text.indexOf(m)).find((idx) => idx >= 0) ?? -1
  if (headingIdx >= 0 && text.length > 0) {
    // 记忆块通常位于系统提示词尾段或到下一个一级分隔符
    const nextSep = text.indexOf('\n---', headingIdx)
    const memLen = (nextSep > headingIdx ? nextSep : text.length) - headingIdx
    const memTokens = Math.min(tokens, Math.max(1, Math.round((tokens * memLen) / text.length)))
    return { systemTokens: tokens - memTokens, memoryTokens: memTokens }
  }
  return { systemTokens: tokens, memoryTokens: 0 }
}

/**
 * 将 `tokenMeter.measure(session)` 的结果分类为五项并保证求和严格等于 `measurement.totalTokens`。
 */
export function buildContextBreakdown(
  session: SessionForContextMeter,
  measurement: TokenMeterMeasurementLike,
): ContextBreakdownPart[] {
  const total = Math.max(0, Math.round(measurement.totalTokens))
  const buckets: Record<ContextPartKey, number> = {
    system_tools: 0,
    memory: 0,
    history: 0,
    files_images: 0,
    compaction_summary: 0,
  }

  if (total === 0) {
    return (Object.keys(CONTEXT_PART_LABELS) as ContextPartKey[]).map((key) => ({
      key,
      label: CONTEXT_PART_LABELS[key],
      tokens: 0,
    }))
  }

  let surfaceSum = 0
  for (const node of measurement.nodes) {
    const nodeTokens = Math.max(0, Math.round(node.tokens))
    if (nodeTokens === 0) continue
    surfaceSum += nodeTokens
    const event = session.eventAt(node.seq)
    if (event === undefined) {
      buckets.history += nodeTokens
      continue
    }
    const info = extractEventText(event.data)
    const isReplaceOp = typeof event.surfaceOp === 'object' && event.surfaceOp !== null

    if (event.type === 'system/message') {
      const split = splitSystemMemoryTokens(info.text, nodeTokens)
      buckets.system_tools += split.systemTokens
      buckets.memory += split.memoryTokens
      continue
    }

    if (
      event.type === 'compaction/summary'
      || isReplaceOp
      || info.sourceKind === 'compaction'
      || COMPACTION_MARKERS.some((marker) => info.text.includes(marker))
    ) {
      buckets.compaction_summary += nodeTokens
      continue
    }

    if (
      info.toolName === 'recall_memory'
      || info.toolName === 'list_memory'
      || info.toolName === 'save_memory'
      || MEMORY_MARKERS.some((marker) => info.text.includes(marker))
    ) {
      buckets.memory += nodeTokens
      continue
    }

    if (
      info.toolName === 'read_attachment'
      || info.hasImageOrFileBlock
      || FILE_MARKERS.some((marker) => info.text.includes(marker))
    ) {
      if (info.toolName === 'read_attachment' || info.totalChars === 0 || info.imageOrFileChars >= info.totalChars) {
        buckets.files_images += nodeTokens
      } else {
        const fileShare = Math.min(nodeTokens, Math.max(1, Math.round((nodeTokens * info.imageOrFileChars) / info.totalChars)))
        buckets.files_images += fileShare
        buckets.history += nodeTokens - fileShare
      }
      continue
    }

    buckets.history += nodeTokens
  }

  // 把 `totalTokens - surfaceSum`（request header 的 tools 定义 + usage anchor 差额）归到系统设定与工具
  const diff = total - surfaceSum
  if (diff > 0) {
    buckets.system_tools += diff
  } else if (diff < 0 && surfaceSum > 0) {
    // 罕见场景（surface 缩减低于 anchor）：按最大余数法等比缩放，保证分项之和严格等于 total
    const keys = Object.keys(CONTEXT_PART_LABELS) as ContextPartKey[]
    const exact = keys.map((key) => {
      const raw = (buckets[key] * total) / surfaceSum
      const floored = Math.floor(raw)
      return { key, floored, frac: raw - floored }
    })
    let remainder = total - exact.reduce((sum, item) => sum + item.floored, 0)
    const order = [...exact].sort((a, b) => b.frac - a.frac)
    for (const item of exact) buckets[item.key] = item.floored
    for (let i = 0; i < remainder && i < order.length; i += 1) {
      buckets[order[i]!.key] += 1
    }
  }

  return (Object.keys(CONTEXT_PART_LABELS) as ContextPartKey[]).map((key) => ({
    key,
    label: CONTEXT_PART_LABELS[key],
    tokens: buckets[key],
  }))
}
