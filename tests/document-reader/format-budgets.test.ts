import { describe, expect, it } from 'vitest'
import { parseDocumentBytes } from '../../packages/core-services/document-reader/src/parsers.ts'
import { makeDocxBuffer, makePptxBuffer, makeTextPdfBuffer, makeXlsxBuffer } from './fixtures.ts'

describe('本地文件提取边界', () => {
  it.each([
    [1, '星'],
    [2, '星'],
    [3, '星🌟'],
    [4, '星🌟空'],
  ] as const)('截断到 %i 个字符单元时不产生半个字符且不超出上限', async (maxDocumentChars, prefix) => {
    const result = await parseDocumentBytes({
      attachmentId: 'a', name: 'note.txt', bytes: Buffer.from('星🌟空'), limits: { maxDocumentChars },
    })
    const text = result.segments[0]!.text
    expect(text.split('\n')[0]).toBe(prefix)
    expect(Buffer.from(text).toString()).toBe(text)
    expect(result.totalChars).toBe(prefix.length)
    expect(result.truncated).toBe(maxDocumentChars < 4)
  })

  it('页数受限时保留总页数，不把后页内容归入前页', async () => {
    const result = await parseDocumentBytes({
      attachmentId: 'a', name: 'sample.pdf',
      bytes: makeTextPdfBuffer(['The opening page with the sample total amount', 'Second page only']),
      limits: { maxPdfPages: 1 },
    })
    expect(result).toMatchObject({ truncated: true, kind: 'pdf', unitCount: 2 })
    expect(result.segments).toHaveLength(1)
    expect(result.segments[0]!.text).toContain('opening')
    expect(result.segments[0]!.text).not.toContain('Second')
    expect(result.truncationNotes.join('')).toContain('前 1 页')
  })

  it('预算放不下首个完整字符时不得返回替代字符或占用正文计数', async () => {
    const result = await parseDocumentBytes({
      attachmentId: 'a', name: 'note.txt', bytes: Buffer.from('🌟中文'), limits: { maxDocumentChars: 1 },
    })
    expect(result.totalChars).toBe(0)
    expect(result.truncated).toBe(true)
    const text = result.segments[0]!.text
    expect(text.split('\n')[0]).toBe('')
    expect(Buffer.from(text).toString()).toBe(text)
  })

  it('文档内的竖线保持单个表格单元，中文段落和表头不丢失', async () => {
    const result = await parseDocumentBytes({
      attachmentId: 'b', name: 'sample.docx',
      bytes: makeDocxBuffer({ sections: [{ paragraphs: ['示例正文'], table: [['分类', '值'], ['甲|乙', '0']] }] }),
    })
    const text = result.segments.map(s => s.text).join('\n')
    expect(text).toContain('示例正文')
    expect(text).toContain('| 分类 | 值 |')
    expect(text).toContain('| 甲\\|乙 | 0 |')
  })

  it('工作表保留公式结果零和单元格内换行的文本', async () => {
    const bytes = await makeXlsxBuffer([{ name: 'sheet', rows: [
      ['kind', 'value'], ['a\nb', { formula: '1-1', result: 0 }], ['a|b', 0],
    ] }])
    const result = await parseDocumentBytes({ attachmentId: 'c', name: 'sample.xlsx', bytes })
    expect(result.segments[0]!.text).toContain('| a b | 0 |')
    expect(result.segments[0]!.text).toContain('| a\\|b | 0 |')
  })

  it('区分公式结果为 false 和没有缓存结果，绝不自行计算', async () => {
    const bytes = await makeXlsxBuffer([{ name: 'sheet', rows: [
      ['name', 'value'], ['flag', { formula: '1=2', result: false }], ['unknown', { formula: '2+3' }],
    ] }])
    const result = await parseDocumentBytes({ attachmentId: 'e', name: 'sheet.xlsx', bytes })
    expect(result.segments[0]!.text).toContain('| flag | false |')
    expect(result.segments[0]!.text).toContain('| unknown | =2+3 |')
  })

  it('幻灯片空页仍占一个原始页号，备注留在对应页', async () => {
    const result = await parseDocumentBytes({
      attachmentId: 'd', name: 'sample.pptx',
      bytes: makePptxBuffer([{}, { title: '第二页', notes: 'speaker text' }]),
    })
    expect(result.unitCount).toBe(2)
    expect(result.segments[0]!.text).not.toContain('speaker text')
    expect(result.segments[1]!.index).toBe(2)
    expect(result.segments[1]!.text).toContain('speaker text')
    expect(result.noticeKind).toBeNull()
  })
})
