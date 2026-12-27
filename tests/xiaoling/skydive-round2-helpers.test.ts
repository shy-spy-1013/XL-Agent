import { expect, it } from 'vitest'
import { formatQuotePreview, findTaskSourceSeq } from '../../xiaoling-web/src/ui/message-threading.ts'
import { isMarkdownTable, markdownTableToHtml, markdownToCleanPlainText } from '../../xiaoling-web/src/ui/clipboard.ts'
import { splitMarkdownBlocks } from '../../xiaoling-web/src/store/markdown.ts'

const table = '| **路线** | 天数 |\n| :--- | ---: |\n| 西湖 | 2 |'

it('引用去除标题、引用、链接、粗斜体与表格排版', () => {
  expect(formatQuotePreview('# **计划**\n> *参考* [手册](https://example.org) _说明_ `v2`\n' + table))
    .toBe('计划 参考 手册 说明 v2 路线 · 天数 西湖 · 2')
  expect(formatQuotePreview('| a | b |')).toBe('a · b')
  expect(formatQuotePreview('report_new_id')).toBe('report_new_id')
})

it('纯文本保留单元格边界，不把代码与孤立管道当作表格', () => {
  expect(markdownToCleanPlainText('## 出行\n' + table)).toBe('出行\n路线\t天数\n西湖\t2')
  expect(splitMarkdownBlocks(table).some(isMarkdownTable)).toBe(true)
  for (const text of ['| 条件 |','```\n' + table + '\n```']) expect(splitMarkdownBlocks(text).some(isMarkdownTable)).toBe(false)
})

it('富文本只生成固定标签，表格内外均转义且无外链', () => {
  const html = markdownTableToHtml('<script>alert(1)</script>\n' + table + '\n| <img onerror="x"> | &\' |\n[详情](https://example.org)')
  expect(html).toContain('<table><thead><tr><th>路线</th>')
  expect(html).toContain('&lt;img onerror=&quot;x&quot;&gt;')
  expect(html).toContain('&amp;&#39;')
  expect(html).toContain('&lt;script&gt;')
  expect(html).not.toMatch(/<img|<script|https:/u)
})

it('先定位发起轮，再用派发前原话、任务结果、请求前缀，忽略系统事件', () => {
  const task = { id: 'job', sourceTurn: 1, prompt: '整理报价' }
  const messages = [
    { key: 'a', role: 'user', status: 'settled', seq: 3, text: '整理报价并比较', turn: 1 },
    { key: 'b', role: 'user', status: 'settled', seq: 6, text: '别的事' },
    { key: 'c', role: 'user', status: 'settled', seq: 7, text: '整理报价', sourceKind: 'scheduled-trigger' },
    { key: 'd', role: 'user', status: 'settled', seq: 10, text: '插话' },
  ] as const
  const dispatch = { taskId: 'job', title: '报价', kind: 'dispatched', seq: 8, turn: 2, createdAt: 1 } as const
  const result = { ...dispatch, kind: 'result', seq: 12 } as const
  const chat = { messages: [...messages], backgroundTaskNotices: [dispatch, result] }
  expect(findTaskSourceSeq(task, chat)).toBe(3)
  const legacy = { ...task, sourceTurn: null }
  expect(findTaskSourceSeq(legacy, chat)).toBe(6)
  expect(findTaskSourceSeq(legacy, { ...chat, backgroundTaskNotices: [result] })).toBe(12)
  expect(findTaskSourceSeq(legacy, { ...chat, backgroundTaskNotices: [] })).toBe(3)
  expect(findTaskSourceSeq(legacy, { messages: [], backgroundTaskNotices: [] })).toBeUndefined()
})
