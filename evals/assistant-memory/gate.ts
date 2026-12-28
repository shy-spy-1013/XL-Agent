import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { parseArgs } from 'node:util'
import { validateEvalSummary } from './summary-gate.ts'

try {
  const raw = process.argv.slice(2)
  const argsInput = raw[0] === '--' ? raw.slice(1) : raw
  const { values: args } = parseArgs({ args: argsInput, options: {
    summary: { type: 'string' }, 'expected-mode': { type: 'string' }, 'expected-suite': { type: 'string' },
    'expected-tier': { type: 'string' }, 'expected-count': { type: 'string' }, 'expected-revision': { type: 'string' },
    'require-zero-errors': { type: 'boolean' }, 'require-code-pass': { type: 'boolean' },
    'require-judge-complete': { type: 'boolean' }, 'require-manual-review': { type: 'boolean' },
    'require-judge-pass': { type: 'boolean' }, 'expected-digest': { type: 'string' }, 'allow-rerun': { type: 'boolean' },
  } })
  if (!args.summary || !['summary.json', 'latest-summary.json'].includes(basename(args.summary))) throw new Error()
  const result = validateEvalSummary(JSON.parse(readFileSync(args.summary, 'utf8')), {
    expectedMode: args['expected-mode'], expectedSuite: args['expected-suite'], expectedTier: args['expected-tier'],
    expectedCount: args['expected-count'] === undefined ? undefined : Number(args['expected-count']),
    expectedRevision: args['expected-revision'], requireZeroErrors: args['require-zero-errors'],
    requireCodePass: args['require-code-pass'], requireJudgeComplete: args['require-judge-complete'],
    requireManualReview: args['require-manual-review'],
    requireJudgePass: args['require-judge-pass'], expectedDigest: args['expected-digest'], allowRerun: args['allow-rerun'],
  })
  if (!result.ok) {
    console.error(result.errors.join('、'))
    process.exitCode = 1
  } else console.log('摘要门禁通过')
} catch {
  console.error('请检查门禁参数及 --summary 指定的摘要文件')
  process.exitCode = 1
}
