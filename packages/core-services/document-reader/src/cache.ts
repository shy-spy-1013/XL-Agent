import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  PARSED_DOCUMENT_SCHEMA_VERSION,
  type ParsedDocument,
  type StoredImageRef,
} from './contract.ts'


const SHA256_ID_RE = /^sha256:([a-f0-9]{64})$/u

export function parsedCacheFilePath(cacheDir: string, attachmentId: string): string | null {
  const match = SHA256_ID_RE.exec(attachmentId.trim())
  if (match?.[1] === undefined) return null
  const hex = match[1]
  return join(cacheDir, hex.slice(0, 2), `${hex}.json`)
}

export function parsedImagesCacheFilePath(cacheDir: string, attachmentId: string): string | null {
  const match = SHA256_ID_RE.exec(attachmentId.trim())
  if (match?.[1] === undefined) return null
  const hex = match[1]
  return join(cacheDir, hex.slice(0, 2), `${hex}.images.json`)
}

export function visionTranscriptCacheFilePath(cacheDir: string, attachmentId: string): string | null {
  const match = SHA256_ID_RE.exec(attachmentId.trim())
  if (match?.[1] === undefined) return null
  const hex = match[1]
  return join(cacheDir, 'vision-transcripts', hex.slice(0, 2), `${hex}.json`)
}

function isValidCachedDocument(candidate: unknown, expectedId: string): candidate is ParsedDocument {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  if (record.schemaVersion !== PARSED_DOCUMENT_SCHEMA_VERSION) return false
  if (record.attachmentId !== expectedId) return false
  if (typeof record.name !== 'string' || record.name.length === 0) return false
  if (typeof record.bytes !== 'number' || !Number.isFinite(record.bytes)) return false
  if (typeof record.kind !== 'string' || typeof record.unitCount !== 'number' || typeof record.unitLabel !== 'string') {
    return false
  }
  if (!Array.isArray(record.segments) || !Array.isArray(record.truncationNotes)) return false
  return true
}

export interface ParsedDocumentImagesCache {
  readonly schemaVersion: 1
  readonly attachmentId: string
  readonly entries: Record<string, StoredImageRef[]>
}

function isValidStoredImageRef(value: unknown): value is StoredImageRef {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.attachmentId === 'string'
    && rec.attachmentId.startsWith('sha256:')
    && typeof rec.mediaType === 'string'
    && typeof rec.bytes === 'number'
    && typeof rec.width === 'number'
    && typeof rec.height === 'number'
  )
}

function isValidImagesCache(candidate: unknown, expectedId: string): candidate is ParsedDocumentImagesCache {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  if (record.schemaVersion !== 1 || record.attachmentId !== expectedId) return false
  if (typeof record.entries !== 'object' || record.entries === null || Array.isArray(record.entries)) return false
  for (const val of Object.values(record.entries as Record<string, unknown>)) {
    if (!Array.isArray(val) || !val.every(isValidStoredImageRef)) return false
  }
  return true
}

async function writeJsonAtomic0600(filePath: string, data: unknown): Promise<void> {
  const parent = dirname(filePath)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  try {
    await chmod(parent, 0o700)
  } catch {
    // ignore on platforms without posix chmod
  }
  const tmpPath = `${filePath}.tmp-${randomUUID()}`
  try {
    await writeFile(tmpPath, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 })
    try {
      await chmod(tmpPath, 0o600)
    } catch {
      // ignore
    }
    await rename(tmpPath, filePath)
    try {
      await chmod(filePath, 0o600)
    } catch {
      // ignore
    }
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function readParsedCache(cacheDir: string, attachmentId: string): Promise<ParsedDocument | undefined> {
  const filePath = parsedCacheFilePath(cacheDir, attachmentId)
  if (filePath === null) return undefined
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return isValidCachedDocument(parsed, attachmentId) ? parsed : undefined
  } catch {
    return undefined
  }
}

export async function writeParsedCache(cacheDir: string, doc: ParsedDocument): Promise<void> {
  const filePath = parsedCacheFilePath(cacheDir, doc.attachmentId)
  if (filePath === null) return
  await writeJsonAtomic0600(filePath, doc)
}

export async function readImagesCache(
  cacheDir: string,
  attachmentId: string,
): Promise<ParsedDocumentImagesCache | undefined> {
  const filePath = parsedImagesCacheFilePath(cacheDir, attachmentId)
  if (filePath === null) return undefined
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return isValidImagesCache(parsed, attachmentId) ? parsed : undefined
  } catch {
    return undefined
  }
}

export async function writeImagesCache(
  cacheDir: string,
  cache: ParsedDocumentImagesCache,
): Promise<void> {
  const filePath = parsedImagesCacheFilePath(cacheDir, cache.attachmentId)
  if (filePath === null) return
  await writeJsonAtomic0600(filePath, cache)
}

export interface CachedVisionTranscript {
  readonly schemaVersion: 1
  readonly attachmentId: string
  readonly model: string
  readonly text: string
  readonly createdAt: number
}

function isValidVisionTranscriptCache(
  candidate: unknown,
  expectedId: string,
): candidate is CachedVisionTranscript {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) return false
  const record = candidate as Record<string, unknown>
  return (
    record.schemaVersion === 1
    && record.attachmentId === expectedId
    && typeof record.model === 'string'
    && record.model.length > 0
    && typeof record.text === 'string'
    && record.text.length > 0
    && typeof record.createdAt === 'number'
    && Number.isFinite(record.createdAt)
  )
}

export async function readVisionTranscriptCache(
  cacheDir: string,
  attachmentId: string,
): Promise<CachedVisionTranscript | undefined> {
  const filePath = visionTranscriptCacheFilePath(cacheDir, attachmentId)
  if (filePath === null) return undefined
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return isValidVisionTranscriptCache(parsed, attachmentId) ? parsed : undefined
  } catch {
    return undefined
  }
}

export async function writeVisionTranscriptCache(
  cacheDir: string,
  entry: CachedVisionTranscript,
): Promise<void> {
  const filePath = visionTranscriptCacheFilePath(cacheDir, entry.attachmentId)
  if (filePath === null) return
  await writeJsonAtomic0600(filePath, entry)
}
