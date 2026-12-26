import { parentPort, workerData } from 'node:worker_threads'
import { extractPdfScannedPageImages, type ExtractedPdfPageImages } from './image-extract.ts'
import { parseDocumentBytes, type ParseLimits } from './parsers.ts'
import { DocumentReadError } from './sniff.ts'
import type { DocumentErrorCode, ParsedDocument } from './contract.ts'


export interface WorkerParsePayload {
  readonly op?: 'parse'
  readonly attachmentId: string
  readonly name: string
  readonly bytes: Uint8Array
  readonly limits?: ParseLimits
}

export interface WorkerExtractPdfImagesPayload {
  readonly op: 'extract-pdf-images'
  readonly attachmentId: string
  readonly bytes: Uint8Array
  readonly pages: readonly number[]
  readonly maxImagesPerPage?: number
}

export type WorkerPayload = WorkerParsePayload | WorkerExtractPdfImagesPayload

export type WorkerResponse =
  | { readonly ok: true; readonly doc: ParsedDocument }
  | { readonly ok: true; readonly pageImages: ExtractedPdfPageImages[] }
  | {
      readonly ok: false
      readonly code: DocumentErrorCode
      readonly message: string
      readonly technicalDetail?: string
    }

async function runWorker(): Promise<void> {
  const port = parentPort
  if (port === null) return
  const payload = workerData as WorkerPayload
  try {
    const bytes = payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes)
    if (payload.op === 'extract-pdf-images') {
      const pageImages = await extractPdfScannedPageImages(bytes, payload.pages, {
        ...(payload.maxImagesPerPage === undefined ? {} : { maxImagesPerPage: payload.maxImagesPerPage }),
      })
      port.postMessage({ ok: true, pageImages } satisfies WorkerResponse)
      return
    }
    const doc = await parseDocumentBytes({
      attachmentId: payload.attachmentId,
      name: payload.name,
      bytes,
      ...(payload.limits === undefined ? {} : { limits: payload.limits }),
    })
    port.postMessage({ ok: true, doc } satisfies WorkerResponse)
  } catch (error) {
    if (error instanceof DocumentReadError) {
      port.postMessage({
        ok: false,
        code: error.code,
        message: error.userMessage,
        ...(error.technicalDetail === undefined ? {} : { technicalDetail: error.technicalDetail }),
      } satisfies WorkerResponse)
      return
    }
    const detail = error instanceof Error ? error.message : String(error)
    port.postMessage({
      ok: false,
      code: 'PARSE_FAILED',
      message: '文件读取失败，请确认文件未损坏且格式受支持',
      technicalDetail: detail,
    } satisfies WorkerResponse)
  }
}

void runWorker()
