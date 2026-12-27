import { isTableSeparator, parseInline, splitMarkdownBlocks, tableCells, type MarkdownBlock } from '../store/markdown.ts'

/**
 * 复制到剪贴板：优先 `navigator.clipboard`，无权限 / 非安全上下文退回 `execCommand`。
 *
 * 不抛错、不谎报成功：两个通道都失败时返回 false，由调用方显示真实提示。
 * 这里是 UI 辅助，不决定「复制什么」——消息正文 / 代码块内容由调用方给原始文本。
 */
export async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard !== undefined) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 继续走降级通道（部分浏览器在非聚焦文档 / 无权限时拒绝）。
    }
  }
  if (typeof document === 'undefined' || typeof document.execCommand !== 'function') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.setAttribute('readonly', '')
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export function isMarkdownTable(block: MarkdownBlock): boolean {
  if (block.kind !== 'table') return false
  const lines = block.content.split('\n', 2)
  return !!lines[1] && isTableSeparator(lines[1]) && tableCells(lines[0]!).length === tableCells(lines[1]).length
}

function inlineText(text: string): string {
  return parseInline(text).map(token => token.kind === 'code' ? token.text
    : token.text.replace(/__([^_\n]+)__/gu, '$1').replace(/!?\[([^\]\n]+)\]\([^()\n]+\)/gu, '$1')).join('')
}

function rows(content: string): string[][] {
  return content.split('\n').filter(line => !isTableSeparator(line)).map(line => tableCells(line).map(inlineText))
}

export function markdownToCleanPlainText(text: string, separator = '\t'): string {
  return splitMarkdownBlocks(text).map(block => {
    if (block.kind === 'code') return block.content
    if (block.kind === 'table') return rows(block.content).map(row => row.join(separator)).join('\n')
    return inlineText(block.content)
  }).filter(Boolean).join('\n')
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;')
}

export function markdownTableToHtml(text: string): string {
  return splitMarkdownBlocks(text).map(block => {
    if (isMarkdownTable(block)) {
      const [header, ...body] = rows(block.content)
      const row = (cells: string[], tag: 'th' | 'td') => '<tr>' + cells.map(cell =>
        '<' + tag + '>' + escapeHtml(cell) + '</' + tag + '>').join('') + '</tr>'
      return '<table><thead>' + row(header!, 'th') + '</thead><tbody>' +
        body.map(cells => row(cells, 'td')).join('') + '</tbody></table>'
    }
    if (block.kind === 'code') return '<pre>' + escapeHtml(block.content) + '</pre>'
    if (block.kind === 'hr') return '<hr>'
    return '<p>' + escapeHtml(inlineText(block.content)).replaceAll('\n', '<br>') + '</p>'
  }).join('')
}

export async function copyRichText(text: string): Promise<boolean> {
  if (typeof ClipboardItem !== 'undefined' && /[|#>*_`\[]/u.test(text)) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([markdownTableToHtml(text)], { type: 'text/html' }),
      })])
      return true
    } catch {
      // 浏览器拒绝多格式写入时继续尝试原文复制。
    }
  }
  return copyText(text)
}
