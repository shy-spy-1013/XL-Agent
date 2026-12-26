import {
  MAX_IMAGES_PER_PDF_PAGE,
  MIN_EMBEDDED_IMAGE_SIDE_PX,
  type DocumentImageMediaType,
} from './contract.ts'
import { encodeRawPdfImageToPng, probeRasterImageHeader } from './image-utils.ts'
import { buildOfflinePdfDocumentOptions, loadPdfJsOffline } from './pdfjs-loader.ts'
import { preflightOoxmlZip } from './zip-safe.ts'


interface PdfRawImageObj {
  readonly width?: unknown
  readonly height?: unknown
  readonly kind?: unknown
  readonly data?: unknown
}

interface PdfObjsStoreLike {
  has?(name: string): boolean
  get(name: string, callback?: (data: PdfRawImageObj | null) => void): PdfRawImageObj | undefined
}

interface PdfPageLike {
  readonly rotate?: number
  readonly objs: PdfObjsStoreLike
  readonly commonObjs: PdfObjsStoreLike
  getOperatorList(): Promise<{
    readonly fnArray: readonly number[] | ArrayLike<number>
    readonly argsArray: readonly unknown[]
  }>
}

interface PdfDocumentLike {
  readonly numPages: number
  getPage(pageNumber: number): Promise<PdfPageLike>
}

interface PdfLoadingTaskLike {
  readonly promise: Promise<PdfDocumentLike>
  destroy(): Promise<void> | void
}

async function resolvePdfObj(store: PdfObjsStoreLike, name: string, timeoutMs = 4_000): Promise<PdfRawImageObj | null> {
  return new Promise<PdfRawImageObj | null>((resolve) => {
    let settled = false
    const finish = (val: PdfRawImageObj | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(val)
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    timer.unref?.()
    try {
      const syncVal = store.get(name, (resolvedVal) => {
        finish(resolvedVal ?? null)
      })
      if (syncVal !== undefined && syncVal !== null) {
        finish(syncVal)
      }
    } catch {
      finish(null)
    }
  })
}

export interface ExtractedRasterImage {
  readonly sourcePath: string
  readonly name: string
  readonly mediaType: DocumentImageMediaType
  readonly bytes: Uint8Array
  readonly width: number
  readonly height: number
}

export interface ExtractedPdfPageImages {
  readonly page: number
  readonly images: readonly ExtractedRasterImage[]
}

export async function extractPdfScannedPageImages(
  bytes: Uint8Array,
  pages: readonly number[],
  options: { readonly maxImagesPerPage?: number; readonly minSidePx?: number } = {},
): Promise<ExtractedPdfPageImages[]> {
  const uniquePages = [...new Set(pages.map((n) => Math.trunc(n)).filter((n) => Number.isInteger(n) && n >= 1))]
    .sort((a, b) => a - b)
  if (uniquePages.length === 0) return []

  const maxImagesPerPage = Math.max(1, options.maxImagesPerPage ?? MAX_IMAGES_PER_PDF_PAGE)
  const minSidePx = Math.max(1, options.minSidePx ?? MIN_EMBEDDED_IMAGE_SIDE_PX)
  const pdfjs = await loadPdfJsOffline()

  let task: PdfLoadingTaskLike | undefined
  try {
    task = pdfjs.getDocument(buildOfflinePdfDocumentOptions(bytes)) as unknown as PdfLoadingTaskLike
    const doc = await task.promise
    const opPaintImage = pdfjs.OPS.paintImageXObject ?? 85
    const opPaintInline = pdfjs.OPS.paintInlineImageXObject ?? 86
    const opPaintRepeat = pdfjs.OPS.paintImageXObjectRepeat ?? 88

    const results: ExtractedPdfPageImages[] = []
    for (const pageNum of uniquePages) {
      if (pageNum > doc.numPages) {
        results.push({ page: pageNum, images: [] })
        continue
      }
      const page = await doc.getPage(pageNum)
      const pageRotate = typeof page.rotate === 'number'
        ? (((Math.trunc(page.rotate) % 360) + 360) % 360)
        : 0
      const ops = await page.getOperatorList()
      const seenNames = new Set<string>()
      const rawCandidates: Array<{
        key: string
        width: number
        height: number
        kind: number
        data: Uint8Array | Uint8ClampedArray
      }> = []

      for (let i = 0; i < ops.fnArray.length; i += 1) {
        const fn = ops.fnArray[i]
        const args = ops.argsArray[i]
        let imgObj: PdfRawImageObj | null = null
        let key = ''

        if ((fn === opPaintImage || fn === opPaintRepeat) && Array.isArray(args) && typeof args[0] === 'string') {
          const objName = args[0]
          if (seenNames.has(objName)) continue
          seenNames.add(objName)
          key = objName
          const targetStore = objName.startsWith('g_') ? page.commonObjs : page.objs
          imgObj = await resolvePdfObj(targetStore, objName)
        } else if (fn === opPaintInline && Array.isArray(args) && typeof args[0] === 'object' && args[0] !== null) {
          key = `inline_${i}`
          imgObj = args[0] as PdfRawImageObj
        } else {
          continue
        }

        if (imgObj === null) continue
        const width = typeof imgObj.width === 'number' ? Math.trunc(imgObj.width) : 0
        const height = typeof imgObj.height === 'number' ? Math.trunc(imgObj.height) : 0
        const kind = typeof imgObj.kind === 'number' ? Math.trunc(imgObj.kind) : 0
        const data = imgObj.data
        if (width < minSidePx || height < minSidePx) continue
        if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) continue
        if (kind !== 1 && kind !== 2 && kind !== 3) continue
        rawCandidates.push({ key, width, height, kind, data })
      }

      rawCandidates.sort((a, b) => (b.width * b.height) - (a.width * a.height))
      const swapDimensions = pageRotate === 90 || pageRotate === 270
      const encoded: ExtractedRasterImage[] = []
      for (const candidate of rawCandidates.slice(0, maxImagesPerPage)) {
        try {
          const pngBytes = encodeRawPdfImageToPng({
            width: candidate.width,
            height: candidate.height,
            kind: candidate.kind,
            data: candidate.data,
            rotate: pageRotate,
          })
          encoded.push({
            sourcePath: `pdf:p${pageNum}:${candidate.key}`,
            name: `page-${pageNum}-${encoded.length + 1}.png`,
            mediaType: 'image/png',
            bytes: pngBytes,
            width: swapDimensions ? candidate.height : candidate.width,
            height: swapDimensions ? candidate.width : candidate.height,
          })
        } catch {
          // 跳过无法编码的特殊色域对象，继续尝试同页其它图片。
        }
      }
      results.push({ page: pageNum, images: encoded })
    }
    return results
  } finally {
    if (task !== undefined) {
      try {
        await task.destroy()
      } catch {
        // ignore
      }
    }
  }
}

export function extractOoxmlMediaImages(
  bytes: Uint8Array,
  entryPrefix: 'word/' | 'ppt/',
  mediaPaths: readonly string[],
): ExtractedRasterImage[] {
  const uniquePaths = [...new Set(mediaPaths.filter((p) => p.length > 0))]
  if (uniquePaths.length === 0) return []
  const zip = preflightOoxmlZip(bytes, entryPrefix)
  const fileMap = new Map<string, Uint8Array>(zip.entries.map((entry) => [entry.path, entry.bytes]))

  const extracted: ExtractedRasterImage[] = []
  for (const mediaPath of uniquePaths) {
    const raw = fileMap.get(mediaPath)
    if (raw === undefined) continue
    const probed = probeRasterImageHeader(raw)
    if (probed === null) continue
    const leafName = mediaPath.split('/').at(-1) ?? 'image.png'
    extracted.push({
      sourcePath: mediaPath,
      name: leafName,
      mediaType: probed.mediaType,
      bytes: raw,
      width: probed.width,
      height: probed.height,
    })
  }
  return extracted
}
