import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import type { EvalRunSummary } from './summary-gate.ts'
import { resolveModelPricing } from '../../packages/core-services/cost-metering/src/pi-ai-catalog.ts'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EVAL_CASES } from './cases.ts'
import { ALL_EVAL_CASES, MATERIAL_AB_CASES } from './extension-cases.ts'
import { HARD_CHALLENGE_CASES } from './hard-cases.ts'
import { V2_CORE_CASES } from './v2-core-cases.ts'
import { V3_NEW_CASES } from './v3-new-cases.ts'
import {
  buildJudgePacket, dedupePromptPayloads, evaluateOverallCasePass, passMetrics, purposeUsageTable,
  renderHtmlReport, restorePromptPayloads, splitJudgeBatches, summarizePairedModels, validateJudgeVerdictFile, wilson95,
} from './report.ts'
import { mergeEvalEnvWithLocalFile, resolveRealModelConfigFromEnv, runEvalCase } from './sandbox-runner.ts'
import { createEvalStubExtractRunner, EvalStubLlmAdapter } from './stub-adapter.ts'
import type { EvalCase, EvalCaseResult, EvalRunArtifact, JudgeVerdictFile } from './types.ts'
import { buildErrorCaseResult, isRateLimitErrorMessage, runCasesInWorkerPool } from './worker-pool.ts'

const catalog = [...ALL_EVAL_CASES, ...V2_CORE_CASES, ...V3_NEW_CASES, ...HARD_CHALLENGE_CASES]

const help = `pnpm eval:memory [选项]
  --suite regression|capability|new|hard|all|material-ab|v2  按题库分组，未指定套件和档位时默认基础 30 题
  --tier smoke|standard|fast|full  快检 / 排除重题和长历史（fast 同 standard）/ 全部
  --case T01,T03  只跑子集    --exclude-heavy  跳过重题    --dry-run  零费用结构检查
  --stub  离线桩测    --runs <1-10>  多轮稳定性    --concurrency <1-10>  并发数
  --out-dir <dir>  输出目录    --dedupe-prompts  压缩存储提示词
  --judge-batch-size <1-5>  隔离判卷包题数，默认 5
  --merge-grades <grades.json> --run <run.json 或 latest-run.json> [--baseline <run.json>]
  --import-blind-review <看板导出完整 JSON> --run <run.json 或 latest-run.json>
  --compare-runs <leftRunJson> --against <rightRunJson> [--out-dir <dir>]  输出 paired-models.json
  --calibrate-judge <verdictsJson>  校准裁判`

interface CliArgs {
  noFailOnError: boolean
  dryRun: boolean
  stubMode: boolean
  excludeHeavy: boolean
  tier?: EvalRunSummary['tier']
  judgeBatchSize: number
  dedupePrompts: boolean
  comparePath?: string
  againstPath?: string
  blindReviewPath?: string
  calibratePath?: string
  suite?: 'regression' | 'capability' | 'material-ab' | 'v2' | 'new' | 'hard' | 'all'
  caseIds?: string[]
  runs: number
  outDir: string
  explicitOutDir: boolean
  materialRetentionTurns?: number
  compactionSoftTokens?: number
  abRetentionList?: number[]
  baselinePath?: string
  baselineGradesPath?: string
  mergeGradesPath?: string
  runJsonPath?: string
  concurrency?: number
  workerCaseId?: string
  workerOutPath?: string
}

function parseCliArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    noFailOnError: false,
    dryRun: false,
    stubMode: process.env.EVAL_STUB_MODE === '1',
    excludeHeavy: false,
    runs: 1,
    judgeBatchSize: 5,
    dedupePrompts: false,
    outDir: resolve(process.cwd(), 'workspace', 'reports', 'evals'),
    explicitOutDir: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    const value = () => {
      const next = argv[++i]
      if (!next?.trim() || next.startsWith('--')) throw new Error(token + ' 缺少参数')
      return next
    }
    if (token === '--dedupe-prompts') args.dedupePrompts = true
    else if (token === '--judge-batch-size') {
      const size = Number(value())
      if (!Number.isInteger(size) || size < 1 || size > 5) throw new Error('--judge-batch-size 每批限 1 至 5 题')
      args.judgeBatchSize = size
    } else if (token === '--compare-runs') args.comparePath = resolve(value())
    else if (token === '--against') args.againstPath = resolve(value())
    else if (token === '--import-blind-review') args.blindReviewPath = resolve(value())
    else if (token === '--calibrate-judge') args.calibratePath = value()
    else if (token === '--dry-run') args.dryRun = true
    else if (token === '--no-fail-on-error') args.noFailOnError = true
    else if (token === '--stub') args.stubMode = true
    else if (token === '--exclude-heavy') args.excludeHeavy = true
    else if (token === '--tier') {
      const tier = argv[++i]
      if (tier !== 'smoke' && tier !== 'fast' && tier !== 'standard' && tier !== 'full') throw new Error('--tier 仅支持 smoke、fast、standard 或 full')
      args.tier = tier
    } else if (token === '--suite') {
      const val = value()
      if (val === 'regression' || val === 'capability' || val === 'material-ab' || val === 'v2' || val === 'new' || val === 'hard' || val === 'all') args.suite = val
      else throw new Error('无效的 --suite')
    } else if (token === '--runs' && argv[i + 1]) {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n >= 1) args.runs = Math.min(10, Math.max(1, Math.trunc(n)))
    } else if (token === '--case') {
      args.caseIds = value().split(',').map((s) => s.trim()).filter((s) => s.length > 0)
    } else if (token === '--out-dir' && argv[i + 1]) {
      args.outDir = resolve(process.cwd(), argv[++i]!)
      args.explicitOutDir = true
    } else if ((token === '--material-retention' || token === '--material-keep-rounds') && argv[i + 1]) {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n >= 1) args.materialRetentionTurns = Math.trunc(n)
    } else if (token === '--compaction-soft-tokens' && argv[i + 1]) {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n > 0) args.compactionSoftTokens = Math.trunc(n)
    } else if (token === '--ab-retention' && argv[i + 1]) {
      const list = argv[++i]!.split(',').map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n >= 1).map((n) => Math.trunc(n))
      if (list.length > 0) args.abRetentionList = list
    } else if (token === '--baseline' && argv[i + 1]) {
      args.baselinePath = resolve(process.cwd(), argv[++i]!)
    } else if (token === '--baseline-grades' && argv[i + 1]) {
      args.baselineGradesPath = resolve(process.cwd(), argv[++i]!)
    } else if (token === '--merge-grades') {
      args.mergeGradesPath = resolve(value())
    } else if (token === '--run' || token === '--packet') {
      args.runJsonPath = resolve(value())
    } else if ((token === '--concurrency' || token === '-j') && argv[i + 1]) {
      const n = Number(argv[++i])
      if (Number.isFinite(n) && n >= 1) args.concurrency = Math.min(10, Math.max(1, Math.trunc(n)))
    } else if (token === '--worker-case' && argv[i + 1]) {
      args.workerCaseId = argv[++i]!
    } else if (token === '--worker-out' && argv[i + 1]) {
      args.workerOutPath = resolve(process.cwd(), argv[++i]!)
    }
  }
  if (!!args.comparePath !== !!args.againstPath) throw new Error('--compare-runs 和 --against 必须一起使用')
  if ([args.comparePath, args.mergeGradesPath, args.blindReviewPath, args.calibratePath].filter(Boolean).length > 1)
    throw new Error('请一次只指定一种报告操作')
  if (args.runJsonPath && !args.mergeGradesPath && !args.blindReviewPath)
    throw new Error('--run 需搭配 --merge-grades 或 --import-blind-review')
  if (args.materialRetentionTurns === undefined && args.abRetentionList === undefined) {
    const envKeep = Number(process.env.ASSISTANT_MATERIAL_KEEP_ROUNDS)
    if (process.env.ASSISTANT_MATERIAL_KEEP_ROUNDS !== undefined && Number.isFinite(envKeep) && envKeep >= 1) {
      args.materialRetentionTurns = Math.trunc(envKeep)
    }
  }
  return args
}

export function selectCases({ suite, tier, caseIds, excludeHeavy }: Pick<CliArgs, 'suite' | 'tier' | 'caseIds' | 'excludeHeavy'>): readonly EvalCase[] {
  const pool = suite === 'material-ab' ? MATERIAL_AB_CASES
    : suite === 'v2' ? V2_CORE_CASES
    : !suite && !tier && !caseIds ? EVAL_CASES : catalog
  const wanted = caseIds && new Set(caseIds)
  const selected = pool.filter(c => {
    if (suite && suite !== 'all' && suite !== 'material-ab' && suite !== 'v2' && c.suite !== suite) return false
    if (wanted && !wanted.has(c.id)) return false
    if (tier === 'smoke') return c.tags.includes('smoke')
    if (tier === 'fast' || tier === 'standard') return !c.tags.includes('heavy') && !c.tags.includes('long-history')
    return tier === 'full' || !excludeHeavy || !c.tags.includes('heavy')
  })
  if (wanted && wanted.size !== selected.length) throw new Error('--case 包含未知题号或题目不在所选套件和档位内')
  return selected
}

// 默认目录按套件和档位分开，快检和子集不能覆盖正式全量的 latest-*。
function selectionScope(args: CliArgs) {
  const suiteTag = args.caseIds ? 'subset' : args.suite ?? (args.tier ? 'all' : 'default')
  const tier = args.caseIds && (!args.tier || args.tier === 'full') ? 'standard' : args.tier
  const dirs = {
    default: '', subset: 'subset', 'material-ab': 'material-ab', v2: 'v2-core',
    new: 'v3-new', hard: 'hard-challenge', capability: 'capability',
    regression: 'regression-' + catalog.filter(c => c.suite === 'regression').length,
    all: 'full-' + catalog.length,
  }
  let folder = dirs[suiteTag]
  if (!args.caseIds && args.tier !== 'full' && (args.tier || args.excludeHeavy)) {
    folder = [suiteTag, args.tier ?? 'exclude-heavy'].join('-')
  }
  const outDir = args.explicitOutDir ? args.outDir : join(args.outDir, folder)
  return { suiteTag, tier, outDir }
}

function runDryCheck(cases: readonly EvalCase[]): number {
  const seen = new Set<string>()
  const issues: string[] = []
  for (const item of cases) {
    if (seen.has(item.id)) issues.push(`重复题号: ${item.id}`)
    seen.add(item.id)
    if (item.seedMemories.length < 10) {
      issues.push(`${item.id} 陪跑与种子记忆不足 10 条（当前 ${item.seedMemories.length}）`)
    }
    if (item.codeChecks.length === 0) {
      issues.push(`${item.id} 缺少确定性代码硬判规则`)
    }
    if (item.group === 'C_COMPACT') {
      const distractors = item.seedEpisodes.filter((ep) => (ep.id ?? '').startsWith('ep_'))
      if (distractors.length < 10) {
        issues.push(`${item.id} 早期事件卡底座不足 10 张（当前 ${distractors.length}）`)
      }
    }
  }
  if (issues.length > 0) {
    process.stderr.write(`dry-run 校验失败：\n- ${issues.join('\n- ')}\n`)
    return 1
  }
  const regCount = cases.filter((c) => c.suite === 'regression').length
  const capCount = cases.filter((c) => c.suite === 'capability').length
  const newCount = cases.filter((c) => c.suite === 'new').length
  const hardCount = cases.filter((c) => c.suite === 'hard').length
  const extraParts = [
    ...(newCount > 0 ? [`新功能 ${newCount} 题`] : []),
    ...(hardCount > 0 ? [`高难挑战 ${hardCount} 题`] : []),
  ]
  const breakdown = [`回归底线 ${regCount} 题`, `能力爬坡 ${capCount} 题`, ...extraParts].join(' · ')
  process.stdout.write(
    `dry-run 校验通过：共 ${cases.length} 道考题（${breakdown}），全部陪跑底座与硬判规则完备，零模型调用。\n`,
  )
  return 0
}

function readJsonFile<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

function readRunArtifactFile(path: string, flagName: string): EvalRunArtifact {
  const raw = readJsonFile<Record<string, unknown>>(path)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${flagName} 文件格式非法，必须为运行结果对象（run.json）：${path}`)
  }
  if (!Array.isArray(raw.results)) {
    if (Array.isArray(raw.casesNeedingJudge)) {
      throw new Error(`${flagName} 误传了批卷包 judge-packet.json（缺少完整 results）；请改传对应的 run.json 或 latest-run.json：${path}`)
    }
    throw new Error(`${flagName} 缺少 results 数组，请传入有效的 run.json：${path}`)
  }
  return restorePromptPayloads(raw as unknown as EvalRunArtifact)
}

function runLocation(path: string, runId: string) {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/u.test(runId)) throw new Error('运行标识无效')
  const local = basename(path) === 'run.json'
  const root = local ? dirname(dirname(path)) : dirname(path)
  const dir = local ? dirname(path) : join(root, runId)
  if (dirname(resolve(dir)) !== resolve(root)) throw new Error('运行目录无效')
  return { root, dir }
}

function readRunWithGrades(path: string) {
  const artifact = readRunArtifactFile(path, '--run')
  const { dir, root } = runLocation(path, artifact.runId)
  const local = join(dir, 'grades.json')
  const latest = join(root, 'latest-grades.json')
  const grades = existsSync(local) ? readJsonFile<JudgeVerdictFile>(local)
    : existsSync(latest) ? readJsonFile<JudgeVerdictFile>(latest) : undefined
  const verdicts = grades && (existsSync(local) || grades.runId === artifact.runId)
    ? validateJudgeVerdictFile(artifact, grades) : undefined
  return { artifact, verdicts, root, dir }
}

function compareRuns(leftPath: string, rightPath: string, outDir: string) {
  function side(path: string) {
    const { artifact, verdicts } = readRunWithGrades(path)
    const { providerId, modelId, runId, results } = artifact
    const outcomes: Record<string, boolean | null> = Object.create(null)
    for (const r of results) {
      if (Object.hasOwn(outcomes, r.caseId)) throw new Error('横评题号重复')
      const { status } = evaluateOverallCasePass(r, verdicts?.verdicts[r.caseId])
      outcomes[r.caseId] = status === 'PASS' ? true : status === 'FAIL' ? false : null
    }
    return { providerId, modelId, runId, outcomes }
  }
  const left = side(leftPath)
  const right = side(rightPath)
  const report = { left, right, ...summarizePairedModels(left.outcomes, right.outcomes) }
  const json = JSON.stringify(report, null, 2)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'paired-models.json'), json)
  console.log(json)
}

interface BlindReviewExport {
  runId: string
  blind: boolean
  mode: string
  reviews: Array<{
    runId: string
    caseId: string
    fingerprint: string
    hiddenKey: { status: string }
    decision: 'ok' | 'fail'
    reason: string
    cause: string
  }>
}

function importBlindReview(runPath: string, reviewPath: string) {
  const { artifact, dir, root, verdicts } = readRunWithGrades(runPath)
  const { runId, results } = artifact
  const data = readJsonFile<BlindReviewExport>(reviewPath)
  if (data.blind !== true || data.runId !== runId || data.mode !== artifact.mode
    || !Array.isArray(data.reviews) || !data.reviews.length) throw new Error('请导入本轮盲审导出的完整 JSON')
  const summaryPath = join(dir, 'summary.json')
  const latestPath = join(root, 'latest-summary.json')
  const summary = readJsonFile<EvalRunSummary>(summaryPath)
  if (summary.runId !== runId) throw new Error('摘要与盲审批次不符')
  const byId = new Map(results.map(r => [r.caseId, r]))
  const reviewed = new Set<string>()
  let agreed = 0, machinePass = 0, humanPass = 0
  const disagreements: Array<{ caseId: string; reason: string; cause: string }> = []
  for (const row of data.reviews) {
    const { caseId, decision, reason, cause } = row
    const result = byId.get(caseId)
    if (!result || row.runId !== runId || reviewed.has(caseId)
      || row.fingerprint !== createHash('sha256').update(JSON.stringify(result)).digest('hex').slice(0, 24))
      throw new Error('盲审题号重复、跨批次或证据指纹不符')
    if (!['ok', 'fail'].includes(decision) || typeof reason !== 'string' || typeof cause !== 'string')
      throw new Error('盲审结论缺失或格式无效')
    const { status } = evaluateOverallCasePass(result, verdicts?.verdicts[caseId])
    const machine = status === 'PASS' ? 'ok' : status === 'FAIL' ? 'fail' : undefined
    if (!machine || row.hiddenKey?.status !== machine) throw new Error('机器判定未完成或隐藏键与本轮判定不符')
    reviewed.add(caseId)
    if (machine === 'ok') machinePass++
    if (decision === 'ok') humanPass++
    if (decision === machine) agreed++
    else disagreements.push({ caseId, reason, cause })
  }

  // 与看板 enterBlind 保持相同的必审范围，抽样允许任意五道通过题。
  const required = results.filter(r => {
    const verdict = verdicts?.verdicts[r.caseId]
    const uncertain = (text?: string) => /存疑|证据不足/u.test(text ?? '')
    return evaluateOverallCasePass(r, verdict).status !== 'PASS'
      || uncertain(verdict?.summary) || verdict?.items.some(item => uncertain(item.reason))
  })
  if (!required.length) {
    const focus = byId.get('N07') ?? results.find(r => r.suite === 'hard')
    if (focus) required.push(focus)
  }
  const n = reviewed.size
  if (required.some(r => !reviewed.has(r.caseId)) || n < Math.min(results.length, required.length + 5))
    throw new Error('未覆盖全部必审题和通过题抽样')
  const agreementRate = agreed / n
  const expected = (machinePass * humanPass + (n - machinePass) * (n - humanPass)) / (n * n)
  // 两侧全为同一类别时分母为零，不能把原始一致率当作 κ。
  const kappa = expected === 1 ? undefined : (agreementRate - expected) / (1 - expected)
  const manualBlindReview = { status: 'completed' as const, reviewedCount: n, agreementRate, kappa }
  const report = { runId, ...manualBlindReview, kappa: kappa ?? null, disagreements }
  const latest = existsSync(latestPath) ? readJsonFile<EvalRunSummary>(latestPath) : undefined
  const json = JSON.stringify({ ...summary, manualBlindReview }, null, 2) + '\n'
  writeFileSync(join(dir, 'blind-review-summary.json'), JSON.stringify(report, null, 2))
  writeFileSync(summaryPath, json)
  if (latest?.runId === runId || (!latest && basename(runPath) === 'latest-run.json')) writeFileSync(latestPath, json)
  console.log(JSON.stringify(manualBlindReview))
}

function resolveBaselineGradesCandidate(runPath: string): string | undefined {
  const dir = dirname(runPath)
  const name = basename(runPath)
  if (name === 'latest-run.json') {
    const p = join(dir, 'latest-grades.json')
    return existsSync(p) ? p : undefined
  }
  if (name === 'run.json') {
    const p = join(dir, 'grades.json')
    return existsSync(p) ? p : undefined
  }
  const replaced = runPath.replace(/run\.json$/u, 'grades.json')
  if (replaced !== runPath && existsSync(replaced)) return replaced
  return undefined
}

function readBaseline(
  path: string | undefined,
  explicitGradesPath: string | undefined,
): {
  artifact?: EvalRunArtifact
  verdicts?: JudgeVerdictFile
} {
  if (path === undefined) return {}
  if (!existsSync(path)) {
    throw new Error(`找不到基线运行文件 --baseline: ${path}`)
  }
  const artifact = readRunArtifactFile(path, '--baseline')
  const candidateGrades = explicitGradesPath ?? resolveBaselineGradesCandidate(path)
  if (explicitGradesPath !== undefined && !existsSync(explicitGradesPath)) {
    throw new Error(`找不到基线裁判文件 --baseline-grades: ${explicitGradesPath}`)
  }
  const rawVerdicts = candidateGrades !== undefined && existsSync(candidateGrades)
    ? readJsonFile<JudgeVerdictFile>(candidateGrades)
    : undefined
  const verdicts = rawVerdicts === undefined
    ? undefined
    : validateJudgeVerdictFile(artifact, rawVerdicts, { requireCompleteRubric: true })
  return {
    artifact,
    ...(verdicts === undefined ? {} : { verdicts }),
  }
}

// This optional view runs only after the original report and artifacts are saved.
async function showDashboard(root: string, artifact: EvalRunArtifact): Promise<void> {
  try {
    const { refreshDashboard } = await import('./dashboard/build.ts')
    const path = refreshDashboard(root, artifact.mode, artifact.runId)
    process.stdout.write(`- 交互看板（含人工复核）：${path}\n`)
  } catch (error) {
    process.stderr.write(`交互看板未刷新，原报告已保存。${error instanceof Error ? error.message : String(error)}\n`)
  }
}

function writeMultiRunSummary(effectiveOutDir: string, batchId: string): void {
  if (!existsSync(effectiveOutDir)) return
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/u.test(batchId)) throw new Error('多轮标识无效')
  const escapeHtml = (raw: string): string => raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
  const entries: Array<{ artifact: EvalRunArtifact; verdicts?: JudgeVerdictFile }> = []
  for (const dirEntry of readdirSync(effectiveOutDir, { withFileTypes: true })) {
    if (!dirEntry.isDirectory()) continue
    const runPath = join(effectiveOutDir, dirEntry.name, 'run.json')
    if (!existsSync(runPath)) continue
    try {
      const artifact = readRunArtifactFile(runPath, '--run')
      if (artifact.experimentConfig?.batchId !== batchId) continue
      const gradesPath = join(effectiveOutDir, dirEntry.name, 'grades.json')
      let verdicts: JudgeVerdictFile | undefined
      if (existsSync(gradesPath)) {
        try {
          verdicts = validateJudgeVerdictFile(artifact, readJsonFile<JudgeVerdictFile>(gradesPath), { requireCompleteRubric: true })
        } catch {
          verdicts = undefined
        }
      }
      entries.push({ artifact, ...(verdicts === undefined ? {} : { verdicts }) })
    } catch {
      // 跳过损坏目录
    }
  }
  entries.sort((a, b) => (
    (a.artifact.experimentConfig?.runIndex ?? 0) - (b.artifact.experimentConfig?.runIndex ?? 0)
    || a.artifact.runId.localeCompare(b.artifact.runId)
  ))
  if (entries.length < 2) return

  const allCaseOrder: EvalCase[] = []
  const seenCaseIds = new Set<string>()
  const metaById = new Map<string, { group: string; suite: string; title: string }>()
  for (const e of entries) {
    for (const r of e.artifact.results) {
      if (!seenCaseIds.has(r.caseId)) {
        seenCaseIds.add(r.caseId)
        metaById.set(r.caseId, { group: r.group, suite: r.suite, title: r.title })
        allCaseOrder.push({ id: r.caseId } as EvalCase)
      }
    }
  }
  const hasRetentionVariants = new Set(entries.map((e) => e.artifact.experimentConfig?.materialRetentionTurns)).size > 1
  const runHeaders = entries.map((e, idx) => {
    const ret = e.artifact.experimentConfig?.materialRetentionTurns
    return `R${idx + 1}${hasRetentionVariants && ret !== undefined ? `(ret${ret})` : ''}`
  })

  const summaryRows = allCaseOrder.map(({ id }) => {
    const meta = metaById.get(id)!
    const cells = entries.map((entry) => {
      const res = entry.artifact.results.find((r) => r.caseId === id)
      if (!res) return { overall: 'MISSING', codePass: false, durationMs: 0, costCny: 0, inputTokens: 0, cacheReadTokens: 0 }
      const verdict = entry.verdicts?.verdicts[id]
      let overall: string
      if (res.error !== undefined) overall = 'ERR'
      else if (!res.allCodeChecksPassed) overall = 'CODE_FAIL'
      else if (res.rubric.length > 0 && verdict === undefined) overall = 'PENDING'
      else if (verdict !== undefined && !verdict.allPassed) overall = 'JUDGE_FAIL'
      else overall = 'PASS'
      return {
        overall,
        codePass: res.error === undefined && res.allCodeChecksPassed,
        durationMs: res.usage.durationMs,
        costCny: res.usage.estimatedCny,
        inputTokens: res.usage.inputTokens,
        cacheReadTokens: res.usage.cacheReadTokens,
      }
    })
    const totalRuns = cells.length
    const overallPassCount = cells.filter((x) => x.overall === 'PASS').length
    const codePassCount = cells.filter((x) => x.codePass).length
    const pendingCount = cells.filter(x => x.overall === 'PENDING' || x.overall === 'MISSING').length
    const stability = pendingCount > 0
      ? '待判'
      : overallPassCount === totalRuns
        ? '稳定通过'
        : overallPassCount === 0
          ? '持续失败'
          : '偶发抖动'
    const avgDurationSec = totalRuns > 0 ? cells.reduce((s, x) => s + x.durationMs, 0) / totalRuns / 1000 : 0
    const totalCostCny = cells.reduce((s, x) => s + x.costCny, 0)
    const totalInput = cells.reduce((s, x) => s + x.inputTokens, 0)
    const totalCache = cells.reduce((s, x) => s + x.cacheReadTokens, 0)
    const avgCacheHitPct = totalInput > 0 ? Math.round((totalCache / totalInput) * 1000) / 10 : 0
    return {
      caseId: id,
      group: meta.group,
      suite: meta.suite,
      title: meta.title,
      overallPassCount,
      codePassCount,
      codeMetrics: passMetrics(codePassCount, totalRuns, totalRuns),
      ...(pendingCount > 0
        ? { passAtK: null, passPowerK: null, wilson95: null }
        : passMetrics(overallPassCount, totalRuns, totalRuns)),
      totalRuns,
      passRate: `${overallPassCount}/${totalRuns}`,
      codePassRate: `${codePassCount}/${totalRuns}`,
      stability,
      runs: cells.map((x) => x.overall),
      avgDurationSec: Math.round(avgDurationSec * 10) / 10,
      totalCostCny: Math.round(totalCostCny * 10_000) / 10_000,
      avgCacheHitPct,
    }
  })

  const stablePassCount = summaryRows.filter((r) => r.stability === '稳定通过').length
  const flakyCount = summaryRows.filter((r) => r.stability === '偶发抖动').length
  const alwaysFailCount = summaryRows.filter((r) => r.stability === '持续失败').length
  const pendingCasesCount = summaryRows.filter((r) => r.stability === '待判').length
  const batchStamp = batchId.replace(/^batch-/u, '')
  const suiteLabel = entries[0]?.artifact.experimentConfig?.suiteTag ?? 'default'
  const totalInputAll = entries.reduce((s, e) => s + e.artifact.results.reduce((ss, r) => ss + r.usage.inputTokens, 0), 0)
  const totalCacheAll = entries.reduce((s, e) => s + e.artifact.results.reduce((ss, r) => ss + r.usage.cacheReadTokens, 0), 0)
  const avgCacheHitRatePct = totalInputAll > 0 ? Math.round((totalCacheAll / totalInputAll) * 1000) / 10 : 0
  const totalDurationSec = Math.round(entries.reduce((s, e) => s + e.artifact.results.reduce((ss, r) => ss + r.usage.durationMs, 0), 0) / 100) / 10

  // 未判完时只公布硬判统计，避免把待判计入失败。区间以逐次通过率为口径。
  const aggregate = (counts: number[]) => ({
    passAtK: counts.filter(n => n > 0).length / counts.length,
    passPowerK: counts.filter(n => n === entries.length).length / counts.length,
    wilson95: wilson95(counts.reduce((sum, n) => sum + n, 0), counts.length * entries.length),
  })
  const codeMetrics = aggregate(summaryRows.map(row => row.codePassCount))
  const metrics = pendingCasesCount ? codeMetrics : aggregate(summaryRows.map(row => row.overallPassCount))
  const metricsLabel = pendingCasesCount ? '仅硬判（综合待判）' : '综合'
  const percent = (n: number) => (n * 100).toFixed(2) + '%'
  const metricsText = metricsLabel + ' · k=' + entries.length + ' · pass@k ' + percent(metrics.passAtK)
    + ' · pass^k ' + percent(metrics.passPowerK) + ' · 逐次通过率 Wilson 95% CI ' + metrics.wilson95.map(percent).join(' – ')
  const multiRunPayload = {
    k: entries.length,
    metricBasis: pendingCasesCount ? 'code' : 'overall',
    ...metrics,
    codeMetrics,
    batchId,
    generatedAt: new Date().toISOString(),
    suite: suiteLabel,
    totalRuns: entries.length,
    runIds: entries.map((e) => e.artifact.runId),
    judgedRuns: entries.filter((e) => e.verdicts !== undefined).length,
    totals: {
      cases: summaryRows.length,
      stablePass: stablePassCount,
      flaky: flakyCount,
      alwaysFail: alwaysFailCount,
      pending: pendingCasesCount,
      totalCostCny: Math.round(summaryRows.reduce((s, r) => s + r.totalCostCny, 0) * 10_000) / 10_000,
      avgCacheHitRatePct,
      totalDurationSec,
    },
    rows: summaryRows,
  }

  const mdLines = [
    `# 晓灵评测多轮稳定性汇总（${batchStamp}）`,
    '',
    `- 批次：\`${batchId}\` · 套件：\`${suiteLabel}\` · 轮数：${entries.length}（已独立批卷 ${multiRunPayload.judgedRuns}/${entries.length}）`,
    `- 汇总：共 ${summaryRows.length} 题 · 稳定通过 ${stablePassCount} · 偶发抖动 ${flakyCount} · 持续失败 ${alwaysFailCount}${pendingCasesCount > 0 ? ` · 待判 ${pendingCasesCount}` : ''} · 累计花费 ¥${multiRunPayload.totals.totalCostCny.toFixed(4)} · 平均缓存 ${avgCacheHitRatePct.toFixed(1)}% · 总耗时 ${totalDurationSec.toFixed(1)}s`,
    '',
    '- ' + metricsText,
    '',
    `| 题号 | 分组 | 档位 | 标题 | 综合通过率 | 硬判通过率 | 稳定性 | ${runHeaders.join(' | ')} | 平均耗时(s) | 缓存% | 累计费用(¥) |`,
    `|---|---|---|---|---:|---:|---|${runHeaders.map(() => '---').join('|')}|---:|---:|---:|`,
    ...summaryRows.map((r) => `| ${r.caseId} | ${r.group} | ${r.suite} | ${r.title} | ${r.passRate} | ${r.codePassRate} | ${r.stability} | ${r.runs.join(' | ')} | ${r.avgDurationSec.toFixed(1)} | ${r.avgCacheHitPct.toFixed(1)} | ¥${r.totalCostCny.toFixed(4)} |`),
  ]
  const mdText = mdLines.join('\n') + '\n'
  const cellCls = (st: string): string => {
    if (st === 'PASS') return 'run-pass'
    if (st === 'PENDING') return 'run-pending'
    return 'run-fail'
  }
  const cellText = (st: string): string => {
    if (st === 'CODE_FAIL') return '硬判FAIL'
    if (st === 'JUDGE_FAIL') return '裁判FAIL'
    if (st === 'PENDING') return '待判'
    return st
  }
  const htmlRows = summaryRows.map((r) => {
    const badgeCls = r.stability === '稳定通过' ? 'ok' : r.stability === '偶发抖动' ? 'warn' : r.stability === '待判' ? 'wait' : 'fail'
    const runCells = r.runs.map((st) => `<td class="${cellCls(st)}">${escapeHtml(cellText(st))}</td>`).join('')
    return `<tr><td><strong>${escapeHtml(r.caseId)}</strong></td><td>${escapeHtml(r.group)}</td><td>${escapeHtml(r.suite)}</td><td>${escapeHtml(r.title)}</td><td class="num"><strong>${escapeHtml(r.passRate)}</strong></td><td class="num">${escapeHtml(r.codePassRate)}</td><td><span class="badge ${badgeCls}">${escapeHtml(r.stability)}</span></td>${runCells}<td class="num">${r.avgDurationSec.toFixed(1)}</td><td class="num">${r.avgCacheHitPct.toFixed(1)}%</td><td class="num">¥${r.totalCostCny.toFixed(4)}</td></tr>`
  }).join('\n')
  const htmlText = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>晓灵评测多轮稳定性汇总 · ${escapeHtml(batchId)}</title>
<style>
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;margin:24px;color:#1f2937;background:#f8fafc}
h1{font-size:20px;margin:0 0 8px}
.meta{color:#475569;font-size:13px;margin-bottom:16px}
.cards{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.card{background:#fff;border:1px solid #e2e8f0;border-radius:8px;padding:10px 14px;min-width:110px}
.card .v{font-size:20px;font-weight:600}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #e2e8f0;font-size:13px}
th,td{padding:8px 10px;border-bottom:1px solid #e2e8f0;text-align:left;vertical-align:top}
th{background:#f1f5f9;position:sticky;top:0}
.num{text-align:right;font-variant-numeric:tabular-nums}
.badge{display:inline-block;padding:2px 8px;border-radius:999px;font-size:12px;font-weight:600}
.badge.ok{background:#dcfce7;color:#166534}
.badge.warn{background:#fef3c7;color:#92400e}
.badge.wait{background:#e0f2fe;color:#075985}
.badge.fail{background:#fee2e2;color:#991b1b}
.run-pass{color:#166534;font-weight:600}
.run-pending{color:#0369a1;font-weight:600}
.run-fail{color:#991b1b;font-weight:600}
</style></head><body>
<h1>晓灵评测多轮稳定性汇总</h1>
<div class="meta">批次：${escapeHtml(batchId)} · 套件：${escapeHtml(suiteLabel)} · 总轮数：${entries.length} · 已独立批卷：${multiRunPayload.judgedRuns}/${entries.length} · 平均缓存命中：${avgCacheHitRatePct.toFixed(1)}% · 总耗时：${totalDurationSec.toFixed(1)}s</div>
<div class="meta">${escapeHtml(metricsText)}</div>
<div class="cards">
<div class="card"><div>题数</div><div class="v">${summaryRows.length}</div></div>
<div class="card"><div>稳定通过</div><div class="v" style="color:#166534">${stablePassCount}</div></div>
<div class="card"><div>偶发抖动</div><div class="v" style="color:#92400e">${flakyCount}</div></div>
<div class="card"><div>持续失败</div><div class="v" style="color:#991b1b">${alwaysFailCount}</div></div>
${pendingCasesCount > 0 ? `<div class="card"><div>待判</div><div class="v" style="color:#0369a1">${pendingCasesCount}</div></div>` : ''}
<div class="card"><div>累计估算花费</div><div class="v">¥${multiRunPayload.totals.totalCostCny.toFixed(4)}</div></div>
</div>
<table><thead><tr><th>题号</th><th>分组</th><th>档位</th><th>标题</th><th class="num">综合通过率</th><th class="num">硬判通过率</th><th>稳定性</th>${runHeaders.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}<th class="num">平均耗时(s)</th><th class="num">缓存%</th><th class="num">累计费用(¥)</th></tr></thead>
<tbody>${htmlRows}</tbody></table>
</body></html>`
  const jsonText = JSON.stringify(multiRunPayload, null, 2)
  const multiJsonPath = join(effectiveOutDir, `multi-run-${batchStamp}.json`)
  const multiMdPath = join(effectiveOutDir, `multi-run-${batchStamp}.md`)
  const multiHtmlPath = join(effectiveOutDir, `multi-run-${batchStamp}.html`)
  writeFileSync(multiJsonPath, jsonText, 'utf8')
  writeFileSync(multiMdPath, mdText, 'utf8')
  writeFileSync(multiHtmlPath, htmlText, 'utf8')
  writeFileSync(join(effectiveOutDir, 'latest-multi-run.json'), jsonText, 'utf8')
  writeFileSync(join(effectiveOutDir, 'latest-multi-run.md'), mdText, 'utf8')
  writeFileSync(join(effectiveOutDir, 'latest-multi-run.html'), htmlText, 'utf8')
  console.log(metricsText)
  process.stdout.write(`- 多轮稳定性汇总（HTML）：${multiHtmlPath}\n- 多轮稳定性汇总（MD）：${multiMdPath}\n- 多轮稳定性汇总（JSON）：${multiJsonPath}\n`)
}

function revision() {
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: import.meta.dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
  try { return { gitCommit: git('rev-parse', 'HEAD'), dirty: !!git('status', '--porcelain') } }
  catch { return { gitCommit: 'unknown', dirty: true } }
}

function writeSummary(artifact: EvalRunArtifact, dir: string, root: string, allowFailures: boolean,
  grades?: JudgeVerdictFile, isLatest = true) {
  const { results, mode, runId, excludedHeavy } = artifact
  const ids = results.map(r => r.caseId).sort()
  const unique = new Set(ids)
  const expected = artifact.expectedCaseIds ?? ids
  const suite = artifact.experimentConfig?.suiteTag
  const gitCommit = artifact.codeRevision?.gitCommit
  if (![runId, artifact.parentRunId].every(id => id === undefined || /^[a-zA-Z0-9_.-]{1,128}$/u.test(id))
    || runId === '.' || runId === '..') throw new Error('运行标识无效')
  const errorsByCode: Record<string, number> = {}
  const usage = { inputTokens: 0, outputTokens: 0, estimatedCny: 0, callCount: 0, unknownPricingCalls: 0 }
  const suitesBreakdown = { regression: 0, capability: 0, new: 0, hard: 0 }
  const codeChecks = { passed: 0, failed: 0, errored: 0 }
  const judge = { rubricRequiredCases: 0, judgedCases: 0, passed: 0, failed: 0, pendingCases: 0,
    verdictRunIdMatched: grades?.runId === runId }
  for (const row of results) {
    suitesBreakdown[row.suite]++
    if (row.error !== undefined) {
      codeChecks.errored++
      const code = /\b(?:EPERM|EACCES|ENOENT|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|429|503|TIMEOUT)\b/u.exec(row.error)?.[0] ?? 'OTHER'
      errorsByCode[code] = (errorsByCode[code] ?? 0) + 1
    } else if (row.allCodeChecksPassed) codeChecks.passed++
    else codeChecks.failed++
    if (row.rubric.length) {
      judge.rubricRequiredCases++
      const verdict = grades?.verdicts[row.caseId]
      if (!verdict || !judge.verdictRunIdMatched) judge.pendingCases++
      else {
        judge.judgedCases++
        if (verdict.allPassed) judge.passed++
        else judge.failed++
      }
    }
    const u = row.usage
    usage.inputTokens += u.inputTokens
    usage.outputTokens += u.outputTokens
    usage.estimatedCny += u.estimatedCny
    usage.callCount += u.callCount
    usage.unknownPricingCalls += u.unknownPricingCalls ??
      (resolveModelPricing(row.providerId, row.modelId).source === 'unpriced' ? u.callCount : 0)
  }
  const summary: EvalRunSummary = {
    schemaVersion: 1, runId, mode, excludedHeavy,
    suite: suite && ['subset', 'default', 'regression', 'capability', 'material-ab', 'v2', 'new', 'hard', 'all'].includes(suite)
      ? suite : 'default',
    tier: artifact.experimentConfig?.tier ?? (excludedHeavy ? 'standard' : 'full'),
    codeRevision: { gitCommit: gitCommit && /^[a-f0-9]{40,64}$/u.test(gitCommit) ? gitCommit : 'unknown',
      dirty: artifact.codeRevision?.dirty !== false },
    expectedCaseCount: expected.length,
    caseIdsDigest: createHash('sha256').update(JSON.stringify(ids)).digest('hex'),
    duplicateCaseIdsCount: ids.length - unique.size,
    missingExpectedCaseCount: expected.filter(id => !unique.has(id)).length,
    execution: { executed: ids.length, errorCount: codeChecks.errored, errorsByCode },
    codeChecks, independentJudge: judge, manualBlindReview: { status: 'pending' },
    rerun: artifact.parentRunId ? { isRerun: true, parentRunId: artifact.parentRunId } : { isRerun: false },
    usage, suitesBreakdown,
  }
  const json = JSON.stringify(summary, null, 2) + '\n'
  writeFileSync(join(dir, 'summary.json'), json)
  const latest = join(root, 'latest-summary.json')
  if (isLatest) writeFileSync(latest, json)
  console.log('模式 | 执行异常 | 硬判通过 | 待独立复判')
  console.log([mode, codeChecks.errored, codeChecks.passed + '/' + ids.length, judge.pendingCases].join(' | '))
  if (!allowFailures && (codeChecks.errored || codeChecks.failed || summary.missingExpectedCaseCount || summary.duplicateCaseIdsCount)) {
    process.exitCode = 1
  }
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv.includes('--help') || argv.includes('-h')) return console.log(help)
  const args = parseCliArgs(argv)
  if (args.calibratePath) {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'canary/calibrate.ts'), args.calibratePath],
      { stdio: 'inherit', timeout: 30_000 })
    if (result.error) throw result.error
    process.exitCode = result.status ?? 2
    return
  }
  if (args.comparePath && args.againstPath) {
    compareRuns(args.comparePath, args.againstPath, args.outDir)
    return
  }
  if (args.blindReviewPath) {
    if (!args.runJsonPath) throw new Error('--import-blind-review 需要 --run')
    importBlindReview(args.runJsonPath, args.blindReviewPath)
    return
  }

  if (args.workerCaseId !== undefined && args.workerOutPath !== undefined) {
    const item = catalog.find((c) => c.id === args.workerCaseId)
    if (item === undefined) {
      throw new Error(`worker 找不到考题：${args.workerCaseId}`)
    }
    const realConfig = args.stubMode ? undefined : resolveRealModelConfigFromEnv(mergeEvalEnvWithLocalFile(process.env))
    const providerId = args.stubMode ? 'stub' : realConfig!.providerId
    const modelId = args.stubMode ? 'stub-model' : realConfig!.modelId
    let res: EvalCaseResult
    try {
      res = await runEvalCase(
        item,
        args.stubMode
          ? {
              mode: 'stub',
              stubAdapter: new EvalStubLlmAdapter('pass'),
              stubExtractRunner: createEvalStubExtractRunner('pass'),
              ...(args.materialRetentionTurns === undefined ? {} : { materialRetentionTurns: args.materialRetentionTurns }),
              ...(args.compactionSoftTokens === undefined ? {} : { compactionSoftTokens: args.compactionSoftTokens }),
            }
          : {
              mode: 'real',
              realConfig: realConfig!,
              turnTimeoutMs: item.tags.includes('heavy') ? 300_000 : 120_000,
              ...(args.materialRetentionTurns === undefined ? {} : { materialRetentionTurns: args.materialRetentionTurns }),
              ...(args.compactionSoftTokens === undefined ? {} : { compactionSoftTokens: args.compactionSoftTokens }),
            },
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      res = buildErrorCaseResult(item, providerId, modelId, msg)
    }
    mkdirSync(dirname(args.workerOutPath), { recursive: true })
    writeFileSync(args.workerOutPath, JSON.stringify(res), 'utf8')
    return
  }

  if (args.mergeGradesPath !== undefined) {
    if (!existsSync(args.mergeGradesPath)) {
      throw new Error(`找不到裁判结果文件 --merge-grades: ${args.mergeGradesPath}`)
    }
    const runPath = args.runJsonPath ?? join(selectionScope(args).outDir, 'latest-run.json')
    if (!existsSync(runPath)) {
      throw new Error(`找不到运行结果文件: ${runPath}`)
    }
    const artifact = readRunArtifactFile(runPath, '--run')
    const { root, dir } = runLocation(runPath, artifact.runId)
    const rawVerdictFile = readJsonFile<JudgeVerdictFile>(args.mergeGradesPath)
    const verdictFile = validateJudgeVerdictFile(artifact, rawVerdictFile, { requireCompleteRubric: true })
    const base = readBaseline(args.baselinePath, args.baselineGradesPath)
    const html = renderHtmlReport(artifact, {
      verdictFile,
      ...(base.artifact === undefined ? {} : { baselineArtifact: base.artifact }),
      ...(base.verdicts === undefined ? {} : { baselineVerdictFile: base.verdicts }),
    })
    const missing = artifact.results.some(r => r.rubric.length && !Object.hasOwn(verdictFile.verdicts, r.caseId))
    if (missing) {
      // 早期无清单的基线对比可预览待判项，但不得发布为正式成绩。
      if (!artifact.expectedCaseIds && base.artifact && basename(runPath) === 'run.json') {
        writeFileSync(join(dir, 'report.html'), html)
        console.warn('旧版基线对比仅生成预览，未覆盖全部题号，未合并成绩')
        return
      }
      throw new Error('裁判文件未覆盖全部预期题号')
    }
    mkdirSync(dir, { recursive: true })
    const grades = JSON.stringify(verdictFile, null, 2)
    const outHtml = join(dir, 'report.html')
    writeFileSync(outHtml, html)
    writeFileSync(join(dir, 'grades.json'), grades)
    const latestRun = join(root, 'latest-run.json')
    const isLatest = basename(runPath) === 'latest-run.json' || !existsSync(latestRun)
      || readRunArtifactFile(latestRun, '--run').runId === artifact.runId
    if (isLatest) {
      writeFileSync(join(root, 'latest-grades.json'), grades)
      writeFileSync(join(root, 'latest-report.html'), html)
    }
    if (args.explicitOutDir && args.outDir !== root) {
      mkdirSync(args.outDir, { recursive: true })
      writeFileSync(join(args.outDir, 'latest-grades.json'), grades)
      writeFileSync(join(args.outDir, 'latest-report.html'), html)
    }
    if (basename(runPath) !== 'run.json') {
      writeFileSync(join(args.explicitOutDir ? args.outDir : root, artifact.runId + '-graded-report.html'), html)
    }
    writeSummary(artifact, dir, root, args.noFailOnError, verdictFile, isLatest)
    if (artifact.experimentConfig?.batchId) writeMultiRunSummary(root, artifact.experimentConfig.batchId)
    if (basename(dir) === artifact.runId) {
      await showDashboard(root, artifact)
      // macOS 的临时目录可能同时使用 /var 和 /private/var 两种路径。
      if (existsSync(args.outDir) && realpathSync(root).startsWith(realpathSync(args.outDir) + sep)) {
        await showDashboard(args.outDir, artifact)
      }
    }
    process.stdout.write('已校验并合并独立裁判结果，生成成绩单：' + outHtml + '\n')
    return
  }

  const selected = selectCases(args)
  if (args.tier !== undefined) process.stdout.write(`评测档位：${args.tier}\n`)
  if (selected.length === 0) {
    throw new Error('没有匹配到任何考题，请检查 --case 或 --suite 参数。')
  }

  if (args.dryRun) {
    process.exitCode = runDryCheck(selected)
    return
  }

  const { suiteTag, tier, outDir: effectiveOutDir } = selectionScope(args)
  const realConfig = args.stubMode ? undefined : resolveRealModelConfigFromEnv(mergeEvalEnvWithLocalFile(process.env))
  const codeRevision = revision()
  const retentionRuns = args.abRetentionList ?? [args.materialRetentionTurns]
  const totalPasses = args.runs * retentionRuns.length
  const batchStamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 23)
  const batchId = args.runs > 1 ? `batch-${batchStamp}` : undefined
  const abArtifacts: Array<{ retentionTurns?: number; runIndex: number; artifact: EvalRunArtifact }> = []
  let globalPassIdx = 0

  for (let runIdx = 1; runIdx <= args.runs; runIdx += 1) {
    for (let passIdx = 0; passIdx < retentionRuns.length; passIdx += 1) {
      globalPassIdx += 1
      const retentionTurns = retentionRuns[passIdx]
      if (totalPasses > 1) {
        process.stdout.write(`\n=== [${globalPassIdx}/${totalPasses}] 第 ${runIdx}/${args.runs} 轮 · ASSISTANT_MATERIAL_KEEP_ROUNDS=${String(retentionTurns ?? 'default')} (materialRetentionTurns=${String(retentionTurns ?? 'default')}) ===\n`)
      }
      const baseStamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 23)
      const suffixParts: string[] = []
      if (args.runs > 1) suffixParts.push(`r${runIdx}of${args.runs}`)
      if (retentionTurns !== undefined && retentionRuns.length > 1) suffixParts.push(`ret${retentionTurns}`)
      const runId = suffixParts.length > 0 ? `eval-${baseStamp}-${suffixParts.join('-')}` : `eval-${baseStamp}`
      const runDir = join(effectiveOutDir, runId)
      mkdirSync(runDir, { recursive: true })

    const effectiveConcurrency = args.concurrency ?? (args.stubMode ? 1 : 4)
    const actualWorkers = Math.min(effectiveConcurrency, selected.length)
    const formatDoneLine = (idx: number, total: number, res: EvalCaseResult): string => {
      const mark = res.error !== undefined ? 'EXEC_ERROR' : res.allCodeChecksPassed ? 'CODE_PASS' : 'CODE_FAIL'
      const peakNote = res.outcome.peakContextTokens ? ` | 峰值 ${res.outcome.peakContextTokens}` : ''
      return `[${idx}/${total}] ${res.caseId} -> ${mark}${res.error ? ` (${res.error})` : ''} | ¥${res.usage.estimatedCny.toFixed(4)} | 缓存 ${(res.usage.cacheHitRate * 100).toFixed(1)}%${peakNote} | ${(res.usage.durationMs / 1000).toFixed(1)}s\n`
    }

    let results: EvalCaseResult[] = []
    if (actualWorkers > 1) {
      process.stdout.write(`并发模式：${actualWorkers} 个独立子进程（重题优先调度，共 ${selected.length} 题）\n`)
      results = await runCasesInWorkerPool({
        cliScriptPath: fileURLToPath(import.meta.url),
        cases: selected,
        concurrency: actualWorkers,
        stubMode: args.stubMode,
        providerId: args.stubMode ? 'stub' : realConfig!.providerId,
        modelId: args.stubMode ? 'stub-model' : realConfig!.modelId,
        ...(retentionTurns === undefined ? {} : { materialRetentionTurns: retentionTurns }),
        ...(args.compactionSoftTokens === undefined ? {} : { compactionSoftTokens: args.compactionSoftTokens }),
        onRateLimitRetry: (caseId, retryIdx, maxRetries, delayMs) => {
          process.stdout.write(`    -> [rate-limit retry ${retryIdx}/${maxRetries}] 等待 ${(delayMs / 1000).toFixed(1)}s 后重试 ${caseId}...\n`)
        },
        onCaseDone: (doneCount, total, res) => {
          process.stdout.write(formatDoneLine(doneCount, total, res))
        },
      })
    } else {
      for (let i = 0; i < selected.length; i += 1) {
        const item = selected[i]!
        process.stdout.write(`[${i + 1}/${selected.length}] 正在沙盒运行 ${item.id} · ${item.title}...\n`)
        try {
          const runOnce = () => runEvalCase(
            item,
            args.stubMode
              ? {
                  mode: 'stub',
                  stubAdapter: new EvalStubLlmAdapter('pass'),
                  stubExtractRunner: createEvalStubExtractRunner('pass'),
                  ...(retentionTurns === undefined ? {} : { materialRetentionTurns: retentionTurns }),
                  ...(args.compactionSoftTokens === undefined ? {} : { compactionSoftTokens: args.compactionSoftTokens }),
                }
              : {
                  mode: 'real',
                  realConfig: realConfig!,
                  turnTimeoutMs: item.tags.includes('heavy') ? 300_000 : 120_000,
                  ...(retentionTurns === undefined ? {} : { materialRetentionTurns: retentionTurns }),
                  ...(args.compactionSoftTokens === undefined ? {} : { compactionSoftTokens: args.compactionSoftTokens }),
                },
          )
          let res = await runOnce()
          if (!args.stubMode) {
            const retryDelaysMs = [15_000, 30_000]
            for (let retryIdx = 0; retryIdx < retryDelaysMs.length; retryIdx += 1) {
              if (!isRateLimitErrorMessage(res.error)) break
              const delayMs = retryDelaysMs[retryIdx]!
              process.stdout.write(`    -> [rate-limit retry ${retryIdx + 1}/${retryDelaysMs.length}] 等待 ${delayMs / 1000}s 后重试 ${item.id}...\n`)
              await new Promise((resolve) => setTimeout(resolve, delayMs))
              res = await runOnce()
            }
          }
          results.push(res)
          const mark = res.error !== undefined ? 'EXEC_ERROR' : res.allCodeChecksPassed ? 'CODE_PASS' : 'CODE_FAIL'
          const peakNote = res.outcome.peakContextTokens ? ` | 峰值 ${res.outcome.peakContextTokens}` : ''
          process.stdout.write(
            `    -> ${mark}${res.error ? ` (${res.error})` : ''} | ¥${res.usage.estimatedCny.toFixed(4)} | 缓存 ${(res.usage.cacheHitRate * 100).toFixed(1)}%${peakNote} | ${(res.usage.durationMs / 1000).toFixed(1)}s\n`,
          )
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          process.stderr.write(`    -> ERROR: ${msg}\n`)
          results.push(buildErrorCaseResult(
            item,
            args.stubMode ? 'stub' : realConfig!.providerId,
            args.stubMode ? 'stub-model' : realConfig!.modelId,
            msg,
          ))
        }
      }
    }

    const experimentConfig = {
      suiteTag,
      ...(tier === undefined ? {} : { tier }),
      ...(retentionTurns === undefined ? {} : { materialRetentionTurns: retentionTurns }),
      ...(args.compactionSoftTokens === undefined ? {} : { compactionSoftTokens: args.compactionSoftTokens }),
      ...(args.runs > 1 ? { runIndex: runIdx, totalRuns: args.runs, batchId } : {}),
    }

    const artifact: EvalRunArtifact = {
      runId, codeRevision,
      expectedCaseIds: selected.map(c => c.id),
      ...(runIdx > 1 ? { parentRunId: abArtifacts[abArtifacts.length - retentionRuns.length]?.artifact.runId } : {}),
      createdAt: new Date().toISOString(),
      mode: args.stubMode ? 'stub' : 'real',
      providerId: args.stubMode ? 'stub' : realConfig!.providerId,
      modelId: args.stubMode ? 'stub-model' : realConfig!.modelId,
      excludedHeavy: args.tier !== 'full' && (args.excludeHeavy || args.tier !== undefined),
      results,
      // v4 摘要已支持 smoke，旧运行文件类型仍只列出三种历史值。
      experimentConfig: experimentConfig as EvalRunArtifact['experimentConfig'],
    }

    const runJsonPath = join(runDir, 'run.json')
    const judgePacketPath = join(runDir, 'judge-packet.json')
    const htmlPath = join(runDir, 'report.html')
    const base = readBaseline(args.baselinePath, args.baselineGradesPath)

    const judgePacket = buildJudgePacket(artifact)
    const html = renderHtmlReport(artifact, {
      ...(base.artifact === undefined ? {} : { baselineArtifact: base.artifact }),
      ...(base.verdicts === undefined ? {} : { baselineVerdictFile: base.verdicts }),
    })

    const runJson = JSON.stringify(args.dedupePrompts ? dedupePromptPayloads(artifact) : artifact, null, 2)
    writeFileSync(runJsonPath, runJson, 'utf8')
    const batchDir = join(runDir, 'judge-batches')
    mkdirSync(batchDir, { recursive: true })
    splitJudgeBatches(judgePacket, args.judgeBatchSize).forEach((batch, i) => {
      const file = 'batch-' + String(i + 1).padStart(2, '0') + '.json'
      writeFileSync(join(batchDir, file), JSON.stringify(batch, null, 2))
    })
    writeFileSync(judgePacketPath, JSON.stringify(judgePacket, null, 2), 'utf8')
    writeFileSync(htmlPath, html, 'utf8')
    writeFileSync(join(effectiveOutDir, 'latest-run.json'), runJson, 'utf8')
    writeFileSync(join(effectiveOutDir, 'latest-judge-packet.json'), JSON.stringify(judgePacket, null, 2), 'utf8')
    writeFileSync(join(effectiveOutDir, 'latest-report.html'), html, 'utf8')

    writeSummary(artifact, runDir, effectiveOutDir, args.noFailOnError)
    await showDashboard(args.outDir, artifact)
    const codePassCount = results.filter((r) => r.error === undefined && r.allCodeChecksPassed).length
    const totalCost = results.reduce((sum, r) => sum + r.usage.estimatedCny, 0)
    process.stdout.write([
      '',
      `本轮运行完成：共 ${results.length} 题，代码硬判通过 ${codePassCount}/${results.length}，总估算花费 ¥${totalCost.toFixed(4)}。`,
      '全卷按用途汇总',
      ...purposeUsageTable(results).map(row => row.join(' | ')),
      `- 独立 评审人批卷包：${judgePacketPath}`,
      `- 可视化中文成绩单：${htmlPath}`,
      'See docs/EVAL.md for independent review and grading.',
      '',
    ].join('\n'))
    abArtifacts.push({
      ...(retentionTurns === undefined ? {} : { retentionTurns }),
      runIndex: runIdx,
      artifact,
    })
    }
  }

  if (args.runs >= 2 && abArtifacts.length >= 2 && batchId !== undefined) {
    writeMultiRunSummary(effectiveOutDir, batchId)
  }

  if (retentionRuns.length >= 2 && abArtifacts.length >= 2) {
    const ts = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19)
    const lines: string[] = [
      `# 材料保留轮数 A/B 对比报告（${ts}）`,
      '',
      '| 题号 | 档位 | 硬判 | `read_attachment` 总计 | `>=2轮` 读附件 | 输入 token 总计 (未缓存) | `>=2轮` 输入 token (未缓存) | 总耗时 (s) | `>=2轮` 耗时 (s) | 费用 (¥) | 整理次数 | 峰值上下文 | 逐轮明细 |',
      '|---|---|---|---:|---:|---|---|---:|---:|---:|---:|---:|---|',
    ]
    const jsonRows: Array<Record<string, unknown>> = []
    for (const c of selected) {
      for (const entry of abArtifacts) {
        const res = entry.artifact.results.find((r) => r.caseId === c.id)
        if (!res) continue
        const label = entry.retentionTurns === undefined ? '默认' : `保留 ${entry.retentionTurns} 轮`
        const readCalls = res.outcome.readAttachmentCallCount ?? res.toolTraces.filter((t) => t.toolName === 'read_attachment').length
        const compactCount = res.outcome.compactionCount ?? res.outcome.compactionStatuses.filter((s) => s === 'compacted').length
        const peak = res.outcome.peakContextTokens ?? 0
        const turnMetrics = res.outcome.turnMetrics ?? []
        const laterMetrics = turnMetrics.filter((m) => m.turnIndex >= 2)
        const laterReadCalls = laterMetrics.reduce((sum, m) => sum + m.readAttachmentCalls, 0)
        const laterInputTokens = laterMetrics.reduce((sum, m) => sum + (m.inputTokens ?? 0), 0)
        const laterUncachedTokens = laterMetrics.reduce((sum, m) => sum + (m.uncachedInputTokens ?? 0), 0)
        const laterDurationMs = laterMetrics.reduce((sum, m) => sum + (m.durationMs ?? 0), 0)
        const turnSeq = turnMetrics
          .map((m) => `T${m.turnIndex}${m.isSameTurnSteer ? '(插话)' : ''}:${m.inputTokens ?? '-'}(未缓存${m.uncachedInputTokens ?? '-'})/读${m.readAttachmentCalls}/${((m.durationMs ?? 0) / 1000).toFixed(1)}s`)
          .join(', ')
        lines.push(
          `| ${c.id} | ${label} | ${res.allCodeChecksPassed ? 'PASS' : 'FAIL'} | ${readCalls} | ${laterReadCalls} | ${res.usage.inputTokens} (${res.usage.uncachedInputTokens}) | ${laterInputTokens} (${laterUncachedTokens}) | ${(res.usage.durationMs / 1000).toFixed(1)} | ${(laterDurationMs / 1000).toFixed(1)} | ¥${res.usage.estimatedCny.toFixed(4)} | ${compactCount} | ${peak} | ${turnSeq || '-'} |`,
        )
        jsonRows.push({
          caseId: c.id,
          retentionTurns: entry.retentionTurns ?? null,
          runId: entry.artifact.runId,
          codePassed: res.allCodeChecksPassed,
          readAttachmentCalls: readCalls,
          laterReadAttachmentCalls: laterReadCalls,
          inputTokens: res.usage.inputTokens,
          uncachedInputTokens: res.usage.uncachedInputTokens,
          laterInputTokens,
          laterUncachedInputTokens: laterUncachedTokens,
          laterDurationMs,
          compactionCount: compactCount,
          peakContextTokens: peak,
          costCny: res.usage.estimatedCny,
          durationMs: res.usage.durationMs,
          turnMetrics,
        })
      }
    }
    const compareMd = lines.join('\n') + '\n'
    const mdPath = join(effectiveOutDir, `ab-compare-${ts}.md`)
    writeFileSync(mdPath, compareMd, 'utf8')
    writeFileSync(join(effectiveOutDir, 'latest-ab-compare.md'), compareMd, 'utf8')
    writeFileSync(join(effectiveOutDir, 'latest-ab-compare.json'), JSON.stringify({ generatedAt: new Date().toISOString(), rows: jsonRows }, null, 2), 'utf8')
    process.stdout.write(`- 材料保留 A/B 对比表：${mdPath}\n`)
  }
}

if (import.meta.main) main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
