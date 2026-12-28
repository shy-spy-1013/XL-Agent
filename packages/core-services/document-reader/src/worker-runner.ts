import { Worker } from 'node:worker_threads'
import { DEFAULT_PARSE_TIMEOUT_MS, type ParsedDocument } from './contract.ts'
import type { ExtractedPdfPageImages } from './image-extract.ts'
import type {
  WorkerExtractPdfImagesPayload,
  WorkerParsePayload,
  WorkerPayload,
  WorkerResponse,
} from './parse-worker.ts'
import type { ParseLimits } from './parsers.ts'
import { DocumentReadError } from './sniff.ts'


export type ParseInWorkerFn = (input: {
  readonly attachmentId: string
  readonly name: string
  readonly bytes: Uint8Array
  readonly limits?: ParseLimits
  readonly timeoutMs: number
}) => Promise<ParsedDocument>

const WORKER_SCRIPT_URL = new URL('./parse-worker.ts', import.meta.url)

function runWorkerTask<T>(
  workerData: WorkerPayload,
  timeoutMs: number,
  extractSuccess: (response: WorkerResponse) => T | undefined,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const failure = (error: unknown) => new DocumentReadError(
      'PARSE_FAILED', '文件解析器意外中断，请稍后重试',
      error instanceof Error ? error.message : String(error), { cause: error },
    )
    let worker: Worker
    try {
      worker = new Worker(WORKER_SCRIPT_URL, { workerData, execArgv: [] })
    } catch (error) {
      reject(failure(error))
      return
    }

    let settled = false
    const finish = (terminate = true): boolean => {
      if (settled) return false
      settled = true
      clearTimeout(timer)
      worker.off('message', onMessage)
      // terminate 异步结束。直到 exit 仍要接收 error，否则迟到的异常会抛到主线程。
      if (terminate) {
        try { void worker.terminate().catch(() => {}) } catch { /* 线程已退出 */ }
      }
      return true
    }
    const timer = setTimeout(() => {
      if (!finish()) return
      reject(new DocumentReadError(
        'PARSE_TIMEOUT',
        `文件读取超时（超过 ${Math.max(1, Math.round(timeoutMs / 1000))} 秒），请拆分或精简后重试`,
        `worker parse timeout after ${timeoutMs}ms`,
      ))
    }, timeoutMs)
    timer.unref?.()

    const onMessage = (response: WorkerResponse): void => {
      if (!finish()) return
      if (response?.ok === true) {
        const value = extractSuccess(response)
        if (value !== undefined && value !== null) {
          resolve(value)
          return
        }
      } else if (response?.ok === false && typeof response.code === 'string' && typeof response.message === 'string') {
        reject(new DocumentReadError(response.code, response.message, response.technicalDetail))
        return
      }
      reject(new DocumentReadError('PARSE_FAILED', '文件解析器返回了意外结果', 'unexpected worker payload'))
    }
    const onError = (error: unknown): void => {
      if (finish()) reject(failure(error))
    }
    worker.once('message', onMessage)
    worker.on('error', onError)
    worker.once('exit', code => {
      worker.off('error', onError)
      if (!finish(false)) return
      reject(new DocumentReadError(
        'PARSE_FAILED', '文件解析进程提前退出，请稍后重试', `worker exited with code ${String(code)}`,
      ))
    })
  })
}

export async function runParseInWorker(input: {
  readonly attachmentId: string
  readonly name: string
  readonly bytes: Uint8Array
  readonly limits?: ParseLimits
  readonly timeoutMs?: number
}): Promise<ParsedDocument> {
  const timeoutMs = Math.max(1, Math.trunc(input.timeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS))
  const workerData: WorkerParsePayload = {
    op: 'parse',
    attachmentId: input.attachmentId,
    name: input.name,
    bytes: input.bytes,
    ...(input.limits === undefined ? {} : { limits: input.limits }),
  }
  return runWorkerTask(workerData, timeoutMs, (res) => (res.ok && 'doc' in res ? res.doc : undefined))
}

export async function runExtractPdfImagesInWorker(input: {
  readonly attachmentId: string
  readonly bytes: Uint8Array
  readonly pages: readonly number[]
  readonly maxImagesPerPage?: number
  readonly timeoutMs?: number
}): Promise<ExtractedPdfPageImages[]> {
  const timeoutMs = Math.max(1, Math.trunc(input.timeoutMs ?? DEFAULT_PARSE_TIMEOUT_MS))
  const workerData: WorkerExtractPdfImagesPayload = {
    op: 'extract-pdf-images',
    attachmentId: input.attachmentId,
    bytes: input.bytes,
    pages: input.pages,
    ...(input.maxImagesPerPage === undefined ? {} : { maxImagesPerPage: input.maxImagesPerPage }),
  }
  return runWorkerTask(workerData, timeoutMs, (res) => (res.ok && 'pageImages' in res ? res.pageImages : undefined))
}

export async function runWithTimeoutGuard<T>(
  work: () => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const effectiveTimeout = Math.max(1, Math.trunc(timeoutMs))
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      reject(
        new DocumentReadError(
          'PARSE_TIMEOUT',
          `文件读取超时（超过 ${Math.max(1, Math.round(effectiveTimeout / 1000))} 秒），请拆分或精简后重试`,
          `timeout after ${effectiveTimeout}ms`,
        ),
      )
    }, effectiveTimeout)
    timer.unref?.()
    Promise.resolve().then(work).then(
      (result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      },
      (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}
