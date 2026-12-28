import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { validateEvalSummary, type EvalRunSummary } from '../../evals/assistant-memory/summary-gate.ts'

function sample(): EvalRunSummary {
  return {
    schemaVersion: 1, runId: 'synthetic', mode: 'real', suite: 'all', tier: 'full', excludedHeavy: false,
    codeRevision: { gitCommit: 'a'.repeat(40), dirty: false },
    expectedCaseCount: 2, duplicateCaseIdsCount: 0, missingExpectedCaseCount: 0, caseIdsDigest: 'b'.repeat(64),
    execution: { executed: 2, errorCount: 0, errorsByCode: {} },
    codeChecks: { passed: 2, failed: 0, errored: 0 },
    independentJudge: { rubricRequiredCases: 2, judgedCases: 2, passed: 2, failed: 0, pendingCases: 0, verdictRunIdMatched: true },
    manualBlindReview: { status: 'completed' }, rerun: { isRerun: false },
    usage: { inputTokens: 20, outputTokens: 40, callCount: 2, unknownPricingCalls: 0, estimatedCny: 0.03 },
    suitesBreakdown: { regression: 1, capability: 1, new: 0, hard: 0 },
  }
}

function run(summary: EvalRunSummary, prefix: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-'))
  try {
    const file = join(dir, 'summary.json')
    writeFileSync(file, JSON.stringify(summary))
    const result = spawnSync(process.execPath, ['evals/assistant-memory/gate.ts', ...prefix, '--summary', file,
      '--expected-mode', 'real', '--expected-suite', 'all', '--expected-tier', 'full', '--expected-count', '2',
      '--expected-revision', 'a'.repeat(40), '--require-zero-errors', '--require-code-pass',
      '--require-judge-complete', '--require-manual-review'], { timeout: 5000, encoding: 'utf8' })
    expect(result.error).toBeUndefined()
    return result.status
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

it('完整合成摘要可独立放行', () => expect(run(sample())).toBe(0))
it('兼容 pnpm 透传的首位双横线', () => expect(run(sample(), ['--'])).toBe(0))
it('独立复判完成与全过分别校验，零通过不能过全过门禁', () => {
  const s = sample()
  expect(run(s, ['--require-judge-pass'])).toBe(0)
  s.independentJudge.passed = 0
  s.independentJudge.failed = 2
  expect(run(s)).toBe(0)
  expect(run(s, ['--require-judge-pass'])).toBe(1)
})
it('仅指定全过也会拒绝漏判，无需复判的套件允许零份判卷', () => {
  const s = sample()
  s.independentJudge = { rubricRequiredCases: 2, judgedCases: 0, pendingCases: 2, failed: 0, passed: 0, verdictRunIdMatched: false }
  expect(validateEvalSummary(s, { requireJudgePass: true }).ok).toBe(false)
  s.independentJudge.rubricRequiredCases = s.independentJudge.pendingCases = 0
  expect(validateEvalSummary(s, { requireJudgePass: true }).ok).toBe(true)
})
it('题量相同也须匹配精确题集指纹', () => {
  const s = sample()
  expect(run(s, ['--expected-digest', s.caseIdsDigest])).toBe(0)
  expect(run(s, ['--expected-digest', 'c'.repeat(64)])).toBe(1)
})
it('全套或全档验收拒绝子集重跑，只有显式允许才放行', () => {
  const s = sample()
  s.rerun = { isRerun: true, parentRunId: 'original' }
  expect(run(s)).toBe(1)
  expect(validateEvalSummary(s, { expectedSuite: 'all' }).ok).toBe(false)
  expect(validateEvalSummary(s, { expectedTier: 'full' }).ok).toBe(false)
  expect(run(s, ['--allow-rerun'])).toBe(0)
  expect(run(s, ['--allow-rerun', '--expected-digest', 'c'.repeat(64)])).toBe(1)
})
it('支持冒烟档和可选盲审统计', () => {
  const s = sample()
  s.tier = 'smoke'
  s.manualBlindReview = { status: 'completed', reviewedCount: 2, agreementRate: 0.5, kappa: -0.2 }
  expect(validateEvalSummary(s, { expectedTier: 'smoke' }).ok).toBe(true)
  s.manualBlindReview.kappa = 2
  expect(validateEvalSummary(s).ok).toBe(false)
})
const changes: Record<string, (s: EvalRunSummary) => void> = {
  '全部执行失败': s => {
    s.execution = { executed: 2, errorCount: 2, errorsByCode: { EPERM: 2 } }
    s.codeChecks = { passed: 0, failed: 0, errored: 2 }
  },
  '硬判失败': s => { s.codeChecks = { passed: 1, failed: 1, errored: 0 } },
  '缺题': s => { s.missingExpectedCaseCount++ },
  '重复题号': s => { s.duplicateCaseIdsCount++ },
  '版本错误': s => { s.codeRevision.gitCommit = 'c'.repeat(40) },
  '模拟冒充实际运行': s => { s.mode = 'stub' },
  '独立复判漏题': s => { s.independentJudge.pendingCases++; s.independentJudge.passed--; s.independentJudge.judgedCases-- },
  '复判错卷': s => { s.independentJudge.verdictRunIdMatched = false },
  '人工未审': s => { s.manualBlindReview.status = 'pending' },
  '伪造通过数': s => { s.codeChecks.passed++ },
}
for (const [label, change] of Object.entries(changes)) {
  it('拦截' + label, () => {
    const summary = sample()
    change(summary)
    expect(run(summary)).toBe(1)
  })
}
