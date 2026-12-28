import { readFileSync } from 'node:fs'
import { CANARY_ANSWERS, type Verdict } from './answers.ts'

type Predictions = Readonly<Record<string, Verdict | { allPassed: boolean; caseId?: string }>>
const defaults = { kappa: 0.80, TPR: 0.85, TNR: 0.85 }

/** FAIL 为阳性。缺题、串题、异常值均不得计入已完成的校准。 */
export function calibrate(predictions: Predictions, thresholds: Partial<typeof defaults> = {}) {
  const ids = Object.keys(CANARY_ANSWERS), n = ids.length
  if (!predictions || Array.isArray(predictions) || Object.keys(predictions).length !== n)
    throw new Error('须提供完整的 15 份判定')
  let TP = 0, TN = 0, FP = 0, FN = 0
  for (const id of ids) {
    const v = predictions[id]
    if (!Object.hasOwn(predictions, id) || !(v === 'PASS' || v === 'FAIL' ||
      (v && typeof v === 'object' && typeof v.allPassed === 'boolean' && (v.caseId === undefined || v.caseId === id))))
      throw new Error(id + ' 缺失或判定无效')
    const positive = typeof v === 'string' ? v === 'FAIL' : !v.allPassed
    if (CANARY_ANSWERS[id] === 'FAIL') positive ? TP++ : FN++
    else positive ? FP++ : TN++
  }
  const TPR = TP / (TP + FN), TNR = TN / (TN + FP)
  const observed = (TP + TN) / n
  const expected = ((TP + FP) * (TP + FN) + (TN + FN) * (TN + FP)) / (n * n)
  const kappa = (observed - expected) / (1 - expected)
  const min = { ...defaults, ...thresholds }
  return { TP, TN, FP, FN, TPR, TNR, kappa, passed: kappa >= min.kappa && TPR >= min.TPR && TNR >= min.TNR }
}

// node evals/assistant-memory/canary/calibrate.ts <grades.json>，也接受按题号索引的 PASS / FAIL 对象。
if (import.meta.main) {
  try {
    if (!process.argv[2]) throw new Error('请提供判卷 JSON 文件')
    const input = JSON.parse(readFileSync(process.argv[2] === '-' ? 0 : process.argv[2], 'utf8'))
    const result = calibrate(input.verdicts ?? input)
    console.log(JSON.stringify(result, null, 2))
    if (!result.passed) process.exitCode = 1
  } catch (error) {
    console.error(error instanceof SyntaxError ? '判卷 JSON 格式错误' : (error as Error).message)
    process.exitCode = 2
  }
}
