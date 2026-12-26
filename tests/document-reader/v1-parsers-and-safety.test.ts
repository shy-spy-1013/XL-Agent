import { createHash } from 'node:crypto'
import { chmodSync, createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAssistantTools, type AssistantToolsDeps } from '../../packages/bundles/assistant/src/tools.ts'
import { inflateSync } from 'node:zlib'
import {
  DocumentReadError,
  DocumentReaderService,
  MAX_FILE_ATTACHMENT_BYTES,
  buildUploadedFilesContextBlock,
  classifyModelVisionCapability,
  createReadAttachmentTool,
  extractPdfScannedPageImages,
  formatFileReadySummary,
  isVisionUnsupportedFailure,
  modelSupportsVision,
  parsedCacheFilePath,
  parsedImagesCacheFilePath,
  parseDocumentBytes,
  resolveModelVisionMode,
  resolvePdfJsWasmUrl,
  sliceDocumentForTool,
  validateFileTypeAndMagic,
  type AttachmentFileStorageSeam,
} from '../../packages/core-services/document-reader/src/index.ts'
import { probeRasterImageHeader } from '../../packages/core-services/document-reader/src/image-utils.ts'

const docReaderRequire = createRequire(
  new URL('../../packages/core-services/document-reader/package.json', import.meta.url),
)
const { zipSync } = docReaderRequire('fflate') as {
  zipSync: (data: Record<string, Uint8Array>, opts?: { level?: number }) => Uint8Array
}
import {
  makeCcittMonochromeScannedPdfBuffer,
  makeCustomZipBuffer,
  makeDocxBuffer,
  makeEncryptedPdfBuffer,
  makeMixedPdfBuffer,
  makePptxBuffer,
  makeScannedPdfBuffer,
  makeSolidPngBuffer,
  makeTextPdfBuffer,
  makeTexturedPngBuffer,
  makeXlsxBuffer,
} from './fixtures.ts'


const cleanupDirs: string[] = []

function makeTempEnv(): {
  home: string
  cacheDir: string
  store: AttachmentFileStorageSeam
  saveImageSpy: ReturnType<typeof vi.fn>
} {
  const home = mkdtempSync(join(tmpdir(), 'doc-reader-test-'))
  cleanupDirs.push(home)
  const blobDir = join(home, 'attachments', 'v1', 'blobs')
  const cacheDir = join(home, 'attachments', 'v1', 'parsed-cache')
  mkdirSync(blobDir, { recursive: true, mode: 0o700 })
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
  const saveImageSpy = vi.fn(async ({ data, mediaType, name }: { data: Uint8Array; mediaType: string; name?: string }) => {
    const attachmentId = `sha256:${createHash('sha256').update(data).digest('hex')}`
    const probed = probeRasterImageHeader(data)
    return {
      attachmentId,
      mediaType: (probed?.mediaType ?? mediaType) as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
      bytes: data.byteLength,
      width: probed?.width ?? 140,
      height: probed?.height ?? 100,
      ...(name === undefined ? {} : { name }),
    }
  })
  const store: AttachmentFileStorageSeam = {
    async saveFile({ data, name }) {
      const attachmentId = `sha256:${createHash('sha256').update(data).digest('hex')}`
      const safePath = join(blobDir, attachmentId.replace(/[^a-zA-Z0-9._-]/gu, '_'))
      writeFileSync(safePath, data, { mode: 0o600 })
      return { attachmentId, name: name ?? 'file.bin', bytes: data.byteLength }
    },
    async *readFileStream(ref) {
      const safePath = join(blobDir, ref.attachmentId.replace(/[^a-zA-Z0-9._-]/gu, '_'))
      for await (const chunk of createReadStream(safePath)) {
        yield chunk instanceof Uint8Array ? chunk : Buffer.from(chunk)
      }
    },
    saveImage: saveImageSpy,
  }
  return { home, cacheDir, store, saveImageSpy }
}

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('晓灵附件范围校验', () => {
  const bytes = Buffer.from(Array.from({ length: 600 }, (_, i) =>
    `L${i + 1} ${'数据'.repeat(6)}`).join('\n'))
  const parse = () => parseDocumentBytes({ attachmentId: 'long', name: '长表.txt', bytes })

  it('默认与显式关闭均沿用已有的取整、越界夹取和反向范围处理', async () => {
    const doc = await parse()
    for (const strictRange of [undefined, false]) {
      const last = sliceDocumentForTool(doc, { strictRange, from: 201, to: 400 })
      expect(last).toMatchObject({ ok: true, rangeLabel: '第 3 段', finished: true })
      expect(last.text).toContain('L600 ')
      expect(last.text).not.toContain('正文行号')
      expect(sliceDocumentForTool(doc, { strictRange, from: 2.9, to: 1 }).rangeLabel).toBe('第 2 段')
      expect(sliceDocumentForTool(doc, { strictRange, from: 0, to: 1 }).rangeLabel).toBe('第 1 段')
    }
  })

  it('不传范围照常按预算分页，实际结果和建议用段号，末段不承诺前文已读', async () => {
    const doc = await parse()
    const first = sliceDocumentForTool(doc, { strictRange: true })
    expect(first).toMatchObject({ ok: true, rangeLabel: '第 1 段', nextFrom: 2, hasMore: true })
    expect(first.text).toContain('实际读取 1～1，共 3 段')
    expect(first.text).toContain('下一段从第 2 段')
    const middle = sliceDocumentForTool(doc, { strictRange: true, from: first.nextFrom, to: 3 })
    expect(middle).toMatchObject({ rangeLabel: '第 2 段', nextFrom: 3 })
    const last = sliceDocumentForTool(doc, { strictRange: true, from: middle.nextFrom })
    expect(last).toMatchObject({ ok: true, finished: true, hasMore: false })
    expect(last.text).toContain('无下一段')
    expect(last.text).not.toContain('全部内容')
    expect(sliceDocumentForTool(doc, { strictRange: true, to: 2, maxTokens: 20000 }))
      .toMatchObject({ rangeLabel: '第 1–2 段', nextFrom: 3 })
  })

  it('零段文档可查询空态，指定任何段号均不伪造可读范围', async () => {
    const doc = await parseDocumentBytes({ attachmentId: 'blank', name: '空.txt', bytes: Buffer.from('  \n') })
    expect(sliceDocumentForTool(doc, { strictRange: true })).toMatchObject({ ok: true, finished: true, pickedSegments: [] })
    const result = sliceDocumentForTool(doc, { strictRange: true, from: 1 })
    expect(result.ok).toBe(false)
    expect(result.text).toContain('共 0 段')
    expect(result.text).not.toContain('1～0')
  })

  it('ZIP 按选中的子文件段数校验，同一序号对不同文件分别成功与失败', async () => {
    const doc = await parseDocumentBytes({
      attachmentId: 'zip', name: '合集.zip',
      bytes: zipSync({ 'long.txt': bytes, 'short.txt': Buffer.from('SHORT') }),
    })
    const directory = sliceDocumentForTool(doc, { strictRange: true })
    expect(directory.text).toMatch(/long.txt.*共 3 段/u)
    expect(directory.text).toMatch(/short.txt.*共 1 段/u)
    const range = { strictRange: true, from: 3, to: 3 }
    expect(sliceDocumentForTool(doc, { ...range, entry: 'long.txt' }).text).toContain('L600 ')
    const bad = sliceDocumentForTool(doc, { ...range, entry: 'short.txt' })
    expect(bad).toMatchObject({ ok: false, pickedSegments: [], visualSegmentRefs: [] })
    expect(bad.text).toContain('1～1')
    expect(bad.text).not.toContain('SHORT')
  })

  it('走晓灵真实工具入口，先拦跨会话，再拒绝非法类型和范围，按目录纠正行号后读到中段', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })
    const doc = await reader.admitAndParseFile({ name: '长表.txt', bytes })
    const catalog = buildUploadedFilesContextBlock([doc])
    expect(catalog).toContain('段号')
    expect(catalog).toContain('正文行号')
    const events = [{ type: 'user/message', data: { content: [
      { type: 'text', text: '核对第 201～400 行' },
      { type: 'text', text: catalog },
    ] } }]
    const markTurnTainted = vi.fn()
    const tool = createAssistantTools({
      markTurnTainted,
      agent: { session: { ownEvents: () => events } } as unknown as AssistantToolsDeps['agent'],
      getDocumentReader: () => reader, getPersonalMemory: () => undefined,
      getSearchProvider: () => undefined, getFetch: () => fetch, now: Date.now,
    }).find(t => t.name === 'read_attachment')!
    const read = (bounds: Record<string, unknown>) => tool.execute(
      { attachmentId: doc.attachmentId, ...bounds }, {} as Parameters<typeof tool.execute>[1],
    ) as Promise<{ ok: boolean; text: string }>
    const lookup = vi.spyOn(reader, 'getParsedDocument')
    const denied = await read({ attachmentId: 'other', from: '201', to: 400 })
    expect(denied).toMatchObject({ ok: false, rangeLabel: '不在当前会话' })
    expect(denied.text).not.toMatch(/共|范围|长表/u)
    expect(lookup).not.toHaveBeenCalled()
    expect(markTurnTainted).not.toHaveBeenCalled()

    const legacy = createReadAttachmentTool({ getDocumentReader: () => reader, getSessionEvents: () => events })
    const exec = {} as Parameters<typeof legacy.execute>[1]
    await expect(legacy.execute({ attachmentId: doc.attachmentId, from: 201, to: 400 }, exec))
      .resolves.toMatchObject({ ok: true, rangeLabel: '第 3 段' })
    await expect(legacy.execute({ attachmentId: doc.attachmentId, from: 1.5 }, exec)).rejects.toThrow()

    const wrong = await read({ from: 201, to: 400 })
    expect(wrong.ok).toBe(false)
    expect(wrong.text).toContain('你请求了 201～400')
    expect(wrong.text).toContain('正文行号')
    expect(wrong.text).not.toContain('L600 ')
    expect(tool.output.render({ attachmentId: doc.attachmentId, from: 201, to: 400 }, wrong))
      .toEqual([{ type: 'text', text: wrong.text }])
    // 模拟模型根据纠偏提示和目录 [段号/总段数]，重试对应正文行区间。
    const total = wrong.text.match(/合法分段序号范围为 1～(\d+)/u)?.[1]
    const segment = catalog.match(/\[(\d+)\/(\d+)\] 第 201–400 行/u)
    expect(segment?.[2]).toBe(total)
    const index = Number(segment?.[1])
    const corrected = await read({ from: index, to: index })
    expect(corrected).toMatchObject({ ok: true, rangeLabel: '第 2 段', nextFrom: 3 })
    expect(corrected.text).toContain('L301 ')
    expect(markTurnTainted).toHaveBeenCalledOnce()
    expect(corrected.text).not.toMatch(/L200 |L401 /u)

    for (const bounds of [
      { from: 0 }, { from: -1 }, { to: 0 }, { from: 4 }, { to: 4 }, { from: 3, to: 2 },
      { from: 1.5 }, { to: 2.5 }, { from: '2' }, { to: '2' }, { from: null }, { to: false },
      { from: [1] }, { to: {} },
    ]) {
      const bad = await read(bounds)
      expect(bad, JSON.stringify(bounds)).toMatchObject({ ok: false, rangeLabel: '分段范围无效', hasMore: false })
      expect(bad.text).toContain('1～3')
      expect(bad.text).toContain('整数')
      expect(bad.text).not.toContain('L600 ')
    }
    for (const value of [NaN, Infinity, -Infinity]) {
      expect(sliceDocumentForTool(doc, { strictRange: true, from: value }).ok).toBe(false)
      expect(sliceDocumentForTool(doc, { strictRange: true, to: value }).ok).toBe(false)
    }
  })
})

describe('文档与压缩包解析、安全性与缓存契约', () => {
  it('① 四种文档格式（PDF / DOCX / XLSX / PPTX）分段解析正确，含公式缓存值与 PPT 备注', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    // 1. PDF（2 页，按页分段）
    const pdfBuf = makeTextPdfBuffer([
      'Quarter One Report Alpha Revenue 12000',
      'Quarter Two Summary Beta Growth 25000',
    ])
    const pdfDoc = await reader.admitAndParseFile({ name: 'annual-report.pdf', bytes: pdfBuf })
    expect(sliceDocumentForTool(pdfDoc, { strictRange: true }).text).toContain('页码')
    expect(pdfDoc.kind).toBe('pdf')
    expect(pdfDoc.unitCount).toBe(2)
    expect(pdfDoc.unitLabel).toBe('页')
    expect(pdfDoc.segments).toHaveLength(2)
    expect(pdfDoc.segments[0]!.text).toContain('Alpha Revenue 12000')
    expect(pdfDoc.segments[1]!.text).toContain('Beta Growth 25000')
    expect(pdfDoc.noticeKind).toBeNull()

    // 2. DOCX（按标题与段落分段 + 表格转 Markdown）
    const docxBuf = makeDocxBuffer({
      sections: [
        { heading: '项目背景', paragraphs: ['第一段背景说明。'], table: [['指标', '数值'], ['用户数', '5000']] },
        { heading: '实施计划', paragraphs: ['第二段计划详情。'] },
      ],
    })
    const docxDoc = await reader.admitAndParseFile({ name: 'plan.docx', bytes: docxBuf })
    expect(docxDoc.kind).toBe('docx')
    expect(docxDoc.segments.length).toBeGreaterThanOrEqual(2)
    const docxJoined = docxDoc.segments.map((s) => `${s.label}\n${s.text}`).join('\n')
    expect(docxJoined).toContain('项目背景')
    expect(docxJoined).toContain('| 指标 | 数值 |')
    expect(docxJoined).toContain('| 用户数 | 5000 |')
    expect(docxJoined).toContain('实施计划')

    // 3. XLSX（按工作表与 200 行分段 + 取公式缓存结果 result）
    const longRows = Array.from({ length: 205 }, (_, i) => [`行${i + 1}`, i + 1])
    const xlsxBuf = await makeXlsxBuffer([
      {
        name: '财务预算',
        rows: [
          ['项目', '金额'],
          ['研发', 100],
          ['运营', 200],
          ['合计', { formula: 'SUM(B2:B3)', result: 300 }],
        ],
      },
      {
        name: '明细表',
        rows: [['名称', '序号'], ...longRows],
      },
    ])
    const xlsxDoc = await reader.admitAndParseFile({ name: 'budget.xlsx', bytes: xlsxBuf })
    expect(xlsxDoc.kind).toBe('xlsx')
    expect(xlsxDoc.unitCount).toBe(2)
    expect(xlsxDoc.unitLabel).toBe('个工作表')
    // 财务预算 1 段 + 明细表 206 行拆 2 段 = 3 段
    expect(xlsxDoc.segments).toHaveLength(3)
    expect(buildUploadedFilesContextBlock([xlsxDoc], { inlineTokenLimit: 0 })).toContain('工作表段序号')
    expect(sliceDocumentForTool(xlsxDoc, { strictRange: true, from: 3 }).text).toContain('工作表段序号')
    expect(sliceDocumentForTool(xlsxDoc, { strictRange: true, from: 4 }).ok).toBe(false)
    expect(xlsxDoc.segments[0]!.text).toContain('合计')
    expect(xlsxDoc.segments[0]!.text).toContain('300')

    // 4. PPTX（按幻灯片分段，包含标题、正文、演讲者备注）
    const pptxBuf = makePptxBuffer([
      { title: '第一页封面', body: ['核心议题 A'], notes: '提醒听众关注 Q3 转化率' },
      { title: '第二页结论', body: ['执行项 B'], notes: '结论已通过评审' },
    ])
    const pptxDoc = await reader.admitAndParseFile({ name: 'deck.pptx', bytes: pptxBuf })
    expect(pptxDoc.kind).toBe('pptx')
    expect(pptxDoc.unitCount).toBe(2)
    expect(pptxDoc.unitLabel).toBe('页幻灯片')
    expect(pptxDoc.segments).toHaveLength(2)
    expect(pptxDoc.segments[0]!.text).toContain('第一页封面')
    expect(pptxDoc.segments[0]!.text).toContain('核心议题 A')
    expect(pptxDoc.segments[0]!.text).toContain('提醒听众关注 Q3 转化率')
    expect(pptxDoc.segments[1]!.text).toContain('结论已通过评审')

    // 验证 0600 缓存存在且删除后能通过 readFileStream 重建
    const cachePath = parsedCacheFilePath(cacheDir, pdfDoc.attachmentId)!
    const mode = statSync(cachePath).mode & 0o777
    expect(mode).toBe(0o600)
    rmSync(cachePath, { force: true })
    const rebuilt = await reader.getParsedDocument({
      attachmentId: pdfDoc.attachmentId,
      name: pdfDoc.name,
      bytes: pdfDoc.bytes,
    })
    expect(rebuilt.segments[0]!.text).toContain('Alpha Revenue 12000')
    expect(statSync(cachePath).mode & 0o777).toBe(0o600)
  })

  it('⑤ 后端拒收规则：老格式 / 非 zip 压缩包 / 超 20MB / 伪造后缀（EXE 改名 PDF 或 TXT）均失败且不落盘', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir, maxFileBytes: 1024 * 1024 })

    await expect(reader.admitAndParseFile({ name: 'old.doc', bytes: Buffer.from('abc') }))
      .rejects.toThrow(/另存为 docx/u)
    await expect(reader.admitAndParseFile({ name: 'old.xls', bytes: Buffer.from('abc') }))
      .rejects.toThrow(/另存为/u)
    await expect(reader.admitAndParseFile({ name: 'old.ppt', bytes: Buffer.from('abc') }))
      .rejects.toThrow(/另存为/u)
    await expect(reader.admitAndParseFile({ name: 'pack.rar', bytes: Buffer.from('Rar!') }))
      .rejects.toThrow(/zip/iu)
    await expect(reader.admitAndParseFile({ name: 'pack.7z', bytes: Buffer.from('7z') }))
      .rejects.toThrow(/zip/iu)
    await expect(reader.admitAndParseFile({ name: 'pack.tar.gz', bytes: Buffer.from('gz') }))
      .rejects.toThrow(/zip/iu)

    const exeAsPdf = Buffer.from('MZ\x90\x00FakeExecutablePayload')
    await expect(reader.admitAndParseFile({ name: 'fake.pdf', bytes: exeAsPdf }))
      .rejects.toMatchObject({ code: 'FILE_TYPE_MISMATCH' })

    const exeAsTxt = Buffer.from('MZ\x90\x00Executable')
    await expect(reader.admitAndParseFile({ name: 'fake.txt', bytes: exeAsTxt }))
      .rejects.toMatchObject({ code: 'FILE_TYPE_MISMATCH' })

    expect(() => validateFileTypeAndMagic('big.pdf', Buffer.alloc(MAX_FILE_ATTACHMENT_BYTES + 1)))
      .toThrow(DocumentReadError)
    try {
      validateFileTypeAndMagic('big.pdf', Buffer.alloc(MAX_FILE_ATTACHMENT_BYTES + 1))
    } catch (error) {
      expect((error as DocumentReadError).code).toBe('FILE_TOO_LARGE')
    }
  })

  it('⑥ 异常文件防护：加密 PDF / 加密 Office / 损坏文件 / 压缩炸弹 / Worker 超时均受控报错且不挂起', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    // 加密 PDF
    await expect(reader.admitAndParseFile({ name: 'locked.pdf', bytes: makeEncryptedPdfBuffer() }))
      .rejects.toMatchObject({ code: 'FILE_ENCRYPTED' })

    // 加密 Office (OLE2 wrapper)
    const ole2Header = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00])
    await expect(reader.admitAndParseFile({ name: 'locked.docx', bytes: ole2Header }))
      .rejects.toMatchObject({ code: 'FILE_ENCRYPTED' })

    // 损坏 PDF / 损坏 ZIP
    await expect(reader.admitAndParseFile({ name: 'broken.pdf', bytes: Buffer.from('%PDF-1.4\nnot-a-valid-xref') }))
      .rejects.toMatchObject({ code: 'FILE_CORRUPT' })
    await expect(reader.admitAndParseFile({ name: 'broken.zip', bytes: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]) }))
      .rejects.toMatchObject({ code: 'FILE_CORRUPT' })

    // 压缩炸弹夹具（单条目高压缩比膨胀超过受限解压上限）
    const zeros = Buffer.alloc(512 * 1024, 0)
    const bombZip = Buffer.from(zipSync({ 'bomb.txt': zeros }, { level: 9 }))
    await expect(parseDocumentBytes({
      attachmentId: `sha256:${'a'.repeat(64)}`,
      name: 'bomb.zip',
      bytes: bombZip,
      limits: { maxDecompressedBytes: 64 * 1024 },
    })).rejects.toMatchObject({ code: 'ZIP_BOMB' })

    // OOXML 压缩炸弹（docx 内部膨胀超限）
    const bombDocx = makeDocxBuffer({ sections: [{ heading: 'H', paragraphs: ['A'.repeat(20_000)] }] })
    await expect(parseDocumentBytes({
      attachmentId: `sha256:${'b'.repeat(64)}`,
      name: 'bomb.docx',
      bytes: bombDocx,
      limits: { maxDecompressedBytes: 4 * 1024 },
    })).rejects.toMatchObject({ code: 'ZIP_BOMB' })

    // 超时（注入慢解析器 + 短 timeoutMs）
    const slowReader = new DocumentReaderService({
      attachments: store,
      cacheDir,
      timeoutMs: 40,
      parseInWorker: () => new Promise(() => undefined),
    })
    await expect(slowReader.admitAndParseFile({ name: 'slow.txt', bytes: Buffer.from('hello world') }))
      .rejects.toMatchObject({ code: 'PARSE_TIMEOUT' })
  })

  it('⑦ 扫描版 PDF / 空文档 / 纯图片 PPT 准确识别边界态，并按识图能力给出对应文案', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    const scannedPdf = makeScannedPdfBuffer(3)
    const scannedDoc = await reader.admitAndParseFile({ name: 'scan.pdf', bytes: scannedPdf })
    expect(scannedDoc.noticeKind).toBe('scanned-pdf')
    expect(scannedDoc.scannedPageCount).toBe(3)
    expect(scannedDoc.segments).toHaveLength(3)
    expect(scannedDoc.segments.every((s) => s.isScannedPage === true)).toBe(true)

    const visionBlock = buildUploadedFilesContextBlock([scannedDoc], { visionSupported: true })
    expect(visionBlock).toContain('图片型 PDF，将按页看图')
    const nonVisionBlock = buildUploadedFilesContextBlock([scannedDoc], { visionSupported: false })
    expect(nonVisionBlock).toContain('图片型 PDF，当前模型不支持识图')
    expect(formatFileReadySummary(scannedDoc, { visionSupported: true })).toBe('可发送 · 图片型 PDF，将按页看图')
    expect(formatFileReadySummary(scannedDoc, { visionSupported: false })).toBe('可发送 · 图片型 PDF，当前模型不支持识图')

    const emptyPptx = makePptxBuffer([{ /* no title, no body, no notes */ }])
    const emptyPptDoc = await reader.admitAndParseFile({ name: 'pictures.pptx', bytes: emptyPptx })
    expect(emptyPptDoc.noticeKind).toBe('image-only-pptx')

    const emptyDocx = makeDocxBuffer({ sections: [{ paragraphs: [] }] })
    const emptyWordDoc = await reader.admitAndParseFile({ name: 'blank.docx', bytes: emptyDocx })
    expect(emptyWordDoc.noticeKind).toBe('empty-document')
  })

  it('⑲ 混合 PDF 逐页 30 字阈值锁定 + 扫描页按页看图', async () => {
    const { cacheDir, store, saveImageSpy } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    // 第 1 页 29 非空字（<30 → 扫描页），第 2 页 30 非空字（=30 → 文字页），第 3 页 0 字（扫描页）
    const mixedPdf = makeMixedPdfBuffer([
      { text: `${'a'.repeat(15)}   ${'b'.repeat(14)}`, hasImage: true },
      { text: 'c'.repeat(30), hasImage: false },
      { hasImage: true },
    ])
    const doc = await reader.admitAndParseFile({ name: 'mixed.pdf', bytes: mixedPdf })
    expect(doc.noticeKind).toBeNull()
    expect(doc.unitCount).toBe(3)
    expect(doc.scannedPageCount).toBe(2)
    expect(doc.segments[0]?.isScannedPage).toBe(true)
    expect(doc.segments[1]?.isScannedPage).toBeUndefined()
    expect(doc.segments[1]?.text).toContain('c'.repeat(30))
    expect(doc.segments[2]?.isScannedPage).toBe(true)
    expect(formatFileReadySummary(doc, { visionSupported: true })).toBe('可发送 · 共 3 页（2 页为扫描页）')
    // 上传阶段绝不出图
    expect(saveImageSpy).not.toHaveBeenCalled()

    // 读第 1–2 页：仅第 1 页出图，第 2 页只有文字
    const sessionEvents = [{
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '看前两页' },
          { type: 'text', text: buildUploadedFilesContextBlock([doc], { visionSupported: true }) },
        ],
      },
    }]
    const firstTwo = await reader.readForSession({
      sessionEvents,
      attachmentId: doc.attachmentId,
      from: 1,
      to: 2,
      visionSupported: true,
    })
    expect(firstTwo.ok).toBe(true)
    expect(firstTwo.imageCount).toBe(1)
    expect(firstTwo.images).toHaveLength(1)
    expect(firstTwo.text).toContain('c'.repeat(30))
  })

  it('⑳ PPT / Word 插图归属正确、小图标被过滤、超 50 张上限在目录注明', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    const bigImg1 = makeTexturedPngBuffer(160, 140, 11)
    const bigImg2 = makeTexturedPngBuffer(180, 120, 22)
    const tinyDimIcon = makeTexturedPngBuffer(32, 32, 33) // < 64px，应过滤
    const smallBytesLogo = makeSolidPngBuffer(128, 128) // < 8KB，应过滤
    expect(bigImg1.byteLength).toBeGreaterThanOrEqual(8 * 1024)
    expect(smallBytesLogo.byteLength).toBeLessThan(8 * 1024)

    const docx = makeDocxBuffer({
      sections: [
        {
          heading: '项目总览',
          paragraphs: ['第一部分正文说明。'],
          images: [{ name: 'chart1.png', bytes: bigImg1 }],
        },
        {
          heading: '架构细节',
          paragraphs: ['第二部分含小图标与大图。'],
          images: [
            { name: 'icon.png', bytes: tinyDimIcon },
            { name: 'solid-logo.png', bytes: smallBytesLogo },
            { name: 'arch2.png', bytes: bigImg2 },
          ],
        },
      ],
    })
    const docxParsed = await reader.admitAndParseFile({ name: 'with-pics.docx', bytes: docx })
    expect(docxParsed.embeddedImageCount).toBe(2)
    expect(docxParsed.segments[0]?.images?.map((i) => i.sourcePath)).toEqual(['word/media/chart1.png'])
    expect(docxParsed.segments[1]?.images?.map((i) => i.sourcePath)).toEqual(['word/media/arch2.png'])

    // 读第 2 段只出第 2 段的图
    const sessionEvents = [{
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '看第二段' },
          { type: 'text', text: buildUploadedFilesContextBlock([docxParsed], { visionSupported: true }) },
        ],
      },
    }]
    const seg2 = await reader.readForSession({
      sessionEvents,
      attachmentId: docxParsed.attachmentId,
      from: 2,
      to: 2,
      visionSupported: true,
    })
    expect(seg2.imageCount).toBe(1)
    expect(seg2.images?.[0]?.name).toContain('arch2.png')

    // PPTX 超过 50 张大图上限 → 截断并在目录注明
    const slides = Array.from({ length: 26 }, (_, idx) => ({
      title: `Slide ${idx + 1}`,
      images: [
        { name: `s${idx + 1}_a.png`, bytes: makeTexturedPngBuffer(130, 130, idx * 2 + 1) },
        { name: `s${idx + 1}_b.png`, bytes: makeTexturedPngBuffer(130, 130, idx * 2 + 2) },
      ],
    }))
    const bigPptx = makePptxBuffer(slides)
    const pptDoc = await reader.admitAndParseFile({ name: 'heavy-deck.pptx', bytes: bigPptx })
    expect(pptDoc.embeddedImageCount).toBe(50)
    expect(pptDoc.omittedImageCount).toBe(2)
    expect(pptDoc.truncationNotes.join(' ')).toContain('50 张上限')
    expect(buildUploadedFilesContextBlock([pptDoc], { visionSupported: true })).toContain('50 张上限')
  })

  it('㉑ 按需出图与缓存命中：300 页扫描 PDF 上传阶段不出图，首次读前 5 页写入 0600 缓存，二次读零重出', async () => {
    const { cacheDir, store, saveImageSpy } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    const pdf300 = makeScannedPdfBuffer(300)
    const doc300 = await reader.admitAndParseFile({ name: 'scan-300.pdf', bytes: pdf300 })
    expect(doc300.unitCount).toBe(300)
    expect(doc300.scannedPageCount).toBe(300)
    expect(saveImageSpy).not.toHaveBeenCalled()
    const imgCachePath = parsedImagesCacheFilePath(cacheDir, doc300.attachmentId)!
    expect(existsSync(imgCachePath)).toBe(false)

    const sessionEvents = [{
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '读扫描件' },
          { type: 'text', text: buildUploadedFilesContextBlock([doc300], { visionSupported: true }) },
        ],
      },
    }]

    const firstRead = await reader.readForSession({
      sessionEvents,
      attachmentId: doc300.attachmentId,
      from: 1,
      to: 10,
      visionSupported: true,
    })
    expect(firstRead.ok).toBe(true)
    expect(firstRead.imageCount).toBe(5)
    expect(firstRead.hasMore).toBe(true)
    expect(firstRead.nextFrom).toBe(6)
    expect(saveImageSpy).toHaveBeenCalledTimes(5)
    expect(existsSync(imgCachePath)).toBe(true)
    expect(statSync(imgCachePath).mode & 0o777).toBe(0o600)

    const secondRead = await reader.readForSession({
      sessionEvents,
      attachmentId: doc300.attachmentId,
      from: 1,
      to: 10,
      visionSupported: true,
    })
    expect(secondRead.imageCount).toBe(5)
    expect(saveImageSpy).toHaveBeenCalledTimes(5) // 完全命中缓存，无新增 saveImage 调用
  })

  it('㉒㉓ 共用识图口径、≤3 随消息直附 vs >3 仅目录，以及不识图模型零图片块纯文本降级', async () => {
    expect(modelSupportsVision({ id: 'deepseek-flash', provider: 'deepseek', name: 'DeepSeek Flash', modalities: ['text', 'image'] })).toBe(true)
    expect(modelSupportsVision({ id: 'deepseek-v4-pro', provider: 'deepseek', name: 'DeepSeek V4 Pro', modalities: ['text'] })).toBe(false)
    // 第 3 轮口径：未声明 modalities 的模型不再按名称猜，先直接发图试（true）。
    expect(modelSupportsVision({ id: 'deepseek-v4.1', provider: 'custom', name: 'DeepSeek V4.1' })).toBe(true)
    expect(modelSupportsVision({ id: 'stub-model', provider: 'stub', name: 'Stub Model' })).toBe(true)

    const { cacheDir, store, saveImageSpy } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    const shortScan = await reader.admitAndParseFile({ name: 'short-2p.pdf', bytes: makeScannedPdfBuffer(2) })
    const longScan = await reader.admitAndParseFile({ name: 'long-6p.pdf', bytes: makeScannedPdfBuffer(6) })

    // ≤3 扫描页：识图模型随消息直出图片；>3 页：仅目录不直出
    const inlineShort = await reader.materializeInlineImages([shortScan], { visionSupported: true })
    expect(inlineShort).toHaveLength(2)
    expect(saveImageSpy).toHaveBeenCalledTimes(2)

    saveImageSpy.mockClear()
    const inlineLong = await reader.materializeInlineImages([longScan], { visionSupported: true })
    expect(inlineLong).toHaveLength(0)
    expect(saveImageSpy).not.toHaveBeenCalled()

    // 不识图模型：materializeInlineImages 与 readForSession 均绝不调用 saveImage、绝不返回图片块
    const inlineNoVision = await reader.materializeInlineImages([shortScan], { visionSupported: false })
    expect(inlineNoVision).toHaveLength(0)
    expect(saveImageSpy).not.toHaveBeenCalled()

    const longEvents = [{
      type: 'user/message',
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '读第 1 页' },
          { type: 'text', text: buildUploadedFilesContextBlock([longScan], { visionSupported: false }) },
        ],
      },
    }]
    const noVisionRead = await reader.readForSession({
      sessionEvents: longEvents,
      attachmentId: longScan.attachmentId,
      from: 1,
      to: 2,
      visionSupported: false,
    })
    expect(noVisionRead.images).toBeUndefined()
    expect(noVisionRead.imageCount).toBeUndefined()
    expect(noVisionRead.text).toContain('当前模型不支持识图')
    expect(saveImageSpy).not.toHaveBeenCalled()
  })

  it('⑭ ZIP 展开完整契约：混合可读/图片/内嵌zip、路径穿越/符号链接跳过、超 50 条截断、加密识别、GBK 中文文件名', async () => {
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })

    // 1) 混合 zip + 路径穿越 + 符号链接 + GBK 中文名
    const gbkName = Buffer.from([0xb2, 0xc6, 0xce, 0xf1, 0x2f, 0xd6, 0xd0, 0xce, 0xc4, 0x2e, 0x74, 0x78, 0x74]) // "财务/中文.txt"
    expect(new TextDecoder('gbk').decode(gbkName)).toBe('财务/中文.txt')

    const innerZip = Buffer.from(zipSync({ 'nested.txt': Buffer.from('nested content') }))
    const innerPdf = makeTextPdfBuffer(['ZIP embedded PDF page 1 alpha'])
    const pngStub = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00])

    const mixedZip = makeCustomZipBuffer([
      { rawNameBytes: gbkName, data: Buffer.from('一月营收 888 万', 'utf8'), flags: 0 }, // 无 UTF-8 flag → GBK
      { rawNameBytes: Buffer.from('docs/sub.pdf'), data: innerPdf },
      { rawNameBytes: Buffer.from('images/logo.png'), data: pngStub },
      { rawNameBytes: Buffer.from('nested.zip'), data: innerZip },
      { rawNameBytes: Buffer.from('../../etc/passwd'), data: Buffer.from('evil') },
      { rawNameBytes: Buffer.from('/abs/root.txt'), data: Buffer.from('evil-abs') },
      {
        rawNameBytes: Buffer.from('link.txt'),
        data: Buffer.from('/etc/shadow'),
        versionMadeBy: 3 << 8,
        externalAttrs: 0o120777 << 16,
      },
    ])

    const parsedZip = await reader.admitAndParseFile({ name: 'bundle.zip', bytes: mixedZip })
    expect(parsedZip.kind).toBe('zip')
    expect(parsedZip.unitCount).toBe(4) // 路径穿越(2)与符号链接(1)已被安全跳过，仅剩 4 合法条目
    expect(parsedZip.readableCount).toBe(2) // GBK 文本 + sub.pdf 可读；logo.png 与 nested.zip 只列目录
    expect(parsedZip.truncationNotes.join(' ')).toContain('非法路径')
    expect(parsedZip.truncationNotes.join(' ')).toContain('符号链接')

    const gbkChild = parsedZip.zipEntries?.find((e) => e.path === '财务/中文.txt')
    expect(gbkChild?.readable).toBe(true)
    expect(gbkChild?.segments?.[0]?.text).toContain('一月营收 888 万')

    const pdfSlice = sliceDocumentForTool(parsedZip, { entry: 'docs/sub.pdf', from: 1 })
    expect(pdfSlice.ok).toBe(true)
    expect(pdfSlice.text).toContain('ZIP embedded PDF page 1 alpha')

    const nestedSlice = sliceDocumentForTool(parsedZip, { entry: 'nested.zip' })
    expect(nestedSlice.ok).toBe(false)
    expect(nestedSlice.text).toContain('不支持读取')

    // 2) 加密 zip 识别「有密码」
    const encryptedZip = makeCustomZipBuffer([
      { rawNameBytes: Buffer.from('secret.txt'), data: Buffer.from('cipher'), flags: 0x0001 },
    ])
    await expect(reader.admitAndParseFile({ name: 'secret.zip', bytes: encryptedZip }))
      .rejects.toThrow(/有密码/u)

    // 3) 超过 50 个条目的 zip → 截断并注明
    const manyEntries = Array.from({ length: 55 }, (_, i) => ({
      rawNameBytes: Buffer.from(`f${String(i + 1).padStart(2, '0')}.txt`),
      data: Buffer.from(`content-${i + 1}`),
    }))
    const manyZip = makeCustomZipBuffer(manyEntries)
    const manyParsed = await reader.admitAndParseFile({ name: 'many.zip', bytes: manyZip })
    expect(manyParsed.unitCount).toBe(50)
    expect(manyParsed.truncated).toBe(true)
    expect(manyParsed.truncationNotes.join(' ')).toContain('超过 50 个条目')

    // 4) 全包无可读文件 → no-readable-zip-entries
    const imgOnlyZip = makeCustomZipBuffer([
      { rawNameBytes: Buffer.from('pic.png'), data: pngStub },
    ])
    const noReadable = await reader.admitAndParseFile({ name: 'imgs.zip', bytes: imgOnlyZip })
    expect(noReadable.noticeKind).toBe('no-readable-zip-entries')
    expect(noReadable.readableCount).toBe(0)

    // 验证派生缓存权限（若写过）
    const cached = parsedCacheFilePath(cacheDir, parsedZip.attachmentId)!
    expect(statSync(cached).mode & 0o777).toBe(0o600)
    // 验证 corrupted cache 时也会被忽略并自动重建
    chmodSync(cached, 0o600)
    writeFileSync(cached, '{corrupt-json')
    const rebuilt = await reader.getParsedDocument({
      attachmentId: parsedZip.attachmentId,
      name: parsedZip.name,
      bytes: parsedZip.bytes,
    })
    expect(rebuilt.readableCount).toBe(2)
  })

  it('㉖ P1 · CCITTFax 1-bit 黑白扫描 PDF 传包根目录 wasmUrl 正常出图（非 legacy/wasm）', async () => {
    const wasmUrl = resolvePdfJsWasmUrl()
    expect(wasmUrl).toMatch(/pdfjs-dist[\\/]wasm[\\/]$/u)
    expect(wasmUrl).not.toContain('legacy')

    const ccittPdf = makeCcittMonochromeScannedPdfBuffer()
    const extracted = await extractPdfScannedPageImages(ccittPdf, [1])
    expect(extracted).toHaveLength(1)
    expect(extracted[0]!.page).toBe(1)
    expect(extracted[0]!.images.length).toBeGreaterThanOrEqual(1)
    const img = extracted[0]!.images[0]!
    expect(img.width).toBe(240)
    expect(img.height).toBe(160)
    expect(img.mediaType).toBe('image/png')
    const probed = probeRasterImageHeader(img.bytes)
    expect(probed).toEqual({ mediaType: 'image/png', width: 240, height: 160 })

    // 完整走 DocumentReaderService 解析 + 按需读取管道
    const { cacheDir, store } = makeTempEnv()
    const reader = new DocumentReaderService({ attachments: store, cacheDir })
    const doc = await reader.admitAndParseFile({ name: 'mono-scan.pdf', bytes: ccittPdf })
    expect(doc.noticeKind).toBe('scanned-pdf')
    const imgs = await reader.materializeInlineImages([doc], { visionMode: 'direct' })
    expect(imgs).toHaveLength(1)
    expect(imgs[0]!.width).toBe(240)
    expect(imgs[0]!.height).toBe(160)
  })

  it('㉗ P2 · 扫描页按 /Rotate (90/180/270) 旋转像素后再编码', async () => {
    const decodePngRgbPixel = (png: Uint8Array, width: number, x: number, y: number): [number, number, number] => {
      // 查找 IDAT chunk payload
      let offset = 8
      const idatParts: Uint8Array[] = []
      const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
      while (offset + 8 <= png.byteLength) {
        const len = view.getUint32(offset, false)
        const type = Buffer.from(png.subarray(offset + 4, offset + 8)).toString('ascii')
        if (type === 'IDAT') {
          idatParts.push(png.subarray(offset + 8, offset + 8 + len))
        }
        offset += 12 + len
      }
      const raw = inflateSync(Buffer.concat(idatParts))
      const rowStride = 1 + width * 3
      const pos = y * rowStride + 1 + x * 3
      return [raw[pos]!, raw[pos + 1]!, raw[pos + 2]!]
    }

    const rotatedPdf = makeMixedPdfBuffer(
      [
        { hasImage: true, rotate: 90 },
        { hasImage: true, rotate: 180 },
        { hasImage: true, rotate: 270 },
      ],
      { imageWidth: 160, imageHeight: 100 },
    )
    const extracted = await extractPdfScannedPageImages(rotatedPdf, [1, 2, 3])
    expect(extracted).toHaveLength(3)

    // 原始 160x100 四象限：左上=红(240,20,20)、右上=绿(20,220,40)、左下=蓝(20,60,240)、右下=白(245,245,245)
    // /Rotate 90 顺时针：宽高变为 100x160；原左上→右上(95, 5)、原左下→左上(5, 5)
    const p90 = extracted[0]!.images[0]!
    expect(p90.width).toBe(100)
    expect(p90.height).toBe(160)
    expect(decodePngRgbPixel(p90.bytes, 100, 90, 10)).toEqual([240, 20, 20]) // 原左上红 → 右上
    expect(decodePngRgbPixel(p90.bytes, 100, 10, 10)).toEqual([20, 60, 240]) // 原左下蓝 → 左上

    // /Rotate 180：宽高仍 160x100；原左上红 → 右下(150, 90)
    const p180 = extracted[1]!.images[0]!
    expect(p180.width).toBe(160)
    expect(p180.height).toBe(100)
    expect(decodePngRgbPixel(p180.bytes, 160, 150, 90)).toEqual([240, 20, 20])
    expect(decodePngRgbPixel(p180.bytes, 160, 10, 10)).toEqual([245, 245, 245]) // 原右下白 → 左上

    // /Rotate 270 顺时针：宽高变为 100x160；原右上绿 → 左上(10, 10)
    const p270 = extracted[2]!.images[0]!
    expect(p270.width).toBe(100)
    expect(p270.height).toBe(160)
    expect(decodePngRgbPixel(p270.bytes, 100, 10, 10)).toEqual([20, 220, 40])
    expect(decodePngRgbPixel(p270.bytes, 100, 10, 150)).toEqual([240, 20, 20]) // 原左上红 → 左下
  })

  it('㉘㉚ 三档识图模式判定与图片类错误识别（误判防护）', () => {
    expect(classifyModelVisionCapability({ id: 'm1', modalities: ['text', 'image'] })).toBe('declared-vision')
    expect(classifyModelVisionCapability({ id: 'm2', modalities: ['text'] })).toBe('text-only')
    expect(classifyModelVisionCapability({ id: 'm3' })).toBe('undeclared')

    expect(resolveModelVisionMode({ model: { id: 'v', modalities: ['text', 'image'] }, flashAvailable: false })).toBe('direct')
    expect(resolveModelVisionMode({ model: { id: 'u' }, flashAvailable: true })).toBe('try-direct')
    expect(resolveModelVisionMode({ model: { id: 'u' }, confirmedNoVision: true, flashAvailable: true })).toBe('flash-proxy')
    expect(resolveModelVisionMode({ model: { id: 'deepseek-v4-pro', modalities: ['text'] }, flashAvailable: true })).toBe('flash-proxy')
    expect(resolveModelVisionMode({ model: { id: 'deepseek-v4-pro', modalities: ['text'] }, flashAvailable: false })).toBe('unavailable')
    // Flash 自身不走套娃代看
    expect(resolveModelVisionMode({ model: { id: 'deepseek-flash', provider: 'deepseek' }, confirmedNoVision: true, flashAvailable: true })).toBe('unavailable')

    // 卡片提示文案：Flash 可用 vs 不可用
    const scannedSummary = {
      kind: 'pdf' as const,
      unitCount: 3,
      unitLabel: '页',
      noticeKind: 'scanned-pdf' as const,
      scannedPageCount: 3,
    }
    expect(formatFileReadySummary(scannedSummary, { visionMode: 'flash-proxy' })).toContain('当前模型不能直接看图，将由 DeepSeek Flash 代看')
    expect(formatFileReadySummary(scannedSummary, { visionMode: 'unavailable' })).toContain('当前模型不支持识图')

    // 图片相关错误识别：只认 UNSUPPORTED_CONTENT 与 4xx 图片/多模态语义
    expect(isVisionUnsupportedFailure({ code: 'UNSUPPORTED_CONTENT', message: 'model does not support image input' })).toBe(true)
    expect(isVisionUnsupportedFailure({ status: 400, message: 'Invalid image_url input: vision is not supported' })).toBe(true)
    expect(isVisionUnsupportedFailure({ status: 422, message: '该模型不支持多模态图片输入' })).toBe(true)

    // 严禁误判：429 限流、401/403 鉴权、5xx、网络超时、普通参数 400
    expect(isVisionUnsupportedFailure({ status: 429, code: 'RATE_LIMIT', message: 'rate limit exceeded for image requests' })).toBe(false)
    expect(isVisionUnsupportedFailure({ status: 401, code: 'AUTH', message: 'unauthorized api key' })).toBe(false)
    expect(isVisionUnsupportedFailure({ status: 403, message: 'forbidden' })).toBe(false)
    expect(isVisionUnsupportedFailure({ status: 502, message: 'bad gateway while processing image' })).toBe(false)
    expect(isVisionUnsupportedFailure({ code: 'NETWORK', message: 'ECONNRESET' })).toBe(false)
    expect(isVisionUnsupportedFailure({ code: 'TIMEOUT', message: 'request timed out' })).toBe(false)
    expect(isVisionUnsupportedFailure({ status: 400, message: 'temperature must be <= 2' })).toBe(false)
  })
})
