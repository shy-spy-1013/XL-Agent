import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { selectCases } from '../../evals/assistant-memory/cli.ts'
import { ALL_EVAL_CASES } from '../../evals/assistant-memory/extension-cases.ts'
import { V2_CORE_CASES } from '../../evals/assistant-memory/v2-core-cases.ts'
import { V3_NEW_CASES } from '../../evals/assistant-memory/v3-new-cases.ts'
import { HARD_CHALLENGE_CASES } from '../../evals/assistant-memory/hard-cases.ts'
import { loadDashboard } from '../../evals/assistant-memory/dashboard/build.ts'
import { CANARY_ANSWERS } from '../../evals/assistant-memory/canary/answers.ts'
import { restorePromptPayloads, wilson95, type dedupePromptPayloads, type JudgePacket } from '../../evals/assistant-memory/report.ts'
import type { EvalRunArtifact, JudgeVerdictFile } from '../../evals/assistant-memory/types.ts'
import type { EvalRunSummary } from '../../evals/assistant-memory/summary-gate.ts'

const catalog = [...ALL_EVAL_CASES, ...V2_CORE_CASES, ...V3_NEW_CASES, ...HARD_CHALLENGE_CASES]
const tempDirs: string[] = []
function temp() {
  const path = mkdtempSync(join(tmpdir(), 'eval-cli-'))
  tempDirs.push(path)
  return path
}
afterEach(() => {
  for (const path of tempDirs.splice(0)) rmSync(path, { recursive: true, force: true })
})

function read<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8'))
}
function run(script: string, args: string[], status = 0, cwd = process.cwd()) {
  const result = spawnSync(process.execPath, [resolve('evals/assistant-memory', script), ...args], {
    cwd, encoding: 'utf8', timeout: 45_000,
    env: { ...process.env, EVAL_STUB_MODE: '1', TMPDIR: temp() },
  })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr + result.stdout).toBe(status)
  return status === 0 ? result.stdout : result.stderr
}
const cli = (args: string[], status = 0) => run('cli.ts', args, status)
const gate = (path: string, status = 0) => run('gate.ts', [
  '--summary', path, '--require-judge-complete', '--require-manual-review',
], status)

function gradesFor(artifact: EvalRunArtifact, passCount: number): JudgeVerdictFile {
  const judgeModel = 'independent-model'
  const verdicts = Object.fromEntries(artifact.results.map(({ caseId, rubric }, i) => {
    const allPassed = i < passCount
    return [caseId, {
      caseId, judgeModel, allPassed, summary: 'synthetic',
      items: rubric.map(({ id }) => ({ id, pass: allPassed, evidence: 'test', reason: 'test' })),
    }]
  }))
  return { runId: artifact.runId, judgeModel, judgedAt: new Date().toISOString(), verdicts }
}

it('全量按实际 suite 分组，快检只选 17 题，标准档兼容 fast', () => {
  expect(catalog).toHaveLength(82)
  for (const suite of ['all', 'regression', 'capability', 'new', 'hard'] as const) {
    const expected = catalog.filter(c => suite === 'all' || c.suite === suite)
    expect(selectCases({ suite, excludeHeavy: false })).toEqual(expected)
    expect(selectCases({ suite, tier: 'full', excludeHeavy: true })).toEqual(expected)
  }
  const smoke = selectCases({ tier: 'smoke', excludeHeavy: false })
  expect(smoke).toHaveLength(17)
  expect(smoke).toEqual(catalog.filter(c => c.tags.includes('smoke')))
  for (const c of smoke) {
    expect(['N03', 'N07', 'N14', 'T13', 'T14', 'T26', 'T29', 'T32', 'H05']).not.toContain(c.id)
    expect(c.tags.some(t => ['heavy', 'long-history', 'full-only'].includes(t))).toBe(false)
  }
  for (const tier of ['fast', 'standard'] as const) {
    expect(selectCases({ tier, excludeHeavy: false })).toEqual(
      catalog.filter(c => !c.tags.includes('heavy') && !c.tags.includes('long-history')))
  }
  expect(cli(['--tier', 'smoke', '--dry-run'])).toContain('共 17 道考题')
  expect(cli(['--suite', 'regression', '--dry-run'])).toContain('回归底线 49 题 · 能力爬坡 0 题')
  expect(cli(['--judge-batch-size', '6', '--dry-run'], 1)).toContain('1 至 5')
}, 45_000)

it('快检命令在独立目录实跑，默认每批五题，摘要和看板可直接读取', () => {
  const cwd = temp()
  const images = 'evals/assistant-memory/fixtures/images'
  mkdirSync(join(cwd, images), { recursive: true })
  for (const c of catalog.filter(c => c.tags.includes('smoke'))) {
    for (const { fileName } of c.seedImages ?? []) copyFileSync(join(images, fileName), join(cwd, images, fileName))
  }
  run('cli.ts', ['--tier', 'smoke', '--stub'], 0, cwd)
  const parent = join(cwd, 'workspace/reports/evals')
  const root = join(parent, 'all-smoke')
  const summary = read<EvalRunSummary>(join(root, 'latest-summary.json'))
  expect(summary).toMatchObject({ tier: 'smoke', expectedCaseCount: 17, excludedHeavy: true })
  expect(existsSync(join(parent, 'full-82/latest-run.json'))).toBe(false)
  expect(readdirSync(join(root, summary.runId, 'judge-batches'))).toHaveLength(4)
  expect(loadDashboard(parent, 'stub').runs[0].rows.map(r => r.id))
    .toEqual(catalog.filter(c => c.tags.includes('smoke')).map(c => c.id))
}, 60_000)

it('子集不冒充全量，批卷隔离，拒绝自判、空卷和缺判，最新副本合并后可回灌盲审', () => {
  const cwd = temp()
  const parent = join(cwd, 'workspace/reports/evals')
  const root = join(parent, 'post-audit-full82')
  const ids = ['T01', 'T03', 'T07', 'T08', 'T15', 'T17']
  cli(['--stub', '--out-dir', root, '--suite', 'all', '--tier', 'full', '--case', ids.join(','), '--judge-batch-size', '5'])
  const latestRun = join(root, 'latest-run.json')
  const artifact = read<EvalRunArtifact>(latestRun)
  expect(artifact.expectedCaseIds).toEqual(ids)
  expect(artifact.experimentConfig?.suiteTag).toBe('subset')
  expect(artifact.experimentConfig?.tier).not.toBe('full')
  const dir = join(root, artifact.runId)
  const summary = join(dir, 'summary.json')
  const latest = join(root, 'latest-summary.json')
  expect(read<EvalRunSummary>(summary)).toMatchObject({
    suite: 'subset', tier: 'standard', expectedCaseCount: ids.length,
    caseIdsDigest: createHash('sha256').update(JSON.stringify(ids)).digest('hex'),
  })
  run('gate.ts', ['--summary', summary, '--expected-suite', 'all', '--expected-tier', 'full'], 1)
  const batchDir = join(dir, 'judge-batches')
  const files = readdirSync(batchDir).sort()
  expect(files).toEqual(['batch-01.json', 'batch-02.json'])
  const batches = files.map(f => read<JudgePacket>(join(batchDir, f)))
  expect(batches.map(b => b.casesNeedingJudge.length)).toEqual([5, 1])
  expect(batches.flatMap(b => b.casesNeedingJudge.map(c => c.caseId))).toEqual(ids)
  expect(read<JudgePacket>(join(dir, 'judge-packet.json')).casesNeedingJudge).toHaveLength(6)

  const grades = gradesFor(artifact, 3)
  const input = join(root, 'submitted.json')
  const merge = ['--run', latestRun, '--merge-grades', input]
  for (const [bad, why] of [
    [{ ...grades, judgeModel: 'other/STUB-MODEL' }, '自判'],
    [{ ...grades, verdicts: {} }, '非空'],
    [{ ...grades, verdicts: { T01: grades.verdicts.T01 } }, '未覆盖'],
  ] as const) {
    writeFileSync(input, JSON.stringify(bad))
    expect(cli(merge, 1)).toContain(why)
    expect(existsSync(join(dir, 'grades.json'))).toBe(false)
    expect(existsSync(join(root, 'latest-grades.json'))).toBe(false)
  }
  writeFileSync(input, JSON.stringify(grades))
  run('cli.ts', merge, 0, cwd)
  expect(read(join(dir, 'grades.json'))).toEqual(grades)
  expect(read(join(root, 'latest-grades.json'))).toEqual(grades)
  expect(readFileSync(join(root, 'dashboard-stub.html'), 'utf8')).toContain('independent-model')
  expect(readFileSync(join(parent, 'dashboard-stub.html'), 'utf8')).toContain('independent-model')
  const rows = loadDashboard(root, 'stub').runs[0].rows
  expect(rows.map(r => r.st)).toEqual(['ok', 'ok', 'ok', 'fail', 'fail', 'fail'])
  gate(summary, 1)

  const { runId, mode } = artifact
  const reviews = rows.map((r, i) => ({
    runId, caseId: r.id, fingerprint: r.fingerprint, evidence: r.evidence,
    hiddenKey: { status: r.st, codeChecks: r.codeChecks, verdict: r.judgeVerdict },
    decision: i === 0 ? 'fail' : i === 3 ? 'ok' : r.st, reason: 'review', cause: '',
  }))
  const payload = { version: 2, mode, runId, blind: true, reviews }
  const file = join(root, 'blind.json')
  const ingest = ['--run', latestRun, '--import-blind-review', file]
  writeFileSync(file, JSON.stringify({ ...payload, reviews: reviews.slice(1) }))
  expect(cli(ingest, 1)).toContain('未覆盖')
  writeFileSync(file, JSON.stringify({ ...payload, reviews: [...reviews, reviews[0]] }))
  expect(cli(ingest, 1)).toContain('重复')
  gate(latest, 1)
  writeFileSync(file, JSON.stringify(payload))
  cli(ingest)
  for (const path of [summary, latest]) {
    const review = read<EvalRunSummary>(path).manualBlindReview
    expect(review).toMatchObject({ status: 'completed', reviewedCount: 6, agreementRate: 4 / 6 })
    expect(review.kappa).toBeCloseTo(1 / 3)
    gate(path)
  }
  expect(read(join(dir, 'blind-review-summary.json'))).toMatchObject({
    runId, reviewedCount: 6, disagreements: [{ caseId: 'T01' }, { caseId: 'T08' }],
  })
}, 120_000)

it('多轮硬判和综合口径分离，压缩答卷可重读，横评只计双方均已判的同题', () => {
  const root = temp()
  cli(['--case', 'T01,T03', '--runs', '2', '--stub', '--dedupe-prompts', '--out-dir', root])
  const multi = join(root, 'latest-multi-run.json')
  expect(read(multi)).toMatchObject({ metricBasis: 'code', passAtK: 1, passPowerK: 1, wilson95: wilson95(4, 4) })
  const { runIds } = read<{ runIds: string[] }>(multi)
  const paths = runIds.map(id => join(root, id, 'run.json'))
  const compare = ['--compare-runs', paths[0], '--against', paths[1], '--out-dir', root]
  expect(JSON.parse(cli(compare))).toMatchObject({ paired: 0, excluded: ['T01', 'T03'] })
  paths.forEach((path, i) => {
    const compact = read<ReturnType<typeof dedupePromptPayloads>>(path)
    expect(compact.promptTable.length).toBeGreaterThan(0)
    const artifact = restorePromptPayloads(compact)
    const grade = join(root, 'submitted.json')
    writeFileSync(grade, JSON.stringify(gradesFor(artifact, 2 - i)))
    cli(['--merge-grades', grade, '--run', path])
    if (!i) expect(read<EvalRunSummary>(join(root, 'latest-summary.json')).runId).toBe(runIds[1])
  })
  expect(read(multi)).toMatchObject({
    metricBasis: 'overall', k: 2, passAtK: 1, passPowerK: 0.5, wilson95: wilson95(3, 4),
    rows: [{ passAtK: 1, passPowerK: 1 }, { passAtK: 1, passPowerK: 0, wilson95: wilson95(1, 2) }],
  })
  expect(loadDashboard(root, 'stub').runs).toHaveLength(2)
  const right = read<EvalRunArtifact>(paths[1])
  writeFileSync(paths[1], JSON.stringify({ ...right, modelId: 'second-model' }))
  const report = JSON.parse(cli(compare))
  expect(report).toMatchObject({
    left: { modelId: 'stub-model' }, right: { modelId: 'second-model' },
    paired: 2, bothPass: 1, leftOnly: 1, rightOnly: 0, delta: 0.5, pValue: 1,
  })
  expect(read(join(root, 'paired-models.json'))).toEqual(report)
}, 90_000)

it('转发校准并保留失败退出码，清除旧依赖和脚本', () => {
  const path = join(temp(), 'predictions.json')
  writeFileSync(path, JSON.stringify({ verdicts: CANARY_ANSWERS }))
  expect(JSON.parse(cli(['--calibrate-judge', path]))).toMatchObject({ kappa: 1, passed: true })
  writeFileSync(path, '{}')
  expect(cli(['--calibrate-judge', path], 2)).toContain('15')
  expect(readFileSync('package.json', 'utf8')).not.toMatch(/promptfoo|eval:view|eval:validate/iu)
  expect(readdirSync('evals/assistant-memory').filter(f => f.startsWith('promptfoo'))).toEqual([])
}, 30_000)
