export interface EvalRunSummary {
  schemaVersion: 1
  runId: string
  mode: 'stub' | 'real'
  suite: string
  tier: 'fast' | 'standard' | 'full'
  excludedHeavy: boolean
  codeRevision: { gitCommit: string; dirty: boolean }
  expectedCaseCount: number
  caseIdsDigest: string
  duplicateCaseIdsCount: number
  missingExpectedCaseCount: number
  execution: { executed: number; errorCount: number; errorsByCode: Record<string, number> }
  codeChecks: { passed: number; failed: number; errored: number }
  independentJudge: {
    rubricRequiredCases: number; judgedCases: number; passed: number; failed: number
    pendingCases: number; verdictRunIdMatched: boolean
  }
  manualBlindReview: { status: 'pending' | 'completed' }
  rerun: { isRerun: boolean; parentRunId?: string }
  usage: { inputTokens: number; outputTokens: number; callCount: number; estimatedCny: number; unknownPricingCalls: number }
  suitesBreakdown: Record<'regression' | 'capability' | 'new' | 'hard', number>
}

export interface GateOptions {
  expectedMode?: string
  expectedSuite?: string
  expectedTier?: string
  expectedCount?: number
  expectedRevision?: string
  requireZeroErrors?: boolean
  requireCodePass?: boolean
  requireJudgeComplete?: boolean
  requireManualReview?: boolean
}

const count = (n: unknown) => Number.isSafeInteger(n) && Number(n) >= 0
const record = (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value)

/** 只接受完整聚合计数。错误信息不回显输入。 */
export function validateEvalSummary(input: unknown, opts: GateOptions = {}) {
  const errors: string[] = []
  const fail = (reason: string) => errors.push(reason)
  const s = input as EvalRunSummary
  if (!record(s) || s.schemaVersion !== 1 || typeof s.runId !== 'string' || !s.runId.trim()
    || !['stub', 'real'].includes(s.mode) || !['fast', 'standard', 'full'].includes(s.tier)
    || typeof s.suite !== 'string' || !s.suite || typeof s.excludedHeavy !== 'boolean'
    || ![s.execution, s.execution?.errorsByCode, s.codeChecks, s.independentJudge, s.manualBlindReview,
      s.rerun, s.codeRevision, s.usage, s.suitesBreakdown].every(record)) {
    return { ok: false, errors: ['摘要结构无效'] }
  }
  const { execution: x, codeChecks: c, independentJudge: j, usage: u, suitesBreakdown: b } = s
  const byCode = Object.values(x.errorsByCode)
  if (![s.expectedCaseCount, x.executed, x.errorCount, ...byCode, c.passed, c.failed, c.errored,
    j.rubricRequiredCases, j.judgedCases, j.passed, j.failed, j.pendingCases,
    u.inputTokens, u.outputTokens, u.callCount, u.unknownPricingCalls, b.regression, b.capability, b.new, b.hard].every(count)
    || !Number.isFinite(u.estimatedCny) || u.estimatedCny < 0 || u.unknownPricingCalls > u.callCount
    || typeof s.codeRevision.gitCommit !== 'string' || !s.codeRevision.gitCommit || typeof s.codeRevision.dirty !== 'boolean'
    || typeof s.rerun.isRerun !== 'boolean' || typeof j.verdictRunIdMatched !== 'boolean'
    || !['pending', 'completed'].includes(s.manualBlindReview.status)
    || typeof s.caseIdsDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(s.caseIdsDigest)) fail('摘要字段无效')
  if (!s.expectedCaseCount || x.executed !== s.expectedCaseCount || s.missingExpectedCaseCount !== 0
    || s.duplicateCaseIdsCount !== 0 || b.regression + b.capability + b.new + b.hard !== x.executed) fail('题量不符或题号重复')
  if (x.errorCount !== c.errored || byCode.reduce((a, n) => a + n, 0) !== x.errorCount
    || c.passed + c.failed + c.errored !== x.executed || j.judgedCases + j.pendingCases !== j.rubricRequiredCases
    || j.passed + j.failed !== j.judgedCases || j.rubricRequiredCases > x.executed
    || (j.judgedCases > 0 && !j.verdictRunIdMatched)) fail('统计不一致')
  if (opts.expectedMode !== undefined && opts.expectedMode !== s.mode) fail('运行模式不符')
  if (opts.expectedSuite !== undefined && opts.expectedSuite !== s.suite) fail('套件不符')
  if (opts.expectedTier !== undefined && (opts.expectedTier !== s.tier || (s.tier === 'full' && s.excludedHeavy))) fail('档位不符')
  if (opts.expectedCount !== undefined && opts.expectedCount !== x.executed) fail('执行数量不符')
  if (opts.expectedRevision !== undefined && (opts.expectedRevision !== s.codeRevision.gitCommit || s.codeRevision.dirty)) fail('代码版本不符或有未提交修改')
  if (opts.requireZeroErrors && x.errorCount) fail('存在执行异常')
  if (opts.requireCodePass && c.passed !== x.executed) fail('硬判未全过')
  if (opts.requireJudgeComplete && (j.pendingCases || (j.rubricRequiredCases && !j.verdictRunIdMatched))) fail('独立复判未完成')
  if (opts.requireManualReview && s.manualBlindReview.status !== 'completed') fail('人工盲审未完成')
  return { ok: !errors.length, errors }
}
