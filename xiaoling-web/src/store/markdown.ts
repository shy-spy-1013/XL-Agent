
export type BlockKind = 'paragraph' | 'code' | 'table' | 'list' | 'heading' | 'blockquote' | 'hr'

export interface MarkdownBlock {
  kind: BlockKind
  content: string
  /** 代码栅栏的语言标记（```ts → 'ts'）；非代码块为 undefined。 */
  lang?: string
  /** 列表块是否有序（`1.`）；非列表为 undefined。 */
  ordered?: boolean
  /** 标题级别（1..6）；非标题为 undefined。 */
  level?: 1 | 2 | 3 | 4 | 5 | 6
}

const FENCE = /^\s{0,3}```([^\s`]*)\s*$/
const TABLE_ROW = /^\s{0,3}\|/
const HR = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/
const BLOCKQUOTE = /^\s{0,3}>\s?(.*)$/
const LIST_ITEM = /^\s{0,3}([-*+]|\d+[.)])\s+/

/** 空文本 → 零块（不是一块空段落，否则 DOM 里会多一个空节点）。 */
export function splitMarkdownBlocks(text: string): MarkdownBlock[] {
  if (text.length === 0) return []
  const lines = text.split('\n')
  const blocks: MarkdownBlock[] = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    const fence = FENCE.exec(line)
    if (fence !== null) {
      // 代码栅栏优先：未闭合也照样收到文末（startIndex 指向下一行）。
      const lang = fence[1] ?? ''
      const start = index + 1
      let end = start
      while (end < lines.length && FENCE.exec(lines[end] ?? '') === null) end += 1
      blocks.push({
        kind: 'code',
        content: lines.slice(start, end).join('\n'),
        ...(lang.length === 0 ? {} : { lang }),
      })
      index = end < lines.length ? end + 1 : lines.length
      continue
    }
    if (TABLE_ROW.test(line)) {
      const start = index
      while (index < lines.length && TABLE_ROW.test(lines[index] ?? '')) index += 1
      blocks.push({ kind: 'table', content: lines.slice(start, index).join('\n') })
      continue
    }
    if (HR.test(line)) {
      blocks.push({ kind: 'hr', content: '' })
      index += 1
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      const level = Math.min(6, Math.max(1, (heading[1] ?? '#').length)) as 1 | 2 | 3 | 4 | 5 | 6
      blocks.push({ kind: 'heading', level, content: (heading[2] ?? '').trim() })
      index += 1
      continue
    }
    if (BLOCKQUOTE.test(line)) {
      const quoteLines: string[] = []
      while (index < lines.length) {
        const quoted = BLOCKQUOTE.exec(lines[index] ?? '')
        if (quoted === null) break
        quoteLines.push(quoted[1] ?? '')
        index += 1
      }
      blocks.push({ kind: 'blockquote', content: quoteLines.join('\n') })
      continue
    }
    if (LIST_ITEM.test(line)) {
      const start = index
      while (index < lines.length && LIST_ITEM.test(lines[index] ?? '')) index += 1
      const ordered = /^\s{0,3}\d/u.test(line)
      blocks.push({ kind: 'list', content: lines.slice(start, index).join('\n'), ordered })
      continue
    }
    if (line.trim().length === 0) {
      index += 1
      continue
    }
    const start = index
    while (index < lines.length) {
      const current = lines[index] ?? ''
      if (current.trim().length === 0) break
      if (FENCE.exec(current) !== null) break
      if (TABLE_ROW.test(current)) break
      if (HR.test(current)) break
      if (HEADING.exec(current) !== null) break
      if (BLOCKQUOTE.test(current)) break
      if (LIST_ITEM.test(current)) break
      index += 1
    }
    blocks.push({ kind: 'paragraph', content: lines.slice(start, index).join('\n') })
  }
  return blocks
}

/** 列表块 → 有序标记与条目文本（去掉行首 marker；不做嵌套 / 任务框语义）。 */
export function listItemsOf(content: string): { ordered: boolean; items: string[] } {
  const lines = content.split('\n').filter((line) => line.trim().length > 0)
  const items = lines.map((line) => line.replace(LIST_ITEM, '').trim())
  return {
    ordered: lines.length > 0 && /^\s{0,3}\d/u.test(lines[0] ?? ''),
    items,
  }
}

/** 表格行 → 单元格（去掉行首行尾的 `|`；分隔行 `| --- |` 由调用方过滤）。 */
export function tableCells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/u, '')
    .replace(/\|$/u, '')
    .split('|')
    .map((cell) => cell.trim())
}

/** Markdown 表格的对齐分隔行（`| --- | :--: |`）：只用于排版，不渲染成数据行。 */
export function isTableSeparator(row: string): boolean {
  const cells = tableCells(row)
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/u.test(cell))
}

/**
 * 行内基础格式（D1）：`` `code` ``、`[label](http…)`、裸 http(s) URL、`**strong**`、`*em*` / `_em_`。
 *
 * 只做「看得懂」所需的最小集合：不解析 HTML、不递归嵌套、不可信链接只接受 http(s)；
 * 标识符里的下划线（如 `web_search`、`foo_bar`）与裸 URL 中的下划线不被误解析为斜体。
 * 解析失败不抛错：整段按文本返回。
 */
export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'em'; text: string }
  | { kind: 'link'; text: string; href: string }

const INLINE = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)|\*\*([^*\n]+)\*\*|(?<!\*)\*(?!\s)([^*\n]*?[^\s*]|[^\s*])\*(?!\*)|(?<![A-Za-z0-9_])_(?!\s)([^_\n]*?[^\s_]|[^\s_])_(?![A-Za-z0-9_])/gu
const TRAILING_PUNCTUATION = /[.,;:!?，。；：！？、]+$/u

export function parseInline(text: string): InlineToken[] {
  if (text.length === 0) return []
  const tokens: InlineToken[] = []
  let cursor = 0
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0
    if (index > cursor) tokens.push({ kind: 'text', text: text.slice(cursor, index) })
    const [full, code, label, href, bare, strong, emStar, emUnderscore] = match
    if (code !== undefined) {
      tokens.push({ kind: 'code', text: code })
    } else if (label !== undefined && href !== undefined) {
      tokens.push({ kind: 'link', text: label, href })
    } else if (bare !== undefined) {
      const trimmed = bare.replace(TRAILING_PUNCTUATION, '')
      const trailing = bare.slice(trimmed.length)
      tokens.push({ kind: 'link', text: trimmed, href: trimmed })
      if (trailing.length > 0) tokens.push({ kind: 'text', text: trailing })
    } else if (strong !== undefined) {
      tokens.push({ kind: 'strong', text: strong })
    } else if (emStar !== undefined) {
      tokens.push({ kind: 'em', text: emStar })
    } else if (emUnderscore !== undefined) {
      tokens.push({ kind: 'em', text: emUnderscore })
    } else {
      tokens.push({ kind: 'text', text: full })
    }
    cursor = index + full.length
  }
  if (cursor < text.length) tokens.push({ kind: 'text', text: text.slice(cursor) })
  return tokens
}
