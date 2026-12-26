import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
// SQL 里直接写表名（字段权威矩阵的静态扫描按字面表名找写点），与 constants.ts 的 SESSION_FILES_TABLE 保持一致。
import type { EngineStore } from './engine-store.ts'
import { withImmediateTransaction } from './schema.ts'

export interface SessionFileRow {
  id: string
  groupId: string
  version: number
  sessionId: string
  name: string
  format: string
  mime: string
  size: number
  sha256: string
  relPath: string
  previewJson: string | null
  source: string
  toolCallId: string | null
  status: string
  createdAt: number
}

export interface InsertSessionFileInput {
  sessionId: string
  /** 修改出新版本时传原文件的 group；缺省 = 新文件（group = 自己的 id）。 */
  groupId?: string
  name: string
  format: string
  /** 磁盘扩展名（不含点）。 */
  extension: string
  mime: string
  bytes: Uint8Array
  previewJson: string | null
  source: string
  toolCallId?: string | null
  now: number
}

type Raw = Record<string, unknown>

const num = (value: unknown): number => (typeof value === 'bigint' ? Number(value) : Number(value))
const strOrNull = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))

function fromRow(row: Raw): SessionFileRow {
  return {
    id: String(row.id),
    groupId: String(row.group_id),
    version: num(row.version),
    sessionId: String(row.session_id),
    name: String(row.name),
    format: String(row.format),
    mime: String(row.mime),
    size: num(row.size),
    sha256: String(row.sha256),
    relPath: String(row.rel_path),
    previewJson: strOrNull(row.preview_json),
    source: String(row.source),
    toolCallId: strOrNull(row.tool_call_id),
    status: String(row.status),
    createdAt: num(row.created_at),
  }
}

function pathSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/gu, '_').slice(0, 120) || 'x'
}

/** 会话文件根目录（artifactsDir 下的独立子目录）。 */
export function sessionFilesRoot(store: EngineStore): string {
  return join(store.artifactsDir, 'session-files')
}

/**
 * 登记一个文件（新文件或同组下一版本）：先原子落盘，再在单事务里分配版本号并入库。
 * 同组已属于别的会话 → 抛错（跨对话改文件一律拒绝，服务层也会先拦）。
 */
export function insertSessionFile(store: EngineStore, input: InsertSessionFileInput): SessionFileRow {
  const id = `sf_${randomUUID().replace(/-/gu, '').slice(0, 16)}`
  const extension = pathSegment(input.extension.replace(/^\.+/u, '')).toLowerCase()
  const relPath = join('session-files', pathSegment(input.sessionId), `${id}.${extension}`)
  const absolute = join(store.artifactsDir, relPath)
  const directory = join(store.artifactsDir, 'session-files', pathSegment(input.sessionId))
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const temp = `${absolute}.tmp-${process.pid}`
  writeFileSync(temp, input.bytes, { mode: 0o600 })
  renameSync(temp, absolute)
  const sha256 = createHash('sha256').update(input.bytes).digest('hex')
  try {
    return withImmediateTransaction(store.db, () => {
      let groupId = id
      let version = 1
      if (input.groupId !== undefined) {
        const owner = store.db
          .prepare(`SELECT session_id, MAX(version) AS v FROM session_files WHERE group_id = ? GROUP BY session_id`)
          .all(input.groupId) as Raw[]
        if (owner.length === 0) throw new Error(`session file group ${input.groupId} not found`)
        if (owner.length > 1 || String(owner[0]!.session_id) !== input.sessionId) {
          throw new Error(`session file group ${input.groupId} belongs to another session`)
        }
        groupId = input.groupId
        version = num(owner[0]!.v) + 1
      }
      store.db
        .prepare(
          `INSERT INTO session_files (
             id, group_id, version, session_id, name, format, mime, size, sha256, rel_path,
             preview_json, source, tool_call_id, status, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          id, groupId, version, input.sessionId, input.name, input.format, input.mime, input.bytes.byteLength,
          sha256, relPath, input.previewJson, input.source, input.toolCallId ?? null, input.now,
        )
      return getSessionFile(store, id)!
    })
  } catch (error) {
    try {
      unlinkSync(absolute)
    } catch {
      // 落盘文件清理失败只留下孤儿文件，不影响库一致性。
    }
    throw error
  }
}

export function getSessionFile(store: EngineStore, id: string): SessionFileRow | undefined {
  const row = store.db.prepare(`SELECT * FROM session_files WHERE id = ?`).get(id) as Raw | undefined
  return row === undefined ? undefined : fromRow(row)
}

/** 一个对话的全部文件（每个版本一行），最新在前。 */
export function listSessionFiles(store: EngineStore, sessionId: string): SessionFileRow[] {
  return (store.db
    .prepare(`SELECT * FROM session_files WHERE session_id = ? ORDER BY created_at DESC, version DESC`)
    .all(sessionId) as Raw[]).map(fromRow)
}

/** 同一文件的全部版本（新 → 旧）。 */
export function listSessionFileVersions(store: EngineStore, groupId: string): SessionFileRow[] {
  return (store.db
    .prepare(`SELECT * FROM session_files WHERE group_id = ? ORDER BY version DESC`)
    .all(groupId) as Raw[]).map(fromRow)
}

/**
 * 登记行 → 磁盘绝对路径；只认登记的 rel_path，且必须落在 session-files 根目录内（防路径穿越）。
 * 文件不在（被清理 / 换机未带走）→ undefined，调用方据此显示「文件已不在」。
 */
export function resolveSessionFilePath(store: EngineStore, row: SessionFileRow): string | undefined {
  const root = resolve(sessionFilesRoot(store))
  const absolute = resolve(store.artifactsDir, row.relPath)
  if (!absolute.startsWith(root + sep)) return undefined
  if (!existsSync(absolute)) return undefined
  try {
    return statSync(absolute).isFile() ? absolute : undefined
  } catch {
    return undefined
  }
}
