import { spawn, type ChildProcess } from 'node:child_process'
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

function prefixKey(item: EvalCase): string {
  return JSON.stringify([
    beijingDateOf(item.nowMs),
    item.seedEmail !== undefined && item.seedEmail.connectedInitially !== false,
    item.seedDrive !== undefined && item.seedDrive.connectedInitially !== false,
    item.seedAce3 ?? '', item.seedAce4 ?? '',
    item.seedMemories.slice(0, 10).map(seed => seed.key),
  ])
}

export function buildCacheFriendlySchedule(cases: readonly EvalCase[]): ScheduledEvalCase[] {
  const buckets = new Map<string, ScheduledEvalCase[]>()
  for (const [index, item] of cases.entries()) {
    const key = prefixKey(item)
    const bucket = buckets.get(key) ?? []
    bucket.push({ index, item, weight: estimateCaseDispatchWeight(item) })
    buckets.set(key, bucket)
  }
  return [...buckets.values()]
    .sort((a, b) => b.length - a.length)
    .flatMap(bucket => bucket.sort((a, b) => b.weight - a.weight || a.index - b.index))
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

function runWorkerAttempt(input: {
  cliScriptPath: string
  item: EvalCase
  outFile: string
  stubMode: boolean
  providerId: string
  modelId: string
  materialRetentionTurns?: number
  compactionSoftTokens?: number
  activeChildren: Set<ChildProcess>
}): Promise<EvalCaseResult> {
  const { item, outFile } = input
  const timeoutMs = item.tags.includes('heavy') ? 390_000 : 210_000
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
    let killTimer: ReturnType<typeof setTimeout> | undefined

    const child = spawn(process.execPath, childArgs, {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
    input.activeChildren.add(child)

    const timeoutTimer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL') } catch { /* already exited */ }
      }, 3_000)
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
      if (killTimer !== undefined) clearTimeout(killTimer)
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

      if (parsed !== undefined && spawnErr === undefined) {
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
  const tempDir = mkdtempSync(join(tmpdir(), 'xiaoling-eval-pool-'))
  const queue = buildCacheFriendlySchedule(cases)
  const results = new Array<EvalCaseResult>(cases.length)
  const activeChildren = new Set<ChildProcess>()
  let cursor = 0
  let completedCount = 0
  let cooldownUntil = 0
  let attemptSeq = 0
  let aborted = false

  const terminateChildrenAndCleanup = () => {
    aborted = true
    for (const child of activeChildren) {
      try { child.kill('SIGTERM') } catch { /* already exited */ }
    }
    try { rmSync(tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  const onSigInt = () => {
    terminateChildrenAndCleanup()
    process.exit(130)
  }
  const onSigTerm = () => {
    terminateChildrenAndCleanup()
    process.exit(143)
  }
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
      outFile: join(tempDir, `${next.item.id}-${++attemptSeq}.json`),
      stubMode: options.stubMode,
      providerId: options.providerId,
      modelId: options.modelId,
      materialRetentionTurns: options.materialRetentionTurns,
      compactionSoftTokens: options.compactionSoftTokens,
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
    process.removeListener('SIGINT', onSigInt)
    process.removeListener('SIGTERM', onSigTerm)
    terminateChildrenAndCleanup()
  }

  return results
}
