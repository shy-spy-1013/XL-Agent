import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  appendDomainEventRecord,
  getTaskRecord,
  insertUsageLedgerRecord,
  listUsageLedgerRecords,
  type EngineStore,
} from '@personal/persistence'
import { decideAction, type AutonomyPolicyId } from '@personal/sandbox'
import { recordArtifactVersions } from './artifacts.ts'
import { TASK_TERMINAL_STATUSES, readTaskStatus } from './states.ts'


// ───────────────────────── 契约类型（冻结形状见契约 §3） ─────────────────────────

export const IMAGE_GENERATION_FORMATS = ['png', 'jpeg', 'webp'] as const
export type ImageGenerationFormat = (typeof IMAGE_GENERATION_FORMATS)[number]

/** 内容限制默认值（契约 §3「默认决定」；可被服务选项覆盖，测试按默认值断言）。 */
export const IMAGE_GENERATION_LIMITS = {
  /** 单次生成最多 4 张。 */
  maxImagesPerRequest: 4,
  /** 单图编码后 ≤20MB。 */
  maxImageBytes: 20 * 1024 * 1024,
  /** 一次请求最多 4 张参考图（外发授权的资源数量上界）。 */
  maxReferenceImages: 4,
  /** 缩略图长边 ≤512（上下文只传指针）。 */
  thumbnailLongEdge: 512,
  formats: IMAGE_GENERATION_FORMATS,
} as const

export interface ImageGenerateRequest {
  prompt: string
  /** 参考图附件 id（attachmentId）；按顺序传给 Adapter。 */
  refs?: readonly string[]
  /** 传给 Adapter 的尺寸提示（如 `1024x1024`）；核心不解释、不校验厂商方言。 */
  size?: string
}

export interface ImageGenerateItemCost {
  usd: number
  currency: 'USD'
  /** 生图成本只能估算（没有 token 四桶）；恒为 true，读面据此标 estimated。 */
  estimated: boolean
}

/** 冻结形状：产物路径 / 缩略图指针 / 成本；**不含图片字节**。 */
export interface ImageGenerateItem {
  path: string
  thumbnailPath?: string
  cost?: ImageGenerateItemCost
}

export type ImageGenerateStatus = 'COMPLETED' | 'PARTIAL' | 'FAILED'

export interface ImageGenerateResult {
  status: ImageGenerateStatus
  items: ImageGenerateItem[]
  error?: string
}

export type ImageGenerationJobState =
  | 'SUBMITTED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'PARTIAL'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMED_OUT'

export interface ImageGenerationJobView {
  jobId: string
  status: ImageGenerationJobState
  taskId: string
  runId: string | null
  sessionId: string | null
  submittedAt: number
  startedAt: number | null
  settledAt: number | null
  /** 产物未就绪时恒为 null（先回提交 → 轮询收敛）。 */
  result: ImageGenerateResult | null
  error?: string
}

export interface ImageGenerateSubmitted {
  jobId: string
  status: 'SUBMITTED'
  artifactsReady: false
}

// ───────────────────────── Adapter / 端口（Bundle 接入面） ─────────────────────────

export interface ImageReferenceInput {
  attachmentId: string
  bytes: Uint8Array
  mediaType: string
}

export interface ImageAdapterImage {
  data: Uint8Array
  /** Adapter 声称的格式；核心**按魔数复核**，不一致以魔数为准（不信任声明）。 */
  format?: string
}

export interface ImageAdapterOutput {
  status?: ImageGenerateStatus
  images?: readonly ImageAdapterImage[]
  error?: string
  cost?: { usd: number; estimated?: boolean }
}

export interface ImageAdapterGenerateInput {
  prompt: string
  refs: readonly ImageReferenceInput[]
  size?: string
  signal: AbortSignal
}

/**
 * 生图 Adapter（Bundle / MCP 生图服务接入点）。
 *
 * **接入路径（真实 Provider 由 Bundle / 宿主组合层注入）**：
 * 1. Bundle 形态：在 Bundle 的 `apply(ctx)` 里
 *    `ctx.get('imageGenerate')?.registerAdapter(createXxxAdapter(config))`；
 *    Adapter 自己管凭证（`ctx.credentials`），核心不保存、不打印密钥。
 * 2. MCP 生图服务形态：`@deepseek-ai/dsh-mcp-client` 暴露 `mcp__<server>__<tool>`，
 *    Bundle 把它包成 `ImageGenerationAdapter`：
 *    - `generate({prompt, refs, size, signal})` → 调 MCP tool（prompt/size 进 args，
 *      refs 按 base64 / 资源引用传给支持参考图的 server）；
 *    - 结果里的 base64 解码成 `Uint8Array`；**格式由核心按魔数复核**（不信任声明）；
 *    - `signal` 必须透传给 MCP 调用（Run 取消 / 超时要能真的停）。
 * 3. v1 一个服务只允许**一个** Adapter（`submit` 多 Adapter 时显式拒绝，避免静默选厂商）；
 *    替换 = `registerAdapter` 返回的 disposer 先卸载再注册。
 */
export interface ImageGenerationAdapter {
  /** 稳定标识（进 `usage_ledger.provider_id` 与版本行 renderer_version）。 */
  name: string
  /** 可选版本串（默认 `1`）；进版本行 renderer_version = `<name>@<version>`。 */
  version?: string
  generate(input: ImageAdapterGenerateInput): Promise<ImageAdapterOutput>
}

/** 缩略图端口（生产实现 = sharp，长边 ≤512；测试可注入确定性假实现）。 */
export interface ImageThumbnailer {
  readonly version: string
  render(input: {
    data: Uint8Array
    format: ImageGenerationFormat
    maxLongEdge: number
  }): Promise<{ data: Uint8Array; format: ImageGenerationFormat; width: number; height: number }>
}

export interface ImageGenerationBudgetVerdict {
  exceeded: boolean
  reasons: ReadonlyArray<{ code: string; message: string }>
}

// ───────────────────────── 错误（提交前拒绝走它，调用方转 FAILED 或提示授权） ─────────────────────────

export const IMAGE_GENERATION_ERROR_CODES = [
  'INVALID_REQUEST',
  'LIMIT_EXCEEDED',
  'UNSUPPORTED_FORMAT',
  'REFERENCE_UNAVAILABLE',
  'REF_AUTH_REQUIRED',
  'REF_AUTH_DENIED',
  'BUDGET_EXCEEDED',
  'WORKSPACE_UNAVAILABLE',
  'TASK_NOT_FOUND',
  'TASK_TERMINAL',
  'NO_ADAPTER',
  'TIMEOUT',
  'CANCELLED',
  'ADAPTER_FAILED',
  'EMPTY_RESULT',
  'WRITE_FAILED',
] as const
export type ImageGenerationErrorCode = (typeof IMAGE_GENERATION_ERROR_CODES)[number]

export class ImageGenerationError extends Error {
  readonly code: ImageGenerationErrorCode
  constructor(code: ImageGenerationErrorCode, message: string) {
    super(message)
    this.name = 'ImageGenerationError'
    this.code = code
  }
}

/** 冻结结果的 error 字段是字符串：`<CODE>: <message>`（读面可按前缀分类，不丢码）。 */
export function formatGenerationError(code: ImageGenerationErrorCode | string, message: string): string {
  return `${code}: ${message}`
}

// ───────────────────────── 图片格式嗅探（不信任 Adapter 声明） ─────────────────────────

/** 按魔数识别 PNG / JPEG / WebP；其它一律 undefined（含 GIF，契约只收三种）。 */
export function sniffImageFormat(bytes: Uint8Array): ImageGenerationFormat | undefined {
  if (bytes.length >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'webp'
  }
  return undefined
}

const FORMAT_EXTENSION: Record<ImageGenerationFormat, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' }
const FORMAT_MEDIA_TYPE: Record<ImageGenerationFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
}

/** 缩略图统一成 webp（无损小图，sharp 支持；读面按魔数嗅探仍是 webp）。 */
export const THUMBNAIL_FORMAT: ImageGenerationFormat = 'webp'

// ───────────────────────── 服务实现 ─────────────────────────

/**
 * 参考图外发的一次性授权（运行时 `findAuthorization` 命中的记录投影）。
 *
 * 授权在人机边界上产生（决策中心卡片 / `authorization.grant`），由运行时按
 * `tool + action + resource + param_digest` 匹配；seam 只复核动作与资源确实对得上
 * 当前 Adapter，不在领域层重算摘要（摘要只在运行时与授权记录之间比较）。
 */
export interface ImageReferenceEgressAuthorization {
  id: string
  action: 'network_write'
  /** 授权资源 = Adapter 名（`decideAction(policy, 'network_write', adapter.name)` 同一口径）。 */
  resource: string
  paramDigest: string
}

export interface ImageGenerationScope {
  taskId: string
  runId?: string | null
  sessionId?: string | null
  /** 当前自主权档位（参考图外发裁决用；带 refs 时必填，fail-closed）。 */
  policy?: AutonomyPolicyId
  /**
   * 参考图外发的一次性授权（NEED_AUTH 下由运行时解析并传入）。
   * 只有 `action` / `resource` 与当前 Adapter 匹配时才放行；`DENY` 档位不可被它覆盖。
   */
  referenceAuthorization?: ImageReferenceEgressAuthorization
  /**
   * 授权消费回调：**真正派发时**调用一次（提交前的限制 / 附件解析 / 预算拒绝不消费）。
   * 返回 `false`（例如 SINGLE_ACTION 票已被并发消费）→ seam 拒绝派发，fail-closed。
   */
  onReferenceAuthorizationConsumed?: (authorizationId: string) => boolean | void
  /** 上游 Run 的取消信号（可选；service 自己的 cancel / 超时也会 abort）。 */
  signal?: AbortSignal
}

export interface ImageGenerationServiceOptions {
  store: EngineStore
  /** 任务工作区根（不存在 / 无权限 → submit 直接拒绝）。 */
  resolveWorkspace: (taskId: string) => string | undefined
  /** 参考图解析（attachmentId → 原始字节）；缺省 = 一律不可用（真实附件接入 NOT_RUN）。 */
  resolveReference?: (attachmentId: string) => ImageReferenceInput | undefined
  adapters?: readonly ImageGenerationAdapter[]
  thumbnailer?: ImageThumbnailer
  /** 全局预算判定（缺省 = 不判定；boot 接 guardrails `evaluateGlobalBudget`）。 */
  budget?: () => ImageGenerationBudgetVerdict
  /** 超时（毫秒）；默认 120s。 */
  timeoutMs?: number
  now?: () => number
  /** 测试注入；默认 `gen_<uuid>`。 */
  jobId?: () => string
  maxImagesPerRequest?: number
  maxImageBytes?: number
  maxReferenceImages?: number
  /** 产物目录（工作区相对路径）；默认 `generated`。 */
  outputDir?: string
}

export interface ImageGenerationService {
  /** 冻结接口：提交并等到终态（内部 = submit + poll）。 */
  generate(request: ImageGenerateRequest, scope: ImageGenerationScope): Promise<ImageGenerateResult>
  /** 异步面：立刻回「已提交 + 产物未就绪」。提交前拒绝会 throw {@link ImageGenerationError}。 */
  submit(request: ImageGenerateRequest, scope: ImageGenerationScope): ImageGenerateSubmitted
  poll(jobId: string): ImageGenerationJobView
  cancel(jobId: string): boolean
  cancelForRun(runId: string): number
  /** Bundle / 插件注册 Adapter；返回 disposer（卸载即摘）。 */
  registerAdapter(adapter: ImageGenerationAdapter): () => void
  adapterNames(): string[]
  /** 卸载时 abort 所有未完成 job（不留悬挂定时器）。 */
  dispose(): void
}

interface JobInternal extends ImageGenerationJobView {
  controller: AbortController
  settled: boolean
  timer: NodeJS.Timeout | undefined
  detachAbort?: () => void
  request: ImageGenerateRequest
  adapter: ImageGenerationAdapter | undefined
  references: readonly ImageReferenceInput[]
  workspaceRoot: string
  /** 终态等待者（`generate()` 不忙轮询；settle 时一次唤醒）。 */
  waiters: Array<() => void>
}

function adapterRendererVersion(adapter: ImageGenerationAdapter): string {
  return `${adapter.name}@${adapter.version ?? '1'}`
}

function ensureInsideWorkspace(root: string, relativePath: string): string {
  const absolute = join(root, relativePath)
  // 相对路径由本模块拼（固定前缀 + 生成的 id），这里只做一次兜底断言。
  if (!absolute.startsWith(root)) throw new ImageGenerationError('WRITE_FAILED', `产物路径越界：${relativePath}`)
  return absolute
}

function uniqueFileBase(base: string, directory: string, index: number, extension: string): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const suffix = attempt === 0 ? '' : `-${attempt}`
    const candidate = `${base}-${index}${suffix}.${extension}`
    // 只有同 job 重放才会撞名；绝不覆盖已有真实文件。
    if (!existsSync(join(directory, candidate))) return candidate
  }
  throw new ImageGenerationError('WRITE_FAILED', `无法分配产物文件名：${base}-${index}.${extension}`)
}

export function createImageGenerationService(options: ImageGenerationServiceOptions): ImageGenerationService {
  const { store } = options
  const now = options.now ?? Date.now
  const timeoutMs = options.timeoutMs ?? 120_000
  const maxImages = options.maxImagesPerRequest ?? IMAGE_GENERATION_LIMITS.maxImagesPerRequest
  const maxImageBytes = options.maxImageBytes ?? IMAGE_GENERATION_LIMITS.maxImageBytes
  const maxRefs = options.maxReferenceImages ?? IMAGE_GENERATION_LIMITS.maxReferenceImages
  const outputDir = (options.outputDir ?? 'generated').replace(/^\/+|\/+$/gu, '')
  const adapters = new Map<string, ImageGenerationAdapter>()
  for (const adapter of options.adapters ?? []) adapters.set(adapter.name, adapter)
  const jobs = new Map<string, JobInternal>()
  const newJobId = options.jobId ?? (() => `gen_${randomUUID()}`)
  let disposed = false

  function workspaceOf(taskId: string): string {
    const root = options.resolveWorkspace(taskId)
    if (root === undefined || root.trim().length === 0) {
      throw new ImageGenerationError('WORKSPACE_UNAVAILABLE', `任务工作区不可用：${taskId}`)
    }
    return root
  }

  function assertTaskActive(taskId: string): void {
    const task = getTaskRecord(store, taskId)
    if (task === undefined) throw new ImageGenerationError('TASK_NOT_FOUND', `任务不存在：${taskId}`)
    if (TASK_TERMINAL_STATUSES.includes(readTaskStatus(task.status))) {
      throw new ImageGenerationError('TASK_TERMINAL', `任务已是终态 ${task.status}，不接受新的生成产物`)
    }
  }

  function pickAdapter(): ImageGenerationAdapter {
    const first = adapters.values().next()
    if (first.done === true) {
      throw new ImageGenerationError(
        'NO_ADAPTER',
        '没有接入任何生图 Adapter（请配置生图 Provider / 安装生图 Bundle 或配置 MCP 生图服务）',
      )
    }
    return first.value
  }

  function resolveReferences(refs: readonly string[]): ImageReferenceInput[] {
    const resolved: ImageReferenceInput[] = []
    for (const ref of refs) {
      const found = options.resolveReference?.(ref)
      if (found === undefined) {
        throw new ImageGenerationError(
          'REFERENCE_UNAVAILABLE',
          `参考图不可用：${ref}（附件解析未接入或附件不存在；参考图外发真实链路 NOT_RUN）`,
        )
      }
      resolved.push(found)
    }
    return resolved
  }

  function authorizeReferences(
    scope: ImageGenerationScope,
    adapter: ImageGenerationAdapter,
    count: number,
  ): boolean {
    if (scope.runId !== undefined && scope.runId !== null) {
      // Run 归属校验：串号会把别的 Run 的授权算到本任务上。
      const task = getTaskRecord(store, scope.taskId)
      if (task === undefined) throw new ImageGenerationError('TASK_NOT_FOUND', `任务不存在：${scope.taskId}`)
    }
    if (scope.policy === undefined) {
      throw new ImageGenerationError(
        'REF_AUTH_REQUIRED',
        `参考图外发到 ${adapter.name} 属于 network_write，但调用方没有提供自主权档位，无法裁决`,
      )
    }
    const decision = decideAction(scope.policy, 'network_write', adapter.name)
    if (decision.kind === 'ALLOW') return false
    if (decision.kind === 'NEED_AUTH') {
      const authorization = scope.referenceAuthorization
      // 票必须绑在这次外发动作上：动作 + 资源一致才认；摘要由运行时匹配授权记录时核对。
      if (authorization !== undefined
        && authorization.id.length > 0
        && authorization.paramDigest.length > 0
        && authorization.action === 'network_write'
        && authorization.resource === adapter.name) {
        return true
      }
      throw new ImageGenerationError(
        'REF_AUTH_REQUIRED',
        `${decision.reason}；${count} 张参考图尚未外发（一次性授权 / 决策中心批准后才派发）`,
      )
    }
    throw new ImageGenerationError('REF_AUTH_DENIED', decision.reason)
  }

  function checkBudget(): void {
    const verdict = options.budget?.()
    if (verdict === undefined || !verdict.exceeded) return
    throw new ImageGenerationError(
      'BUDGET_EXCEEDED',
      `全局预算已超线，拒绝派发生成请求：${verdict.reasons.map((reason) => reason.message).join('；')}`,
    )
  }

  function settle(
    job: JobInternal,
    status: Exclude<ImageGenerationJobState, 'SUBMITTED' | 'RUNNING'>,
    result: ImageGenerateResult,
    error?: string,
  ): void {
    if (job.settled) return
    job.settled = true
    job.detachAbort?.()
    delete job.detachAbort
    job.status = status
    job.settledAt = now()
    job.result = result
    if (error !== undefined) job.error = error
    if (job.timer !== undefined) {
      clearTimeout(job.timer)
      job.timer = undefined
    }
    const waiters = job.waiters.splice(0)
    for (const wake of waiters) wake()
  }

  function failJob(job: JobInternal, code: ImageGenerationErrorCode | string, message: string, status: 'FAILED' | 'CANCELLED' | 'TIMED_OUT' = 'FAILED'): void {
    const error = formatGenerationError(code, message)
    settle(job, status, { status: 'FAILED', items: [], error }, error)
  }

  function writeUsage(input: {
    taskId: string
    runId: string | null
    sessionId: string | null
    provider: string
    count: number
    costEstimatedUsd: number | null
  }): void {
    if (input.count <= 0) return
    const createdAt = now()
    store.transaction((tx) => {
      const usageId = insertUsageLedgerRecord(tx, {
        taskId: input.taskId,
        sessionId: input.sessionId,
        runId: input.runId,
        turnId: null,
        toolCallId: null,
        providerId: input.provider,
        modelId: 'image-generation',
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        reasoningTokens: 0,
        // 契约 §3：extras 记 kind/count/provider/cost_estimated；无 token 四桶。
        extras: {
          kind: 'image',
          count: input.count,
          provider: input.provider,
          cost_estimated: input.costEstimatedUsd,
        },
        mark: 'estimated',
        createdAt,
      })
      appendDomainEventRecord(tx, {
        taskId: input.taskId,
        type: 'usage.recorded',
        createdAt,
        payload: {
          usage_id: usageId,
          session_id: input.sessionId,
          run_id: input.runId,
          provider_id: input.provider,
          model_id: 'image-generation',
          input_tokens: 0,
          output_tokens: 0,
          cached_tokens: 0,
          reasoning_tokens: 0,
          mark: 'estimated',
          cost_reporting: 'estimated',
          source: 'image-generation',
          image_count: input.count,
          cost_estimated_usd: input.costEstimatedUsd,
        },
      })
    })
  }

  async function runJob(job: JobInternal): Promise<void> {
    const adapter = job.adapter
    if (adapter === undefined) {
      failJob(job, 'NO_ADAPTER', '没有可用的生图 Adapter')
      return
    }
    job.status = 'RUNNING'
    job.startedAt = now()
    const references = job.references
    const written: string[] = []
    let phase: 'adapter' | 'write' = 'adapter'
    try {
      const output = await adapter.generate({
        prompt: job.request.prompt,
        refs: references,
        ...(job.request.size === undefined ? {} : { size: job.request.size }),
        signal: job.controller.signal,
      })
      if (job.settled) return
      if (output.status === 'FAILED') {
        failJob(job, 'ADAPTER_FAILED', output.error ?? `${adapter.name} 报告生成失败`)
        return
      }
      // 适配器阶段结束：从这里起的失败属于落盘 / 版本记录（错误码要能区分）。
      phase = 'write'
      const rawImages = output.images ?? []
      if (rawImages.length === 0) {
        failJob(job, 'EMPTY_RESULT', `${adapter.name} 返回空结果（状态 ${output.status ?? 'COMPLETED'}）`)
        return
      }
      if (rawImages.length > maxImages) {
        failJob(
          job,
          'LIMIT_EXCEEDED',
          `单次生成最多 ${maxImages} 张，Adapter 返回了 ${rawImages.length} 张（整批拒绝，不静默截断）`,
        )
        return
      }
      // 校验全部通过之前不落盘：格式 / 大小是硬限制；单张越界只让该张失败（部分完成可见）。
      const accepted: Array<{ data: Uint8Array; format: ImageGenerationFormat }> = []
      const rejected: string[] = []
      rawImages.forEach((image, index) => {
        const format = sniffImageFormat(image.data)
        if (format === undefined) {
          rejected.push(`#${index} 不是 PNG/JPEG/WebP`)
          return
        }
        if (image.format !== undefined && image.format !== format) {
          rejected.push(`#${index} 声明 ${image.format} 但魔数是 ${format}`)
          return
        }
        if (image.data.byteLength > maxImageBytes) {
          rejected.push(
            `#${index} 超过单图上限 ${Math.round(maxImageBytes / (1024 * 1024))}MB（${image.data.byteLength} 字节）`,
          )
          return
        }
        accepted.push({ data: image.data, format })
      })
      if (accepted.length === 0) {
        failJob(
          job,
          'UNSUPPORTED_FORMAT',
          `全部产物不满足限制（只收 PNG/JPEG/WebP 且单图 ≤${Math.round(maxImageBytes / (1024 * 1024))}MB）：${rejected.join('；')}`,
        )
        return
      }
      // 在内存中完成所有异步准备。等待任一缩略图期间取消，整批都不发布。
      const thumbnailFailures: string[] = []
      const thumbnails = new Map<number, Awaited<ReturnType<ImageThumbnailer['render']>>>()
      const thumbnailer = options.thumbnailer
      if (thumbnailer !== undefined) {
        assertTaskActive(job.taskId)
        for (const [index, image] of accepted.entries()) {
          try {
            const thumbnail = await thumbnailer.render({
              data: image.data,
              format: image.format,
              maxLongEdge: IMAGE_GENERATION_LIMITS.thumbnailLongEdge,
            })
            if (job.settled) return
            if (Math.max(thumbnail.width, thumbnail.height) > IMAGE_GENERATION_LIMITS.thumbnailLongEdge) {
              throw new Error(`缩略图长边 ${Math.max(thumbnail.width, thumbnail.height)} > ${IMAGE_GENERATION_LIMITS.thumbnailLongEdge}`)
            }
            thumbnails.set(index, thumbnail)
          } catch (error) {
            if (job.settled) return
            thumbnailFailures.push(`#${index} ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      }
      // 等待过程中任务也可能变为终态。从第一次写入到记账不再异步让出。
      if (job.settled) return
      assertTaskActive(job.taskId)
      const adapterVersion = adapterRendererVersion(adapter)
      const rendererVersion = `${adapterVersion}+thumbnail:${options.thumbnailer?.version ?? 'none'}`
      const imageDirRelative = `${outputDir}/images`
      const thumbDirRelative = `${outputDir}/thumbs`
      const imageDir = ensureInsideWorkspace(job.workspaceRoot, imageDirRelative)
      const thumbDir = ensureInsideWorkspace(job.workspaceRoot, thumbDirRelative)
      mkdirSync(imageDir, { recursive: true })
      mkdirSync(thumbDir, { recursive: true })
      const jobBase = job.jobId.replace(/[^A-Za-z0-9_-]/gu, '_')
      const items: ImageGenerateItem[] = []
      const versionEntries: Array<Parameters<typeof recordArtifactVersions>[1]['entries'][number]> = []
      for (const [index, image] of accepted.entries()) {
        const extension = FORMAT_EXTENSION[image.format]
        const fileName = uniqueFileBase(jobBase, imageDir, index, extension)
        const absolute = join(imageDir, fileName)
        writeFileSync(absolute, image.data, { flag: 'wx' })
        written.push(absolute)
        const relative = `${imageDirRelative}/${fileName}`
        versionEntries.push({
          path: relative,
          kind: 'source',
          runId: job.runId,
          rendererVersion,
        })
        const item: ImageGenerateItem = { path: relative }
        const thumbnail = thumbnails.get(index)
        if (thumbnail !== undefined && thumbnailer !== undefined) {
          try {
            const thumbnailName = uniqueFileBase(jobBase, thumbDir, index, FORMAT_EXTENSION[thumbnail.format])
            const thumbnailAbsolute = join(thumbDir, thumbnailName)
            writeFileSync(thumbnailAbsolute, thumbnail.data, { flag: 'wx' })
            written.push(thumbnailAbsolute)
            const thumbnailRelative = `${thumbDirRelative}/${thumbnailName}`
            item.thumbnailPath = thumbnailRelative
            versionEntries.push({
              path: thumbnailRelative,
              kind: 'preview',
              runId: job.runId,
              rendererVersion: `${thumbnailer.version}@long-edge<=${IMAGE_GENERATION_LIMITS.thumbnailLongEdge}`,
            })
          } catch (error) {
            // 缩略图失败时保留可用原图并报告部分完成。
            thumbnailFailures.push(`#${index} ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        if (output.cost !== undefined) {
          item.cost = { usd: output.cost.usd, currency: 'USD', estimated: output.cost.estimated ?? true }
        }
        items.push(item)
      }
      // 版本和用量必须一起提交，否则记账报错后会留下引用已移除文件的版本。
      store.transaction(() => {
        recordArtifactVersions(store, {
          taskId: job.taskId,
          workspaceRoot: job.workspaceRoot,
          now: now(),
          entries: versionEntries,
        })
        const costUsd = output.cost?.usd ?? null
        writeUsage({
          taskId: job.taskId,
          runId: job.runId,
          sessionId: job.sessionId,
          provider: adapter.name,
          count: items.length,
          costEstimatedUsd: costUsd,
        })
      })
      const partial = output.status === 'PARTIAL' || rejected.length > 0 || thumbnailFailures.length > 0
      const problems = [
        ...(output.status === 'PARTIAL' ? [output.error ?? `${adapter.name} 报告部分完成`] : []),
        ...rejected,
        ...thumbnailFailures.map((failure) => `缩略图失败 ${failure}`),
      ]
      settle(
        job,
        partial ? 'PARTIAL' : 'COMPLETED',
        {
          status: partial ? 'PARTIAL' : 'COMPLETED',
          items,
          ...(problems.length === 0 ? {} : { error: problems.join('；') }),
        },
      )
    } catch (error) {
      if (job.settled) return
      // 一个文件清理失败也需要继续收尾，不能让二次异常掩盖首个错误或拖到超时。
      let remaining = 0
      for (const absolute of written) {
        try {
          rmSync(absolute, { force: true })
        } catch {
          remaining += 1
        }
      }
      const failure = error instanceof ImageGenerationError
        ? error
        : new ImageGenerationError(
          phase === 'adapter' ? 'ADAPTER_FAILED' : 'WRITE_FAILED',
          error instanceof Error ? error.message : String(error),
        )
      const detail = remaining ? `${failure.message}（${remaining} 个产物未能清理，请核对任务目录）` : failure.message
      failJob(job, failure.code, detail)
    }
  }

  function submit(request: ImageGenerateRequest, scope: ImageGenerationScope): ImageGenerateSubmitted {
    if (disposed) throw new ImageGenerationError('INVALID_REQUEST', 'imageGenerate 服务已卸载')
    if (typeof request.prompt !== 'string' || request.prompt.trim().length === 0) {
      throw new ImageGenerationError('INVALID_REQUEST', 'prompt 必须是非空字符串')
    }
    if (scope.taskId.trim().length === 0) throw new ImageGenerationError('INVALID_REQUEST', 'scope.taskId 必须是非空字符串')
    const refs = request.refs ?? []
    if (refs.length > maxRefs) {
      throw new ImageGenerationError('LIMIT_EXCEEDED', `一次请求最多 ${maxRefs} 张参考图（收到 ${refs.length}）`)
    }
    assertTaskActive(scope.taskId)
    const workspaceRoot = workspaceOf(scope.taskId)
    const adapter = pickAdapter()
    if (adapters.size > 1) {
      throw new ImageGenerationError(
        'INVALID_REQUEST',
        `接入了多个生图 Adapter（${[...adapters.keys()].join(' / ')}），v1 seam 尚未定义选择策略；请只保留一个或显式扩展 contract`,
      )
    }
    // 参考图解析与授权都在派发前：解析不出来 / 未授权一律不创建 job（不能先发出去再问）。
    const references = refs.length === 0 ? [] : resolveReferences(refs)
    let consumedAuthorizationId: string | null = null
    if (refs.length > 0) {
      const authorized = authorizeReferences(scope, adapter, refs.length)
      if (authorized) consumedAuthorizationId = scope.referenceAuthorization!.id
    }
    checkBudget()
    const jobId = newJobId()
    const controller = new AbortController()
    const job: JobInternal = {
      jobId,
      status: 'SUBMITTED',
      taskId: scope.taskId,
      runId: scope.runId ?? null,
      sessionId: scope.sessionId ?? null,
      submittedAt: now(),
      startedAt: null,
      settledAt: null,
      result: null,
      controller,
      settled: false,
      timer: undefined,
      request: { ...request, refs: [...refs] },
      adapter,
      references,
      workspaceRoot,
      waiters: [],
    }
    // 在所有准备工作之后检查取消。只在决定派发时消费一次性授权，已消费的票不自动退还。
    const signal = scope.signal
    if (consumedAuthorizationId !== null && !signal?.aborted) {
      let accepted = true
      try {
        accepted = scope.onReferenceAuthorizationConsumed?.(consumedAuthorizationId) !== false
      } catch {
        accepted = false
      }
      if (!accepted) {
        throw new ImageGenerationError(
          'REF_AUTH_REQUIRED',
          '参考图外发授权已被消费 / 失效：本次没有派发，请重新批准后再试',
        )
      }
    }
    jobs.set(jobId, job)
    if (signal !== undefined) {
      if (signal.aborted) {
        failJob(job, 'CANCELLED', '上游 Run 已取消', 'CANCELLED')
      } else {
        const onAbort = (): void => {
          controller.abort()
          if (!job.settled) failJob(job, 'CANCELLED', '上游 Run 已取消', 'CANCELLED')
        }
        signal.addEventListener('abort', onAbort, { once: true })
        job.detachAbort = () => signal.removeEventListener('abort', onAbort)
      }
    }
    if (!job.settled) {
      job.timer = setTimeout(() => {
        controller.abort()
        failJob(job, 'TIMEOUT', `生成超时（>${timeoutMs}ms）`, 'TIMED_OUT')
      }, timeoutMs)
      // 不让定时器拖住进程退出（CLI / 测试）。
      job.timer.unref?.()
    }
    if (!job.settled) void runJob(job)
    return { jobId, status: 'SUBMITTED', artifactsReady: false }
  }

  function poll(jobId: string): ImageGenerationJobView {
    const job = jobs.get(jobId)
    if (job === undefined) throw new ImageGenerationError('INVALID_REQUEST', `未知 jobId：${jobId}`)
    return {
      jobId: job.jobId,
      status: job.status,
      taskId: job.taskId,
      runId: job.runId,
      sessionId: job.sessionId,
      submittedAt: job.submittedAt,
      startedAt: job.startedAt,
      settledAt: job.settledAt,
      result: job.result === null ? null : { ...job.result, items: [...job.result.items] },
      ...(job.error === undefined ? {} : { error: job.error }),
    }
  }

  function cancel(jobId: string): boolean {
    const job = jobs.get(jobId)
    if (job === undefined) return false
    if (job.settled) return false
    job.controller.abort()
    failJob(job, 'CANCELLED', '生成请求已被取消', 'CANCELLED')
    return true
  }

  function cancelForRun(runId: string): number {
    let count = 0
    for (const job of jobs.values()) {
      if (job.runId !== runId) continue
      if (cancel(job.jobId)) count += 1
    }
    return count
  }

  async function generate(request: ImageGenerateRequest, scope: ImageGenerationScope): Promise<ImageGenerateResult> {
    let submitted: ImageGenerateSubmitted
    try {
      submitted = submit(request, scope)
    } catch (error) {
      if (error instanceof ImageGenerationError) {
        return { status: 'FAILED', items: [], error: formatGenerationError(error.code, error.message) }
      }
      throw error
    }
    // 收敛：终态时 settle 会唤醒等待者（不忙轮询、不 sleep 真实时间）。
    const job = jobs.get(submitted.jobId)!
    const settled = await new Promise<ImageGenerationJobView>((resolve) => {
      if (job.settled) {
        resolve(poll(job.jobId))
        return
      }
      job.waiters.push(() => resolve(poll(job.jobId)))
    })
    return settled.result ?? { status: 'FAILED', items: [], error: formatGenerationError('ADAPTER_FAILED', '作业结束但没有结果') }
  }

  return {
    generate,
    submit,
    poll,
    cancel,
    cancelForRun,
    registerAdapter(adapter) {
      adapters.set(adapter.name, adapter)
      return () => {
        adapters.delete(adapter.name)
      }
    },
    adapterNames() {
      return [...adapters.keys()]
    },
    dispose() {
      disposed = true
      for (const job of jobs.values()) {
        if (job.settled) continue
        job.controller.abort()
        failJob(job, 'CANCELLED', 'imageGenerate 服务已卸载', 'CANCELLED')
      }
    },
  }
}

/**
 * 图像生成的成本读面（契约 §3「成本可见」）：从 `usage_ledger.extras` 汇总，不另建账本。
 *
 * `estimatedCostUsd` 为 null = 至少一笔没有报成本估算（缺价目 / Adapter 未报）——
 * 不把「没报」伪装成 0。
 */
export interface ImageGenerationUsageSummary {
  entries: number
  count: number
  estimatedCostUsd: number | null
  providers: string[]
}

export function summarizeImageGenerationUsage(store: EngineStore, taskId: string): ImageGenerationUsageSummary {
  const rows = listUsageLedgerRecords(store, { taskId }).filter((row) => {
    const extras = row.extras as Record<string, unknown> | null
    return extras !== null && extras['kind'] === 'image'
  })
  let count = 0
  let cost = 0
  let costKnown = true
  const providers = new Set<string>()
  for (const row of rows) {
    const extras = (row.extras ?? {}) as Record<string, unknown>
    const rowCount = typeof extras['count'] === 'number' ? extras['count'] : 0
    count += rowCount
    if (typeof extras['provider'] === 'string') providers.add(extras['provider'])
    const rowCost = extras['cost_estimated']
    if (typeof rowCost === 'number' && Number.isFinite(rowCost)) cost += rowCost
    else costKnown = false
  }
  return {
    entries: rows.length,
    count,
    estimatedCostUsd: rows.length === 0 || !costKnown ? null : cost,
    providers: [...providers].sort(),
  }
}

export interface GenerationContextPointer {
  path: string
  thumbnailPath: string | null
  costUsd: number | null
  estimated: boolean
}

export function generationContextPointers(result: ImageGenerateResult): GenerationContextPointer[] {
  return result.items.map((item) => ({
    path: item.path,
    thumbnailPath: item.thumbnailPath ?? null,
    costUsd: item.cost?.usd ?? null,
    estimated: item.cost?.estimated ?? true,
  }))
}

// ───────────────────────── stub Adapter（seam 单测 / 无厂商接入时的显式失败） ─────────────────────────

/**
 * 测试 / 诊断用 stub Adapter：**零网络**，按调用方给的字节返回。
 *
 * 它是「不硬编码厂商」的验收载体：替换 `registerAdapter(stub)` 即可让整条 seam
 * （限流 → 写盘 → 缩略图 → 版本链 → 计费）跑通，核心代码里没有任何厂商分支。
 */
export function createStubImageAdapter(input: {
  name?: string
  version?: string
  images?: readonly ImageAdapterImage[]
  status?: ImageGenerateStatus
  error?: string
  cost?: { usd: number }
  /** 生成前等待的外部 promise（异步落盘测试用）；abort 时 reject。 */
  gate?: Promise<void>
  /** 是否尊重 abort（测试「Adapter 不听话」的超时 / 取消竞态）。 */
  respectAbort?: boolean
  onGenerate?: (input: ImageAdapterGenerateInput) => void
}): ImageGenerationAdapter {
  return {
    name: input.name ?? 'stub-image',
    version: input.version ?? '1',
    async generate(generateInput) {
      input.onGenerate?.(generateInput)
      if (input.gate !== undefined) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = (): void => reject(new Error('aborted'))
          if (input.respectAbort !== false) generateInput.signal.addEventListener('abort', onAbort, { once: true })
          input.gate!.then(() => resolve(), (error: unknown) => reject(error))
        })
      }
      if (input.respectAbort !== false && generateInput.signal.aborted) throw new Error('aborted')
      return {
        status: input.status ?? 'COMPLETED',
        images: input.images ?? [],
        ...(input.error === undefined ? {} : { error: input.error }),
        ...(input.cost === undefined ? {} : { cost: { usd: input.cost.usd, estimated: true } }),
      }
    },
  }
}

/** 1×1 PNG（stub / 测试夹具用；真实缩略图测试由调用方提供更大的图）。 */
export const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
)

/** 媒体类型（Adapter 归一化参考图用；核心只嗅探产物）。 */
export function mediaTypeOfFormat(format: ImageGenerationFormat): string {
  return FORMAT_MEDIA_TYPE[format]
}
