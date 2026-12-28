import { createRequire } from 'node:module'
import { deflateRawSync, deflateSync } from 'node:zlib'
import { encodeRawPdfImageToPng } from '../../packages/core-services/document-reader/src/image-utils.ts'

const docReaderRequire = createRequire(
  new URL('../../packages/core-services/document-reader/package.json', import.meta.url),
)
interface ExcelWorkbookLike {
  addWorksheet(name: string): { addRow(cells: unknown[]): void }
  readonly xlsx: { writeBuffer(): Promise<ArrayBuffer> }
}

const ExcelJS = docReaderRequire('exceljs') as { Workbook: new () => ExcelWorkbookLike }
const { zipSync } = docReaderRequire('fflate') as {
  zipSync: (data: Record<string, Uint8Array>, opts?: { level?: number }) => Uint8Array
}


function escapePdfString(text: string): string {
  return text
    .replace(/\\/gu, '\\\\')
    .replace(/\(/gu, '\\(')
    .replace(/\)/gu, '\\)')
}

export function makeTextPdfBuffer(pages: readonly string[]): Buffer {
  const objectCount = 2 + pages.length * 2 + 1
  const catalogId = 1
  const pagesId = 2
  const fontId = objectCount

  const objects = new Map<number, string>()
  const pageIds: number[] = []
  for (let i = 0; i < pages.length; i += 1) {
    const pageObjId = 3 + i * 2
    const contentObjId = 4 + i * 2
    pageIds.push(pageObjId)
    const rawLines = (pages[i] ?? '').split(/\r?\n/u)
    const ops: string[] = ['BT', '/F1 12 Tf', '72 720 Td', '14 TL']
    rawLines.forEach((line, idx) => {
      if (idx > 0) ops.push('T*')
      ops.push(`(${escapePdfString(line)}) Tj`)
    })
    ops.push('ET')
    const streamBody = ops.join('\n')
    objects.set(
      contentObjId,
      `<< /Length ${Buffer.byteLength(streamBody, 'latin1')} >>\nstream\n${streamBody}\nendstream`,
    )
    objects.set(
      pageObjId,
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${contentObjId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
    )
  }

  objects.set(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
  objects.set(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)
  objects.set(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets: number[] = [0]
  let currentOffset = chunks[0]!.byteLength

  for (let id = 1; id <= objectCount; id += 1) {
    offsets.push(currentOffset)
    const body = `${id} 0 obj\n${objects.get(id)!}\nendobj\n`
    const buf = Buffer.from(body, 'latin1')
    chunks.push(buf)
    currentOffset += buf.byteLength
  }

  const xrefOffset = currentOffset
  const xrefLines = [`xref\n0 ${objectCount + 1}\n0000000000 65535 f \n`]
  for (let id = 1; id <= objectCount; id += 1) {
    xrefLines.push(`${String(offsets[id]!).padStart(10, '0')} 00000 n \n`)
  }
  xrefLines.push(`trailer << /Size ${objectCount + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)
  chunks.push(Buffer.from(xrefLines.join(''), 'latin1'))
  return Buffer.concat(chunks)
}

/** 构造任意尺寸且带纹理噪声的合法 PNG（可稳定超过 8 KB 门槛，不会被小图过滤误杀）。 */
export function makeTexturedPngBuffer(width = 160, height = 160, seed = 1): Buffer {
  const raw = new Uint8Array(width * height * 3)
  let state = (seed >>> 0) || 1
  for (let i = 0; i < raw.length; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    raw[i] = (state >>> 24) & 0xff
  }
  return Buffer.from(encodeRawPdfImageToPng({ width, height, kind: 2, data: raw }))
}

/** 构造纯色小图 PNG（压缩后约数百字节，用于验证 <64px 或 <8KB 小图过滤）。 */
export function makeSolidPngBuffer(width = 128, height = 128, rgb: readonly [number, number, number] = [40, 110, 210]): Buffer {
  const raw = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i += 1) {
    raw[i * 3] = rgb[0]
    raw[i * 3 + 1] = rgb[1]
    raw[i * 3 + 2] = rgb[2]
  }
  return Buffer.from(encodeRawPdfImageToPng({ width, height, kind: 2, data: raw }))
}

/**
 * 构造真实内嵌 RGB 图像 XObject 的扫描/混合 PDF（可被 pdf.js getOperatorList 提取）。
 * 支持通过单页定制 `{ text?, hasImage?, rotate? }` 测试 30 字阈值、页面旋转与混合排版，也支持 300 页共享 XObject 极速生成。
 * 图像包含红（左上）、绿（右上）、蓝（左下）、白（右下）四象限以验证旋转方向像素级正确性。
 */
export function makeMixedPdfBuffer(
  pages: ReadonlyArray<{ text?: string; hasImage?: boolean; rotate?: 0 | 90 | 180 | 270 }>,
  options: { readonly imageWidth?: number; readonly imageHeight?: number } = {},
): Buffer {
  const width = options.imageWidth ?? 140
  const height = options.imageHeight ?? 100
  const halfW = Math.floor(width / 2)
  const halfH = Math.floor(height / 2)
  const rawRgb = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 3
      const top = y < halfH
      const left = x < halfW
      if (top && left) {
        rawRgb[idx] = 240
        rawRgb[idx + 1] = 20
        rawRgb[idx + 2] = 20
      } else if (top && !left) {
        rawRgb[idx] = 20
        rawRgb[idx + 1] = 220
        rawRgb[idx + 2] = 40
      } else if (!top && left) {
        rawRgb[idx] = 20
        rawRgb[idx + 1] = 60
        rawRgb[idx + 2] = 240
      } else {
        rawRgb[idx] = 245
        rawRgb[idx + 1] = 245
        rawRgb[idx + 2] = 245
      }
    }
  }
  const compressedImg = deflateSync(rawRgb)

  // obj 1: Catalog, obj 2: Pages, obj 3: Font, obj 4: Shared Image XObject
  const sharedImageId = 4
  const fontId = 3
  const objects = new Map<number, Buffer>()
  const pageIds: number[] = []
  let nextId = 5

  for (const spec of pages) {
    const pageObjId = nextId
    const contentObjId = nextId + 1
    nextId += 2
    pageIds.push(pageObjId)

    const ops: string[] = []
    if (spec.hasImage !== false) {
      ops.push('q 500 0 0 360 56 360 cm /Im0 Do Q')
    }
    if (spec.text !== undefined && spec.text.length > 0) {
      ops.push('BT', '/F1 12 Tf', '72 280 Td', '14 TL')
      const lines = spec.text.split(/\r?\n/u)
      lines.forEach((line, idx) => {
        if (idx > 0) ops.push('T*')
        ops.push(`(${escapePdfString(line)}) Tj`)
      })
      ops.push('ET')
    }
    const streamBody = ops.join('\n')
    objects.set(
      contentObjId,
      Buffer.from(`<< /Length ${Buffer.byteLength(streamBody, 'latin1')} >>\nstream\n${streamBody}\nendstream`, 'latin1'),
    )
    const resources = spec.hasImage !== false
      ? `<< /Font << /F1 ${fontId} 0 R >> /XObject << /Im0 ${sharedImageId} 0 R >> >>`
      : `<< /Font << /F1 ${fontId} 0 R >> >>`
    const rotateField = spec.rotate !== undefined && spec.rotate !== 0
      ? ` /Rotate ${spec.rotate}`
      : ''
    objects.set(
      pageObjId,
      Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]${rotateField} /Contents ${contentObjId} 0 R /Resources ${resources} >>`, 'latin1'),
    )
  }

  objects.set(1, Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1'))
  objects.set(2, Buffer.from(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`, 'latin1'))
  objects.set(fontId, Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'latin1'))
  objects.set(
    sharedImageId,
    Buffer.concat([
      Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressedImg.byteLength} >>\nstream\n`, 'latin1'),
      compressedImg,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  )

  const totalObj = nextId - 1
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'latin1')]
  const offsets: number[] = [0]
  let currentOffset = chunks[0]!.byteLength
  for (let id = 1; id <= totalObj; id += 1) {
    offsets.push(currentOffset)
    const head = Buffer.from(`${id} 0 obj\n`, 'latin1')
    const tail = Buffer.from('\nendobj\n', 'latin1')
    const body = objects.get(id)!
    chunks.push(head, body, tail)
    currentOffset += head.byteLength + body.byteLength + tail.byteLength
  }
  const xrefOffset = currentOffset
  const xrefLines = [`xref\n0 ${totalObj + 1}\n0000000000 65535 f \n`]
  for (let id = 1; id <= totalObj; id += 1) {
    xrefLines.push(`${String(offsets[id]!).padStart(10, '0')} 00000 n \n`)
  }
  xrefLines.push(`trailer << /Size ${totalObj + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)
  chunks.push(Buffer.from(xrefLines.join(''), 'latin1'))
  return Buffer.concat(chunks)
}

export function makeScannedPdfBuffer(
  pageCount: number,
  options: { readonly imageWidth?: number; readonly imageHeight?: number } = {},
): Buffer {
  return makeMixedPdfBuffer(
    Array.from({ length: pageCount }, () => ({ hasImage: true })),
    options,
  )
}

export function makeEncryptedPdfBuffer(): Buffer {
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj\n',
    '4 0 obj << /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O (aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa) /U (bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb) >> endobj\n',
  ]
  const header = '%PDF-1.4\n'
  let offset = header.length
  const offsets = [0]
  for (const obj of objects) {
    offsets.push(offset)
    offset += obj.length
  }
  const xrefOffset = offset
  const xref = [
    'xref\n0 5\n0000000000 65535 f \n',
    ...offsets.slice(1).map((pos) => `${String(pos).padStart(10, '0')} 00000 n \n`),
    'trailer << /Size 5 /Root 1 0 R /Encrypt 4 0 R /ID [<00112233445566778899AABBCCDDEEFF><00112233445566778899AABBCCDDEEFF>] >>\n',
    `startxref\n${xrefOffset}\n%%EOF\n`,
  ].join('')
  return Buffer.from(header + objects.join('') + xref, 'latin1')
}

function escapeXml(text: string): string {
  return text
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;')
}

export function makeDocxBuffer(input: {
  sections: ReadonlyArray<{
    heading?: string
    paragraphs: readonly string[]
    table?: ReadonlyArray<readonly string[]>
    images?: ReadonlyArray<{ name: string; bytes: Uint8Array }>
  }>
}): Buffer {
  const files: Record<string, Uint8Array> = {}
  const bodyParts: string[] = []
  const docRels: string[] = []
  let imgRelSeq = 0

  for (const sec of input.sections) {
    if (sec.heading !== undefined) {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${escapeXml(sec.heading)}</w:t></w:r></w:p>`,
      )
    }
    for (const para of sec.paragraphs) {
      bodyParts.push(`<w:p><w:r><w:t>${escapeXml(para)}</w:t></w:r></w:p>`)
    }
    if (sec.images !== undefined && sec.images.length > 0) {
      for (const img of sec.images) {
        imgRelSeq += 1
        const rId = `rIdImg${imgRelSeq}`
        const mediaPath = `word/media/${img.name}`
        files[mediaPath] = new Uint8Array(img.bytes)
        docRels.push(
          `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${escapeXml(img.name)}"/>`,
        )
        bodyParts.push(
          `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
        )
      }
    }
    if (sec.table !== undefined && sec.table.length > 0) {
      const rowsXml = sec.table.map((row) => {
        const cellsXml = row.map(
          (cell) => `<w:tc><w:p><w:r><w:t>${escapeXml(cell)}</w:t></w:r></w:p></w:tc>`,
        ).join('')
        return `<w:tr>${cellsXml}</w:tr>`
      }).join('')
      bodyParts.push(`<w:tbl>${rowsXml}</w:tbl>`)
    }
  }

  const documentXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">',
    `<w:body>${bodyParts.join('')}<w:sectPr/></w:body>`,
    '</w:document>',
  ].join('')

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Default Extension="jpg" ContentType="image/jpeg"/>',
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
    '</Types>',
  ].join('')

  const rels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>',
    '</Relationships>',
  ].join('')

  files['[Content_Types].xml'] = Buffer.from(contentTypes, 'utf8')
  files['_rels/.rels'] = Buffer.from(rels, 'utf8')
  files['word/document.xml'] = Buffer.from(documentXml, 'utf8')
  if (docRels.length > 0) {
    files['word/_rels/document.xml.rels'] = Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${docRels.join('')}</Relationships>`,
      'utf8',
    )
  }

  return Buffer.from(zipSync(files))
}

export async function makeXlsxBuffer(
  sheets: ReadonlyArray<{
    name: string
    rows: ReadonlyArray<ReadonlyArray<string | number | { formula: string; result?: string | number | boolean }>>
  }>,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name)
    for (const row of s.rows) {
      ws.addRow(row.map((cell) => (typeof cell === 'object' && cell !== null ? { formula: cell.formula, result: cell.result } : cell)))
    }
  }
  const out = await wb.xlsx.writeBuffer()
  return Buffer.from(out as ArrayBuffer)
}

export function makePptxBuffer(
  slides: ReadonlyArray<{
    title?: string
    body?: readonly string[]
    notes?: string
    images?: ReadonlyArray<{ name: string; bytes: Uint8Array }>
  }>,
): Buffer {
  const files: Record<string, Uint8Array> = {}
  const presSldIds: string[] = []
  const presRels: string[] = []
  const ctOverrides: string[] = [
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
  ]

  slides.forEach((slide, idx) => {
    const n = idx + 1
    const rId = `rId${n}`
    presSldIds.push(`<p:sldId id="${256 + n}" r:id="${rId}"/>`)
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${n}.xml"/>`,
    )
    ctOverrides.push(
      `<Override PartName="/ppt/slides/slide${n}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    )

    const shapes: string[] = []
    if (slide.title !== undefined) {
      shapes.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${escapeXml(slide.title)}</a:t></a:r></a:p></p:txBody></p:sp>`,
      )
    }
    if (slide.body !== undefined && slide.body.length > 0) {
      const paras = slide.body
        .map((line) => `<a:p><a:r><a:t>${escapeXml(line)}</a:t></a:r></a:p>`)
        .join('')
      shapes.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:txBody><a:bodyPr/><a:lstStyle/>${paras}</p:txBody></p:sp>`,
      )
    }

    const slideRels: string[] = []
    if (slide.images !== undefined && slide.images.length > 0) {
      slide.images.forEach((img, imgIdx) => {
        const imgRid = `rIdImg${imgIdx + 1}`
        const mediaPath = `ppt/media/${img.name}`
        files[mediaPath] = new Uint8Array(img.bytes)
        slideRels.push(
          `<Relationship Id="${imgRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${escapeXml(img.name)}"/>`,
        )
        shapes.push(
          `<p:pic><p:nvPicPr><p:cNvPr id="${10 + imgIdx}" name="Picture ${imgIdx + 1}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${imgRid}"/></p:blipFill><p:spPr/></p:pic>`,
        )
      })
    }

    files[`ppt/slides/slide${n}.xml`] = Buffer.from(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
      + '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld></p:sld>`,
      'utf8',
    )

    if (slide.notes !== undefined) {
      slideRels.push(
        `<Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${n}.xml"/>`,
      )
      files[`ppt/notesSlides/notesSlide${n}.xml`] = Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">'
        + `<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${escapeXml(slide.notes)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
        'utf8',
      )
    }

    if (slideRels.length > 0) {
      files[`ppt/slides/_rels/slide${n}.xml.rels`] = Buffer.from(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRels.join('')}</Relationships>`,
        'utf8',
      )
    }
  })

  files['[Content_Types].xml'] = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Default Extension="png" ContentType="image/png"/>'
    + '<Default Extension="jpg" ContentType="image/jpeg"/>'
    + `${ctOverrides.join('')}</Types>`,
    'utf8',
  )
  files['_rels/.rels'] = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
    + '</Relationships>',
    'utf8',
  )
  files['ppt/presentation.xml'] = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `<p:sldIdLst>${presSldIds.join('')}</p:sldIdLst></p:presentation>`,
    'utf8',
  )
  files['ppt/_rels/presentation.xml.rels'] = Buffer.from(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join('')}</Relationships>`,
    'utf8',
  )

  return Buffer.from(zipSync(files))
}

export interface CustomZipInputEntry {
  readonly rawNameBytes: Uint8Array
  readonly data: Uint8Array
  readonly flags?: number
  readonly method?: 0 | 8
  readonly versionMadeBy?: number
  readonly externalAttrs?: number
  readonly declaredUncompressedSize?: number
}

export function makeCustomZipBuffer(entries: readonly CustomZipInputEntry[]): Buffer {
  const localParts: Buffer[] = []
  const cdParts: Buffer[] = []
  let localOffset = 0

  for (const item of entries) {
    const flags = item.flags ?? 0x0800 // 默认 UTF-8
    const method = item.method ?? 8
    const compressed = method === 8 ? deflateRawSync(item.data, { level: 9 }) : Buffer.from(item.data)
    const nameBuf = Buffer.from(item.rawNameBytes)
    const uncompressedSize = item.declaredUncompressedSize ?? item.data.byteLength

    const lfh = Buffer.alloc(30 + nameBuf.byteLength)
    lfh.writeUInt32LE(0x04034b50, 0)
    lfh.writeUInt16LE(20, 4)
    lfh.writeUInt16LE(flags, 6)
    lfh.writeUInt16LE(method, 8)
    lfh.writeUInt16LE(0, 10)
    lfh.writeUInt16LE(0, 12)
    lfh.writeUInt32LE(0, 14)
    lfh.writeUInt32LE(compressed.byteLength, 18)
    lfh.writeUInt32LE(uncompressedSize, 22)
    lfh.writeUInt16LE(nameBuf.byteLength, 26)
    lfh.writeUInt16LE(0, 28)
    nameBuf.copy(lfh, 30)

    const cdfh = Buffer.alloc(46 + nameBuf.byteLength)
    cdfh.writeUInt32LE(0x02014b50, 0)
    cdfh.writeUInt16LE(item.versionMadeBy ?? (3 << 8), 4)
    cdfh.writeUInt16LE(20, 6)
    cdfh.writeUInt16LE(flags, 8)
    cdfh.writeUInt16LE(method, 10)
    cdfh.writeUInt16LE(0, 12)
    cdfh.writeUInt16LE(0, 14)
    cdfh.writeUInt32LE(0, 16)
    cdfh.writeUInt32LE(compressed.byteLength, 20)
    cdfh.writeUInt32LE(uncompressedSize, 24)
    cdfh.writeUInt16LE(nameBuf.byteLength, 28)
    cdfh.writeUInt16LE(0, 30)
    cdfh.writeUInt16LE(0, 32)
    cdfh.writeUInt16LE(0, 34)
    cdfh.writeUInt16LE(0, 36)
    cdfh.writeUInt32LE((item.externalAttrs ?? 0) >>> 0, 38)
    cdfh.writeUInt32LE(localOffset, 42)
    nameBuf.copy(cdfh, 46)

    localParts.push(lfh, compressed)
    cdParts.push(cdfh)
    localOffset += lfh.byteLength + compressed.byteLength
  }

  const cdBuf = Buffer.concat(cdParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.byteLength, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, cdBuf, eocd])
}

const CCITT_MONOCHROME_PDF_BASE64 =
  'JVBERi0xLjQKJSBjcmVhdGVkIGJ5IFBpbGxvdyBQREYgZHJpdmVyCjQgMCBvYmo8PAovVHlwZSAvQ2F0YWxvZwovUGFnZXMgNSAwIFIKPj5lbmRvYmoKNSAwIG9iajw8Ci9UeXBlIC9QYWdlcwovQ291bnQgMQovS2lkcyBbIDIgMCBSIF0KPj5lbmRvYmoKMSAwIG9iajw8Ci9UeXBlIC9YT2JqZWN0Ci9TdWJ0eXBlIC9JbWFnZQovV2lkdGggMjQwCi9IZWlnaHQgMTYwCi9GaWx0ZXIgWyAvQ0NJVFRGYXhEZWNvZGUgXQovRGVjb2RlUGFybXMgWyA8PAovSyAtMQovQmxhY2tJczEgdHJ1ZQovQ29sdW1ucyAyNDAKL1Jvd3MgMTYwCj4+IF0KL0JpdHNQZXJDb21wb25lbnQgMQovQ29sb3JTcGFjZSAvRGV2aWNlR3JheQovTGVuZ3RoIDI4NAo+PnN0cmVhbQomoZIMn//////IaN1/////////////5DN2k///+bA8M/////////////////////////////////////////////////H///////////////////////////////////////////////////////+P//H//lcLDfJqGSDJ//gAgAgACwAAAQMAAQAAAPAAAAABAQMAAQAAAKAAAAACAQMAAQAAAAEAAAADAQMAAQAAAAQAAAAGAQMAAQAAAAEAAAARAQQAAQAAAAgAAAAWAQMAAQAAAKAAAAAXAQQAAQAAAIEAAAAaAQUAAQAAABQBAAAbAQUAAQAAABwBAAAcAQMAAQAAAAEAAAAAAAAAlgAAAAEAAACWAAAAAQAAAAplbmRzdHJlYW0KZW5kb2JqCjIgMCBvYmo8PAovUmVzb3VyY2VzIDw8Ci9Qcm9jU2V0IFsgL1BERiAvSW1hZ2VCIF0KL1hPYmplY3QgPDwKL2ltYWdlIDEgMCBSCj4+Cj4+Ci9NZWRpYUJveCBbIDAgMCAxMTUuMiA3Ni44IF0KL0NvbnRlbnRzIDMgMCBSCi9UeXBlIC9QYWdlCi9QYXJlbnQgNSAwIFIKPj5lbmRvYmoKMyAwIG9iajw8Ci9MZW5ndGggNDYKPj5zdHJlYW0KcSAxMTUuMjAwMDAwIDAgMCA3Ni44MDAwMDAgMCAwIGNtIC9pbWFnZSBEbyBRCgplbmRzdHJlYW0KZW5kb2JqCjYgMCBvYmo8PAovQ3JlYXRpb25EYXRlIChEOjIwMjYxMjA4MDczMTU1WikKL01vZERhdGUgKEQ6MjAyNjEyMDgwNzMxNTVaKQo+PmVuZG9iagp4cmVmCjAgNwowMDAwMDAwMDAwIDY1NTM2IGYgCjAwMDAwMDAxNDQgMDAwMDAgbiAKMDAwMDAwMDY3MCAwMDAwMCBuIAowMDAwMDAwODMxIDAwMDAwIG4gCjAwMDAwMDAwNDAgMDAwMDAgbiAKMDAwMDAwMDA4NyAwMDAwMCBuIAowMDAwMDAwOTI1IDAwMDAwIG4gCnRyYWlsZXIKPDwKL1Jvb3QgNCAwIFIKL1NpemUgNwovSW5mbyA2IDAgUgo+PgpzdGFydHhyZWYKMTAwNwolJUVPRg=='

export function makeCcittMonochromeScannedPdfBuffer(): Buffer {
  return Buffer.from(CCITT_MONOCHROME_PDF_BASE64, 'base64')
}
