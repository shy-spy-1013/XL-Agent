import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beijingDateOf } from '../../packages/core-services/personal-memory/src/calendar.ts'
import type { EvalCase, EvalCaseResult } from './types.ts'

export interface ScheduledEvalCase {
  readonly index: number
  readonly item: EvalCase
  readonly weight: number
}

export interface WorkerPoolOptions {
  readonly cliScriptPath: string
  readonly cases: readonly EvalCase[]
  readonly concurrency: number
  /** 每次尝试的硬超时。默认按用例重量选择。 */
  readonly attemptTimeoutMs?: number
  readonly stubMode: boolean
  readonly providerId: string
  readonly modelId: string
  readonly materialRetentionTurns?: number
  readonly compactionSoftTokens?: number
  readonly onCaseDone?: (doneCount: number, total: number, result: EvalCaseResult) => void
  readonly onRateLimitRetry?: (caseId: string, retryIndex: number, maxRetries: number, delayMs: number) => void
}

const VERY_SLOW_CASE_IDS = new Set(['N07', 'N14'])
const SLOW_CASE_IDS = new Set(['T29'])
const HEAVY_CASE_IDS = new Set(['T14', 'H05'])
const MEDIUM_SLOW_CASE_IDS = new Set(['T13', 'T26', 'T31', 'T32', 'T33', 'T09', 'N26', 'H02', 'H03'])
const RATE_LIMIT_PATTERN = /429|RATE_LIMIT|AccountRateLimitExceeded|Too Many Requests/i
const RATE_LIMIT_RETRY_DELAYS_MS = [15_000, 30_000, 45_000]

export function estimateCaseDispatchWeight(item: EvalCase): number {
  let weight = item.steps.length * 2
  if (VERY_SLOW_CASE_IDS.has(item.id)) weight += 120
  else if (SLOW_CASE_IDS.has(item.id)) weight += 95
  if (HEAVY_CASE_IDS.has(item.id) || item.tags.includes('heavy')) weight += 70
  else if (MEDIUM_SLOW_CASE_IDS.has(item.id)) weight += 40
  return weight
}

export function buildHeavyFirstSchedule(cases: readonly EvalCase[]): ScheduledEvalCase[] {
  return cases
    .map((item, index) => ({
      index,
      item,
      weight: estimateCaseDispatchWeight(item),
    }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
}

// 对象属性顺序无关，记忆和历史的展示顺序有关。
function stableDigest(value: unknown): string {
  const canonical = JSON.stringify(value, (_key, row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row
    return Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]]))
  })
  return createHash('sha256').update(canonical).digest('hex')
}

export function prefixKey(item: EvalCase): string {
  return stableDigest(Object.fromEntries(Object.entries(item).filter(([name]) =>
    /^(seed|system|extra|now|enable|compaction|material|prompt|model|provider)/iu.test(name))))
}

// 同样大小的独立桶，优先相邻派发首屏相同的题。主提示只展示北京日期、已连接服务和
// 唯一记忆（同 key 对应同一持久化 id）。此处仅影响排序，不参与合桶或预热。
function promptAffinity(item: EvalCase): string {
  return prefixKey({
    ...item,
    nowMs: Date.parse(beijingDateOf(item.nowMs)),
    seedEmail: item.seedEmail?.connectedInitially === false ? undefined : item.seedEmail,
    seedDrive: item.seedDrive?.connectedInitially === false ? undefined : item.seedDrive,
    seedMemories: [...new Map(item.seedMemories.map(seed => [seed.key, seed])).values()],
  })
}

export function buildCacheFriendlySchedule(cases: readonly EvalCase[]): ScheduledEvalCase[] {
  const buckets = new Map<string, ScheduledEvalCase[]>()
  for (const [index, item] of cases.entries()) {
    const key = prefixKey(item)
    const bucket = buckets.get(key) ?? []
    bucket.push({ index, item, weight: estimateCaseDispatchWeight(item) })
    buckets.set(key, bucket)
  }
  const neighbors = new Map<string, number>()
  const ordered = [...buckets.values()].map(bucket => {
    bucket.sort((a, b) => b.weight - a.weight || a.index - b.index)
    const affinity = promptAffinity(bucket[0]!.item)
    neighbors.set(affinity, (neighbors.get(affinity) ?? 0) + bucket.length)
    return { bucket, affinity }
  })
  const rank = new Map<string, number>()
  for (const { affinity } of ordered) if (!rank.has(affinity)) rank.set(affinity, rank.size)
  return ordered.sort((a, b) => b.bucket.length - a.bucket.length
    || neighbors.get(b.affinity)! - neighbors.get(a.affinity)!
    || rank.get(a.affinity)! - rank.get(b.affinity)!
    || b.bucket[0]!.weight - a.bucket[0]!.weight)
    .flatMap(({ bucket }) => bucket)
}

export function isRateLimitErrorMessage(msg: string | undefined): boolean {
  return msg !== undefined && RATE_LIMIT_PATTERN.test(msg)
}

export function buildErrorCaseResult(
  item: EvalCase,
  providerId: string,
  modelId: string,
  msg: string,
): EvalCaseResult {
  return {
    caseId: item.id,
    title: item.title,
    suite: item.suite,
    group: item.group,
    tags: [...item.tags],
    providerId,
    modelId,
    finalReply: '',
    allReplies: [],
    toolTraces: [],
    outcome: {
      memoriesBefore: [],
      memoriesAfter: [],
      addedMemories: [],
      addedMemoriesByStage: {},
      extractionRecords: [],
      seededIdByKey: {},
      currentEpisodesBefore: [],
      currentEpisodesAfter: [],
      otherEpisodesBefore: [],
      otherEpisodesAfter: [],
      compactionStatuses: [],
      lastSessionId: '',
      oldTurnsShadowed: false,
      surfaceNodeCountAfterLastStep: 0,
      systemPrompts: [],
    },
    codeChecks: item.codeChecks.map((c) => ({ id: c.id, label: c.label, pass: false, reason: `运行异常：${msg}` })),
    allCodeChecksPassed: false,
    rubric: item.rubric,
    usage: {
      inputTokens: 0,
      uncachedInputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheHitRate: 0,
      estimatedCny: 0,
      callCount: 0,
      durationMs: 0,
    },
    error: msg,
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const separateProcessGroup = process.platform !== 'win32'

function killWorker(child: ChildProcess): void {
  const pid = child.pid
  if (!pid || pid <= 1 || pid === process.pid) return
  try {
    // 只对本池以 detached 创建的独立组发送信号，绝不使用调用者所在进程组。
    if (separateProcessGroup) process.kill(-pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
}

function runWorkerAttempt(input: {
  cliScriptPath: string
  item: EvalCase
  outFile: string
  stubMode: boolean
  providerId: string
  modelId: string
  materialRetentionTurns?: number
  compactionSoftTokens?: number
  attemptTimeoutMs?: number
  activeChildren: Set<ChildProcess>
}): Promise<EvalCaseResult> {
  const { item, outFile } = input
  const timeoutMs = input.attemptTimeoutMs ?? (item.tags.includes('heavy') ? 390_000 : 210_000)
  const childArgs = [
    ...process.execArgv,
    input.cliScriptPath,
    '--worker-case',
    item.id,
    '--worker-out',
    outFile,
    ...(input.stubMode ? ['--stub'] : []),
    ...(input.materialRetentionTurns !== undefined ? ['--material-retention', String(input.materialRetentionTurns)] : []),
    ...(input.compactionSoftTokens !== undefined ? ['--compaction-soft-tokens', String(input.compactionSoftTokens)] : []),
  ]

  return new Promise<EvalCaseResult>((resolve) => {
    let stderrTail = ''
    let timedOut = false
    let settled = false
    const attemptDir = mkdtempSync(outFile + '.tmp-')

    const child = spawn(process.execPath, childArgs, {
      cwd: process.cwd(),
      detached: separateProcessGroup,
      env: { ...process.env, TMPDIR: attemptDir, TEMP: attemptDir, TMP: attemptDir },
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    input.activeChildren.add(child)

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      killWorker(child)
    }, timeoutMs)

    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderrTail += chunk.toString()
      if (stderrTail.length > 2_000) {
        stderrTail = stderrTail.slice(-2_000)
      }
    })

    const finish = (code: number | null, signal: NodeJS.Signals | null, spawnErr?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timeoutTimer)
      // SIGKILL 不运行子进程 finally。每次重试单独持有目录，父进程按所有权回收。
      try { rmSync(attemptDir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* 池退出时重试 */ }
      input.activeChildren.delete(child)

      let parsed: EvalCaseResult | undefined
      if (existsSync(outFile)) {
        try {
          parsed = JSON.parse(readFileSync(outFile, 'utf8')) as EvalCaseResult
        } catch {
          parsed = undefined
        }
        try { unlinkSync(outFile) } catch { /* ignore cleanup error */ }
      }

      if (!timedOut && parsed !== undefined && spawnErr === undefined) {
        resolve(parsed)
        return
      }

      const stderrSnippet = stderrTail.trim().slice(-400)
      const reasonParts: string[] = []
      if (spawnErr !== undefined) reasonParts.push(`子进程启动失败：${spawnErr.message}`)
      else if (timedOut) reasonParts.push(`子进程超时（${Math.round(timeoutMs / 1000)}s）`)
      else reasonParts.push(`子进程异常退出（code=${String(code)}, signal=${String(signal)}）`)
      if (stderrSnippet.length > 0) reasonParts.push(stderrSnippet)
      resolve(buildErrorCaseResult(item, input.providerId, input.modelId, reasonParts.join(' | ')))
    }

    child.on('error', (err) => finish(null, null, err))
    child.on('close', (code, signal) => finish(code, signal))
  })
}

export async function runCasesInWorkerPool(options: WorkerPoolOptions): Promise<EvalCaseResult[]> {
  const { cases } = options
  if (cases.length === 0) return []

  const workerCount = Math.max(1, Math.min(Math.trunc(options.concurrency), cases.length))
  const queue = buildCacheFriendlySchedule(cases)
  const tempDir = mkdtempSync(join(tmpdir(), 'xiaoling-eval-pool-'))
  const results = new Array<EvalCaseResult>(cases.length)
  const activeChildren = new Set<ChildProcess>()
  let cursor = 0
  let completedCount = 0
  let cooldownUntil = 0
  let attemptSeq = 0
  let aborted = false

  const terminateChildrenAndCleanup = () => {
    if (aborted) return
    aborted = true
    for (const child of activeChildren) {
      killWorker(child)
    }
    try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 3 }) } catch { /* 尽力清理 */ }
  }

  const onSigInt = () => {
    terminateChildrenAndCleanup()
    process.exit(130)
  }
  const onSigTerm = () => {
    terminateChildrenAndCleanup()
    process.exit(143)
  }
  process.once('exit', terminateChildrenAndCleanup)
  process.once('SIGINT', onSigInt)
  process.once('SIGTERM', onSigTerm)

  const runOne = async (next: ScheduledEvalCase): Promise<void> => {
    const waitBeforeStart = cooldownUntil - Date.now()
    if (waitBeforeStart > 0) {
      await sleep(waitBeforeStart)
    }
    if (aborted) return

    const attempt = () => runWorkerAttempt({
      cliScriptPath: options.cliScriptPath,
      item: next.item,
      outFile: join(tempDir, `attempt-${++attemptSeq}.json`),
      stubMode: options.stubMode,
      providerId: options.providerId,
      modelId: options.modelId,
      materialRetentionTurns: options.materialRetentionTurns,
      compactionSoftTokens: options.compactionSoftTokens,
      attemptTimeoutMs: options.attemptTimeoutMs,
      activeChildren,
    })
    let res = await attempt()
    if (!options.stubMode && !aborted) {
      for (let retryIdx = 0; retryIdx < RATE_LIMIT_RETRY_DELAYS_MS.length; retryIdx += 1) {
        if (!isRateLimitErrorMessage(res.error)) break
        const baseDelay = RATE_LIMIT_RETRY_DELAYS_MS[retryIdx]!
        const jitter = Math.floor(Math.random() * 3_000)
        const delayMs = baseDelay + jitter
        cooldownUntil = Math.max(cooldownUntil, Date.now() + delayMs)
        options.onRateLimitRetry?.(next.item.id, retryIdx + 1, RATE_LIMIT_RETRY_DELAYS_MS.length, delayMs)
        const remaining = cooldownUntil - Date.now()
        if (remaining > 0) await sleep(remaining)
        if (aborted) break
        res = await attempt()
      }
    }

    results[next.index] = res
    completedCount += 1
    options.onCaseDone?.(completedCount, cases.length, res)
  }

  const runWorkerLoop = async (): Promise<void> => {
    while (!aborted && cursor < queue.length) {
      await runOne(queue[cursor++]!)
    }
  }

  try {
    if (!options.stubMode && workerCount > 1 && queue.length > 1) {
      // 热身题也是正式结果。最大桶全为重题时直接并发，不重复跑题。
      const largest = prefixKey(queue[0]!.item)
      const warmup = queue.findLastIndex(({ item }) => !item.tags.includes('heavy') && prefixKey(item) === largest)
      if (warmup >= 0) await runOne(queue.splice(warmup, 1)[0]!)
    }
    const workers = Array.from({ length: workerCount }, () => runWorkerLoop())
    await Promise.all(workers)
  } finally {
    process.removeListener('exit', terminateChildrenAndCleanup)
    process.removeListener('SIGINT', onSigInt)
    process.removeListener('SIGTERM', onSigTerm)
    terminateChildrenAndCleanup()
  }

  return results
}
