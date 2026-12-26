import { existsSync } from 'node:fs'
import { DEFAULT_DB_PATH } from './constants.ts'
import { EngineStore, type CompactionRecord, type SearchHit, type TaskLogSearchHit } from './engine-store.ts'
import { oneLine } from './text.ts'


/** 库文件不存在时给一句人话，而不是把 SQLite 的 "unable to open database file" 抛给用户。 */
export class EngineDatabaseMissingError extends Error {
  readonly dbPath: string

  constructor(dbPath: string) {
    super(`数据库不存在：${dbPath}（先用 pnpm chat 或 pnpm web 产生会话，或确认 --db 路径）`)
    this.name = 'EngineDatabaseMissingError'
    this.dbPath = dbPath
  }
}

export function openReadOnlyStore(dbPath: string = DEFAULT_DB_PATH): EngineStore {
  if (!existsSync(dbPath)) throw new EngineDatabaseMissingError(dbPath)
  return new EngineStore({ dbPath, artifactsDir: '' }, true)
}

/** 一次性的关键词检索：开库 → 查 FTS → 关库。 */
export function searchEvents(
  dbPath: string,
  keyword: string,
  options: { limit?: number; includeShadowed?: boolean } = {},
): SearchHit[] {
  const store = openReadOnlyStore(dbPath)
  try {
    return store.search(keyword, options)
  } finally {
    store.close()
  }
}

/** 一次性的压缩回溯查询：开库 → 读记录 → 关库。 */
export function readCompactionRecords(dbPath: string, sessionId?: string): CompactionRecord[] {
  const store = openReadOnlyStore(dbPath)
  try {
    return store.listCompactionRecords(sessionId)
  } finally {
    store.close()
  }
}

export function searchTaskLogs(
  dbPath: string,
  keyword: string,
  options: { limit?: number; since?: number; until?: number; taskId?: string } = {},
): TaskLogSearchHit[] {
  const store = openReadOnlyStore(dbPath)
  try {
    return store.searchTaskLogs(keyword, options)
  } finally {
    store.close()
  }
}

/** 本地时间 `YYYY-MM-DD HH:mm:ss`（不依赖 locale，输出稳定）。 */
export function formatTime(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 命中列表的可读投影（CLI 与测试共用同一份文案）。 */
export function formatSearchHits(hits: readonly SearchHit[], dbPath: string): string {
  if (hits.length === 0) return `无命中（库 ${dbPath}）。提示：trigram 分词器要求关键词至少 3 个字符/字母。`
  const lines = [`命中 ${hits.length} 条（库 ${dbPath}）`]
  hits.forEach((hit, index) => {
    const surface = hit.surface === 'shadowed' ? '已被压缩遮蔽（原文仍在库中）' : '当前'
    lines.push(
      `  ${index + 1}. 会话 ${hit.sessionId} · seq ${hit.seq} · ${hit.type} · ${formatTime(hit.time)} · ${surface}`,
    )
    lines.push(`     ${oneLine(hit.snippet, 120)}`)
  })
  return lines.join('\n')
}

/** 压缩回溯记录的可读投影。 */
export function formatCompactionRecords(records: readonly CompactionRecord[], dbPath: string, sessionId?: string): string {
  const scope = sessionId === undefined ? '' : `（会话 ${sessionId}）`
  if (records.length === 0) return `没有压缩回溯记录${scope}（库 ${dbPath}）。`
  const lines = [`压缩回溯 ${records.length} 条${scope}（库 ${dbPath}）`]
  records.forEach((record, index) => {
    const trigger = record.triggerSource === 'manual' ? '手动触发' : '自动触发'
    lines.push(`  ${index + 1}. ${formatTime(record.occurredAt)} · ${trigger} · ${record.compressorVersion}`)
    lines.push(
      `     会话 ${record.sessionId} · summary seq ${record.summarySeq} · 遮蔽 ${record.shadowedEventCount} 条（位置 ${record.shadowedSeqStart}..${record.shadowedSeqEnd}）`,
    )
    lines.push(`     原文 ${record.artifactPath ?? '(未导出)'} · sha256 ${record.artifactSha256 ?? '-'}`)
    lines.push(`     input_hash ${record.inputHash} · 状态 ${record.status}${record.error === null ? '' : ` · 失败原因 ${record.error}`}`)
  })
  return lines.join('\n')
}

/** 任务日志命中列表的可读投影（CLI 用；维度与任务 id 直接可见）。 */
export function formatTaskLogHits(hits: readonly TaskLogSearchHit[], dbPath: string): string {
  if (hits.length === 0) {
    return `无任务日志命中（库 ${dbPath}）。提示：trigram 分词器要求关键词至少 3 个字符/字母；索引由引擎写批次后自动重建。`
  }
  const lines = [`任务日志命中 ${hits.length} 条（库 ${dbPath}）`]
  hits.forEach((hit, index) => {
    lines.push(
      `  ${index + 1}. 任务 ${hit.taskId} · ${hit.kind} ${hit.ref} · ${formatTime(hit.time)}`,
    )
    lines.push(`     ${oneLine(hit.snippet, 120)}`)
  })
  return lines.join('\n')
}
