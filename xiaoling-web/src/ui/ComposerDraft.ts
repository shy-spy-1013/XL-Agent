import { useSyncExternalStore } from 'react'
import type { KnowledgeRef } from '@personal/event-bus/vault-contract'
import { composerSessionTopic } from './ComposerRuntime.ts'


export const DRAFT_KEY_PREFIX = 'draft:'

/** 网页通道的默认会话 id（T01 的会话列表里它叫 `web-default`，是既有网页历史会话）。 */
export const WEB_DEFAULT_SESSION_ID = 'web-default'

/**
 * 单条草稿文本上限。
 *
 * 超过就不写（提示「草稿过长，未保存」）：sessionStorage 配额有限，写失败会抛；
 * 与其静默截断用户的话，不如明确不保存。
 */
export const MAX_DRAFT_TEXT_CHARS = 20_000

/** 草稿里的附件引用（**只有 id 与展示元信息**，没有字节）。 */
export interface DraftAttachmentRef {
  attachmentId: string
  name?: string
  width: number
  height: number
}

export interface ComposerDraft {
  text: string
  attachments: DraftAttachmentRef[]
  /**
   * K1：结构化知识库引用芯片（`KnowledgeRef`）。
   * 旧纯文本草稿没有这个字段，读取时按「没有芯片」兼容；写入时只带契约字段。
   */
  knowledgeRefs?: KnowledgeRef[]
}

/** 存储抽象（测试注入内存实现；浏览器用 sessionStorage）。 */
export interface DraftStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export type DraftPersistReason = 'secret' | 'too-long' | 'unavailable'

export type DraftPersistResult =
  | { saved: true }
  | { saved: false; reason: DraftPersistReason }

export function draftStorageKey(sessionId: string): string {
  return `${DRAFT_KEY_PREFIX}${sessionId}`
}

/** 浏览器 sessionStorage；不可用（SSR / 隐私模式抛错）时返回 undefined，调用方按「不保存」处理。 */
function defaultStorage(): DraftStorage | undefined {
  try {
    if (typeof window === 'undefined' || window.sessionStorage === undefined) return undefined
    return window.sessionStorage
  } catch {
    return undefined
  }
}

/**
 * 解析一条草稿。
 *
 * 坏数据一律当作「没有草稿」：sessionStorage 是用户可改的本地存储，
 * 不能让它把非法形状灌进输入框（例如非字符串 text、负尺寸附件）。
 */
export function parseComposerDraft(raw: string | null): ComposerDraft | null {
  if (raw === null || raw.length === 0) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  const text = record.text
  if (typeof text !== 'string' || text.length > MAX_DRAFT_TEXT_CHARS) return null
  const rawAttachments = record.attachments
  const attachments: DraftAttachmentRef[] = []
  if (rawAttachments !== undefined) {
    if (!Array.isArray(rawAttachments)) return null
    for (const entry of rawAttachments) {
      const ref = parseDraftAttachment(entry)
      if (ref === undefined) return null
      attachments.push(ref)
    }
  }
  const knowledgeRefs = parseDraftKnowledgeRefs(record.knowledgeRefs)
  if (knowledgeRefs === undefined) return null
  if (text.length === 0 && attachments.length === 0 && knowledgeRefs.length === 0) return null
  // 防御性：历史版本/人工写入的草稿里若含秘密，读到也不恢复（并且下面会清掉它）。
  if (containsSecretLikeText(text)) return null
  return { text, attachments, ...(knowledgeRefs.length === 0 ? {} : { knowledgeRefs }) }
}

function parseDraftAttachment(value: unknown): DraftAttachmentRef | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  const attachmentId = record.attachmentId
  if (typeof attachmentId !== 'string' || attachmentId.length === 0) return undefined
  const width = record.width
  const height = record.height
  if (!isPositiveInteger(width) || !isPositiveInteger(height)) return undefined
  const name = record.name
  if (name !== undefined && typeof name !== 'string') return undefined
  return { attachmentId, width, height, ...(name === undefined ? {} : { name }) }
}

/** 草稿里的知识库引用（形状按冻结契约 `KnowledgeRef`；任何一项不合法就整条拒收）。 */
function parseDraftKnowledgeRefs(value: unknown): KnowledgeRef[] | undefined {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 8) return undefined
  const refs: KnowledgeRef[] = []
  for (const entry of value) {
    const ref = parseDraftKnowledgeRef(entry)
    if (ref === undefined) return undefined
    refs.push(ref)
  }
  return refs
}

function parseDraftKnowledgeRef(value: unknown): KnowledgeRef | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const displayTitle = record.displayTitle
  if (typeof displayTitle !== 'string' || displayTitle.trim().length === 0) return undefined
  if (typeof record.sourceRef !== 'object' || record.sourceRef === null || Array.isArray(record.sourceRef)) return undefined
  const source = record.sourceRef as Record<string, unknown>
  if (source.sourceRefVersion !== 1) return undefined
  for (const key of ['vaultId', 'relPath', 'title', 'sha256', 'snippet'] as const) {
    if (typeof source[key] !== 'string') return undefined
  }
  if (source.chunkId !== null && typeof source.chunkId !== 'string') return undefined
  if (!isStringArray(source.headingPath)) return undefined
  for (const key of ['lineStart', 'lineEnd', 'mtimeMs'] as const) {
    if (!isPositiveInteger(source[key]) && !(key === 'mtimeMs' && isNonNegativeNumber(source[key]))) return undefined
  }
  let selectedRange: { lineStart: number; lineEnd: number } | undefined
  if (record.selectedRange !== undefined) {
    const range = record.selectedRange
    if (typeof range !== 'object' || range === null || Array.isArray(range)) return undefined
    const rangeRecord = range as Record<string, unknown>
    if (!isPositiveInteger(rangeRecord.lineStart) || !isPositiveInteger(rangeRecord.lineEnd)) return undefined
    if (rangeRecord.lineEnd < rangeRecord.lineStart) return undefined
    selectedRange = { lineStart: rangeRecord.lineStart, lineEnd: rangeRecord.lineEnd }
  }
  return {
    sourceRef: {
      sourceRefVersion: 1,
      vaultId: source.vaultId as string,
      relPath: source.relPath as string,
      chunkId: source.chunkId as string | null,
      title: source.title as string,
      headingPath: source.headingPath as string[],
      lineStart: source.lineStart as number,
      lineEnd: source.lineEnd as number,
      mtimeMs: source.mtimeMs as number,
      sha256: source.sha256 as string,
      snippet: source.snippet as string,
    },
    displayTitle,
    ...(selectedRange === undefined ? {} : { selectedRange }),
  }
}

function isStringArray(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false
  return value.every((item) => typeof item === 'string')
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function readComposerDraft(sessionId: string, storage: DraftStorage | undefined = defaultStorage()): ComposerDraft | null {
  if (storage === undefined) return null
  try {
    return parseComposerDraft(storage.getItem(draftStorageKey(sessionId)))
  } catch {
    return null
  }
}

/**
 * 写入（或清除）一条草稿。
 *
 * 空草稿 = 删除 key（不留下 `{"text":""}` 这种噪音）；命中秘密 = 删除 key 并如实返回原因，
 * 由输入器在界面上提示「秘密不进草稿」，而不是假装保存成功。
 */
export function writeComposerDraft(
  sessionId: string,
  draft: ComposerDraft,
  storage: DraftStorage | undefined = defaultStorage(),
): DraftPersistResult {
  if (storage === undefined) return { saved: false, reason: 'unavailable' }
  const key = draftStorageKey(sessionId)
  const knowledgeRefs = draft.knowledgeRefs ?? []
  const empty = draft.text.length === 0 && draft.attachments.length === 0 && knowledgeRefs.length === 0
  try {
    if (empty) {
      storage.removeItem(key)
      return { saved: true }
    }
    if (containsSecretLikeText(draft.text)) {
      storage.removeItem(key)
      return { saved: false, reason: 'secret' }
    }
    if (draft.text.length > MAX_DRAFT_TEXT_CHARS) {
      storage.removeItem(key)
      return { saved: false, reason: 'too-long' }
    }
    storage.setItem(key, JSON.stringify({
      text: draft.text,
      attachments: draft.attachments.map((ref) => ({
        attachmentId: ref.attachmentId,
        width: ref.width,
        height: ref.height,
        ...(ref.name === undefined ? {} : { name: ref.name }),
      })),
      ...(knowledgeRefs.length === 0 ? {} : { knowledgeRefs }),
    }))
    return { saved: true }
  } catch {
    // 配额满 / 存储被禁用：退化为「不保存」，不打断输入。
    try {
      storage.removeItem(key)
    } catch {
      // 连删除都失败：只能不保存。
    }
    return { saved: false, reason: 'unavailable' }
  }
}

export function clearComposerDraft(sessionId: string, storage: DraftStorage | undefined = defaultStorage()): void {
  if (storage === undefined) return
  try {
    storage.removeItem(draftStorageKey(sessionId))
  } catch {
    // 清不掉不影响发送：发送成功后的内存态已经清空。
  }
}

/** 草稿提示文案（秘密 / 过长 / 存储不可用三种原因，口径统一在一处）。 */export function draftPersistHint(reason: DraftPersistReason): string {
  switch (reason) {
    case 'secret':
      return '输入里像是密钥或口令：这段草稿不会保存在浏览器里（刷新后不恢复），也不会进日志。'
    case 'too-long':
      return `草稿超过 ${MAX_DRAFT_TEXT_CHARS} 字：这次没有保存，刷新后不恢复。`
    case 'unavailable':
      return '浏览器存储不可用：草稿只在当前页面有效，刷新后不恢复。'
  }
}

/**
 * 疑似秘密检测（**只用于决定「不落盘」**，不做打码/改写，也绝不回显命中片段）。
 *
 * 覆盖两类最容易误存的秘密：
 * 1. 已知前缀的凭证（私钥块、`sk-`、GitHub token、AWS access key、JWT、Authorization 头）；
 * 2. 「关键词 + 值」形态（`password=…` / `密码：…` / `token …`）。
 *
 * 取向是**宁可误判也不落盘**：误判的代价是草稿不恢复，漏判的代价是密钥留在浏览器存储里。
 */
export function containsSecretLikeText(text: string): boolean {
  if (text.length === 0) return false
  return SECRET_PATTERNS.some((pattern) => pattern.test(text))
}

const SECRET_PATTERNS: readonly RegExp[] = [
  // PEM 私钥块
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/u,
  // OpenAI / Anthropic 风格 sk-…（含 sk-proj-/sk-ant-）
  /\bsk-[A-Za-z0-9_-]{16,}/u,
  // GitHub token
  /\bgh[pousr]_[A-Za-z0-9]{20,}/u,
  // AWS access key id
  /\bAKIA[0-9A-Z]{16}\b/u,
  // JWT（三段式，header 以 eyJ 开头）
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/u,
  // 显式 Bearer 凭证
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/u,
  // 英文关键词 + 显式分隔符 + 值（要求 `:`/`=`，避免「token 是什么」这类正常讨论被误伤）
  /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret)\s*[:=：＝]\s*\S{6,}/iu,
  // 中文关键词 + 「是/为/：/=」 + 值（中文口语几乎不写等号，所以把「是/为」算作分隔）
  /(?:密码|口令|密钥|令牌|私钥)\s*(?:[:=：＝]|是|为)\s*\S{6,}/u,
  // 长得像摘要/密钥的长 hex 串
  /\b[Aa-f0-9]{64,}\b/u,
]

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

// ── 当前会话标识（草稿 key 的唯一来源） ────────────────────────────────────

/**
 * 会话标识来源：默认取客户端主题（`session:<id>`）；T01 的 session-store 落地后，
 * 装配层用 `setComposerSessionIdSource({ get, subscribe })` 换成权威来源即可，
 * 输入器代码不用改。
 */
export interface ComposerSessionIdSource {
  get(): string | undefined
  /** 可选：会话切换时通知输入器重新载入草稿（不提供则随其它状态变化重渲染）。 */
  subscribe?(listener: () => void): () => void
}

let sessionIdSource: ComposerSessionIdSource | undefined
const listeners = new Set<() => void>()

export function setComposerSessionIdSource(source: ComposerSessionIdSource | undefined): void {
  sessionIdSource = source
  for (const listener of listeners) listener()
}

/** `session:<id>` → `<id>`；没有前缀就原样用（主题形状变了也不崩）。 */
export function sessionIdFromTopic(topic: string | undefined): string | undefined {
  if (topic === undefined) return undefined
  const id = topic.startsWith('session:') ? topic.slice('session:'.length) : topic
  return id.length === 0 ? undefined : id
}

/** 当前会话 id（草稿隔离的唯一依据）。 */
export function composerSessionId(): string {
  const fromSource = sessionIdSource?.get()
  if (fromSource !== undefined && fromSource.length > 0) return fromSource
  return sessionIdFromTopic(composerSessionTopic()) ?? WEB_DEFAULT_SESSION_ID
}

/**
 * 「连上之前先写好」的草稿迁移判定。
 *
 * 未连接时还没有权威会话 id，草稿先落在占位 key（`web-default`）；连上后主题暴露真实 id。
 * 如果真实会话还没有自己的草稿，就把占位草稿**搬**过去——否则用户按提示「先写好，连上再发」
 * 时，第一帧连接成功就会把刚写的字清掉。真实会话已有草稿时以它的为准（那是会话切换，不是首连）。
 */
export function shouldCarryProvisionalDraft(input: {
  previousSessionId: string
  nextSessionId: string
  storedNext: ComposerDraft | null
  current: ComposerDraft
}): boolean {
  if (input.previousSessionId !== WEB_DEFAULT_SESSION_ID) return false
  if (input.nextSessionId === WEB_DEFAULT_SESSION_ID) return false
  if (input.storedNext !== null) return false
  return input.current.text.length > 0 || input.current.attachments.length > 0 || (input.current.knowledgeRefs?.length ?? 0) > 0
}

function subscribe(listener: () => void): () => void {  listeners.add(listener)
  const unsubscribeSource = sessionIdSource?.subscribe?.(listener)
  return () => {
    listeners.delete(listener)
    unsubscribeSource?.()
  }
}

/**
 * React 读取当前会话 id。
 *
 * 为什么是 `useSyncExternalStore` 而不是普通 state：会话切换是**外部**事实（T01 的 store / 主题），
 * 组件不该拥有它。没有注入来源时退化为「每次渲染取一次」，切换由 chat-store 的重渲染带去。
 */
export function useComposerSessionId(): string {
  return useSyncExternalStore(subscribe, composerSessionId, () => WEB_DEFAULT_SESSION_ID)
}
