import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'
import {
  ARTIFACT_VERSION_KINDS,
  appendDomainEventRecord,
  getArtifactVersionRecord,
  getRunRecord,
  getTaskRecord,
  insertArtifactVersionRecord,
  latestArtifactVersionOfKind,
  latestArtifactVersionRecord,
  listArtifactVersionChain,
  listLatestArtifactVersions,
  type ArtifactVersionKind,
  type ArtifactVersionRecord,
  type EngineStore,
  type TaskRecord,
} from '@personal/persistence'
import { DomainError } from './errors.ts'
import { TASK_TERMINAL_STATUSES, readTaskStatus } from './states.ts'


export const ARTIFACT_RENDERER_VERSION_MAX_LENGTH = 200

const HASH_CHUNK_BYTES = 1024 * 1024

export interface ArtifactVersionSummary {
  id: string
  path: string
  sha256: string
  bytes: number
  version: number
  /** 被本版取代的上一版 id（首版 null）；读面据此走历史链。 */
  supersedes: string | null
  kind: ArtifactVersionKind
  rendererVersion: string | null
  runId: string | null
  createdAt: number
}

export interface ArtifactVersionRecordInput {
  /** 任务工作区内的路径（绝对或相对；落库统一为 POSIX 相对路径）。 */
  path: string
  kind: ArtifactVersionKind
  runId?: string | null
  rendererVersion?: string | null
  /** 显式哈希（缺省现算）；给了会与磁盘现状**双检**，不一致直接拒绝。 */
  sha256?: string
  /** 显式字节数（缺省现算）；给了会与 stat 双检。 */
  bytes?: number
  /** 显式「取代哪一版」；缺省 = 当前 head（必须是 head，否则链会分叉）。 */
  supersedes?: string | null
}

export interface RecordArtifactVersionOptions {
  taskId: string
  workspaceRoot: string
  expectedTaskVersion?: number
  now?: number
  entries: readonly ArtifactVersionRecordInput[]
}

export interface RecordedArtifactVersion extends ArtifactVersionSummary {
  deduplicated: boolean
}

export interface RecordArtifactVersionsResult {
  taskId: string
  versions: RecordedArtifactVersion[]
}

export function isArtifactVersionKind(value: unknown): value is ArtifactVersionKind {
  return typeof value === 'string' && (ARTIFACT_VERSION_KINDS as readonly string[]).includes(value)
}

/** 工作区路径校验结果：`relative` 是落库口径（POSIX 分隔），`absolute` 是本次真实 inode。 */
export interface ResolvedArtifactFile {
  absolute: string
  relative: string
  bytes: number
}

/**
 * 解析「任务工作区内真实文件」。失败用 `DomainError`（与命令层同一套拒绝码）：
 * - 非绝对路径按工作区根解析；`..` 逃逸在 lexical 阶段就拒；
 * - 符号链接按 realpath 复核（工作区内链到外部 = 拒绝）；
 * - 不存在 / 不是普通文件 / 工作区不可用都 fail loud。
 */
export function resolveArtifactFile(workspaceRoot: string, rawPath: string): ResolvedArtifactFile {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', '产物路径必须是非空字符串')
  }
  let workspaceReal: string
  try {
    workspaceReal = realpathSync(resolve(workspaceRoot))
  } catch {
    throw new DomainError('EXIT_NOT_FOUND', `任务工作区不可用：${workspaceRoot}`)
  }
  const lexical = isAbsolute(rawPath) ? resolve(rawPath) : resolve(workspaceReal, rawPath)
  const lexicalRelative = relative(workspaceReal, lexical)
  if (lexicalRelative === '' || lexicalRelative.startsWith('..') || isAbsolute(lexicalRelative)) {
    throw new DomainError(
      'EXIT_PROTECTED_NODE',
      `产物路径必须落在任务工作区内：${rawPath}（工作区 ${workspaceReal}）`,
    )
  }
  let real: string
  let stats
  try {
    real = realpathSync(lexical)
    stats = statSync(real)
  } catch {
    throw new DomainError('EXIT_NOT_FOUND', `产物文件不存在：${rawPath}`)
  }
  if (!stats.isFile()) throw new DomainError('EXIT_INVALID_COMMAND', `产物路径不是普通文件：${rawPath}`)
  const realRelative = relative(workspaceReal, real)
  if (realRelative === '' || realRelative.startsWith('..') || isAbsolute(realRelative)) {
    throw new DomainError('EXIT_PROTECTED_NODE', `产物路径经符号链接逃出任务工作区：${rawPath}`)
  }
  return {
    absolute: real,
    relative: realRelative.split(sep).join('/'),
    bytes: stats.size,
  }
}

/** 分块计算 sha256（不整读大文件；与 task-files 的核验口径一致）。 */
export function hashFileSha256(absolutePath: string): string {
  const hash = createHash('sha256')
  const fd = openSync(absolutePath, 'r')
  try {
    const buffer = Buffer.allocUnsafe(HASH_CHUNK_BYTES)
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null)
      if (read <= 0) break
      hash.update(buffer.subarray(0, read))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

function assertTaskMutableForArtifacts(task: TaskRecord, action: string): void {
  const status = readTaskStatus(task.status)
  if (TASK_TERMINAL_STATUSES.includes(status)) {
    throw new DomainError(
      'EXIT_PROTECTED_NODE',
      `任务 ${task.id} 已是终态 ${status}，不接受${action}；重做请新建 Task 并以 origin 关联旧任务`,
    )
  }
}

function readRendererVersion(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null
  const value = raw.trim()
  if (value.length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'renderer_version 必须是非空字符串或省略')
  }
  if (value.length > ARTIFACT_RENDERER_VERSION_MAX_LENGTH) {
    throw new DomainError(
      'EXIT_INVALID_COMMAND',
      `renderer_version 过长（>${ARTIFACT_RENDERER_VERSION_MAX_LENGTH}）：${value.slice(0, 40)}…`,
    )
  }
  return value
}

function toSummary(record: ArtifactVersionRecord): ArtifactVersionSummary {
  return {
    id: record.id,
    path: record.path,
    sha256: record.sha256,
    bytes: record.bytes,
    version: record.version,
    supersedes: record.supersedes,
    kind: record.kind,
    rendererVersion: record.rendererVersion,
    runId: record.runId,
    createdAt: record.createdAt,
  }
}

/**
 * 记录一批产物版本（域命令与生成服务共用）。
 *
 * 在**同一个事务**里完成：任务存在性 / 终态门 / Run 归属校验 → 每个文件现算 sha256 →
 * 版本号与 supersedes 计算 → INSERT → 逐条 `artifact.version.recorded` 事件。
 * 一批里任一文件不合法 → 整批回滚（不写半截版本事实）。
 */
export function recordArtifactVersions(
  store: EngineStore,
  options: RecordArtifactVersionOptions,
): RecordArtifactVersionsResult {
  const now = options.now ?? Date.now()
  if (options.entries.length === 0) {
    throw new DomainError('EXIT_INVALID_COMMAND', 'artifact.version.record 至少需要一条产物')
  }
  return store.transaction((tx) => {
    const task = getTaskRecord(tx, options.taskId)
    if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${options.taskId}`)
    if (options.expectedTaskVersion !== undefined && task.taskVersion !== options.expectedTaskVersion) {
      throw new DomainError(
        'EXIT_STALE_VERSION',
        `任务版本过期：expected_task_version=${options.expectedTaskVersion}，库内 task_version=${task.taskVersion}；请重读后重提`,
      )
    }
    assertTaskMutableForArtifacts(task, '新的产物版本事实')

    const versions: RecordedArtifactVersion[] = []
    for (const entry of options.entries) {
      if (!isArtifactVersionKind(entry.kind)) {
        throw new DomainError(
          'EXIT_INVALID_COMMAND',
          `artifact kind 必须是 ${ARTIFACT_VERSION_KINDS.join(' / ')}，收到 ${JSON.stringify(entry.kind)}`,
        )
      }
      const file = resolveArtifactFile(options.workspaceRoot, entry.path)
      let sha256: string
      try {
        sha256 = hashFileSha256(file.absolute)
      } catch (error) {
        throw new DomainError(
          'EXIT_NOT_FOUND',
          `产物文件读取失败：${file.relative}（${error instanceof Error ? error.message : String(error)}）`,
        )
      }
      if (entry.sha256 !== undefined && entry.sha256 !== sha256) {
        throw new DomainError(
          'EXIT_STALE_VERSION',
          `产物哈希与磁盘不一致：${file.relative}（声明 ${entry.sha256}，实测 ${sha256}）——文件在记录前被改过`,
        )
      }
      if (entry.bytes !== undefined && entry.bytes !== file.bytes) {
        throw new DomainError(
          'EXIT_STALE_VERSION',
          `产物字节数与磁盘不一致：${file.relative}（声明 ${entry.bytes}，实测 ${file.bytes}）`,
        )
      }
      const runId = entry.runId ?? null
      if (runId !== null) {
        const run = getRunRecord(tx, runId)
        if (run === undefined || run.taskId !== task.id) {
          throw new DomainError('EXIT_NOT_FOUND', `Run 不存在或不属于任务 ${task.id}：${runId}`)
        }
      }
      const rendererVersion = readRendererVersion(entry.rendererVersion)
      const head = latestArtifactVersionRecord(tx, task.id, file.relative)
      const supersedesRequested = entry.supersedes ?? null
      if (supersedesRequested !== null) {
        const target = getArtifactVersionRecord(tx, supersedesRequested)
        if (
          target === undefined
          || target.taskId !== task.id
          || target.path !== file.relative
          || head === undefined
          || target.id !== head.id
        ) {
          throw new DomainError(
            'EXIT_STALE_VERSION',
            `supersedes 必须指向该路径的当前版本：${supersedesRequested}（${file.relative}）`,
          )
        }
      }
      if (
        head !== undefined
        && head.sha256 === sha256
        && head.bytes === file.bytes
        && head.kind === entry.kind
        && head.rendererVersion === rendererVersion
        && (runId === null || head.runId === runId)
      ) {
        // 重复记录同一版 = 幂等，不制造一条 sha 相同却「取代自己」的假历史。
        versions.push({ ...toSummary(head), deduplicated: true })
        continue
      }
      const record: ArtifactVersionRecord = {
        id: `av_${randomUUID()}`,
        taskId: task.id,
        runId,
        path: file.relative,
        sha256,
        bytes: file.bytes,
        version: (head?.version ?? 0) + 1,
        supersedes: head?.id ?? null,
        kind: entry.kind,
        rendererVersion,
        createdAt: now,
      }
      insertArtifactVersionRecord(tx, record)
      appendDomainEventRecord(tx, {
        taskId: task.id,
        type: 'artifact.version.recorded',
        createdAt: now,
        payload: {
          artifact_version_id: record.id,
          path: record.path,
          version: record.version,
          supersedes: record.supersedes,
          kind: record.kind,
          sha256: record.sha256,
          bytes: record.bytes,
          run_id: record.runId,
          renderer_version: record.rendererVersion,
        },
      })
      versions.push({ ...toSummary(record), deduplicated: false })
    }
    return { taskId: task.id, versions }
  })
}

/**
 * `artifact.version.record` 的领域命令入口（单条）：信封里的字段映射成
 * {@link recordArtifactVersions} 的一条；事件与校验同一事务。
 */
export function recordArtifactVersionCommand(
  store: EngineStore,
  options: {
    taskId: string
    workspaceRoot: string
    expectedTaskVersion: number
    now: number
    input: ArtifactVersionRecordInput
  },
): RecordedArtifactVersion {
  const result = recordArtifactVersions(store, {
    taskId: options.taskId,
    workspaceRoot: options.workspaceRoot,
    expectedTaskVersion: options.expectedTaskVersion,
    now: options.now,
    entries: [options.input],
  })
  return result.versions[0]!
}

/** 版本链读面：某路径从旧到新；`latest` 是当前 head（无历史为 null）。 */
export function artifactVersionChain(
  store: EngineStore,
  input: { taskId: string; path: string },
): { taskId: string; path: string; versions: ArtifactVersionSummary[]; latest: ArtifactVersionSummary | null } {
  const records = listArtifactVersionChain(store, input.taskId, input.path)
  const versions = records.map(toSummary)
  return {
    taskId: input.taskId,
    path: input.path,
    versions,
    latest: versions.length === 0 ? null : versions[versions.length - 1]!,
  }
}

/** 任务内所有路径的当前版本（产物清单读面；不含历史）。 */
export function listArtifactHeads(store: EngineStore, taskId: string): ArtifactVersionSummary[] {
  return listLatestArtifactVersions(store, taskId).map(toSummary)
}

/** 某任务的一条版本详情（id 直查；归属不符返回 undefined，不泄露别的任务）。 */
export function getArtifactVersion(
  store: EngineStore,
  input: { taskId: string; artifactVersionId: string },
): ArtifactVersionSummary | undefined {
  const record = getArtifactVersionRecord(store, input.artifactVersionId)
  if (record === undefined || record.taskId !== input.taskId) return undefined
  return toSummary(record)
}

export interface DesignArtifactRef {
  taskId: string
  runId: string | null
  source: ArtifactVersionSummary | null
  preview: ArtifactVersionSummary | null
  exports: Array<ArtifactVersionSummary & { format: string }>
  rendererVersion: string | null
  contentHash: string | null
  complete: {
    source: boolean
    preview: boolean
    export: boolean
    run: boolean
    rendererVersion: boolean
    contentHash: boolean
  }
}

function formatOf(path: string): string {
  const extension = extname(path).toLowerCase()
  return extension.startsWith('.') ? extension.slice(1) : extension
}

export function designArtifactRef(
  store: EngineStore,
  input: { taskId: string; runId?: string | null },
): DesignArtifactRef {
  const task = getTaskRecord(store, input.taskId)
  if (task === undefined) throw new DomainError('EXIT_NOT_FOUND', `任务不存在：${input.taskId}`)
  const runId = input.runId ?? null
  const source = latestArtifactVersionOfKind(store, task.id, 'source', runId ?? undefined)
  const preview = latestArtifactVersionOfKind(store, task.id, 'preview', runId ?? undefined)
  const exportRows = listLatestArtifactVersions(store, task.id).filter(
    (row) => row.kind === 'export' && (runId === null || row.runId === runId),
  )
  // 同一路径只保留最新；再按导出格式分组各取最新一版（html / pdf / pptx …）。
  const byFormat = new Map<string, ArtifactVersionSummary>()
  for (const row of exportRows.sort((left, right) => right.createdAt - left.createdAt || right.version - left.version)) {
    const format = formatOf(row.path)
    if (format.length === 0) continue
    if (!byFormat.has(format)) byFormat.set(format, toSummary(row))
  }
  const exports = [...byFormat.entries()]
    .map(([format, summary]) => ({ ...summary, format }))
    .sort((left, right) => left.format.localeCompare(right.format))
  const effectiveRunId = runId ?? source?.runId ?? preview?.runId ?? null
  const rendererVersion = source?.rendererVersion ?? preview?.rendererVersion ?? exports[0]?.rendererVersion ?? null
  const contentHash = source?.sha256 ?? null
  return {
    taskId: task.id,
    runId: effectiveRunId,
    source: source === undefined ? null : toSummary(source),
    preview: preview === undefined ? null : toSummary(preview),
    exports,
    rendererVersion,
    contentHash,
    complete: {
      source: source !== undefined,
      preview: preview !== undefined,
      export: exports.length > 0,
      run: effectiveRunId !== null,
      rendererVersion: rendererVersion !== null,
      contentHash: contentHash !== null,
    },
  }
}
