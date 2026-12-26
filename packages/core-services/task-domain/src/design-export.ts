import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { getTaskRecord, type EngineStore } from '@personal/persistence'
import { hashFileSha256, recordArtifactVersions, type RecordedArtifactVersion } from './artifacts.ts'
import { TASK_TERMINAL_STATUSES, readTaskStatus } from './states.ts'


/** HTML 内联导出器版本（进 artifact_versions.renderer_version）。 */
export const HTML_SELF_CONTAINED_RENDERER_VERSION = 'static-html-inliner@1'

/** 设计渲染 seam 支持的格式（v1 只 HTML 真实实现）。 */
export const DESIGN_RENDER_FORMATS = ['html', 'pdf', 'pptx'] as const
export type DesignRenderFormat = (typeof DESIGN_RENDER_FORMATS)[number]

export type DesignRenderFormatState = 'COMPLETED' | 'NOT_RUN'

/** 内联预算（默认值，可覆盖）：单资源 + 总计上限，避免把工作区整棵塞进一个 HTML。 */
export const HTML_EXPORT_LIMITS = {
  /** 单个 CSS / JS / 图片资源的默认内联上限（字节）。 */
  maxResourceBytes: 512 * 1024,
  /** 一次导出的内联总量上限（字节）。 */
  maxTotalInlineBytes: 4 * 1024 * 1024,
} as const

export interface HtmlExportInlinedResource {
  /** 工作区相对路径。 */
  path: string
  kind: 'css' | 'script' | 'image'
  bytes: number
  /** 落进单文件的形态（style / script / data-uri）。 */
  as: string
}

export interface HtmlExportSkippedResource {
  path: string
  kind: 'css' | 'script' | 'image' | 'other'
  reason: string
}

export interface HtmlSelfContainedExportResult {
  status: 'COMPLETED' | 'FAILED'
  /** 输出文件（工作区相对路径）。 */
  path?: string
  sha256?: string
  bytes?: number
  rendererVersion: string
  selfContained: boolean
  inlined: HtmlExportInlinedResource[]
  skipped: HtmlExportSkippedResource[]
  /** 生成后仍指向本地相对路径的引用（应为空；非空说明有未处理的资源形态）。 */
  residualLocalRefs: string[]
  error?: string
}

export interface HtmlSelfContainedExportInput {
  taskId: string
  /** 源 HTML（工作区相对路径或工作区内绝对路径）。 */
  sourcePath: string
  /** 输出目录（工作区相对路径）；默认 `generated/exports`。 */
  outputDir?: string
  runId?: string | null
  now?: number
  /** 不记录版本行（纯预览 / 探针用）；默认 false。 */
  skipVersionRecord?: boolean
  maxResourceBytes?: number
  maxTotalInlineBytes?: number
}

export interface HtmlSelfContainedExportOutcome {
  result: HtmlSelfContainedExportResult
  version: RecordedArtifactVersion | null
}

const CSS_LINK_PATTERN = /<link\b[^>]*>/giu
const SCRIPT_SRC_PATTERN = /<script\b[^>]*\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)[^>]*>\s*<\/script\s*>/giu
const IMG_SRC_PATTERN = /<img\b[^>]*\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)[^>]*>/giu
const URL_PATTERN = /url\(\s*(['"]?)([^'")]+)\1\s*\)/giu
const STYLE_BLOCK_PATTERN = /<style\b[^>]*>[\s\S]*?<\/style\s*>/giu
const SCRIPT_BLOCK_PATTERN = /<script\b[^>]*>[\s\S]*?<\/script\s*>/giu

const MIME_BY_IMAGE_EXTENSION: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
}

function attrValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) return trimmed.slice(1, -1)
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1)
  return trimmed
}

/** 从标签文本里取属性值（大小写不敏感；属性引号可有可无）。 */
function readAttribute(tag: string, name: string): string | undefined {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'iu')
  const match = pattern.exec(tag)
  return match === null ? undefined : attrValue(match[1] ?? '')
}

function isRemoteUrl(value: string): boolean {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(value)
}

function isLocalHtmlReference(value: string): boolean {
  if (value.length === 0 || value.startsWith('#')) return false
  if (isRemoteUrl(value)) return false
  // data: / blob: / javascript: 已在 isRemoteUrl 里排除；剩下的是相对 / 绝对路径。
  return true
}

function guessKind(tag: string): 'css' | 'script' | 'image' | 'other' {
  const lower = tag.toLowerCase()
  if (lower.startsWith('<link')) return 'css'
  if (lower.startsWith('<script')) return 'script'
  if (lower.startsWith('<img')) return 'image'
  return 'other'
}

function mediaTypeOf(path: string): string | undefined {
  return MIME_BY_IMAGE_EXTENSION[extname(path).toLowerCase()]
}

/**
 * 把工作区内的本地引用解析成真实文件（realpath 双检，禁止逃出工作区）。
 * 返回 undefined = 不是可读的本地文件（远程 / 不存在 / 越界），交给调用方记 skipped。
 */
function resolveLocalResource(
  workspaceReal: string,
  htmlDir: string,
  value: string,
): { absolute: string; relative: string } | undefined {
  const withoutQuery = value.split(/[?#]/u, 1)[0] ?? ''
  if (withoutQuery.length === 0) return undefined
  let decoded = withoutQuery
  try {
    decoded = decodeURI(withoutQuery)
  } catch {
    // 保留原串（非法百分号编码按字面路径试一次）。
  }
  const lexical = isAbsolute(decoded) ? resolve(decoded) : resolve(htmlDir, decoded)
  try {
    const real = realpathSync(lexical)
    if (!statSync(real).isFile()) return undefined
    const rel = relative(workspaceReal, real)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
    return { absolute: real, relative: rel.split(sep).join('/') }
  } catch {
    return undefined
  }
}

function inlineScriptBody(source: string): string {
  // `</script` 出现在字符串里会提前闭合标签：转义斜杠（浏览器行为不变）。
  return source.replace(/<\/script/giu, '<\\/script')
}

/** 单/双引号安全转义（只用于内联进 style 的 url(...) 与属性）。 */
function escapeAttr(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/"/gu, '&quot;').replace(/</gu, '&lt;')
}

function isStyleSheetLink(tag: string): boolean {
  const rel = readAttribute(tag, 'rel')
  if (rel === undefined) return false
  return rel.toLowerCase().split(/\s+/u).includes('stylesheet')
}

/**
 * HTML 自包含导出（真实写文件 + 版本行）。
 *
 * 处理顺序刻意固定：先抽 `<style>` / `<script>` 块占位（避免把 CSS/JS 正文里的
 * `url(...)` / `<img` 误当标签），再处理 `<link>` / `<script src>`，最后处理 `<img>`。
 */
export function exportHtmlSelfContained(
  store: EngineStore,
  workspaceRoot: string,
  input: HtmlSelfContainedExportInput,
): HtmlSelfContainedExportOutcome {
  const task = getTaskRecord(store, input.taskId)
  if (task === undefined) {
    return {
      result: { status: 'FAILED', rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION, selfContained: false, inlined: [], skipped: [], residualLocalRefs: [], error: `TASK_NOT_FOUND: 任务不存在 ${input.taskId}` },
      version: null,
    }
  }
  if (TASK_TERMINAL_STATUSES.includes(readTaskStatus(task.status))) {
    return {
      result: { status: 'FAILED', rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION, selfContained: false, inlined: [], skipped: [], residualLocalRefs: [], error: `TASK_TERMINAL: 任务已是终态 ${task.status}` },
      version: null,
    }
  }
  let workspaceReal: string
  try {
    workspaceReal = realpathSync(resolve(workspaceRoot))
  } catch {
    return {
      result: { status: 'FAILED', rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION, selfContained: false, inlined: [], skipped: [], residualLocalRefs: [], error: `WORKSPACE_UNAVAILABLE: ${workspaceRoot}` },
      version: null,
    }
  }
  const maxResourceBytes = input.maxResourceBytes ?? HTML_EXPORT_LIMITS.maxResourceBytes
  const maxTotalInlineBytes = input.maxTotalInlineBytes ?? HTML_EXPORT_LIMITS.maxTotalInlineBytes
  const source = resolveLocalResource(workspaceReal, workspaceReal, input.sourcePath)
  if (source === undefined) {
    return {
      result: { status: 'FAILED', rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION, selfContained: false, inlined: [], skipped: [], residualLocalRefs: [], error: `SOURCE_NOT_FOUND: ${input.sourcePath}` },
      version: null,
    }
  }
  const htmlDir = resolve(source.absolute, '..')
  let html: string
  try {
    html = readFileSync(source.absolute, 'utf8')
  } catch (error) {
    return {
      result: { status: 'FAILED', rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION, selfContained: false, inlined: [], skipped: [], residualLocalRefs: [], error: `SOURCE_UNREADABLE: ${error instanceof Error ? error.message : String(error)}` },
      version: null,
    }
  }
  const inlined: HtmlExportInlinedResource[] = []
  const skipped: HtmlExportSkippedResource[] = []
  let totalInlined = 0

  const tryReadResource = (
    value: string,
    kind: 'css' | 'script' | 'image',
    baseDir: string = htmlDir,
  ): { data: Buffer; relative: string } | undefined => {
    const resolved = resolveLocalResource(workspaceReal, baseDir, value)
    if (resolved === undefined) {
      skipped.push({ path: value, kind, reason: '不是工作区内可读文件（远程 / 不存在 / 越界）' })
      return undefined
    }
    const bytes = statSync(resolved.absolute).size
    if (bytes > maxResourceBytes) {
      skipped.push({
        path: resolved.relative,
        kind,
        reason: `超过单资源内联上限（${bytes} > ${maxResourceBytes} 字节）`,
      })
      return undefined
    }
    if (totalInlined + bytes > maxTotalInlineBytes) {
      skipped.push({
        path: resolved.relative,
        kind,
        reason: `超过单次导出内联总量上限（${totalInlined + bytes} > ${maxTotalInlineBytes} 字节）`,
      })
      return undefined
    }
    return { data: readFileSync(resolved.absolute), relative: resolved.relative }
  }

  // ① 占位现有 <style> / <script> 块：先保住正文，后续替换不会误伤它们。
  const protectedBlocks: string[] = []
  const placeBlock = (block: string): string => {
    const token = `\u0000BLOCK${protectedBlocks.length}\u0000`
    protectedBlocks.push(block)
    return token
  }
  let working = html
    .replace(STYLE_BLOCK_PATTERN, (block) => placeBlock(block))
    // 只保护**内联**脚本块；`<script src>` 要留给下一步内联，先占位就永远处理不到。
    .replace(SCRIPT_BLOCK_PATTERN, (block) => (readAttribute(block, 'src') === undefined ? placeBlock(block) : block))

  // ② <link rel=stylesheet href=...>
  working = working.replace(CSS_LINK_PATTERN, (tag) => {
    if (!isStyleSheetLink(tag)) return tag
    const href = readAttribute(tag, 'href')
    if (href === undefined || !isLocalHtmlReference(href)) return tag
    const resource = tryReadResource(href, 'css')
    if (resource === undefined) return tag
    totalInlined += resource.data.byteLength
    inlined.push({ path: resource.relative, kind: 'css', bytes: resource.data.byteLength, as: 'style' })
    // CSS 里的 url(...) 也要内联（相对 CSS 文件所在目录解析），否则「单文件」仍缺图。
    const cssDir = dirname(resolve(workspaceReal, resource.relative))
    const cssText = resource.data.toString('utf8').replace(URL_PATTERN, (whole, quote: string, value: string) => {
      if (!isLocalHtmlReference(value)) return whole
      const nested = tryReadResource(value, 'image', cssDir)
      if (nested === undefined) return whole
      const mime = mediaTypeOf(nested.relative)
      if (mime === undefined) {
        skipped.push({ path: nested.relative, kind: 'image', reason: '未知图片扩展名，未内联' })
        return whole
      }
      totalInlined += nested.data.byteLength
      inlined.push({ path: nested.relative, kind: 'image', bytes: nested.data.byteLength, as: 'data-uri' })
      return `url(${quote}data:${mime};base64,${nested.data.toString('base64')}${quote})`
    })
    return `<style data-inlined-from="${escapeAttr(resource.relative)}">${cssText}</style>`
  })

  // ③ <script src=...></script>
  working = working.replace(SCRIPT_SRC_PATTERN, (tag) => {
    const src = readAttribute(tag, 'src')
    if (src === undefined || !isLocalHtmlReference(src)) return tag
    const type = readAttribute(tag, 'type')
    if (type !== undefined && !/^(?:text|application)\/(?:x-)?javascript$/iu.test(type.trim())) {
      // module / JSON / 其它类型内联会改变语义（import 解析、MIME 处理），v1 不碰。
      skipped.push({ path: src, kind: 'script', reason: `脚本类型 ${type} 不内联（会改变执行语义）` })
      return tag
    }
    if (/\b(?:defer|async)\b/iu.test(tag)) {
      // 内联脚本按解析顺序立即执行，defer/async 的时机语义无法保留。
      skipped.push({ path: src, kind: 'script', reason: 'defer / async 脚本不内联（执行时机语义无法保留）' })
      return tag
    }
    const resource = tryReadResource(src, 'script')
    if (resource === undefined) return tag
    totalInlined += resource.data.byteLength
    inlined.push({ path: resource.relative, kind: 'script', bytes: resource.data.byteLength, as: 'script' })
    return `<script data-inlined-from="${escapeAttr(resource.relative)}">${inlineScriptBody(resource.data.toString('utf8'))}</script>`
  })

  // ④ <img src=...>
  working = working.replace(IMG_SRC_PATTERN, (tag) => {
    const src = readAttribute(tag, 'src')
    if (src === undefined || !isLocalHtmlReference(src)) return tag
    const resource = tryReadResource(src, 'image')
    if (resource === undefined) return tag
    const mime = mediaTypeOf(resource.relative)
    if (mime === undefined) {
      skipped.push({ path: resource.relative, kind: 'image', reason: '未知图片扩展名，未内联' })
      return tag
    }
    totalInlined += resource.data.byteLength
    const dataUri = `data:${mime};base64,${resource.data.toString('base64')}`
    inlined.push({ path: resource.relative, kind: 'image', bytes: resource.data.byteLength, as: 'data-uri' })
    return tag.replace(/(\bsrc\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/iu, `$1"${dataUri}"`)
  })

  // ⑤ 还原被保护的块。
  working = working.replace(/\u0000BLOCK(\d+)\u0000/gu, (_match, index: string) => protectedBlocks[Number(index)] ?? '')

  // 残留本地引用：style 属性里的 url()、srcset、<video>/<audio>/<iframe> 等 v1 不处理，
  // 如实登记（不假装自包含）。
  const residualLocalRefs: string[] = []
  for (const match of working.matchAll(/<(?:link|img|script|source|video|audio|iframe|embed)\b[^>]*>/giu)) {
    const tag = match[0]
    for (const attribute of ['src', 'href', 'poster', 'srcset'] as const) {
      const value = readAttribute(tag, attribute)
      if (value === undefined || value.length === 0) continue
      const first = value.split(',')[0]?.trim().split(/\s+/u)[0] ?? ''
      if (first.length > 0 && isLocalHtmlReference(first)) residualLocalRefs.push(first)
    }
  }
  for (const match of working.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/giu)) {
    const value = match[2] ?? ''
    if (isLocalHtmlReference(value)) residualLocalRefs.push(value)
  }

  // 报告去重：同一资源被 CSS 与 <img> 各引一次只登记一条（文件里仍是两处内联，字节预算按出现次数算）。
  const uniqueInlined = [...new Map(inlined.map((resource) => [`${resource.kind}:${resource.path}`, resource])).values()]

  const outputDirRelative = (input.outputDir ?? 'generated/exports').replace(/^\/+|\/+$/gu, '')
  const outputDir = join(workspaceReal, outputDirRelative)
  mkdirSync(outputDir, { recursive: true })
  const sourceBase = basename(source.relative, extname(source.relative)) || 'export'
  const outputName = `${sourceBase}.self-contained.html`
  const outputAbsolute = join(outputDir, outputName)
  writeFileSync(outputAbsolute, working, 'utf8')
  const outputRelative = relative(workspaceReal, outputAbsolute).split(sep).join('/')
  const bytes = statSync(outputAbsolute).size
  const sha256 = hashFileSha256(outputAbsolute)
  const result: HtmlSelfContainedExportResult = {
    status: 'COMPLETED',
    path: outputRelative,
    sha256,
    bytes,
    rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION,
    // 「自包含」= 没有残留本地相对引用；远程引用不影响本判定（离线可用性另说）。
    selfContained: residualLocalRefs.length === 0,
    inlined: uniqueInlined,
    skipped,
    residualLocalRefs: [...new Set(residualLocalRefs)],
  }
  let version: RecordedArtifactVersion | null = null
  if (input.skipVersionRecord !== true) {
    version = recordArtifactVersions(store, {
      taskId: task.id,
      workspaceRoot: workspaceReal,
      now: input.now ?? Date.now(),
      entries: [
        {
          path: outputRelative,
          kind: 'export',
          runId: input.runId ?? null,
          rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION,
          sha256,
          bytes,
        },
      ],
    }).versions[0] ?? null
  }
  return { result, version }
}

// ───────────────────────── designRender seam（形状冻结；PDF/PPT NOT_RUN） ─────────────────────────

export type DesignRenderResultStatus = 'COMPLETED' | 'FAILED' | 'NOT_RUN'

export interface DesignRenderRequest {
  taskId: string
  format: DesignRenderFormat
  /** 源 HTML（工作区相对路径）。 */
  sourcePath: string
  runId?: string | null
}

export interface DesignRenderResult {
  status: DesignRenderResultStatus
  format: DesignRenderFormat
  rendererVersion: string | null
  /** 产物（工作区相对路径）；NOT_RUN 时没有。 */
  path?: string
  sha256?: string
  bytes?: number
  /** 版本行 id（记录成功后才有）。 */
  artifactVersionId?: string
  /** 下载通道 URL（带 `download=1`）；PDF 只允许走它（内联渲染风险登记）。 */
  downloadPath?: string
  /** HTML 导出的自包含诊断（内联 / 跳过 / 残留引用）。 */
  selfContained?: boolean
  inlined?: HtmlExportInlinedResource[]
  skipped?: HtmlExportSkippedResource[]
  residualLocalRefs?: string[]
  /** PDF 传输口径（渲染器接入后仍必须遵守）。 */
  pdfTransport?: 'download-only'
  error?: string
}

export interface DesignRenderFormatDescriptor {
  format: DesignRenderFormat
  state: DesignRenderFormatState
  rendererVersion: string | null
  note: string
}

export interface DesignRenderService {
  formats(): DesignRenderFormatDescriptor[]
  render(request: DesignRenderRequest): Promise<DesignRenderResult>
}

export interface DesignRenderServiceOptions {
  store: EngineStore
  resolveWorkspace: (taskId: string) => string | undefined
  now?: () => number
  /** 下载通道 URL 构造（boot 传 task-files 同源实现；缺省用镜像拼法并标注风险）。 */
  downloadUrl?: (taskId: string, path: string) => string
}

/** 与 `bus/taskFiles` 的 `fileContentUrl(taskId, path, {download:true})` 同形（镜像实现）。 */
export function defaultDesignDownloadUrl(taskId: string, path: string): string {
  const params = new URLSearchParams({ taskId, path, download: '1' })
  return `/api/file-content?${params.toString()}`
}

/**
 * `ctx.provide('designRender')` 的服务实现：HTML 真实导出；PDF / PPTX 如实 NOT_RUN。
 *
 * **PDF 内联渲染风险**：`/api/file-content` 当前对 `application/pdf` 返回可内联的
 * `application/pdf`（没有强制 attachment）。因此本 seam 对 PDF 产物一律返回
 * `pdfTransport: 'download-only'` + `downloadPath`，读面不得把 PDF 塞进 iframe；
 * HTTP 层修正在 event-bus 写租约内（本 Lane 只登记，不改）。
 */
export function createDesignRenderService(options: DesignRenderServiceOptions): DesignRenderService {
  const now = options.now ?? Date.now
  const downloadUrl = options.downloadUrl ?? defaultDesignDownloadUrl
  const descriptors: DesignRenderFormatDescriptor[] = [
    {
      format: 'html',
      state: 'COMPLETED',
      rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION,
      note: 'HTML 自包含导出真实实现（内联 CSS / 脚本 / 小图片为单文件）',
    },
    {
      format: 'pdf',
      state: 'NOT_RUN',
      rendererVersion: null,
      note: 'PDF 渲染器 NOT_RUN（后续 Bundle 接入）；产物只允许走 download 通道（内联 PDF 风险登记）',
    },
    {
      format: 'pptx',
      state: 'NOT_RUN',
      rendererVersion: null,
      note: 'PPTX 渲染器 NOT_RUN（后续 Bundle 接入）',
    },
  ]
  return {
    formats() {
      return descriptors.map((descriptor) => ({ ...descriptor }))
    },
    async render(request) {
      if (request.format === 'pdf' || request.format === 'pptx') {
        return {
          status: 'NOT_RUN',
          format: request.format,
          rendererVersion: null,
          ...(request.format === 'pdf' ? { pdfTransport: 'download-only' as const } : {}),
          error: `RENDERER_NOT_RUN: ${request.format.toUpperCase()} 渲染器尚未接入（v1 仅 HTML 自包含导出）`,
        }
      }
      const workspaceRoot = options.resolveWorkspace(request.taskId)
      if (workspaceRoot === undefined) {
        return {
          status: 'FAILED',
          format: 'html',
          rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION,
          error: `WORKSPACE_UNAVAILABLE: 任务工作区不可用（${request.taskId}）`,
        }
      }
      let outcome: HtmlSelfContainedExportOutcome
      try {
        outcome = exportHtmlSelfContained(options.store, workspaceRoot, {
          taskId: request.taskId,
          sourcePath: request.sourcePath,
          ...(request.runId === undefined || request.runId === null ? {} : { runId: request.runId }),
          now: now(),
        })
      } catch (error) {
        // 落盘 / 版本记录失败：seam 不 reject，如实回 FAILED（调用方要看到失败而不是悬挂）。
        return {
          status: 'FAILED',
          format: 'html',
          rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION,
          error: `EXPORT_FAILED: ${error instanceof Error ? error.message : String(error)}`,
        }
      }
      const result = outcome.result
      if (result.status === 'FAILED') {
        return {
          status: 'FAILED',
          format: 'html',
          rendererVersion: HTML_SELF_CONTAINED_RENDERER_VERSION,
          ...(result.error === undefined ? {} : { error: result.error }),
        }
      }
      return {
        status: 'COMPLETED',
        format: 'html',
        rendererVersion: result.rendererVersion,
        path: result.path,
        sha256: result.sha256,
        bytes: result.bytes,
        ...(outcome.version === null ? {} : { artifactVersionId: outcome.version.id }),
        downloadPath: downloadUrl(request.taskId, result.path ?? ''),
        selfContained: result.selfContained,
        inlined: result.inlined,
        skipped: result.skipped,
        residualLocalRefs: result.residualLocalRefs,
      }
    },
  }
}

/** 便于探针 / 测试判断文件是否真的存在（导出后抽查）。 */
export function exportedFileExists(workspaceRoot: string, path: string): boolean {
  return existsSync(join(resolve(workspaceRoot), path))
}
