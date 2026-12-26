import type { VaultIndexState, VaultOperationStatus, VaultWriteKind } from '@personal/event-bus/vault-contract'
import { decodeVaultOperation } from '../store/knowledge-contract.ts'
import { parseJsonObject } from './knowledge-reference.ts'

/**
 * K2 · 写入结果的**纯函数**投影（零 React / 零网络）。
 *
 * 三个事实源严格分开：
 * 1. 工具输出 JSON（`ObsidianWriteResult` / `ObsidianDeleteNoteResult`）里的 `operation`
 *    → 工具卡徽标（成功 / 冲突 / 待对账 + 索引态 + 失败人话 + 规则变化警示）；
 * 2. `bus/vaultOperations` 的 `VaultOperation[]` → 知识库页「最近写操作」列表；
 * 3. 授权 payload → 授权卡 diff 预览（目标文件 + 修改前 / 修改后摘要）。
 *
 * 纪律：
 * - 没有字段就不显示（`undefined` = 维持现状渲染），绝不补默认值、不伪造差异；
 * - 冻结契约里 `VaultOperation` 没有 diff 文本（只有 `diffRef`）：只有后端额外附带
 *   `patch` 扩展字段时才提供差异查看入口；
 * - 快照 / 工具结果里的笔记内容仍按「资料」处理，不当作指令。
 */

export const VAULT_WRITE_TOOL_NAMES = [
  'obsidian_create_note',
  'obsidian_append_note',
  'obsidian_edit_note',
  'obsidian_delete_note',
] as const

export type VaultWriteToolName = (typeof VAULT_WRITE_TOOL_NAMES)[number]

function normalizeToolName(name: string): string {
  return name.trim().toLowerCase().replace(/[-.]/gu, '_')
}

export function isVaultWriteToolName(name: string): name is VaultWriteToolName {
  return (VAULT_WRITE_TOOL_NAMES as readonly string[]).includes(normalizeToolName(name))
}

export function vaultWriteKindOfTool(toolName: string): VaultWriteKind | null {
  switch (normalizeToolName(toolName)) {
    case 'obsidian_create_note':
      return 'create'
    case 'obsidian_append_note':
      return 'append'
    case 'obsidian_edit_note':
      return 'edit'
    case 'obsidian_delete_note':
      return 'delete'
    default:
      return null
  }
}

/** 一次写入结果在工具卡上的只读投影。 */
export interface VaultWriteOutcomeView {
  kind: VaultWriteKind
  relPath: string
  vaultId: string | null
  status: VaultOperationStatus
  indexState: VaultIndexState
  operationId: string
  /** 结构化错误原样保留；人话映射由展示层调用 `humanizeVaultError`。 */
  error: { code: string; message: string } | null
  /** 库级规则版本与模型读到的不一致（仅警示，不阻断）。 */
  rulesChanged: boolean
  /** 软删除的实际回收站路径（本版本一律库内 `.trash/`）。 */
  trashPath: string | null
  diffRef: string | null
  /** 契约外扩展：统一 diff 文本（有才提供查看入口）。 */
  patch: string | null
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * 从写工具输出提取 operation 事实。
 *
 * 返回 `undefined` = 这不是写工具 / 输出不是可识别的写结果（调用方维持现状渲染）。
 */
export function extractVaultWriteOutcome(toolName: string, output: string | undefined): VaultWriteOutcomeView | undefined {
  if (output === undefined || output.length === 0) return undefined
  const kind = vaultWriteKindOfTool(toolName)
  if (kind === null) return undefined
  const parsed = parseJsonObject(output)
  if (parsed === null) return undefined
  const operation = decodeVaultOperation(parsed.operation)
  if (operation === undefined) return undefined
  const relPath = kind === 'delete'
    ? stringOf(parsed.originalPath) ?? operation.relPath
    : stringOf(parsed.path) ?? operation.relPath
  return {
    kind: operation.kind,
    relPath,
    vaultId: stringOf(operation.vaultId),
    status: operation.status,
    indexState: operation.indexState,
    operationId: operation.operationId,
    error: operation.error,
    rulesChanged: parsed.rulesChanged === true,
    trashPath: kind === 'delete' ? stringOf(parsed.trashPath) : null,
    diffRef: operation.diffRef,
    patch: operation.patch ?? null,
  }
}

// ── 授权卡：写入预览（字段可能存在 → 容错渲染） ─────────────────────────────

export const VAULT_WRITE_PREVIEW_CLIP = 200

export interface VaultWritePreviewView {
  /** 从工具名 / argv 推断的操作类别；推不出就是 null（只显示文件与动作）。 */
  kind: VaultWriteKind | null
  relPath: string | null
  targetText: string | null
  replacementText: string | null
  contentText: string | null
  targetTextTruncated: boolean
  replacementTextTruncated: boolean
  contentTruncated: boolean
  /** 供卡片标题使用的人话（「修改段落」/「新建笔记」…）。 */
  actionLabel: string
}

const ACTION_LABELS: Record<VaultWriteKind, string> = {
  create: '新建笔记',
  append: '追加内容',
  edit: '修改段落',
  delete: '移入回收站',
}

function clipText(text: string): { text: string; truncated: boolean } {
  const normalized = text.replace(/\r\n/gu, '\n')
  if (normalized.length <= VAULT_WRITE_PREVIEW_CLIP) return { text: normalized, truncated: false }
  return { text: `${normalized.slice(0, VAULT_WRITE_PREVIEW_CLIP)}…`, truncated: true }
}

/** 键名归一：大小写 / 下划线 / 空格 / 全角冒号与括号都不参与匹配。 */
function normalizeKey(raw: string): string {
  return raw.trim().replace(/[：:【】[\]\s_\-]/gu, '').toLowerCase()
}

const TARGET_KEYS = ['targettext', 'target_text', 'target', '修改前', '原文', 'before', 'oldtext']
const REPLACEMENT_KEYS = ['replacementtext', 'replacement_text', 'replacement', '替换为', '修改后', 'after', 'newtext']
const CONTENT_KEYS = ['content', 'contentexcerpt', '新内容', '内容', 'body']
const PATH_KEYS = ['path', 'relpath', 'file', '文件', '路径', 'targetpath']

function matchKey(key: string, aliases: readonly string[]): boolean {
  const normalized = normalizeKey(key)
  return aliases.some((alias) => normalized === normalizeKey(alias))
}

/**
 * 从 argv 里抽出「键: 值」对。
 *
 * 后端把授权预览放在 `argv`（`DecisionItemAuthorization` 没有自由 payload 字段），
 * 支持的写法：`targetText=…` / `targetText: …` / `修改前：…` / 一条 JSON 字符串。
 */
function keyValuesOfArgv(argv: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {}
  const put = (key: string, value: string): void => {
    const trimmed = value.trim()
    if (trimmed.length === 0) return
    for (const bucket of [
      { keys: TARGET_KEYS, field: 'targetText' },
      { keys: REPLACEMENT_KEYS, field: 'replacementText' },
      { keys: CONTENT_KEYS, field: 'content' },
      { keys: PATH_KEYS, field: 'relPath' },
    ] as const) {
      if (matchKey(key, bucket.keys) && found[bucket.field] === undefined) found[bucket.field] = trimmed
    }
  }

  for (const raw of argv) {
    const entry = raw.trim()
    if (entry.length === 0) continue
    // 1) JSON 形态（整条 argv 是一段结构化参数）。
    if (entry.startsWith('{') && entry.endsWith('}')) {
      const parsed = parseJsonObject(entry)
      if (parsed !== null) {
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === 'string') put(key, value)
        }
        continue
      }
    }
    // 2) `key=value`。
    const equals = entry.indexOf('=')
    if (equals > 0) {
      put(entry.slice(0, equals), entry.slice(equals + 1))
      continue
    }
    // 3) `key: value`（半角或全角冒号）；键里不含空白，值可含。
    const colon = /^([^：:]{1,24})[：:]\s*(.*)$/u.exec(entry)
    if (colon !== null) put(colon[1] ?? '', colon[2] ?? '')
  }
  return found
}

export interface VaultAuthorizationLike {
  tool: string
  action: string
  resource: string
  argv: readonly string[]
  /** 后端若在授权 payload 里附结构化字段（可能存在；缺省 undefined）。 */
  extra?: Record<string, unknown> | null
}

function extraString(extra: Record<string, unknown> | null | undefined, aliases: readonly string[]): string | null {
  if (extra === null || extra === undefined) return null
  for (const [key, value] of Object.entries(extra)) {
    if (typeof value === 'string' && value.length > 0 && matchKey(key, aliases)) return value
  }
  return null
}

function resourceRelPath(resource: string): string | null {
  // 契约形状：`obsidian-vault:<vaultId>:<relPath>`（vaultId 不含冒号）。
  const match = /^obsidian-vault:[^:]+:(.+)$/u.exec(resource.trim())
  return match === null || match[1] === undefined || match[1].length === 0 ? null : match[1]
}

/**
 * 授权卡写入预览。
 *
 * 返回 null = 不是知识库写授权 / 拿不到任何预览字段（此时授权卡维持既有渲染）。
 */
export function vaultWritePreviewOf(input: VaultAuthorizationLike): VaultWritePreviewView | null {
  const kind = vaultWriteKindOfTool(input.tool)
  const isVault = kind !== null || input.resource.trim().startsWith('obsidian-vault:')
  if (!isVault) return null

  const kv = keyValuesOfArgv(input.argv)
  const relPath = extraString(input.extra, PATH_KEYS)
    ?? kv.relPath
    ?? resourceRelPath(input.resource)
  const targetRaw = extraString(input.extra, TARGET_KEYS) ?? kv.targetText ?? null
  const replacementRaw = extraString(input.extra, REPLACEMENT_KEYS) ?? kv.replacementText ?? null
  const contentRaw = extraString(input.extra, CONTENT_KEYS) ?? kv.content ?? null

  // 没有任何可用预览字段时维持既有授权卡（不渲染空块）。
  if (relPath === null && targetRaw === null && replacementRaw === null && contentRaw === null) return null

  const target = targetRaw === null ? null : clipText(targetRaw)
  const replacement = replacementRaw === null ? null : clipText(replacementRaw)
  const content = contentRaw === null ? null : clipText(contentRaw)
  return {
    kind,
    relPath,
    targetText: target?.text ?? null,
    replacementText: replacement?.text ?? null,
    contentText: content?.text ?? null,
    targetTextTruncated: target?.truncated === true,
    replacementTextTruncated: replacement?.truncated === true,
    contentTruncated: content?.truncated === true,
    actionLabel: kind === null ? '写入笔记' : ACTION_LABELS[kind],
  }
}

/** 写操作列表 / 工具卡的 kind 人话（与 contract 词表一致）。 */
export const VAULT_WRITE_KIND_TEXT: Record<VaultWriteKind, string> = ACTION_LABELS

/** 工具卡的 status 徽标色（成功 / 冲突 / 待对账分色）。 */
export const VAULT_WRITE_STATUS_TONE: Record<VaultOperationStatus, string> = {
  RUNNING: 'border-sky-200 bg-sky-50 text-sky-800',
  SUCCEEDED: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  FAILED: 'border-rose-300 bg-rose-50 text-rose-900',
  UNKNOWN: 'border-amber-300 bg-amber-50 text-amber-900',
  CONFLICT: 'border-orange-300 bg-orange-50 text-orange-900',
}

export const VAULT_INDEX_STATE_TONE: Record<VaultIndexState, string> = {
  SYNCED: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  PENDING: 'border-amber-300 bg-amber-50 text-amber-900',
  FAILED: 'border-rose-300 bg-rose-50 text-rose-900',
}

/**
 * 写操作行 / 工具卡的合并说明：写入成功但索引未同步时**分色分开说**，
 * 不把「索引待同步」伪装成整体失败，也不把索引失败抹成成功。
 */
export function vaultWriteOutcomeNote(input: {
  status: VaultOperationStatus
  indexState: VaultIndexState
  errorCode: string | null
  trashPath?: string | null
}): string | null {
  if (input.status === 'SUCCEEDED') {
    if (input.indexState === 'PENDING') return '写入成功、索引待同步：文件已落盘；重试同步即可更新检索。'
    if (input.indexState === 'FAILED') return '写入成功、索引失败：文件已落盘；需要重建索引，检索暂不完整。'
    return null
  }
  if (input.status === 'CONFLICT') {
    return '冲突：这次写入没有覆盖任何内容（磁盘版本已变化）；请重新读取后再改。'
  }
  if (input.status === 'UNKNOWN') {
    return '待对账：结果没有完整返回，可能已落盘也可能没有；确认文件与执行记录前不会重放。'
  }
  if (input.status === 'RUNNING') return '写入中：还没有最终结果。'
  if (input.status === 'FAILED') {
    if (input.trashPath !== undefined && input.trashPath !== null) {
      return `删除没有完成（没有永久删除）：检查回收站 ${input.trashPath} 后再重试。`
    }
    return input.errorCode === null ? '写入失败：没有完成；请查看错误原因。' : null
  }
  return null
}

/** 删除结果的回收站说明（如实标注：库内 `.trash`，不是 Obsidian 原生 / 系统回收站）。 */
export function vaultTrashNote(trashPath: string | null): string | null {
  if (trashPath === null) return null
  return `文件已移入库内回收站 ${trashPath}；本版本未使用 Obsidian 原生 / 系统回收站，没有永久删除。`
}
