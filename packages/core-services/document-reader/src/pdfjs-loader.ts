import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'


const require = createRequire(import.meta.url)

export interface PdfJsModuleLike {
  readonly GlobalWorkerOptions: { workerSrc: string }
  readonly OPS: {
    readonly paintImageXObject?: number
    readonly paintInlineImageXObject?: number
    readonly paintImageXObjectRepeat?: number
  }
  getDocument(src: Record<string, unknown>): {
    readonly promise: Promise<unknown>
    destroy(): Promise<void> | void
  }
}

let cachedPdfJs: PdfJsModuleLike | undefined
let cachedWasmUrl: string | undefined

export function resolvePdfJsWasmUrl(): string {
  if (cachedWasmUrl !== undefined) return cachedWasmUrl
  const pkgJsonPath = require.resolve('pdfjs-dist/package.json')
  const wasmDir = join(dirname(pkgJsonPath), 'wasm')
  cachedWasmUrl = wasmDir.endsWith(sep) ? wasmDir : `${wasmDir}${sep}`
  return cachedWasmUrl
}

export async function loadPdfJsOffline(): Promise<PdfJsModuleLike> {
  if (cachedPdfJs !== undefined) return cachedPdfJs
  const modulePath = require.resolve('pdfjs-dist/legacy/build/pdf.mjs')
  const workerPath = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')
  const mod = (await import(pathToFileURL(modulePath).href)) as unknown as PdfJsModuleLike
  mod.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href
  cachedPdfJs = mod
  return mod
}

export function buildOfflinePdfDocumentOptions(bytes: Uint8Array): Record<string, unknown> {
  return {
    data: new Uint8Array(bytes),
    wasmUrl: resolvePdfJsWasmUrl(),
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    useWorkerFetch: false,
    verbosity: 0,
  }
}
