import { describe, expect, it } from 'vitest'
import {
  buildUploadedFilesContextBlock, collectSessionFileAttachments, countDocumentVisualUnits,
  extractUploadedFilesFromContent, stripUploadedFilesFromContent,
} from '../../packages/core-services/document-reader/src/context.ts'
import type { ParsedDocument } from '../../packages/core-services/document-reader/src/contract.ts'
import {
  formatTranscribedImageBlock, stripImageTranscriptionBlocks, VisionFallbackRegistry,
} from '../../packages/core-services/document-reader/src/vision-proxy.ts'

const archive: ParsedDocument = {
  schemaVersion: 2, attachmentId: 'fixture', name: '资料.zip', bytes: 200, kind: 'zip',
  unitCount: 4, unitLabel: '个文件', readableCount: 3, totalChars: 4, estimatedTokens: 40,
  noticeKind: null, truncated: false, truncationNotes: [], segments: [], parsedAt: 1,
  zipEntries: [
    { path: '正文.txt', name: '正文.txt', kind: 'text', bytes: 12, readable: true,
      truncationNote: '仅收录第一段', segments: [{ index: 1, label: '起始段', text: '本周议程', charCount: 4 }] },
    { path: '扫描.pdf', name: '扫描.pdf', kind: 'pdf', bytes: 44, readable: true,
      noticeKind: 'scanned-pdf', scannedPageCount: 2 },
    { path: '空白.docx', name: '空白.docx', kind: 'docx', bytes: 30, readable: true, noticeKind: 'empty-document' },
    { path: '未知.bin', name: '未知.bin', kind: 'unsupported', bytes: 1, readable: false, reason: '格式不可读' },
  ],
}

const text = (value: string) => ({ type: 'text', text: value })

describe('附件在用户输入、文件目录与图片转录间切换', () => {
  it.each([
    ['direct', '按页查看图片'], ['flash-proxy', '按页由 DeepSeek Flash 代看'], ['unavailable', '当前模型不支持识图'],
  ] as const)('刚好在两个预算内，内联可读子文件并按能力给出扫描页提示 · %s', (visionMode, note) => {
    const block = buildUploadedFilesContextBlock([archive], { visionMode, inlineTokenLimit: 40, inlineImageLimit: 2 })
    expect(countDocumentVisualUnits(archive)).toBe(2)
    expect(block).toContain('本周议程')
    expect(block).toContain('注：仅收录第一段')
    expect(block).toContain('该子文件未提取出文字内容')
    expect(block).toContain(note)
    expect(block).toContain('未知.bin')
    expect(block).not.toContain('子文件：未知.bin')
    expect(block.match(/#### 压缩包/gu)).toHaveLength(3)
  })

  it.each([[39, 2], [40, 1]])('预算不足只保留目录 · 文字 %i 图片 %i', (inlineTokenLimit, inlineImageLimit) => {
    const block = buildUploadedFilesContextBlock([archive], { inlineTokenLimit, inlineImageLimit })
    expect(block).toContain('压缩包目录')
    expect(block).toContain('正文.txt')
    expect(block).toContain('read_attachment')
    expect(block).not.toContain('本周议程')
    expect(block).not.toContain('#### 压缩包')
    expect(extractUploadedFilesFromContent([text('查看'), text(block)]).files)
      .toMatchObject([{ attachmentId: archive.attachmentId, readableCount: 3 }])
  })

  it('剥离上传和引用块后保留用户原话，首个用户文本即使形似附件也保留', () => {
    const block = buildUploadedFilesContextBlock([archive])
    const content = [text('请看'), text(block), text('<reply_quote_context>引用</reply_quote_context>'),
      { type: 'image' }, null, text('这一段')]
    expect(stripUploadedFilesFromContent(content)).toBe('请看\n这一段')
    expect(stripUploadedFilesFromContent([text(block)])).toBe(block)
    expect(stripUploadedFilesFromContent(undefined)).toBe('')
    expect(extractUploadedFilesFromContent([text(block)]).files).toEqual([])
  })

  it('同一编号只进入附件摘要一次，非用户事件不参与', () => {
    const event = (id: string, kind: string) => ({ type: 'user/message', data: { source: { kind },
      content: [text('文件'), text(buildUploadedFilesContextBlock([{ ...archive, attachmentId: id }]))] } })
    const files = collectSessionFileAttachments([event('a', 'user'), event('b', 'system'), event('a', 'user'),
      { ...event('c', 'user'), type: 'assistant/message' }, event('d', 'user')])
    expect(files.map(f => f.attachmentId)).toEqual(['a', 'd'])
  })

  it('清除多个独立转录块时保留中间文本，重复清除不丢字', () => {
    const a = formatTranscribedImageBlock('第一页', '图中文字一')
    const b = formatTranscribedImageBlock('第二页', '图中文字二')
    const cleaned = stripImageTranscriptionBlocks('开头' + a + '中间' + b + '结尾')
    expect(cleaned).toBe('开头中间结尾')
    expect(stripImageTranscriptionBlocks(cleaned)).toBe(cleaned)
  })

  it('清空识图记录后不消费旧请求，新请求在相同步骤可重新尝试一次', () => {
    const registry = new VisionFallbackRegistry()
    const retry = (sessionId: string) => registry.consumeVisionRetry({
      sessionId, turn: 1, step: 1, failure: { code: 'UNSUPPORTED_CONTENT', message: 'image' },
    }).shouldRetry
    registry.recordImageDispatch('a', 'test', 'vision', 2)
    registry.recordImageDispatch('b', 'test', 'vision', 1)
    expect(retry('a')).toBe(true)
    registry.recordImageDispatch('a', 'test', 'vision', 1)
    expect(retry('a')).toBe(false)
    expect(registry.listConfirmedNoVisionModels()).toHaveLength(1)
    registry.clear()
    expect(registry.listConfirmedNoVisionModels()).toEqual([])
    expect(retry('b')).toBe(false)
    expect(retry('a')).toBe(false)
    registry.recordImageDispatch('a', 'test', 'vision', 1)
    expect(retry('a')).toBe(true)
  })
})
